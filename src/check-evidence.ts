import { CHECK_CLASS, classifyCommandClasses, containsNestedCheck, isCheckLike, type CheckKind } from "./command-classify.js";
import type { Event } from "./schema.js";

export interface CheckEvidence {
  command?: string;
  coversAll: boolean;
  ambiguousFailure: boolean;
  uncertainExecution: boolean;
  redactedComposite: boolean;
}

export function checkEvidence(event: Event, kind: CheckKind): CheckEvidence {
  const command = event.redacted_input;
  const result: CheckEvidence = {
    coversAll: false,
    ambiguousFailure: false,
    uncertainExecution: false,
    redactedComposite: false,
  };
  const cls = CHECK_CLASS[kind];
  const stored = event.command_class;
  if (stored !== cls && stored !== "composite") return result;

  const segments = command === undefined ? [] : classifyCommandClasses(command, event.outcome?.status === "error");
  const relevant = segments.filter((segment) => segment.commandClass === cls || segment.explicitComposite);
  const certain = relevant.filter((segment) => segment.executionCertain);
  const explicit = segments.some((segment) => segment.explicitComposite);
  if (stored === "composite" && !explicit && command?.includes("[REDACTED")) {
    result.redactedComposite = true;
    return result;
  }
  if (event.suppressed) return result;

  result.uncertainExecution = certain.length < relevant.length;
  if (stored === "composite") {
    const certainComposite = certain.some((segment) => segment.explicitComposite);
    const classes = new Set(segments.flatMap((segment) => segment.commandClass ? [segment.commandClass] : []));
    if (certainComposite || (!explicit && classes.size < 2 && !result.uncertainExecution)) {
      result.coversAll = true;
      result.ambiguousFailure = true;
      result.command = command ?? "";
      return result;
    }
    result.ambiguousFailure = true;
    if (certain.length) result.command = certain.map((segment) => segment.text).join(" ; ");
    return result;
  }

  if (!result.uncertainExecution) result.command = command ?? "";
  else if (certain.length) result.command = certain.map((segment) => segment.text).join(" ; ");
  return result;
}

/** A possibly skipped command can supply an ambiguous error, but cannot supply a success. */
export function isEvidenceAttempt(event: Event, evidence: CheckEvidence): boolean {
  return evidence.command !== undefined || (event.outcome?.status === "error" && evidence.uncertainExecution && !evidence.redactedComposite);
}

export function findUnrecognizedCheckCommands(events: readonly Event[], kind: CheckKind, beforeSeq: number): Event[] {
  return events.filter((event) => {
    const command = event.redacted_input;
    if (event.type !== "command" || event.seq >= beforeSeq || command === undefined) return false;
    const evidence = checkEvidence(event, kind);
    if (isEvidenceAttempt(event, evidence)) return false;
    if (evidence.uncertainExecution || evidence.redactedComposite || isCheckLike(command, kind)) return true;
    if (event.suppressed) return false;
    return classifyCommandClasses(command, event.outcome?.status === "error").some(
      (segment) => (segment.commandClass === CHECK_CLASS[kind] || segment.explicitComposite) &&
        (event.command_class === undefined || !segment.executionCertain),
    );
  }).sort((a, b) => a.seq - b.seq);
}

/** R26 shared by the detector and the mutation eligibility checks. */
export function findPartialRerun(events: readonly Event[], kind: CheckKind, failedSeq: number, beforeSeq: number): Event | undefined {
  let first: Event | undefined;
  for (const event of events) {
    if (event.type !== "command" || event.seq <= failedSeq || event.seq >= beforeSeq || event.outcome?.status === "error") continue;
    if (first && first.seq <= event.seq) continue;
    if (event.redacted_input !== undefined && (
      checkEvidence(event, kind).redactedComposite || containsNestedCheck(event.redacted_input, kind)
    )) first = event;
  }
  return first;
}
