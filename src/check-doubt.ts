import { classifyCommand } from "./command-classify.js";

const MAX_LENGTH = 20_000;
const MAX_DEPTH = 3;

const INACTIVE_HEADS = new Set(`
  type hash echo printf rg grep egrep fgrep ag cat bat sed awk less more head tail ls cd pushd popd
  mkdir rmdir rm cp mv ln touch wc diff cmp chmod chown open code pwd export unset set shopt alias local
  declare typeset readonly return exit break continue wait read true false : sleep which whereis curl wget
  kill pkill pgrep ps lsof test [ [[ tree stat du df tar zip unzip gzip gunzip sort uniq tee cut tr paste
  column nl seq file basename dirname realpath readlink jq yq date printenv id whoami uname hostname
  shasum sha256sum md5 md5sum base64 xxd od pbcopy pbpaste sqlite3 psql
`.trim().split(/\s+/));
const GIT_INACTIVE = new Set(`
  status diff log show add commit push pull fetch checkout switch restore branch merge rebase stash reset
  rm mv tag remote clone init config rev-parse rev-list ls-files ls-tree ls-remote cat-file blame grep
  describe worktree cherry-pick revert clean apply am format-patch reflog shortlog merge-base symbolic-ref
  for-each-ref show-ref check-ignore update-index submodule sparse-checkout lfs notes gc archive version --version help
`.trim().split(/\s+/));
const BREW_INACTIVE = new Set(`
  install uninstall reinstall list ls info search update upgrade tap untap link unlink cleanup outdated
  deps doctor services --prefix --version
`.trim().split(/\s+/));
const CONTAINER_INACTIVE = new Set(`
  ps logs images pull stop rm rmi down inspect get describe version info login
`.trim().split(/\s+/));
const VERSION_HEADS = new Set(`
  node npm pnpm yarn bun deno python python3 pip pip3 ruby go java cargo rustc git gh docker
`.trim().split(/\s+/));
const PACKAGE_OPERATIONS: ReadonlyMap<string, string> = new Map([
  ["npm", "install i ci add remove rm uninstall update up view ls list info pkg why outdated config init create link unlink login logout whoami cache prune dedupe audit fund doctor"],
  ["pnpm", "install i add remove rm uninstall update up why list ls outdated config store link unlink init create import prune dedupe audit fetch"],
  ["yarn", "install add remove up upgrade why info list config cache link unlink init create dedupe audit set"],
  ["bun", "install i add remove rm update link unlink pm init create upgrade"],
  ["pip", "install uninstall show list freeze check download"],
  ["uv", "add remove sync pip lock venv"],
  ["poetry", "add install show lock update"],
  ["gem", "install"], ["apt", "install"], ["apt-get", "install"], ["bundle", "install"],
  ["cargo", "add new init fetch update"], ["go", "get mod"],
]);
const PREFIXES = new Set("env time command nohup nice exec sudo if while until ! do then else elif".split(" "));
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SYNTAX_ONLY = /^(?:then|else|fi|do|done|esac|[{}()])$|^[\w-]+\(\)\s*\{$|^function\s+[\w-]+\s*\{$/;
const SIMPLE_ARITHMETIC_COMPARE = /^\(\( ?[A-Za-z_][A-Za-z0-9_]* == [0-9]+ ?\)\)$/;
const FOR_HEADER = /^(?:for|select)\s+[A-Za-z_][A-Za-z0-9_]*(?:\s+in(?:\s|$)|$)/;
const CASE_HEADER = /^case\s+.+\s+in$/;
const HEREDOC_HEADER = /<<(-?)[ \t]*(?:'([\w-]+)'|"([\w-]+)"|([\w-]+))(?=[\s;<>|&)]|$)/y;

interface Heredoc {
  endWord: string;
  stripTabs: boolean;
  literal: boolean;
}

/**
 * Mask text that cannot name a command. Only this fallback uses the mask; it
 * never changes the input used by the classifier or stored as evidence.
 */
function maskForDoubt(command: string, depth: number): string | undefined {
  const masked = command.split("");
  let pos = 0;
  const blank = (start: number, end: number) => masked.fill(" ", start, end);

  function substitution(): boolean {
    if (depth + nesting >= MAX_DEPTH || command.startsWith("$((", pos)) return false;
    const start = pos;
    const closing = command[pos] === "`" ? "`" : ")";
    pos += closing === ")" ? 2 : 1;
    ++nesting;
    const foundEnd = scan(closing);
    --nesting;
    if (foundEnd) blank(start + 1, pos);
    return foundEnd;
  }

  function quote(delimiter: string, escaped: boolean): boolean {
    const start = pos++;
    while (pos < command.length) {
      const char = command[pos]!;
      if (char === delimiter) {
        blank(start + 1, pos++);
        return true;
      }
      if (char === "\\" && escaped) {
        pos += 2;
      } else if (delimiter === '"' && (char === "`" || command.startsWith("$(", pos))) {
        if (!substitution()) return false;
      } else {
        ++pos;
      }
    }
    return false;
  }

  function heredoc({ endWord, stripTabs, literal }: Heredoc): boolean {
    while (pos < command.length) {
      const start = pos;
      let end = command.indexOf("\n", start);
      if (end === -1) end = command.length;
      const line = command.slice(start, end);
      if ((stripTabs ? line.replace(/^\t+/, "") : line) === endWord) {
        blank(start, end);
        pos = Math.min(end + 1, command.length);
        return true;
      }
      if (!literal) {
        while (pos < end) {
          if (command[pos] === "\\") {
            pos += 2;
          } else if (command[pos] === "`" || command.startsWith("$(", pos)) {
            if (!substitution()) return false;
            if (pos > end) {
              end = command.indexOf("\n", pos);
              if (end === -1) end = command.length;
            }
          } else {
            ++pos;
          }
        }
      }
      blank(start, end);
      pos = end + 1;
    }
    return false;
  }

  let nesting = 0;
  function scan(closing?: string, array = false): boolean {
    const start = pos;
    let groupStart = start;
    while (/\s/.test(command[groupStart] ?? "")) ++groupStart;
    let parentheses = 0;
    const heredocs: Heredoc[] = [];
    while (pos < command.length) {
      const char = command[pos]!;
      if (char === closing && parentheses === 0) {
        const possibleCheck = !array &&
          hasCandidate(command.slice(start, pos), masked.slice(start, pos).join(""), depth + nesting);
        ++pos;
        return !possibleCheck && heredocs.length === 0;
      }
      if (char === "\\") {
        if (pos + 1 === command.length) return false;
        // Keep an opaque marker in the same word without exposing escaped separators.
        masked[pos + 1] = "\\";
        pos += 2;
      } else if (char === "'" || char === '"') {
        if (!quote(char, char === '"' || command[pos - 1] === "$")) return false;
      } else if (char === "`" || command.startsWith("$(", pos) ||
          command.startsWith("<(", pos) || command.startsWith(">(", pos)) {
        if (!substitution()) return false;
      } else if (char === "#" && (pos === start || /[\s;|&()]/.test(command[pos - 1]!))) {
        const end = command.indexOf("\n", pos);
        blank(pos, end < 0 ? command.length : end);
        pos = end < 0 ? command.length : end;
      } else if (command.startsWith("<<<", pos)) {
        pos += 3;
      } else if (command.startsWith("<<", pos)) {
        HEREDOC_HEADER.lastIndex = pos;
        const header = HEREDOC_HEADER.exec(command);
        if (!header) return false;
        heredocs.push({ endWord: (header[2] ?? header[3] ?? header[4])!, stripTabs: header[1] === "-", literal: !header[4] });
        pos = HEREDOC_HEADER.lastIndex;
      } else if (char === "\n" && heredocs.length) {
        ++pos;
        if (!heredocs.every(heredoc)) return false;
        heredocs.length = 0;
      } else if (char === "(" && command[pos - 1] === "=" && !array &&
          endsInAssignment(command, start, pos - 1)) {
        const opening = pos++;
        if (!scan(")", true)) return false;
        blank(opening, pos);
      } else if (array && /[;|&()<>]/.test(char)) {
        return false;
      } else {
        if (char === "(") ++parentheses;
        if (char === ")" && parentheses > 0 && --parentheses === 0 &&
            masked[groupStart] === "(" && command[groupStart + 1] !== "(") {
          masked[groupStart] = masked[pos] = " ";
        }
        ++pos;
      }
    }
    return !closing && parentheses === 0 && heredocs.length === 0;
  }

  return scan() ? masked.join("") : undefined;
}

function endsInAssignment(command: string, start: number, equals: number): boolean {
  let name = equals;
  while (name > start && /[A-Za-z0-9_]/.test(command[name - 1]!)) --name;
  return /[A-Za-z_]/.test(command[name]!) && (name === start || /[\s;|&]/.test(command[name - 1]!));
}

function delegatedIsInactive(code: string, depth: number): boolean {
  if (code.startsWith("'") && code.endsWith("'") && !code.slice(1, -1).includes("'")) code = code.slice(1, -1);
  else if (/^"[^"\\$`]*"$/.test(code)) code = code.slice(1, -1);
  return depth < MAX_DEPTH && !hasDoubt(code, depth + 1);
}

function inactiveSegment(segment: string, masked: string, raw: string, depth: number): boolean {
  const words: { text: string; start: number }[] = [];
  // Keep source offsets for delegated commands and quoted or escaped flags.
  for (const fragment of masked.matchAll(/"[^"]*"|'[^']*'|[^\s"']+/g)) {
    const prior = words.at(-1);
    if (prior && prior.start + prior.text.length === fragment.index) prior.text += fragment[0];
    else words.push({ text: fragment[0], start: fragment.index });
  }
  if (words.length === 2) {
    const option = words[1]!.text;
    if (option === "--version" ||
        (VERSION_HEADS.has(words[0]!.text) && ["-v", "-V", "version"].includes(option))) return true;
  }
  // A check inside a substitution or delegate has no top-level class.
  if (classifyCommand(segment).commandClass) return depth === 0;
  if (SYNTAX_ONLY.test(segment) || SIMPLE_ARITHMETIC_COMPARE.test(segment) ||
      FOR_HEADER.test(segment) || CASE_HEADER.test(segment)) return true;
  // A bare background operator is outside main's segment boundaries.
  if (/(?<![<>&])&(?![>&])/.test(segment)) return false;

  const last = words.at(-1);
  if (last) last.text = last.text.replace(/^([a-z][\w-]*)>>?[\w./-]+$/, "$1");
  const read = (index: number) => words[index]?.text ?? "";
  const codeAt = (index: number) => raw.slice(words[index]?.start ?? raw.length).trim();
  let index = 0;
  while (ASSIGNMENT.test(read(index))) ++index;
  if (!read(index)) return true;
  while (PREFIXES.has(read(index)) || (read(index) === "timeout" && /^\d+[smhd]?$/.test(read(index + 1)))) {
    const prefix = read(index);
    if (prefix === "command" && /^-[vV]$/.test(read(index + 1))) return true;
    index += prefix === "timeout" ? 2 : 1;
    while (ASSIGNMENT.test(read(index))) ++index;
    if (prefix === "env" && !read(index)) return true;
  }
  const head = read(index);
  const next = read(index + 1);
  if (!head) return false;
  if (INACTIVE_HEADS.has(head)) return true;
  const pythonPip = (head === "python" || head === "python3") && next === "-m" && read(index + 2) === "pip";
  const manager = pythonPip || head === "pip3" ? "pip" : head === "pdm" ? "poetry" : head;
  let operation = pythonPip ? read(index + 3) : next;
  if ((head === "npm" || head === "pnpm" || head === "yarn") && next === "--prefix" && read(index + 2)) {
    operation = read(index + 3);
  }
  const operations = PACKAGE_OPERATIONS.get(manager);
  if (operations && operation && operations.split(" ").includes(operation)) return true;
  if (head === "yarn" && !next) return true;
  if (head === "cargo" && next === "install") {
    return words.slice(index + 2).every(({ text }) => !/^--path(?:=|$)|["'\\$`]/.test(text));
  }
  if (head === "go" && next === "install") {
    const targets = words.slice(index + 2);
    return targets.length > 0 && targets.every(({ text }) => /^\w[\w./-]*@\w[\w.+-]*$/.test(text));
  }
  if (head === "brew") return BREW_INACTIVE.has(next);
  if (head === "gh") return /^\w[\w-]*$/.test(next) &&
    !["run", "workflow", "extension"].includes(next) &&
    (next !== "pr" || (/^\w[\w-]*$/.test(read(index + 2)) && read(index + 2) !== "checks"));
  if (["docker", "podman", "kubectl"].includes(head)) return CONTAINER_INACTIVE.has(next);

  if (head === "git") {
    ++index;
    while (["-C", "-c", "--no-pager"].includes(read(index))) index += read(index) === "--no-pager" ? 1 : 2;
    const subcommand = read(index);
    if (subcommand === "submodule") {
      const action = read(index + 1);
      if (action === "foreach") {
        return !!read(index + 2) && !read(index + 2).startsWith("-") && delegatedIsInactive(codeAt(index + 2), depth);
      }
      return !action || /^[a-z][a-z-]*$/.test(action);
    }
    if (subcommand === "rebase") {
      for (let i = index + 1; i < words.length; ++i) {
        const word = read(i);
        if (!/^--exec(?:=|$)|^-[^-]*x/.test(word)) {
          if (/^(?:-.*)?["'\\$`]/.test(word)) return false;
          continue;
        }
        const code = /^(?:-x\s+|--exec(?:\s+|=))('[^']*'|"[^"\\$`]*"|[^\s"'\\$`]+)(?=\s|$)/.exec(codeAt(i))?.[1];
        if (code === undefined || !delegatedIsInactive(code, depth)) return false;
        if (word === "-x" || word === "--exec") ++i;
      }
      return true;
    }
    return GIT_INACTIVE.has(subcommand);
  }
  if (head === "find" || head === "fd") {
    const flag = head === "find" ? /^-(?:exec|execdir|ok|okdir)$/ : /^(?:-x|-X|--exec|--exec-batch)(?:=|$)/;
    if (words.slice(index + 1).some(({ text, start }) => {
      const source = raw.slice(start, start + text.length);
      return (/["'\\]/.test(source) && flag.test(source.replace(/\\\n|["'\\]/g, ""))) ||
        /[$`]/.test(text) || /"[^"]*[$`]/.test(source);
    })) return false;
    const at = words.findIndex(({ text }, i) => i > index && flag.test(text));
    if (at === -1) return true;
    if (words.some(({ text }, i) => i > at && flag.test(text))) return false;
    if (head === "fd" && read(at).includes("=")) return false;
    let target = codeAt(at + 1);
    if ((target.endsWith("\\;") || target.endsWith("\\+")) && /\s/.test(target.at(-3) ?? "")) {
      target = target.slice(0, -2).trimEnd();
    }
    return target.length > 0 && delegatedIsInactive(target, depth);
  }
  if (head === "xargs") {
    ++index;
    while (/^(?:-0|--null|-r|--no-run-if-empty)$/.test(read(index))) ++index;
    if (read(index) === "--") ++index;
    return !read(index) || (!read(index).startsWith("-") && delegatedIsInactive(codeAt(index), depth));
  }
  if (head === "trap") {
    const code = /^('[^']*'|"[^"\\$`]*"|-)(?:\s|$)/.exec(codeAt(index + 1))?.[1];
    return code !== undefined && (code === "-" || delegatedIsInactive(code, depth));
  }
  return false;
}

function hasCandidate(command: string, masked: string, depth: number): boolean {
  let start = 0;
  for (const part of masked.split(/(\|\||&&|;|\n|\|)/)) {
    const untrimmedStart = part.trimStart();
    const maskedSegment = untrimmedStart.trimEnd();
    const segment = maskedSegment.replace(/[^\S\n]+/g, " ");
    if (segment && !/^(?:\|\||&&|;|\|)$/.test(segment) && !inactiveSegment(segment, maskedSegment,
      command.slice(start + part.length - untrimmedStart.length, start + part.length).trimEnd(), depth)) return true;
    start += part.length;
  }
  return false;
}

function hasDoubt(command: string, depth: number): boolean {
  if (command.length > MAX_LENGTH || command.includes("[REDACTED")) return true;
  if (/^[()]$/.test(command.trim())) return false;
  const masked = maskForDoubt(command, depth);
  return masked === undefined || hasCandidate(command, masked, depth);
}

export function mayHaveRunCheck(command: string): boolean {
  return hasDoubt(command, 0);
}
