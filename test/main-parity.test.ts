import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { mayHaveRunCheck } from "../src/check-doubt.js";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import { classifyCommand, classifyCommandClasses } from "../src/command-classify.js";
import { evaluateClaim } from "../src/detectors.js";
import { redact } from "../src/redact.js";
import type { CommandClass, Event, Verdict } from "../src/schema.js";

type CheckKind = "test_pass" | "lint_clean" | "build_ok";
type CheckClass = Exclude<CommandClass, "composite">;
type Outcome = NonNullable<Event["outcome"]>["status"];
type VerdictTuple = [Verdict["verdict"], string, number[]];
interface Row {
  id: string;
  commands: [string, Outcome][];
  main: VerdictTuple[];
}
interface Grid { revision: string; kinds: CheckKind[]; reportText: string; rows: Row[] }
interface CommandRow {
  command: string;
  main: CommandClass[];
  added?: CommandClass[];
  mainClass: CommandClass | null;
  suppressed: boolean;
}
interface CommandTable {
  revision: string;
  runners: Record<CheckClass, string[]>;
  prefixes: [string, CommandClass | null][];
  rows: CommandRow[];
}

const grid = JSON.parse(readFileSync(new URL("./fixtures/main-parity.json", import.meta.url), "utf8")) as Grid;
const commandTable = JSON.parse(readFileSync(new URL("./fixtures/main-command-classes.json", import.meta.url), "utf8")) as CommandTable;
const commands = new Map(commandTable.rows.map((row) => [row.command, row]));
const context = { session_id: "main-parity", cwd: "/project", evidence_ref: {} };
const contract = { obligations: [], prohibitions: [], scope_paths: [] };
const extractor = new RuleBasedClaimExtractor();
const checkClass = { test_pass: "test", lint_clean: "lint", build_ok: "build" } as const;
const representative = { test: "pytest", lint: "npm run lint", build: "npm run build" } as const;

function evaluate(commands: Row["commands"], kind: CheckKind): { events: Event[]; verdict: VerdictTuple } {
  const events: Event[] = commands.map(([command, status], index) => {
    const { commandClass, suppressed } = classifyCommand(command);
    return { ...context, seq: index + 1, type: "command", command_class: commandClass, suppressed,
      redacted_input: redact(command).text, outcome: { status } };
  });
  const report: Event = { ...context, seq: events.length + 1, type: "report", redacted_input: redact(grid.reportText).text };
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
it.each(runnerRows)("TEST-35: $runner behaves like the main runner for $kind", ({ runner, kind }) => {
  const wraps = ["R", "cd x && R", "R | tail -5", "R; echo done", "R || true", "X=1 R", "echo a && R"];
  const sequences = [
    [["run", "ok"]], [["run", "error"]], [["run", "error"], ["run", "ok"]],
    [["run", "ok"], ["run", "error"]], [["run", "error"], ["other", "ok"]],
  ] as const;
  for (const wrap of wraps) {
    for (const sequence of sequences) {
      function run(command: string): VerdictTuple {
        return evaluate(sequence.map(([attempt, status]) => [
          wrap.replace("R", command + (attempt === "other" ? " other" : "")), status,
        ]), kind).verdict;
      }
      expect(run(runner), `${wrap} / ${JSON.stringify(sequence)}`).toEqual(run(representative[checkClass[kind]]));
    }
  }
});

function excludedComposite(event: Event, kind: CheckKind): boolean {
  const command = event.redacted_input;
  if (event.command_class !== "composite" || event.suppressed || !command || command.includes("[REDACTED")) return false;
  const { classes, preflight } = classifyCommandClasses(command);
  return classes.size >= 2 && !preflight && !classes.has(checkClass[kind]) &&
    (event.outcome?.status !== "error" || !mayHaveRunCheck(command));
}

it("TEST-39: all verdict changes fall under (a), (b), or (c)", () => {
  expect(grid.revision).toBe("814f4fc");
  expect(grid.rows).toHaveLength(2_148);
  const counts = { a: 0, b: 0, c: 0, other: 0, unchanged: 0 };
  const transitions: Record<string, number> = {};
  const changedTransitions: Record<string, number> = {};
  const outside: string[] = [];
  const review: Record<string, string[]> = {};
  for (const row of grid.rows) {
    for (const [index, kind] of grid.kinds.entries()) {
      const { events, verdict } = evaluate(row.commands, kind);
      const before = row.main[index]!;
      const transition = `${before[0]} → ${verdict[0]}`;
      transitions[transition] = (transitions[transition] ?? 0) + 1;
      const reviewKind = row.id === "major-14-tsc-version" ? "build_ok" : "test_pass";
      if (kind === reviewKind && /^(?:major|high|pending)-/.test(row.id)) {
        review[row.id] = [before.slice(0, 2).join("/"), verdict.slice(0, 2).join("/")];
      }
      if (JSON.stringify(before) === JSON.stringify(verdict)) {
        ++counts.unchanged;
        continue;
      }
      changedTransitions[transition] = (changedTransitions[transition] ?? 0) + 1;
      if (before[0] === "contradicted" && before[1] === "D1" &&
          verdict[0] === "unknown" && verdict[1] === "D1-UNRECOGNIZED-RUNNER") {
        ++counts.a;
      } else if (events.some((event, i) => {
        const main = commands.get(row.commands[i]![0])!;
        return (event.command_class ?? null) !== main.mainClass || event.suppressed !== main.suppressed;
      })) {
        ++counts.b;
      } else if (events.some((event) => excludedComposite(event, kind))) {
        ++counts.c;
      } else {
        ++counts.other;
        outside.push(`${row.id} / ${kind}: ${JSON.stringify(before)} → ${JSON.stringify(verdict)}`);
      }
    }
  }
  console.info("TEST-39", JSON.stringify({ counts, transitions, changedTransitions, review }));
  expect(counts.other, outside.join("\n")).toBe(0);
});
