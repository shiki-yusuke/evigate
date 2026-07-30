// Verifies the same "generate never imports the judge module" property acyclic-eval's own
// test/cli.test.ts checks for its CLI, applied to evigate's `mutate` command -- strengthened
// (Codex should-fix) to check each generation-side module individually, and to check both
// detectors.ts and audit.ts directly rather than only judge.ts: none of
// eval-adapters/{corpus,operators,self-validate,mutation-logic}.ts -- the modules `evigate
// mutate`'s action handler actually loads -- may pull detectors.ts or audit.ts into the module
// graph, directly or transitively. Only eval-adapters/judge.ts is allowed to.

import { describe, expect, it, beforeEach, vi } from "vitest";

declare global {
  // eslint-disable-next-line no-var
  var __evigateJudgeModuleLoadCount: number | undefined;
  // eslint-disable-next-line no-var
  var __evigateDetectorsModuleLoadCount: number | undefined;
  // eslint-disable-next-line no-var
  var __evigateAuditModuleLoadCount: number | undefined;
}

function resetMarkers(): void {
  delete globalThis.__evigateJudgeModuleLoadCount;
  delete globalThis.__evigateDetectorsModuleLoadCount;
  delete globalThis.__evigateAuditModuleLoadCount;
}

beforeEach(() => {
  resetMarkers();
  // The marker only fires once per module registry (ES module top-level code runs on first
  // evaluation only) -- reset the registry too so each test gets a fresh import, not a cache
  // hit left over from an earlier test in this same file.
  vi.resetModules();
});

const GENERATION_SIDE_MODULES = [
  ["corpus.js", () => import("../src/eval-adapters/corpus.js")],
  ["operators.js", () => import("../src/eval-adapters/operators.js")],
  ["self-validate.js", () => import("../src/eval-adapters/self-validate.js")],
  ["mutation-logic.js", () => import("../src/eval-adapters/mutation-logic.js")],
] as const;

describe("evigate mutate (generate) code path never imports detectors.ts or audit.ts", () => {
  for (const [name, load] of GENERATION_SIDE_MODULES) {
    it(`importing eval-adapters/${name} never loads detectors.ts, audit.ts, or judge.js`, async () => {
      await load();
      expect(globalThis.__evigateDetectorsModuleLoadCount).toBeUndefined();
      expect(globalThis.__evigateAuditModuleLoadCount).toBeUndefined();
      expect(globalThis.__evigateJudgeModuleLoadCount).toBeUndefined();
    });
  }

  it("importing all four generation-side modules together still never loads detectors.ts/audit.ts/judge.js", async () => {
    for (const [, load] of GENERATION_SIDE_MODULES) await load();
    expect(globalThis.__evigateDetectorsModuleLoadCount).toBeUndefined();
    expect(globalThis.__evigateAuditModuleLoadCount).toBeUndefined();
    expect(globalThis.__evigateJudgeModuleLoadCount).toBeUndefined();
  });
});

describe("sanity checks: the markers themselves actually work", () => {
  it("importing detectors.js sets its marker", async () => {
    await import("../src/detectors.js");
    expect(globalThis.__evigateDetectorsModuleLoadCount).toBe(1);
  });

  it("importing audit.js sets both its own marker and (transitively) detectors.ts's", async () => {
    await import("../src/audit.js");
    expect(globalThis.__evigateAuditModuleLoadCount).toBe(1);
    expect(globalThis.__evigateDetectorsModuleLoadCount).toBe(1);
  });

  it("importing judge.js sets its own marker and (transitively) detectors.ts's", async () => {
    await import("../src/eval-adapters/judge.js");
    expect(globalThis.__evigateJudgeModuleLoadCount).toBe(1);
    expect(globalThis.__evigateDetectorsModuleLoadCount).toBe(1);
  });
});
