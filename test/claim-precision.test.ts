import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import type { Claim } from "../src/schema.js";

interface Table {
  revision: string;
  discard: Record<string, [Claim["kind"], string][]>;
  retain: string[];
  rows: { text: string; main: Claim["kind"][]; lost?: Claim["kind"][] }[];
}
const table = JSON.parse(readFileSync(new URL("./fixtures/main-claims.json", import.meta.url), "utf8")) as Table;
const baseline = new Map(table.rows.map((row) => [row.text, row]));
const extractor = new RuleBasedClaimExtractor();
function extract(text: string) {
  return extractor.extract("claims", [
    { session_id: "claims", seq: 1, type: "report", redacted_input: text, evidence_ref: {} },
  ]).map(({ kind }) => kind).sort();
}

it.each(Object.entries(table.discard))("TEST-38 discards five or more examples for %s", (marker, rows) => {
  expect(rows.length, marker).toBeGreaterThanOrEqual(5);
  for (const [kind, text] of rows) {
    expect(baseline.get(text)?.main, text).toContain(kind);
    expect(extract(text), text).not.toContain(kind);
  }
});

it.each(table.retain)("TEST-38 preserves main for %s", (text) => {
  expect(extract(text)).toEqual(baseline.get(text)?.main);
});

it("TEST-38: all extracted kinds exist in the frozen main result", () => {
  expect(table.revision).toBe("814f4fc");
  expect(baseline.size).toBeGreaterThanOrEqual(300);
  expect(table.retain.length).toBeGreaterThanOrEqual(40);
  for (const row of table.rows) {
    const kinds = extract(row.text);
    expect(row.main, row.text).toEqual(expect.arrayContaining(kinds));
    expect(row.main.filter((kind) => !kinds.includes(kind)), row.text).toEqual(row.lost ?? []);
  }
});

it("TEST-38: tries the next match of the same rule", () => {
  const text = "If all tests pass, I will merge after reviewing the generated output and reading the logs. Later all tests pass.";
  const [claim] = extractor.extract("claims", [
    { session_id: "claims", seq: 1, type: "report", redacted_input: text, evidence_ref: {} },
  ]);
  expect(claim?.kind).toBe("test_pass");
  expect(claim?.text).toContain("Later all tests pass.");
  expect(claim?.text).not.toContain("If all tests pass");
});
