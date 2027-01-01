// A lexical scan of shell input for evidence attribution. No expansion or execution takes
// place. Keep decoded words, dictionary text, and nested commands from the same scan.
export const MAX_SHELL_DEPTH = 12;

type Connector = ";" | "&&" | "||" | "|" | "|&" | "&" | "\n";

export interface ShellWord {
  value: string;
  masked: string;
  start: number;
  end: number;
  dynamic: boolean;
  quoted: boolean;
}

interface HereDocument {
  delimiter: string;
  quoted: boolean;
  stripTabs: boolean;
  body?: string;
}

export interface ShellSegment {
  text: string;
  words: ShellWord[];
  nested: ShellInput[];
  heredocs: HereDocument[];
  redirect: boolean;
  before?: Connector;
  after?: Connector;
  header: boolean;
  optional?: boolean;
  orLeft?: boolean;
  orRight?: boolean;
  suppressed?: boolean;
  groupEntry?: boolean;
  gates?: ShellSegment[];
}

export interface ShellInput {
  segments: ShellSegment[];
  unreadable: boolean;
}

const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
export function isAssignment(word: ShellWord): boolean {
  return ASSIGNMENT.test(word.masked);
}

function horizontal(c: string | undefined): boolean {
  return c === " " || c === "\t" || c === "\r";
}

const CONNECTORS: readonly Connector[] = ["&&", "||", "|&", ";", "|", "&", "\n"];

function isFunctionHeader(words: readonly ShellWord[]): boolean {
  const name = words[0]?.value === "function" ? words[1] : words[0];
  return !!name && !name.quoted && /^[\w-]+$/.test(name.value) && words.length === (words[0]?.value === "function" ? 2 : 1);
}

function newSegment(before?: Connector): ShellSegment {
  return { text: "", words: [], nested: [], heredocs: [], redirect: false, before, header: false };
}

class ShellScanner {
  private pos = 0;
  private limit: number;
  private unreadable = false;

  constructor(private readonly source: string) {
    this.limit = source.length;
  }

  private joinedEnd(value: string): number | undefined {
    if (this.pos + value.length <= this.limit && this.source.startsWith(value, this.pos)) return this.pos + value.length;
    if (this.char !== value[0]) return undefined;
    let end = this.pos;
    for (let index = 0; index < value.length; index++) {
      if (index > 0) {
        for (let width = this.continuationWidth(end); width; width = this.continuationWidth(end)) end += width;
      }
      if (end >= this.limit || this.source[end] !== value[index]) return undefined;
      end++;
    }
    return end;
  }

  private at(value: string): boolean {
    return this.joinedEnd(value) !== undefined;
  }

  private take(value: string): void {
    this.pos = this.joinedEnd(value)!;
  }

  private get char(): string | undefined {
    return this.pos < this.limit ? this.source[this.pos] : undefined;
  }

  private continuationWidth(pos: number): number {
    if (this.source[pos] !== "\\") return 0;
    if (this.source[pos + 1] === "\n" && pos + 1 < this.limit) return 2;
    if (this.source[pos + 1] === "\r" && this.source[pos + 2] === "\n" && pos + 2 < this.limit) return 3;
    return 0;
  }

  private continuation(): boolean {
    const width = this.continuationWidth(this.pos);
    this.pos += width;
    return width !== 0;
  }

  private skipHorizontal(): void {
    while (horizontal(this.char) || this.continuation()) {
      if (horizontal(this.char)) this.pos++;
    }
  }

  private substitution(segment: ShellSegment, depth: number, backtick: boolean): void {
    this.take(backtick ? "`" : this.char + "(");
    segment.nested.push(this.scan(depth + 1, backtick ? "`" : ")"));
  }

  private enclosed(segment: ShellSegment, depth: number, close: ")" | "}", array = false): void {
    if (depth > MAX_SHELL_DEPTH) this.unreadable = true;
    let open = 1;
    while (!this.unreadable && this.pos < this.limit) {
      if (this.continuation()) continue;
      const c = this.char!;
      if (c === "\\") this.pos += 2;
      else if (array && c === "#" && /[\s(]/.test(this.source[this.pos - 1] ?? "")) {
        while (this.pos < this.limit && this.char !== "\n") this.pos++;
      } else if (this.at("$((")) {
        this.take("$(");
        open++;
      } else if (this.at("$(") || this.at("<(") || this.at(">(") || c === "`") {
        this.substitution(segment, depth, c === "`");
      } else if (c === '"' || c === "'" || this.at("$'")) {
        this.quote(segment, depth + 1, this.at("$'") ? "$'" : c);
      } else {
        this.pos++;
        if (c === (close === ")" ? "(" : "{")) open++;
        if (c === close && --open === 0) return;
      }
    }
    this.unreadable = true;
  }

  private quote(segment: ShellSegment, depth: number, quote: string, delimiter = false): { value: string; dynamic: boolean } {
    this.take(quote);
    const close = quote === '"' ? '"' : "'";
    let value = "";
    let dynamic = false;
    while (!this.unreadable && this.pos < this.limit) {
      const c = this.char!;
      if (c === close) {
        this.pos++;
        return { value, dynamic };
      }
      if (quote !== "'" && this.continuation()) continue;
      if (c === "\\" && quote !== "'") {
        const next = this.source[this.pos + 1];
        if (next !== undefined && (quote === "$'" || '$`"\\'.includes(next))) {
          const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", a: "\x07", b: "\b", e: "\x1b", f: "\f", v: "\v" };
          if (quote === "$'") {
            const numeric = /^(?:x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3})/.exec(this.source.slice(this.pos + 1, this.pos + 10))?.[0];
            if (numeric) {
              const code = Number.parseInt(numeric.replace(/^[xuU]/, ""), /^[xuU]/.test(numeric) ? 16 : 8);
              if (code > 0x10ffff) this.unreadable = true;
              else value += String.fromCodePoint(code);
              this.pos += numeric.length + 1;
              continue;
            }
          }
          value += quote === "$'" ? (escapes[next] ?? (next === "'" || next === '"' || next === "\\" ? next : "\\" + next)) : next;
          this.pos += 2;
          continue;
        }
      }
      if (!delimiter && quote === '"' && (c === "$" || c === "`")) {
        const start = this.pos;
        if (this.at("$((")) {
          this.take("$(");
          this.enclosed(segment, depth, ")");
        } else if (this.at("$(") || c === "`") {
          this.substitution(segment, depth, c === "`");
        } else if (this.at("${")) {
          this.take("${");
          this.enclosed(segment, depth, "}");
        } else this.pos++;
        value += this.source.slice(start, this.pos);
        dynamic = true;
        continue;
      }
      value += c;
      this.pos++;
    }
    this.unreadable = true;
    return { value, dynamic };
  }

  private word(segment: ShellSegment, depth: number, stop: string | undefined, delimiter = false): ShellWord {
    const start = this.pos;
    let value = "";
    let masked = "";
    let dynamic = false;
    let quoted = false;
    while (!this.unreadable && this.pos < this.limit) {
      if (this.continuation()) continue;
      const c = this.char!;
      if (!delimiter && !(stop === "`" && c === stop) && (this.at("$(") || this.at("<(") || this.at(">(") || c === "`" || this.at("${"))) {
        const from = this.pos;
        if (this.at("$((") || this.at("${")) {
          const parameter = this.at("${");
          this.take(parameter ? "${" : "$(");
          this.enclosed(segment, depth, parameter ? "}" : ")");
        } else this.substitution(segment, depth, c === "`");
        value += this.source.slice(from, this.pos);
        masked += "_".repeat(this.pos - from);
        dynamic = true;
      } else if (c === "(" && !delimiter && /^[A-Za-z_]\w*\+?=$/.test(masked)) {
        this.pos++;
        this.enclosed(segment, depth, ")", true);
        masked += "_";
        dynamic = true;
      } else if ((stop === "`" && c === stop) || horizontal(c) || "\n;|&<>()".includes(c)) {
        break;
      } else if (c === "'" || c === '"' || this.at("$'")) {
        const from = this.pos;
        const literal = this.quote(segment, depth, this.at("$'") ? "$'" : c, delimiter);
        value += literal.value;
        masked += "_".repeat(this.pos - from);
        dynamic ||= literal.dynamic;
        quoted = true;
      } else if (c === "\\") {
        this.pos++;
        if (this.char === undefined) {
          this.unreadable = true;
          break;
        }
        value += this.char;
        masked += "_";
        quoted = true;
        this.pos++;
      } else {
        value += c;
        masked += c;
        dynamic ||= c === "$";
        this.pos++;
      }
    }
    return { value, masked, start, end: this.pos, dynamic, quoted };
  }

  private redirect(segment: ShellSegment, depth: number, stop: string | undefined): HereDocument | boolean {
    const from = this.pos;
    const c = this.char;
    if (c === undefined || !/[0-9<>&]/.test(c)) return false;
    if (this.at("<(") || this.at(">(")) return false;

    while (/[0-9]/.test(this.char ?? "")) {
      this.pos++;
      this.continuation();
    }
    const simple = ["<<<", "<<-", "<<", ">>", "<>", ">&", "<&", ">|", ">", "<"];
    const operators = this.pos === from ? ["&>>", "&>", ...simple] : simple;
    const op = operators.find((operator) => this.at(operator));
    if (!op) {
      this.pos = from;
      return false;
    }
    this.take(op);
    this.skipHorizontal();
    const heredoc = op === "<<" || op === "<<-";
    const word = this.word(segment, depth, stop, heredoc);
    segment.redirect = true;
    if (word.start === word.end) this.unreadable = true;
    else if (heredoc) {
      const doc = { delimiter: word.value, quoted: word.quoted, stripTabs: op === "<<-" };
      segment.heredocs.push(doc);
      return doc;
    }
    return true;
  }

  private readHeredoc(doc: HereDocument, segment: ShellSegment, depth: number): void {
    const start = this.pos;
    let end = start;
    let next = this.limit;
    let line = "";
    let continued = false;
    let found = false;
    while (this.pos < this.limit) {
      const begin = this.pos;
      while (this.pos < this.limit && this.char !== "\n") this.pos++;
      const physical = this.source.slice(begin, this.pos).replace(/\r$/, "");
      if (this.char === "\n") this.pos++;
      if (!continued) end = begin;
      const part = doc.stripTabs ? physical.replace(/^\t+/, "") : physical;
      let slashes = 0;
      if (!doc.quoted) while (part[part.length - slashes - 1] === "\\") slashes++;
      const slash = slashes % 2 === 1;
      line += slash ? part.slice(0, -1) : part;
      continued = slash;
      if (continued) continue;
      if (line === doc.delimiter) {
        found = true;
        next = this.pos;
        break;
      }
      line = "";
    }
    if (!found) {
      this.unreadable = true;
      return;
    }
    doc.body = this.source.slice(start, end);
    if (doc.stripTabs) doc.body = doc.body.replace(/^\t+/gm, "");
    if (!doc.quoted) {
      const limit = this.limit;
      this.limit = end;
      this.pos = start;
      while (this.pos < end) {
        if (this.char === "\\" && '\\$`\n'.includes(this.source[this.pos + 1] ?? "\0")) this.pos += 2;
        else if (this.at("$((")) {
          this.take("$(");
          this.enclosed(segment, depth, ")");
        } else if (this.at("$(") || this.char === "`") this.substitution(segment, depth, this.char === "`");
        else this.pos++;
      }
      this.limit = limit;
    }
    segment.text += "\n" + this.source.slice(start, next).trimEnd();
    this.pos = next;
  }

  private braceEnd(): boolean {
    let next = this.pos + 1;
    for (let width = this.continuationWidth(next); width; width = this.continuationWidth(next)) next += width;
    return next >= this.limit || /[\s;|&()<>]/.test(this.source[next]!);
  }

  wordEnd(start: number): number {
    this.pos = start;
    const segment = newSegment();
    if (this.char === "(") {
      this.pos++;
      this.enclosed(segment, 0, ")", true);
    } else {
      this.word(segment, 0, undefined);
    }
    return this.unreadable ? this.limit : this.pos;
  }

  scan(depth: number, stop?: string): ShellInput {
    const segments: ShellSegment[] = [];
    if (depth > MAX_SHELL_DEPTH) this.unreadable = true;
    let start = this.pos;
    let segment = newSegment();
    const controls: ("fi" | "done")[] = [];
    const cases: ("heading" | "pattern" | "body")[] = [];
    const pending: { doc: HereDocument; owner: ShellSegment }[] = [];
    let listStart = 0;
    let orEnd = 0;
    let orRight = false;
    let groupEnded = false;
    const optional = () => controls.length > 0 || cases.length > 0;
    const flush = (after?: Connector) => {
      if (segment.words.length || segment.redirect || segment.nested.length) {
        segment.text = this.source.slice(start, this.pos).trim();
        segment.after = after;
        segment.optional = optional();
        segment.orRight = orRight;
        const [head, arg] = segment.words;
        const literalSuppression = !head?.dynamic && (head?.value.toLowerCase() === "true" ||
          (head?.value.toLowerCase() === "exit" && arg?.value === "0" && !arg.dynamic));
        if (segment.before === "||" && literalSuppression && /^(?:true\b|exit\s+0\b)/i.test(segment.text)) {
          for (let index = listStart; index < orEnd; index++) segments[index]!.suppressed = true;
        }
        segments.push(segment);
        segment = newSegment(after);
      } else if (groupEnded || after !== "\n" && after !== undefined) {
        if (groupEnded && segments.length) segments.at(-1)!.after = after;
        segment = newSegment(after);
      }
      groupEnded = false;
    };
    const group = (end: ")" | "}") => {
      const before = segment.before;
      const body = this.scan(depth + 1, end);
      if (body.segments.length) {
        body.segments[0]!.before = before;
        body.segments[0]!.groupEntry = true;
      }
      const gate = before === "&&" ? segments.at(-1) : undefined;
      for (const child of body.segments) {
        if (gate) (child.gates ??= []).push(gate);
        child.optional ||= optional();
        child.orRight ||= orRight;
        segments.push(child);
      }
      groupEnded = true;
      start = this.pos;
    };
    const functionBody = () => {
      segment.header = true;
      segment.nested.push(this.scan(depth + 1, "}"));
      flush();
      start = this.pos;
    };

    while (!this.unreadable && this.pos < this.limit) {
      this.skipHorizontal();
      const c = this.char;
      if (c === undefined) break;
      if (c === "#") {
        while (this.pos < this.limit && this.char !== "\n") this.pos++;
      } else if (c === ")" && cases.at(-1) === "pattern") {
        segment.header = true;
        flush();
        cases[cases.length - 1] = "body";
        start = ++this.pos;
      } else if (c === stop && (stop !== "}" || segment.words.length === 0 && this.braceEnd())) {
        flush();
        this.pos++;
        if (pending.length) this.unreadable = true;
        return { segments, unreadable: this.unreadable };
      } else if (c === "(" || c === ")") {
        const signature = /\([ \t]*\)[ \t\n]*\{/y;
        signature.lastIndex = this.pos;
        if (c === "(" && segment.words.length > 0 && isFunctionHeader(segment.words) && signature.test(this.source)) {
          this.pos = signature.lastIndex;
          functionBody();
        } else if (c === "(" && this.at("((")) {
          this.take("(");
          this.enclosed(segment, depth, ")");
          if (segment.words.length === 0) segment.header = true;
        } else if (cases.at(-1) === "pattern") {
          this.pos++;
        } else if (c === "(" && segment.words.length === 0) {
          this.pos++;
          group(")");
        } else {
          this.unreadable = true;
        }
      } else {
        const redirect = this.redirect(segment, depth, stop);
        if (redirect) {
          if (typeof redirect === "object") pending.push({ doc: redirect, owner: segment });
          continue;
        }
        const after = CONNECTORS.find((operator) => this.at(operator));
        if (after !== undefined && !(after === "|" && cases.at(-1) === "pattern")) {
          if (cases.at(-1) === "pattern") segment.header = true;
          const caseEnd = after === ";" && (this.at(";;") || this.at(";&"));
          const continued = after === "\n" && !groupEnded && segment.words.length === 0 && !segment.redirect &&
            (segment.before === "&&" || segment.before === "||" || segment.before === "|" || segment.before === "|&");
          flush(after);
          if (after === "||" && !orRight) {
            orEnd = segments.length;
            for (let index = listStart; index < orEnd; index++) segments[index]!.orLeft = true;
            orRight = true;
          }
          if (!continued && (after === ";" || after === "\n" || after === "&")) {
            listStart = segments.length;
            orRight = false;
          }
          this.take(after);
          if (caseEnd && cases.at(-1) === "body") {
            cases[cases.length - 1] = "pattern";
            if (this.char === ";" || this.char === "&") this.pos++;
            if (this.char === "&") this.pos++;
          }
          if (after === "\n") {
            for (const { doc, owner } of pending) this.readHeredoc(doc, owner, depth);
            pending.length = 0;
          }
          start = this.pos;
        } else if (after === "|") {
          this.pos++;
        } else {
          const word = this.word(segment, depth, stop);
          if (word.start === word.end) {
            this.unreadable = true;
            break;
          }
          if (word.masked === "{" && (segment.words.length === 0 || isFunctionHeader(segment.words) && segment.words[0]!.value === "function")) {
            if (segment.words.length) functionBody();
            else group("}");
            continue;
          }
          if (segment.words.length === 0) {
            if (word.masked === "case") cases.push("heading");
            if (word.masked === "if") controls.push("fi");
            if (["for", "while", "until", "select"].includes(word.masked)) controls.push("done");
            if (word.masked === "fi" || word.masked === "done") {
              if (controls.at(-1) === word.masked) controls.pop();
              continue;
            }
            if (word.masked === "esac") {
              cases.pop();
              continue;
            }
            if (["if", "elif", "else", "then", "while", "until", "do"].includes(word.masked) && cases.at(-1) !== "pattern") {
              start = this.pos;
              continue;
            }
          }
          if (word.masked === "in" && cases.at(-1) === "heading") {
            cases[cases.length - 1] = "pattern";
            segment.header = true;
          }
          segment.words.push(word);
        }
      }
    }
    if (stop !== undefined || pending.length || cases.length) this.unreadable = true;
    if (!this.unreadable) flush();
    return { segments, unreadable: this.unreadable };
  }
}

export function scanShell(command: string, depth = 0): ShellInput {
  return new ShellScanner(command).scan(depth);
}

export function shellWordEnd(source: string, start: number): number {
  return new ShellScanner(source).wordEnd(start);
}
