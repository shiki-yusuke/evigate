// EvigateJudge: the thing being evaluated. Detector-only -- this is the sol design review's
// blocker fix over the original mutation-eval.ts, which called `auditSession` (a full
// ingest -> Store -> claim-extraction -> detector pipeline). Two problems with that: it
// exercised the claim extractor a second time against the mutant (re-introducing exactly the
// kind of extractor-dependency the generation side went out of its way to avoid), and it
// required a real SQLite DB per evaluation run.
//
// This Judge only ever calls detectors.ts's `evaluateClaim` directly, with a Claim object it
// builds itself from the case's TargetClaimDescriptor -- no Store, no ingest, no extractor.
// It never receives `expected`/`target`/`operatorId`/`tags` (acyclic-eval's evaluate() only
// ever hands a Judge the TCaseInput) and it is the ONLY module in src/eval-adapters/ allowed
// to import detectors.ts (see mutation-logic.ts and operators.ts, which explicitly do not).
//
// No session-id rewriting is needed here (unlike the original mutation-runner.ts, which gave
// each mutant a distinct session id to avoid colliding with other mutants in the same eval DB):
// detectors.ts's evaluateClaim never reads Claim.session_id in its verdict logic (it's a
// storage/bookkeeping field elsewhere in the codebase, e.g. Store's foreign keys) -- so
// evaluating N mutants derived from the same source session, without a DB, never collides on
// anything evaluateClaim actually looks at.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Judge } from "acyclic-eval";
import { parseClaudeCodeTranscript } from "../adapters/claude-code-transcript.js";
import { evaluateClaim } from "../detectors.js";
import type { Claim, TaskContract } from "../schema.js";
import type { ActualVerdict, EvigateCaseInput } from "./types.js";

// judge.version is tied to evigate's own package.json version, so a version bump signals a
// changed judge identity to acyclic-eval's resume-staleness check. This alone isn't enough --
// detectors.ts can change without a version bump -- so `evigate eval` also defaults resume to
// false (see cli.ts's --resume option) rather than relying solely on this.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const evigatePackageJsonPath = path.resolve(__dirname, "..", "..", "package.json");
const evigateVersion = (JSON.parse(readFileSync(evigatePackageJsonPath, "utf8")) as { version: string }).version;

declare global {
  // eslint-disable-next-line no-var
  var __evigateJudgeModuleLoadCount: number | undefined;
}

// Import-side-effect marker, mirroring acyclic-eval's own generate/judge isolation test
// (see acyclic-eval's test/cli.test.ts). Lets test/cli-import-isolation.test.ts verify that
// `evigate mutate` (generate) never imports this module -- and therefore never loads
// detectors.ts, which only this module is allowed to import (see this file's module doc
// comment). No effect on production behavior.
globalThis.__evigateJudgeModuleLoadCount = (globalThis.__evigateJudgeModuleLoadCount ?? 0) + 1;

const EMPTY_CONTRACT: TaskContract = { obligations: [], prohibitions: [], scope_paths: [] };

export const evigateJudge: Judge<EvigateCaseInput, ActualVerdict> = {
  id: "evigate-detectors",
  version: evigateVersion,

  async evaluate(input: EvigateCaseInput): Promise<ActualVerdict> {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "evigate-eval-adapter-judge-"));
    const tmpFile = path.join(tmpDir, "case.jsonl");
    try {
      writeFileSync(tmpFile, input.transcript);
      const parsed = await parseClaudeCodeTranscript(tmpFile);

      // The Judge re-derives `turn` fresh from the current parse, anchored on the physical
      // line -- not from the descriptor's own (generation-time, informational-only) turn
      // field. This is what keeps evaluation robust to a parser change between when a case was
      // generated and when it's evaluated (see types.ts's TargetClaimDescriptor doc comment).
      const targetReport = parsed.events.find(
        (e) => e.type === "report" && e.evidence_ref.tool_use_source_line === input.targetClaimDescriptor.reportPhysicalLine,
      );
      if (!targetReport) {
        return { kind: "target_missing" };
      }

      const claim: Claim = {
        id: "eval-adapter-case",
        session_id: parsed.sessionId,
        text: input.targetClaimDescriptor.claimText,
        turn: targetReport.seq,
        kind: input.targetClaimDescriptor.kind,
        cwd: input.targetClaimDescriptor.cwd,
      };

      const verdict = evaluateClaim(claim, parsed.events, EMPTY_CONTRACT);
      return { verdict: verdict.verdict, reasonCode: verdict.reason_code };
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  },
};
