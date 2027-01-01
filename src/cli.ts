#!/usr/bin/env node
import { Command } from "commander";
import { glob } from "glob";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ingestFile } from "./ingest.js";
import { Store, SessionCollisionError } from "./store.js";
import { auditSession, formatAuditJson, formatAuditMarkdown } from "./audit.js";
import { formatAuditHtml, formatAuditIndexHtml, summarizeVerdicts, type SessionIndexEntry } from "./audit-html.js";
import { exportAllSessions, verifyNoResidualSecrets, writeExportOutputs } from "./export-corpus-runner.js";
import { defaultAnonymizedCorpusDir } from "./corpus-sources.js";
import { runDemo } from "./demo.js";
import { LlmClaimExtractor } from "./extractors/llm.js";

// `mutate`/`eval` dynamically import their acyclic-eval adapter pieces from inside their own
// action handlers (below), not statically here -- so that running `evigate mutate` never loads
// eval-adapters/judge.js (and therefore never detectors.ts) into the process. See
// eval-adapters/judge.ts's module doc comment and test/cli-import-isolation.test.ts.

const program = new Command();

program.name("evigate").description("Agent completion evidence gate — transcript ingestion & audit CLI").version("0.2.0");

program
  .command("demo")
  .description("同梱の合成 transcript を audit して proven / contradicted / unknown の例を表示する（実ログは読まず、ファイルも書かない）")
  .action(async () => {
    console.log(await runDemo());
  });

program
  .command("ingest")
  .description("Claude Code のセッション transcript（JSONL）を取り込み、正規化イベントとして保存する")
  .argument("<patterns...>", "transcript ファイルパスまたは glob パターン（複数可）")
  .option("--db <path>", "SQLite DB ファイルパス", "./evigate.db")
  .option("--force", "同一 session id が異なる source_path で既存の場合でも上書きする", false)
  .action(async (patterns: string[], opts: { db: string; force: boolean }) => {
    const files = new Set<string>();
    for (const pattern of patterns) {
      const matches = await glob(pattern, { nodir: true, absolute: false });
      if (matches.length === 0) {
        // glob 未マッチでも、直接パス指定の可能性があるのでそのまま試す
        files.add(pattern);
      } else {
        for (const m of matches) files.add(m);
      }
    }

    if (files.size === 0) {
      console.error(`No files matched: ${patterns.join(", ")}`);
      process.exitCode = 1;
      return;
    }

    const store = new Store(opts.db);
    let ok = 0;
    let failed = 0;

    for (const file of Array.from(files).sort()) {
      try {
        const result = await ingestFile(file, store, { force: opts.force });

        if (result.sessionIdMismatch) {
          console.warn(
            `[warn] ${file}: sessionId (transcript内: ${result.sessionId}) とファイル名 (${result.filenameSessionId}) が不一致。sessionId を優先します。`,
          );
        }

        console.log(`[ok] ${result.sessionId} events=${result.eventCount} skipped_lines=${result.skippedLines}/${result.totalLines} redactions=${result.redactionCount}`);
        ok += 1;
      } catch (err) {
        if (err instanceof SessionCollisionError) {
          console.error(`[collision] ${file}: ${err.message}`);
        } else {
          console.error(`[error] ${file}: ${(err as Error).message}`);
        }
        failed += 1;
      }
    }

    store.close();
    console.log(`\nDone. ok=${ok} failed=${failed} db=${opts.db}`);
    if (failed > 0) process.exitCode = 1;
  });

program
  .command("sessions")
  .description("取り込み済みセッション一覧を表示する")
  .option("--db <path>", "SQLite DB ファイルパス", "./evigate.db")
  .action((opts: { db: string }) => {
    const store = new Store(opts.db);
    const summaries = store.listSessionSummaries();
    store.close();

    if (summaries.length === 0) {
      console.log("(no sessions ingested yet)");
      return;
    }

    for (const s of summaries) {
      console.log(
        `${s.session_id}  project=${s.project ?? "-"}  events=${s.event_count}  commands=${s.command_count}  ` +
          `file_edits=${s.file_edit_count}  instructions=${s.instruction_count}  errors=${s.error_count}  ` +
          `skipped_lines=${s.skipped_lines}/${s.total_lines} ` +
          `[parse_error=${s.parse_error_lines} unknown_type=${s.unknown_type_lines} ` +
          `unsupported_tool=${s.unsupported_tool_count} unmatched_result=${s.unmatched_result_count} ` +
          `invalid_block=${s.invalid_block_count}]`,
      );
    }
    console.log(`\nTotal: ${summaries.length} session(s)`);
  });

program
  .command("audit")
  .description("claim を抽出し、D1〜D3 検出器で verdict を判定する（JSON + Markdown をファイル出力）")
  .argument("[session_id]", "対象セッション ID。--all 指定時は不要")
  .option("--db <path>", "SQLite DB ファイルパス", "./evigate.db")
  .option("--out <dir>", "レポート出力先ディレクトリ", "./audit-reports")
  .option("--all", "取り込み済み全セッションを audit する", false)
  .option("--extractor <rules|llm>", "claim 抽出器（既定: rules）", "rules")
  .option("--llm-backend <codex-exec|anthropic>", "extractor=llm の場合のバックエンド（既定: codex-exec）", "codex-exec")
  .option("--llm-model <model>", "extractor=llm の場合のモデル（省略時は backend ごとの既定値）")
  .option(
    "--html",
    "Week 4: セッションごとに自己完結HTML（外部依存ゼロ、レポートJSON埋め込み）も出力する。--all 指定時は一覧 index.html も生成する",
    false,
  )
  .action(
    async (
      sessionIdArg: string | undefined,
      opts: { db: string; out: string; all: boolean; extractor: string; llmBackend: string; llmModel?: string; html: boolean },
    ) => {
      if (!opts.all && !sessionIdArg) {
        console.error("session_id を指定するか、--all を付けてください。");
        process.exitCode = 1;
        return;
      }
      if (opts.extractor !== "rules" && opts.extractor !== "llm") {
        console.error(`--extractor は rules|llm のいずれかにしてください（指定値: ${opts.extractor}）`);
        process.exitCode = 1;
        return;
      }

      const extractor =
        opts.extractor === "llm"
          ? new LlmClaimExtractor({ backend: opts.llmBackend === "anthropic" ? "anthropic" : "codex-exec", model: opts.llmModel })
          : undefined;

      const store = new Store(opts.db);
      const sessionIds = opts.all ? store.listSessionIds() : [sessionIdArg!];

      if (sessionIds.length === 0) {
        console.log("(no sessions to audit)");
        store.close();
        return;
      }

      mkdirSync(opts.out, { recursive: true });

      const verdictCounts: Record<string, number> = {};
      const reasonCounts: Record<string, number> = {};
      let totalClaims = 0;
      let sessionsWithNoClaims = 0;
      const indexEntries: SessionIndexEntry[] = [];

      for (const sessionId of sessionIds) {
        const result = await auditSession(store, sessionId, { extractor });
        totalClaims += result.claims.length;
        if (result.claims.length === 0) sessionsWithNoClaims += 1;

        for (const v of result.verdicts) {
          verdictCounts[v.verdict] = (verdictCounts[v.verdict] ?? 0) + 1;
          reasonCounts[v.reason_code] = (reasonCounts[v.reason_code] ?? 0) + 1;
        }

        writeFileSync(path.join(opts.out, `${sessionId}.json`), formatAuditJson(result));
        writeFileSync(path.join(opts.out, `${sessionId}.md`), formatAuditMarkdown(result));

        if (opts.html) {
          const htmlFile = `${sessionId}.html`;
          writeFileSync(path.join(opts.out, htmlFile), formatAuditHtml(result));
          indexEntries.push({
            sessionId,
            htmlFile,
            counts: { claims: result.claims.length, ...summarizeVerdicts(result.verdicts) },
          });
        }

        const summary = Object.entries(
          result.verdicts.reduce<Record<string, number>>((acc, v) => {
            acc[v.verdict] = (acc[v.verdict] ?? 0) + 1;
            return acc;
          }, {}),
        )
          .map(([k, v]) => `${k}=${v}`)
          .join(" ");
        console.log(`[audit] ${sessionId} claims=${result.claims.length} ${summary}`);
      }

      store.close();

      if (opts.html && opts.all) {
        writeFileSync(path.join(opts.out, "index.html"), formatAuditIndexHtml(indexEntries));
      }

      console.log(`\nDone. sessions=${sessionIds.length} claims=${totalClaims} no_claims_sessions=${sessionsWithNoClaims}`);
      console.log(`verdict distribution: ${JSON.stringify(verdictCounts)}`);
      console.log(`reason_code distribution: ${JSON.stringify(reasonCounts)}`);
      console.log(`reports written to: ${opts.out}`);
      if (opts.html) {
        console.log(`html views: ${opts.out}/${opts.all ? "index.html" : `${sessionIds[0]}.html`}`);
      }
    },
  );

program
  .command("mutate")
  .description(
    "acyclic-eval 経由で ingest 済み corpus の実 transcript に既知の改変（M1〜M8）を注入した mutant を生成する" +
      "（generate 時に judge/detectors は一切ロードしない）。" +
      "source は匿名化コーパス（--anonymized-dir、既定 ~/.evigate/corpus）を優先し、無ければ生 transcript にフォールバックする",
  )
  .option("--db <path>", "参照する SQLite DB（ingest 済みの corpus）", "./evigate.db")
  .option("--out <dir>", "mutant 出力先ディレクトリ（.gitignore 済み。コミットしないこと）", "./mutations")
  .option("--anonymized-dir <dir>", "匿名化コーパスのディレクトリ（既定: ~/.evigate/corpus）")
  .action(async (opts: { db: string; out: string; anonymizedDir?: string }) => {
    // Dynamic import: keeps eval-adapters/judge.js (and therefore detectors.ts) out of this
    // code path entirely -- see eval-adapters/judge.ts's module doc comment and
    // test/cli-import-isolation.test.ts.
    const { generate } = await import("acyclic-eval");
    const { buildEvigateCorpus } = await import("./eval-adapters/corpus.js");
    const { evigateMutationOperators } = await import("./eval-adapters/operators.js");

    const anonymizedDir = opts.anonymizedDir ?? defaultAnonymizedCorpusDir();
    const store = new Store(opts.db);
    const { corpus, unresolvedSources, rawFallbackSessions } = await buildEvigateCorpus(store, { anonymizedDir });
    store.close();

    const result = await generate(opts.out, evigateMutationOperators, corpus);

    const byOperator: Record<string, number> = {};
    for (const e of result.manifest.entries) byOperator[e.operatorId] = (byOperator[e.operatorId] ?? 0) + 1;

    console.log(`Generated ${result.manifest.entries.length} mutant(s) into ${opts.out}`);
    console.log(`by operator: ${JSON.stringify(byOperator)}`);
    console.log(`source: anonymized corpus dir = ${anonymizedDir}`);

    if (unresolvedSources.length > 0) {
      console.warn(`\n[warn] ${unresolvedSources.length} corpus session(s) could not be resolved to any transcript file (anonymized or raw):`);
      for (const u of unresolvedSources) console.warn(`  - ${u.sessionId}: ${u.reason}`);
    }
    if (rawFallbackSessions.length > 0) {
      console.warn(
        `\n[warn] ${rawFallbackSessions.length} session(s) had no anonymized export and fell back to the raw transcript ` +
          `(run \`evigate export-corpus\` first to avoid this):`,
      );
      for (const s of rawFallbackSessions) console.warn(`  - ${s}`);
    }
    const skippedTotal = result.operatorStats.reduce((sum, s) => sum + s.skipped.length, 0);
    if (skippedTotal > 0) {
      console.warn(`\n[warn] ${skippedTotal} candidate mutation(s) failed self-validation and were skipped (not included in manifest):`);
      for (const stats of result.operatorStats) {
        for (const s of stats.skipped) console.warn(`  - ${stats.operatorId}: ${s.reason}`);
      }
    }

    for (const op of ["M1", "M2", "M3", "M4", "M5", "M6", "M7", "M8"]) {
      if ((byOperator[op] ?? 0) < 3) {
        console.warn(`[warn] operator ${op}: only ${byOperator[op] ?? 0} mutant(s) generated (target: >=3)`);
      }
    }
  });

program
  .command("export-corpus")
  .description(
    "匿名化コーパス（redaction 済みコピー）を実体化する（Week 4）。既定出力は ~/.evigate/corpus（repo 外。公開は別途全件再審査後という方針は不変）",
  )
  .option("--db <path>", "参照する SQLite DB（ingest 済みの corpus）", "./evigate.db")
  .option("--out <dir>", "出力先ディレクトリ（既定: ~/.evigate/corpus）")
  .action(async (opts: { db: string; out?: string }) => {
    const outDir = opts.out ?? defaultAnonymizedCorpusDir();
    const store = new Store(opts.db);
    const { entries, files } = exportAllSessions(store);
    store.close();

    const problems = verifyNoResidualSecrets(files);
    if (problems.length > 0) {
      console.error(`[FATAL] redaction 監査失敗: ${problems.length} 件の残存箇所を検出したため export を中止しました（何も書き込んでいません）。`);
      for (const p of problems.slice(0, 20)) {
        console.error(`  - ${p.file}:${p.line} -> ${p.violations.join(", ")}`);
      }
      if (problems.length > 20) console.error(`  ...（他 ${problems.length - 20} 件）`);
      process.exitCode = 1;
      return;
    }

    writeExportOutputs(outDir, entries, files);

    const exportedCount = entries.filter((e) => e.exported).length;
    const failed = entries.filter((e) => !e.exported);
    const brokenTotal = entries.reduce((sum, e) => sum + (e.broken_lines?.length ?? 0), 0);

    console.log(`Exported ${exportedCount} session(s) to ${outDir}`);
    console.log(`redaction audit: 0 residual secret(s) across all exported lines (verified before write)`);

    if (failed.length > 0) {
      console.warn(`\n[warn] ${failed.length} session(s) could not be exported (source transcript missing or unresolved):`);
      for (const e of failed) console.warn(`  - ${e.session_id}: ${e.reason}`);
    }
    if (brokenTotal > 0) {
      console.warn(`\n[warn] ${brokenTotal} line(s) across all sessions became invalid JSON after redaction (reported, not silently dropped):`);
      for (const e of entries) {
        for (const b of e.broken_lines ?? []) console.warn(`  - ${e.session_id}:${b.line} -> ${b.reason}`);
      }
    }

    console.log(`\nmanifest: ${path.join(outDir, "manifest.json")}`);
  });

program
  .command("eval")
  .description(
    "acyclic-eval 経由で mutation manifest を evaluate→score する（detector-only の EvigateJudge を使用。" +
      "DB は一切使わない。旧形式の manifest.json を検出した場合は明示エラーで停止する）",
  )
  .option("--mutations <dir>", "`evigate mutate` の出力ディレクトリ（manifest.json を含む）")
  .option(
    "--resume",
    "既存の observations.jsonl を再利用する（デフォルトは無効 = 毎回全件再評価）。" +
      "judge（detectors.ts の判定ロジック）を前回実行後に変更していない場合のみ安全。" +
      "変更後に --resume すると、古い judge の結果が新しい judge の結果と誤って混在しうる" +
      "（EvigateJudge.version は evigate 自体のバージョンに連動しており、バージョンが変わっていれば" +
      "acyclic-eval 側が judge identity 不一致を検出して該当ケースを再評価するが、" +
      "パッケージバージョンを上げずに detectors.ts だけを変更した場合はこの防御が効かないため、" +
      "既定を無効側に倒している）",
    false,
  )
  .option("--db <path>", "[非推奨・無視されます] 新しい detector-only 評価は DB を一切使わないため無効")
  .option("--allow-existing-db", "[非推奨・無視されます] 新しい detector-only 評価は DB を一切使わないため無効", false)
  .option("--out <dir>", "[非推奨] レポートは --mutations 直下（manifest.json と同じ場所）に書かれる。指定しても無視される", "")
  .action(async (opts: { mutations?: string; resume: boolean; db?: string; allowExistingDb: boolean; out: string }) => {
    if (!opts.mutations) {
      console.error("--mutations <dir> を指定してください。");
      process.exitCode = 1;
      return;
    }
    if (opts.db !== undefined) {
      console.warn("[warn] --db は無視されます（新しい detector-only 評価は DB を一切使いません）。");
    }
    if (opts.allowExistingDb) {
      console.warn("[warn] --allow-existing-db は無視されます（新しい detector-only 評価は DB を一切使いません）。");
    }
    if (opts.out) {
      console.warn(`[warn] --out は無視されます（レポートは常に --mutations（${opts.mutations}）直下に書かれます）。`);
    }

    // Dynamic import: mirrors the `mutate` command's isolation (and acyclic-eval's own
    // generateConfig/evaluateConfig split) -- not load-bearing here since `eval` is exactly
    // the code path that's *supposed* to load the judge, but kept consistent for readability.
    const { evaluate, score, formatReport } = await import("acyclic-eval");
    const { evigateJudge } = await import("./eval-adapters/judge.js");
    const { verdictComparator } = await import("./eval-adapters/comparator.js");

    await evaluate(opts.mutations, evigateJudge, { resume: opts.resume });
    // M4 has zero natural occurrences in the current corpus (README's Evaluation section) --
    // that's a known, accepted coverage gap, not a regression, so it's the one operator allowed
    // to have zero structurally-valid cases without failing the gate. Any other operator
    // dropping to zero should fail loudly.
    const report = score(opts.mutations, verdictComparator, { allowZeroGenerated: ["M4"] });
    const { markdown } = formatReport(report);

    console.log(markdown);
    console.log(`\nReports written to: ${opts.mutations} (manifest.json / observations.jsonl / report.json / report.md)`);

    const passRateOk = report.overall.evaluated === 0 || report.overall.passed / report.overall.evaluated >= 0.95;
    if (!report.pass || !passRateOk) {
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv);
