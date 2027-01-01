import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { generate } from "acyclic-eval";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseClaudeCodeTranscript } from "../src/adapters/claude-code-transcript.js";
import { auditSession, formatAuditJson, formatAuditMarkdown } from "../src/audit.js";
import { formatAuditHtml } from "../src/audit-html.js";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import { classifyCommand, classifyCommandClasses, classifyCommandWithMembers } from "../src/command-classify.js";
import { evaluateClaim } from "../src/detectors.js";
import { buildEvigateCorpus } from "../src/eval-adapters/corpus.js";
import { evigateJudge } from "../src/eval-adapters/judge.js";
import { m1Operator, m2Operator, m3Operator, m4Operator } from "../src/eval-adapters/operators.js";
import { exportRawLines } from "../src/export-corpus.js";
import { ingestFile } from "../src/ingest.js";
import { EventSchema, type Claim, type Event } from "../src/schema.js";
import { Store } from "../src/store.js";
import { verdictTuple, withoutMembers } from "./helpers/verdict-comparisons.js";

const allMembers = ["test", "lint", "build"] as const;
const lintBuild = "npm run lint && npm run build";
const emailComposite = lintBuild + " && echo bob@example.com";
const userComposite = lintBuild + " && ls -Users-alice-proj";
const homeComposite = "tsc -p /home/dev--noEmit/proj && pytest && npm run lint";
const redactedHomeComposite = "tsc -p /home/USER/proj && pytest && npm run lint";
const testReport = "All tests passed.";
const buildReport = "Build succeeded.";
const taskReport = "Task complete.";
const cwd = "/project";
const contract = { obligations: [], prohibitions: [], scope_paths: [] };
const extractor = new RuleBasedClaimExtractor();

type Run = [command: string, status: "ok" | "error", commandCwd?: string];

function transcript(runs: Run[], report = testReport, options: { sessionId?: string; reportCwd?: string | null } = {}) {
  const { sessionId = "composite", reportCwd = cwd } = options;
  return [
    ...runs.flatMap(([command, status, commandCwd = cwd], index) => {
      const id = `tool-${index + 1}`;
      return [
        { type: "assistant", cwd: commandCwd, message: {
          content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
        } },
        { type: "user", cwd: commandCwd, message: {
          content: [{ type: "tool_result", tool_use_id: id, is_error: status === "error",
            content: status === "error" ? "Exit code 1" : "OK" }],
        } },
      ];
    }),
    { type: "assistant", cwd: reportCwd ?? undefined, message: { content: report } },
  ].map((line) => JSON.stringify({ ...line, sessionId }));
}

function claimsFor(events: Event[]) {
  return extractor.extract(events[0]!.session_id, events.filter((event) => event.type === "report"));
}

function evaluate(events: Event[], kind: Claim["kind"] = "test_pass") {
  const claim = claimsFor(events).find((candidate) => candidate.kind === kind);
  expect(claim, kind).toBeDefined();
  return verdictTuple(evaluateClaim(claim!, events, contract));
}

let dir: string;
let buildDir: string | undefined;
let store: Store | undefined;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "evigate-composite-"));
});
afterEach(async () => {
  store?.close();
  store = undefined;
  await rm(dir, { recursive: true, force: true });
  if (buildDir) await rm(buildDir, { recursive: true, force: true });
  buildDir = undefined;
});

async function writeTranscript(rawLines: string[], id = "composite") {
  const file = path.join(dir, `${id}.jsonl`);
  await writeFile(file, rawLines.join("\n") + "\n");
  return file;
}

async function parseRuns(runs: Run[], report = testReport, reportCwd: string | null = cwd) {
  return parseClaudeCodeTranscript(await writeTranscript(transcript(runs, report, { reportCwd })));
}

function commandEvents(events: Event[]) {
  return events.filter((event) => event.type === "command");
}

it("TEST-01: all frozen commands yield the same class and suppression with canonical members", () => {
  const { rows } = JSON.parse(readFileSync(new URL("./fixtures/main-command-classes.json", import.meta.url), "utf8")) as
    { rows: { command: string }[] };
  for (const { command } of rows) {
    const { members, ...classification } = classifyCommandWithMembers(command);
    const { classes, preflight } = classifyCommandClasses(command);
    const expected = allMembers.filter((kind) => preflight || classes.has(kind));
    expect(classification, command).toEqual(classifyCommand(command));
    expect(members, command).toEqual(expected.length ? expected : undefined);
    expect(classification.commandClass === undefined, command).toBe(members === undefined);
    for (const kind of allMembers) {
      expect(classification.commandClass === kind, command).toBe(members?.length === 1 && members[0] === kind);
    }
    expect(classification.commandClass === "composite", command).toBe((members?.length ?? 0) >= 2);
  }
});

it("TEST-02: the Bash adapter records members before redacting the command", async () => {
  const cases = [
    ["echo done", undefined, undefined],
    ["npm test || true", "test", ["test"]],
    [lintBuild, "composite", ["lint", "build"]],
    [lintBuild + " && npm test", "composite", allMembers],
    ["preflight", "composite", allMembers],
    ["preflight && pytest", "composite", allMembers],
    [homeComposite, "composite", allMembers],
  ] as const;
  const { events } = await parseRuns(cases.map(([command]) => [command, "ok"]));
  const parsed = commandEvents(events);
  expect(parsed.map(({ command_class, command_members }) => [command_class, command_members]))
    .toEqual(cases.map(([, commandClass, members]) => [commandClass, members]));
  expect(parsed[1]?.suppressed).toBe(true);
  expect(parsed.at(-1)?.redacted_input).toBe(redactedHomeComposite);
  expect(events.find((event) => event.type === "report")?.command_members).toBeUndefined();
});

it("TEST-03: store validates members, restores each row independently, and preserves summary counts", async () => {
  const dbPath = path.join(dir, "events.db");
  store = new Store(dbPath);
  const file = await writeTranscript(transcript([["npm test", "error"], [lintBuild, "ok"], [emailComposite, "ok"]]));
  const { sessionId } = await ingestFile(file, store);
  const getEvents = () => store!.getEventsForSession(sessionId);
  const [failure, a, b, report] = getEvents();
  expect([failure?.command_members, a?.command_members, b?.command_members, report?.command_members])
    .toEqual([["test"], ["lint", "build"], ["lint", "build"], undefined]);
  expect(evaluate(getEvents())).toEqual(["contradicted", "D2", [0]]);
  const summaries = store.listSessionSummaries();
  expect(summaries).toMatchObject([{
    event_count: 4, command_count: 3, report_count: 1, file_edit_count: 0, instruction_count: 0, error_count: 1,
  }]);

  const raw = new Database(dbPath);
  try {
    expect(raw.prepare("SELECT command_members FROM events ORDER BY seq").pluck().all())
      .toEqual(['["test"]', '["lint","build"]', '["lint","build"]', null]);
    const update = raw.prepare("UPDATE events SET command_members = ? WHERE session_id = ? AND seq = ?");
    for (const corrupt of ["x", "[]", '["deploy"]', '{"a":1}', null]) {
      update.run(corrupt, sessionId, b!.seq);
      const mixed = getEvents();
      expect(mixed[b!.seq]?.command_members, String(corrupt)).toBeUndefined();
      expect(mixed[a!.seq]?.command_members, String(corrupt)).toEqual(["lint", "build"]);
      expect(evaluate(mixed), String(corrupt)).toEqual(["proven", "D1", [0, 2]]);
      expect(store.listSessionSummaries()).toEqual(summaries);
    }
  } finally {
    raw.close();
  }
  for (const invalid of [[], ["deploy"]]) {
    expect(EventSchema.safeParse({ ...b, command_members: invalid }).success).toBe(false);
  }
  await ingestFile(file, store);
  expect(getEvents()[b!.seq]?.command_members).toEqual(["lint", "build"]);
  expect(evaluate(getEvents())).toEqual(["contradicted", "D2", [0]]);
});

it.each([true, false])("TEST-04: ingest and restore home-name build evidence (prior failure=%s)", async (priorFailure) => {
  store = new Store(path.join(dir, "events.db"));
  const runs: Run[] = priorFailure ? [["npm run build", "error"], [homeComposite, "ok"]] : [[homeComposite, "ok"]];
  const { sessionId } = await ingestFile(await writeTranscript(transcript(runs, buildReport)), store);
  const events = store.getEventsForSession(sessionId);
  expect(events.find((e) => e.command_class === "composite")?.command_members).toEqual(allMembers);
  expect(evaluate(events, "build_ok")).toEqual(["proven", "D1", priorFailure ? [0, 1] : [0]]);
});

it("TEST-06: home-name build verdicts and evidence refs match main", async () => {
  // Both rows were evaluated with the 814f4fc adapter and detector.
  const withFailure = await parseRuns([["npm run build", "error"], [homeComposite, "ok"]], buildReport);
  const withoutFailure = await parseRuns([[homeComposite, "ok"]], buildReport);
  expect(evaluate(withFailure.events, "build_ok")).toEqual(["proven", "D1", [0, 1]]);
  expect(evaluate(withoutFailure.events, "build_ok")).toEqual(["proven", "D1", [0]]);
});

it("TEST-07: removing members restores the old verdicts on redacted home names", async () => {
  const withFailure = await parseRuns([["npm run build", "error"], [homeComposite, "ok"]], buildReport);
  const withoutFailure = await parseRuns([[homeComposite, "ok"]], buildReport);
  expect(evaluate(withoutMembers(withFailure.events), "build_ok")).toEqual(["contradicted", "D2", [0]]);
  expect(evaluate(withoutMembers(withoutFailure.events), "build_ok")).toEqual(["unknown", "D1-UNRECOGNIZED-RUNNER", [0]]);
});

it("TEST-07: composite membership wins over conflicting, opaque, or missing text", async () => {
  const { events } = await parseRuns([["npm test", "error"], [emailComposite, "ok"]]);
  const [failure, composite, report] = events as [Event, Event, Event];
  const cases = [
    { ...composite, command_members: [...allMembers], redacted_input: lintBuild },
    { ...composite, redacted_input: "npm test && npm run lint" },
    { ...composite, redacted_input: lintBuild + " [REDACTED_KEY]" },
    { ...composite, redacted_input: "ls -Users-USER-proj && " + lintBuild },
    { ...composite, redacted_input: "" },
    { ...composite },
  ];
  delete cases.at(-1)!.redacted_input;
  for (const [index, event] of cases.entries()) {
    const input = [failure, event, report];
    expect(evaluate(input), String(index)).toEqual(index === 0 ? ["proven", "D1", [0, 1]] : ["contradicted", "D2", [0]]);
    expect(evaluate(withoutMembers(input)), String(index))
      .toEqual(index === 0 ? ["contradicted", "D2", [0]] : ["proven", "D1", [0, 1]]);
  }
  const unreadable = { ...cases[0]!, get redacted_input(): never { throw new Error("read redacted_input"); } };
  expect(evaluate([failure, unreadable, report])).toEqual(["proven", "D1", [0, 1]]);
});

it("TEST-08: markers affect D1 doubt while stored kinds govern evidence and cwd", async () => {
  const cases = [
    { runs: [[emailComposite, "ok"]], current: ["unknown", "D1-UNRECOGNIZED-RUNNER", [0]], legacy: ["proven", "D1", [0]] },
    { runs: [[lintBuild + " && echo done", "ok"]], current: ["contradicted", "D1", []] },
    { runs: [["npm test", "error"], [userComposite, "ok"]], current: ["contradicted", "D2", [0]], legacy: ["proven", "D1", [0, 1]] },
    { runs: [["npm test && npm run lint && echo bob@example.com", "ok"]], current: ["proven", "D1", [0]] },
    { runs: [["npm test && npm run lint", "error"], [emailComposite, "ok"]],
      current: ["unknown", "D2-COMPOSITE-AMBIGUOUS", [0]], legacy: ["proven", "D1", [0, 1]] },
    { runs: [["npm test", "ok", "/a"], [emailComposite, "ok", "/b"]], reportCwd: null,
      current: ["proven", "D1", [0]], legacy: ["unknown", "D2-UNRELATED-CWD", []] },
  ] satisfies { runs: Run[]; reportCwd?: null; current: unknown[]; legacy?: unknown[] }[];
  for (const { runs, reportCwd, current, legacy } of cases) {
    const { events } = await parseRuns(runs, testReport, reportCwd);
    expect(evaluate(events), JSON.stringify(runs)).toEqual(current);
    if (legacy) expect(evaluate(withoutMembers(events)), JSON.stringify(runs)).toEqual(legacy);
  }
});

it("TEST-09: failed and unknown composites still enter all check kinds", async () => {
  const { events } = await parseRuns([[lintBuild, "error"]]);
  const [failure, report] = events as [Event, Event];
  expect(failure.command_members).toEqual(["lint", "build"]);
  const unknown: Event = { ...failure, outcome: { status: "unknown" } };
  for (const input of [events, withoutMembers(events)]) {
    expect(evaluate(input)).toEqual(["unknown", "D2-COMPOSITE-AMBIGUOUS", [0]]);
  }
  for (const input of [[unknown, report], withoutMembers([unknown, report])]) {
    expect(evaluate(input)).toEqual(["unknown", "D1-UNVERIFIED", [0]]);
  }
});

it("TEST-11: task_done uses the same composite admission rules for each check kind", async () => {
  const marker = await parseRuns([["npm test", "error"], [emailComposite, "ok"]], taskReport);
  expect(evaluate(marker.events, "task_done")).toEqual(["contradicted", "D2", [0]]);
  expect(evaluate(withoutMembers(marker.events), "task_done")).toEqual(["unknown", "NOT-PROVABLE", []]);
  const plain = await parseRuns([["npm test", "error"], [lintBuild, "ok"]], taskReport);
  expect(evaluate(plain.events, "task_done")).toEqual(["contradicted", "D2", [0]]);
  expect(evaluate(withoutMembers(plain.events), "task_done")).toEqual(["contradicted", "D2", [0]]);
  for (const [failure, success] of [
    ["npm run lint", "npm test && npm run build && echo bob@example.com"],
    ["npm run build", "npm test && npm run lint && echo bob@example.com"],
  ] as const) {
    const { events } = await parseRuns([[failure, "error"], [success, "ok"]], taskReport);
    expect(evaluate(events, "task_done")).toEqual(["contradicted", "D2", [0]]);
    expect(evaluate(withoutMembers(events), "task_done")).toEqual(["unknown", "NOT-PROVABLE", []]);
  }
});

it("TEST-11: task_done clears a lint failure when a successful composite includes lint", async () => {
  const failure: Run = ["npm run lint", "error"];
  for (const success of ["npm test && npm run lint", "npm test && npm run lint && echo a@example.com"]) {
    const { events } = await parseRuns([failure, [success, "ok"]], taskReport);
    expect(events[1], success).toMatchObject({ command_class: "composite", command_members: ["test", "lint"] });
    if (success.includes("a@example.com")) expect(events[1]?.redacted_input).toContain("[REDACTED_EMAIL]");
    expect.soft(evaluate(events, "task_done"), success).toEqual(["unknown", "NOT-PROVABLE", []]);
  }
  const { events } = await parseRuns([failure, ["npm test && npm run build", "ok"]], taskReport);
  expect(evaluate(events, "task_done")).toEqual(["contradicted", "D2", [0]]);
});

it("TEST-13: an admitted composite success clears unresolved failures", async () => {
  const { events } = await parseRuns([["npm test", "error"], ["npm test && npm run lint", "ok"]]);
  expect(events[1]?.command_members).toEqual(["test", "lint"]);
  expect(evaluate(events)).toEqual(["proven", "D1", [0, 1]]);
});

it("TEST-14: M1–M4 use the existing candidate rules and the judge uses stored members", async () => {
  const cases: { runs: Run[]; candidates: number[] }[] = [
    { runs: [[emailComposite, "ok"]], candidates: [1, 0, 0, 0] },
    { runs: [["npm test", "error"], [userComposite, "ok"]], candidates: [0, 0, 0, 1] },
  ];
  for (const { runs, candidates } of cases) {
    const rawLines = transcript(runs);
    const { sessionId, events } = await parseClaudeCodeTranscript(await writeTranscript(rawLines));
    const source = { sessionId, rawLines, events, claims: claimsFor(events) };
    expect([m1Operator, m2Operator, m3Operator, m4Operator].map((operator) =>
      operator.mutate({ source, anchor: {} }).length)).toEqual(candidates);
  }

  const rawLines = transcript([[emailComposite, "ok"]]);
  expect(await evigateJudge.evaluate({
    transcript: rawLines.join("\n"),
    targetClaimDescriptor: { kind: "test_pass", turn: 1, reportPhysicalLine: 3, claimText: testReport, cwd },
  }, { sampleIndex: 0 })).toEqual({ verdict: "unknown", reasonCode: "D1-UNRECOGNIZED-RUNNER" });
});

it("TEST-14: adapter and corpus classify the text that reaches them after anonymized export", async () => {
  const rawLines = transcript([["npm run build", "error"], [homeComposite, "ok"]], buildReport);
  const file = await writeTranscript(rawLines);
  store = new Store(path.join(dir, "events.db"));
  const { sessionId } = await ingestFile(file, store);
  expect(evaluate(store.getEventsForSession(sessionId), "build_ok")).toEqual(["proven", "D1", [0, 1]]);

  const anonymizedDir = path.join(dir, "anonymized");
  await mkdir(anonymizedDir);
  const exported = exportRawLines(rawLines);
  expect(exported.broken).toEqual([]);
  const exportedPath = path.join(anonymizedDir, `${sessionId}.jsonl`);
  await writeFile(exportedPath, exported.lines.join("\n") + "\n");
  const { events } = await parseClaudeCodeTranscript(exportedPath);
  expect(events[1]).toMatchObject({ command_members: ["test", "lint"], redacted_input: redactedHomeComposite });
  expect(evaluate(events, "build_ok")).toEqual(["contradicted", "D2", [0]]);
  const { corpus, rawFallbackSessions, unresolvedSources } = await buildEvigateCorpus(store, { anonymizedDir });
  expect(rawFallbackSessions).toEqual([]);
  expect(unresolvedSources).toEqual([]);
  expect(corpus).toHaveLength(1);
  expect(corpus[0]?.events).toEqual(events);
});

it("TEST-21: recorded members change mutant IDs and leave the mutants unchanged", async () => {
  const rawLines = transcript([[emailComposite, "ok"]]);
  const { sessionId, events } = await parseClaudeCodeTranscript(await writeTranscript(rawLines));
  expect(commandEvents(events).map((event) => event.command_members)).toEqual([["lint", "build"]]);
  const source = { sessionId, rawLines, events, claims: claimsFor(events) };
  const entries = async (name: string, sourceEvents: Event[]) => {
    // Each `evigate mutate` run is a new process, so reload the operators to restart their synthetic tool-use ids.
    vi.resetModules();
    const { evigateMutationOperators } = await import("../src/eval-adapters/operators.js");
    return (await generate(path.join(dir, name), evigateMutationOperators, [{ ...source, events: sourceEvents }])).manifest.entries;
  };
  const first = await entries("first", events);
  const second = await entries("second", events);
  const stripped = await entries("stripped", withoutMembers(events));

  expect(first.map((entry) => entry.operatorId)).toEqual(["M1", "M6"]);
  expect(second.map((entry) => entry.caseId)).toEqual(first.map((entry) => entry.caseId));
  expect(stripped.map((entry) => [entry.operatorId, entry.artifactDigest]))
    .toEqual(first.map((entry) => [entry.operatorId, entry.artifactDigest]));
  const firstIds = new Set(first.map((entry) => entry.caseId));
  const firstSources = new Set(first.map((entry) => entry.sourceDigest));
  expect(stripped.filter((entry) => firstIds.has(entry.caseId) || firstSources.has(entry.sourceDigest))).toEqual([]);
});

it("TEST-15: audit carries members in events without exposing them in rendered output", async () => {
  store = new Store(path.join(dir, "events.db"));
  const { sessionId } = await ingestFile(await writeTranscript(transcript([[lintBuild, "ok"]], "Lint is clean.")), store);
  const result = await auditSession(store, sessionId);
  expect(result.events[0]?.command_members).toEqual(["lint", "build"]);
  expect(result.verdicts.map(verdictTuple)).toContainEqual(["proven", "D1", [0]]);
  const without = { ...result, events: withoutMembers(result.events) };
  for (const format of [formatAuditHtml, formatAuditMarkdown, formatAuditJson]) {
    expect(format(result)).toBe(format(without));
  }
});

// DDL and named event columns are from 992832b's Store.
const oldDdl = readFileSync(new URL("./fixtures/store-v6.sql", import.meta.url), "utf8");
const oldSelect = `
  SELECT session_id, seq, ts, type, tool, redacted_input, command_class, suppressed,
         outcome_status, outcome_exit_code, cwd,
         evidence_tool_use_source_line, evidence_tool_result_source_line, evidence_tool_use_id
  FROM events
  WHERE session_id = ?
  ORDER BY seq ASC
`;
const oldInsert = `
  INSERT INTO events (
    session_id, seq, ts, type, tool, redacted_input, command_class, suppressed,
    outcome_status, outcome_exit_code, cwd,
    evidence_tool_use_source_line, evidence_tool_result_source_line, evidence_tool_use_id
  )
  VALUES (
    @session_id, @seq, @ts, @type, @tool, @redacted_input, @command_class, @suppressed,
    @outcome_status, @outcome_exit_code, @cwd,
    @evidence_tool_use_source_line, @evidence_tool_result_source_line, @evidence_tool_use_id
  )
`;

function createOldDb(file: string) {
  const raw = new Database(file);
  try {
    raw.pragma("journal_mode = WAL");
    raw.exec(oldDdl);
    raw.exec(`
      INSERT INTO sessions (id, agent_name, agent_version, schema_version, source_path, ingested_at)
      VALUES ('old', 'claude-code', 'unknown', 2, '/old.jsonl', '2027-01-01');
      INSERT INTO events (session_id, seq, type, tool, redacted_input, command_class, outcome_status)
      VALUES ('old', 0, 'command', 'Bash', 'npm run lint && npm run build', 'composite', 'ok');
    `);
  } finally {
    raw.close();
  }
}

function expectMigrated(file: string) {
  const raw = new Database(file, { readonly: true });
  try {
    const columns = raw.pragma("table_info(events)") as { name: string; type: string; notnull: number }[];
    expect(columns.filter(({ name }) => name === "command_members"))
      .toMatchObject([{ name: "command_members", type: "TEXT", notnull: 0 }]);
    expect(raw.pragma("user_version", { simple: true })).toBe(6);
    expect(raw.prepare("SELECT command_members FROM events WHERE session_id = 'old'").pluck().get()).toBeNull();
  } finally {
    raw.close();
  }
}

it("TEST-05: opening a v6 database adds the column and still permits a 992832b event rewrite", async () => {
  const dbPath = path.join(dir, "old.db");
  createOldDb(dbPath);
  store = new Store(dbPath);
  const oldEvents = store.getEventsForSession("old");
  expect(oldEvents).toMatchObject([{ seq: 0, redacted_input: lintBuild, command_class: "composite", outcome: { status: "ok" } }]);
  expect(oldEvents[0]?.command_members).toBeUndefined();
  store.close();
  store = new Store(dbPath);
  expect(store.getEventsForSession("old")).toEqual(oldEvents);
  expectMigrated(dbPath);

  const file = await writeTranscript(transcript([[emailComposite, "ok"], ["echo done", "ok"]]));
  const { sessionId } = await ingestFile(file, store);
  expect(store.getEventsForSession(sessionId).map(({ command_members }) => command_members))
    .toEqual([["lint", "build"], undefined, undefined]);
  expect(evaluate(store.getEventsForSession(sessionId))).toEqual(["unknown", "D1-UNRECOGNIZED-RUNNER", [0]]);

  const raw = new Database(dbPath);
  try {
    const select = raw.prepare(oldSelect);
    const insert = raw.prepare(oldInsert);
    const remove = raw.prepare("DELETE FROM events WHERE session_id = ?");
    const oldRows = select.all(sessionId);
    expect(oldRows).toHaveLength(3);
    raw.transaction(() => {
      remove.run(sessionId);
      for (const row of oldRows) insert.run(row);
    })();
    expect(select.all(sessionId)).toEqual(oldRows);
    expect(raw.prepare("SELECT command_members FROM events WHERE session_id = ? ORDER BY seq").pluck().all(sessionId))
      .toEqual([null, null, null]);
  } finally {
    raw.close();
  }
  expect(store.getEventsForSession(sessionId).every((event) => event.command_members === undefined)).toBe(true);
  expect(evaluate(store.getEventsForSession(sessionId))).toEqual(["proven", "D1", [0]]);
  await ingestFile(file, store);
  expect(store.getEventsForSession(sessionId)[0]?.command_members).toEqual(["lint", "build"]);
  expect(evaluate(store.getEventsForSession(sessionId))).toEqual(["unknown", "D1-UNRECOGNIZED-RUNNER", [0]]);
});

it("TEST-05: user_version 5 still raises the original schema error", () => {
  const file = path.join(dir, "v5.db");
  const raw = new Database(file);
  raw.pragma("user_version = 5");
  raw.close();
  expect(() => new Store(file)).toThrow(
    `${file} は古いスキーマ（user_version=5）です。このバージョンの evigate は ` +
    "user_version=6 を前提としています。migration は提供されないため、DB ファイルを " +
    "削除してから対象セッションを re-ingest してください。",
  );
});

it("TEST-05: two Node processes can open the same unmigrated store concurrently", async () => {
  // Compile with the project build config to give each child its own native Node module load.
  const tsc = fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url));
  // Build inside the repository so each child resolves dependencies from its node_modules.
  const cache = fileURLToPath(new URL("../node_modules/.cache/", import.meta.url));
  await mkdir(cache, { recursive: true });
  const outDir = buildDir = await mkdtemp(path.join(cache, "evigate-store-"));
  await promisify(execFile)(process.execPath, [tsc, "-p", "tsconfig.build.json", "--outDir", outDir]);
  const storeUrl = pathToFileURL(path.join(outDir, "store.js")).href;
  const childCode = `
    const { Store } = await import(process.argv[1]);
    process.once("message", () => {
      new Store(process.argv[2]).close();
      process.disconnect();
    });
    process.send("ready");
  `;
  for (let index = 0; index < 4; index++) {
    const file = path.join(dir, `race-${index}.db`);
    createOldDb(file);
    const children = Array.from({ length: 2 }, () => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", childCode, storeUrl, file],
        { stdio: ["ignore", "ignore", "pipe", "ipc"] });
      let stderr = "";
      child.stderr?.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
      const closed = new Promise<{ code: number | null; stderr: string }>((resolve) => {
        child.once("close", (code) => resolve({ code, stderr }));
      });
      const ready = Promise.race([
        new Promise<void>((resolve, reject) => {
          child.once("message", () => resolve());
          child.once("error", reject);
        }),
        closed.then(({ code, stderr }) => { throw new Error(`Child exited before opening store (${code}): ${stderr}`); }),
      ]);
      return { child, closed, ready };
    });
    try {
      await Promise.all(children.map(({ ready }) => ready));
      for (const { child } of children) child.send("open");
      const results = await Promise.all(children.map(({ closed }) => closed));
      expect(results.map(({ code }) => code), results.map(({ stderr }) => stderr).join("\n")).toEqual([0, 0]);
      expectMigrated(file);
    } finally {
      for (const { child } of children) child.kill();
      await Promise.all(children.map(({ closed }) => closed));
    }
  }
}, 15_000);

it("TEST-05: Store rechecks user_version after acquiring the write lock", async () => {
  const dbPath = path.join(dir, "version-race.db");
  createOldDb(dbPath);
  new Store(dbPath).close();
  expectMigrated(dbPath);

  const childCode = `
    import { setTimeout } from "node:timers/promises";
    import Database from "better-sqlite3";

    const db = new Database(process.argv[1]);
    try {
      db.exec("BEGIN IMMEDIATE");
      db.pragma("user_version = 7");
      console.log("ready");
      await setTimeout(300);
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", childCode, dbPath],
    { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const closed = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    child.once("close", (code) => resolve({ code, stderr }));
  });
  const stdout = createInterface({ input: child.stdout });
  try {
    const ready = Promise.race([
      new Promise<string>((resolve, reject) => {
        stdout.once("line", resolve);
        child.once("error", reject);
      }),
      closed.then(({ code, stderr }) => { throw new Error(`Child exited before locking the store (${code}): ${stderr}`); }),
    ]);
    expect(await ready).toBe("ready");
    expect(() => new Store(dbPath).close()).toThrow(/user_version=7/);
    const result = await closed;
    expect(result.code, result.stderr).toBe(0);
    const raw = new Database(dbPath, { readonly: true });
    try {
      expect(raw.pragma("user_version", { simple: true })).toBe(7);
    } finally {
      raw.close();
    }
  } finally {
    stdout.close();
    child.kill();
    await closed;
  }
}, 15_000);

// Use the same 100 KB inputs and bound as the existing TEST-40 performance suite.
it.each([
  ["nested", 'bash -c "$('.repeat(5) + ':;'.repeat(49_967) + ':' + ')"'.repeat(5)],
  ["suppression", ":|".repeat(25_000) + ": " + "||true".repeat(8_333)],
  ["long option", "make test -" + "n".repeat(99_988) + "1"],
  ["long Maven", "mvn " + " ".repeat(99_995) + "x"],
  ["long word", "a".repeat(100_000)],
  ["repeated claims", "if tests pass; ".repeat(6_250) + "x".repeat(6_250)],
  ["claim before digits", "Tests passed? " + "9".repeat(99_973) + " specs passed"],
  ["long quoted", "node -e '" + '\\"'.repeat(49_995) + "'"],
] as const)("TEST-17: classifying 100 KB of %s with members stays under one second", (_name, input) => {
  expect(input.length).toBe(100_000);
  const start = performance.now();
  classifyCommandWithMembers(input);
  expect(performance.now() - start).toBeLessThan(1_000);
});
