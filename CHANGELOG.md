# Changelog

## Unreleased

- Require Node.js 22.14.0 or later. Node.js 18 and 20 have reached end of life.
- Run dependency installation, type checking, and tests in CI on Node.js 22, 24, and 26, with fail-fast disabled.
- Upgrade `better-sqlite3` to `^13.2.0` for Node.js 26 support.
- Return `unknown` / `D1-UNRECOGNIZED-RUNNER` instead of `contradicted` / `D1` when no classified check ran but an unclassified command looks like one (for example, a custom test script).
- Recognize more test, lint, and build runners (Python, Go, Rust, JVM, Ruby, .NET, and more pnpm/yarn forms), and look past leading `NAME=value`, `env`, `time`, `command`, and `npx --yes`. Classification happens at ingest time: existing databases keep the old classification until you ingest the transcripts again.
- Stop extracting `test_pass`, `lint_clean`, and `build_ok` claims from conditional, future, instructional, and interrogative sentences.
- Skip mutation operators M1 and M3 where an unclassified check-like command would invalidate their expected verdict.
- Include the runtime `fixtures/*.json` files in the npm package, and add `scripts/pack-smoke.sh` to verify the packed tarball.
