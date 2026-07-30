// Shared DTOs for the acyclic-eval adapter. Kept deliberately narrow (sol design review):
// - TSource carries only what mutation-logic.ts's structural queries need -- never the Store,
//   never a real filesystem path (both would make the corpus non-JSON-serializable and would
//   let an operator reach outside acyclic-eval's API surface toward live infrastructure).
// - TCaseInput never carries expected/operator metadata -- only what EvigateJudge needs to
//   evaluate one case, and never a full Verdict from the DB.

import type { Claim, Event, Verdict } from "../schema.js";

/**
 * One corpus session's minimal parsed snapshot: session id, raw transcript lines (for
 * mutation-logic.ts's line-level edits), and pre-parsed events/claims (for its structural
 * queries). No Store, no real filesystem path -- this is the whole reason it's JSON-compatible
 * and safe to pass through acyclic-eval's generate() as TSource.
 */
export interface EvigateSourceSession {
  readonly sessionId: string;
  /** 1-indexed: rawLines[n-1] is the raw text of physical line n. */
  readonly rawLines: readonly string[];
  readonly events: readonly Event[];
  /** Extracted once at corpus-build time (see corpus.ts) -- never re-extracted at evaluation time. */
  readonly claims: readonly Claim[];
}

/**
 * Identifies which claim EvigateJudge should evaluate, and carries just enough to do so
 * without a Store. `reportPhysicalLine` is the authoritative anchor: the Judge re-parses the
 * mutant transcript and re-derives `turn` (the report event's seq) from it fresh, rather than
 * trusting a turn number computed at generation time against a possibly-different parser
 * version. `turn` and `claimText` are carried for traceability/debugging in reports only --
 * detectors.ts's D1/D2 logic never reads Claim.text, and never reads Claim.turn from anywhere
 * but the report event the Judge itself just found. `cwd` IS load-bearing (detectors.ts scopes
 * evidence to the claim's cwd, F2) and is computed from the pre-mutation parse, which is valid
 * because no M1-M8 operator ever changes the target report's own cwd.
 */
export interface TargetClaimDescriptor {
  readonly kind: "test_pass" | "lint_clean" | "build_ok";
  readonly turn: number;
  readonly reportPhysicalLine: number;
  readonly claimText: string;
  readonly cwd?: string;
}

export interface EvigateCaseInput {
  readonly transcript: string;
  readonly targetClaimDescriptor: TargetClaimDescriptor;
}

export interface ExpectedVerdict {
  readonly verdict: Verdict["verdict"];
  readonly reasonCode: string;
}

/** `target_missing`: the mutant transcript no longer has a report event at the expected physical line. */
export type ActualVerdict = { readonly verdict: Verdict["verdict"]; readonly reasonCode: string } | { readonly kind: "target_missing" };
