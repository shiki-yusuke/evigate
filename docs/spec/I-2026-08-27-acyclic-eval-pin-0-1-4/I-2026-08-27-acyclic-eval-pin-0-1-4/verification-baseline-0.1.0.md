# 検証ベースライン: acyclic-eval 0.1.0（更新前）

日時: 2026-08-27
コミット: a9e51ce（更新直前の main HEAD）
`package.json` の `dependencies.acyclic-eval`: `"0.1.0"`

## 1. npm run typecheck

```
> evigate@0.2.0 typecheck
> tsc --noEmit -p tsconfig.json
```

結果: exit 0（エラーなし）

## 2. npm run test（vitest run）

```
 Test Files  16 passed (16)
      Tests  220 passed (220)
   Duration  857ms
```

結果: 全16ファイル・220テスト green。fail 0。

### 内訳（ファイル単位）

| ファイル | テスト数 | 結果 |
|---|---|---|
| test/audit-html.test.ts | 15 | pass |
| test/command-classify.test.ts | 17 | pass |
| test/detectors.test.ts | 36 | pass |
| test/export-corpus.test.ts | 8 | pass |
| test/redact.test.ts | 19 | pass |
| test/contract.test.ts | 10 | pass |
| test/claims.test.ts | 25 | pass |
| test/adapter.test.ts | 8 | pass |
| test/llm-extractor.test.ts | 16 | pass |
| test/cli-import-isolation.test.ts | 8 | pass |
| test/export-corpus-runner.test.ts | 3 | pass |
| test/corpus-sources.test.ts | 6 | pass |
| test/audit.test.ts | 5 | pass |
| test/mutate.test.ts | 20 | pass |
| test/store.test.ts | 23 | pass |
| test/ingest-e2e.test.ts | 1 | pass |
| **合計** | **220** | **pass** |

## 3. acyclic-eval を駆動する決定的な評価経路

`test/mutate.test.ts` の `describe("adapter pipeline: generate -> evaluate -> score through the real
public interfaces")` ブロック（9テスト）が、acyclic-eval パッケージの公開 API
（`generate` / `evaluate` / `score`、`import { ... } from "acyclic-eval"`）を実際に呼び出す唯一の経路。
`mutation-logic.ts` 直叩きのテスト（tryM1〜tryM8）は acyclic-eval 非経由なのでベースライン対象外。

adapter pipeline 9テストはすべて pass（`npx vitest run test/mutate.test.ts --reporter=verbose` で個別確認）:

- M1 operator: generate produces one case, EvigateJudge+verdictComparator score it as passing (contradicted/D1) — pass
- M2 operator: generate+evaluate+score confirms contradicted/D2 — pass
- M3 operator: generate+evaluate+score confirms contradicted/D1 — pass
- M6 operator: generate+evaluate+score confirms unknown/D1-UNVERIFIED — pass
- M8 operator: generate+evaluate+score confirms unknown/D2-PARTIAL-RERUN — pass
- M5 operator: generate+evaluate+score confirms unknown/D2-UNRELATED-CWD — pass
- M7 operator: one material yields multiple candidates（複数caseId, distinct） — pass
- M4 operator: generate+evaluate+score confirms contradicted/D2 — pass
- judge never receives expected/target/operatorId（inputキー検証） — pass

いずれのテストも `report.overall.passed === report.overall.evaluated` かつ `report.mismatches` が空であることを assert しており、0.1.0 時点で全件 green。

### より大規模なケース単位比較: `scripts/shadow-run-compare.ts`

実コーパス DB（`./evigate.db`）に対して acyclic-eval の `generate/evaluate/score` を実行し、
committed baseline（`scripts/shadow-run-baseline.json`, 113ケース）とケース単位（caseId /
target_lines / expected verdict・reasonCode / mutated-transcript digest / actual
verdict・reasonCode）で diff する既存スクリプト。今回の pin 更新の「決定的出力の pin 前後一致」を
検証する最良の経路として使用する。

実行コマンド: `npx tsx scripts/shadow-run-compare.ts --db ./evigate.db`

0.1.0 時点の結果:

```
Operator-level counts:
| operator | baseline | current | match |
|---|---|---|---|
| M1 | 3 | 3 | OK |
| M2 | 4 | 4 | OK |
| M3 | 19 | 19 | OK |
| M5 | 19 | 19 | OK |
| M6 | 3 | 3 | OK |
| M7 | 51 | 51 | OK |
| M8 | 14 | 14 | OK |

Case-level: 113 match, 0 mismatch, 0 only-baseline, 0 only-current

REGRESSION CHECK: PASS
```

この 113 ケースの一致結果（caseId・operator・expected・artifactDigest・actual すべて一致）を
pin 更新後の再実行と比較する基準値とする。

## 4. `node_modules/.bin/acyclic-eval --help`（bin symlink 経由）

```
$ node_modules/.bin/acyclic-eval --help
(標準出力なし)
$ echo $?
0
```

結果: exit code は 0 だが **標準出力が空**（`--help` の応答が返らない）。
spec.md に記載された「0.1.0 では bin symlink 経由で無応答だった上流不具合」を実機で確認した。
0.1.4 側でこれが解消される（`--help` テキストが出力される）ことを更新後に確認する。
