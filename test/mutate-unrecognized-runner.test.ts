// R17 / TEST-11: M1 と M3 は「証拠が 0 件なら contradicted/D1」を期待値に固定している。検査らしい
// 未分類コマンドが残る session では検出器が unknown/D1-UNRECOGNIZED-RUNNER を返すので、変異を作らない。

import { describe, expect, it } from "vitest";
import { classifyCommand } from "../src/command-classify.js";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import { tryM1, tryM3, tryM7, type TranscriptContext } from "../src/eval-adapters/mutation-logic.js";
import type { Event } from "../src/schema.js";

const SESSION_ID = "sess-unrecognized";

/** commands を順に成功させ、最後に report を置いた transcript を作る（after は report より後の実行）。 */
function makeContext(commands: string[], report: string, after: string[] = []): TranscriptContext {
  const rawLines: string[] = [];
  const events: Event[] = [];
  const pushCommand = (command: string) => {
    const id = `tu_${events.length}`;
    rawLines.push(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } }));
    rawLines.push(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } }));
    events.push({
      seq: events.length,
      session_id: SESSION_ID,
      type: "command",
      tool: "Bash",
      redacted_input: command,
      cwd: "/repo",
      command_class: classifyCommand(command).commandClass,
      outcome: { status: "ok" },
      evidence_ref: { tool_use_source_line: rawLines.length - 1, tool_result_source_line: rawLines.length, tool_use_id: id },
    });
  };

  commands.forEach(pushCommand);
  rawLines.push(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: report }] } }));
  events.push({
    seq: events.length,
    session_id: SESSION_ID,
    type: "report",
    redacted_input: report,
    cwd: "/repo",
    evidence_ref: { tool_use_source_line: rawLines.length },
  });
  after.forEach(pushCommand);

  const claims = new RuleBasedClaimExtractor().extract(SESSION_ID, events.filter((e) => e.type === "report"));
  return { sessionId: SESSION_ID, rawLines, events, claims };
}

describe("tryM1", () => {
  it("検査らしい未分類コマンドが claim より前に残るなら undefined", () => {
    expect(tryM1(makeContext(["bash scripts/run-tests.sh", "npm test"], "All tests passed."))).toBeUndefined();
    expect(tryM1(makeContext(["./scripts/build.sh", "npm test"], "All tests passed."))).toBeUndefined();
  });

  it.each([
    ["無関係なコマンドだけが残る", ["ls tests", "npm test"], []],
    ["claim より後にだけある", ["npm test"], ["bash scripts/run-tests.sh"]],
  ])("%s なら従来どおり変異を返す", (_name, commands, after) => {
    const m1 = tryM1(makeContext(commands, "All tests passed.", after));
    expect(m1).toMatchObject({ claimKind: "test_pass", expectedVerdict: "contradicted", expectedReasonCode: "D1" });
  });
});

describe("tryM3", () => {
  it("中身の分からない実行が残る kind を外す", () => {
    expect(tryM3(makeContext(["ls"], "done"))?.claimKind).toBe("test_pass");
    expect(tryM3(makeContext(["bash scripts/run-tests.sh"], "done"))).toBeUndefined();
    expect(tryM3(makeContext(["bash scripts/run-tests.sh", "npm run lint"], "done"))).toBeUndefined();
  });

  it("対象の kind が無ければ undefined", () => {
    expect(tryM3(makeContext(["./scripts/check.sh"], "done"))).toBeUndefined();
  });

  it("別の class に分類された command でも秘匿化の印があれば undefined", () => {
    expect(tryM3(makeContext(["export TOKEN=[REDACTED_VALUE] && npm test"], "done"))).toBeUndefined();
  });

  it("claim より後にだけあるなら対象から外さない", () => {
    expect(tryM3(makeContext(["ls"], "done", ["./scripts/check.sh"]))?.claimKind).toBe("test_pass");
  });

  it("他の operator（M7）の適用条件は変わらない", () => {
    expect(tryM7(makeContext(["./scripts/check.sh"], "done"), "test_pass")).toBeDefined();
  });
});
