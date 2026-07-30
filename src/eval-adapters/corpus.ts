// Builds the acyclic-eval TSource corpus (EvigateSourceSession[]) from the Store: resolves each
// ingested session to a real transcript file (anonymized corpus preferred, raw transcript as
// fallback -- same resolution as the original mutation-runner.ts), parses it, and extracts
// claims. This is the one place the claim extractor runs "on the generation side" (per the
// design's non-circularity rule -- see mutation-logic.ts's module doc comment): extraction
// happens once per session here, and its output (claims) is baked into the corpus rather than
// re-run inside any operator or the Judge.
//
// Runs once, before generate() -- not per-operator, not per-candidate. The resulting corpus is
// plain JSON-serializable data (no Store, no real filesystem paths), matching TSource's
// contract in types.ts.

import { readFileSync } from "node:fs";
import { parseClaudeCodeTranscript } from "../adapters/claude-code-transcript.js";
import { RuleBasedClaimExtractor } from "../claims.js";
import { defaultAnonymizedCorpusDir, resolveMutationSources, type UnresolvedSource } from "../corpus-sources.js";
import type { Store } from "../store.js";
import type { EvigateSourceSession } from "./types.js";

export interface BuildCorpusResult {
  readonly corpus: EvigateSourceSession[];
  readonly unresolvedSources: UnresolvedSource[];
  /** Sessions with no anonymized export, that fell back to the raw transcript. */
  readonly rawFallbackSessions: string[];
}

export async function buildEvigateCorpus(store: Store, options: { anonymizedDir?: string } = {}): Promise<BuildCorpusResult> {
  const anonymizedDir = options.anonymizedDir ?? defaultAnonymizedCorpusDir();
  const { resolved, unresolved } = resolveMutationSources(store, anonymizedDir);
  const rawFallbackSessions = resolved.filter((r) => r.origin === "raw").map((r) => r.sessionId);

  const corpus: EvigateSourceSession[] = [];
  for (const { sessionId, realPath } of resolved) {
    const rawFileText = readFileSync(realPath, "utf8");
    const rawLines = rawFileText.split("\n");
    const parsed = await parseClaudeCodeTranscript(realPath);
    const reportEvents = parsed.events.filter((e) => e.type === "report");
    const claims = new RuleBasedClaimExtractor().extract(sessionId, reportEvents);
    corpus.push({ sessionId, rawLines, events: parsed.events, claims });
  }

  return { corpus, unresolvedSources: unresolved, rawFallbackSessions };
}
