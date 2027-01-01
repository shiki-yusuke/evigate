import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseClaudeCodeTranscript } from "../src/adapters/claude-code-transcript.js";
import { RuleBasedClaimExtractor } from "../src/claims.js";
import { tryM1, tryM2, tryM3, tryM4, type TranscriptContext } from "../src/eval-adapters/mutation-logic.js";

type Commands = readonly [command: string, failure?: true][];

async function transcript(groups: readonly Commands[], report = "All tests passed."): Promise<TranscriptContext> {
  const sessionId = "mutation-r4";
  const envelope = { sessionId, cwd: "/repo", timestamp: "2026-12-31T00:00:00Z" };
  const rawLines: string[] = [];
  for (const [groupIndex, group] of groups.entries()) {
    const commands = group.map(([command, error], index) => ({ command, error, id: `cmd-${groupIndex}-${index}` }));
    rawLines.push(JSON.stringify({
      ...envelope, type: "assistant",
      message: { role: "assistant", content: commands.map(({ command, id }) => ({
        type: "tool_use", name: "Bash", id, input: { command },
      })) },
    }));
    rawLines.push(JSON.stringify({
      ...envelope, type: "user",
      message: { role: "user", content: commands.map(({ error, id }) => ({
        type: "tool_result", tool_use_id: id, content: error ? "Exit code 1" : "ok", is_error: error,
      })) },
    }));
  }
  rawLines.push(JSON.stringify({
    ...envelope, type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text: report }] },
  }));

  const dir = mkdtempSync(join(tmpdir(), "evigate-mut-r4-"));
  const filename = join(dir, sessionId + ".jsonl");
  try {
    writeFileSync(filename, rawLines.join("\n"));
    const { events } = await parseClaudeCodeTranscript(filename);
    const claims = new RuleBasedClaimExtractor().extract(sessionId, events);
    return { sessionId, rawLines, events, claims };
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

describe("R17 / R26: 変異後の event 列", () => {
  it("TEST-21: M2 は bash の再実行が残るテスト成功を反転しない", async () => {
    const ctx = await transcript([[["npm test"]], [["bash -c 'npm test'"]]]);
    expect(tryM2(ctx)).toBeUndefined();
  });

  it("M4 は ssh の再実行が残るテスト成功を削除しない", async () => {
    const ctx = await transcript([[["npm test", true]], [["ssh ci 'npm test'"]], [["npm test"]]]);
    expect(tryM4(ctx)).toBeUndefined();
  });

  it("M1 は未知の実行も同じ行とともに消える場合に変異を返す", async () => {
    const ctx = await transcript([[["npm test"], ["./run.sh"]]]);
    expect(tryM1(ctx)?.operator).toBe("M1");
  });

  it("M3 は未知の実行が無い kind を順に確認する", async () => {
    const ctx = await transcript([[["bash -c 'npm test'"], ["npm run lint"]]], "done");
    expect(tryM3(ctx)?.claimKind).toBe("build_ok");
  });
});

describe("R32 / R34: 失敗帰属と再実行の変異", () => {
  it("M2 は後続コマンドの失敗と区別できない成功を反転しない", async () => {
    const ctx = await transcript([[["npm test && git diff --exit-code"]]]);
    expect(tryM2(ctx)).toBeUndefined();
  });

  it("M4 は成功を削除しても失敗が条件式に帰属しうる列を選ばない", async () => {
    const ctx = await transcript([[["git diff --quiet && npm test", true]], [["npm test"]]]);
    expect(tryM4(ctx)).toBeUndefined();
  });

  it("M2 は粗い再実行の可能性が残る実行を反転しない", async () => {
    const ctx = await transcript([[["npm test"]], [["git submodule --quiet foreach npm test"]]]);
    expect(tryM2(ctx)).toBeUndefined();
  });

  it("M4 は redact の印が失敗後に残る実行を削除しない", async () => {
    const ctx = await transcript([[["npm test", true]], [["export TOKEN=opaque"]], [["npm test"]]]);
    expect(tryM4(ctx)).toBeUndefined();
  });
});
