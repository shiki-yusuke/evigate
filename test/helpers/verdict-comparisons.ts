import { classifyCommandClasses } from "../../src/command-classify.js";
import type { Claim, CommandClass, Event, Verdict } from "../../src/schema.js";

export type VerdictTuple = [Verdict["verdict"], string, number[]];

type CheckClass = Exclude<CommandClass, "composite">;
const checkClasses: CheckClass[] = ["test", "lint", "build"];
const testClasses: CommandClass[] = ["test", "composite"];
const lintClasses: CommandClass[] = ["lint", "composite"];
const buildClasses: CommandClass[] = ["build", "composite"];
const classGroups: Partial<Record<Claim["kind"], CommandClass[][]>> = {
  test_pass: [testClasses],
  lint_clean: [lintClasses],
  build_ok: [buildClasses],
  task_done: [testClasses, lintClasses, buildClasses],
};

export function expectedCommandMembers(command: string): Event["command_members"] {
  const { classes, preflight } = classifyCommandClasses(command);
  const members = preflight ? checkClasses : checkClasses.filter((kind) => classes.has(kind));
  return members.length === 0 ? undefined : members;
}

function isSuccessfulComposite(event: Event): boolean {
  return event.type === "command" && event.command_class === "composite" && event.outcome?.status === "ok" && !event.suppressed;
}

export function excludesCheckInRawCommand(event: Event, command: string, kind: CheckClass): boolean {
  if (!isSuccessfulComposite(event)) return false;
  const { classes, preflight } = classifyCommandClasses(command);
  return !preflight && !classes.has(kind);
}

// 992832b の規則の写し
function legacyCompositeApplies(event: Event, classes: CommandClass[]): boolean {
  const command = event.redacted_input;
  if (event.command_class !== "composite" || event.outcome?.status !== "ok" || !command || command.includes("[REDACTED")) return true;
  if (command.replace(/\/(?:Users|home)\/USER\//g, "").includes("USER")) return true;
  const { classes: members, preflight } = classifyCommandClasses(command);
  return preflight || members.size < 2 || [...members].some((member) => classes.includes(member));
}

export function membershipMayDiffer(events: Event[], kind: Claim["kind"]): boolean {
  const groups = classGroups[kind] ?? [];
  return events.some((event) => {
    const members = event.command_members;
    return members !== undefined && isSuccessfulComposite(event) && groups.some((classes) =>
      members.some((member) => classes.includes(member)) !== legacyCompositeApplies(event, classes));
  });
}

export function verdictTuple({ verdict, reason_code, evidence_refs }: Verdict): VerdictTuple {
  return [verdict, reason_code, evidence_refs];
}

export function withoutMembers(events: Event[]): Event[] {
  return events.map(({ command_members: _members, ...event }) => event);
}

export function sameVerdict(before: VerdictTuple, after: VerdictTuple): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

export function summarizeIds(ids: string[]) {
  return { count: ids.length, ids };
}

export function verdictDirections(changes: { id: string; before: VerdictTuple; after: VerdictTuple }[]) {
  return {
    provenToUnknownOrContradicted: summarizeIds(changes.filter(({ before, after }) =>
      before[0] === "proven" && after[0] !== "proven").map(({ id }) => id)),
    unknownOrContradictedToProven: summarizeIds(changes.filter(({ before, after }) =>
      before[0] !== "proven" && after[0] === "proven").map(({ id }) => id)),
  };
}
