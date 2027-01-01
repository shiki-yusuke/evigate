import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runDemo } from "../src/demo.js";
import { loadRedactDictionary } from "../src/redact-dictionary.js";

// The user's redaction dictionary is broken for every test here; one test also renames the OS user.
const machine = vi.hoisted(() => ({ username: undefined as string | undefined }));
vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const home = mkdtempSync(`${os.tmpdir()}/evigate-demo-home-`);
  mkdirSync(`${home}/.evigate`);
  writeFileSync(`${home}/.evigate/redact-dictionary.json`, "not json");
  const userInfo = () => ({ ...os.userInfo(), username: machine.username ?? os.userInfo().username });
  return { ...os, homedir: () => home, userInfo };
});

const EXPECTED = `evigate demo: a bundled synthetic transcript (none of your logs are read)

The agent reported:
  "All tests passed, the build succeeded, and lint passed."

What the recorded commands show:

❌ contradicted  test_pass  (D2)
   ran: npm test  ->  error

✅ proven  build_ok  (D1)
   ran: npm run build  ->  ok

❔ unknown  lint_clean  (D1-UNRECOGNIZED-RUNNER)
   ran: ./scripts/lint.sh  ->  ok

contradicted: 1 / proven: 1 / unknown: 1`;

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

describe("evigate demo", () => {
  it("shows one contradicted, one proven and one unknown claim", async () => {
    expect(await runDemo()).toBe(EXPECTED);
  });

  it("does not leave the bundled-only dictionary on for later calls", async () => {
    await runDemo();
    expect(() => loadRedactDictionary()).toThrow();
  });

  it.each(["test", "npm", "build", "lint", "passed"])("prints the same output when the OS user is called %s", async (name) => {
    machine.username = name;
    try {
      expect(await runDemo()).toBe(EXPECTED);
    } finally {
      machine.username = undefined;
    }
  });

  it("ships its transcript in the npm package", () => {
    expect(JSON.parse(read("package.json")).files).toContain("fixtures/demo");
  });

  it("is quoted verbatim in the README", () => {
    expect(read("README.md").replaceAll("\r\n", "\n")).toContain(`\`\`\`text\n${EXPECTED}\n\`\`\``);
  });
});
