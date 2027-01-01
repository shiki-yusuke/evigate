import { describe, expect, it } from "vitest";
import { classifyCommand, classifyCommandClasses, containsNestedCheck, isCheckLike, type CheckKind } from "../src/command-classify.js";
import { evaluateClaim } from "../src/detectors.js";
import type { Event } from "../src/schema.js";

const KINDS = ["test_pass", "lint_clean", "build_ok"] as const;
const cls = (command: string) => classifyCommand(command).commandClass;

describe("R6", () => {
  it.each([
    "test -f package.json && echo yes",
    "[ -f test/x ]",
    "jq . test/fixtures/a.json",
    "sort tests.txt",
    "npm view vitest version",
    "npm install",
    "npm ci",
    "pip show pytest",
    "du -sh build",
    "tar czf build.tgz build/",
    "gh issue list --label test",
    "ruff --version",
    "git commit -m \"fix test\"",
    "git -C web status",
    "cat > t.md <<'EOF'\nrun the test suite\nEOF",
    "node -e \"console.log('hi')\"",
    "node -e \"console.log('test')\"",
    "node -e \"console.log(require('./package.json').version)\"",
    "python3 -c \"import json; print(json.load(open('a.json'))['test'])\"",
    "python3 - <<'EOF'\nprint(1)\nEOF",
    "find . -name '*.tmp' -exec rm {} \\;",
    "ls | xargs rm -f",
    "trap - EXIT",
    "sleep 5",
    "FILES=(\n\"vitest.config.ts\"\n)\ngit add \"${FILES[@]}\"",
    "docker ps",
    "kubectl get pods",
    "brew install jq",
    "out='$(npm test)'",
    "bash -c 'cd web && ls'",
    "npm init vitest",
    "cargo new test-crate",
    "go install golang.org/x/tools/gopls@latest",
    "make -n test",
  ])("TEST-16: どの kind でも不活性 %s", (command) => {
    for (const kind of KINDS) expect(isCheckLike(command, kind)).toBe(false);
  });

  it.each(["pytest --collect-only -q", "tox -l"])("R29/R30: 粗い照合では test の可能性を残す %s", (command) => {
    expect(isCheckLike(command, "test_pass")).toBe(true);
    expect(isCheckLike(command, "lint_clean")).toBe(false);
    expect(isCheckLike(command, "build_ok")).toBe(false);
  });

  it.each([
    "npm run lint",
    "ruff check .",
    "eslint src/foo.test.ts",
  ])("TEST-16: test_pass では不活性 %s", (command) => expect(isCheckLike(command, "test_pass")).toBe(false));

  it.each([
    "./run.sh",
    "make",
    "npm start",
    "node scripts/gen.mjs > test.log",
    "NODE_ENV=test node server.js",
    "MODE=test ./run.sh",
    "npx prettier --write src/foo.test.ts",
    "out=$(npm test 2>&1); echo \"$out\" | tail -5",
    "out=\"Test results: $(cd web && npm test)\"",
    "echo \"$(npm test)\"",
    "results=(\"$(cd web && npm test)\")",
    "for out in \"$(cd web && npm test)\"; do echo \"$out\"; done",
    "cat <<EOF\n$(cd web && npm test)\nEOF",
    "diff -u expected.txt <(npm test --silent)",
    "cat <(npm test)",
    "bash -ec 'npm test'",
    "bash <<'EOF'\nnpm test\nEOF",
    "cat <<'EOF' | bash\npytest -q\nEOF",
    "echo 'cd web && npm test' | bash",
    "ssh ci 'cd app && npm test'",
    "docker exec app sh -c 'cd /app && pytest -q'",
    "kubectl exec pod -- sh -c 'cd /app; pytest -q'",
    "eval 'cd web && npm test'",
    "su - app -c 'cd /srv && npm test'",
    "nix-shell --run 'cd web && npm test'",
    "git bisect run sh -c 'npm ci && npm test'",
    "git submodule foreach 'cd web && npm test'",
    "find . -name package.json -execdir sh -c 'npm ci && npm test' \\;",
    "fd -t d -d 1 -x sh -c 'cd \"$1\" && npm test' sh {}",
    "trap 'cd web && npm test' EXIT",
    "pnpm exec playwright test",
    "npm exec -- playwright test",
    "npx vite build",
    "bash -lc 'npx playwright test'",
    "uv run --python 3.13 python -m unittest discover",
    "uv run --group dev pytest",
    "pnpm -r --workspace-concurrency 1 run test",
    "node --test-reporter tap --test",
    "./mvnw test",
    "pipenv run pytest",
    "coverage run -m pytest",
    "php artisan test",
    "python manage.py test",
    "flutter test",
    "./gradlew :app:testDebugUnitTest",
    "pnpm dlx vitest@3 run",
    "node \"scripts/my tests/run-tests.mjs\"",
    "docker compose up -d",
    "ctest -V",
    "yarn ci",
    "brew test jq",
    "brew audit --strict jq",
    "npm test -- --help",
    "node -e \"require('child_process').execSync('npm test')\"",
    "python3 -c \"import pytest; pytest.main()\"",
    "python3 -c 'from app import add; assert add(2, 3) == 5'",
    "node -e 'const t = require(\"tap\"); t.equal(1 + 1, 2); t.end()'",
  ])("TEST-18: test_pass の検査らしい %s", (command) => expect(isCheckLike(command, "test_pass")).toBe(true));
  it("TEST-18: 別の種類に分類されても追加の検査を考慮する", () => {
    for (const command of ["make lint test-unit", 'make lint "test"', "npm run lint && ./scripts/run-tests.sh"]) {
      expect(isCheckLike(command, "test_pass")).toBe(true);
    }
    expect(isCheckLike("./gradlew test :app:lint", "lint_clean")).toBe(true);
    expect(isCheckLike("npx vite build", "build_ok")).toBe(true);
    expect(isCheckLike("go install ./cmd/server", "build_ok")).toBe(true);
    for (const command of ["tox -e lint", "tox -e lint,mypy"]) {
      expect(isCheckLike(command, "lint_clean")).toBe(true);
      expect(isCheckLike(command, "test_pass")).toBe(true);
    }
    expect(isCheckLike("tox -e lint,mypy", "build_ok")).toBe(true);
    expect(isCheckLike("tox -e py313,lint", "lint_clean")).toBe(true);
  });

  it.each([
    'echo "$(npm test)"',
    "git rebase -x 'npm test'",
    "git submodule foreach 'npm test'",
    "find . -exec npm test \\;",
    "xargs npm test",
    "trap 'npm test' EXIT",
    "cat <<'EOF' | bash\npytest -q\nEOF",
    "bash <<'EOF'\nnpm test\nEOF",
    "echo 'npm test' | bash",
    "ssh ci 'cd app && npm test'",
    "docker exec app sh -c 'cd /app && pytest -q'",
    "kubectl exec pod -- sh -c 'cd /app; pytest -q'",
    "eval 'cd web && npm test'",
    "su - app -c 'cd /srv && npm test'",
    "nix-shell --run 'cd web && npm test'",
  ])("R26: 委譲先の検査を読み取る %s", (command) => {
    expect(containsNestedCheck(command, "test_pass")).toBe(true);
    expect(containsNestedCheck(command, "lint_clean")).toBe(false);
  });

  it("閉じない引用と入れ子の上限を検査らしいとする", () => {
    expect(isCheckLike("echo 'unterminated", "test_pass")).toBe(true);
    expect(isCheckLike("out=$(".repeat(30) + "echo" + ")".repeat(30), "test_pass")).toBe(true);
    expect(isCheckLike("xargs ".repeat(30) + "echo", "test_pass")).toBe(true);
    expect(containsNestedCheck("echo 'npm test'", "test_pass")).toBe(false);
  });
});

describe("R19 / R23", () => {

  it.each([
    "node --test -v",
    "python -m unittest -h",
    "pnpm exec vitest list",
    "mvn test -DskipTests",
    "dotnet test --list-tests",
    "go test -n ./...",
    "go test -list=. ./...",
    "make test -n",
    "make -n test",
    "make test --recon",
    "make test -q",
    "make -kn test",
    "node --test \"--help\"",
    "node --test --help>/dev/null",
    "npx playwright test --list>tests.txt",
    "pnpm exec biome version",
    "pnpm exec eslint --print-config src/a.ts",
    "ruff check --show-files",
    "npx tsc --noEmit --showConfig",
    "tox -elint",
    "tox -e \"lint,docs\"",
    "tox -e lint,mypy",
    "pytest -h",
    "pytest --fixtures",
    "mypy --install-types",
    "npm test -- --help",
  ])("TEST-19: 未分類 %s", (command) => expect(cls(command)).toBeUndefined());

  it.each([
    "npm test --dry-run",
    "mvn -V test",
    "mvn -q -B test",
    "tox -e py313,lint",
    "tox -e test-types",
    "nox -s tests lint",
    "nox -k 'not lint'",
    "cargo test>out.txt",
    "make test>log",
  ])("TEST-19: test に分類 %s", (command) => expect(cls(command)).toBe("test"));
  it("R19: 展開する環境名は未分類の検査らしい実行にする", () => {
    for (const command of ['tox -e "$TOX_ENV"', 'nox -s "$NOX_SESSION"']) {
      expect(cls(command)).toBeUndefined();
      expect(isCheckLike(command, "test_pass")).toBe(true);
    }
  });

  it("TEST-19: tox の長い環境の列に例外を出さない", () => {
    expect(cls("tox -e " + ",".repeat(130_000))).toBeUndefined();
  });
});

describe("R21", () => {

  it.each([
    "git add \\\n\"vitest.config.ts\" \\\n\"eslint.config.js\"",
    "pip install \\\n\"pytest\" \\\n\"mypy\"",
    "npm i -D \\\n\"typescript\" \\\n\"vitest\"",
    "rg -n \\\n\"pytest\" \\\npyproject.toml",
    "rg -n \\\n\"vitest\" package.json",
    "git add \\\nvitest.config.ts",
    "FILES=(\n\"vitest.config.ts\"\n)\ngit add \"${FILES[@]}\"",
    "git commit -m \\\n\"tox\"",
    "echo \\\nnpm test",
    "cat <<123\npython -m unittest\n123",
  ])("TEST-20: 未分類 %s", (command) => expect(cls(command)).toBeUndefined());

  it.each([
    "echo \"<<pwd\"\nnpm test\npwd",
    "# note <<EOF\nnpm test",
    "# run tests \\\nnpm test",
    "x=$((1<<2)); npm test",
    "npm \\\ntest",
    "node server.js & npm test",
    "sleep 1 & npm test",
    "\"$ROOT/node_modules/.bin/vitest\" run",
  ])("TEST-20: test に分類 %s", (command) => expect(cls(command)).toBe("test"));

  it.each([
    ["npm test \\# || true", true],
    ["npm test $'it\\'s' || true", true],
    ["npm test # || true", false],
    ['npm test "a || true"', false],
    ['npm test "unterminated || true', true],
  ])("TEST-20: suppressed %s → %s", (command, expected) => {
    expect(classifyCommand(command).suppressed).toBe(expected);
  });
});

const CONTRACT = { obligations: [], prohibitions: [], scope_paths: [] };

function ran(seq: number, command: string, status: "ok" | "error" | "unknown" = "ok", overrides: Partial<Event> = {}): Event {
  const { commandClass, suppressed } = classifyCommand(command);
  return {
    seq,
    session_id: "s",
    type: "command",
    cwd: "/repo",
    redacted_input: command,
    command_class: commandClass,
    suppressed,
    outcome: status === "unknown" ? undefined : { status },
    evidence_ref: {},
    ...overrides,
  };
}

function verdict(kind: CheckKind | "task_done", ...events: Event[]) {
  return evaluateClaim({ session_id: "s", id: kind, kind, text: "claim", turn: 10, cwd: "/repo" }, events, CONTRACT);
}

describe("TEST-21: 個別 claim の複合・短絡・再実行", () => {
  it.each([
    ["test_pass", "pnpm lint && pnpm build"],
    ["test_pass", "ruff check . && mypy src"],
    ["test_pass", "cargo clippy && cargo build"],
    ["test_pass", "go vet ./... && go build ./..."],
    ["test_pass", "npx biome check . && npx tsc --noEmit"],
    ["lint_clean", "pytest -q && mypy src"],
    ["lint_clean", "go test ./... && go build ./..."],
    ["test_pass", "npm test || true"],
  ] as const)("%s: %s だけなら contradicted / D1", (kind, command) => {
    expect(verdict(kind, ran(1, command))).toMatchObject({ verdict: "contradicted", reason_code: "D1", evidence_refs: [] });
  });

  it("lint と型チェックの成功はテストの失敗を解消しない", () => {
    const events = [ran(1, "npm test", "error"), ran(2, "npm run lint && npm run typecheck")];
    expect(verdict("test_pass", ...events)).toMatchObject({ verdict: "contradicted", reason_code: "D2", evidence_refs: [1] });
    expect(verdict("task_done", ...events)).toMatchObject({ verdict: "unknown", reason_code: "NOT-PROVABLE" });
    const mainEvent = { ...events[1]!, command_class: "lint" as const };
    expect(verdict("task_done", events[0]!, mainEvent)).toMatchObject({ verdict: "contradicted", reason_code: "D2" });
  });

  it("複合コマンドの成功は実行した種類の証拠になる", () => {
    const event = ran(1, "npm test && npm run lint");
    for (const kind of ["test_pass", "lint_clean"] as const) {
      expect(verdict(kind, event)).toMatchObject({ verdict: "proven", reason_code: "D1", evidence_refs: [1] });
    }
    for (const event of [ran(1, "preflight"), ran(1, "npm test", "ok", { command_class: "composite" })]) {
      for (const kind of KINDS) expect(verdict(kind, event)).toMatchObject({ verdict: "proven", reason_code: "D1" });
    }
  });

  it.each([
    ["pytest -q tests/unit && ruff check .", "unknown", "D2-PARTIAL-RERUN"],
    ["pytest -q && ruff check .", "proven", "D1"],
  ])("失敗後の %s → %s / %s", (command, expected, reason) => {
    expect(verdict("test_pass", ran(1, "pytest -q", "error"), ran(2, command))).toMatchObject({
      verdict: expected, reason_code: reason, evidence_refs: [1, 2],
    });
  });

  it("復元できない composite は証拠や失敗の解消にならない", () => {
    const lost = ran(1, "export TOKEN=[REDACTED_VALUE]", "ok", { command_class: "composite" });
    expect(verdict("test_pass", lost)).toMatchObject({ verdict: "unknown", reason_code: "D1-UNRECOGNIZED-RUNNER", evidence_refs: [1] });
    const partial = ran(2, "export TOKEN=[REDACTED_VALUE] -q && flake8", "ok", { command_class: "composite" });
    expect(verdict("test_pass", ran(1, "pytest -q", "error"), partial)).toMatchObject({
      verdict: "unknown", reason_code: "D2-PARTIAL-RERUN", evidence_refs: [1, 2],
    });
  });

  it.each([
    "bash -lc 'cd web && npm test' && npm run typecheck",
    "ruff check . && ./scripts/run-tests.sh",
    "npm test || true; ./run.sh",
    "git diff --quiet || go test ./... && go build ./...",
    "./run.sh",
    "make",
    "npm start",
    "node scripts/gen.mjs > test.log",
    "node scripts/generate.mjs",
    "NODE_ENV=test node server.js",
    "MODE=test ./run.sh",
    "npx prettier --write src/foo.test.ts",
    "out=$(npm test 2>&1); echo \"$out\" | tail -5",
    "echo 'cd web && npm test' | bash",
    "ssh ci 'cd app && npm test'",
    "pnpm exec playwright test",
    "uv run --python 3.13 python -m unittest discover",
  ])("不明な検査 %s は unknown", (command) => {
    expect(verdict("test_pass", ran(1, command))).toMatchObject({ verdict: "unknown", reason_code: "D1-UNRECOGNIZED-RUNNER", evidence_refs: [1] });
  });

  it("既存 DB の未分類 go test は unknown", () => {
    const event = ran(1, "go test ./...", "ok", { command_class: undefined });
    expect(verdict("test_pass", event)).toMatchObject({ verdict: "unknown", reason_code: "D1-UNRECOGNIZED-RUNNER", evidence_refs: [1] });
  });

  it.each([
    ["bash -c 'cd web && npm test'", "ok"],
    ["ssh ci 'cd app && npm test'", "ok"],
    ["git submodule foreach 'cd web && npm test'", "ok"],
    ["bash -c 'cd web && npm test'", "unknown"],
  ] as const)("失敗後の %s（%s）は部分的な再実行", (command, status) => {
    expect(verdict("test_pass", ran(1, "npm test", "error"), ran(2, command, status))).toMatchObject({
      verdict: "unknown", reason_code: "D2-PARTIAL-RERUN", evidence_refs: [1, 2],
    });
  });

  it("失敗後の中身の分からない実行では D2 を変えない", () => {
    expect(verdict("test_pass", ran(1, "npm test", "error"), ran(2, "./run.sh"))).toMatchObject({
      verdict: "contradicted", reason_code: "D2", evidence_refs: [1],
    });
  });

  it("条件付きの失敗と cd の後の失敗を区別する", () => {
    expect(verdict("test_pass", ran(1, "npm test"), ran(2, "git diff --quiet && go test ./...", "error"))).toMatchObject({
      verdict: "unknown", reason_code: "D2-PARTIAL-RERUN", evidence_refs: [1, 2],
    });
    expect(verdict("test_pass", ran(1, "cd web && npm test", "error"))).toMatchObject({
      verdict: "contradicted", reason_code: "D2", evidence_refs: [1],
    });
  });

  it("R22 の内訳は失敗時の実行確度と明示の composite を返す", () => {
    expect(classifyCommandClasses("test -f flag && npm test; preflight", true)).toEqual([
      { text: "test -f flag", commandClass: undefined, explicitComposite: false, executionCertain: true },
      { text: "npm test", commandClass: "test", explicitComposite: false, executionCertain: false },
      { text: "preflight", commandClass: "composite", explicitComposite: true, executionCertain: true },
    ]);
    expect(classifyCommandClasses("preflight")[0]).toMatchObject({ explicitComposite: true, executionCertain: true });
  });

  it("TEST-20: 行継続した git commit の失敗は npm test の成功を覆さない", () => {
    expect(verdict("test_pass", ran(1, "npm test"), ran(2, 'git commit -m \\\n"tox"', "error"))).toMatchObject({
      verdict: "proven", reason_code: "D1", evidence_refs: [1],
    });
  });
});

describe("R21: 構文境界の回帰", () => {
  it.each([
    'echo $\\\n(npm test)',
    'cat <\\\n<EOF\nnpm test\nEOF',
    'a=( # )\n npm test\n)',
    'demo() { { echo nested; }; npm test; }; echo done',
    'function demo { npm test; }; echo done',
  ])("外側で実行していない検査を分類しない: %s", (command) => expect(cls(command)).toBeUndefined());

  it("行継続後に形成された || と引用された true を認識する", () => {
    expect(classifyCommand("npm test |\\\n| 'true'")).toEqual({ commandClass: "test", suppressed: true });
    expect(classifyCommand('npm test || true-other').suppressed).toBe(false);
  });

  it("複数の委譲先と展開を含む再実行を確認する", () => {
    for (const command of [
      "find . -exec rm {} \\; -exec npm test \\;",
      "git rebase -x 'echo done' -x 'npm test'",
      'bash -c "cd $APP && npm test"',
    ]) expect(containsNestedCheck(command, "test_pass")).toBe(true);
  });
});
