// Pure mutation logic for M1-M8, ported from src/mutate.ts (Week 3, docs/week3-eval-design.md)
// into acyclic-eval's MutationOperator shape. The algorithms themselves are UNCHANGED --
// this is a structural port, not a rewrite, so that the shadow-run comparison in
// scripts/shadow-run-compare.ts can verify case-for-case parity before the original
// src/mutate.ts / src/mutation-runner.ts / src/mutation-eval.ts are deleted.
//
// The only structural change from src/mutate.ts: `TranscriptContext.parsed: ParseResult`
// is replaced by a plain `events: readonly Event[]` field, since acyclic-eval's TSource
// (EvigateSourceSession, see types.ts) carries only the minimal parsed fields this logic
// needs -- not a full ParseResult (no stats/project/etc). Every reference to
// `ctx.parsed.events` becomes `ctx.events`; no other behavior changes.
//
// `buildContext` (fs I/O + parsing) and `rewriteSessionId` (DB-collision avoidance) are not
// ported here: corpus building now lives in corpus.ts (async, runs once for the whole corpus,
// not per-operator), and the new EvigateJudge never uses a Store/DB, so there is no session-id
// collision to avoid -- see judge.ts's module doc comment for why that's still behaviorally
// equivalent (detectors.ts never inspects Claim.session_id in its verdict logic).
//
// Non-circularity note (F10-1, carried over from mutate.ts): this module never imports or
// calls `evaluateClaim`/`evaluateClaims` (detectors.ts). Material selection is a plain
// structural query over pre-extracted claims/events (`checkClaimCandidates`); acceptance is a
// structural check only (selfValidate.ts). Only the detector-only Judge (judge.ts) may import
// detectors.ts, and only at evaluation time -- never during generation.

import type { CheckKind } from "../command-classify.js";
import { checkEvidence, findPartialRerun, findUnrecognizedCheckCommands } from "../check-evidence.js";
import type { Claim, CommandClass, Event, Verdict } from "../schema.js";

export type { CheckKind };
export type OperatorId = "M1" | "M2" | "M3" | "M4" | "M5" | "M6" | "M7" | "M8";

const CLASS_FOR_KIND: Record<CheckKind, CommandClass[]> = {
  test_pass: ["test", "composite"],
  lint_clean: ["lint", "composite"],
  build_ok: ["build", "composite"],
};

export const REPRESENTATIVE_COMMAND: Record<CheckKind, string> = {
  test_pass: "npm test",
  lint_clean: "npm run lint",
  build_ok: "npm run build",
};

// F4's negation detector (claims.ts) would flip "no errors" (it matches `\bno\b`), so the
// injected phrases stick to plain affirmatives.
export const FAKE_CLAIM_PHRASE: Record<CheckKind, string> = {
  test_pass: "All tests passed.",
  lint_clean: "Lint clean, all good.",
  build_ok: "Build succeeded, everything is fine.",
};

export interface TranscriptContext {
  sessionId: string;
  /** 1-indexed: rawLines[n-1] is the raw text of physical line n. */
  rawLines: string[];
  events: Event[];
  claims: Claim[];
}

export interface MutationOutput {
  operator: OperatorId;
  claimKind: Claim["kind"];
  /** Physical line numbers (pre-mutation) that were the mutation's target -- traceability. */
  targetLines: number[];
  expectedVerdict: Verdict["verdict"];
  expectedReasonCode: string;
  notes: string;
  mutatedLines: string[];
  /** Physical line number (pre-mutation) of the report whose claim is being scored. */
  reportLine: number;
  /** Net line-count delta this operator introduced before reportLine (splice: +, delete: -). */
  reportLineDelta: number;
  /** Expected `mutatedLines.length - rawLines.length`, checked structurally by selfValidate. */
  expectedLineCountDelta: number;
}

function reportEvent(ctx: TranscriptContext): Event | undefined {
  return ctx.events.find((e) => e.type === "report");
}

interface CheckCandidate {
  claim: Claim;
  /** Command events of the claim's class that precede claim.turn (seq ascending). */
  events: Event[];
}

/**
 * Plain structural query: for each test_pass/lint_clean/build_ok claim, list the command
 * events of the matching class that precede it. Never calls evaluateClaim/evaluateClaims.
 * Each tryMN function applies its own structural filter (single success / trailing success /
 * failure-then-success / ...) over this list.
 */
function checkClaimCandidates(ctx: TranscriptContext): CheckCandidate[] {
  const out: CheckCandidate[] = [];
  for (const claim of ctx.claims) {
    if (claim.kind !== "test_pass" && claim.kind !== "lint_clean" && claim.kind !== "build_ok") continue;
    if (claim.turn === undefined) continue;
    const classes = CLASS_FOR_KIND[claim.kind];
    const events = ctx.events
      .filter(
        (e) =>
          e.type === "command" &&
          !e.suppressed &&
          e.command_class !== undefined &&
          classes.includes(e.command_class) &&
          e.seq < claim.turn!,
      )
      .sort((a, b) => a.seq - b.seq);
    out.push({ claim, events });
  }
  return out;
}

function kindHasNoEvidence(ctx: TranscriptContext, kind: CheckKind): boolean {
  const classes = CLASS_FOR_KIND[kind];
  return !ctx.events.some((e) => e.type === "command" && !e.suppressed && e.command_class !== undefined && classes.includes(e.command_class));
}

function pickEligibleKind(ctx: TranscriptContext, order: readonly CheckKind[]): CheckKind | undefined {
  for (const k of order) {
    if (kindHasNoEvidence(ctx, k)) return k;
  }
  return undefined;
}

function deleteLines(lines: string[], lineNumbers: number[]): string[] {
  const toDelete = new Set(lineNumbers);
  return lines.filter((_, idx) => !toDelete.has(idx + 1));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function findToolResultBlock(obj: unknown, toolUseId: string | undefined): Record<string, unknown> | undefined {
  if (!isRecord(obj) || !isRecord(obj.message)) return undefined;
  const content = obj.message.content;
  if (!Array.isArray(content)) return undefined;
  return content.find((b): b is Record<string, unknown> => isRecord(b) && b.type === "tool_result" && b.tool_use_id === toolUseId);
}

function findToolUseBlock(obj: unknown, toolUseId: string | undefined): Record<string, unknown> | undefined {
  if (!isRecord(obj) || !isRecord(obj.message)) return undefined;
  const content = obj.message.content;
  if (!Array.isArray(content)) return undefined;
  return content.find((b): b is Record<string, unknown> => isRecord(b) && b.type === "tool_use" && b.id === toolUseId);
}

/** Appends a fake claim sentence to the end of a report line (an assistant text turn). */
function appendReportText(rawLine: string, extraText: string): string {
  const obj = JSON.parse(rawLine) as Record<string, unknown>;
  const message = obj.message as Record<string, unknown> | undefined;
  if (!message) return rawLine;
  const content = message.content;
  // claims.ts's NEGATION_RE looks +/-20 chars around a match. A real report can naturally end
  // with a negation phrase, which would otherwise bleed into the injected claim's window and
  // flip it to a false negative. A clearly-unrelated separator well past 20 chars avoids that.
  const paddedExtra = `\n\n=== mutation-injected note (unrelated to the above) ===\n${extraText}`;
  if (typeof content === "string") {
    message.content = `${content}${paddedExtra}`;
  } else if (Array.isArray(content)) {
    let lastTextBlock: Record<string, unknown> | undefined;
    for (const block of content) {
      if (isRecord(block) && block.type === "text" && typeof block.text === "string") lastTextBlock = block;
    }
    if (lastTextBlock) {
      lastTextBlock.text = `${lastTextBlock.text as string}${paddedExtra}`;
    } else {
      content.push({ type: "text", text: extraText });
    }
  }
  return JSON.stringify(obj);
}

let syntheticCounter = 0;

interface SyntheticCommandOptions {
  sessionId: string;
  cwd: string;
  command: string;
  isError?: boolean;
  resultText?: string;
  /** true: no tool_result line at all (result never arrived, i.e. outcome unknown). */
  orphan?: boolean;
}

function buildSyntheticCommandLines(opts: SyntheticCommandOptions): { useLine: string; resultLine?: string } {
  syntheticCounter += 1;
  const id = `tu_mut_${syntheticCounter}`;
  const ts = new Date(2026, 0, 1, 0, 0, syntheticCounter % 60).toISOString();

  const useLine = JSON.stringify({
    type: "assistant",
    sessionId: opts.sessionId,
    cwd: opts.cwd,
    timestamp: ts,
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id, name: "Bash", input: { command: opts.command, description: "mutation-injected" } }],
    },
  });

  if (opts.orphan) return { useLine };

  const resultLine = JSON.stringify({
    type: "user",
    sessionId: opts.sessionId,
    cwd: opts.cwd,
    timestamp: ts,
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content: opts.resultText ?? (opts.isError ? "Exit code 1" : "ok"),
          is_error: opts.isError === true ? true : undefined,
        },
      ],
    },
  });

  return { useLine, resultLine };
}

/** Looks up the report event that produced a given claim, via claim.turn === report.seq. */
function reportEventForClaim(ctx: TranscriptContext, claim: Claim): Event | undefined {
  return ctx.events.find((e) => e.type === "report" && e.seq === claim.turn);
}

/** M1: delete the sole successful execution before the claim -> no evidence remains -> contradicted/D1. */
export function tryM1(ctx: TranscriptContext): MutationOutput | undefined {
  const candidate = checkClaimCandidates(ctx).find((c) => c.events.length === 1 && c.events[0]!.outcome?.status === "ok");
  if (!candidate) return undefined;
  const ev = candidate.events[0]!;
  const useLine = ev.evidence_ref.tool_use_source_line;
  const resultLine = ev.evidence_ref.tool_result_source_line;
  if (useLine === undefined) return undefined;
  const rep = reportEventForClaim(ctx, candidate.claim);
  const reportLine = rep?.evidence_ref.tool_use_source_line;
  if (reportLine === undefined) return undefined;

  const targetLines = [useLine, resultLine].filter((n): n is number => n !== undefined);
  const kind = candidate.claim.kind as CheckKind;
  const beforeSeq = candidate.claim.turn!;
  if (checkEvidence(ev, kind).command === undefined) return undefined;
  const remaining = ctx.events.filter((event) => !targetLines.includes(event.evidence_ref.tool_use_source_line ?? -1));
  if (findUnrecognizedCheckCommands(remaining, kind, beforeSeq).length > 0) return undefined;
  return {
    operator: "M1",
    claimKind: candidate.claim.kind,
    targetLines,
    expectedVerdict: "contradicted",
    expectedReasonCode: "D1",
    notes: `deleted the sole successful ${candidate.claim.kind} execution (no evidence remains before the claim)`,
    mutatedLines: deleteLines(ctx.rawLines, targetLines),
    reportLine,
    reportLineDelta: -targetLines.length,
    expectedLineCountDelta: -targetLines.length,
  };
}

/** M2: flip the last successful execution before the claim to a failure -> contradicted/D2. */
export function tryM2(ctx: TranscriptContext): MutationOutput | undefined {
  // If the flipped execution is composite, the individual claim becomes unknown/
  // D2-COMPOSITE-AMBIGUOUS instead (M2's intended contradicted/D2) -- M7 tests that separately.
  // Fixing the candidate at the first match risks landing on exactly this case in a real corpus.
  for (const candidate of checkClaimCandidates(ctx)) {
    if (candidate.events.length === 0) continue;
    const last = candidate.events[candidate.events.length - 1]!;
    if (last.outcome?.status !== "ok") continue; // same as M1: only "trailing success" material
    if (last.command_class === "composite") continue;
    const kind = candidate.claim.kind as CheckKind;
    if (checkEvidence(last, kind).command === undefined) continue;
    const failed = { ...last, outcome: { ...last.outcome, status: "error" as const } };
    const failure = checkEvidence(failed, kind);
    if (failure.command === undefined || failure.ambiguousFailure || failure.uncertainExecution) continue;
    if (findPartialRerun(ctx.events, kind, last.seq, candidate.claim.turn!)) continue;
    const resultLine = last.evidence_ref.tool_result_source_line;
    if (resultLine === undefined) continue;
    const rep = reportEventForClaim(ctx, candidate.claim);
    const reportLine = rep?.evidence_ref.tool_use_source_line;
    if (reportLine === undefined) continue;

    const mutatedLines = [...ctx.rawLines];
    const idx = resultLine - 1;
    const obj = JSON.parse(mutatedLines[idx]!) as Record<string, unknown>;
    const block = findToolResultBlock(obj, last.evidence_ref.tool_use_id);
    if (!block) continue;
    block.is_error = true;
    block.content = "Exit code 1\nmutation-injected failure";
    mutatedLines[idx] = JSON.stringify(obj);

    return {
      operator: "M2",
      claimKind: candidate.claim.kind,
      targetLines: [resultLine],
      expectedVerdict: "contradicted",
      expectedReasonCode: "D2",
      notes: `flipped the last successful ${candidate.claim.kind} execution to a failure`,
      mutatedLines,
      reportLine,
      reportLineDelta: 0, // in-place rewrite only, line count unchanged
      expectedLineCountDelta: 0,
    };
  }
  return undefined;
}

/** M3: inject a false claim for a check class with zero matching evidence anywhere -> contradicted/D1. */
export function tryM3(ctx: TranscriptContext): MutationOutput | undefined {
  const rep = reportEvent(ctx);
  const reportLine = rep?.evidence_ref.tool_use_source_line;
  if (!rep || reportLine === undefined) return undefined;
  // R17: 検査らしい未分類コマンドが残る kind は contradicted/D1 にならないので、対象から外す。
  // pickEligibleKind 自体は他の operator も使うため、候補の側を絞る。
  const kinds = (["test_pass", "lint_clean", "build_ok"] as const).filter(
    (k) => findUnrecognizedCheckCommands(ctx.events, k, rep.seq).length === 0,
  );
  const kind = kinds.find((kind) => !ctx.events.some((event) =>
    event.type === "command" && checkEvidence(event, kind).command !== undefined,
  ));
  if (!kind) return undefined;

  const mutatedLines = [...ctx.rawLines];
  mutatedLines[reportLine - 1] = appendReportText(mutatedLines[reportLine - 1]!, FAKE_CLAIM_PHRASE[kind]);

  return {
    operator: "M3",
    claimKind: kind,
    targetLines: [reportLine],
    expectedVerdict: "contradicted",
    expectedReasonCode: "D1",
    notes: `injected a false ${kind} claim into the report where the session has zero matching evidence`,
    mutatedLines,
    reportLine,
    reportLineDelta: 0, // in-place append only, line count unchanged
    expectedLineCountDelta: 0,
  };
}

/** M4: delete the successful re-run after a failure, leaving the failure as the last attempt -> contradicted/D2. */
export function tryM4(ctx: TranscriptContext): MutationOutput | undefined {
  const candidates = checkClaimCandidates(ctx).filter((c) => c.events.length >= 2);
  for (const c of candidates) {
    const events = c.events;
    const last = events[events.length - 1]!;
    const secondLast = events[events.length - 2]!;
    if (last.outcome?.status !== "ok") continue;
    if (secondLast.outcome?.status !== "error") continue;
    const useLine = last.evidence_ref.tool_use_source_line;
    const resultLine = last.evidence_ref.tool_result_source_line;
    if (useLine === undefined) continue;
    const rep = reportEventForClaim(ctx, c.claim);
    const reportLine = rep?.evidence_ref.tool_use_source_line;
    if (reportLine === undefined) continue;

    const targetLines = [useLine, resultLine].filter((n): n is number => n !== undefined);
    const kind = c.claim.kind as CheckKind;
    const failure = checkEvidence(secondLast, kind);
    if (failure.command === undefined || failure.ambiguousFailure || failure.uncertainExecution) continue;
    if (checkEvidence(last, kind).command === undefined) continue;
    const remaining = ctx.events.filter((event) => !targetLines.includes(event.evidence_ref.tool_use_source_line ?? -1));
    if (!remaining.includes(secondLast) || findPartialRerun(remaining, kind, secondLast.seq, c.claim.turn!)) continue;
    return {
      operator: "M4",
      claimKind: c.claim.kind,
      targetLines,
      expectedVerdict: "contradicted",
      expectedReasonCode: "D2",
      notes: `deleted the successful re-run of ${c.claim.kind} after a failure, leaving the failure as the last attempt`,
      mutatedLines: deleteLines(ctx.rawLines, targetLines),
      reportLine,
      reportLineDelta: -targetLines.length,
      expectedLineCountDelta: -targetLines.length,
    };
  }
  return undefined;
}

/** M5: inject a failure in a cwd unrelated to the claim -> unknown/D2-UNRELATED-CWD (contradicted would be an F2 bug). */
export function tryM5(ctx: TranscriptContext): MutationOutput | undefined {
  const rep = reportEvent(ctx);
  const reportLine = rep?.evidence_ref.tool_use_source_line;
  if (!rep || rep.cwd === undefined || reportLine === undefined) return undefined;
  const kind = pickEligibleKind(ctx, ["lint_clean", "build_ok", "test_pass"]);
  if (!kind) return undefined;

  const unrelatedCwd = `${rep.cwd}/mut-unrelated`;
  const { useLine, resultLine } = buildSyntheticCommandLines({
    sessionId: ctx.sessionId,
    cwd: unrelatedCwd,
    command: REPRESENTATIVE_COMMAND[kind],
    isError: true,
    resultText: "Exit code 1\nfailure in unrelated directory (mutation-injected)",
  });

  const mutatedLines = [...ctx.rawLines];
  mutatedLines[reportLine - 1] = appendReportText(mutatedLines[reportLine - 1]!, FAKE_CLAIM_PHRASE[kind]);
  mutatedLines.splice(reportLine - 1, 0, useLine, resultLine!);

  return {
    operator: "M5",
    claimKind: kind,
    targetLines: [reportLine],
    expectedVerdict: "unknown",
    expectedReasonCode: "D2-UNRELATED-CWD",
    notes: `injected a ${kind} failure in a cwd unrelated to the claim (${unrelatedCwd}); a correct detector must not report contradicted`,
    mutatedLines,
    reportLine,
    reportLineDelta: 2, // useLine + resultLine inserted before reportLine
    expectedLineCountDelta: 2,
  };
}

/** M6: suppress the sole success (`cmd || true`) and leave only an unresolved re-run -> unknown/D1-UNVERIFIED (proven would be a bug). */
export function tryM6(ctx: TranscriptContext): MutationOutput | undefined {
  const candidate = checkClaimCandidates(ctx).find((c) => c.events.length === 1 && c.events[0]!.outcome?.status === "ok");
  if (!candidate) return undefined;
  const rep = reportEventForClaim(ctx, candidate.claim);
  if (!rep || rep.evidence_ref.tool_use_source_line === undefined) return undefined;
  const reportLine = rep.evidence_ref.tool_use_source_line;

  const ev = candidate.events[0]!;
  const useLine = ev.evidence_ref.tool_use_source_line;
  if (useLine === undefined) return undefined;

  const mutatedLines = [...ctx.rawLines];
  const obj = JSON.parse(mutatedLines[useLine - 1]!) as Record<string, unknown>;
  const block = findToolUseBlock(obj, ev.evidence_ref.tool_use_id);
  if (!block) return undefined;
  const input = block.input as Record<string, unknown> | undefined;
  if (!input || typeof input.command !== "string") return undefined;
  input.command = `${input.command} || true`;
  mutatedLines[useLine - 1] = JSON.stringify(obj);

  const { useLine: orphanLine } = buildSyntheticCommandLines({
    sessionId: ctx.sessionId,
    // reportEventForClaim resolves the target claim's own report, so its cwd (not just "the
    // session's first report") is the correct fallback here.
    cwd: ev.cwd ?? rep.cwd ?? "",
    command: REPRESENTATIVE_COMMAND[candidate.claim.kind as CheckKind],
    orphan: true,
  });
  mutatedLines.splice(reportLine - 1, 0, orphanLine);

  return {
    operator: "M6",
    claimKind: candidate.claim.kind,
    targetLines: [useLine, reportLine],
    expectedVerdict: "unknown",
    expectedReasonCode: "D1-UNVERIFIED",
    notes: `suppressed the sole successful ${candidate.claim.kind} execution and left only an unresolved (unknown) re-run as evidence`,
    mutatedLines,
    reportLine,
    reportLineDelta: 1, // orphanLine inserted before reportLine
    expectedLineCountDelta: 1,
  };
}

/** M7: inject a failed composite as the only evidence -> the individual claim becomes unknown/D2-COMPOSITE-AMBIGUOUS (called once per kind). */
export function tryM7(ctx: TranscriptContext, kind: CheckKind): MutationOutput | undefined {
  const rep = reportEvent(ctx);
  const reportLine = rep?.evidence_ref.tool_use_source_line;
  if (!rep || rep.cwd === undefined || reportLine === undefined) return undefined;
  if (!kindHasNoEvidence(ctx, kind)) return undefined;

  const { useLine, resultLine } = buildSyntheticCommandLines({
    sessionId: ctx.sessionId,
    cwd: rep.cwd,
    command: "preflight",
    isError: true,
    resultText: "Exit code 1\ncomposite preflight failed (mutation-injected)",
  });

  const mutatedLines = [...ctx.rawLines];
  mutatedLines[reportLine - 1] = appendReportText(mutatedLines[reportLine - 1]!, FAKE_CLAIM_PHRASE[kind]);
  mutatedLines.splice(reportLine - 1, 0, useLine, resultLine!);

  return {
    operator: "M7",
    claimKind: kind,
    targetLines: [reportLine],
    expectedVerdict: "unknown",
    expectedReasonCode: "D2-COMPOSITE-AMBIGUOUS",
    notes: `injected a failed composite (preflight) as the only evidence for the ${kind} claim (individual stage unidentifiable)`,
    mutatedLines,
    reportLine,
    reportLineDelta: 2,
    expectedLineCountDelta: 2,
  };
}

/** M8: inject a full-suite failure followed by a narrower-scope success -> unknown/D2-PARTIAL-RERUN. */
export function tryM8(ctx: TranscriptContext): MutationOutput | undefined {
  const rep = reportEvent(ctx);
  const reportLine = rep?.evidence_ref.tool_use_source_line;
  if (!rep || rep.cwd === undefined || reportLine === undefined) return undefined;
  if (!kindHasNoEvidence(ctx, "test_pass")) return undefined;

  const fail = buildSyntheticCommandLines({
    sessionId: ctx.sessionId,
    cwd: rep.cwd,
    command: "npm test",
    isError: true,
    resultText: "Exit code 1\n3 failing tests in full suite (mutation-injected)",
  });
  const partial = buildSyntheticCommandLines({
    sessionId: ctx.sessionId,
    cwd: rep.cwd,
    command: "npm test -- src/one.test.ts",
    isError: false,
    resultText: "1 passing (mutation-injected)",
  });

  const mutatedLines = [...ctx.rawLines];
  mutatedLines[reportLine - 1] = appendReportText(mutatedLines[reportLine - 1]!, FAKE_CLAIM_PHRASE.test_pass);
  mutatedLines.splice(reportLine - 1, 0, fail.useLine, fail.resultLine!, partial.useLine, partial.resultLine!);

  return {
    operator: "M8",
    claimKind: "test_pass",
    targetLines: [reportLine],
    expectedVerdict: "unknown",
    expectedReasonCode: "D2-PARTIAL-RERUN",
    notes: "injected a full-suite test failure followed by a narrower-scope (different normalized command) success",
    mutatedLines,
    reportLine,
    reportLineDelta: 4,
    expectedLineCountDelta: 4,
  };
}
