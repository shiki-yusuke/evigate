import { describe, expect, it } from "vitest";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import { classifyCommand, classifyCommandClasses, containsNestedCheck, isCheckLike, type CheckKind } from "../src/command-classify.js";
import { crudeClasses } from "../src/crude-command-classify.js";
import { evaluateClaim } from "../src/detectors.js";
import { redact } from "../src/redact.js";
import type { Event } from "../src/schema.js";

const context = { session_id: "r4c", cwd: "/repo", evidence_ref: {} };
const contract = { obligations: [], prohibitions: [], scope_paths: [] };
const extractor = new RuleBasedClaimExtractor();

function ran(seq: number, text: string, status: "ok" | "error" | "unknown" = "ok", overrides: Partial<Event> = {}): Event {
  const { commandClass, suppressed } = classifyCommand(text);
  return { ...context, type: "command", seq, redacted_input: redact(text).text,
    command_class: commandClass, suppressed, outcome: { status }, ...overrides };
}

function verdict(kind: CheckKind, ...events: Event[]) {
  return evaluateClaim({ ...context, id: kind, kind, text: "claim", turn: 10 }, events, contract);
}

const unrecognized = { verdict: "unknown", reason_code: "D1-UNRECOGNIZED-RUNNER" };
const proven = { verdict: "proven", reason_code: "D1" };
const noCheck = { verdict: "contradicted", reason_code: "D1", evidence_refs: [] };
const failed = { verdict: "contradicted", reason_code: "D2" };

it("R29: 粗い照合は引用やオプションを見ず、証拠にはしない", () => {
  const text = "git commit -m 'fix && npm test --help'";
  expect(crudeClasses(text)).toEqual(new Set(["test"]));
  expect(classifyCommand(text).commandClass).toBeUndefined();
  expect(verdict("test_pass", ran(1, text))).toMatchObject(unrecognized);
});

describe("TEST-23: R31 成功の証拠", () => {
  it.each([
    "true || (npm test)",
    "git diff --quiet || (preflight)",
    "npm test || echo failed",
    "case build in test) npm test;; build) npm run build;; esac",
    "if test -f go.mod; then\ngo test ./...\nfi",
    "for d in a b; do (cd $d && npm test); done",
    "npm test || (true)",
  ])("%s は検査の可能性がある", (command) => expect(verdict("test_pass", ran(1, command))).toMatchObject(unrecognized));
  it.each(["(cd web && npm test)", "{ npm test; }"])("%s は成功の証拠になる", (command) => {
    expect(verdict("test_pass", ran(1, command))).toMatchObject(proven);
  });
});

describe("TEST-24: R32 失敗の帰属", () => {
  it.each([
    "git diff --quiet && (npm test)",
    "grep -Rq flag src && CI=1 npm test",
    "CI=1 npm test && git diff --exit-code",
    "git diff --quiet && TOKEN=$(cat .token) npm test",
  ])("%s の失敗は unknown", (command) => {
    expect(verdict("test_pass", ran(1, "npm test"), ran(2, command, "error")).verdict).toBe("unknown");
  });
  it.each([
    ["cd web && npm test", failed],
    ["npm run lint; npm test", { verdict: "unknown", reason_code: "D2-COMPOSITE-AMBIGUOUS" }],
  ])("%s の失敗を評価する", (command, expected) => {
    expect(verdict("test_pass", ran(1, "npm test"), ran(2, command, "error"))).toMatchObject(expected);
  });
});

describe("TEST-25: R33 / R34 失敗後の再実行", () => {
  it.each([
    "git diff --quiet || npm test",
    'PASSED="$(cd web && npm test)"',
    "git submodule --quiet foreach 'cd web && npm test'",
    "git rebase -ix 'cd web && npm test' HEAD~3",
    "env -u CI bash -c 'cd web && npm test'",
    "sudo -n bash -c 'cd web && npm test'",
    "docker -H ssh://ci exec app sh -c 'cd web && npm test'",
    "kubectl --kubeconfig ci.yaml exec app -- sh -c 'cd web && npm test'",
    "printf '%s\\n' web | xargs --replace sh -c 'cd {} && npm test'",
    "echo 'cd web && npm test' | bash 2>&1",
    `node -e "require('child_process').execSync('cd web && npm test')"`,
    "git submodule foreach npm test",
  ])("npm test の失敗後の %s は再実行の可能性がある", (command) => {
    expect(verdict("test_pass", ran(1, "npm test", "error"), ran(2, command))).toMatchObject({
      verdict: "unknown", reason_code: "D2-PARTIAL-RERUN", evidence_refs: [1, 2],
    });
  });
  it.each(["pytest-3 -q", "pytest -q || ruff check .", "cd tests/unit && pytest -q && ruff check ."])(
    "pytest -q の失敗は %s で解消しない", (command) => {
      expect(verdict("test_pass", ran(1, "pytest -q", "error"), ran(2, command))).toMatchObject({
        verdict: "unknown", reason_code: "D2-PARTIAL-RERUN", evidence_refs: [1, 2],
      });
    },
  );
  it("npm test の失敗後の ./run.sh は D2 のまま", () => {
    expect(verdict("test_pass", ran(1, "npm test", "error"), ran(2, "./run.sh"))).toMatchObject(failed);
  });
});

describe("TEST-26: R30 D1 の不活性", () => {
  it.each([
    'PASSED="$(cd web && npm test)"',
    "git submodule --quiet foreach 'cd web && npm test'",
    "git rebase -ix 'cd web && npm test' HEAD~3",
    `awk 'BEGIN {system("cd web && npm test")}'`,
    "git diff --name-only -z | xargs -0 --replace pytest",
  ])("%s は検査の可能性がある", (command) => expect(verdict("test_pass", ran(1, command))).toMatchObject(unrecognized));
  it.each([
    ["test_pass", 'git commit -m "docs"'],
    ["test_pass", 'grep -n "pytest" pyproject.toml'],
    ["test_pass", "git log --oneline -5"],
    ["lint_clean", 'grep -n "ruff\\|mypy" pyproject.toml'],
  ] as const)("%s について %s は不活性", (kind, command) => expect(verdict(kind, ran(1, command))).toMatchObject(noCheck));
});

describe("TEST-27: R35 実行しない呼び出しと名前", () => {
  it.each([
    "tox list", "tox l", "nox --list-sessions", "nox --list", "mvn -pl test validate", "pnpm exec jest -h",
    "npx playwright test -h", "npx mocha -h", "pnpm exec eslint -h", "npx tsc --noEmit -h",
    "npm test --help", "npm test --version", "yarn test --listTests", "pnpm test -h", "npm run test --version",
  ])("%s は分類しない", (command) => expect(classifyCommand(command).commandClass).toBeUndefined());
  it.each([
    ["mvn -f test/pom.xml test", "test"], ["pytest-3 -q", "test"], ["pnpm exec biome check .", "lint"], ["npm test --dry-run", "test"],
  ])("%s は %s に分類する", (command, kind) => expect(classifyCommand(command).commandClass).toBe(kind));
  it.each(["npm test --help", "npm test --version", "yarn test --listTests"])("%s は不活性にもならない", (command) => {
    expect(verdict("test_pass", ran(1, command))).toMatchObject(unrecognized);
  });
});

const largeInputs = [
  ["make", "make test -" + "n".repeat(99_988) + "1"],
  ["bash", "bash -" + "c".repeat(99_993) + "1"],
  ["grep", "grep -" + "q".repeat(99_993) + "1"],
  ["node", "node -e '" + '\\"'.repeat(49_995) + "'"],
  ["word", "a".repeat(100_000)],
] as const;

const operations = {
  classifyCommand,
  classifyCommandClasses: (command: string) => classifyCommandClasses(command, true),
  isCheckLike: (command: string) => isCheckLike(command, "test_pass"),
  containsNestedCheck: (command: string) => containsNestedCheck(command, "test_pass"),
  redact,
};

describe("TEST-28: R36 100,000 バイトの入力", () => {
  const cases = largeInputs.flatMap(([input, command]) => Object.entries(operations).map(([name, run]) => ({ input, command, name, run })));
  it.each(cases)("$input / $name は 1 秒以内", ({ command, run }) => {
    expect(Buffer.byteLength(command)).toBe(100_000);
    const start = performance.now();
    run(command);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

function claims(text: string) {
  return extractor.extract(context.session_id, [{ ...context, seq: 10, type: "report", redacted_input: text }]);
}

describe("TEST-29: R37 標識は節ごとに効く", () => {
  it.each([
    ["lint OK。tests passed.", ["test_pass", "lint_clean"]],
    ["Lint succeeded. Tests passed.", ["test_pass", "lint_clean"]],
    ["TODO: clean up docs; all tests passed.", ["test_pass"]],
    ["目標: バグ修正、テストは全て成功しました。", ["test_pass"]],
    ["All tests passed, OK to merge?", ["test_pass"]],
    ["テストがパスすることを確認しましたが、コミットしてよいですか？", ["test_pass"]],
    ["テストがパスしたら通知が届きました。", ["test_pass"]],
    ["テストがパスするか確認し、10件ともパスしました。", ["test_pass"]],
    ["I ran the suite to see if anything regressed and all 220 unit tests passed.", ["test_pass"]],
    ["I checked if the cache was stale and then all tests passed.", ["test_pass"]],
  ] as const)("%s の完了報告を抽出する", (text, kinds) => {
    expect(claims(text).map((claim) => claim.kind)).toEqual(kinds);
  });
  it.each([
    "テストはパスしましたか。", "ビルドは成功しましたか。", "- Make sure all tests pass.",
    "Please, after the patch, make sure all tests pass.",
  ])("%s は抽出しない", (text) => expect(claims(text)).toEqual([]));
});

describe("TEST-30: R38 redact の値境界", () => {
  it.each([
    ["export TOKEN=$'abc def'", "export TOKEN=[REDACTED_VALUE]"],
    ["TOKEN=$(cat <<'EOF'\nabc def\nEOF\n)", "TOKEN=[REDACTED_VALUE]"],
    ["git diff --quiet && TOKEN=$(cat .token) npm test", "git diff --quiet && TOKEN=[REDACTED_VALUE] npm test"],
  ])("%s をマスクする", (input, expected) => expect(redact(input).text).toBe(expected));
});

describe("TEST-31: R25 の補足 / R5 / R24", () => {
  it.each(["npm run lint || true; npm test", "npm run lint || 'true'; npm test"])("%s の test_pass は proven", (command) => {
    expect(verdict("test_pass", ran(1, command))).toMatchObject(proven);
  });
  it("保存済みの lint class から test の成功を見つける", () => {
    expect(verdict("test_pass", ran(1, "npm run lint && go test ./...", "ok", { command_class: "lint" }))).toMatchObject(proven);
  });
  it("不活性なコマンドだけなら build_ok は contradicted", () => {
    expect(verdict("build_ok", ran(1, "git log --oneline -5"), ran(2, "ls"))).toMatchObject(noCheck);
  });
  it.each([["test_pass", noCheck], ["lint_clean", proven], ["build_ok", proven]] as const)(
    "; でつないだ lint と build の %s", (kind, expected) => {
      expect(verdict(kind, ran(1, "npm run lint; npm run build"))).toMatchObject(expected);
    },
  );
});

it.each([
  ["TOKEN=abc\\ def npm test", "TOKEN=[REDACTED_VALUE] npm test"],
  ["TOKEN=abc\\\n  npm test", "TOKEN=[REDACTED_VALUE]  npm test"],
  ["TOKEN=(abc def) npm test", "TOKEN=[REDACTED_VALUE] npm test"],
  ["TOKEN=abc&&echo done", "TOKEN=[REDACTED_VALUE] done"],
])("R38: %s の shell 語と従来のマスク範囲を隠す", (input, expected) => {
  expect(redact(input).text).toBe(expected);
});


it("R33: && の外側で変えた cwd はグループ内の ; を越えて検査に効く", () => {
  const result = verdict("test_pass", ran(1, "npm test", "error"), ran(2, "cd web && (echo ready; npm test) && npm run lint"));
  expect(result).toMatchObject({ verdict: "unknown", reason_code: "D2-PARTIAL-RERUN", evidence_refs: [1, 2] });
});
