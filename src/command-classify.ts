// Bash コマンド文字列をコマンドクラス（test/lint/build/composite）に分類する。
// 辞書は fixtures/command-classes.json に外部化（12-corpus-and-fixtures.md 準拠）。
//
// 2026-07-10 レビュー修正（R6）: 分類を保守化した。
// - コマンドを &&/;/|/|| でセグメントに分割し、各セグメントの「先頭」にのみパターンを
//   アンカーする（^）。`echo "npm test"` や `rg "vitest" .` のように引数内に
//   ランナー名の文字列が現れるだけのケースを誤分類しない。
// - echo/printf/rg/grep/cat/sed 等の表示・検索コマンドは、アンカー一致であっても
//   デフォルトで分類対象から除外する（defense in depth）。
// - 複数セグメントが異なるクラスに一致した場合は "composite" を返す
//   （preflight のような明示的複合コマンドと同じ扱いにする）。
// - `cmd || true` / `cmd || exit 0` のように失敗を握りつぶす構造を検出した場合は
//   suppressed: true を返す（D1/D2 が exit_code だけで判断しないための材料）。
//
// Week 4 F11（実 corpus の人手検証で発見した FP 対応）: 辞書パターンはセグメント先頭の
// 裸トークン（`biome`・`eslint`・`vitest` 等）を想定しており、
// `node_modules/@biomejs/cli-darwin-arm64/biome check ...` のような「ディレクトリパス付き
// 直接バイナリ起動」は先頭トークンが裸のランナー名と一致せず class 未分類（`-`）になっていた
// （セッション 4dec8f00 の biome 実行が該当）。セグメント先頭トークンの
// **basename**（ディレクトリパスを剥がしたもの）でも辞書照合するよう拡張した。
// denylist（echo/rg/grep 等）とセグメント先頭アンカーの意味論自体は変えていない
// （denylist・パターン照合とも、元のセグメントと basename 正規化後のセグメントの
//  両方を試し、いずれかが一致すれば適用する）。先頭トークンにパス区切り "/" が
//  無い場合は正規化しても変化しない（`echo node_modules/.bin/eslint` の "echo" 自体は
//  パスではないため、basename 化しても "echo" のままで denylist は従来どおり機能する）。
//
// I-2026-12-31-verdict-precision: 実行済みの検査が辞書に無いだけで contradicted/D1 になる
// 誤判定への対応。辞書の拡張と先頭の剥がし（R1〜R3）に加え、辞書に無いが検査らしい
// コマンドを見分ける isCheckLike（R6）を置く。検出器は後者を「証拠なし」ではなく
// 「判定できない」の根拠に使う。transcript は信頼できない入力なので、この版で足した
// 走査はすべて線形にし、正規表現に入れ子の量指定子を使わない（R16）。

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { CommandClass, Event } from "./schema.js";

interface CommandClassesFixture {
  test: string[];
  lint: string[];
  build: string[];
  composite: { patterns: string[]; expandsTo: string[] };
}

export interface ClassifyResult {
  commandClass: CommandClass | undefined;
  suppressed: boolean;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FIXTURE_PATH = path.resolve(__dirname, "..", "fixtures", "command-classes.json");

// 表示・検索系コマンド。アンカー一致でも分類対象にしない（defense in depth）。
const DENYLISTED_HEAD = /^(echo|printf|rg|grep|cat|sed|less|more|head|tail)\b/i;
// `|| true` / `|| exit 0` 等、失敗を握りつぶす構造。
const SUPPRESSION_PATTERN = /\|\|\s*(true\b|exit\s+0\b)/i;

let cachedFixturePath: string | undefined;
let cachedPatterns: { cls: CommandClass; regex: RegExp }[] | undefined;

function loadFixture(fixturePath: string): CommandClassesFixture {
  const raw = readFileSync(fixturePath, "utf8");
  return JSON.parse(raw) as CommandClassesFixture;
}

function buildPatterns(fixturePath: string): { cls: CommandClass; regex: RegExp }[] {
  const fixture = loadFixture(fixturePath);
  const patterns: { cls: CommandClass; regex: RegExp }[] = [];

  for (const [cls, list] of [
    ["test", fixture.test],
    ["lint", fixture.lint],
    ["build", fixture.build],
  ] as const) {
    for (const p of list) {
      patterns.push({ cls, regex: new RegExp(p, "i") });
    }
  }
  const compositePatterns = fixture.composite.patterns.map((p) => ({
    cls: "composite" as CommandClass,
    regex: new RegExp(p, "i"),
  }));

  return [...compositePatterns, ...patterns];
}

function ensurePatterns(fixturePath: string): { cls: CommandClass; regex: RegExp }[] {
  if (cachedPatterns === undefined || cachedFixturePath !== fixturePath) {
    cachedPatterns = buildPatterns(fixturePath);
    cachedFixturePath = fixturePath;
  }
  return cachedPatterns;
}

function splitSegments(command: string): string[] {
  // 実データでは `cd dir\nnpm test\n...` のように、ヒアドキュメント/複数行文字列として
  // 渡された Bash コマンドが多い。これらも && や ; と同じ「逐次実行される区切り」として扱う。
  return command
    .split(/\|\||&&|;|\n|\|/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * セグメント先頭トークンにディレクトリパスが付いている場合、basename（パスを剥がした
 * ランナー名）に置き換えたセグメントを返す（F11）。先頭トークンに "/" が無い場合
 * （すでに裸のランナー名、または "echo" のようなパスと無関係な語）は undefined を返す
 * （呼び出し側はその場合、元のセグメントのみで判定する）。
 */
function normalizeLeadingPath(segment: string): string | undefined {
  const match = segment.match(/^(\S+)(\s.*)?$/);
  if (!match) return undefined;
  const token = match[1]!;
  const rest = match[2] ?? "";
  if (!token.includes("/")) return undefined;
  const base = token.slice(token.lastIndexOf("/") + 1);
  if (!base) return undefined;
  return `${base}${rest}`;
}

function skipSpaces(text: string, pos: number): number {
  while (pos < text.length && /\s/.test(text[pos]!)) pos += 1;
  return pos;
}

/**
 * pos から始まるシェルの 1 語の終わりを返す。引用符・`$(...)`・バッククォートの中の空白は
 * 語の区切りにしない（`V=$(echo npm test)` の中身を実行コマンドと取り違えないため）。
 * 閉じていない場合は末尾までを 1 語とみなす。
 */
function skipShellWord(text: string, pos: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (; pos < text.length; pos += 1) {
    const c = text[pos]!;
    if (c === "\\" && quote !== "'") {
      pos += 1;
    } else if (quote !== undefined) {
      if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'" || c === "`") {
      quote = c;
    } else if (c === "(") {
      depth += 1;
    } else if (c === ")") {
      if (depth > 0) depth -= 1;
    } else if (depth === 0 && /\s/.test(c)) {
      return pos;
    }
  }
  return text.length;
}

/** pos にある前置き（`NAME=value` か `env` / `time` / `command`）を 1 つ読み飛ばす。無ければ pos のまま返す。 */
function skipOnePrefix(segment: string, pos: number): number {
  const assignment = /[A-Za-z_]\w*=/y;
  assignment.lastIndex = pos;
  if (assignment.test(segment)) return skipSpaces(segment, skipShellWord(segment, assignment.lastIndex));

  const wrapper = /(?:env|time|command)(?=\s|$)/y;
  wrapper.lastIndex = pos;
  if (wrapper.test(segment)) return skipSpaces(segment, wrapper.lastIndex);
  return pos;
}

/** R2: 照合の邪魔になる前置きを剥がす。`sudo` と `bash -c "..."` は意味が変わるので剥がさない。 */
function stripCommandPrefix(segment: string): string {
  let pos = 0;
  for (;;) {
    const next = skipOnePrefix(segment, pos);
    if (next === pos) return segment.slice(pos);
    pos = next;
  }
}

/** R2: `npx --yes vitest` を `npx vitest` と同じ形にする。 */
function stripNpxYes(segment: string): string {
  const npx = /^npx\s+/i.exec(segment);
  if (!npx) return segment;
  let pos = npx[0].length;
  const yes = /(?:--yes|-y)\s+/y;
  yes.lastIndex = pos;
  while (yes.test(segment)) pos = yes.lastIndex;
  return `npx ${segment.slice(pos)}`;
}

function classifySegment(rawSegment: string, patterns: { cls: CommandClass; regex: RegExp }[]): CommandClass | undefined {
  const segment = stripNpxYes(stripCommandPrefix(rawSegment));
  const withoutPath = normalizeLeadingPath(segment);
  const normalized = withoutPath === undefined ? undefined : stripNpxYes(withoutPath);
  if (DENYLISTED_HEAD.test(segment)) return undefined;
  if (normalized !== undefined && DENYLISTED_HEAD.test(normalized)) return undefined;

  for (const { cls, regex } of patterns) {
    if (regex.test(segment)) return cls;
    if (normalized !== undefined && regex.test(normalized)) return cls;
  }
  return undefined;
}

/**
 * command 文字列をコマンドクラスに分類する。マッチしなければ commandClass は undefined。
 * @param fixturePath テスト時などに差し替え可能。省略時は fixtures/command-classes.json を使う。
 */
export function classifyCommand(command: string, fixturePath: string = DEFAULT_FIXTURE_PATH): ClassifyResult {
  const patterns = ensurePatterns(fixturePath);
  const segments = splitSegments(command);

  const classes = new Set<CommandClass>();
  for (const segment of segments) {
    const cls = classifySegment(segment, patterns);
    if (cls) classes.add(cls);
  }

  const suppressed = SUPPRESSION_PATTERN.test(command);

  if (classes.size === 0) return { commandClass: undefined, suppressed };
  if (classes.size === 1) return { commandClass: [...classes][0], suppressed };
  return { commandClass: "composite", suppressed };
}

/** 検査の成否を主張する claim の種別（D1/D2 が command_class と突き合わせる 3 種）。 */
export type CheckKind = "test_pass" | "lint_clean" | "build_ok";

function keywordPattern(words: string): RegExp {
  // 境界を限定した独立トークンだけに一致させる（latest.txt や contest を拾わない）。
  return new RegExp(`(?:^|[\\s/._:=-])(?:${words})(?=$|[\\s/._:=-])`, "i");
}

const CHECK_KEYWORDS: Record<CheckKind, RegExp> = {
  test_pass: keywordPattern("test|tests|spec|specs|unittest|pytest|vitest|jest|mocha|rspec|phpunit|tox|nox|ctest|e2e|check"),
  lint_clean: keywordPattern("lint|eslint|biome|ruff|flake8|pylint|clippy|rubocop|stylelint|shellcheck|check"),
  build_ok: keywordPattern("build|tsc|typecheck|mypy|pyright|compile|check"),
};

// 引数にキーワードが現れても検査を実行しない語。
const NON_EXECUTING_HEADS = new Set(
  (
    "type hash echo printf rg grep cat sed less more head tail git ls cd mkdir rm cp mv touch find wc diff " +
    "chmod open code pwd export source which curl kill"
  ).split(" "),
);
// ループや分岐の見出しと終わり。語を並べるだけで、コマンドは実行しない。
const COMPOUND_HEADS = new Set(["for", "case", "select", "function", "done", "fi", "esac"]);
const SHELL_HEADS = new Set(["bash", "sh", "zsh"]);

// パッケージの導入・削除。`npm install vitest` は検査の実行ではない。
const PACKAGE_MANAGEMENT = [
  /^(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|remove|uninstall|ci|update|up)(?=\s|$)/,
  /^pip3?\s+(?:install|uninstall)(?=\s|$)/,
  /^uv\s+(?:add|remove|sync|pip)(?=\s|$)/,
  /^poetry\s+(?:add|install)(?=\s|$)/,
  /^(?:brew|gem|apt|apt-get)\s+install(?=\s|$)/,
  /^cargo\s+(?:add|install)(?=\s|$)/,
  /^go\s+(?:get|install)(?=\s|$)/,
];

/**
 * heredoc の本文を取り除く。ファイルへ書き出す文章を検査の実行と見なさないため。
 * 終端行が無い `<<WORD` はシフト演算などの可能性があるので、何も取り除かない。
 */
function stripHeredocBodies(command: string): string {
  if (!command.includes("<<")) return command;
  const lines = command.split("\n");
  const withoutTabs = (line: string) => line.replace(/^\t+/, "");
  // 終端が後ろに無い `<<WORD` のたびに末尾まで探すと 2 乗になるため、最後の出現行を先に引く。
  const lastExact = new Map(lines.map((line, i) => [line, i]));
  const lastUntabbed = new Map(lines.map((line, i) => [withoutTabs(line), i]));

  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    let cursor = i;
    const kept = lines[i]!.replace(
      /(?<!<)<<(?!<)(-?)[ \t]*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][\w.-]*))/g,
      (marker: string, dash: string, single?: string, double?: string, bare?: string) => {
        const word = single ?? double ?? bare!;
        const last = (dash ? lastUntabbed : lastExact).get(word);
        if (last === undefined || last <= cursor) return marker;
        do cursor += 1;
        while ((dash ? withoutTabs(lines[cursor]!) : lines[cursor]) !== word);
        return " ";
      },
    );
    out.push(kept);
    i = cursor;
  }
  return out.join("\n");
}

/**
 * コメントを消し、引用符で囲まれた文字列を NUL で挟んだ番号に置き換える。
 * 番号にするのは、区切り文字の分割（splitSegments）の後で `bash -c` の中身だけを引き直すため。
 */
function maskQuotesAndComments(command: string): { text: string; quoted: string[] } {
  const src = command.replaceAll("\0", "");
  const quoted: string[] = [];
  let text = "";
  let unclosedDouble = false;
  let unclosedSingle = false;

  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]!;
    if (c === "\\" && /["'\\#]/.test(src[i + 1] ?? "")) {
      text += c + src[i + 1]!;
      i += 1;
    } else if (c === "#" && (i === 0 || /[\s;|&]/.test(src[i - 1]!))) {
      // 引用符より先に見る。`# don't` のアポストロフィを引用符の始まりにしないため。
      const eol = src.indexOf("\n", i);
      i = (eol === -1 ? src.length : eol) - 1;
    } else if (c === "'" && !unclosedSingle) {
      const end = src.indexOf("'", i + 1);
      if (end === -1) {
        unclosedSingle = true;
        text += c;
        continue;
      }
      text += `\0${quoted.length}\0`;
      quoted.push(src.slice(i + 1, end));
      i = end;
    } else if (c === '"' && !unclosedDouble) {
      let end = i + 1;
      while (end < src.length && src[end] !== '"') end += src[end] === "\\" ? 2 : 1;
      if (end >= src.length) {
        unclosedDouble = true;
        text += c;
        continue;
      }
      text += `\0${quoted.length}\0`;
      quoted.push(src.slice(i + 1, end).replace(/\\(["\\$`])/g, "$1"));
      i = end;
    } else {
      text += c;
    }
  }
  return { text, quoted };
}

function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

/**
 * `(cd web && ./test)` を分割した後半のように、前で開いた `(` を閉じるだけの末尾の `)` を落とす。
 * openParens（前で開いたままの数）を上限にするのは、`case` の `test)` を語と取り違えないため。
 */
function stripClosingParens(text: string, openParens: number): string {
  let unmatched = Math.min(openParens, countOf(text, ")") - countOf(text, "("));
  let end = text.length;
  while (unmatched > 0 && end > 0 && /[\s)]/.test(text[end - 1]!)) {
    if (text[end - 1] === ")") unmatched -= 1;
    end -= 1;
  }
  return text.slice(0, end);
}

function isCheckLikeSegment(segment: string, openParens: number, quoted: string[], kind: CheckKind): boolean {
  let pos = 0;
  for (;;) {
    const reserved = /(?:(?:do|then|else|elif|if|while|until|!|\{)(?=\s|$)|\()/y;
    reserved.lastIndex = pos;
    if (reserved.test(segment)) {
      pos = skipSpaces(segment, reserved.lastIndex);
      continue;
    }
    const lookup = /command\s+-[vV](?=\s|$)/y; // 存在確認だけで、実行はしない
    lookup.lastIndex = pos;
    if (lookup.test(segment)) return false;

    const next = skipOnePrefix(segment, pos);
    if (next === pos) break;
    pos = next;
  }

  const body = stripClosingParens(segment.slice(pos), openParens + countOf(segment.slice(0, pos), "("));
  if (body.length === 0) return false; // 代入だけのセグメント

  const headToken = /^[^\s<>()]*/.exec(body)![0];
  const head = headToken.slice(headToken.lastIndexOf("/") + 1);
  if (NON_EXECUTING_HEADS.has(head) || COMPOUND_HEADS.has(head)) return false;
  const bodyWithBareHead = head + body.slice(headToken.length);
  if (PACKAGE_MANAGEMENT.some((re) => re.test(bodyWithBareHead))) return false;

  if (SHELL_HEADS.has(head)) {
    const flag = /\s-l?c(?=[\s\0]|$)/.exec(body);
    const script = flag && /\0(\d+)\0/.exec(body.slice(flag.index));
    if (script && isCheckLike(quoted[Number(script[1])]!, kind)) return true;
  }

  // 剥がした前置きも照合する（`MODE=test ./run.sh` は検査らしい）。
  const keyword = CHECK_KEYWORDS[kind];
  return [segment.slice(0, pos), body].some((part) => keyword.test(part.replace(/\0\d+\0/g, "")));
}

/**
 * R6: command が「kind の検査らしい」かを文字列だけで判定する。辞書に無い runner や
 * 自作スクリプトの実行を見分けるためのもので、検査に成功した証拠には使わない。
 */
export function isCheckLike(command: string, kind: CheckKind): boolean {
  const { text, quoted } = maskQuotesAndComments(stripHeredocBodies(command));
  let openParens = 0;
  for (const segment of splitSegments(text)) {
    if (isCheckLikeSegment(segment, openParens, quoted, kind)) return true;
    openParens = Math.max(0, openParens + countOf(segment, "(") - countOf(segment, ")"));
  }
  return false;
}

/**
 * beforeSeq より前にある「kind の検査らしい未分類コマンド」を seq の昇順で返す。
 * cwd は問わない。分類済みで suppressed（`npm test || true`）のものは数えない（R7）。
 */
export function findUnrecognizedCheckCommands(events: readonly Event[], kind: CheckKind, beforeSeq: number): Event[] {
  return events
    .filter(
      (e) =>
        e.type === "command" &&
        e.command_class === undefined &&
        e.seq < beforeSeq &&
        e.redacted_input !== undefined &&
        isCheckLike(e.redacted_input, kind),
    )
    .sort((a, b) => a.seq - b.seq);
}
