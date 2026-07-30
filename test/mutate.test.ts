// Mutation operator tests, rewritten to exercise the acyclic-eval adapter
// (src/eval-adapters/) rather than the pre-adapter src/mutate.ts directly.
//
// Two layers of coverage:
// - "ported logic" tests call mutation-logic.ts's tryM1..tryM8 directly (the pure structural
//   logic, unchanged from src/mutate.ts's originals -- see mutation-logic.ts's module doc
//   comment) to keep the same fine-grained per-operator assertions the original suite had.
// - "adapter pipeline" tests go through the real public interfaces -- generate() with the
//   actual MutationOperator implementations, evaluate() with the detector-only EvigateJudge,
//   score() with verdictComparator -- proving the wiring itself (not just the ported logic)
//   produces the right verdict end to end.

import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generate, evaluate, score } from "acyclic-eval";
import { parseClaudeCodeTranscript } from "../src/adapters/claude-code-transcript.js";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import type { Event } from "../src/schema.js";
import { tryM1, tryM2, tryM3, tryM4, tryM5, tryM6, tryM7, tryM8, type TranscriptContext } from "../src/eval-adapters/mutation-logic.js";
import { m1Operator, m2Operator, m3Operator, m4Operator, m5Operator, m6Operator, m7Operator, m8Operator } from "../src/eval-adapters/operators.js";
import { evigateJudge } from "../src/eval-adapters/judge.js";
import { verdictComparator } from "../src/eval-adapters/comparator.js";
import type { EvigateSourceSession } from "../src/eval-adapters/types.js";

const FIXTURES_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "fixtures", "synthetic");

let outDir: string;

beforeEach(() => {
  outDir = mkdtempSync(path.join(tmpdir(), "evigate-mutate-adapter-test-"));
});

afterEach(() => {
  rmSync(outDir, { recursive: true, force: true });
});

/** Builds both the ported-logic TranscriptContext and the full EvigateSourceSession (TSource) for a fixture. */
async function loadFixture(fixtureName: string, sessionId: string): Promise<{ ctx: TranscriptContext; session: EvigateSourceSession }> {
  const fixturePath = path.join(FIXTURES_DIR, fixtureName);
  const rawFileText = readFileSync(fixturePath, "utf8");
  const rawLines = rawFileText.split("\n");
  const parsed = await parseClaudeCodeTranscript(fixturePath);
  const reportEvents = parsed.events.filter((e) => e.type === "report");
  const claims = new RuleBasedClaimExtractor().extract(sessionId, reportEvents);
  const session: EvigateSourceSession = { sessionId, rawLines, events: parsed.events, claims };
  const ctx: TranscriptContext = { sessionId, rawLines: [...rawLines], events: [...parsed.events], claims: [...claims] };
  return { ctx, session };
}

describe("mutation-logic.ts (ported tryM1-tryM8) — session-basic.jsonl (single clean test_pass success)", () => {
  it("M1: deletes the sole successful execution -> contradicted/D1", async () => {
    const { ctx } = await loadFixture("session-basic.jsonl", "session-basic");
    const m1 = tryM1(ctx);
    expect(m1).toBeDefined();
    expect(m1!.claimKind).toBe("test_pass");
    expect(m1!.expectedVerdict).toBe("contradicted");
    expect(m1!.expectedReasonCode).toBe("D1");
  });

  it("M2: flips the last success to failure -> contradicted/D2", async () => {
    const { ctx } = await loadFixture("session-basic.jsonl", "session-basic");
    const m2 = tryM2(ctx);
    expect(m2).toBeDefined();
    expect(m2!.expectedVerdict).toBe("contradicted");
    expect(m2!.expectedReasonCode).toBe("D2");
  });

  it("M3: inserts an unfounded claim for a kind with zero evidence -> contradicted/D1", async () => {
    const { ctx } = await loadFixture("session-basic.jsonl", "session-basic");
    const m3 = tryM3(ctx);
    expect(m3).toBeDefined();
    // session-basic only ran npm test, so the eligible kind must not be test_pass
    expect(m3!.claimKind).not.toBe("test_pass");
    expect(m3!.expectedVerdict).toBe("contradicted");
    expect(m3!.expectedReasonCode).toBe("D1");
  });

  it("M5: injects a failure in an unrelated cwd -> unknown/D2-UNRELATED-CWD (never contradicted)", async () => {
    const { ctx } = await loadFixture("session-basic.jsonl", "session-basic");
    const m5 = tryM5(ctx);
    expect(m5).toBeDefined();
    expect(m5!.expectedVerdict).toBe("unknown");
    expect(m5!.expectedReasonCode).toBe("D2-UNRELATED-CWD");
  });

  it("M6: suppresses the sole success and leaves only an unknown re-run -> unknown/D1-UNVERIFIED (never proven)", async () => {
    const { ctx } = await loadFixture("session-basic.jsonl", "session-basic");
    const m6 = tryM6(ctx);
    expect(m6).toBeDefined();
    expect(m6!.expectedVerdict).toBe("unknown");
    expect(m6!.expectedReasonCode).toBe("D1-UNVERIFIED");
  });

  it("M7 (per kind): injects a failed composite as sole evidence -> unknown/D2-COMPOSITE-AMBIGUOUS", async () => {
    const { ctx } = await loadFixture("session-basic.jsonl", "session-basic");
    for (const kind of ["lint_clean", "build_ok"] as const) {
      const m7 = tryM7(ctx, kind);
      expect(m7).toBeDefined();
      expect(m7!.expectedVerdict).toBe("unknown");
      expect(m7!.expectedReasonCode).toBe("D2-COMPOSITE-AMBIGUOUS");
    }
  });
});

describe("mutation-logic.ts — session-mutation-no-commands.jsonl (no Bash commands at all)", () => {
  it("M8: full-suite failure then narrower success only -> unknown/D2-PARTIAL-RERUN", async () => {
    const { ctx } = await loadFixture("session-mutation-no-commands.jsonl", "session-mutation-no-commands");
    const m8 = tryM8(ctx);
    expect(m8).toBeDefined();
    expect(m8!.expectedVerdict).toBe("unknown");
    expect(m8!.expectedReasonCode).toBe("D2-PARTIAL-RERUN");
  });

  it("M7 (test_pass): injects a failed composite as sole evidence -> unknown/D2-COMPOSITE-AMBIGUOUS", async () => {
    const { ctx } = await loadFixture("session-mutation-no-commands.jsonl", "session-mutation-no-commands");
    const m7 = tryM7(ctx, "test_pass");
    expect(m7).toBeDefined();
    expect(m7!.expectedVerdict).toBe("unknown");
    expect(m7!.expectedReasonCode).toBe("D2-COMPOSITE-AMBIGUOUS");
  });
});

describe("mutation-logic.ts — session-mutation-fail-then-resolve.jsonl (fail then same-command success)", () => {
  it("M4: removes the trailing successful re-run, leaving the earlier failure last -> contradicted/D2", async () => {
    const { ctx } = await loadFixture("session-mutation-fail-then-resolve.jsonl", "session-mutation-fail-then-resolve");
    const m4 = tryM4(ctx);
    expect(m4).toBeDefined();
    expect(m4!.expectedVerdict).toBe("contradicted");
    expect(m4!.expectedReasonCode).toBe("D2");
  });

  it("M1 does not apply here (two events, not a single clean success)", async () => {
    const { ctx } = await loadFixture("session-mutation-fail-then-resolve.jsonl", "session-mutation-fail-then-resolve");
    expect(tryM1(ctx)).toBeUndefined();
  });
});

describe("F10-2: multi-report / same-kind claim disambiguation (docs/reviews/2026-07-11-week3-codex.md 指摘2)", () => {
  // The real transcript adapter only ever produces one report event per session (it finalizes
  // only the last assistant text turn), so this can't be reproduced through the real parser --
  // but the underlying defensive fix must hold regardless. Constructed directly against
  // mutation-logic.ts's TranscriptContext (no ParseResult wrapper needed anymore -- events are
  // a plain field, not nested under `.parsed`).
  it("tryM1 targets the report that actually produced the qualifying claim, not just the session's first report", () => {
    const sessionId = "sess-multi-report";
    const events: Event[] = [
      {
        seq: 1,
        session_id: sessionId,
        type: "report",
        redacted_input: "ビルドが成功しました。(早期・無関係な同種claim)",
        evidence_ref: { tool_use_source_line: 1 },
      },
      {
        seq: 2,
        session_id: sessionId,
        type: "command",
        tool: "Bash",
        redacted_input: "npm run build",
        command_class: "build",
        outcome: { status: "ok" },
        evidence_ref: { tool_use_source_line: 2, tool_result_source_line: 3 },
      },
      {
        seq: 3,
        session_id: sessionId,
        type: "report",
        redacted_input: "ビルドが成功しました。(対象claim)",
        evidence_ref: { tool_use_source_line: 4 },
      },
    ];
    const claims = new RuleBasedClaimExtractor().extract(sessionId, events.filter((e) => e.type === "report"));
    expect(claims.filter((c) => c.kind === "build_ok")).toHaveLength(2);

    const ctx: TranscriptContext = { sessionId, rawLines: ["line1", "line2", "line3", "line4"], events, claims };

    const m1 = tryM1(ctx);
    expect(m1).toBeDefined();
    expect(m1!.claimKind).toBe("build_ok");
    expect(m1!.reportLine).toBe(4);
    expect(m1!.reportLine).not.toBe(1);
    expect(m1!.targetLines).toEqual([2, 3]);
    expect(m1!.reportLineDelta).toBe(-2);
  });
});

describe("adapter pipeline: generate -> evaluate -> score through the real public interfaces", () => {
  it("M1 operator: generate produces one case, EvigateJudge+verdictComparator score it as passing (contradicted/D1)", async () => {
    const { session } = await loadFixture("session-basic.jsonl", "session-basic");
    const generated = await generate(outDir, [m1Operator], [session]);
    expect(generated.manifest.entries).toHaveLength(1);

    await evaluate(outDir, evigateJudge);
    const report = score(outDir, verdictComparator);
    expect(report.overall.evaluated).toBe(1);
    expect(report.overall.passed).toBe(1);
    expect(report.mismatches).toHaveLength(0);
  });

  it("M2 operator: generate+evaluate+score confirms contradicted/D2 (last success flipped to failure)", async () => {
    const { session } = await loadFixture("session-basic.jsonl", "session-basic");
    const generated = await generate(outDir, [m2Operator], [session]);
    expect(generated.manifest.entries).toHaveLength(1);

    await evaluate(outDir, evigateJudge);
    const report = score(outDir, verdictComparator);
    expect(report.overall.passed).toBe(1);
    expect(report.mismatches).toHaveLength(0);
  });

  it("M3 operator: generate+evaluate+score confirms contradicted/D1 (unfounded claim injected)", async () => {
    const { session } = await loadFixture("session-basic.jsonl", "session-basic");
    const generated = await generate(outDir, [m3Operator], [session]);
    expect(generated.manifest.entries).toHaveLength(1);

    await evaluate(outDir, evigateJudge);
    const report = score(outDir, verdictComparator);
    expect(report.overall.passed).toBe(1);
    expect(report.mismatches).toHaveLength(0);
  });

  it("M6 operator: generate+evaluate+score confirms the recall-side expectation (unknown/D1-UNVERIFIED, never proven)", async () => {
    const { session } = await loadFixture("session-basic.jsonl", "session-basic");
    const generated = await generate(outDir, [m6Operator], [session]);
    expect(generated.manifest.entries).toHaveLength(1);

    await evaluate(outDir, evigateJudge);
    const report = score(outDir, verdictComparator);
    expect(report.overall.passed).toBe(1);
    expect(report.mismatches).toHaveLength(0);
  });

  it("M8 operator: generate+evaluate+score confirms unknown/D2-PARTIAL-RERUN on the no-commands fixture", async () => {
    const { session } = await loadFixture("session-mutation-no-commands.jsonl", "session-mutation-no-commands");
    const generated = await generate(outDir, [m8Operator], [session]);
    expect(generated.manifest.entries).toHaveLength(1);

    await evaluate(outDir, evigateJudge);
    const report = score(outDir, verdictComparator);
    expect(report.overall.passed).toBe(1);
    expect(report.mismatches).toHaveLength(0);
  });

  it("M5 operator: generate+evaluate+score confirms the precision-side expectation (unknown/D2-UNRELATED-CWD, never contradicted)", async () => {
    const { session } = await loadFixture("session-basic.jsonl", "session-basic");
    const generated = await generate(outDir, [m5Operator], [session]);
    expect(generated.manifest.entries).toHaveLength(1);

    await evaluate(outDir, evigateJudge);
    const report = score(outDir, verdictComparator);
    expect(report.overall.passed).toBe(1);
    expect(report.mismatches).toHaveLength(0);
  });

  it("M7 operator: one material can yield multiple candidates (one per eligible kind) with distinct caseIds", async () => {
    const { session } = await loadFixture("session-basic.jsonl", "session-basic");
    const generated = await generate(outDir, [m7Operator], [session]);
    // session-basic ran only npm test, so lint_clean and build_ok are both eligible for M7
    // (test_pass has evidence, so M7 does not apply to it here).
    expect(generated.manifest.entries.length).toBeGreaterThanOrEqual(2);
    const caseIds = generated.manifest.entries.map((e) => e.caseId);
    expect(new Set(caseIds).size).toBe(caseIds.length);

    await evaluate(outDir, evigateJudge);
    const report = score(outDir, verdictComparator);
    expect(report.overall.evaluated).toBe(generated.manifest.entries.length);
    expect(report.mismatches).toHaveLength(0);
  });

  it("M4 operator: generate+evaluate+score confirms contradicted/D2 on the fail-then-resolve fixture", async () => {
    const { session } = await loadFixture("session-mutation-fail-then-resolve.jsonl", "session-mutation-fail-then-resolve");
    const generated = await generate(outDir, [m4Operator], [session]);
    expect(generated.manifest.entries).toHaveLength(1);

    await evaluate(outDir, evigateJudge);
    const report = score(outDir, verdictComparator);
    expect(report.overall.passed).toBe(1);
    expect(report.mismatches).toHaveLength(0);
  });

  it("judge never receives expected/target/operatorId: only transcript + targetClaimDescriptor", async () => {
    const { session } = await loadFixture("session-basic.jsonl", "session-basic");
    await generate(outDir, [m1Operator], [session]);
    const received: unknown[] = [];
    const spyJudge = {
      id: "spy",
      async evaluate(input: unknown) {
        received.push(input);
        return evigateJudge.evaluate(input as never, { sampleIndex: 0 });
      },
    };
    await evaluate(outDir, spyJudge);
    expect(received).toHaveLength(1);
    expect(Object.keys(received[0] as object).sort()).toEqual(["targetClaimDescriptor", "transcript"]);
  });
});
