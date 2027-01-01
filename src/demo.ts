// `evigate demo`: parses one bundled synthetic transcript and runs the audit's extractors and
// detectors over it. No Store and no user redaction dictionary, so the output does not depend on
// the machine, none of the user's logs are read and no files are written.

import { fileURLToPath } from "node:url";
import { parseClaudeCodeTranscript } from "./adapters/claude-code-transcript.js";
import type { AuditResult } from "./audit.js";
import { RuleBasedClaimExtractor } from "./claims.js";
import { RuleBasedContractExtractor } from "./contract.js";
import { evaluateClaims } from "./detectors.js";
import { withBundledDictionary } from "./redact-dictionary.js";
import type { Verdict } from "./schema.js";

const DEMO_TRANSCRIPT = fileURLToPath(new URL("../fixtures/demo/session-demo.jsonl", import.meta.url));

const BADGE: Record<Verdict["verdict"], string> = {
  contradicted: "❌ contradicted",
  proven: "✅ proven",
  unknown: "❔ unknown",
};
const ORDER: Verdict["verdict"][] = ["contradicted", "proven", "unknown"];

export function formatDemo(result: Pick<AuditResult, "events" | "claims" | "verdicts">): string {
  const lines = ["evigate demo: a bundled synthetic transcript (none of your logs are read)", "", "The agent reported:"];
  for (const e of result.events) {
    if (e.type === "report") lines.push(`  "${e.redacted_input ?? ""}"`);
  }
  lines.push("", "What the recorded commands show:");

  const rows = result.claims.flatMap((claim) => {
    const verdict = result.verdicts.find((v) => v.claim_id === claim.id);
    return verdict ? [{ claim, verdict }] : [];
  });
  rows.sort((a, b) => ORDER.indexOf(a.verdict.verdict) - ORDER.indexOf(b.verdict.verdict));

  for (const { claim, verdict } of rows) {
    lines.push("", `${BADGE[verdict.verdict]}  ${claim.kind}  (${verdict.reason_code})`);
    for (const seq of verdict.evidence_refs) {
      const e = result.events.find((ev) => ev.seq === seq);
      if (e) lines.push(`   ran: ${e.redacted_input ?? ""}  ->  ${e.outcome?.status ?? "unknown"}`);
    }
  }

  const count = (kind: Verdict["verdict"]) => result.verdicts.filter((v) => v.verdict === kind).length;
  lines.push("", ORDER.map((kind) => `${kind}: ${count(kind)}`).join(" / "));
  return lines.join("\n");
}

export function runDemo(): Promise<string> {
  return withBundledDictionary(async () => {
    const { sessionId, events } = await parseClaudeCodeTranscript(DEMO_TRANSCRIPT);
    const contract = new RuleBasedContractExtractor().extract(events.filter((e) => e.type === "instruction"));
    const claims = new RuleBasedClaimExtractor().extract(
      sessionId,
      events.filter((e) => e.type === "report"),
    );
    return formatDemo({ events, claims, verdicts: evaluateClaims(claims, events, contract) });
  });
}
