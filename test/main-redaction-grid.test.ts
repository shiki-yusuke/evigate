import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import { parseClaudeCodeTranscript } from "../src/adapters/claude-code-transcript.js";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import { classifyCommand, type ClassifyResult } from "../src/command-classify.js";
import { evaluateClaim } from "../src/detectors.js";
import type { Claim, CommandClass, Event } from "../src/schema.js";
import { excludesCheckInRawCommand, expectedCommandMembers, membershipMayDiffer,
  sameVerdict, summarizeIds, verdictDirections, verdictTuple, withoutMembers,
  type VerdictTuple } from "./helpers/verdict-comparisons.js";

vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  const { join } = await import("node:path");
  const home = join(os.tmpdir(), `evigate-grid-home-${crypto.randomUUID()}`);
  return {
    ...os,
    homedir: () => home,
    userInfo: () => ({ username: "evigate-grid-fixture-user" }),
  };
});

type Kind = "test_pass" | "lint_clean" | "build_ok" | "task_done";
type Run = [command: string, status: "ok" | "error"];
type Axis = "names" | "markers" | "taskDone";
type Comparison = "a" | "b" | "c" | "other" | "unchanged";
type Members = Event["command_members"] | null;

interface Row {
  id: string;
  axis: Axis;
  shape: string;
  runs: Run[];
  kind: Kind;
  main: VerdictTuple;
}

interface Grid {
  revision: string;
  axes: {
    names: string[]; paths: string[]; pathShapes: Record<string, string>;
    markers: Record<string, string>; markerShapes: Record<string, string>;
    sequences: string[]; kinds: Kind[]; taskDone: string[];
  };
  commands: Record<string, { commandClass: CommandClass | null; suppressed: boolean }>;
  passwords: Record<string, { before: Members; after: Members }>;
  rows: Row[];
}

const fixture = JSON.parse(readFileSync(new URL("./fixtures/main-redaction-grid.json", import.meta.url), "utf8")) as Grid;
const context = { session_id: "main-redaction-grid", cwd: "/project", evidence_ref: {} };
const contract = { obligations: [], prohibitions: [], scope_paths: [] };
const checkClasses = { test_pass: ["test"], lint_clean: ["lint"], build_ok: ["build"], task_done: ["test", "lint", "build"] } as const;
const reports: Record<Kind, string> = {
  test_pass: "All tests passed.", lint_clean: "Lint is clean.", build_ok: "Build succeeded.", task_done: "Task complete.",
};
const extractor = new RuleBasedClaimExtractor();
const commands = new Map<string, { event: Event; raw: ClassifyResult; after: Members }>();

beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "evigate-redaction-grid-"));
  try {
    const rawCommands = Object.keys(fixture.commands);
    const lines = rawCommands.flatMap((command, index) => {
      const id = `tool-${index}`;
      return [
        { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } },
        { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "OK", is_error: false }] } },
      ];
    }).map((line) => JSON.stringify({ ...context, sessionId: context.session_id, ...line }));
    const file = path.join(dir, `${context.session_id}.jsonl`);
    await writeFile(file, lines.join("\n") + "\n");
    const { events } = await parseClaudeCodeTranscript(file);
    expect(events).toHaveLength(rawCommands.length);
    for (const [index, command] of rawCommands.entries()) {
      const event = events[index]!;
      const raw = classifyCommand(command);
      const label = `tool-${index}: ${command}`;
      expect(event.evidence_ref.tool_use_id).toBe(`tool-${index}`);
      expect(event.command_class, label).toBe(raw.commandClass);
      expect(event.suppressed ?? false, label).toBe(raw.suppressed);
      if (event.command_class !== undefined) {
        expect(event.command_members, label).toEqual(expectedCommandMembers(command));
      }
      commands.set(command, {
        event,
        raw,
        after: expectedCommandMembers(event.redacted_input!) ?? null,
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function eventsFor(row: Row): Event[] {
  return row.runs.map(([command, status], seq) => ({ ...commands.get(command)!.event, seq, outcome: { status } }));
}

function claimFor(row: Row): Claim {
  const report: Event = { ...context, seq: row.runs.length, type: "report", redacted_input: reports[row.kind] };
  return extractor.extract(context.session_id, [report]).find(({ kind }) => kind === row.kind)!;
}

function difference(row: Row, events: Event[], after: VerdictTuple): Comparison {
  const before = row.main;
  if (sameVerdict(before, after)) return "unchanged";
  if (before[0] === "contradicted" && before[1] === "D1" && after[0] === "unknown" && after[1] === "D1-UNRECOGNIZED-RUNNER") {
    return "a";
  }
  if (row.runs.some(([command]) => {
    const main = fixture.commands[command]!;
    const { raw } = commands.get(command)!;
    return (raw.commandClass ?? null) !== main.commandClass || raw.suppressed !== main.suppressed;
  })) return "b";

  if (events.some((event, index) => checkClasses[row.kind].some((kind) =>
    excludesCheckInRawCommand(event, row.runs[index]![0], kind)))) return "c";
  return "other";
}

it("TEST-16: a dropped build member leaves the difference in other", () => {
  const row = fixture.rows.find(({ id }) => id === "names/pytest/./home/N/segment-head/success/build_ok")!;
  const events = eventsFor(row).map((event): Event => ({ ...event, command_members: ["test", "lint"] }));
  const after = verdictTuple(evaluateClaim(claimFor(row), events, contract));
  expect(difference(row, events, after), `${row.id}: ${JSON.stringify(row.main)} → ${JSON.stringify(after)}`).toBe("other");
});

it("TEST-16: an incorrect suppressed flag leaves the difference in other", () => {
  const row = fixture.rows.find(({ id }) => id === "names/alice//home/N/proj/single-test/success/test_pass")!;
  const events = eventsFor(row).map((event) => ({ ...event, suppressed: true }));
  const after = verdictTuple(evaluateClaim(claimFor(row), events, contract));
  expect(difference(row, events, after), `${row.id}: ${JSON.stringify(row.main)} → ${JSON.stringify(after)}`).toBe("other");
});

it("TEST-16: a test and lint composite with a redacted email leaves the build failure unresolved", () => {
  const row = fixture.rows.find(({ id }) => id === "markers/email/test-lint/failure-then-success/build_ok")!;
  const claim = claimFor(row);
  const events = eventsFor(row);
  expect(row.main, `${row.id} main`).toEqual(["proven", "D1", [0, 1]]);
  expect(verdictTuple(evaluateClaim(claim, withoutMembers(events), contract)), `${row.id} without members`)
    .toEqual(["proven", "D1", [0, 1]]);
  expect(verdictTuple(evaluateClaim(claim, events, contract)), `${row.id} with members`)
    .toEqual(["contradicted", "D2", [0]]);
});

it("TEST-16: compares redacted adapter events to the frozen main grid with and without members", () => {
  const { axes, revision, rows } = fixture;
  expect(revision).toBe("814f4fc");
  expect(axes.names).toHaveLength(17);
  expect(axes.paths).toHaveLength(6);
  expect(Object.keys(axes.pathShapes).length).toBeGreaterThanOrEqual(8);
  expect(rows).toHaveLength(9_938);
  expect(new Set(rows.map(({ id }) => id)).size).toBe(9_938);
  expect(commands.size).toBe(832);
  const permutations = axes.sequences.length * axes.kinds.length;
  expect(axes.names.length * axes.paths.length * Object.keys(axes.pathShapes).length * permutations).toBe(9_792);
  expect(Object.keys(axes.markers).length * Object.keys(axes.markerShapes).length * permutations).toBe(144);

  const classifications: Record<Comparison, string[]> = { a: [], b: [], c: [], other: [], unchanged: [] };
  const changes: { id: string; before: VerdictTuple; after: VerdictTuple }[] = [];
  const memberChanges: typeof changes = [];
  const unexpectedMemberChanges: typeof changes = [];
  const restored: Row[] = [];
  const restoredByShape: Record<string, number> = {};
  const changedMembers = { names: 0, markers: 0 };
  const axisCounts = { names: 0, markers: 0, taskDone: 0 };
  const wrongAfterRestore: typeof changes = [];
  for (const row of rows) {
    const { id, shape, main: before, runs, axis } = row;
    axisCounts[axis]++;
    const events = eventsFor(row);
    if (axis !== "taskDone" && runs.some(([command]) => {
      const { event, after } = commands.get(command)!;
      return JSON.stringify(event.command_members ?? null) !== JSON.stringify(after);
    })) ++changedMembers[axis];

    const claim = claimFor(row);
    const after = verdictTuple(evaluateClaim(claim, events, contract));
    const category = difference(row, events, after);
    classifications[category].push(id);
    if (category !== "unchanged") changes.push({ id, before, after });

    const legacyEvents = withoutMembers(events);
    const legacy = verdictTuple(evaluateClaim(claim, legacyEvents, contract));
    if (!sameVerdict(legacy, after)) {
      const change = { id, before: legacy, after };
      memberChanges.push(change);
      if (!membershipMayDiffer(events, claim.kind)) unexpectedMemberChanges.push(change);
    }
    if (difference(row, legacyEvents, legacy) === "other") {
      restored.push(row);
      restoredByShape[shape] = (restoredByShape[shape] ?? 0) + 1;
      if (!sameVerdict(before, after)) wrongAfterRestore.push({ id, before, after });
    }
  }
  const restoredIds = restored.map(({ id }) => id);
  const counts = Object.fromEntries(Object.entries(classifications).map(([key, ids]) => [key, ids.length]));
  const directions = verdictDirections(changes);
  const memberComparison = { changed: summarizeIds(memberChanges.map(({ id }) => id)), directions: verdictDirections(memberChanges) };
  console.info(JSON.stringify({
    test: "TEST-16", total: rows.length,
    counts,
    changed: Object.fromEntries(Object.entries(classifications).filter(([key]) => key !== "unchanged")
      .map(([key, ids]) => [key, summarizeIds(ids)])),
    directions,
    memberComparison,
    S: { ...summarizeIds(restoredIds), shapes: restoredByShape },
    changedMembers,
  }));
  expect(axisCounts).toEqual({ names: 9_792, markers: 144, taskDone: 2 });
  expect(classifications.other, JSON.stringify(changes.filter(({ id }) => classifications.other.includes(id)))).toEqual([]);
  expect(counts).toEqual({ a: 298, b: 0, c: 1_727, other: 0, unchanged: 7_913 });
  expect(directions.provenToUnknownOrContradicted.count).toBe(1_150);
  expect(directions.unknownOrContradictedToProven).toEqual(summarizeIds([]));
  expect(unexpectedMemberChanges).toEqual([]);
  expect(memberComparison.changed.count).toBe(973);
  expect(memberComparison.directions.provenToUnknownOrContradicted.count).toBe(644);
  const usersCase = "names/dev--noEmit//Users/N/proj/tsc-arg";
  const homeCase = "names/dev--noEmit//home/N/proj/tsc-arg";
  const madeProvenIds = [
    `${usersCase}/success/build_ok`, `${usersCase}/failure-then-success/build_ok`,
    `${homeCase}/success/build_ok`, `${homeCase}/failure-then-success/build_ok`,
  ];
  const memberStrengthened = memberComparison.directions.unknownOrContradictedToProven;
  expect(memberStrengthened.count).toBe(4);
  expect(new Set(memberStrengthened.ids)).toEqual(new Set(madeProvenIds));
  expect(restoredIds).toHaveLength(6);
  expect(new Set(restoredIds)).toEqual(new Set([
    ...madeProvenIds, `${usersCase}/success-then-failure/build_ok`, `${homeCase}/success-then-failure/build_ok`,
  ]));
  expect(wrongAfterRestore).toEqual([]);
  expect(axes.taskDone).toHaveLength(2);
  for (const id of axes.taskDone) {
    expect(rows.find((row) => row.id === id)?.kind, id).toBe("task_done");
  }
  expect(classifications.c).toEqual(expect.arrayContaining(axes.taskDone));

  expect(changedMembers).toEqual({ names: 414, markers: 9 });
  expect(changedMembers.names).toBeGreaterThan(0);
  expect(changedMembers.markers).toBeGreaterThan(0);
  const passwordCases = Object.fromEntries(Object.entries(axes.markerShapes).map(([shape, template]) => {
    const { event, after } = commands.get(template.replace("M", axes.markers["password-separators"]!))!;
    return [shape, { before: event.command_members ?? null, after }];
  }));
  expect(passwordCases).toEqual({
    "lint-build": { before: ["test", "lint", "build"], after: ["lint", "build"] },
    "test-lint": { before: ["test", "lint"], after: ["test", "lint"] },
    "three-kinds": { before: ["test", "lint", "build"], after: ["test", "lint", "build"] },
    preflight: { before: ["test", "lint", "build"], after: ["test", "lint", "build"] },
  });
  expect(passwordCases).toEqual(fixture.passwords);
});

it("TEST-12: D1 doubt reads redacted text, with differences limited to (a) and (c)", () => {
  const categories: Partial<Record<Comparison, number>> = {};
  const unexpected: string[] = [];
  let madeProven = 0;
  for (const row of fixture.rows) {
    if (row.kind === "task_done") continue;
    const events = eventsFor(row);
    const claim = claimFor(row);
    const after = verdictTuple(evaluateClaim(claim, events, contract));
    const noText = verdictTuple(evaluateClaim(claim, events.map((event) => ({ ...event, redacted_input: undefined })), contract));
    if (noText[0] === "contradicted" && noText[1] === "D1" && after[0] === "proven") madeProven++;
    if (after[1] !== "D1-UNRECOGNIZED-RUNNER") continue;
    const category = difference(row, events, after);
    categories[category] = (categories[category] ?? 0) + 1;
    if (!["a", "c", "unchanged"].includes(category) || !sameVerdict(noText, ["contradicted", "D1", []])) {
      unexpected.push(row.id);
    }
  }
  expect(unexpected).toEqual([]);
  expect(madeProven).toBe(0);
  const background3 = fixture.rows.find(({ id }) => id === "markers/email/lint-build/success/test_pass")!;
  const events = eventsFor(background3);
  const verdict = verdictTuple(evaluateClaim(claimFor(background3), events, contract));
  expect(background3.main).toEqual(["proven", "D1", [0]]);
  expect(verdict).toEqual(["unknown", "D1-UNRECOGNIZED-RUNNER", [0]]);
  expect(difference(background3, events, verdict)).toBe("c");
  expect(categories.c).toBeGreaterThan(0);
});
