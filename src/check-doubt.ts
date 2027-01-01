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
const PREFIXES = new Set("env time command nohup nice exec sudo if while until ! do then else elif".split(" "));
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=\S*$/;
const SYNTAX_ONLY = /^(?:then|else|fi|do|done|esac|[{}()])$|^[\w-]+\(\)\s*\{$|^function\s+[\w-]+\s*\{$/;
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
        blank(pos, pos + 2);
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
          /(?:^|[\s;|&])[A-Za-z_][A-Za-z0-9_]*=$/.test(command.slice(start, pos))) {
        const opening = pos++;
        if (!scan(")", true)) return false;
        blank(opening, pos);
      } else if (array && /[;|&()<>]/.test(char)) {
        return false;
      } else {
        if (char === "(") ++parentheses;
        if (char === ")" && parentheses > 0) --parentheses;
        ++pos;
      }
    }
    return !closing && parentheses === 0 && heredocs.length === 0;
  }

  return scan() ? masked.join("") : undefined;
}

function delegatedIsInactive(code: string, depth: number): boolean {
  if (code.startsWith("'") && code.endsWith("'") && !code.slice(1, -1).includes("'")) code = code.slice(1, -1);
  else if (/^"[^"\\$`]*"$/.test(code)) code = code.slice(1, -1);
  return depth < MAX_DEPTH && !hasDoubt(code, depth + 1);
}

function inactiveSegment(segment: string, raw: string, depth: number): boolean {
  if (SYNTAX_ONLY.test(segment) || FOR_HEADER.test(segment) || CASE_HEADER.test(segment)) return true;
  // A bare background operator is outside main's segment boundaries.
  if (/(?<![<>&])&(?![>&])/.test(segment)) return false;

  const words = [...segment.matchAll(/"[^"]*"|'[^']*'|[^\s"']+/g)];
  const read = (index: number) => words[index]?.[0] ?? "";
  const codeAt = (index: number) => raw.slice(words[index]?.index ?? raw.length).trim();
  let index = 0;
  while (ASSIGNMENT.test(read(index))) {
    if (read(index).endsWith("=") && /^["']/.test(read(index + 1)) &&
        words[index]!.index! + read(index).length === words[index + 1]!.index) ++index;
    ++index;
  }
  if (!read(index)) return true;
  while (PREFIXES.has(read(index)) || (read(index) === "timeout" && /^\d+[smhd]?$/.test(read(index + 1)))) {
    if (read(index) === "command" && /^-[vV]$/.test(read(index + 1))) return true;
    index += read(index) === "timeout" ? 2 : 1;
    while (ASSIGNMENT.test(read(index))) ++index;
  }
  const head = read(index);
  const next = read(index + 1);
  if (!head) return false;
  if (INACTIVE_HEADS.has(head)) return true;
  if (head === "brew") return BREW_INACTIVE.has(next);
  if (head === "gh") return !!next && !next.startsWith("-") &&
    !["run", "workflow", "extension"].includes(next) && !(next === "pr" && read(index + 2) === "checks");
  if (["docker", "podman", "kubectl"].includes(head)) return CONTAINER_INACTIVE.has(next);

  if (head === "git") {
    ++index;
    while (["-C", "-c", "--no-pager"].includes(read(index))) index += read(index) === "--no-pager" ? 1 : 2;
    const subcommand = read(index);
    if (subcommand === "submodule" && read(index + 1) === "foreach") {
      return !!read(index + 2) && !read(index + 2).startsWith("-") && delegatedIsInactive(codeAt(index + 2), depth);
    }
    if (subcommand === "rebase") {
      if (/["'](?:-x|--exec)["'=]/.test(raw)) return false;
      return words.every(([word], i) => {
        if (i <= index || !/^--exec(?:=|$)|^-[^-]*x/.test(word)) return true;
        const code = /^(?:-x\s+|--exec(?:\s+|=))('[^']*'|"[^"\\$`]*"|[^\s"'\\$`]+)(?=\s|$)/.exec(codeAt(i))?.[1];
        return code !== undefined && delegatedIsInactive(code, depth);
      });
    }
    return GIT_INACTIVE.has(subcommand);
  }
  if (head === "find" || head === "fd") {
    const flag = head === "find" ? /^-(?:exec|execdir|ok|okdir)$/ : /^(?:-x|-X|--exec|--exec-batch)(?:=|$)/;
    if (/["']-(?:exec(?:dir)?|ok(?:dir)?|-exec(?:-batch)?|[xX])["'=]/.test(raw)) return false;
    const at = words.findIndex(([word], i) => i > index && flag.test(word));
    if (at === -1) return true;
    if (words.some(([word], i) => i > at && flag.test(word))) return false;
    if (head === "fd" && read(at).includes("=")) return false;
    const target = codeAt(at + 1).replace(/\s+\\[;+]\s*$/, "");
    return target.length > 0 && delegatedIsInactive(target, depth);
  }
  if (head === "xargs") return !next || (!next.startsWith("-") && delegatedIsInactive(codeAt(index + 1), depth));
  if (head === "trap") {
    const code = /^('[^']*'|"[^"\\$`]*"|-)(?:\s|$)/.exec(codeAt(index + 1))?.[1];
    return code !== undefined && (code === "-" || delegatedIsInactive(code, depth));
  }
  return false;
}

function hasCandidate(command: string, masked: string, depth: number): boolean {
  let start = 0;
  for (const part of masked.split(/(\|\||&&|;|\n|\|)/)) {
    const segment = part.trim();
    if (segment && !/^(?:\|\||&&|;|\|)$/.test(segment)) {
      if (classifyCommand(segment).commandClass) {
        // A check inside a substitution or delegate has no top-level class.
        if (depth > 0) return true;
      } else if (!inactiveSegment(segment, command.slice(start + part.length - part.trimStart().length, start + part.length), depth)) {
        return true;
      }
    }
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
