import { CHECK_CLASS, analyzeCommand, containsNestedCheck, isCheckLike, type CheckKind } from "./command-classify.js";
import { crudeClasses } from "./crude-command-classify.js";
import type { Event } from "./schema.js";

export interface CheckEvidence {
  command?: string;
  coversAll: boolean;
  ambiguousFailure: boolean;
  uncertainExecution: boolean;
}

function includesCheck(classes: ReadonlySet<string>, kind: CheckKind): boolean {
  return classes.has(CHECK_CLASS[kind]) || classes.has("composite");
}

export function checkEvidence(event: Event, kind: CheckKind): CheckEvidence {
  const result: CheckEvidence = { coversAll: false, ambiguousFailure: false, uncertainExecution: false };
  const command = event.redacted_input;
  // Pre-upgrade events without a stored class can indicate a possible attempt.
  if (command === undefined || event.command_class === undefined) return result;

  const failed = event.outcome?.status === "error";
  const { segments, hasSuppression, unreadable } = analyzeCommand(command, failed);
  const cls = CHECK_CLASS[kind];
  const classes = new Set(segments.flatMap((segment) => segment.commandClass ? [segment.commandClass] : []));
  const explicit = classes.has("composite");
  const redacted = command.includes("[REDACTED");
  if (event.command_class === "composite" && redacted && !explicit) return result;
  if (event.suppressed && !hasSuppression) return result;

  // Preserve the meaning of a stored composite whose component classes cannot be recovered.
  const legacyComposite = event.command_class === "composite" && !explicit && classes.size === 1;
  const mixed = classes.size > 1 || event.command_class === "composite";
  const relevant = segments.filter((segment) => !segment.suppressed && (segment.commandClass === cls ||
    segment.explicitComposite || (legacyComposite && segment.commandClass !== undefined)));
  if (relevant.length === 0) return result;

  if (failed) {
    result.uncertainExecution = relevant.every((segment) => !segment.executionCertain);
    const coarse = crudeClasses(command);
    result.ambiguousFailure = mixed || explicit || crudeClasses(command, true).size > 1 || !relevant.some(
      (segment) => segment.failureCertain && (!segment.groupEntry || includesCheck(coarse, kind)),
    );
    result.command = command;
    return result;
  }

  if (unreadable) return result;
  const certain = relevant.filter((segment) => segment.successCertain);
  if (certain.length === 0) return result;
  result.coversAll = certain.some((segment) => segment.explicitComposite);
  if (result.coversAll || classes.size < 2) result.command = command;
  else {
    // Retain the scope changes from the same && list when extracting a check.
    const selected: string[] = [];
    let coveredThrough = -1;
    for (const [index, segment] of segments.entries()) {
      if (segment.commandClass !== cls || !segment.successCertain || segment.suppressed) continue;
      for (let part = Math.max(segment.andListStart, coveredThrough + 1); part < index; part++) {
        if (segments[part]!.changesScope) selected.push(segments[part]!.text);
      }
      selected.push(segment.text);
      coveredThrough = index;
    }
    result.command = selected.join(" && ");
  }
  return result;
}

/** A coarse error can prevent a proven verdict, without attributing the failure to a check. */
export function isPossibleCheckError(event: Event, kind: CheckKind): boolean {
  const command = event.redacted_input;
  if (command === undefined || event.outcome?.status !== "error") return false;
  if (event.suppressed && !command.includes("[REDACTED")) return false;
  const legacy = crudeClasses(command, true);
  return legacy.size > 1 || includesCheck(legacy, kind);
}

export function findUnrecognizedCheckCommands(events: readonly Event[], kind: CheckKind, beforeSeq: number): Event[] {
  return events.filter((event) => {
    const command = event.redacted_input;
    if (event.type !== "command" || event.seq >= beforeSeq || command === undefined) return false;
    if (checkEvidence(event, kind).command !== undefined) return false;
    if (isCheckLike(command, kind)) return true;
    const { segments, hasSuppression } = analyzeCommand(command, false);
    if (event.suppressed && !hasSuppression) return false;
    if (segments.some((segment) => !segment.suppressed && (segment.commandClass === CHECK_CLASS[kind] || segment.explicitComposite))) return true;
    if (segments.some((segment) => segment.suppressed && (segment.commandClass === CHECK_CLASS[kind] || segment.explicitComposite))) return false;
    const strict = new Set(segments.flatMap((segment) => segment.commandClass ? [segment.commandClass] : []));
    if (strict.size > 1 && !includesCheck(strict, kind)) return false; // R24
    // An inert segment can still have been treated as evidence by main (e.g. a heredoc body).
    const legacy = crudeClasses(command, true);
    return legacy.size > 1 || includesCheck(legacy, kind);
  }).sort((a, b) => a.seq - b.seq);
}

/** R34 is shared by the detector and the mutation eligibility checks. */
export function findPartialRerun(events: readonly Event[], kind: CheckKind, failedSeq: number, beforeSeq: number): Event | undefined {
  let first: Event | undefined;
  for (const event of events) {
    if (event.type !== "command" || event.seq <= failedSeq || event.seq >= beforeSeq || event.outcome?.status === "error") continue;
    if (first && first.seq <= event.seq) continue;
    const command = event.redacted_input;
    if (command === undefined) continue;
    const coarse = crudeClasses(command);
    const segments = analyzeCommand(command, false).segments;
    const classes = new Set(segments.flatMap((segment) => segment.commandClass ? [segment.commandClass] : []));
    if (command.includes("[REDACTED") || includesCheck(coarse, kind) || includesCheck(classes, kind) ||
      containsNestedCheck(command, kind) || (classes.size < 2 && crudeClasses(command, true).size > 1)) first = event;
  }
  return first;
}
