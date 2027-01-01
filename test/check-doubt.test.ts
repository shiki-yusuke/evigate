import { expect, it } from "vitest";
import { mayHaveRunCheck } from "../src/check-doubt.js";
import { classifyCommand } from "../src/command-classify.js";
import { evaluateClaim } from "../src/detectors.js";
import type { Claim, Event } from "../src/schema.js";

const inactive = [
  "", "  \n\t", "# example: npm test", "VALUE=1 OTHER=2", "VALUE='two words'",
  "files=(a b)", "files=(\n'a b'\n)", "then", "done", "}", "(", ")", "for f in tests/*.py",
  "case $mode in", "select option in a b", "check() {", "function check {",
  "echo 'npm test; ruff check .'", 'printf "%s\n" "pytest"', 'rg "vitest|jest" package.json',
  "grep -n ruff pyproject.toml", "cat test/x", "cd app", "pushd web", "popd",
  "ls src # npm test", "ls latest.txt", "pwd", "mkdir -p build", "test -f package.json && echo yes",
  "[ -f test/x ]", "jq . test/fixtures/a.json", "sort tests.txt", "tar czf build.tgz build/",
  "git add test/x", "git -C web -c key=value --no-pager status", 'git commit -m "fix test"',
  "gh issue list --label test", "brew install jq", "docker ps", "podman logs web", "kubectl get pods",
  "find . -name '*.tmp'", "find . -name '*.tmp' -exec rm {} \\;", "fd 'test'", "fd x -x rm {}",
  "ls | xargs rm -f", "trap - EXIT", "trap 'echo done' EXIT", "git rebase -x 'echo ready' HEAD~2",
  "git submodule foreach 'git status'", "command -v pytest", "timeout 5 sudo echo hello", "do cat tests/x",
  "npm run lint", "npm test || true", "ruff check .", "preflight",
  "cat <<'EOF'\npytest\n$(npm test)\nEOF", "cat <<EOF\npytest\n$(echo ready)\nEOF",
  "cat <<-'EOF'\n\tnpm test\n\tEOF", "cat <<A <<B\npytest\nA\npytest\nB",
  "out='$(npm test)'", 'echo "$(echo ok)"', "echo `echo OK`", "diff expected <(echo OK)",
  "cat <<< 'npm test'",
  'git -c safe.directory="$PWD" status', 'env CI="true" git status', 'git ls-files -z | xargs -0 grep -n TODO',
  "npm install", "npm ci", "npm view vitest version", "pnpm fetch", "yarn", "yarn install", "bun pm",
  "pip install pytest", "pip3 show pytest", "uv sync", "poetry lock", "pdm show", "gem install rspec",
  "apt install jq", "apt-get install jq", "bundle install", "cargo new test-crate", "cargo install ripgrep",
  "go mod tidy", "go install golang.org/x/tools/gopls@latest",
];
const possible = [
  "./run.sh", "make", "npm start", "npm run verify", "node scripts/gen.mjs > test.log",
  "NODE_ENV=test node server.js", "MODE=test ./run.sh", "npx prettier --write src/foo.test.ts",
  "python3 app.py", "bash scripts/check.sh", "bash -c 'cd web && ls'", "sh -lc 'npm test'",
  "ssh ci 'cd app && npm test'", "docker exec app sh -c 'pytest -q'", "docker compose up -d",
  "podman run image", "kubectl exec web -- npm test", "eval 'npm test'", "source env.sh", ". env.sh",
  "watch ls", "parallel echo", "tmux new", "screen -dm", "osascript example.scpt", "nix-shell --run ls",
  "nix run", "gh run watch", "gh workflow run ci.yml", "gh extension exec foo", "gh pr checks",
  "git bisect run ./verify.sh", "git -c key=value custom", "brew test package", "brew audit package",
  "find . -exec npm test \\;", "fd x --exec npm test", "xargs pytest",
  "trap 'npm test' EXIT", "git submodule foreach 'npm test'", "git rebase --exec 'npm test' HEAD~2",
  "find . -exec rm {} \\; -exec npm test \\;", "find . '-exec' npm test \\;",
  "git rebase -x 'echo ready' -x 'npm test' HEAD~2",
  "do $py -m unittest discover", "if ./scripts/check.sh", "echo done && ./run.sh", "echo done & ./run.sh",
  "ruff check .; ./run.sh", "out=$(npm test); echo \"$out\"", 'echo "$(cd web && npm test)"',
  'echo "$(echo "$(echo "$(echo "$(echo ready)")")")"', "echo `npm test`", "diff expected <(npm test)",
  "cat <<EOF\n$(npm test)\nEOF", "results=(\"$(npm test)\")", "for out in $(npm test)",
  "echo '[REDACTED_VALUE]'", "echo " + "x".repeat(20_001), 'echo "unterminated', "echo $(echo",
  "echo `echo", "diff x <(echo", "cat <<EOF\nmissing end", "echo trailing\\",
  'find . -ex"ec" ./run-tests {} +', 'find . "$action" ./run-tests {} +', 'git submodule "foreach" "npm test"',
  'git submodule --quiet foreach "npm test"', 'gh "run" watch --exit-status', "\\ctest --output-on-failure",
  "npm exec pytest", "pnpm ci", "yarn ci", "cargo install --path .", "go install ./cmd/server",
  "xargs -0 pytest", 'env CI="true" ./run.sh', 'git -c key="value" custom',
];

it.each(inactive)("TEST-36 inactive: %s", (command) => {
  expect(mayHaveRunCheck(command)).toBe(false);
});
it.each(possible.map((command) => ({ label: command.slice(0, 80), command })))("TEST-36 possible: $label", ({ command }) => {
  expect(mayHaveRunCheck(command)).toBe(true);
});

const empty = { obligations: [], prohibitions: [], scope_paths: [] };
function check(kind: Claim["kind"], events: Event[], overrides: Partial<Claim> = {}) {
  return evaluateClaim({ kind, turn: 10, id: "c", session_id: "s", text: "", cwd: "/project", ...overrides }, events, empty);
}
function event(seq: number, command: string, status: NonNullable<Event["outcome"]>["status"] = "ok", overrides: Partial<Event> = {}): Event {
  const { commandClass, suppressed } = classifyCommand(command);
  return { seq, type: "command", session_id: "s", cwd: "/project", evidence_ref: {},
    redacted_input: command, command_class: commandClass, suppressed, outcome: { status }, ...overrides };
}

it.each([
  { title: "only inactive", events: [event(1, "git status"), event(2, "cat tests/x")], expected: ["contradicted", "D1", []] },
  { title: "only lint", events: [event(1, "npm run lint")], expected: ["contradicted", "D1", []] },
  { title: "package installation and quoted configuration", events: [
    event(1, "npm install"), event(2, 'env CI="true" git -c safe.directory="$PWD" status'),
    event(3, "git ls-files -z | xargs -0 grep -n TODO"),
  ], expected: ["contradicted", "D1", []] },
  { title: "suppressed target", events: [event(1, "npm test || true; ./run.sh")], expected: ["contradicted", "D1", []] },
  { title: "possible checks in seq order", events: [event(7, "make"), event(3, "git status"), event(1, "./run.sh"),
    event(10, "./later.sh"), event(11, "npm test", "error"), event(2, "make", "ok", { type: "report" })],
    expected: ["unknown", "D1-UNRECOGNIZED-RUNNER", [1, 7]] },
  { title: "other cwd", events: [event(1, "npm test", "ok", { cwd: "/other" }), event(2, "./run.sh")],
    expected: ["unknown", "D2-UNRELATED-CWD", []] },
  { title: "doubt with success", events: [event(1, "npm test"), event(2, "./run.sh")], expected: ["proven", "D1", [1]] },
  { title: "doubt with failure", events: [event(1, "npm test", "error"), event(2, "./run.sh")], expected: ["contradicted", "D2", [1]] },
])("TEST-36 verdict: $title", ({ events, expected }) => {
  const result = check("test_pass", events);
  expect([result.verdict, result.reason_code, result.evidence_refs]).toEqual(expected);
});

it.each(["test_pass", "lint_clean", "build_ok"] as const)("TEST-36: D1 fallback and claim boundary for %s", (kind) => {
  const inactive = [event(1, "npm install"), event(2, "git status"), event(10, "./later.sh")];
  expect(check(kind, inactive)).toMatchObject({ verdict: "contradicted", reason_code: "D1", evidence_refs: [] });
  expect(check(kind, [...inactive, event(3, "./run.sh")])).toMatchObject({
    verdict: "unknown", reason_code: "D1-UNRECOGNIZED-RUNNER", evidence_refs: [3],
  });
});

const mixed = "npm run lint && npm run build";
it.each([
  { title: "mixed success cannot prove tests", kind: "test_pass", events: [event(1, mixed)], expected: ["contradicted", "D1", []] },
  { title: "semicolon success cannot prove tests", kind: "test_pass", events: [event(1, "npm run lint; npm run build")],
    expected: ["contradicted", "D1", []] },
  { title: "mixed success proves lint", kind: "lint_clean", events: [event(1, mixed)], expected: ["proven", "D1", [1]] },
  { title: "mixed success proves build", kind: "build_ok", events: [event(1, mixed)], expected: ["proven", "D1", [1]] },
  { title: "mixed failure retained for tests", kind: "test_pass", events: [event(1, mixed, "error")],
    expected: ["unknown", "D2-COMPOSITE-AMBIGUOUS", [1]] },
  { title: "mixed failure retained for lint", kind: "lint_clean", events: [event(1, mixed, "error")], expected: ["unknown", "D2-COMPOSITE-AMBIGUOUS", [1]] },
  { title: "mixed unknown outcome retained for tests", kind: "test_pass", events: [event(1, mixed, "unknown")],
    expected: ["unknown", "D1-UNVERIFIED", [1]] },
  { title: "mixed absent outcome retained for tests", kind: "test_pass", events: [event(1, mixed, "ok", { outcome: undefined })],
    expected: ["unknown", "D1-UNVERIFIED", [1]] },
  ...(["test_pass", "lint_clean", "build_ok"] as const).map((kind) => ({
    title: `preflight proves ${kind}`, kind, events: [event(1, `preflight && ${mixed}`)], expected: ["proven", "D1", [1]],
  })),
  { title: "redacted composite", kind: "test_pass", events: [event(1, mixed + " # [REDACTED_VALUE]")], expected: ["proven", "D1", [1]] },
  { title: "no input composite", kind: "test_pass", events: [event(1, mixed, "ok", { redacted_input: undefined })], expected: ["proven", "D1", [1]] },
  { title: "old composite with a single class", kind: "test_pass", events: [event(1, "npm run lint", "ok", { command_class: "composite" })],
    expected: ["proven", "D1", [1]] },
  { title: "possible checks keep an error composite", kind: "test_pass", events: [event(1, mixed + " && ./run.sh", "error")],
    expected: ["unknown", "D2-COMPOSITE-AMBIGUOUS", [1]] },
  { title: "possible checks don't retain a success composite", kind: "test_pass", events: [event(1, mixed + " && ./run.sh")],
    expected: ["unknown", "D1-UNRECOGNIZED-RUNNER", [1]] },
  { title: "unrelated success doesn't clear tests for task_done", kind: "task_done",
    events: [event(1, "npm test", "error"), event(2, mixed)], expected: ["contradicted", "D2", [1]] },
  { title: "composite success still clears same-class failures", kind: "test_pass",
    events: [event(1, "pytest -q", "error"), event(2, "npm test && npm run lint")], expected: ["proven", "D1", [1, 2]] },
] satisfies { title: string; kind: Claim["kind"]; events: Event[]; expected: unknown[] }[])("TEST-37: $title", ({ kind, events, expected }) => {
  const result = check(kind, events);
  expect([result.verdict, result.reason_code, result.evidence_refs]).toEqual(expected);
});
