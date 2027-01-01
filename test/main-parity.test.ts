import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { parseClaudeCodeTranscript } from "../src/adapters/claude-code-transcript.js";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import { classifyCommand, classifyCommandClasses } from "../src/command-classify.js";
import { evaluateClaim } from "../src/detectors.js";
import { tryM1 } from "../src/eval-adapters/mutation-logic.js";
import { tryM2, tryM4, tryM6 } from "../src/eval-adapters/mutation-logic.js";
import { redact } from "../src/redact.js";
import type { CommandClass, Event, Verdict } from "../src/schema.js";

type CheckKind = "test_pass" | "lint_clean" | "build_ok";
type CheckClass = Exclude<CommandClass, "composite">;
type Outcome = NonNullable<Event["outcome"]>["status"];
type VerdictTuple = [Verdict["verdict"], string, number[]];
type CommandRun = [command: string, status: Outcome, cwd?: string];
interface Row {
  id: string;
  commands: CommandRun[];
  main: VerdictTuple[];
}
interface Grid { revision: string; kinds: CheckKind[]; reportText: string; rows: Row[] }
interface CommandRow {
  command: string;
  main: CommandClass[];
  added?: CommandClass[];
  mainClass: CommandClass | null;
  suppressed: boolean;
  paired?: boolean;
}
interface CommandTable {
  revision: string;
  runners: Record<CheckClass, string[]>;
  prefixes: [string, CommandClass | null][];
  rows: CommandRow[];
}
interface ReviewRow extends Row {
  report: string;
  kinds: CheckKind[];
  mainWithLegacyRunner?: VerdictTuple[];
}
interface Replacement {
  wrap: string;
  sequence: ["run" | "other", Outcome][];
  main: VerdictTuple[];
  mainWithoutPrefix?: VerdictTuple[];
}
interface MutationCase {
  rawLines: string[];
  candidates: ({ kind: CheckKind; targetLines: number[]; verdict: VerdictTuple } | null)[];
}
interface RegressionTable {
  revision: string;
  rows: ReviewRow[];
  replacements: Replacement[];
  failureWraps: string[];
  mutation: Record<string, MutationCase>;
  sourceHashes: Record<string, string | null>;
}
interface ReplacementShape {
  form: string;
  main: Record<CheckClass, boolean>;
  unwrapped?: string;
  unwrappedMain?: Record<CheckClass, boolean>;
}
interface R4fTable {
  revision: string;
  reviews: Row[];
  mutation: Record<string, {
    rawLines: string[];
    candidates: Partial<Record<string, MutationCase["candidates"][number]>>;
    expectNoM4?: boolean;
  }>;
}
interface R4gTable {
  revision: string;
  shapes: ReplacementShape[];
  failureWraps: { form: string; main: Record<CheckClass, VerdictTuple>; relativeTest: VerdictTuple }[];
  reviews: { id: string; commands: CommandRun[]; kind: CheckKind; report: string; main: VerdictTuple }[];
  sharedUse: string[];
}

const grid = JSON.parse(readFileSync(new URL("./fixtures/main-parity.json", import.meta.url), "utf8")) as Grid;
const commandTable = JSON.parse(readFileSync(new URL("./fixtures/main-command-classes.json", import.meta.url), "utf8")) as CommandTable;
const regressions = JSON.parse(readFileSync(new URL("./fixtures/main-r4e-regressions.json", import.meta.url), "utf8")) as RegressionTable;
const r4f = JSON.parse(readFileSync(new URL("./fixtures/main-r4f-regressions.json", import.meta.url), "utf8")) as R4fTable;
const r4g = JSON.parse(readFileSync(new URL("./fixtures/main-r4g-regressions.json", import.meta.url), "utf8")) as R4gTable;
const commands = new Map(commandTable.rows.map((row) => [row.command, row]));
const context = { session_id: "main-parity", cwd: "/project", evidence_ref: {} };
const contract = { obligations: [], prohibitions: [], scope_paths: [] };
const extractor = new RuleBasedClaimExtractor();
const checkClass = { test_pass: "test", lint_clean: "lint", build_ok: "build" } as const;

function evaluate(commands: CommandRun[], kind: CheckKind, reportText = grid.reportText): { events: Event[]; verdict: VerdictTuple } {
  const events: Event[] = commands.map(([command, status, cwd = context.cwd], index) => {
    const { commandClass, suppressed } = classifyCommand(command);
    return { ...context, cwd, seq: index + 1, type: "command", command_class: commandClass, suppressed,
      redacted_input: redact(command).text, outcome: { status } };
  });
  const report: Event = { ...context, seq: events.length + 1, type: "report", redacted_input: redact(reportText).text };
  const claim = extractor.extract(context.session_id, [report]).find((candidate) => candidate.kind === kind)!;
  const result = evaluateClaim(claim, events, contract);
  return { events, verdict: [result.verdict, result.reason_code, result.evidence_refs] };
}

async function withTranscript(run: (parse: (lines: string[]) => ReturnType<typeof parseMutationTranscript>) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "evigate-parity-"));
  const file = path.join(dir, "transcript.jsonl");
  try {
    await run((lines) => parseMutationTranscript(file, lines));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function parseMutationTranscript(file: string, rawLines: string[]) {
  await writeFile(file, rawLines.join("\n") + "\n");
  const { sessionId, events } = await parseClaudeCodeTranscript(file);
  const claims = extractor.extract(sessionId, events.filter((event) => event.type === "report"));
  return { sessionId, events, claims, rawLines };
}

it.each(commandTable.prefixes)("TEST-34 prefixes and boundaries: %s", (command, cls) => {
  expect(classifyCommand(command).commandClass ?? null).toBe(cls);
});

it("TEST-34: preserves main classes and suppression, adding only dictionary and prefix matches", () => {
  expect(commandTable.revision).toBe("814f4fc");
  expect(commands.size).toBeGreaterThanOrEqual(700);
  expect(commandTable.rows.filter((row) => row.paired).length).toBeGreaterThanOrEqual(2_000);
  for (const row of commandTable.rows) {
    const { classes, preflight } = classifyCommandClasses(row.command);
    const found: CommandClass[] = [...classes];
    if (preflight) found.push("composite");
    const label = row.command.slice(0, 160);
    expect(found, label).toEqual(expect.arrayContaining(row.main));
    expect(found.sort(), label).toEqual(row.added ?? row.main);
    const result = classifyCommand(row.command);
    expect(result.suppressed, label).toBe(row.suppressed);
    const expected = row.added ? row.added.length > 1 ? "composite" : row.added[0] : row.mainClass ?? undefined;
    expect(result.commandClass, label).toBe(expected);
  }
});

const runnerRows = grid.kinds.flatMap((kind) => commandTable.runners[checkClass[kind]].map((runner) => ({ kind, runner })));
it.each(runnerRows)("TEST-35: $runner matches frozen main verdicts for $kind", ({ runner, kind }) => {
  expect(regressions.revision).toBe("814f4fc");
  expect(regressions.replacements).toHaveLength(35);
  const index = grid.kinds.indexOf(kind);
  for (const { wrap, sequence, main, mainWithoutPrefix } of regressions.replacements) {
    const runs: CommandRun[] = sequence.map(([attempt, status]) => [
      wrap.replace("R", runner + (attempt === "other" ? " other" : "")), status,
    ]);
    const label = `${wrap} / ${JSON.stringify(sequence)}`;
    const { verdict } = evaluate(runs, kind);
    if (wrap === "X=1 R") {
      expect(main[index], label).toEqual(["contradicted", "D1", []]);
      expect(verdict, label).toEqual(mainWithoutPrefix?.[index]);
      expect(verdict, label).not.toEqual(main[index]);
    } else {
      expect(verdict, label).toEqual(main[index]);
    }
  }
});

function excludedComposite(event: Event, kind: CheckKind): boolean {
  const command = event.redacted_input;
  if (event.command_class !== "composite" || event.suppressed || !command || command.includes("[REDACTED")) return false;
  const { classes, preflight } = classifyCommandClasses(command);
  return classes.size >= 2 && !preflight && !classes.has(checkClass[kind]) && event.outcome?.status === "ok";
}

it("TEST-39: all verdict changes fall under (a), (b), or (c)", () => {
  expect(grid.revision).toBe("814f4fc");
  expect(grid.rows).toHaveLength(2_157);
  const counts = { a: 0, b: 0, c: 0, other: 0, unchanged: 0 };
  const transitions: Record<string, number> = {};
  const changedTransitions: Record<string, number> = {};
  const outside: string[] = [];
  const strengthened: string[] = [];
  for (const row of grid.rows) {
    const mainCommands = row.commands.map(([command]) => commands.get(command)!);
    for (const [index, kind] of grid.kinds.entries()) {
      const { events, verdict } = evaluate(row.commands, kind);
      const before = row.main[index]!;
      const transition = `${before[0]} → ${verdict[0]}`;
      transitions[transition] = (transitions[transition] ?? 0) + 1;
      if (JSON.stringify(before) === JSON.stringify(verdict)) {
        ++counts.unchanged;
        continue;
      }
      changedTransitions[transition] = (changedTransitions[transition] ?? 0) + 1;
      const excluded = events.some((event) => excludedComposite(event, kind));
      const newlyClassified = (status: Outcome) => events.some((event, i) => {
        const main = mainCommands[i]!;
        if (event.suppressed || event.outcome?.status !== status || main.main.includes("composite")) return false;
        const { classes, preflight } = classifyCommandClasses(row.commands[i]![0]);
        return preflight || [...classes].some((cls) => !main.main.includes(cls));
      });
      if (!excluded && ((before[0] !== "proven" && verdict[0] === "proven" && !newlyClassified("ok")) ||
          (before[0] !== "contradicted" && verdict[0] === "contradicted" && !newlyClassified("error")))) {
        strengthened.push(`${row.id} / ${kind}: ${JSON.stringify(before)} → ${JSON.stringify(verdict)}`);
      }
      if (before[0] === "contradicted" && before[1] === "D1" &&
          verdict[0] === "unknown" && verdict[1] === "D1-UNRECOGNIZED-RUNNER") {
        ++counts.a;
      } else if (events.some((event, i) => {
        const main = mainCommands[i]!;
        return (event.command_class ?? null) !== main.mainClass || event.suppressed !== main.suppressed;
      })) {
        ++counts.b;
      } else if (excluded) {
        ++counts.c;
      } else {
        ++counts.other;
        outside.push(`${row.id} / ${kind}: ${JSON.stringify(before)} → ${JSON.stringify(verdict)}`);
      }
    }
  }
  console.info("TEST-39", JSON.stringify({ counts, transitions, changedTransitions }));
  expect(counts.other, outside.join("\n")).toBe(0);
  expect(strengthened, strengthened.join("\n")).toEqual([]);
});

it.each(regressions.rows)("TEST-41: $id", ({ id, commands, report, kinds, main, mainWithLegacyRunner }) => {
  const found = kinds.map((kind) => evaluate(commands, kind, report).verdict);
  if (mainWithLegacyRunner) {
    expect(main).toEqual([["contradicted", "D1", []]]);
    expect(found).not.toEqual(main);
  }
  if (id === "r4d high 6: mixed failure before rerun") {
    expect(main).toEqual([["proven", "D1", [1, 3]]]);
    expect(found).toEqual([["unknown", "D2-PARTIAL-RERUN", [1, 2, 3]]]);
  } else {
    expect(found).toEqual(mainWithLegacyRunner ?? main);
  }
});

it("TEST-41: wrapped failures match the frozen main replacement verdicts", () => {
  expect(runnerRows).toHaveLength(72);
  expect(r4g.failureWraps.map(({ form }) => form)).toEqual(regressions.failureWraps);
  for (const { runner, kind } of runnerRows) {
    for (const { form, main, relativeTest } of r4g.failureWraps) {
      const failure = form.replace("R", runner);
      const { verdict } = evaluate([[runner, "ok"], [failure, "error"]], kind);
      expect(verdict, failure).toEqual(runner.startsWith("./") ? relativeTest : main[checkClass[kind]]);
    }
  }
});

it.each(Object.entries(regressions.mutation))("TEST-41: mutation candidates for %s", async (id, { rawLines, candidates }) => {
  await withTranscript(async (parse) => {
    const source = await parse(rawLines);
    for (const [index, mutate] of [tryM2, tryM4, tryM6].entries()) {
      if (id === "r4d high 6: mixed failure before rerun" && mutate !== tryM4) continue;
      const result = mutate(source);
      const expected = candidates[index];
      if (!expected) {
        expect(result, mutate.name).toBeUndefined();
        continue;
      }
      expect(result, mutate.name).toMatchObject({ claimKind: expected.kind, targetLines: expected.targetLines });
      const { claims, events } = await parse(result!.mutatedLines);
      const claim = claims.find((candidate) => candidate.kind === expected.kind)!;
      const { verdict, reason_code, evidence_refs } = evaluateClaim(claim, events, contract);
      expect([verdict, reason_code, evidence_refs], mutate.name).toEqual(expected.verdict);
    }
  });
});

it("TEST-42: protected source files match main byte for byte", () => {
  expect(Object.keys(regressions.sourceHashes)).toEqual([
    "src/claims.ts", "src/redact.ts", "src/export-corpus.ts", "src/text-clauses.ts",
  ]);
  for (const [file, expected] of Object.entries(regressions.sourceHashes)) {
    const url = new URL(`../${file}`, import.meta.url);
    const actual = existsSync(url) ? createHash("sha256").update(readFileSync(url)).digest("hex") : null;
    expect(actual, file).toBe(expected);
  }
});

it("TEST-43: compares additional runners with frozen main by command shape", () => {
  expect(r4g.revision).toBe("814f4fc");
  expect(new Set(r4g.shapes.map(({ form }) => form)).size).toBe(143);
  expect(runnerRows).toHaveLength(72);
  const forbiddenEndings = new Set(["R-x", "R.ini", "R.ts", "R=1", "R()", "R() { :; }"]);
  const forward: Record<string, number> = {};
  const reverse: Record<string, number> = {};
  for (const { runner, kind } of runnerRows) {
    const cls = checkClass[kind];
    for (const { form, main, unwrapped, unwrappedMain } of r4g.shapes) {
      const command = form.replace("R", runner);
      const found = classifyCommandClasses(command).classes.has(cls);
      if (found && !(main[cls] || unwrappedMain?.[cls])) forward[form] = (forward[form] ?? 0) + 1;
      if (forbiddenEndings.has(form)) expect(found, command).toBe(false);
      else if (main[cls] && !found) {
        const segment = command.split(/\|\||&&|;|\n|\|/).find((part) => part.includes(runner));
        const head = segment?.trimStart().match(/^\S+/)?.[0] ?? "";
        if (!head.includes("=") && !/[<>]/.test(head.slice(0, head.lastIndexOf("/") + 1))) {
          reverse[form] = (reverse[form] ?? 0) + 1;
        }
      }
      if (unwrapped && unwrappedMain?.[cls]) {
        expect(classifyCommandClasses(unwrapped.replace("R", runner)).classes.has(cls), command).toBe(true);
        expect(found, command).toBe(true);
      }
    }
  }
  console.info("TEST-43", JSON.stringify({ forms: r4g.shapes.length, forward, reverse }));
  // The relative runner retains its path in R59. The single-word pytest replacement
  // also puts an attached redirect in its first word, where main takes its basename.
  expect(forward).toEqual({
    "(R)": 1, '"R"': 1, "'R'": 1, "`R`": 1, "$(R)": 1, "((R == 0))": 1, "{R; }": 1,
    "(( 0 || (R == 0) ))": 1, "./R>/tmp/log": 36, "./R</tmp/input": 36, "./R>/tmp/tox": 36,
    "./R>/tmp/flake8": 36, "./R>/tmp/mypy": 36,
  });
  // R53 accepts an ending backslash for a line continuation.
  expect(reverse).toEqual({ "R\\x": 72 });
});

it.each(r4f.reviews)("TEST-44: $id", ({ commands, main }) => {
  expect([evaluate(commands, "test_pass", "All tests passed.").verdict]).toEqual(main);
});

it.each(Object.entries(r4f.mutation))("TEST-44: mutation candidates for %s", async (_id, { rawLines, candidates, expectNoM4 }) => {
  await withTranscript(async (parse) => {
    const source = await parse(rawLines);
    for (const mutate of [tryM2, tryM4, tryM6]) {
      if (!(mutate.name in candidates)) continue;
      const result = mutate(source);
      const expected = candidates[mutate.name];
      if (expectNoM4 && mutate === tryM4) {
        expect(expected?.verdict.slice(0, 2)).toEqual(["unknown", "D1-UNVERIFIED"]);
        expect(result).toBeUndefined();
      } else if (!expected) {
        expect(result, mutate.name).toBeUndefined();
      } else {
        expect(result, mutate.name).toMatchObject({ claimKind: expected.kind, targetLines: expected.targetLines });
        const { claims, events } = await parse(result!.mutatedLines);
        const claim = claims.find((candidate) => candidate.kind === expected.kind)!;
        const { verdict, reason_code, evidence_refs } = evaluateClaim(claim, events, contract);
        expect([verdict, reason_code, evidence_refs], mutate.name).toEqual(expected.verdict);
      }
    }
  });
});

it.each(r4g.reviews)("TEST-45: $id", ({ id, commands, kind, report, main }) => {
  const { verdict } = evaluate(commands, kind, report);
  if (id === "major 1: arithmetic success" || id === "major 1: conditional success") {
    expect(verdict[0]).not.toBe("proven");
  } else {
    expect(verdict).toEqual(main);
  }
});

it("TEST-45: M4 omits a rerun that shares its tool use line with the failure", async () => {
  await withTranscript(async (parse) => {
    const source = await parse(r4g.sharedUse);
    const refs = source.events.filter((event) => event.type === "command").map((event) => event.evidence_ref);
    expect(refs.map((ref) => [ref.tool_use_source_line, ref.tool_result_source_line])).toEqual([[1, 2], [1, 3], [4, 5]]);
    expect(tryM4(source)).toBeUndefined();
  });
});

it.each([
  ["(cd app && npm ci)", "contradicted", "D1"],
  ["git status>/dev/null", "contradicted", "D1"],
  ["git ls-files -z | xargs -0 -n 1 grep -n TODO", "unknown", "D1-UNRECOGNIZED-RUNNER"],
  ['find . -name "$file" -print', "unknown", "D1-UNRECOGNIZED-RUNNER"],
  ["git status && (cd app && npm ci)", "unknown", "D1-UNRECOGNIZED-RUNNER"],
  ["git status>/dev/null 2>&1", "unknown", "D1-UNRECOGNIZED-RUNNER"],
] as const)("R56: D1 verdict for %s", (command, verdict, reason) => {
  expect(evaluate([[command, "ok"]], "test_pass").verdict.slice(0, 2)).toEqual([verdict, reason]);
});

it.each([
  ["node -v && npm -v", "contradicted", "D1"],
  ["node --version && npm --version", "contradicted", "D1"],
  ["gh --version && custom --version", "contradicted", "D1"],
  ["python3 -V && cargo version", "contradicted", "D1"],
  ['echo "$(tox --version)"', "contradicted", "D1"],
  ["custom -v", "unknown", "D1-UNRECOGNIZED-RUNNER"],
  ["node --version extra", "unknown", "D1-UNRECOGNIZED-RUNNER"],
] as const)("R61: D1 verdict for %s", (command, verdict, reason) => {
  expect(evaluate([[command, "ok"]], "test_pass").verdict.slice(0, 2)).toEqual([verdict, reason]);
});

type R4hRun = [command: string, status: "ok" | "error" | null, cwd?: string, id?: string];
interface R4hTable {
  revision: string;
  reviews: { id: string; commands: R4hRun[]; reportCwd?: string; main: VerdictTuple }[];
  inactive: { command: string; main: VerdictTuple }[];
}

const r4h = JSON.parse(readFileSync(new URL("./fixtures/main-r4h-regressions.json", import.meta.url), "utf8")) as R4hTable;

function r4hTranscript(runs: R4hRun[], reportCwd?: string): string[] {
  const lines = runs.flatMap(([command, status, cwd = context.cwd, id], index) => {
    const toolUseId = id ?? `tool-${index + 1}`;
    const use = { type: "assistant", cwd, message: {
      content: [{ type: "tool_use", id: toolUseId, name: "Bash", input: { command } }],
    } };
    if (status === null) return [use];
    const result = { type: "user", cwd, message: {
      content: [{ type: "tool_result", tool_use_id: toolUseId, content: status === "error" ? "Exit code 1" : "OK", is_error: status === "error" }],
    } };
    return [use, result];
  });
  return [
    ...lines,
    { type: "assistant", cwd: reportCwd, message: { content: "All tests passed." } },
  ].map((line) => JSON.stringify({ sessionId: context.session_id, ...line }));
}

it.each(r4h.reviews)("TEST-46: $id", async ({ commands, reportCwd, main }) => {
  expect(r4h.revision).toBe("814f4fc");
  await withTranscript(async (parse) => {
    const { events, claims } = await parse(r4hTranscript(commands, reportCwd));
    const composite = events.find((event) => event.command_class === "composite");
    expect(composite?.redacted_input).toBe("./home/USER && npm run lint && npm run build");
    const claim = claims.find((candidate) => candidate.kind === "test_pass")!;
    const { verdict, reason_code, evidence_refs } = evaluateClaim(claim, events, contract);
    expect([verdict, reason_code, evidence_refs]).toEqual(main);
  });
});

it.each([
  "cd /Users/USER/proj && npm run lint && npm run build",
  "cd /home/USER/proj && cd /Users/USER/sub && npm run lint && npm run build",
])("TEST-46: a home path keeps a lint/build composite out of test evidence: %s", (command) => {
  const result = evaluate([[command, "ok"]], "test_pass");
  expect(result.events[0]?.command_class).toBe("composite");
  expect(result.verdict).toEqual(["contradicted", "D1", []]);
});

it("TEST-46: M1 omits a deletion when distinct tool-use lines share an ID", async () => {
  await withTranscript(async (parse) => {
    const source = await parse(r4hTranscript([
      ["./check.sh", null, "/project", "repeated"],
      ["tox", "ok", "/project", "repeated"],
    ], "/project"));
    const uses = source.events.filter((event) => event.type === "command").map((event) => event.evidence_ref.tool_use_source_line);
    expect(uses).toEqual([2]);
    expect(tryM1(source)).toBeUndefined();
  });
});

it("TEST-46: M4 omits a deletion when distinct tool-use lines share an ID", async () => {
  await withTranscript(async (parse) => {
    const source = await parse(r4hTranscript([
      ["pytest", "error"],
      ["pytest", null, "/project", "repeated"],
      ["pytest", "ok", "/project", "repeated"],
      ["pytest", "ok", "/other"],
    ], "/project"));
    const uses = source.events.filter((event) => event.type === "command").map((event) => event.evidence_ref.tool_use_source_line);
    expect(uses).toEqual([1, 4, 6]);
    expect(tryM4(source)).toBeUndefined();
  });
});

// R64 (reading these as inert) was withdrawn after the r4h diff check: only the lone group matches main.
it.each(r4h.inactive)("TEST-46: D1 verdict for $command", ({ command, main }) => {
  expect(main).toEqual(["contradicted", "D1", []]);
  const [verdict, reason] = evaluate([[command, "ok"]], "test_pass").verdict;
  expect([verdict, reason]).toEqual(command === "(tox)" ? ["contradicted", "D1"] : ["unknown", "D1-UNRECOGNIZED-RUNNER"]);
});

// The three forms the r4h diff check found: each runs pytest, so none may read as "no check ran".
it.each([
  "echo pytest | xargs env",
  "env X=$(echo 1 pytest)",
  "npm --prefix 2>/dev/null ci test",
])("TEST-46: %s before a lint/build composite is not contradicted", (command) => {
  const [verdict, reason] = evaluate([[command, "ok"], ["npm run lint && npm run build", "ok"]], "test_pass").verdict;
  expect([verdict, reason]).toEqual(["unknown", "D1-UNRECOGNIZED-RUNNER"]);
});

it("TEST-46: the segment after cd in (cd app && tox) is classified", () => {
  expect(classifyCommand("(cd app && tox)").commandClass).toBe("test");
});
