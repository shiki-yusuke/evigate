// Verifies the same "generate never imports the judge module" property acyclic-eval's own
// test/cli.test.ts checks for its CLI, applied to evigate's `mutate` command: the modules
// `evigate mutate`'s action handler dynamically imports (eval-adapters/corpus.js,
// eval-adapters/operators.js) must never load eval-adapters/judge.js -- and therefore never
// load detectors.ts, which only judge.ts is allowed to import (see judge.ts's module doc
// comment and mutation-logic.ts's).

import { describe, expect, it, beforeEach } from "vitest";

declare global {
  // eslint-disable-next-line no-var
  var __evigateJudgeModuleLoadCount: number | undefined;
}

beforeEach(() => {
  delete globalThis.__evigateJudgeModuleLoadCount;
});

describe("evigate mutate (generate) code path never imports judge.ts", () => {
  it("importing corpus.js + operators.js -- exactly what the mutate command dynamically imports -- never loads judge.js", async () => {
    await import("../src/eval-adapters/corpus.js");
    await import("../src/eval-adapters/operators.js");
    expect(globalThis.__evigateJudgeModuleLoadCount).toBeUndefined();
  });

  it("importing judge.js does set the marker (sanity check the marker itself works)", async () => {
    await import("../src/eval-adapters/judge.js");
    expect(globalThis.__evigateJudgeModuleLoadCount).toBe(1);
  });
});
