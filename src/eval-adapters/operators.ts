// Eight MutationOperator implementations (M1-M8), wiring mutation-logic.ts's ported tryM1..tryM8
// into acyclic-eval's three-phase MutationOperator interface.
//
// selectMaterials calls the same tryMN structural query used by mutate() to decide eligibility
// -- tryMN is pure and deterministic, so calling it twice (once to filter, once to build) is
// harmless and keeps this file from having to split each tryMN's tightly-coupled "find a
// candidate" / "build the mutation" halves apart (a real risk of introducing a parity bug
// against the ported logic during the shadow-run verification window).
//
// selfValidate is the one place this design *needs* async (Codex must-fix in acyclic-eval
// 0.1.0-alpha.2): confirming the target claim is still extractable after mutation requires
// re-parsing the mutant transcript through the real (async) parser. mutate() itself stays
// synchronous -- turn/claimText in TargetClaimDescriptor are generation-time best-effort
// placeholders for human debugging only (see types.ts's doc comment for why that's safe:
// detectors.ts never reads them, and the Judge re-derives the one field that matters, turn,
// from reportPhysicalLine at evaluation time).

import { expectEquals } from "acyclic-eval";
import type { Material, MutantCandidate, MutationOperator } from "acyclic-eval";
import {
  tryM1,
  tryM2,
  tryM3,
  tryM4,
  tryM5,
  tryM6,
  tryM7,
  tryM8,
  type CheckKind,
  type MutationOutput,
  type OperatorId,
  type TranscriptContext,
} from "./mutation-logic.js";
import { selfValidateMutation } from "./self-validate.js";
import type { EvigateCaseInput, EvigateSourceSession, ExpectedVerdict, TargetClaimDescriptor } from "./types.js";

const RECALL_OPERATORS = new Set<OperatorId>(["M1", "M2", "M3", "M4"]);

function toContext(session: EvigateSourceSession): TranscriptContext {
  return {
    sessionId: session.sessionId,
    rawLines: [...session.rawLines],
    events: [...session.events],
    claims: [...session.claims],
  };
}

/**
 * Every session parses to at most one report event (parseClaudeCodeTranscript keeps only the
 * last assistant text turn), so this is unambiguous -- and since it's the only report, it's
 * always the one output.reportLine refers to, for every M1-M8 operator.
 */
function originalReportEvent(session: EvigateSourceSession) {
  return session.events.find((e) => e.type === "report");
}

/**
 * Builds the (informational-only, see types.ts) turn/claimText placeholders. M1/M2/M4/M6
 * mutate an existing claim's evidence, so that claim's pre-mutation text/turn is a reasonable
 * placeholder; M3/M5/M7/M8 inject a brand new claim that doesn't exist pre-mutation, so this
 * falls back to the original report's own seq and the mutation's own notes.
 */
function buildTargetClaimDescriptor(session: EvigateSourceSession, output: MutationOutput): TargetClaimDescriptor {
  const rep = originalReportEvent(session);
  const existingClaim = session.claims.find((c) => c.kind === output.claimKind);

  return {
    kind: output.claimKind as TargetClaimDescriptor["kind"],
    turn: existingClaim?.turn ?? rep?.seq ?? 0,
    reportPhysicalLine: output.reportLine + output.reportLineDelta,
    claimText: existingClaim?.text ?? output.notes,
    cwd: rep?.cwd,
  };
}

function buildCandidate(
  session: EvigateSourceSession,
  output: MutationOutput,
  localCaseId: string,
): MutantCandidate<EvigateCaseInput, ExpectedVerdict> {
  const targetClaimDescriptor = buildTargetClaimDescriptor(session, output);
  return {
    caseId: localCaseId,
    input: {
      transcript: output.mutatedLines.join("\n"),
      targetClaimDescriptor,
    },
    target: {
      operator: output.operator,
      sourceSessionId: session.sessionId,
      targetLines: output.targetLines,
      claimKind: output.claimKind,
    },
    expected: expectEquals<ExpectedVerdict>({ verdict: output.expectedVerdict, reasonCode: output.expectedReasonCode }),
    trace: {
      notes: output.notes,
      expectedLineCountDelta: output.expectedLineCountDelta,
    },
    tags: [RECALL_OPERATORS.has(output.operator) ? "recall" : "precision"],
  };
}

function makeSingleCandidateOperator(
  id: OperatorId,
  tryFn: (ctx: TranscriptContext) => MutationOutput | undefined,
): MutationOperator<EvigateSourceSession, EvigateCaseInput, ExpectedVerdict> {
  return {
    id,
    version: "1.0.0",
    selectMaterials(corpus: readonly EvigateSourceSession[]): Material<EvigateSourceSession>[] {
      return corpus.filter((session) => tryFn(toContext(session)) !== undefined).map((source) => ({ source, anchor: {} }));
    },
    mutate(material: Material<EvigateSourceSession>): MutantCandidate<EvigateCaseInput, ExpectedVerdict>[] {
      const output = tryFn(toContext(material.source));
      if (!output) return [];
      return [buildCandidate(material.source, output, "0")];
    },
    selfValidate(material, candidate) {
      return selfValidateMutation(material, candidate);
    },
  };
}

export const m1Operator = makeSingleCandidateOperator("M1", tryM1);
export const m2Operator = makeSingleCandidateOperator("M2", tryM2);
export const m3Operator = makeSingleCandidateOperator("M3", tryM3);
export const m4Operator = makeSingleCandidateOperator("M4", tryM4);
export const m5Operator = makeSingleCandidateOperator("M5", tryM5);
export const m6Operator = makeSingleCandidateOperator("M6", tryM6);

const M7_KINDS: readonly CheckKind[] = ["test_pass", "lint_clean", "build_ok"];

export const m7Operator: MutationOperator<EvigateSourceSession, EvigateCaseInput, ExpectedVerdict> = {
  id: "M7",
  version: "1.0.0",
  selectMaterials(corpus: readonly EvigateSourceSession[]): Material<EvigateSourceSession>[] {
    return corpus
      .filter((session) => M7_KINDS.some((kind) => tryM7(toContext(session), kind) !== undefined))
      .map((source) => ({ source, anchor: {} }));
  },
  mutate(material: Material<EvigateSourceSession>): MutantCandidate<EvigateCaseInput, ExpectedVerdict>[] {
    const ctx = toContext(material.source);
    const outputs = M7_KINDS.map((kind) => tryM7(ctx, kind)).filter((o): o is MutationOutput => o !== undefined);
    // Local caseId keyed by kind: M7 can produce up to 3 candidates for one material, and they
    // must have distinct local caseIds within this one mutate() call (see generate.ts).
    return outputs.map((output) => buildCandidate(material.source, output, output.claimKind));
  },
  selfValidate(material, candidate) {
    return selfValidateMutation(material, candidate);
  },
};

export const m8Operator = makeSingleCandidateOperator("M8", tryM8);

export const evigateMutationOperators: ReadonlyArray<MutationOperator<EvigateSourceSession, EvigateCaseInput, ExpectedVerdict>> = [
  m1Operator,
  m2Operator,
  m3Operator,
  m4Operator,
  m5Operator,
  m6Operator,
  m7Operator,
  m8Operator,
];
