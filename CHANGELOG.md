# Changelog

## Unreleased

- Require Node.js 22.14.0 or later. Node.js 18 and 20 have reached end of life.
- Run dependency installation, type checking, and tests in CI on Node.js 22, 24, and 26, with fail-fast disabled.
- Upgrade `better-sqlite3` to `^13.2.0` for Node.js 26 support.
- Recognize more test, lint, and build runners, including paths such as `.venv/bin/tox`. Look past simple leading assignments, plain `env`, `time`, `command`, and `npx --yes` or `npx -y` in commands without `((`, `[[`, `=(`, or `<<`. Re-ingest existing transcripts to apply the new command classification to an existing database.
- Return `unknown / D1-UNRECOGNIZED-RUNNER` when evidence for a check is missing and an earlier command may have run a check. Show the possible commands in `evidence_refs`. M1 and M3 omit mutations when such a command would remain before the claim.
- Treat `(cd app && npm ci)`, `git status>/dev/null`, and two-word version queries such as `node -v` and `gh --version` as inactive when evaluating missing evidence. Keep repeated-whitespace handling linear.
- Scope M2, M4, and M6 mutation candidates to the claim's working directory when known. Skip M4 when deleting a successful rerun would also delete a tool use or result line shared with another event.
- Limit successful reconstructable mixed composites to the kinds they contain. Named aggregates such as `preflight` and composite errors still cover all three kinds.
- 条件文からの誤抽出は未対応。
- Include the runtime classification and redaction dictionaries in the npm package and verify the tarball with `scripts/pack-smoke.sh`.
- The classifier can count runner names in quoted text or heredocs and options such as `--help` and `--collect-only`. A pipeline or later command can hide a check's exit status. A classified check can inherit an error from an earlier part of the command. The README lists these evidence limits and the known redaction gap for quoted assignments.
