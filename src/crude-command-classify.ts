import { DEFAULT_FIXTURE_PATH, DENYLISTED_HEAD, ensurePatterns } from "./command-patterns.js";
import type { CommandClass } from "./schema.js";

/** Main's quote-blind classification. Used only to identify possible attempts. */
export function crudeClasses(text: string, legacyOnly = false): Set<CommandClass> {
  const classes = new Set<CommandClass>();
  const patterns = ensurePatterns(DEFAULT_FIXTURE_PATH);
  for (const part of text.split(/\|\||&&|;|\n|\|/)) {
    const segment = part.trim();
    if (!segment) continue;
    const firstSpace = segment.search(/\s/);
    const headEnd = firstSpace < 0 ? segment.length : firstSpace;
    const slash = segment.slice(0, headEnd).lastIndexOf("/");
    const normalized = slash >= 0 && slash + 1 < headEnd && !/[\r\u2028\u2029]/.test(segment.slice(headEnd + 1))
      ? segment.slice(slash + 1) : segment;
    if (DENYLISTED_HEAD.test(segment) || DENYLISTED_HEAD.test(normalized)) continue;
    const pattern = patterns.find(({ regex, legacy }) => (!legacyOnly || legacy) && (regex.test(segment) || (normalized !== segment && regex.test(normalized))));
    if (pattern) classes.add(pattern.cls);
  }
  return classes;
}
