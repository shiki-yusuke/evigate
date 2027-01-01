# Changelog

## Unreleased

- Use strict command classification for check results. Require a definite execution and success before returning `proven`, and attribute errors only when the command outcome identifies the failed check.
- Use coarse matching, delegated command text, and redaction markers to detect possible checks and reruns. A failure is resolved by the same normalized command or a successful named aggregate in the same working directory.
- Use the classified segments of `&&` and `;` chains as evidence for their respective checks. Apply `|| true` suppression to the affected segments. Named aggregates such as `preflight` still cover tests, lint, and build.
- Require Node.js 22.14.0 or later. Node.js 18 and 20 have reached end of life.
- Run dependency installation, type checking, and tests in CI on Node.js 22, 24, and 26, with fail-fast disabled.
- Upgrade `better-sqlite3` to `^13.2.0` for Node.js 26 support.
- Recognize more test, lint, and build runners (Python, Go, Rust, JVM, Ruby, .NET, and more pnpm/yarn forms), and look past leading `NAME=value`, `env`, `time`, `command`, and `npx --yes`. Classification happens at ingest time: existing databases keep the old classification until you ingest the transcripts again.
- Stop classifying text inside quotes and heredocs (search patterns, commit messages, generated files) as a check run, and stop classifying invocations that do not run the check, such as `--version`, `--help`, `--list`, and `cargo test --no-run`.
- Evaluate conditional, future, instructional, and question markers in the clause where they appear. Preserve separate clauses that report completed tests, lint, or builds.
- Mask full shell assignment values, including quoted words, substitutions, and heredocs.
- Suppress D1 and D2 mutations when an ambiguous failure or a possible check or rerun would invalidate the expected verdict.
- Include the runtime `fixtures/*.json` files in the npm package, and add `scripts/pack-smoke.sh` to verify the packed tarball.
- Known limitation, unchanged by this release: a check whose exit code is hidden by a pipe (`pytest -q | tail -3`) still counts as a successful run, because the transcript records the pipeline's exit code. With more runners recognized, more `proven` verdicts now rest on such runs. Treat `proven` as "a matching check ran and did not report an error", and see the README.
