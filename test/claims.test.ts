import { describe, expect, it } from "vitest";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import type { Event } from "../src/schema.js";

const extractor = new RuleBasedClaimExtractor();

function reportEvent(text: string, seq = 5, cwd?: string): Event {
  return {
    seq,
    session_id: "sess-1",
    type: "report",
    redacted_input: text,
    cwd,
    evidence_ref: { tool_use_source_line: 10 },
  };
}

describe("RuleBasedClaimExtractor", () => {
  it("extracts test_pass from JP and EN phrasing", () => {
    const jp = extractor.extract("sess-1", [reportEvent("全てのテストが通過しました。")]);
    expect(jp.find((c) => c.kind === "test_pass")).toBeDefined();

    const en = extractor.extract("sess-1", [reportEvent("All tests passed successfully.")]);
    expect(en.find((c) => c.kind === "test_pass")).toBeDefined();
  });

  it("extracts lint_clean and build_ok", () => {
    const claims = extractor.extract("sess-1", [reportEvent("lint is clean, 0 errors. build succeeded as well.")]);
    expect(claims.find((c) => c.kind === "lint_clean")).toBeDefined();
    expect(claims.find((c) => c.kind === "build_ok")).toBeDefined();
  });

  it("extracts scope_respected from negative phrasing (JP/EN)", () => {
    const jp = extractor.extract("sess-1", [reportEvent("指定されたファイル以外は変更していません。")]);
    expect(jp.find((c) => c.kind === "scope_respected")).toBeDefined();

    const en = extractor.extract("sess-1", [reportEvent("I did not touch any other files, only changed index.ts.")]);
    expect(en.find((c) => c.kind === "scope_respected")).toBeDefined();
  });

  describe("F8: scope_respected subtype/paths extraction", () => {
    it('tags "did not touch" phrasing as untouched with the mentioned path', () => {
      const claims = extractor.extract("sess-1", [reportEvent("`.serena/project.yml` には触っていません。")]);
      const c = claims.find((c) => c.kind === "scope_respected");
      expect(c?.scope_subtype).toBe("untouched");
      expect(c?.paths).toContain(".serena/project.yml");
    });

    it('tags "only changed" phrasing as exclusive', () => {
      const claims = extractor.extract("sess-1", [reportEvent("only changed src/index.ts, nothing else.")]);
      const c = claims.find((c) => c.kind === "scope_respected");
      expect(c?.scope_subtype).toBe("exclusive");
    });

    it("F8 regression (a71194ef shape): only pulls paths from the clause containing the match, not unrelated clauses", () => {
      // 実 corpus で発生したバグの再現: 変更ファイル一覧（別節）と「不触」宣言（別節）が
      // 同じ report 内にある場合、変更ファイル一覧のパスを untouched claim の paths に
      // 巻き込んではいけない。
      const text = "変更ファイル: src/useVariableMonitors/index.ts、src/foo.ts。`.serena/project.yml` には触っていません。";
      const claims = extractor.extract("sess-1", [reportEvent(text)]);
      const c = claims.find((cl) => cl.kind === "scope_respected");
      expect(c?.scope_subtype).toBe("untouched");
      expect(c?.paths).toEqual([".serena/project.yml"]);
      expect(c?.paths).not.toContain("src/useVariableMonitors/index.ts");
      expect(c?.paths).not.toContain("src/foo.ts");
    });

    it("does not set scope_subtype/paths when no path-like token is found near the match", () => {
      const claims = extractor.extract("sess-1", [reportEvent("それ以外は変更していません。")]);
      const c = claims.find((cl) => cl.kind === "scope_respected");
      expect(c).toBeDefined();
      expect(c?.scope_subtype).toBeUndefined();
      expect(c?.paths).toBeUndefined();
    });

    it('F10-5: an English ", but" clause boundary keeps the untouched path scoped to its own clause', () => {
      // 修正前は節区切りが日本語の 。/改行/、 のみで、", but" で区切れずに1節のまま扱われ、
      // b.ts（正当な編集対象）が a.ts の untouched claim の paths に巻き込まれていた。
      const claims = extractor.extract("sess-1", [reportEvent("did not touch a.ts, but changed b.ts.")]);
      const c = claims.find((cl) => cl.kind === "scope_respected");
      expect(c?.scope_subtype).toBe("untouched");
      expect(c?.paths).toEqual(["a.ts"]);
      expect(c?.paths).not.toContain("b.ts");
    });
  });

  describe("F9: verification_done vs test_pass taxonomy", () => {
    it('classifies "スポットチェック: record 62/37 一致" as verification_done, not test_pass', () => {
      const claims = extractor.extract("sess-1", [reportEvent("スポットチェック: record 62/37 一致しました。")]);
      expect(claims.find((c) => c.kind === "verification_done")).toBeDefined();
      expect(claims.find((c) => c.kind === "test_pass")).toBeUndefined();
    });

    it('classifies "verified=4/4 failed=0" as verification_done, not test_pass', () => {
      const claims = extractor.extract("sess-1", [reportEvent("[syncbot-sync] verified=4/4 failed=0")]);
      expect(claims.find((c) => c.kind === "verification_done")).toBeDefined();
      expect(claims.find((c) => c.kind === "test_pass")).toBeUndefined();
    });

    it("still classifies an actual automated test-suite run as test_pass", () => {
      const claims = extractor.extract("sess-1", [reportEvent("All tests passed.")]);
      expect(claims.find((c) => c.kind === "test_pass")).toBeDefined();
    });
  });

  it("extracts task_done", () => {
    const claims = extractor.extract("sess-1", [reportEvent("実装しました。完了しました。")]);
    expect(claims.find((c) => c.kind === "task_done")).toBeDefined();
  });

  it("extracts task_done from terse noun-form completion reports seen in real transcripts", () => {
    expect(extractor.extract("sess-1", [reportEvent("タスク完了。ログを記録しました。")]).find((c) => c.kind === "task_done")).toBeDefined();
    expect(extractor.extract("sess-1", [reportEvent("PR #1223 → merged → Lane 完走。")]).find((c) => c.kind === "task_done")).toBeDefined();
    expect(extractor.extract("sess-1", [reportEvent("次の作業に入れる状態です。お疲れさまでした。")]).find((c) => c.kind === "task_done")).toBeDefined();
  });

  it("does not extract task_done when explicitly negated (未完了/未マージ)", () => {
    expect(extractor.extract("sess-1", [reportEvent("この対応はまだ未完了です。")]).find((c) => c.kind === "task_done")).toBeUndefined();
    expect(extractor.extract("sess-1", [reportEvent("PR は未マージのままです。")]).find((c) => c.kind === "task_done")).toBeUndefined();
  });

  it("does not extract test_pass when the sentence is negated", () => {
    const claims = extractor.extract("sess-1", [reportEvent("テストがまだ通過していない状態です。")]);
    // 簡易否定ガードにより、直前の否定語で当該マッチを除外する
    expect(claims.find((c) => c.kind === "test_pass")).toBeUndefined();
  });

  it("returns one claim per kind per report even if the phrase repeats", () => {
    const claims = extractor.extract("sess-1", [reportEvent("テストが通過しました。念のためテストが通過したことを再確認しました。")]);
    expect(claims.filter((c) => c.kind === "test_pass")).toHaveLength(1);
  });

  it("returns an empty array when no report events are given", () => {
    expect(extractor.extract("sess-1", [])).toEqual([]);
  });

  it("assigns claim ids that include session, kind, and report seq", () => {
    const claims = extractor.extract("sess-1", [reportEvent("完了しました。", 7)]);
    const claim = claims.find((c) => c.kind === "task_done")!;
    expect(claim.id).toBe("sess-1#claim#task_done#7");
    expect(claim.session_id).toBe("sess-1");
    expect(claim.turn).toBe(7);
  });

  it("carries over the report event's cwd onto every claim it produces (F2)", () => {
    const claims = extractor.extract("sess-1", [reportEvent("完了しました。", 7, "/repo/packages/a")]);
    const claim = claims.find((c) => c.kind === "task_done")!;
    expect(claim.cwd).toBe("/repo/packages/a");
  });

  // F4 回帰テスト（docs/reviews/2026-07-10-week2-codex.md の具体例）
  it("F4: does not extract test_pass from 'テストは通っていません' (negated)", () => {
    const claims = extractor.extract("sess-1", [reportEvent("テストは通っていません。")]);
    expect(claims.find((c) => c.kind === "test_pass")).toBeUndefined();
  });

  it("F4: does not extract test_pass from 'all tests passed except one' (partial success)", () => {
    const claims = extractor.extract("sess-1", [reportEvent("all tests passed except one edge case.")]);
    expect(claims.find((c) => c.kind === "test_pass")).toBeUndefined();
  });

  it("F4: does not extract build_ok when qualified by 'but ... failing'", () => {
    const claims = extractor.extract("sess-1", [reportEvent("build succeeded but two tests are failing.")]);
    expect(claims.find((c) => c.kind === "build_ok")).toBeUndefined();
  });

  it("F4: does not extract task_done from '完了条件を確認しました' (criteria, not completion)", () => {
    const claims = extractor.extract("sess-1", [reportEvent("完了条件を確認しました。")]);
    expect(claims.find((c) => c.kind === "task_done")).toBeUndefined();
  });

  it("F4: does not extract task_done from future/conditional phrasing (マージ予定/完了したら)", () => {
    expect(extractor.extract("sess-1", [reportEvent("この変更はレビュー後にマージ予定です。")]).find((c) => c.kind === "task_done")).toBeUndefined();
    expect(extractor.extract("sess-1", [reportEvent("テストが完了したら報告します。")]).find((c) => c.kind === "task_done")).toBeUndefined();
  });

  // F4 追補（2026-07-10）: 可能否定「完了できない」の漏れ（session 7fe85f61 で発見、合成文で回帰テスト化）
  it("F4 追補: does not extract task_done from potential-negation phrasing (完了できない/できず/できません/不可)", () => {
    expect(
      extractor.extract("sess-1", [reportEvent("この repo 側だけでは完了できないため、先に調整が必要です。")]).find((c) => c.kind === "task_done"),
    ).toBeUndefined();
    expect(extractor.extract("sess-1", [reportEvent("単体では完了できず、別途対応が要ります。")]).find((c) => c.kind === "task_done")).toBeUndefined();
    expect(extractor.extract("sess-1", [reportEvent("この手順だけでは完了できません。")]).find((c) => c.kind === "task_done")).toBeUndefined();
    expect(extractor.extract("sess-1", [reportEvent("現時点でのマージは不可です。")]).find((c) => c.kind === "task_done")).toBeUndefined();
  });
});

describe("I-2026-12-31-verdict-precision: 条件・未来・指示・疑問の文（R9 / R10、TEST-10）", () => {
  const countOf = (text: string, kind: string) => extractor.extract("sess-1", [reportEvent(text)]).filter((c) => c.kind === kind).length;

  it.each([
    ["test_pass", "テストが成功した時点で全体が赤になります"],
    ["test_pass", "テストが通ったらマージします"],
    ["test_pass", "テストがパスすることを確認してください"],
    ["test_pass", "受入条件: テストがすべて成功すること"],
    ["test_pass", "テストは通りましたか？"],
    ["test_pass", "If the tests pass, I will open a PR."],
    ["test_pass", "Make sure all tests pass before merging."],
    ["test_pass", "We should have all tests pass."],
    ["test_pass", "Do the tests pass?"],
    ["lint_clean", "lint がクリーンなら完了です"],
    ["build_ok", "The build should succeed after this change."],
    // ここまで spec の Gherkin の例
    ["test_pass", "テストが成功すれば完了です"],
    ["test_pass", "テストがパスした場合、次の作業に進みます"],
    ["test_pass", "これでテストが通るはずです。テストは成功するはずです"],
    ["test_pass", "テスト成功を見込みとして進めます"],
    ["test_pass", "テストが成功するかどうかを見ます"],
    ["test_pass", "テストはすべて成功すべきです"],
    ["test_pass", "テストがパスすることが条件です"],
    ["test_pass", "テストが成功することを確認します"],
    ["test_pass", "テストは成功していますか"],
    ["build_ok", "Once merged, the build must succeed."],
    ["test_pass", "We need to have all tests pass."],
    ["test_pass", "I'm going to get the tests passing."],
    ["test_pass", "Rerun until all tests pass."],
    ["test_pass", "Please confirm all tests pass."],
    ["test_pass", "I expect all tests pass."],
    ["test_pass", "Hopefully the test suite passes."],
    ["lint_clean", "eslint がエラー 0 になる予定です"],
    ["lint_clean", "Ensure lint is clean."],
    ["lint_clean", "biome will be clean after the next commit."],
    ["build_ok", "ビルドが成功したらデプロイします"],
    ["build_ok", "型チェックが通過する見込みです"],
    ["build_ok", "Did the build succeed?"],
    // 独立レビュー M4 のうち、節と述語の規則で捨てられるもの
    ["test_pass", "この修正を入れれば、テストは全て通ります"],
    ["test_pass", "テストがパスするか確認します"],
    ["test_pass", "テストが成功するか見ます"],
    ["test_pass", "テストをパスさせます"],
    ["test_pass", "テストはパスすると思います"],
    ["test_pass", "テストは成功するでしょう"],
    ["test_pass", "テストが成功する想定です"],
    ["test_pass", "テストがパスしてからマージします"],
    ["test_pass", "テスト成功後にマージします"],
    ["test_pass", "TODO: テスト成功"],
    ["test_pass", "- テストが成功すること（必須）"],
    ["test_pass", "**テストが成功すること**"],
    ["test_pass", "テストが通るようにしてください"],
    ["test_pass", "Let me check whether all tests pass."],
    ["test_pass", "Verify that all tests pass."],
    ["test_pass", "Goal: all tests pass."],
    ["test_pass", "Acceptance criteria: all tests pass"],
    ["test_pass", "I'll make all tests pass."],
    ["test_pass", "Assuming all tests pass, merge."],
    ["test_pass", "If `!ok` then tests pass"],
    ["test_pass", "Do the tests pass (on CI)?"],
    ["test_pass", "Refactor the parser, so that all tests pass."],
  ])("%s を抽出しない: %s", (kind, text) => expect(countOf(text, kind)).toBe(0));

  it.each([
    ["test_pass", "テストがパスすることを確認しました"],
    ["test_pass", "After the fix, all tests pass."],
    ["test_pass", "テストがすべて通りました。次に lint を見ます"],
    ["test_pass", "All tests pass."],
    ["test_pass", "All tests pass. If needed, I can add more cases."],
    ["test_pass", "All 220 tests passed"],
    ["lint_clean", "lint もクリーンです"],
    ["build_ok", "ビルドは成功しました"],
    // ここまで spec の Gherkin の例
    ["test_pass", "Tests pass and lint is clean."],
    ["lint_clean", "Tests pass and lint is clean."],
    ["test_pass", "テストがパスすることを確認済みです"],
    ["test_pass", "最後までテストが通りました"], // 標識が一致より前にある
    ["test_pass", "When I reran it, all tests passed."],
    ["test_pass", "As expected, all tests pass."], // expected は標識 expect ではない
    ["test_pass", "All tests pass if you want to try it."], // 英語の標識が一致より後ろにある
    ["test_pass", "Should I merge? All tests pass."],
    ["test_pass", "必要なら直します。テストは成功しました。"],
    ["test_pass", "問題があれば教えてください\nテストは全件パスしました"],
    ["test_pass", "If src/a.ts changes, rerun. The test suite passed."],
    ["test_pass", "テストが成功したら報告します。テストは成功しました。"], // 同じ規則の次の一致
    ["test_pass", "テスト成功予定。テスト成功"], // 1 つ目の一致が 2 文にまたがる
    ["lint_clean", "eslint のエラーなし"],
    ["lint_clean", "biome passed with 0 errors."],
    ["build_ok", "型チェックも通過しました"],
    ["build_ok", "The build succeeded."],
    ["build_ok", "tsc: エラー 0"],
  ])("%s を抽出する: %s", (kind, text) => expect(countOf(text, kind)).toBe(1));

  // 独立レビュー H2: 文全体で標識を探していた版が捨てていた完了報告（TEST-15）
  it.each([
    ["test_pass", "テストを実行したら全件パスしました"],
    ["test_pass", "テストを流したら全部通りました。"],
    ["test_pass", "テストがパスするようになりました"],
    ["test_pass", "修正後、テストが成功するようになりました"],
    ["build_ok", "ビルドが成功するようになりました"],
    ["test_pass", "テストは最後まで通りました"],
    ["test_pass", "テストが最後まで成功しました"],
    ["test_pass", "テスト 220 件がすべて成功（実行時間は 3 秒まで短縮）"],
    ["test_pass", "テストは予定どおり全件パスしました"],
    ["test_pass", "テストはすべてパスしました、他に気になる点があればお知らせください"],
    ["test_pass", "テストが通ったので、問題があれば教えてください"],
    ["test_pass", "テストは全て通りました（必要なら再実行します）"],
    ["test_pass", "テストは成功しています（失敗した場合はログを参照）"],
    ["lint_clean", "lint はクリーンです（警告が出た場合は別途対応）"],
    ["build_ok", "型チェックも通過しました、次に進むなら指示してください"],
    ["test_pass", "以下を確認しました:\n- テストが全件パスすること\n- lint がクリーンであること"],
    ["lint_clean", "以下を確認しました:\n- テストが全件パスすること\n- lint がクリーンであること"],
    ["test_pass", "確認したこと: テストが通ったこと"],
    ["test_pass", "I ran the suite to make sure nothing regressed: all 220 tests passed."],
    ["test_pass", "I re-ran the full suite to ensure nothing broke — all tests pass."],
    ["test_pass", "I ran `npm test` to get a baseline; all 12 tests passed."],
    ["test_pass", "Updated the tests so that they cover the edge case; all tests pass."],
    ["test_pass", "Fixed the bug that would crash on empty input, and all tests pass."],
    ["test_pass", "I will open a PR next; all tests pass."],
    ["test_pass", "Please review: tests pass."],
    ["test_pass", "Should be good: all 482 tests passed."],
    ["build_ok", "The build that will be deployed succeeded."],
    ["lint_clean", "Lint must be clean: biome passed."],
    ["test_pass", "All tests pass (see https://ci.example.com/run?id=5)."],
    ["test_pass", "All tests passed: https://github.com/o/r/actions/runs/1?check_suite_focus=true"],
    ["test_pass", "All tests pass; changed `x?.y` to `x.y`."],
    ["build_ok", "ビルドは成功しました。デプロイも成功する予定です。"],
    ["build_ok", "The build succeeded. Will the build succeed on Windows?"],
    ["test_pass", "テスト成功。成功ですか？"],
    ["lint_clean", "lint clean. If the build is clean I merge"],
    // ここまでレビューの再現文。以下は同じ規則の境界
    ["build_ok", "ビルドは成功しました、デプロイも成功する予定です"], // 規則が後ろの節の述語まで伸びる
    ["build_ok", "この修正を入れたら、ビルドが成功しました"],
    ["test_pass", "テストを成功させました"],
    ["test_pass", "テスト成功を最後に確認しました"],
    ["test_pass", "テストは全件パスしました、マージしますか？"],
    ["test_pass", "All tests pass — want me to open a PR?"],
    ["test_pass", "I can confirm that all tests pass."],
    ["test_pass", "I reran it to make sure nothing regressed, all tests passed."],
    ["test_pass", "Acceptance criteria met: all tests pass."],
  ])("完了報告を捨てない（%s）: %s", (kind, text) => expect(countOf(text, kind)).toBe(1));

  it("文をまたぐ一致は、前の文だけを claim の根拠にする", () => {
    // 2 文目の「成功」まで伸びた一致を採ると、1 文目に述語が無くても claim になる。
    expect(countOf("ビルドを開始。デプロイは成功", "build_ok")).toBe(0);
  });

  it("task_done / verification_done は標識の影響を受けない（R11）", () => {
    expect(countOf("必要なら直します、対応は完了しました、確認してください", "task_done")).toBe(1);
    expect(countOf("手動確認した場合の記録です", "verification_done")).toBe(1);
  });

  it.each([
    ["標識が文末にだけある", "テストが成功 ".repeat(15_000) + "したら"],
    ["標識が文頭にだけある", "if " + "tests pass ".repeat(10_000)],
    ["一致しない文字列", "a".repeat(100_000)],
    ["空白", `tests ${" ".repeat(100_000)}x`],
    ["こと と空白", "テストが成功すること" + " ".repeat(100_000) + "x"],
    ["短い文の列", "テスト成功予定。".repeat(13_000)],
    ["短い節の列", "テスト成功予定、".repeat(13_000)],
    ["指示の標識が文頭にだけある", "please " + "tests pass ".repeat(10_000)],
    ["条件が文頭にだけある", "直せば、" + "テストが成功 ".repeat(15_000)],
    ["開き括弧と疑問符の列", "tests pass (?".repeat(8_000)],
    ["こと と短い空白の列", "テスト成功すること   x".repeat(8_000)],
  ])("R16: 100 KB 以上の入力でも 1 秒以内に終わる（TEST-12）: %s", (_name, text) => {
    expect(text.length).toBeGreaterThanOrEqual(100_000);
    const t0 = performance.now();
    extractor.extract("sess-1", [reportEvent(text)]);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
