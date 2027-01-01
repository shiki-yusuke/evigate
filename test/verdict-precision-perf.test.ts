import { expect, it } from "vitest";
import { mayHaveRunCheck } from "../src/check-doubt.js";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import { classifyCommand, classifyCommandClasses } from "../src/command-classify.js";
import { evaluateClaim } from "../src/detectors.js";
import type { Event } from "../src/schema.js";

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
