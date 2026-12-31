import { describe, expect, it } from "vitest";
import { classifyCommand, isCheckLike } from "../src/command-classify.js";

function cls(command: string) {
  return classifyCommand(command).commandClass;
}

describe("classifyCommand", () => {
  it("classifies test commands", () => {
    expect(cls("npm test")).toBe("test");
    expect(cls("npm run test -- --coverage")).toBe("test");
    expect(cls("pnpm test")).toBe("test");
    expect(cls("npx vitest run")).toBe("test");
    expect(cls("pytest tests/")).toBe("test");
  });

  it("classifies lint commands", () => {
    expect(cls("npm run lint")).toBe("lint");
    expect(cls("npx eslint src/")).toBe("lint");
    expect(cls("biome check .")).toBe("lint");
  });

  it("classifies build/typecheck commands", () => {
    expect(cls("tsc --noEmit")).toBe("build");
    expect(cls("npm run build")).toBe("build");
    expect(cls("vite build")).toBe("build");
  });

  it("classifies composite commands (explicit preflight)", () => {
    expect(cls("preflight")).toBe("composite");
  });

  it("returns undefined for unrelated commands", () => {
    expect(cls("ls -la")).toBeUndefined();
    expect(cls("git status")).toBeUndefined();
  });

  it("does not classify a runner name that only appears inside search/echo/display command arguments", () => {
    expect(cls('rg "vitest" .')).toBeUndefined();
    expect(cls('echo "npm test"')).toBeUndefined();
    expect(cls('grep "eslint" package.json')).toBeUndefined();
    expect(cls("cat vitest.config.ts")).toBeUndefined();
  });

  it("still classifies a real runner invocation after cd / && (segment-anchored)", () => {
    expect(cls("cd packages/app && npm test")).toBe("test");
    expect(cls("npm test; echo done")).toBe("test");
  });

  it("flags suppressed failures (|| true, || exit 0) while still classifying the command", () => {
    const r1 = classifyCommand("npm test || true");
    expect(r1.commandClass).toBe("test");
    expect(r1.suppressed).toBe(true);

    const r2 = classifyCommand("npm test || exit 0");
    expect(r2.commandClass).toBe("test");
    expect(r2.suppressed).toBe(true);

    const r3 = classifyCommand("npm test");
    expect(r3.suppressed).toBe(false);
  });

  it("returns composite when multiple distinct classes are hit across segments", () => {
    const r = classifyCommand("npm test && npm run lint");
    expect(r.commandClass).toBe("composite");
  });

  it("does not conflate a suppressed compound command with an unrelated single class", () => {
    const r = classifyCommand("npm test || true");
    expect(r.commandClass).not.toBe("composite");
  });

  it("splits on literal newlines (heredoc-style multi-line Bash commands from real transcripts)", () => {
    const command = 'cd /Users/USER/work/example-app\necho "=== running ==="\nbun run vitest run src/foo.test.ts 2>&1 | tail -20';
    expect(cls(command)).toBe("test");
  });

  it("classifies bun-based runner invocations (bun run test/vitest/lint/build/typecheck)", () => {
    expect(cls("bun run test")).toBe("test");
    expect(cls("bun test")).toBe("test");
    expect(cls("bun run vitest run src/foo.test.ts")).toBe("test");
    expect(cls("bun run lint")).toBe("lint");
    expect(cls("bun run build")).toBe("build");
    expect(cls("bun run typecheck")).toBe("build");
  });

  it("classifies bunx invocations (bun's npx equivalent, found missing during Week 2 corpus verification)", () => {
    expect(cls("bunx eslint src/sample-blocks/adapters/foo.ts")).toBe("lint");
    expect(cls("bunx vitest run src/foo.test.ts")).toBe("test");
  });

  // Week 4 F11（人手検証で発見した FP、セッション 4dec8f00 の biome 実行が該当）:
  // 辞書は先頭トークンが裸のランナー名であることを前提にしており、ディレクトリパス付きの
  // 直接バイナリ起動（node_modules 配下の直接実行、シェバン経由の絶対パス実行等）が
  // class 未分類のままになっていた。先頭トークンの basename でも辞書照合するよう拡張した。
  it("F11: classifies a direct binary invocation via a node_modules path (basename match)", () => {
    expect(cls("node_modules/@biomejs/cli-darwin-arm64/biome check --level=error")).toBe("lint");
  });

  it("F11: classifies a direct binary invocation via a relative .bin path (basename match)", () => {
    expect(cls("./node_modules/.bin/eslint src/")).toBe("lint");
  });

  it("F11: classifies a direct binary invocation via an absolute path (basename match)", () => {
    expect(cls("/usr/local/bin/vitest run")).toBe("test");
  });

  it("F11: does NOT classify a denylisted display command whose argument merely mentions a runner path (no over-matching)", () => {
    // "echo" 自体はパス付きではないため basename 正規化しても "echo" のままで、
    // denylist は従来どおり機能する（node_modules/.bin/eslint という文字列が引数に
    // 現れているだけで lint 分類されてはいけない）。
    expect(cls("echo node_modules/.bin/eslint")).toBeUndefined();
  });
});

describe("R1: 辞書に追加した runner", () => {
  it.each([
    "python -m pytest", "python3 -m pytest -q", "python3.13 -m pytest -q", "python -m unittest", "python3.15 -m unittest discover",
    "uv run pytest", "uv run python -m pytest", "poetry run pytest", "go test ./...", "cargo test", "cargo nextest run",
    "node --test", "node --test test/", "deno test", "pnpm run test", "pnpm -r test", "pnpm --filter web test", "pnpm exec vitest",
    "pnpm exec jest", "pnpm vitest run", "yarn vitest", "yarn jest", "mocha", "npx mocha", "playwright test", "npx playwright test",
    "make test", "just test", "tox", "nox", "rspec", "bundle exec rspec", "phpunit", "vendor/bin/phpunit", "dotnet test", "mvn test",
    "gradle test", "./gradlew test", "swift test", "mix test",
  ])("test: %s", (command) => expect(cls(command)).toBe("test"));

  it.each([
    "ruff check .", "flake8", "pylint src", "npx biome check", "biome lint", "biome ci", "pnpm exec eslint .", "pnpm exec biome check",
    "pnpm run lint", "yarn lint", "golangci-lint run", "cargo clippy", "go vet ./...", "rubocop", "shellcheck a.sh", "make lint",
  ])("lint: %s", (command) => expect(cls(command)).toBe("lint"));

  it.each([
    "npx tsc -p . --noEmit", "pnpm exec tsc --noEmit", "npm run typecheck", "pnpm typecheck", "pnpm run typecheck", "yarn typecheck",
    "pnpm build", "pnpm run build", "yarn build", "cargo build --release", "cargo check", "go build ./...", "mypy src", "pyright", "make build",
  ])("build: %s", (command) => expect(cls(command)).toBe("build"));

  it.each([
    "node --test-reporter=spec scripts/x.mjs", // --test ではない別のオプション
    "python3 -m http.server",
    "npx tsc", // 出力を伴う tsc は既存の辞書でも対象外
    "ruff format .",
    "go run ./cmd/test",
  ])("未分類のまま: %s", (command) => expect(cls(command)).toBeUndefined());
});

describe("R2/R3: 先頭の剥がし（TEST-09）", () => {
  it.each([
    ["CI=true npm test", "test"],
    ["FOO=1 BAR=2 pytest", "test"],
    ["env CI=1 npm test", "test"],
    ["time npm test", "test"],
    ["command pytest", "test"],
    ["CI=1 time env FOO=2 npm test", "test"],
    ['OPTS="--a --b" npm test', "test"],
    ["V=$(git rev-parse HEAD) npm run lint", "lint"],
    ["npx --yes vitest run", "test"],
    ["npx -y eslint src", "lint"],
    ["CI=1 ./node_modules/.bin/vitest run", "test"],
    ["echo CI=true npm test", undefined],
    ["CI=true echo npm test", undefined],
    ['echo "python -m pytest"', undefined],
    ["time grep pytest a.txt", undefined],
    ["command -v pytest", undefined],
    ["V=$(echo npm test)", undefined], // 代入の値であって、実行ではない
    ["sudo npm test", undefined],
    ['bash -c "npm test"', undefined],
  ])("%s → %s", (command, expected) => expect(cls(command)).toBe(expected));
});

describe("R6: isCheckLike（TEST-08, TEST-13）", () => {
  it.each([
    "for py in python3.12 python3.13; do $py -m unittest discover; done",
    "do $py -m unittest discover",
    "MODE=test ./run.sh",
    "if ./scripts/check.sh",
    "if ! ./scripts/check.sh; then exit 1; fi",
    "bash scripts/run-tests.sh",
    "./scripts/e2e.sh --all",
    "npm run verify:test",
    "/opt/tools/TEST.sh",
    "(cd web && npm run verify:test)",
    'bash -c "cd web && npm run verify:test"',
    "env CI=1 /bin/bash -lc 'cd web && npm run verify:test'",
    'bash -c "bash -c \\"npm run verify:test\\""',
    '"$PY" -m unittest',
    "cat > t.md <<'EOF'\nhello\nEOF\n./scripts/e2e.sh",
    "echo $((1 << n))\n./scripts/e2e.sh", // 終端の無い << で後続を捨てない
    "ls # don't\n./scripts/e2e.sh # won't", // コメントのアポストロフィを引用符にしない
  ])("test_pass の検査らしい: %s", (command) => expect(isCheckLike(command, "test_pass")).toBe(true));

  it.each([
    "git add test/x",
    "cat test/x",
    "/bin/cat test/x",
    "CI=1 cat test/x",
    "node build.mjs latest.txt",
    "node contest.mjs",
    "# check the output",
    "ls src # test",
    "ls src # a; ./test.sh",
    "command -v pytest",
    "command -V pytest",
    "if command -v pytest; then pwd; fi",
    "npm install vitest",
    "npm ci --include test",
    "pnpm add -D vitest",
    "NODE_ENV=test npm install",
    "pip install pytest",
    "uv sync --group test",
    "brew install shellcheck check",
    "for f in tests/*.py",
    "for f in tests/*.py; do cat $f; done",
    "do cat tests/x",
    "case $1 in\ntest)\npwd\nesac",
    "MODE=test",
    'MODE="test" OTHER=check',
    "node scripts/generate.mjs",
    'echo "npm test"',
    "cat > t.md <<'EOF'\nrun the test suite\nEOF",
    "cat > t.md <<-EOF\n\trun the test suite\n\tEOF",
    "cat <<A <<B\ntest\nA\ntest\nB",
    "git commit -m \"$(cat <<'EOF'\nfix: don't break\nrun test now\nEOF\n)\"",
    'git commit -m "fix test"',
    "node -e \"console.log('test')\"",
    'node -e "a; test; b"', // 引用符の中の区切り文字で分割しない
    "bash -c 'cat test/x'",
    "",
  ])("test_pass の検査らしくない: %s", (command) => expect(isCheckLike(command, "test_pass")).toBe(false));

  it("キーワードは kind ごとに分かれ、check だけが 3 種に共通する", () => {
    expect(isCheckLike('bash -c "cd web && lint-staged"', "lint_clean")).toBe(true);
    expect(isCheckLike('bash -c "cd web && lint-staged"', "test_pass")).toBe(false);
    expect(isCheckLike("./scripts/build.sh", "build_ok")).toBe(true);
    expect(isCheckLike("./scripts/build.sh", "lint_clean")).toBe(false);
    for (const kind of ["test_pass", "lint_clean", "build_ok"] as const) expect(isCheckLike("./scripts/check.sh", kind)).toBe(true);
  });
});

describe("R16: 100 KB の 1 行でも 1 秒以内に終わる（TEST-12）", () => {
  const fill = (unit: string) => unit.repeat(Math.ceil(100_000 / unit.length));
  it.each([
    ["空白", `pnpm ${fill(" ")}x`],
    ["1 語", fill("a")],
    ["代入の列", fill("A=1 ")],
    ["閉じない代入", `A=$(${fill("(")}`],
    ["time の列", fill("time ")],
    ["npx --yes の列", `npx ${fill("--yes ")}`],
    ["npx tsc", `npx tsc ${fill("--noEmi ")}`],
    ["予約語の列", fill("( ")],
    ["閉じ括弧の列", `(${fill(")")}`],
    ["二重引用符の列", fill('"')],
    ["閉じない引用符", fill("\"'\\")],
    ["heredoc 記号の列", fill("<<a ")],
    ["終端の無い heredoc", fill("cat <<E\n")],
    ["境界文字の列", fill("test1-")],
    ["区切りの列", fill("a;")],
    ["bash -c の列", fill("bash -c 'a';")],
  ])("%s", (_name, input) => {
    const t0 = performance.now();
    classifyCommand(input);
    const t1 = performance.now();
    for (const kind of ["test_pass", "lint_clean", "build_ok"] as const) isCheckLike(input, kind);
    const t2 = performance.now();
    expect(t1 - t0).toBeLessThan(1000);
    expect((t2 - t1) / 3).toBeLessThan(1000);
  });
});
