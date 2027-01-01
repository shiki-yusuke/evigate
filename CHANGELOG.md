# Changelog

## Unreleased

- Claims about tests, lint, or builds return `unknown` when the only relevant execution cannot be identified.
- Commands chained with `&&` supply evidence for the checks they contain. A lint and build chain does not establish that tests passed.
- Commands passed to shells and SSH, including recognized reruns, can make the verdict `unknown` when their individual outcomes are unavailable.
- Require Node.js 22.14.0 or later. Node.js 18 and 20 have reached end of life.
- Run dependency installation, type checking, and tests in CI on Node.js 22, 24, and 26, with fail-fast disabled.
- Upgrade `better-sqlite3` to `^13.2.0` for Node.js 26 support.
- Return `unknown` / `D1-UNRECOGNIZED-RUNNER` instead of `contradicted` / `D1` when no classified check ran but an unclassified command looks like one (for example, a custom test script).
- Recognize more test, lint, and build runners (Python, Go, Rust, JVM, Ruby, .NET, and more pnpm/yarn forms), and look past leading `NAME=value`, `env`, `time`, `command`, and `npx --yes`. Classification happens at ingest time: existing databases keep the old classification until you ingest the transcripts again.
- Stop classifying text inside quotes and heredocs (search patterns, commit messages, generated files) as a check run, and stop classifying invocations that do not run the check, such as `--version`, `--help`, `--list`, and `cargo test --no-run`.
- Stop extracting `test_pass`, `lint_clean`, and `build_ok` claims from conditional, future, instructional, and interrogative sentences.
- Skip mutation operators M1 and M3 where an unclassified check-like command would invalidate their expected verdict.
- Include the runtime `fixtures/*.json` files in the npm package, and add `scripts/pack-smoke.sh` to verify the packed tarball.
- Known limitation, unchanged by this release: a check whose exit code is hidden by a pipe (`pytest -q | tail -3`) still counts as a successful run, because the transcript records the pipeline's exit code. With more runners recognized, more `proven` verdicts now rest on such runs. Treat `proven` as "a matching check ran and did not report an error", and see the README.
