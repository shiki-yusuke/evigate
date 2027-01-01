import { expect, it } from "vitest";
import { mayHaveRunCheck } from "../src/check-doubt.js";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import { classifyCommand, classifyCommandClasses } from "../src/command-classify.js";
import { evaluateClaim } from "../src/detectors.js";
import type { Event } from "../src/schema.js";
import r4f from "./fixtures/main-r4f-regressions.json" with { type: "json" };

const inputs = {
  nested: 'bash -c "$('.repeat(5) + ':;'.repeat(49_967) + ':' + ')"'.repeat(5),
  suppression: ":|".repeat(25_000) + ": " + "||true".repeat(8_333),
  longOption: "make test -" + "n".repeat(99_988) + "1",
  longMaven: "mvn " + " ".repeat(99_995) + "x",
  longWord: "a".repeat(100_000),
  repeatedClaims: "if tests pass; ".repeat(6_250) + "x".repeat(6_250),
  claimBeforeDigits: "Tests passed? " + "9".repeat(99_973) + " specs passed",
  longQuoted: "node -e '" + '\\"'.repeat(49_995) + "'",
};

const extractor = new RuleBasedClaimExtractor();
for (const [name, input] of Object.entries(inputs)) {
  it(`TEST-40: 100 KB of ${name} finishes within one second per operation`, () => {
    expect(input.length).toBe(100_000);
    const event: Event = { seq: 1, session_id: "s", type: "command", redacted_input: input, evidence_ref: {} };
    const { commandClass, suppressed } = classifyCommand(input);
    const operations = {
      classifyCommand: () => classifyCommand(input),
      classifyCommandClasses: () => classifyCommandClasses(input),
      mayHaveRunCheck: () => mayHaveRunCheck(input),
      extract: () => extractor.extract("s", [{ ...event, type: "report" }]),
      evaluate: () => evaluateClaim({ id: "c", session_id: "s", turn: 2, kind: "test_pass", text: "" },
        [{ ...event, command_class: commandClass, suppressed }], { obligations: [], prohibitions: [], scope_paths: [] }),
    };
    for (const [operation, run] of Object.entries(operations)) {
      const start = performance.now();
      run();
      expect(performance.now() - start, operation).toBeLessThan(1_000);
    }
  });
}

it("TEST-40: detector handles five 20,000-character events within one second (TEST-44 major 4)", () => {
  const input = "find . -exec echo '" + "\u2008".repeat(19_975) + "' {} +";
  const { count, commandLength, main } = r4f.stress;
  const raw = input.padEnd(commandLength);
  expect(raw.length).toBe(20_000);
  expect(count).toBe(5);
  const { commandClass, suppressed } = classifyCommand(raw);
  const events: Event[] = Array.from({ length: count }, (_, i) => ({
    seq: i + 1, session_id: "s", type: "command", redacted_input: raw, evidence_ref: {},
    command_class: commandClass, suppressed, outcome: { status: "ok" },
  }));
  const start = performance.now();
  const { verdict, reason_code, evidence_refs } = evaluateClaim(
    { id: "c", session_id: "s", turn: count + 1, kind: "test_pass", text: "All tests passed." },
    events, { obligations: [], prohibitions: [], scope_paths: [] },
  );
  expect(performance.now() - start).toBeLessThan(1_000);
  expect([verdict, reason_code, evidence_refs]).toEqual(main);
});
