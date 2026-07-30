// VerdictComparator: exact match on (verdict, reasonCode). All M1-M8 operators express their
// expectation with `equals` (never `oneOf`/`forbid` -- sol design review item: M5-M8's
// "must not be contradicted/proven" precision-side intent is a single exact expected value per
// operator, e.g. unknown/D2-UNRELATED-CWD for M5, not a broader `forbid` set; a safety-margin
// reading of the same observations, if wanted later, is a job for a *different* Comparator
// re-scoring the same observations.jsonl -- not something this comparator encodes).

import type { Comparator, ExpectedSpec } from "acyclic-eval";
import type { ActualVerdict, ExpectedVerdict } from "./types.js";

export const verdictComparator: Comparator<ExpectedVerdict, ActualVerdict> = {
  id: "evigate-verdict-comparator",
  version: "1.0.0",

  compare(expected: ExpectedSpec<ExpectedVerdict>, actual: ActualVerdict) {
    if (expected.kind !== "equals") {
      throw new Error(`evigate-verdict-comparator only supports "equals" expectations, got "${expected.kind}"`);
    }
    if ("kind" in actual) {
      return {
        pass: false,
        category: "target_missing",
        detail: "the mutant transcript no longer has a report event at the expected physical line",
      };
    }
    const exp = expected.value;
    const pass = actual.verdict === exp.verdict && actual.reasonCode === exp.reasonCode;
    return {
      pass,
      category: actual.verdict,
      detail: pass ? undefined : `expected ${exp.verdict}/${exp.reasonCode}, got ${actual.verdict}/${actual.reasonCode}`,
    };
  },
};
