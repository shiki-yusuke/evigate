#!/usr/bin/env node
// Case-level regression baseline check for the acyclic-eval adapter (src/eval-adapters/).
//
// This started as a shadow-run comparison against the pre-adapter pipeline
// (src/mutate.ts / src/mutation-runner.ts / src/mutation-eval.ts, auditSession-based), run
// case by case against the real corpus DB before that pipeline was deleted. That comparison
// passed cleanly: operator-level counts M1=3 M2=4 M3=19 M4=0 M5=19 M6=3 M7=51 M8=14 matched
// exactly, and all 113 cases matched on target_lines, expected verdict/reasonCode,
// mutated-transcript content (normalized for two documented non-semantic differences), and
// actual verdict/reasonCode. With the old pipeline now deleted, there's nothing left to diff
// against live -- so this script now diffs against a *committed baseline*
// (scripts/shadow-run-baseline.json) captured from that verified run, restoring case-level
// comparison (not just aggregate counts) for ongoing regression protection.
//
// The baseline intentionally does NOT include transcript content (real corpus data) -- only
// caseId, operator, target (includes the real sourceSessionId, an opaque UUID -- not sensitive
// content), expected, a normalized artifact digest (a sha256 hash; not reversible to the
// original transcript), and actual. See normalizeAndDigest() below for what's normalized out
// of the digest before hashing (the same two non-semantic differences documented in the
// original shadow-run commit).
//
// Usage (run from the repo root -- the baseline path and --db's default are both resolved
// against process.cwd()):
//
//   npx tsx scripts/shadow-run-compare.ts [--db ./evigate.db]
//     -- check mode (default): diffs the current run against scripts/shadow-run-baseline.json,
//        case by case. Exits non-zero on any mismatch, missing case, or extra case. This is the
//        easiest way to run it -- tsx resolves this script's and src/'s NodeNext-style ".js"
//        import specifiers straight to their ".ts" sources, so no build step is needed.
//   npx tsx scripts/shadow-run-compare.ts --db ./evigate.db --update-baseline
//     -- regenerates scripts/shadow-run-baseline.json from the current run. Use this
//        deliberately when the corpus changes on purpose (e.g. a session is added/removed) --
//        review the diff this produces before committing it, the same as any other test fixture
//        update.
//
// Alternative (no tsx, compiled): `npx tsc -p tsconfig.scripts.json && node dist-scripts/scripts/shadow-run-compare.js`.
// A separate tsconfig is needed here because this script spans both src/ and the installed
// acyclic-eval package with a different rootDir than the main src-only build. That extra
// rootDir depth also means dist-scripts/ needs its own copies of fixtures/ and package.json for
// two unrelated __dirname-relative lookups elsewhere in src/ to resolve correctly --
// redact-dictionary.ts's default dictionary path and eval-adapters/judge.ts's own package.json
// version lookup:
//   mkdir -p dist-scripts/fixtures && cp -r fixtures/. dist-scripts/fixtures/ && cp package.json dist-scripts/

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generate, evaluate, score, readManifest, readArtifact, readObservations } from "acyclic-eval";
import { Store } from "../src/store.js";
import { buildEvigateCorpus } from "../src/eval-adapters/corpus.js";
import { evigateMutationOperators } from "../src/eval-adapters/operators.js";
import { evigateJudge } from "../src/eval-adapters/judge.js";
import { verdictComparator } from "../src/eval-adapters/comparator.js";

// Resolved against the repo root (this script is documented to always be run from there), not
// against the compiled file's own location -- tsconfig.scripts.json's rootDir "." puts the
// compiled script one directory deeper (dist-scripts/scripts/) than a __dirname-relative path
// would expect, and the baseline needs to live in the real (repo-root) scripts/, not the build
// output.
const BASELINE_PATH = path.resolve(process.cwd(), "scripts", "shadow-run-baseline.json");

interface BaselineCase {
  caseId: string;
  operator: string;
  sourceSessionId: string;
  claimKind: string;
  targetLines: number[];
  expected: { verdict: string; reasonCode: string };
  /** sha256 of the mutated transcript, with non-semantic artifacts normalized out -- see module doc comment. */
  artifactDigest: string;
  actual: { verdict?: string; reasonCode?: string; kind?: string };
}

/**
 * Normalizes two sources of byte-level (but not semantic) divergence before hashing:
 * `sessionId` (this adapter never rewrites it, but keeping the normalization means the digest
 * stays stable even if that ever changes) and the synthetic `tu_mut_<N>` tool_use id/timestamp
 * mutation-logic.ts's `buildSyntheticCommandLines` numbers from a call-order-dependent counter
 * (M5/M6/M7/M8) -- neither is ever read by detectors.ts's verdict logic.
 */
function normalizeAndDigest(transcript: string): string {
  const normalized = transcript
    .replace(/"sessionId":"[^"]*"/g, '"sessionId":"NORMALIZED"')
    .replace(/"id":"tu_mut_\d+"/g, '"id":"tu_mut_NORMALIZED"')
    .replace(/"tool_use_id":"tu_mut_\d+"/g, '"tool_use_id":"tu_mut_NORMALIZED"')
    .replace(/"timestamp":"[^"]*"/g, '"timestamp":"NORMALIZED"');
  return createHash("sha256").update(normalized).digest("hex");
}

function parseFlags(argv: string[]): { dbPath: string; updateBaseline: boolean } {
  const dbIdx = argv.indexOf("--db");
  const dbPath = dbIdx !== -1 && argv[dbIdx + 1] ? argv[dbIdx + 1]! : "./evigate.db";
  return { dbPath, updateBaseline: argv.includes("--update-baseline") };
}

function loadBaseline(): BaselineCase[] | undefined {
  try {
    return JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as BaselineCase[];
  } catch {
    return undefined;
  }
}

function saveBaseline(cases: BaselineCase[]): void {
  const sorted = [...cases].sort((a, b) => a.caseId.localeCompare(b.caseId));
  writeFileSync(BASELINE_PATH, `${JSON.stringify(sorted, null, 2)}\n`);
}

async function runAdapter(dbPath: string, workDir: string): Promise<BaselineCase[]> {
  const store = new Store(dbPath);
  const { corpus } = await buildEvigateCorpus(store);
  store.close();

  await generate(workDir, evigateMutationOperators, corpus);
  await evaluate(workDir, evigateJudge);
  score(workDir, verdictComparator); // writes report.json/report.md; not otherwise needed here

  const manifest = readManifest(workDir);
  const { observations } = readObservations(workDir);
  const obsByCaseId = new Map(observations.map((o) => [o.caseId, o]));

  return manifest.entries.map((entry) => {
    const target = entry.target as { operator: string; sourceSessionId: string; targetLines: number[]; claimKind: string };
    const expected = entry.expected as { kind: "equals"; value: { verdict: string; reasonCode: string } };
    const obs = obsByCaseId.get(entry.caseId);
    const actual = (obs?.actual ?? {}) as { verdict?: string; reasonCode?: string; kind?: string };
    const input = readArtifact<{ transcript: string }>(workDir, entry);

    return {
      caseId: entry.caseId,
      operator: target.operator,
      sourceSessionId: target.sourceSessionId,
      claimKind: target.claimKind,
      targetLines: target.targetLines,
      expected: expected.value,
      artifactDigest: normalizeAndDigest(input.transcript),
      actual,
    };
  });
}

function actualEqual(a: BaselineCase["actual"], b: BaselineCase["actual"]): boolean {
  return a.verdict === b.verdict && a.reasonCode === b.reasonCode && a.kind === b.kind;
}

function arraysEqual(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function main(): Promise<void> {
  const { dbPath, updateBaseline } = parseFlags(process.argv.slice(2));
  const workDir = mkdtempSync(path.join(tmpdir(), "evigate-adapter-regression-"));
  let exitCode = 0;

  try {
    console.log(`Adapter regression check against ${dbPath}${updateBaseline ? " (updating baseline)" : ""}\n`);
    const current = await runAdapter(dbPath, workDir);

    if (updateBaseline) {
      saveBaseline(current);
      console.log(`Wrote ${current.length} case(s) to ${BASELINE_PATH}. Review the diff before committing it.`);
      return;
    }

    const baseline = loadBaseline();
    if (!baseline) {
      console.error(`No baseline found at ${BASELINE_PATH}. Run with --update-baseline first.`);
      process.exitCode = 1;
      return;
    }

    const byOperatorExpected: Record<string, number> = {};
    const byOperatorActual: Record<string, number> = {};
    for (const c of baseline) byOperatorExpected[c.operator] = (byOperatorExpected[c.operator] ?? 0) + 1;
    for (const c of current) byOperatorActual[c.operator] = (byOperatorActual[c.operator] ?? 0) + 1;

    console.log("Operator-level counts:");
    console.log("| operator | baseline | current | match |");
    console.log("|---|---|---|---|");
    let countsMatch = true;
    for (const op of [...new Set([...Object.keys(byOperatorExpected), ...Object.keys(byOperatorActual)])].sort()) {
      const expected = byOperatorExpected[op] ?? 0;
      const actual = byOperatorActual[op] ?? 0;
      const ok = expected === actual;
      if (!ok) countsMatch = false;
      console.log(`| ${op} | ${expected} | ${actual} | ${ok ? "OK" : "MISMATCH"} |`);
    }

    const baselineByCaseId = new Map(baseline.map((c) => [c.caseId, c]));
    const currentByCaseId = new Map(current.map((c) => [c.caseId, c]));
    const allIds = new Set([...baselineByCaseId.keys(), ...currentByCaseId.keys()]);

    let caseMatches = 0;
    let caseMismatches = 0;
    const onlyInBaseline: string[] = [];
    const onlyInCurrent: string[] = [];

    console.log("\nCase-level comparison:");
    for (const id of [...allIds].sort()) {
      const b = baselineByCaseId.get(id);
      const c = currentByCaseId.get(id);
      if (!b) {
        onlyInCurrent.push(id);
        continue;
      }
      if (!c) {
        onlyInBaseline.push(id);
        continue;
      }
      const issues: string[] = [];
      if (!arraysEqual(b.targetLines, c.targetLines)) issues.push(`targetLines: baseline=${JSON.stringify(b.targetLines)} current=${JSON.stringify(c.targetLines)}`);
      if (b.expected.verdict !== c.expected.verdict || b.expected.reasonCode !== c.expected.reasonCode) {
        issues.push(`expected: baseline=${b.expected.verdict}/${b.expected.reasonCode} current=${c.expected.verdict}/${c.expected.reasonCode}`);
      }
      if (b.artifactDigest !== c.artifactDigest) issues.push(`artifactDigest differs: baseline=${b.artifactDigest.slice(0, 12)} current=${c.artifactDigest.slice(0, 12)}`);
      if (!actualEqual(b.actual, c.actual)) issues.push(`actual: baseline=${JSON.stringify(b.actual)} current=${JSON.stringify(c.actual)}`);

      if (issues.length > 0) {
        caseMismatches += 1;
        console.log(`  MISMATCH ${id}:`);
        for (const issue of issues) console.log(`    - ${issue}`);
      } else {
        caseMatches += 1;
      }
    }

    if (onlyInBaseline.length > 0) {
      console.log(`\n  Cases only in baseline (${onlyInBaseline.length}):`);
      for (const id of onlyInBaseline) console.log(`    - ${id}`);
    }
    if (onlyInCurrent.length > 0) {
      console.log(`\n  Cases only in current run (${onlyInCurrent.length}):`);
      for (const id of onlyInCurrent) console.log(`    - ${id}`);
    }

    console.log(`\nCase-level: ${caseMatches} match, ${caseMismatches} mismatch, ${onlyInBaseline.length} only-baseline, ${onlyInCurrent.length} only-current`);

    const ok = countsMatch && caseMismatches === 0 && onlyInBaseline.length === 0 && onlyInCurrent.length === 0;
    console.log(`\nREGRESSION CHECK: ${ok ? "PASS" : "FAIL"}`);
    if (!ok) {
      console.log(
        "\nIf this is an intentional corpus change (a session was added/removed/edited), review the diff and " +
          "re-run with --update-baseline to accept it. Otherwise, this is an adapter regression.",
      );
      exitCode = 1;
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  process.exitCode = exitCode;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
