import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { checkEvidence } from "../src/check-evidence.js";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import { CHECK_CLASS, analyzeCommand, classifyCommand, type CheckKind } from "../src/command-classify.js";
import { crudeClasses } from "../src/crude-command-classify.js";
import { evaluateClaim } from "../src/detectors.js";
import { redact } from "../src/redact.js";
import type { Event, Verdict } from "../src/schema.js";

type Exception = "R32-new-runner" | "R24" | "R1" | "R22" | "R23" | "R25";
interface Row {
  check: string;
  wrapper: string;
  shape: string;
  commands: [string, "ok" | "error"][];
  main: [Verdict["verdict"], string][];
  exceptions?: (Exception | null)[];
}
interface Grid { revision: string; kinds: CheckKind[]; reportText: string; rows: Row[] }

const grid = JSON.parse(readFileSync(new URL("./fixtures/main-parity.json", import.meta.url), "utf8")) as Grid;
const context = { session_id: "main-parity", cwd: "/project", evidence_ref: {} };
const contract = { obligations: [], prohibitions: [], scope_paths: [] };
const extractor = new RuleBasedClaimExtractor();
const newRunners = new Set(["go test ./...", "make test", "python -m unittest", "ruff check ."]);
const prefix = /^(?:git diff --quiet && )?(?:env |time |[A-Z_]+=)/;
const group = /^(?:git diff --quiet && )?(?:\(|\{)/;

function newlyVisible(command: string, check: string, kind: CheckKind): boolean {
  const legacy = crudeClasses(command, true);
  return !legacy.has(CHECK_CLASS[kind]) && !legacy.has("composite") &&
    (newRunners.has(check) || prefix.test(command));
}

function allowed(rule: Exception, row: Row, kind: CheckKind, result: Verdict, events: Event[]): boolean {
  const evidence = events.filter((event) => result.evidence_refs.includes(event.seq));
  const cls = CHECK_CLASS[kind];
  if (rule === "R32-new-runner") {
    const last = evidence.at(-1);
    if (result.verdict !== "contradicted" || result.reason_code !== "D2" || last?.outcome?.status !== "error") return false;
    const attributed = checkEvidence(last, kind);
    return attributed.command !== undefined && !attributed.ambiguousFailure && !attributed.uncertainExecution &&
      newlyVisible(last.redacted_input!, row.check, kind);
  }
  if (rule === "R24") {
    if (result.verdict !== "contradicted" || result.reason_code !== "D1") return false;
    return events.some((event) => {
      const segments = analyzeCommand(event.redacted_input!, false).segments;
      const classes = new Set(segments.flatMap((segment) => segment.commandClass ? [segment.commandClass] : []));
      return classes.size >= 2 && !classes.has(cls) && !classes.has("composite") &&
        crudeClasses(event.redacted_input!, true).size >= 2;
    }) && events.every((event) => !analyzeCommand(event.redacted_input!, false).segments.some(
      (segment) => segment.commandClass === cls || segment.explicitComposite,
    ));
  }
  if (result.verdict !== "proven" || result.reason_code !== "D1") return false;
  return evidence.some((event) => {
    if (event.outcome?.status !== "ok" || checkEvidence(event, kind).command === undefined) return false;
    const command = event.redacted_input!;
    if (rule === "R1") return newlyVisible(command, row.check, kind);
    if (rule === "R22") {
      return group.test(command) && !crudeClasses(command, true).has(cls) &&
        analyzeCommand(command, false).segments.some((segment) => segment.groupEntry && segment.successCertain && segment.commandClass === cls);
    }
    if (rule === "R23") {
      return (/(?:test|check|build)>/.test(command) || /^mvn\s+-/.test(command)) && !crudeClasses(command, true).has(cls);
    }
    return event.suppressed === true && analyzeCommand(command, false).segments.some((segment) => segment.suppressed) &&
      analyzeCommand(command, false).segments.some((segment) => segment.successCertain && segment.commandClass === cls);
  });
}

it("TEST-32: R39 の例外だけが main より強い verdict を許す", () => {
  expect(grid.revision).toBe("814f4fc");
  expect(grid.rows).toHaveLength(2_120);
  for (const row of grid.rows) {
    const events: Event[] = row.commands.map(([command, status], index) => {
      const { commandClass, suppressed } = classifyCommand(command);
      return { ...context, seq: index + 1, type: "command", command_class: commandClass, suppressed,
        redacted_input: redact(command).text, outcome: { status, exit_code: status === "ok" ? 0 : 1 } };
    });
    const report: Event = { ...context, seq: events.length + 1, type: "report", redacted_input: redact(grid.reportText).text };
    const claims = extractor.extract(context.session_id, [report]);
    for (const [index, kind] of grid.kinds.entries()) {
      const label = `${row.check} / ${row.wrapper} / ${row.shape} / ${kind}`;
      const claim = claims.find((candidate) => candidate.kind === kind);
      expect(claim, label).toBeDefined();
      const result = evaluateClaim(claim!, [...events, report], contract);
      const [main, reason] = row.main[index]!;
      const stronger = result.verdict !== main && (result.verdict === "contradicted" || result.verdict === "proven");
      const exception = row.exceptions?.[index];
      expect(stronger, `${label}: main ${main}/${reason}, HEAD ${result.verdict}/${result.reason_code}`).toBe(Boolean(exception));
      if (exception) expect(allowed(exception, row, kind, result, events), `${label}: ${exception}`).toBe(true);
    }
  }
});
