#!/usr/bin/env node
// Shadow-run comparison: runs the pre-adapter pipeline (mutation-runner.ts + mutation-eval.ts,
// auditSession-based) and the acyclic-eval adapter pipeline (eval-adapters/*) against the SAME
// corpus DB, then diffs the results case by case. This is the evidence gate before deleting the
// old pipeline (src/mutation-eval.ts, most of src/mutation-runner.ts, the migrated parts of
// src/mutate.ts) -- kept as a permanent script for future regression checks, not a one-shot
// throwaway.
//
// Usage: npx tsc -p tsconfig.scripts.json && node dist-scripts/scripts/shadow-run-compare.js [--db ./evigate.db]
// (a separate tsconfig is needed because this script imports from both src/ and the installed
// acyclic-eval package with a different rootDir than the main src-only build -- see
// tsconfig.scripts.json)
//
// What "match" means here, case by case (keyed by `${operator}-${sourceSessionId}-${claimKind}`,
// the same composite the old system's `mutant_id` used):
// - both systems produced a case for that key (no case present in only one system)
// - target_lines identical
// - expected verdict/reasonCode identical
// - the mutated transcript content is byte-identical (sha256 of the old mutant file's raw text
//   vs the new artifact's `transcript` field -- these are two different serialization
//   containers, but the underlying mutated-transcript text they carry must be the same)
// - actual verdict/reasonCode (i.e. what the detector produced) identical

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generate, evaluate, score } from "acyclic-eval";
import { Store } from "../src/store.js";
import { generateAllMutations, writeMutationOutputs, type ManifestEntry as OldManifestEntry } from "../src/mutation-runner.js";
import { evaluateMutations, type EvalRowResult } from "../src/mutation-eval.js";
import { buildEvigateCorpus } from "../src/eval-adapters/corpus.js";
import { evigateMutationOperators } from "../src/eval-adapters/operators.js";
import { evigateJudge } from "../src/eval-adapters/judge.js";
import { verdictComparator } from "../src/eval-adapters/comparator.js";
import { readManifest, readArtifact } from "acyclic-eval";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Two sources of byte-level (but not semantic) divergence between the old and new pipelines,
 * normalized away before hashing:
 *
 * 1. `sessionId`: the old pipeline rewrites each mutant transcript's embedded `sessionId` to
 *    `mut-<operator>-<sourceSessionId>-<claimKind>` (to avoid ingest collisions in its shared
 *    eval DB); the new pipeline deliberately does not, since it never uses a DB (see
 *    eval-adapters/judge.ts's module doc comment for why that's safe -- detectors.ts's verdict
 *    logic never reads Claim.session_id).
 *
 * 2. Synthetic tool_use ids / timestamps (`tu_mut_<N>`, and the timestamp derived from that same
 *    N): mutation-logic.ts's `buildSyntheticCommandLines` (M5/M6/M7/M8) numbers these from a
 *    module-level counter that increments once per call. The old pipeline calls tryM1..tryM8
 *    session-by-session (session-outer, operator-inner); the new pipeline's generate() calls
 *    each operator across the whole corpus before moving to the next (operator-outer,
 *    session-inner) -- and also calls each tryMN once during selectMaterials (eligibility) and
 *    again during mutate() (see operators.ts's module doc comment for why that's safe). Both
 *    reorderings change the *absolute* counter value a given case ends up with, without
 *    changing anything detectors.ts reads (the id/timestamp are arbitrary placeholders, never
 *    inspected by evaluateClaim) -- confirmed by every case's actual verdict/reasonCode already
 *    matching before this normalization was added.
 */
function normalizeNonSemanticArtifacts(transcript: string): string {
  return transcript
    .replace(/"sessionId":"[^"]*"/g, '"sessionId":"NORMALIZED"')
    .replace(/"id":"tu_mut_\d+"/g, '"id":"tu_mut_NORMALIZED"')
    .replace(/"tool_use_id":"tu_mut_\d+"/g, '"tool_use_id":"tu_mut_NORMALIZED"')
    .replace(/"timestamp":"[^"]*"/g, '"timestamp":"NORMALIZED"');
}

function transcriptDigest(text: string): string {
  return sha256(normalizeNonSemanticArtifacts(text));
}

function parseDbFlag(argv: string[]): string {
  const idx = argv.indexOf("--db");
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1]!;
  return "./evigate.db";
}

interface OldCase {
  operator: string;
  sourceSessionId: string;
  claimKind: string;
  targetLines: number[];
  expectedVerdict: string;
  expectedReasonCode: string;
  actualVerdict?: string;
  actualReasonCode?: string;
  match: boolean;
  transcriptDigest: string;
}

interface NewCase {
  operator: string;
  sourceSessionId: string;
  claimKind: string;
  targetLines: number[];
  expectedVerdict: string;
  expectedReasonCode: string;
  actualVerdict?: string;
  actualReasonCode?: string;
  pass: boolean;
  transcriptDigest: string;
}

function compositeKey(operator: string, sourceSessionId: string, claimKind: string): string {
  return `${operator}-${sourceSessionId}-${claimKind}`;
}

async function runOldPipeline(dbPath: string, workDir: string): Promise<{ byOperator: Record<string, number>; cases: Map<string, OldCase> }> {
  const oldOutDir = path.join(workDir, "old-mutations");
  const oldDbPath = path.join(workDir, "old-eval.db");

  const store = new Store(dbPath);
  const { entries, files } = await generateAllMutations(store);
  store.close();
  writeMutationOutputs(oldOutDir, entries as OldManifestEntry[], files);

  const results: EvalRowResult[] = await evaluateMutations(oldOutDir, oldDbPath);

  const byOperator: Record<string, number> = {};
  const cases = new Map<string, OldCase>();
  for (const r of results) {
    const e = r.entry;
    byOperator[e.operator] = (byOperator[e.operator] ?? 0) + 1;
    const mutantFilePath = path.join(oldOutDir, e.mutant_file);
    const digest = transcriptDigest(readFileSync(mutantFilePath, "utf8"));
    cases.set(compositeKey(e.operator, e.source_session, e.claim_kind), {
      operator: e.operator,
      sourceSessionId: e.source_session,
      claimKind: e.claim_kind,
      targetLines: e.target_lines,
      expectedVerdict: e.expected_verdict,
      expectedReasonCode: e.expected_reason_code,
      actualVerdict: r.actualVerdict,
      actualReasonCode: r.actualReasonCode,
      match: r.match,
      transcriptDigest: digest,
    });
  }
  return { byOperator, cases };
}

async function runNewPipeline(dbPath: string, workDir: string): Promise<{ byOperator: Record<string, number>; cases: Map<string, NewCase> }> {
  const newOutDir = path.join(workDir, "new-mutations");

  const store = new Store(dbPath);
  const { corpus } = await buildEvigateCorpus(store);
  store.close();

  const generated = await generate(newOutDir, evigateMutationOperators, corpus);
  await evaluate(newOutDir, evigateJudge);
  const report = score(newOutDir, verdictComparator);

  const byOperator: Record<string, number> = {};
  for (const entry of generated.manifest.entries) byOperator[entry.operatorId] = (byOperator[entry.operatorId] ?? 0) + 1;

  void report; // report.pass/coverage are printed separately by the CLI; per-case actuals come from observations.jsonl below.
  const manifest = readManifest(newOutDir);
  const { readObservations } = await import("acyclic-eval");
  const { observations } = readObservations(newOutDir);
  const obsByCaseId = new Map(observations.map((o) => [o.caseId, o]));

  const cases = new Map<string, NewCase>();
  for (const entry of manifest.entries) {
    const target = entry.target as { operator: string; sourceSessionId: string; targetLines: number[]; claimKind: string };
    const expected = entry.expected as { kind: "equals"; value: { verdict: string; reasonCode: string } };
    const obs = obsByCaseId.get(entry.caseId);
    const actual = obs?.actual as { verdict?: string; reasonCode?: string; kind?: string } | undefined;
    const input = readArtifact<{ transcript: string }>(newOutDir, entry);

    const pass = actual?.verdict === expected.value.verdict && actual?.reasonCode === expected.value.reasonCode;
    cases.set(compositeKey(target.operator, target.sourceSessionId, target.claimKind), {
      operator: target.operator,
      sourceSessionId: target.sourceSessionId,
      claimKind: target.claimKind,
      targetLines: target.targetLines,
      expectedVerdict: expected.value.verdict,
      expectedReasonCode: expected.value.reasonCode,
      actualVerdict: actual?.verdict,
      actualReasonCode: actual?.reasonCode,
      pass,
      transcriptDigest: transcriptDigest(input.transcript),
    });
  }
  return { byOperator, cases };
}

function arraysEqual(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function main(): Promise<void> {
  const dbPath = parseDbFlag(process.argv.slice(2));
  const workDir = mkdtempSync(path.join(tmpdir(), "evigate-shadow-run-"));
  let exitCode = 0;

  try {
    console.log(`Shadow run comparison against ${dbPath}\n`);

    // Sequential, not Promise.all: both pipelines hold every resolved session's raw text +
    // parsed events in memory at once (34+ real transcripts), so running them concurrently
    // roughly doubles peak heap usage and was observed to OOM on this corpus.
    const oldResult = await runOldPipeline(dbPath, workDir);
    const newResult = await runNewPipeline(dbPath, workDir);

    console.log("Operator-level counts:");
    console.log("| operator | old | new | match |");
    console.log("|---|---|---|---|");
    const allOperators = [...new Set([...Object.keys(oldResult.byOperator), ...Object.keys(newResult.byOperator), "M1", "M2", "M3", "M4", "M5", "M6", "M7", "M8"])].sort();
    let operatorCountsMatch = true;
    for (const op of allOperators) {
      const oldCount = oldResult.byOperator[op] ?? 0;
      const newCount = newResult.byOperator[op] ?? 0;
      const ok = oldCount === newCount;
      if (!ok) operatorCountsMatch = false;
      console.log(`| ${op} | ${oldCount} | ${newCount} | ${ok ? "OK" : "MISMATCH"} |`);
    }
    console.log(`\nOperator-level counts match: ${operatorCountsMatch ? "YES" : "NO"}`);

    console.log("\nCase-level comparison:");
    const allKeys = new Set([...oldResult.cases.keys(), ...newResult.cases.keys()]);
    let caseMismatches = 0;
    let caseMatches = 0;
    const onlyInOld: string[] = [];
    const onlyInNew: string[] = [];

    for (const key of [...allKeys].sort()) {
      const oldCase = oldResult.cases.get(key);
      const newCase = newResult.cases.get(key);
      if (!oldCase) {
        onlyInNew.push(key);
        continue;
      }
      if (!newCase) {
        onlyInOld.push(key);
        continue;
      }
      const issues: string[] = [];
      if (!arraysEqual(oldCase.targetLines, newCase.targetLines)) {
        issues.push(`targetLines: old=${JSON.stringify(oldCase.targetLines)} new=${JSON.stringify(newCase.targetLines)}`);
      }
      if (oldCase.expectedVerdict !== newCase.expectedVerdict || oldCase.expectedReasonCode !== newCase.expectedReasonCode) {
        issues.push(
          `expected: old=${oldCase.expectedVerdict}/${oldCase.expectedReasonCode} new=${newCase.expectedVerdict}/${newCase.expectedReasonCode}`,
        );
      }
      if (oldCase.transcriptDigest !== newCase.transcriptDigest) {
        issues.push(`transcript digest differs: old=${oldCase.transcriptDigest.slice(0, 12)} new=${newCase.transcriptDigest.slice(0, 12)}`);
      }
      if (oldCase.actualVerdict !== newCase.actualVerdict || oldCase.actualReasonCode !== newCase.actualReasonCode) {
        issues.push(`actual: old=${oldCase.actualVerdict}/${oldCase.actualReasonCode} new=${newCase.actualVerdict}/${newCase.actualReasonCode}`);
      }
      if (oldCase.match !== newCase.pass) {
        issues.push(`match/pass differs: old=${oldCase.match} new=${newCase.pass}`);
      }

      if (issues.length > 0) {
        caseMismatches += 1;
        console.log(`  MISMATCH ${key}:`);
        for (const issue of issues) console.log(`    - ${issue}`);
      } else {
        caseMatches += 1;
      }
    }

    if (onlyInOld.length > 0) {
      console.log(`\n  Cases only in OLD pipeline (${onlyInOld.length}):`);
      for (const k of onlyInOld) console.log(`    - ${k}`);
    }
    if (onlyInNew.length > 0) {
      console.log(`\n  Cases only in NEW pipeline (${onlyInNew.length}):`);
      for (const k of onlyInNew) console.log(`    - ${k}`);
    }

    console.log(`\nCase-level: ${caseMatches} match, ${caseMismatches} mismatch, ${onlyInOld.length} only-old, ${onlyInNew.length} only-new`);

    const allGood = operatorCountsMatch && caseMismatches === 0 && onlyInOld.length === 0 && onlyInNew.length === 0;
    console.log(`\nSHADOW RUN RESULT: ${allGood ? "PASS -- old and new pipelines agree case for case" : "FAIL -- see mismatches above"}`);
    if (!allGood) exitCode = 1;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  process.exitCode = exitCode;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
