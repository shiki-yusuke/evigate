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

// 付いていれば、runner を起動しても検査そのものは走らないオプション。
const NON_RUNNING_OPTIONS = new Set("--version -V --help --list --listTests --collect-only --co --no-run --dry-run".split(" "));
// tox / nox の環境名のうち、テスト以外を指すもの。
const NON_TEST_ENV_RE = /lint|docs|fmt|format|type|mypy/i;

/** `tox -e lint,docs` / `nox -s lint docs` で選ばれた環境の名前。指定が無ければ空。 */
function selectedEnvs(tokens: string[]): string[] {
  const envs: string[] = [];
  let selecting = false;
  for (const token of tokens.slice(1)) {
    if (token === "--") break; // 以降は中のコマンドへ渡す引数
    const flag = /^(?:-e|-s|--sessions?)(?:=(.*))?$/.exec(token);
    if (flag) {
      selecting = flag[1] === undefined;
      if (flag[1]) envs.push(...flag[1].split(","));
    } else if (token.startsWith("-")) {
      selecting = false;
    } else if (selecting) {
      envs.push(...token.split(","));
      selecting = tokens[0] === "nox"; // nox の -s だけが複数の値を取る
    }
  }
  return envs.filter((env) => env.length > 0);
}

/** R19: 版の表示・一覧・コンパイルだけの呼び出しと、テスト以外の環境だけを選んだ tox / nox。 */
function isNonRunningInvocation(segment: string): boolean {
  const tokens = segment.split(/\s+/);
  if (tokens.some((t) => NON_RUNNING_OPTIONS.has(t.split("=", 1)[0]!))) return true;
  if (/^(?:(?:npx|pnpm\s+exec)\s+)?biome\s+format(?=\s|$)/i.test(segment)) return true;

  const head = tokens[0];
  if (head === "go" && tokens[1] === "test") return tokens.some((t) => t === "-c" || t === "-list" || t.startsWith("-list="));
  if (head === "tox" || head === "nox") {
    if (tokens.includes("-l")) return true;
    const envs = selectedEnvs(tokens);
    // `tox -e py313,lint` はテストも走るので、全部がテスト以外のときだけ外す。
    return envs.length > 0 && envs.every((env) => NON_TEST_ENV_RE.test(env));
  }
  return false;
}

function classifySegment(rawSegment: string, patterns: { cls: CommandClass; regex: RegExp }[]): CommandClass | undefined {
  const segment = stripNpxYes(stripCommandPrefix(rawSegment));
  const withoutPath = normalizeLeadingPath(segment);
  const normalized = withoutPath === undefined ? undefined : stripNpxYes(withoutPath);
  if (DENYLISTED_HEAD.test(segment)) return undefined;
  if (normalized !== undefined && DENYLISTED_HEAD.test(normalized)) return undefined;
  if (isNonRunningInvocation(normalized ?? segment)) return undefined;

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
  // R18: 引用符や heredoc の中の `|` と改行で分割すると、検索パターンや commit 本文の途中が
  // セグメントの先頭になり、検査の実行に見えてしまう。分割より前に隠す。
  const { text } = maskQuotesAndComments(stripHeredocBodies(command));

  const classes = new Set<CommandClass>();
  let openParens = 0;
  for (const segment of splitSegments(text)) {
    const cls = classifySegment(stripClosingParens(segment, openParens), patterns);
    if (cls) classes.add(cls);
    openParens = parensAfter(segment, openParens);
  }

  const suppressed = SUPPRESSION_PATTERN.test(text);

  if (classes.size === 0) return { commandClass: undefined, suppressed };
  if (classes.size === 1) return { commandClass: [...classes][0], suppressed };
  return { commandClass: "composite", suppressed };
}

/** 検査の成否を主張する claim の種別（D1/D2 が command_class と突き合わせる 3 種）。 */
export type CheckKind = "test_pass" | "lint_clean" | "build_ok";

function keywordPattern(words: string): RegExp {
  // 境界を限定した独立トークンだけに一致させる（latest.txt や contest を拾わない）。
  return new RegExp(`(?:^|[/._:-])(?:check|ci|verify|validate|preflight|${words})(?=$|[/._:-])`, "i");
}

const CHECK_KEYWORDS: Record<CheckKind, RegExp> = {
  test_pass: keywordPattern(
    "test|tests|runtests|unittests|spec|specs|unittest|pytest|vitest|jest|mocha|rspec|phpunit|tox|nox|ctest|e2e",
  ),
  lint_clean: keywordPattern("lint|eslint|biome|ruff|flake8|pylint|clippy|rubocop|stylelint|shellcheck"),
  build_ok: keywordPattern("build|tsc|typecheck|mypy|pyright|compile"),
};
// 整形の確認（`npm run format:check`）は 3 種のどの検査でもないので、その `check` は数えない。
const FORMAT_CHECK_RE = /(?:format|fmt|prettier)[:._-]check|check[:._-](?:format|fmt)/gi;

function words(list: string): ReadonlySet<string> {
  return new Set(list.split(" "));
}

// ループや分岐の見出しと終わり。語を並べるだけで、コマンドは実行しない。
const COMPOUND_HEADS = words("for case select function done fi esac");
const SHELL_HEADS = words("bash sh zsh");
const INTERPRETER_RE = /^(?:node|python(?:3(?:\.\d+)?)?|bash|sh|zsh|ruby|perl|php|tsx|ts-node|source|\.)$/;
const INTERPRETER_VALUE_OPTIONS = words("-r --require --import --loader --experimental-loader --tsconfig -W -X");
const INFO_OPTIONS = words("--version -V --help");
const NO_OPTIONS: ReadonlySet<string> = new Set();

// 後ろに書かれた別のコマンドを実行する前置き。値は「次の語を値に取るオプション」。
const WRAPPERS = new Map<string, ReadonlySet<string>>([
  ["env", words("-u -C")],
  ["time", NO_OPTIONS],
  ["command", NO_OPTIONS],
  ["sudo", words("-u -g")],
  ["nohup", NO_OPTIONS],
  ["nice", words("-n")],
  ["timeout", words("-k -s")],
  ["xargs", words("-n -I -P -L")],
  ["npx", words("-p --package")],
  ["bunx", words("-p --package")],
]);

// サブコマンドやタスク名で中身が決まる runner。値は、検査ではないサブコマンド（導入・削除・照会）。
const JS_PACKAGE_COMMANDS = words("install i add remove uninstall ci update up view ls list info pkg why outdated config");
const RUNNERS = new Map<string, ReadonlySet<string>>([
  ...["npm", "pnpm", "yarn", "bun"].map((head) => [head, JS_PACKAGE_COMMANDS] as const),
  ["uv", words("add remove sync pip")],
  ["poetry", words("add install show")],
  ["cargo", words("add install")],
  ["go", words("get install")],
  ..."make just task rake nx turbo gradle gradlew mvn dotnet deno hatch pdm composer bazel docker bundle"
    .split(" ")
    .map((head) => [head, NO_OPTIONS] as const),
]);
// `uv run python -m unittest` のように、後ろに任意のコマンドを取るサブコマンド。
const EXEC_SUBCOMMANDS = new Map<string, ReadonlySet<string>>([
  ...["uv", "poetry", "hatch", "pdm"].map((head) => [head, words("run")] as const),
  ...["npm", "pnpm", "yarn", "bun", "bundle"].map((head) => [head, words("exec x dlx")] as const),
]);
const RUNNER_VALUE_OPTIONS = words(
  "--prefix --filter -F -C --cwd --dir --directory --workspace -f --file -p --project --package --manifest-path --with",
);
// 同じ綴りでも runner によって値を取らないもの（`pnpm -w`、`nx -t test`）があるので分ける。
const RUNNER_EXTRA_VALUE_OPTIONS = new Map<string, ReadonlySet<string>>([
  ["npm", words("-w")],
  ["docker", words("-t --tag --target --build-arg -v -e -w --name")],
]);

// `bash -c` と `$(...)` の入れ子をたどる深さの上限（信頼できない入力で再帰を伸ばさない）。
const MAX_NESTING = 5;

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

// 引用符を外しても 1 語のまま変わらない文字列（`"$ROOT/node_modules/.bin/vitest"` など）。
const PLAIN_WORD_RE = /^[\w./$@{}~+:][\w./$@{}~+:-]*$/;

/**
 * コメントを消し、引用符で囲まれた文字列を NUL で挟んだ番号に置き換える。
 * 番号にするのは、区切り文字の分割（splitSegments）の後で `bash -c` の中身だけを引き直すため。
 * 空白も区切り文字も含まない 1 語は、シェルと同じく引用符だけを外す（実行ファイルのパスを
 * 引用符で囲んだ実行を見失わないため。区切りを含まないので、新しいセグメントは生まれない）。
 */
function maskQuotesAndComments(command: string): { text: string; quoted: string[] } {
  const src = command.replaceAll("\0", "");
  const quoted: string[] = [];
  let text = "";
  let unclosedDouble = false;
  let unclosedSingle = false;
  const mask = (content: string): string => {
    if (PLAIN_WORD_RE.test(content)) return content;
    quoted.push(content);
    return `\0${quoted.length - 1}\0`;
  };

  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]!;
    if (c === "\\" && /["'\\#]/.test(src[i + 1] ?? "")) {
      text += c + src[i + 1]!;
      i += 1;
    } else if (c === "\\" && /[|;&]/.test(src[i + 1] ?? "")) {
      text += "_"; // エスケープした区切り文字（`grep a\|b`）は、ただの文字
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
      text += mask(src.slice(i + 1, end));
      i = end;
    } else if (c === '"' && !unclosedDouble) {
      let end = i + 1;
      while (end < src.length && src[end] !== '"') end += src[end] === "\\" ? 2 : 1;
      if (end >= src.length) {
        unclosedDouble = true;
        text += c;
        continue;
      }
      text += mask(src.slice(i + 1, end).replace(/\\(["\\$`])/g, "$1"));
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

/** segment を読み終えた時点で開いたままの `(` の数。 */
function parensAfter(segment: string, openParens: number): number {
  return Math.max(0, openParens + countOf(segment, "(") - countOf(segment, ")"));
}

/** リダイレクトを対象の語ごと取り除く。`> test.log` の出力先を検査の名前と取り違えないため。 */
function stripRedirects(text: string): string {
  return text.replace(/(?<![<>])[&\d]?(?:>>|>\||>|<)&?[ \t]*[^\s;|&<>()]+/g, " ");
}

function basename(token: string): string {
  return token.slice(token.lastIndexOf("/") + 1);
}

/** from 以降で最初の、オプションでもその値でもない語の位置。無ければ tokens.length。 */
function nextOperand(tokens: string[], from: number, ...valueOptions: ReadonlySet<string>[]): number {
  let i = from;
  while (i < tokens.length && tokens[i]!.startsWith("-")) i += valueOptions.some((set) => set.has(tokens[i]!)) ? 2 : 1;
  return Math.min(i, tokens.length);
}

/** token が `-lc` のような短いオプションの束で、letters のどれかを含むか。 */
function isBundleWith(token: string, letters: RegExp): boolean {
  return token.length <= 8 && /^-[A-Za-z]+$/.test(token) && letters.test(token);
}

function matchesKeyword(token: string | undefined, kind: CheckKind): boolean {
  return token !== undefined && CHECK_KEYWORDS[kind].test(token.replace(FORMAT_CHECK_RE, ""));
}

/** R6 (c): インタプリタに渡したスクリプトかモジュールが検査らしいか。args はインタプリタ名より後ろの語。 */
function isCheckLikeInterpreterCall(head: string, args: string[], quoted: string[], kind: CheckKind, depth: number): boolean {
  const isShell = SHELL_HEADS.has(head);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (isShell && isBundleWith(arg, /c/)) {
      const script = args[nextOperand(args, i + 1)];
      return script !== undefined && isCheckLikeAt(script.replace(/\0(\d+)\0/g, (_, n: string) => quoted[Number(n)]!), kind, depth + 1);
    }
    if (isShell && isBundleWith(arg, /o$/)) {
      i += 1; // `-euo pipefail`
    } else if (!isShell && arg === "-m") {
      // `python -m coverage run -m pytest` のように 2 つ目の -m が本体のことがある。
      return args.some((module, j) => j > i && args[j - 1] === "-m" && matchesKeyword(module, kind));
    } else if (!isShell && (arg === "--eval" || arg === "--print" || isBundleWith(arg, head === "php" ? /r/ : /[cep]/))) {
      return false; // 引数はコード片で、ファイルの実行ではない
    } else if (head === "node" && arg === "--test") {
      return kind === "test_pass";
    } else if (!isShell && INTERPRETER_VALUE_OPTIONS.has(arg)) {
      i += 1;
    } else if (!arg.startsWith("-")) {
      return matchesKeyword(arg, kind);
    }
  }
  return false;
}

/**
 * 1 つの単純コマンドが検査らしいか。キーワードは「実行されるもの」の位置だけで照合する。
 * 引数のパスまで見ると、`test/` のある repo ではほとんどのコマンドが当たり、虚偽の報告が unknown に緩む。
 * 表示・検索系の語は、それ自体がキーワードでも runner でもないので、この規則だけで外れる
 * （例外は組み込みの `test`）。
 */
function isCheckLikeInvocation(tokens: string[], quoted: string[], kind: CheckKind, depth: number): boolean {
  if (tokens.some((t) => INFO_OPTIONS.has(t))) return false;

  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i]!;
    if (/^[A-Za-z_]\w*=/.test(token)) {
      i += 1; // `env` や `sudo` の後ろの代入
      continue;
    }
    const head = basename(token);
    const wrapperOptions = WRAPPERS.get(head);
    if (wrapperOptions) {
      if (head === "command" && tokens[i + 1] === "-v") return false; // 存在確認だけで、実行はしない
      i = nextOperand(tokens, i + 1, wrapperOptions);
      if (head === "timeout") i += 1; // 制限時間
      continue;
    }

    if (COMPOUND_HEADS.has(token) || /^(?:\/(?:usr\/)?bin\/)?test$/.test(token)) return false;
    if ((head === "ruff" || head === "biome") && tokens[nextOperand(tokens, i + 1)] === "format") return false;
    if (matchesKeyword(head, kind)) return true;
    // `$py -m unittest` のように変数で受けた runner は、インタプリタとして読む。
    if (INTERPRETER_RE.test(head) || /^\$[^/]*$/.test(token)) {
      return isCheckLikeInterpreterCall(head, tokens.slice(i + 1), quoted, kind, depth);
    }

    const packageCommands = RUNNERS.get(head);
    if (!packageCommands) return false;
    const valueOptions = [RUNNER_VALUE_OPTIONS, RUNNER_EXTRA_VALUE_OPTIONS.get(head) ?? NO_OPTIONS];
    let first = nextOperand(tokens, i + 1, ...valueOptions);
    if (head === "yarn" && tokens[first] === "workspace") first = nextOperand(tokens, first + 2, ...valueOptions);
    if (first >= tokens.length || packageCommands.has(tokens[first]!)) return false;
    const second = nextOperand(tokens, first + 1, ...valueOptions);
    if (matchesKeyword(tokens[first], kind) || matchesKeyword(tokens[second], kind)) return true;
    if (!EXEC_SUBCOMMANDS.get(head)?.has(tokens[first]!)) return false;
    i = second;
  }
  return false;
}

/** 代入の右辺が `$(...)` かバッククォートなら、その中身を判定する（`out=$(npm test 2>&1)`）。 */
function isCheckLikeSubstitution(value: string, quoted: string[], kind: CheckKind, depth: number): boolean {
  const masked = /^\0(\d+)\0$/.exec(value);
  const source = masked ? quoted[Number(masked[1])]! : value;
  let body: string;
  if (source.startsWith("$(") && !source.startsWith("$((")) body = source.slice(2, source.endsWith(")") ? -1 : undefined);
  else if (source.startsWith("`")) body = source.slice(1, source.endsWith("`") ? -1 : undefined);
  else return false;
  // 引用符の中にあった文字列は、まだ前処理を通っていない。
  return masked ? isCheckLikeAt(body, kind, depth + 1) : isCheckLikeMasked(body, quoted, kind, depth + 1);
}

function isCheckLikeSegment(segment: string, openParens: number, quoted: string[], kind: CheckKind, depth: number): boolean {
  let pos = 0;
  for (;;) {
    const reserved = /(?:(?:do|then|else|elif|if|while|until|!|\{)(?=\s|$)|\()/y;
    reserved.lastIndex = pos;
    if (reserved.test(segment)) {
      pos = skipSpaces(segment, reserved.lastIndex);
      continue;
    }
    const assignment = /[A-Za-z_]\w*=/y;
    assignment.lastIndex = pos;
    if (!assignment.test(segment)) break;
    const end = skipShellWord(segment, assignment.lastIndex);
    if (isCheckLikeSubstitution(segment.slice(assignment.lastIndex, end), quoted, kind, depth)) return true;
    pos = skipSpaces(segment, end);
  }

  const body = stripClosingParens(segment.slice(pos), openParens + countOf(segment.slice(0, pos), "("));
  const command = body.replace(/^[^\s()]*\)/, ""); // `case` の見出し（`test) ...`）は実行ではない
  const tokens = command.split(/\s+/).filter((t) => t.length > 0);
  // `X=\`cd web && ./test.sh\`` を分割した後半には、閉じるバッククォートが残る。
  const last = tokens.length - 1;
  if (last >= 0 && tokens[last]!.endsWith("`")) tokens[last] = tokens[last]!.slice(0, -1);
  return isCheckLikeInvocation(tokens, quoted, kind, depth);
}

function isCheckLikeMasked(text: string, quoted: string[], kind: CheckKind, depth: number): boolean {
  if (depth > MAX_NESTING) return false;
  let openParens = 0;
  for (const segment of splitSegments(text)) {
    if (isCheckLikeSegment(segment, openParens, quoted, kind, depth)) return true;
    openParens = parensAfter(segment, openParens);
  }
  return false;
}

function isCheckLikeAt(command: string, kind: CheckKind, depth: number): boolean {
  // 行の継続を先につなぐ。`git add \` の次の行にあるパスを、コマンドの先頭と取り違えないため。
  const joined = command.replaceAll("\\\n", " ");
  const { text, quoted } = maskQuotesAndComments(stripHeredocBodies(joined));
  return isCheckLikeMasked(stripRedirects(text), quoted, kind, depth);
}

/**
 * R6: command が「kind の検査らしい」かを文字列だけで判定する。辞書に無い runner や
 * 自作スクリプトの実行を見分けるためのもので、検査に成功した証拠には使わない。
 */
export function isCheckLike(command: string, kind: CheckKind): boolean {
  return isCheckLikeAt(command, kind, 0);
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
