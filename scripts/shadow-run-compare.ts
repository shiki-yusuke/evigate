#!/usr/bin/env node
// Regression baseline check for the acyclic-eval adapter (src/eval-adapters/).
//
// This started as a shadow-run comparison against the pre-adapter pipeline
// (src/mutate.ts / src/mutation-runner.ts / src/mutation-eval.ts, auditSession-based), run
// case by case against the real corpus DB before that pipeline was deleted. That comparison
// passed cleanly (see the "scripts: shadow-run-compare.ts" and the following "delete the
// pre-adapter pipeline" commits in git history for the full case-level diff and the exact
// result): operator-level counts M1=3 M2=4 M3=19 M4=0 M5=19 M6=3 M7=51 M8=14 matched exactly,
// and all 113 cases matched on target_lines, expected verdict/reasonCode, mutated-transcript
// content (normalized for two documented non-semantic differences), and actual verdict/
// reasonCode. With the old pipeline now deleted, there is nothing left to diff against --
// so this script keeps the same operator-count/pass-rate expectations as a hardcoded baseline
// captured from that verified run, for ongoing regression protection (spec: "将来の回帰にも
// 使える"). A drop in any operator's count, or any case starting to fail, means either the
// corpus changed (expected -- update EXPECTED_OPERATOR_COUNTS deliberately) or the adapter
// regressed (investigate).
//
// Usage: npx tsc -p tsconfig.scripts.json && node dist-scripts/scripts/shadow-run-compare.js [--db ./evigate.db]
// (a separate tsconfig is needed because this script spans both src/ and the installed
// acyclic-eval package with a different rootDir than the main src-only build -- see
// tsconfig.scripts.json. Also needs a copy of fixtures/ under dist-scripts/ if this ever
// touches fixture-derived corpus data; the real corpus path does not.)

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generate, evaluate, score } from "acyclic-eval";
import { Store } from "../src/store.js";
import { buildEvigateCorpus } from "../src/eval-adapters/corpus.js";
import { evigateMutationOperators } from "../src/eval-adapters/operators.js";
import { evigateJudge } from "../src/eval-adapters/judge.js";
import { verdictComparator } from "../src/eval-adapters/comparator.js";

/** Captured from the verified shadow-run against the pre-adapter pipeline -- see this file's module doc comment. */
const EXPECTED_OPERATOR_COUNTS: Record<string, number> = {
  M1: 3,
  M2: 4,
  M3: 19,
  M4: 0,
  M5: 19,
  M6: 3,
  M7: 51,
  M8: 14,
};

function parseDbFlag(argv: string[]): string {
  const idx = argv.indexOf("--db");
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1]!;
  return "./evigate.db";
}

async function main(): Promise<void> {
  const dbPath = parseDbFlag(process.argv.slice(2));
  const workDir = mkdtempSync(path.join(tmpdir(), "evigate-adapter-regression-"));
  let exitCode = 0;

  try {
    console.log(`Adapter regression check against ${dbPath}\n`);

    const store = new Store(dbPath);
    const { corpus, unresolvedSources, rawFallbackSessions } = await buildEvigateCorpus(store);
    store.close();

    const generated = await generate(workDir, evigateMutationOperators, corpus);
    await evaluate(workDir, evigateJudge);
    const report = score(workDir, verdictComparator);

    const byOperator: Record<string, number> = {};
    for (const entry of generated.manifest.entries) byOperator[entry.operatorId] = (byOperator[entry.operatorId] ?? 0) + 1;

    console.log("Operator-level counts:");
    console.log("| operator | expected | actual | match |");
    console.log("|---|---|---|---|");
    let countsMatch = true;
    for (const op of Object.keys(EXPECTED_OPERATOR_COUNTS).sort()) {
      const expected = EXPECTED_OPERATOR_COUNTS[op]!;
      const actual = byOperator[op] ?? 0;
      const ok = expected === actual;
      if (!ok) countsMatch = false;
      console.log(`| ${op} | ${expected} | ${actual} | ${ok ? "OK" : "MISMATCH"} |`);
    }

    console.log(`\nOverall: ${report.overall.passed}/${report.overall.evaluated} passed (infra_error=${report.overall.infraError})`);
    if (report.mismatches.length > 0) {
      console.log(`\nMismatches (${report.mismatches.length}):`);
      for (const m of report.mismatches) console.log(`  - ${m.caseId}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.actual)}`);
    }
    if (unresolvedSources.length > 0) {
      console.log(`\n[warn] ${unresolvedSources.length} corpus session(s) unresolved (excluded from this run):`);
      for (const u of unresolvedSources) console.log(`  - ${u.sessionId}: ${u.reason}`);
    }
    if (rawFallbackSessions.length > 0) {
      console.log(`\n[info] ${rawFallbackSessions.length} session(s) fell back to the raw transcript (no anonymized export).`);
    }

    const allPassed = report.overall.evaluated > 0 && report.overall.passed === report.overall.evaluated && report.overall.infraError === 0;
    const ok = countsMatch && allPassed;
    console.log(`\nREGRESSION CHECK: ${ok ? "PASS" : "FAIL"}`);
    if (!ok) exitCode = 1;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  process.exitCode = exitCode;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
