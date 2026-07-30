// Structural self-check, ported from the accept/reject half of
// src/mutation-runner.ts's `selfValidateAndBuild` (F10-1: never compares against a detector
// verdict -- only parseable / content-actually-changed / target-claim-extractable checks).
//
// Two differences from the original:
// - No session-id rewrite (rewriteSessionId): the new EvigateJudge never uses a Store/DB, so
//   there is no ingest collision to avoid by giving each mutant a distinct session id.
// - Reads its inputs from the already-built MutantCandidate (candidate.input.transcript,
//   candidate.input.targetClaimDescriptor, candidate.trace.expectedLineCountDelta) rather than
//   from a MutationOutput passed directly -- acyclic-eval's generate() calls selfValidate(material,
//   candidate) after mutate() has already produced the full candidate.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseClaudeCodeTranscript } from "../adapters/claude-code-transcript.js";
import { RuleBasedClaimExtractor } from "../claims.js";
import type { Material, MutantCandidate, ValidationResult } from "acyclic-eval";
import type { EvigateCaseInput, EvigateSourceSession, ExpectedVerdict } from "./types.js";

export async function selfValidateMutation(
  material: Material<EvigateSourceSession>,
  candidate: MutantCandidate<EvigateCaseInput, ExpectedVerdict>,
): Promise<ValidationResult> {
  const originalRawLines = material.source.rawLines;
  const mutatedContent = candidate.input.transcript;
  const mutatedLineCount = mutatedContent.split("\n").length;
  const expectedLineCountDelta = candidate.trace.expectedLineCountDelta as number;

  const actualLineCountDelta = mutatedLineCount - originalRawLines.length;
  if (actualLineCountDelta !== expectedLineCountDelta) {
    return {
      valid: false,
      reason: `structural check failed: line count delta was ${actualLineCountDelta}, expected ${expectedLineCountDelta}`,
    };
  }
  if (mutatedContent === originalRawLines.join("\n")) {
    return { valid: false, reason: "structural check failed: mutatedLines is identical to the original (no-op mutation)" };
  }

  const tmpDir = mkdtempSync(path.join(tmpdir(), "evigate-eval-adapter-selfcheck-"));
  const tmpFile = path.join(tmpDir, "mutant.jsonl");
  try {
    writeFileSync(tmpFile, mutatedContent);
    const parsed = await parseClaudeCodeTranscript(tmpFile);

    const newReportLine = candidate.input.targetClaimDescriptor.reportPhysicalLine;
    const targetReport = parsed.events.find((e) => e.type === "report" && e.evidence_ref.tool_use_source_line === newReportLine);
    if (!targetReport) {
      return {
        valid: false,
        reason: `structural check failed: no report event found at expected post-mutation physical line ${newReportLine}`,
      };
    }

    const reportEvents = parsed.events.filter((e) => e.type === "report");
    const claims = new RuleBasedClaimExtractor().extract(material.source.sessionId, reportEvents);
    const claimKind = candidate.input.targetClaimDescriptor.kind;
    const claim = claims.find((c) => c.kind === claimKind && c.turn === targetReport.seq);
    if (!claim) {
      return {
        valid: false,
        reason:
          `structural check failed: no ${claimKind} claim extracted at turn ${targetReport.seq} ` +
          `(post-mutation report line ${newReportLine})`,
      };
    }

    return { valid: true };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
