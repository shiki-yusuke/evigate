import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { CommandClass } from "./schema.js";

interface CommandClassesFixture {
  test: string[];
  lint: string[];
  build: string[];
  composite: { patterns: string[]; expandsTo: string[] };
  legacyPrefixCounts?: Record<"test" | "lint" | "build", number>;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FIXTURE_PATH = path.resolve(__dirname, "..", "fixtures", "command-classes.json");

// 表示・検索系コマンド。アンカー一致でも分類対象にしない（defense in depth）。
export const DENYLISTED_HEAD = /^(echo|printf|rg|grep|cat|sed|less|more|head|tail)\b/i;

export interface CommandPattern {
  cls: CommandClass;
  regex: RegExp;
  legacy: boolean;
}

let cachedFixturePath: string | undefined;
let cachedPatterns: CommandPattern[] | undefined;

function loadFixture(fixturePath: string): CommandClassesFixture {
  const raw = readFileSync(fixturePath, "utf8");
  return JSON.parse(raw) as CommandClassesFixture;
}

function buildPatterns(fixturePath: string): CommandPattern[] {
  const fixture = loadFixture(fixturePath);
  const patterns: CommandPattern[] = [];

  for (const [cls, list] of [
    ["test", fixture.test],
    ["lint", fixture.lint],
    ["build", fixture.build],
  ] as const) {
    for (const [index, pattern] of list.entries()) {
      patterns.push({ cls, regex: new RegExp(pattern, "i"), legacy: index < (fixture.legacyPrefixCounts?.[cls] ?? 0) });
    }
  }
  const compositePatterns = fixture.composite.patterns.map((p) => ({
    cls: "composite" as CommandClass,
    regex: new RegExp(p, "i"),
    legacy: true,
  }));

  return [...compositePatterns, ...patterns];
}

export function ensurePatterns(fixturePath: string): CommandPattern[] {
  if (cachedPatterns === undefined || cachedFixturePath !== fixturePath) {
    cachedPatterns = buildPatterns(fixturePath);
    cachedFixturePath = fixturePath;
  }
  return cachedPatterns;
}

