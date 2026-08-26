# 検証結果: acyclic-eval 0.1.4（更新後）

日時: 2026-08-27
`package.json` の `dependencies.acyclic-eval`: `"0.1.4"`（exact pin, caret なし）
更新コマンド: `npm install acyclic-eval@0.1.4 --save-exact`

## 0. package.json / package-lock.json の整合

```diff
- "acyclic-eval": "0.1.0",
+ "acyclic-eval": "0.1.4",
```

caret なし・exact pin であることを確認済み。`package-lock.json` は上記コマンドで自動整合。

### 受入条件1: クリーン環境 `npm ci` 成功

```
$ npm ci
added 107 packages, and audited 108 packages in 2s
EXIT:0
```

lock 不整合・peer 衝突なし。**PASS**。
（`npm audit` が報告する 8 件の脆弱性は acyclic-eval とは無関係の既存依存に関するもので、
今回の pin 更新のスコープ外・非目標。0.1.0/0.1.4 いずれでも同一件数）

## 1. npm run typecheck（更新後）

```
> evigate@0.2.0 typecheck
> tsc --noEmit -p tsconfig.json
```

結果: exit 0（エラーなし）。**ベースライン（0.1.0）と同一**。

## 2. npm run test（vitest run、更新後）

```
 Test Files  16 passed (16)
      Tests  220 passed (220)
   Duration  474ms
```

結果: 全16ファイル・220テスト green。fail 0。
**ベースライン（0.1.0: 16 files / 220 tests / all pass）とファイル数・テスト数・pass/fail 内訳が完全一致。**

## 3. 受入条件2: typecheck / test が 0.1.0 時と同一に全 green

| 項目 | 0.1.0（ベースライン） | 0.1.4（更新後） | 一致 |
|---|---|---|---|
| typecheck exit code | 0 | 0 | ✅ |
| test files | 16 passed | 16 passed | ✅ |
| tests | 220 passed | 220 passed | ✅ |
| test/mutate.test.ts | 20 passed | 20 passed | ✅ |

**PASS**（API 齟齬なし。adapter テストも fail なし）

## 4. 受入条件3: acyclic-eval 経由の決定的評価出力がケース単位一致

### 4a. `test/mutate.test.ts` adapter pipeline（9テスト、verbose 個別確認）

pin 更新後、`npx vitest run test/mutate.test.ts --reporter=verbose` で adapter pipeline
9テストすべて pass を個別確認（テスト名・結果ともベースラインと完全一致）:

- M1 / M2 / M3 / M6 / M8 / M5 / M7 / M4 の各 operator テスト — 全て pass
- judge input キー検証テスト — pass

### 4b. `scripts/shadow-run-compare.ts`（実コーパス DB、113ケース、ケース単位 diff）

実行コマンド: `npx tsx scripts/shadow-run-compare.ts --db ./evigate.db`

0.1.4 時点の結果:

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

0.1.0 時点（`verification-baseline-0.1.0.md`）と完全一致:
operator別件数（M1=3, M2=4, M3=19, M5=19, M6=3, M7=51, M8=14）、
ケース単位（caseId / target_lines / expected verdict・reasonCode / mutated-transcript digest /
actual verdict・reasonCode）とも 113/113 で不一致 0 件。

**差分なし。PASS**（1ケースも不一致がないため、spec.md の否定側条件「1ケースでも不一致なら
原因特定まで merge しない」は該当せず）

## 5. `node_modules/.bin/acyclic-eval --help`（bin symlink 経由、0.1.4）

```
$ node_modules/.bin/acyclic-eval --help
acyclic-eval <generate|evaluate|score> --config <path> [--out <dir>] [options]

  generate  --config <path> --out <dir>
  evaluate  --config <path> --out <dir> [--samples N] [--concurrency N] [--timeout ms] [--retry N] [--no-resume]
  score     --config <path> --out <dir> [--min-coverage 0..1] [--min-pass-rate 0..1]
                                        [--allow-zero-generated op1,op2,...]

The config module at --config must export generateConfig()/evaluateConfig()/scoreConfig()
as needed by the subcommand(s) you run -- see examples/toy/config.ts.
$ echo $?
0
```

結果: **正常応答**（ヘルプテキストが出力される）。
0.1.0 時点では同じ bin symlink 経由で exit 0 だが標準出力が空だった不具合が、0.1.4 で解消されて
いることを実機確認した。

## まとめ

| 受入条件 | 判定 |
|---|---|
| 1. exact pin "0.1.4" / lock 整合 / `npm ci` 成功 | PASS |
| 2. typecheck / test が 0.1.0 時と同一に全 green | PASS（220/220 一致） |
| 3. acyclic-eval 経由の決定的出力がケース単位一致 | PASS（113/113 一致、mismatch 0） |

差分・不一致は一切検出されなかった。挙動不変という前提（intent.premise_evidence）が実証された。
