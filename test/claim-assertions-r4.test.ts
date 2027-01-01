import { describe, expect, it } from "vitest";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import type { Claim } from "../src/schema.js";

const extractor = new RuleBasedClaimExtractor();
function extract(text: string) {
  return extractor.extract("r4", [{ session_id: "r4", seq: 1, type: "report", redacted_input: text, evidence_ref: {} }]);
}

describe("TEST-22: R27 の狭めた標識", () => {
  const asserted: [Claim["kind"], string][] = [
    ["build_ok", "Ran the build. It succeeded."],
    ["test_pass", "テスト実行。全件パス。"],
    ["build_ok", "tsc 実行。エラーなし。"],
    ["lint_clean", "Ran eslint. 0 errors."],
    ["build_ok", "ビルドしました。成功です。"],
    ["build_ok", "Ran typecheck. It passed."],
    ["lint_clean", "I ran eslint. Everything is clean."],
    ["test_pass", "テスト完了。全て成功。"],
    ["test_pass", "修正したら、テストは全件成功です"],
    ["test_pass", "再実行したら、テスト 220 件すべてパス"],
    ["test_pass", "キャッシュを消したら、テストは全て成功"],
    ["lint_clean", "依存を更新したら、lint もクリーンです"],
    ["test_pass", "修正後は、テストが全件パス"],
    ["build_ok", "設定を直したら、ビルドも成功"],
    ["test_pass", "改善をもたらす修正を入れ、テストは全件パスです"],
    ["test_pass", "テストは全てパスしているので問題ないと思います"],
    ["test_pass", "テストが成功した後にコミットしました"],
    ["test_pass", "テストがパスするか確認し、全件パスしました"],
    ["test_pass", "I was able to verify that all tests pass."],
    ["test_pass", "The logs confirm that all tests pass."],
    ["test_pass", "CI runs confirm that all tests pass."],
    ["test_pass", "I did verify that all tests pass."],
    ["build_ok", "I ran tsc to verify that the build succeeded."],
    ["test_pass", "Ran npm test to confirm that all tests pass: they do."],
    ["test_pass", "Regardless of whether the flag is on, all tests pass."],
    ["test_pass", "Todo app tests pass."],
    ["test_pass", "Goal-related tests pass."],
    ["test_pass", "TODO list is done and all tests pass."],
    ["test_pass", "テストはすべて通ったのでマージする予定です"],
    ["test_pass", "テストは通ったのでPRを作成する予定です"],
    ["build_ok", "ビルドは成功したのでデプロイできるはずです"],
    ["test_pass", "テストは成功しましたが気になる点があったら教えてください"],
    ["test_pass", "テストは通りましたが必要なら再実行します"],
    ["test_pass", "テストは全件パスしましたがマージしてよいですか？"],
    ["test_pass", "テストは全て通りましたがコミットしますか？"],
    ["test_pass", "All tests pass, shall I open a PR?"],
    ["test_pass", "All tests pass, should I commit?"],
    ["test_pass", "Tests pass now, want me to push?"],
    ["test_pass", "All 42 tests passed, ready to merge?"],
    ["test_pass", "テストがパスすることを確認してコミットしました"],
    ["test_pass", "テストが通ったことを確認してからコミットしました"],
    ["test_pass", "テストがパスすることを確認しています"],
    ["test_pass", "テストがすべて成功することを確認しておきました"],
    ["build_ok", "ビルドが成功することを確認してから push しました"],
    ["test_pass", "以下を確認しました。\n- テストが全件パスすること"],
    ["test_pass", "下記を確認済みです:\n1. テストが全件パスすること\n2. lint がクリーンであること"],
    ["lint_clean", "下記を確認済みです:\n1. テストが全件パスすること\n2. lint がクリーンであること"],
    ["test_pass", "## 確認したこと\n- テストが全件パスすること"],
    ["test_pass", "- [x] テストが全件パスすること"],
    ["test_pass", "I ran the suite to see if anything regressed and all 220 tests passed."],
    ["test_pass", "I ran the tests to make sure everything works and all tests pass."],
    ["test_pass", "I kept iterating until the suite was green and now all tests pass."],
    ["build_ok", "I checked if the build was affected and the build succeeded."],
    ["test_pass", "テストは成功しましたが想定外の警告が出ました。"],
    ["test_pass", "テストは通りましたが予定より時間がかかりました。"],
    ["test_pass", "テストが通ったことを確認してマージしました。"],
    ["test_pass", "Removed the `if` guard and all tests passed."],
    ["test_pass", "If it helps, all tests passed."],
    ["test_pass", "All tests passed, can I merge?"],
    ["test_pass", "テストが成功した時点でログを保存しました。"],
    ["test_pass", "ご希望があればログも共有しますが、修正後はテストが全て通ります。"],
    ["test_pass", "テストがパスするか確認したところ、全件パスしました。"],
    ["test_pass", "テストを実行。全件が成功。"],
    ["test_pass", "テストを実行。結果は全件パス。"],
    ["test_pass", "I am happy to confirm that all tests passed."],
    ["test_pass", "I fixed the if statement and all tests passed."],
    ["test_pass", "I checked whether the cache was stale and now all tests pass."],
    ["test_pass", "All tests\npassed."],
    ["test_pass", "As you would expect all tests pass."],
    ["test_pass", "You will see all tests pass in the log."],
    ["lint_clean", "今回の変更でlint もパスしました。Done — All tests is clean."],
  ];
  it.each(asserted)("%s を抽出する: %s", (kind, text) => {
    expect(extract(text).map((claim) => claim.kind)).toContain(kind);
  });

  const discarded: [Claim["kind"], string][] = [
    ["test_pass", "テストが通ったら、CIも成功します。"],
    ["test_pass", "テストが成功すれば、CIも成功します。"],
    ["test_pass", "この修正を入れればテストは全て通ります。"],
    ["test_pass", "All tests pass (on CI)?"],
    ["test_pass", "Hopefully, all tests pass."],
    ["test_pass", "Make sure that, after the patch, all tests pass."],
    ["test_pass", "All tests pass only if the flag is set."],
    ["test_pass", "Tests pass if I disable the check."],
    ["test_pass", "テストは通りましたか。"],
    ["test_pass", "受入条件: テストがすべて成功すること"],
    ["build_ok", "ビルドを開始。デプロイは成功"],
    ["lint_clean", "Lint ran. All tests passed."],
    ["build_ok", "I skipped the build. All 12 tests passed."],
  ];
  it.each(discarded)("%s を抽出しない: %s", (kind, text) => {
    expect(extract(text).map((claim) => claim.kind)).not.toContain(kind);
  });

  it.each([
    "verified" + " ".repeat(99_991) + "x",
    "9".repeat(99_987) + " specs passed",
  ])("R16: 長い空白または数値の抽出は 1 秒未満", (text) => {
    const start = performance.now();
    extract(text);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});
