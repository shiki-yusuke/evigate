# spec: acyclic-eval exact pin 0.1.0 → 0.1.4

intent: I-2026-08-27-acyclic-eval-pin-0-1-4 / risk: low

## 変更内容

- `package.json` の `dependencies.acyclic-eval` を `"0.1.0"` → `"0.1.4"`（exact pin 維持）
- `package-lock.json` を `npm install acyclic-eval@0.1.4 --save-exact` で整合させる
- 上記 2 ファイル以外のソース変更は行わない（allowed_paths 準拠）

## 前提（intent.premise_evidence より）

npm tarball の全ファイル diff で確認済み: 0.1.0→0.1.4 のライブラリ実コード変更は
`dist/src/cli.js` のみ（`--help` 対応 + bin symlink 経由の isMain 判定修正）。
evigate が消費する evaluate/generate 等の API 面は byte 不変。
よって挙動不変が期待値であり、検証は「不変の実証」に置く。

## 受入条件（intent.success と 1:1 対応）

1. `package.json` が exact `"0.1.4"`、`package-lock.json` 整合、クリーン環境で `npm ci` 成功
   - 否定側: lock 不整合や peer 衝突があれば `npm ci` が fail する
2. `npm run typecheck` / `npm run test`（vitest）が 0.1.0 時と同一に全 green
   - 否定側: API 齟齬があれば typecheck または adapter テストが fail する
3. acyclic-eval 経由の mutation 評価の決定的出力が pin 更新前後でケース単位一致
   - 手順: 更新前（0.1.0）に評価出力を取得・保存 → pin 更新 → 同一入力で再実行 → diff
   - 否定側: 1 ケースでも不一致なら原因特定まで merge しない

## 検証手順（Phase 4）

1. 更新前ベースライン: 現状 (0.1.0) で `npm run typecheck && npm run test` を実行し
   結果を記録。acyclic-eval を駆動する決定的な評価経路（テスト内 fixture または
   examples 実行）を特定し、その出力を保存する
2. pin 更新後: 同一コマンドを再実行し、テスト結果とケース単位出力を diff
3. `node_modules/.bin/acyclic-eval --help` が正常応答すること（0.1.4 の bin symlink
   修正の取り込み確認。0.1.0 では symlink 経由で無応答だった上流不具合）
4. コミット author email が noreply ID 形式（40754303+…）であること

## 非目標

- acyclic-eval の新機能（examples / README.ja）の evigate への取り込み
- 他依存の更新、caret 化などの pin ポリシー変更
