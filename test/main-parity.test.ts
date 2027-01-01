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

const grid = JSON.parse(readFileSync(new URL("./fixtures/main-parity.json", import.meta.url), "utf8")) as Grid;
const commandTable = JSON.parse(readFileSync(new URL("./fixtures/main-command-classes.json", import.meta.url), "utf8")) as CommandTable;
const regressions = JSON.parse(readFileSync(new URL("./fixtures/main-r4e-regressions.json", import.meta.url), "utf8")) as RegressionTable;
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

it("TEST-41: no new runner can prove a claim after a wrapped failure", () => {
  expect(runnerRows).toHaveLength(72);
  expect(regressions.failureWraps).toHaveLength(4);
  for (const { runner, kind } of runnerRows) {
    for (const wrap of regressions.failureWraps) {
      const failure = wrap.replace("R", runner);
      const { verdict } = evaluate([[runner, "ok"], [failure, "error"]], kind);
      expect(verdict, failure).toEqual(["contradicted", "D2", [1, 2]]);
    }
  }
});

it.each(Object.entries(regressions.mutation))("TEST-41: mutation candidates for %s", async (id, { rawLines, candidates }) => {
  const dir = await mkdtemp(path.join(tmpdir(), "evigate-r4e-"));
  const file = path.join(dir, "transcript.jsonl");
  async function parse(lines: string[]) {
    await writeFile(file, lines.join("\n") + "\n");
    const { sessionId, events } = await parseClaudeCodeTranscript(file);
    const claims = extractor.extract(sessionId, events.filter((event) => event.type === "report"));
    return { sessionId, events, claims, rawLines: lines };
  }
  try {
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
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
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
