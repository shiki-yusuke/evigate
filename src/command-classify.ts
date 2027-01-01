import { crudeClasses } from "./crude-command-classify.js";
import type { CommandClass } from "./schema.js";
import { DEFAULT_FIXTURE_PATH, DENYLISTED_HEAD, ensurePatterns } from "./command-patterns.js";
import { MAX_SHELL_DEPTH, isAssignment, scanShell, type ShellInput, type ShellSegment, type ShellWord } from "./shell-command.js";

export interface ClassifyResult {
  commandClass: CommandClass | undefined;
  suppressed: boolean;
}

const SUPPRESSION_PATTERN = /\|\|\s*(true\b|exit\s+0\b)/i;

export type CheckKind = "test_pass" | "lint_clean" | "build_ok";
export const CHECK_CLASS: Record<CheckKind, CommandClass> = {
  test_pass: "test",
  lint_clean: "lint",
  build_ok: "build",
};

const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));
const CLASS_PREFIXES = words("env time command");
const CHECK_PREFIXES = words("env time command nohup nice exec sudo timeout if while until ! do then else elif {");
const SYNTAX_ONLY = words("then else fi do done esac { } ( )");
const HEADINGS = words("for case select function");
const NON_RUNNING_OPTIONS = words("--version --help --list --listTests --list-tests --collect-only --co --no-run --dry-run --showConfig --show-config --print-config --show-settings --show-files --fixtures --markers --setup-plan --install-types --notest");
const RUNNERS = words("vitest jest pytest unittest mocha playwright make just tox nox rspec phpunit dotnet mvn gradle gradlew swift mix go cargo node deno ctest eslint biome ruff flake8 pylint golangci-lint rubocop shellcheck tsc vite mypy pyright preflight");
const LINT_ENVS = words("lint fmt format style flake8 ruff pylint black isort");
const TYPE_ENVS = words("type types typing typecheck mypy pyright");
const DOC_ENVS = words("docs doc");

function basename(value: string): string {
  return value.slice(value.lastIndexOf("/") + 1);
}

function prefixEnd(input: readonly ShellWord[], check: boolean): number {
  const prefixes = check ? CHECK_PREFIXES : CLASS_PREFIXES;
  let i = 0;
  while (i < input.length) {
    const word = input[i]!;
    if (isAssignment(word)) {
      i++;
      continue;
    }
    if (word.dynamic || !prefixes.has(word.value)) break;
    if (word.value === "command" && /^-[vV]$/.test(input[i + 1]?.value ?? "")) break;
    i++;
    if (!check) continue;
    if (word.value === "timeout" && /^\d[\d.]*[smhd]?$/.test(input[i]?.value ?? "")) i++;
    // Options on these wrappers have known meanings. Leave unknown forms opaque.
    if (word.value === "env") {
      while (i < input.length) {
        const option = input[i]!.value;
        if (option === "-i" || option === "--ignore-environment" || option.startsWith("--unset=")) i++;
        else if (option === "-u" || option === "--unset") i += 2;
        else break;
      }
    }
    if (word.value === "time" && input[i]?.value === "-p") i++;
    if (word.value === "sudo") {
      while (i < input.length) {
        const option = input[i]!.value;
        if (option === "-n" || option === "--non-interactive") i++;
        else if (option === "-u" || option === "-g") i += 2;
        else break;
      }
    }
    if (word.value === "nice" && input[i]?.value === "-n" && input[i + 1]) i += 2;
  }
  return i;
}

function optionName(word: string): string {
  const equal = word.indexOf("=");
  return equal === -1 ? word : word.slice(0, equal);
}

function optionIndex(input: readonly string[], withValue: ReadonlySet<string>, start = 0): number {
  let i = start;
  while (i < input.length && input[i]!.startsWith("-")) {
    const token = input[i++]!;
    if (token === "--") break;
    if (withValue.has(token)) i++;
  }
  return i;
}

const PACKAGE_MANAGER_OPTIONS = words("--prefix --filter -F -w --workspace --workspace-concurrency --cwd -C");
const MAVEN_OPTIONS = words("-pl --projects -f --file -P --activate-profiles -s --settings -gs --global-settings -t --toolchains -T --threads -rf --resume-from -l --log-file -gt --global-toolchains -b --builder -emp --encrypt-master-password -ep --encrypt-password");
const TOX_OPTIONS = words("-c --conf -e --env --workdir --root --result-json --override -x");
const HELP_OPTIONS = words("--help -h --version");

function shortFlags(arg: string): boolean {
  return /^-[A-Za-z]+$/.test(arg);
}

const RUN_WRAPPER_OPTIONS = words("--python -p --group --with --project --directory --package");

function runnerIndex(input: readonly string[]): number | undefined {
  const head = input[0];
  if (head === "npx" || head === "bunx" || head === "uvx") return optionIndex(input, RUN_WRAPPER_OPTIONS, 1);
  if ((head === "pnpm" && ["exec", "dlx"].includes(input[1] ?? "")) || (head === "yarn" && input[1] === "dlx") || (head === "bundle" && input[1] === "exec")) {
    return optionIndex(input, RUN_WRAPPER_OPTIONS, 2);
  }
  if (["uv", "poetry", "pdm", "pipenv"].includes(head ?? "") && input[1] === "run") {
    return optionIndex(input, RUN_WRAPPER_OPTIONS, 2);
  }
  return undefined;
}

function isPython(head: string | undefined): boolean {
  return /^python(?:3|3\.\d+|)$/.test(head ?? "");
}

interface Invocation {
  stops: boolean;
  ambiguous: boolean;
  blocked?: CommandClass;
  environments?: Set<CommandClass>;
}

function environmentClasses(head: string, args: readonly string[]): { classes: Set<CommandClass>; hasName: boolean } | undefined {
  const classes = new Set<CommandClass>();
  let selecting = false;
  let explicit = false;
  let hasName = false;
  for (const arg of args) {
    if (arg === "--") break;
    const match = head === "tox"
      ? /^(?:-e=?|--env=)(.*)$/.exec(arg)
      : /^(?:-s=?|--sessions?=)(.*)$/.exec(arg);
    let selected: string | undefined;
    if (match || (head === "tox" ? arg === "--env" : /^--sessions?$/.test(arg))) {
      explicit = true;
      selected = match?.[1];
      selecting = !selected || head === "nox";
    } else if (arg.startsWith("-")) {
      selecting = false;
    } else if (selecting) {
      selected = arg;
      selecting = head === "nox";
    }
    if (!selected) continue;
    for (const value of selected.split(",")) {
      const env = value.trim().toLowerCase();
      if (!env) continue;
      hasName = true;
      if (LINT_ENVS.has(env)) classes.add("lint");
      else if (TYPE_ENVS.has(env)) classes.add("build");
      else if (!DOC_ENVS.has(env)) classes.add("test");
    }
  }
  return explicit ? { classes, hasName } : undefined;
}

function inspectInvocation(input: ShellWord[], dictionaryClass: CommandClass | undefined): Invocation {
  const values = input.map((word) => word.value);
  values[0] = basename(values[0] ?? "");
  const delegated = runnerIndex(values);
  const headIsPackage = ["npm", "pnpm", "yarn", "bun"].includes(values[0]!);
  if (delegated === undefined && headIsPackage) {
    const separator = values.indexOf("--", 1);
    const before = values.slice(1, separator < 0 ? values.length : separator);
    const ambiguous = (dictionaryClass !== undefined && before.some((arg) => {
      const flag = optionName(arg);
      return HELP_OPTIONS.has(flag) || (values[0] === "yarn" && flag !== "--dry-run" && NON_RUNNING_OPTIONS.has(flag));
    })) || (separator >= 0 && values.slice(separator + 1).some((arg) => NON_RUNNING_OPTIONS.has(optionName(arg))));
    return { stops: false, ambiguous };
  }

  let index = delegated ?? 0;
  let head = basename(values[index] ?? "").split("@", 1)[0]!;
  if (isPython(head) && values[index + 1] === "-m") {
    index += 2;
    head = values[index] ?? "";
  }
  if (/^pytest-\d/.test(head)) head = "pytest";
  const args = values.slice(index + 1);
  const end = args.indexOf("--");
  const options = end < 0 ? args : args.slice(0, end);
  const flags = new Set(options.map(optionName));
  const sub = args[0];
  const runner = RUNNERS.has(head) || (delegated === undefined && dictionaryClass !== undefined);
  const stops = runner && (
    [...NON_RUNNING_OPTIONS].some((option) => flags.has(option)) ||
    flags.has("-h") ||
    (flags.has("-V") && head !== "ctest" && head !== "mvn") ||
    (head === "node" && flags.has("-v")) ||
    ((head === "tox" || head === "nox") && flags.has("-l")) ||
    (head === "tox" && ["config", "list", "l"].includes(options[optionIndex(options, TOX_OPTIONS)] ?? "")) ||
    (head === "nox" && flags.has("--list-sessions")) ||
    (head === "go" && ((sub === "test" && (flags.has("-c") || flags.has("-list"))) || (["test", "vet", "build"].includes(sub ?? "") && flags.has("-n")))) ||
    (["gradle", "gradlew"].includes(head) && flags.has("-m")) ||
    (head === "vitest" && sub === "list") ||
    (head === "biome" && ["format", "version", "migrate", "init", "explain", "rage"].includes(sub ?? "")) ||
    (head === "make" && (["--just-print", "--recon", "--question"].some((flag) => flags.has(flag)) || [...flags].some((flag) => shortFlags(flag) && /[nq]/.test(flag))))
  );

  const skipTests = options.findLast((arg) => optionName(arg) === "-DskipTests");
  const skipTestPhase = options.findLast((arg) => optionName(arg) === "-Dmaven.test.skip");
  const skipMavenTest = head === "mvn" && (
    skipTests === "-DskipTests" || skipTests === "-DskipTests=true" || skipTestPhase === "-Dmaven.test.skip=true"
  );
  const environmentRunner = head === "tox" || head === "nox";
  const dynamicSelection = environmentRunner && input.slice(index + 1, index + options.length + 1).some((word) => word.dynamic);
  const selection = !stops && environmentRunner && !dynamicSelection ? environmentClasses(head, args) : undefined;
  const ambiguous = !stops && (
    dynamicSelection || selection?.hasName === false ||
    (head === "biome" && !["check", "ci", "lint"].includes(sub ?? "")) ||
    (runner && end !== -1 && args.slice(end + 1).some((arg) => NON_RUNNING_OPTIONS.has(optionName(arg))))
  );
  return { stops, ambiguous, blocked: skipMavenTest ? "test" : undefined, environments: selection?.hasName ? selection.classes : undefined };
}

interface SegmentMatch {
  commandClass?: CommandClass;
  operands: ShellWord[];
  invocation: Invocation;
}

function matchSegment(segment: ShellSegment, patterns: ReturnType<typeof ensurePatterns>): SegmentMatch {
  const index = prefixEnd(segment.words, false);
  const input = segment.words.slice(index);
  const defaultMatch: SegmentMatch = { operands: [], invocation: { stops: false, ambiguous: false } };
  if (!input[0] || segment.header || HEADINGS.has(input[0].masked)) return defaultMatch;
  const head = input[0].value;
  const base = basename(head);
  let commandClass: CommandClass | undefined;
  let operands: ShellWord[] = [];

  // Only the executable word is decoded for dictionary matching.
  const args = input.slice(1);
  if (base === "mvn") {
    const skip = optionIndex(args.map((word) => word.value), MAVEN_OPTIONS);
    if (skip) args.splice(0, skip);
  }
  if (base === "npx") {
    let skip = 0;
    while (args[skip]?.masked === "--yes" || args[skip]?.masked === "-y") skip++;
    if (skip) args.splice(0, skip);
  }
  const safeHead = !/\s/.test(base) && (!input[0].dynamic || /^\$(?:\w+|\{\w+\})\/[\w./@-]+$/.test(head));
  if (safeHead && base && !DENYLISTED_HEAD.test(base)) {
    const suffix = args.length ? " " + args.map((word) => word.masked).join(" ") : "";
    const original = /\s/.test(head) ? base : head;
    const patternText = original + suffix;
    const withoutPath = base + suffix;
    for (const { cls, regex } of patterns) {
      const match = regex.exec(patternText) ?? (withoutPath === patternText ? null : regex.exec(withoutPath));
      const headLength = match?.input === patternText ? original.length : base.length;
      if (!match) continue;
      // The original dictionary uses a word boundary for some executable names.
      if (match[0].length < headLength && (input[0].quoted || input.some((word) => word.dynamic))) continue;
      commandClass = cls;
      let offset = headLength;
      operands = args.filter((word) => {
        offset++;
        const afterMatch = offset >= match[0].length || (offset < match[0].length && offset + word.masked.length > match[0].length);
        offset += word.masked.length;
        return afterMatch;
      });
      break;
    }
  }
  const invocation = inspectInvocation(input, commandClass);
  if (invocation.stops || invocation.ambiguous || (invocation.blocked !== undefined && invocation.blocked === commandClass)) commandClass = undefined;
  if (invocation.environments && !invocation.environments.has("test") && commandClass === "test") commandClass = undefined;
  return { commandClass, operands, invocation };
}

export interface CommandSegmentClass {
  text: string;
  commandClass: CommandClass | undefined;
  explicitComposite: boolean;
  executionCertain: boolean;
}

const FAILURE_PREFIXES = words("cd pushd popd export set source . echo printf true :");
const SCOPE_PREFIXES = words("cd pushd export");

function isSuppression(segment: ShellSegment): boolean {
  if (segment.before !== "||" || segment.groupEntry) return false;
  const [word, arg] = segment.words;
  if (!word || word.dynamic) return false;
  const head = word.value.toLowerCase();
  return head === "true" || (head === "exit" && arg?.value === "0" && !arg.dynamic);
}

interface EvidenceSegment extends CommandSegmentClass {
  successCertain: boolean;
  failureCertain: boolean;
  suppressed: boolean;
  andListStart: number;
  changesScope: boolean;
  groupEntry: boolean;
}

function classifySegments(input: ShellInput, patterns: ReturnType<typeof ensurePatterns>, failed: boolean): EvidenceSegment[] {
  const safeChain = new Map<ShellSegment, boolean>();
  const scopeStarts = new Map<ShellSegment, number>();
  let andListStart = 0;
  let pipeTail = true;
  const tail = input.segments.length - 1;
  const result: EvidenceSegment[] = [];
  for (const [index, segment] of input.segments.entries()) {
    const previous = input.segments[index - 1];
    const prerequisites = (segment.before !== "&&" || !previous || safeChain.get(previous) === true) &&
      (segment.gates?.every((gate) => safeChain.get(gate) === true) ?? true);
    const head = segment.words.find((word) => !isAssignment(word))?.value;
    const assignment = segment.words.length > 0 && head === undefined;
    const safe = (assignment || FAILURE_PREFIXES.has(head ?? "") ||
      (head === "mkdir" && segment.words[1]?.value === "-p")) && segment.nested.length === 0;
    safeChain.set(segment, prerequisites && safe);
    if (segment.before !== "&&") andListStart = index;
    let scopeStart = andListStart;
    for (const gate of segment.gates ?? []) scopeStart = Math.min(scopeStart, scopeStarts.get(gate) ?? index);
    scopeStarts.set(segment, scopeStart);
    const { commandClass } = matchSegment(segment, patterns);
    const executionCertain = !segment.optional && !segment.orRight && (!failed || prerequisites);
    result.push({ text: segment.text, commandClass, explicitComposite: commandClass === "composite", executionCertain,
      successCertain: executionCertain && !segment.orLeft,
      failureCertain: !input.unreadable && executionCertain && !segment.orLeft,
      suppressed: segment.suppressed === true,
      andListStart: scopeStart, changesScope: assignment || SCOPE_PREFIXES.has(segment.words[0]?.value ?? ""), groupEntry: segment.groupEntry === true });
  }
  for (let index = tail; index >= 0; index--) {
    if (index !== tail) pipeTail &&= ["|", "|&"].includes(input.segments[index + 1]!.before ?? "");
    result[index]!.failureCertain &&= pipeTail;
  }
  return result;
}

export function analyzeCommand(command: string, failed: boolean) {
  const input = scanShell(command);
  const segments = classifySegments(input, ensurePatterns(DEFAULT_FIXTURE_PATH), failed);
  return { segments, hasSuppression: input.segments.some(isSuppression), unreadable: input.unreadable };
}

export function classifyCommandClasses(command: string, failed = false): CommandSegmentClass[] {
  return analyzeCommand(command, failed).segments.map(({ text, commandClass, explicitComposite, executionCertain }) =>
    ({ text, commandClass, explicitComposite, executionCertain }));
}

/** fixturePath can be supplied by callers using a custom classification dictionary. */
export function classifyCommand(command: string, fixturePath = DEFAULT_FIXTURE_PATH): ClassifyResult {
  const input = scanShell(command);
  const classes = new Set(classifySegments(input, ensurePatterns(fixturePath), false).map((segment) => segment.commandClass));
  classes.delete(undefined);
  return {
    commandClass: classes.size > 1 ? "composite" : classes.values().next().value,
    suppressed: input.segments.some(isSuppression) || (input.unreadable && SUPPRESSION_PATTERN.test(command)),
  };
}

const INACTIVE = words("type hash echo printf rg grep egrep fgrep ag cat bat less more head tail ls cd pushd popd mkdir rmdir rm cp mv ln touch wc diff cmp chmod chown open code pwd export unset set shopt alias local declare typeset readonly return exit break continue wait read true false : sleep which whereis curl wget kill pkill pgrep ps lsof test [ [[ tree stat du df tar zip unzip gzip gunzip sort uniq tee cut tr paste column nl seq file basename dirname realpath readlink jq yq date printenv id whoami uname hostname shasum sha256sum md5 md5sum base64 xxd od pbcopy pbpaste sqlite3 psql");
const GIT_INACTIVE = words("status diff log show add commit push pull fetch checkout switch restore branch merge rebase stash reset rm mv tag remote clone init config rev-parse rev-list ls-files ls-tree ls-remote cat-file blame grep describe worktree cherry-pick revert clean apply am format-patch reflog shortlog merge-base symbolic-ref for-each-ref show-ref check-ignore update-index submodule sparse-checkout lfs notes gc archive version --version help");
const BREW_INACTIVE = words("install uninstall reinstall list ls info search update upgrade tap untap link unlink cleanup outdated deps doctor services --prefix --version");
const CONTAINER_INACTIVE = words("ps logs images pull stop rm rmi down inspect get describe version info login");
const PACKAGE_INACTIVE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["npm", words("install i ci add remove rm uninstall update up view ls list info pkg why outdated config init create link unlink login logout whoami cache prune dedupe audit fund doctor")],
  ["pnpm", words("install i add remove rm uninstall update up why list ls outdated config store link unlink init create import prune dedupe audit fetch")],
  ["yarn", words(" install add remove up upgrade why info list config cache link unlink init create dedupe audit set")],
  ["bun", words("install i add remove rm update link unlink pm init create upgrade")],
  ["pip", words("install uninstall show list freeze check download")],
  ["uv", words("add remove sync pip lock venv")],
  ["poetry", words("add install show lock update")],
  ["pdm", words("add install show lock update")],
  ["gem", words("install")],
  ["apt", words("install")],
  ["apt-get", words("install")],
  ["bundle", words("install")],
  ["cargo", words("add new init fetch update")],
  ["go", words("get mod")],
]);

const KEYWORDS = {
  common: words("check ci verify validate preflight"),
  test_pass: words("test tests runtests unittests spec specs unittest pytest vitest jest mocha rspec phpunit tox nox ctest e2e playwright cypress"),
  lint_clean: words("lint eslint biome ruff flake8 pylint clippy rubocop stylelint shellcheck vet"),
  build_ok: words("build tsc typecheck mypy pyright compile"),
};
function isKeyword(value: string, kind: CheckKind): boolean {
  const token = value.toLowerCase();
  return KEYWORDS.common.has(token) || KEYWORDS[kind].has(token);
}

const GIT_OPTIONS = words("-C -c");
function gitSubcommandIndex(input: readonly string[]): number {
  let index = 1;
  while (input[index] === "--no-pager" || GIT_OPTIONS.has(input[index] ?? "")) index += input[index] === "--no-pager" ? 1 : 2;
  return index;
}
function gitSubcommand(input: readonly string[]): string | undefined {
  return input[gitSubcommandIndex(input)];
}

interface DelegatedCode {
  code?: string;
  dynamic?: boolean;
  /** Only these invocations can be marked inactive based entirely on the delegate. */
  transparent: boolean;
}

function codeArgument(word: ShellWord | undefined, transparent: boolean): DelegatedCode {
  return { code: word?.value, dynamic: word?.dynamic, transparent };
}

function shellWord(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function delegatedArgv(input: ShellWord[], transparent: boolean): DelegatedCode {
  if (!input.length || input[0]!.dynamic) return { transparent };
  // Preserve boundaries when passing a known argv to another scanner. An expanded
  // argv can identify a possible rerun but is insufficient to establish inactivity.
  const code = input.map((word) => /^[\w./:=@%+,\[\]-]+$/.test(word.value) ? word.value : shellWord(word.value)).join(" ");
  return { code, dynamic: input.some((word) => word.dynamic), transparent };
}

const NO_VALUE_OPTIONS = new Set<string>();
const FIND_EXEC = words("-exec -execdir -ok -okdir");
const FD_EXEC = words("-x -X --exec --exec-batch");
const XARGS_VALUES = words("-a --arg-file -d --delimiter -E -e --eof -I -L --max-lines -n --max-args -P --max-procs -s --max-chars");
const SHELLS = words("bash sh zsh");
const SHELL_VALUES = words("-o +o -O +O --rcfile --init-file");
const SSH_VALUES = words("-B -b -c -D -E -e -F -I -i -J -L -l -m -O -o -P -p -Q -R -S -W -w");
const EXEC_VALUES = words("-e --env --env-file -u --user -w --workdir -c --container -n --namespace --context -H --host --kubeconfig --config");

function heredocCode(segment: ShellSegment): DelegatedCode {
  const doc = segment.heredocs.at(-1);
  return { code: doc?.body, dynamic: doc?.quoted === false && /[$`]/.test(doc.body ?? ""), transparent: true };
}

function delegatedCode(segment: ShellSegment, previous: ShellSegment | undefined, input: ShellWord[]): DelegatedCode | undefined {
  const argv = input.map((word) => word.value);
  const head = basename(argv[0] ?? "");
  if (SHELLS.has(head)) {
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i]!;
      if (shortFlags(arg) && arg.includes("c")) return codeArgument(input[i + 1], true);
      if (SHELL_VALUES.has(arg) || /^-[a-zA-Z]*[oO]$/.test(arg)) i++;
      else if (arg === "--" || !arg.startsWith("-")) return { transparent: true };
    }
    if (segment.heredocs.length) return heredocCode(segment);
    if (segment.redirect) return { transparent: true };
    if (previous && (segment.before === "|" || segment.before === "|&")) {
      const producer = previous.words.slice(prefixEnd(previous.words, true));
      if (producer[0]?.value === "cat" && producer.length === 1) return heredocCode(previous);
      if (producer[0]?.value === "echo" && producer.length > 1 && producer.slice(1).every((word) => !word.dynamic && !word.value.startsWith("-"))) {
        return { code: producer.slice(1).map((word) => word.value).join(" "), transparent: true };
      }
    }
    return { transparent: true };
  }

  if (head === "find" || head === "fd") {
    const exec = argv.findIndex((arg) => (head === "find" ? FIND_EXEC : FD_EXEC).has(arg));
    if (exec === -1) return { code: "", transparent: true };
    if (head === "fd") return delegatedArgv(input.slice(exec + 1), true);
    const commands: string[] = [];
    let dynamic = false;
    for (let i = exec; i < argv.length; i++) {
      if (!FIND_EXEC.has(argv[i]!)) continue;
      const first = ++i;
      while (i < argv.length && argv[i] !== ";" && argv[i] !== "+") i++;
      if (i === argv.length) return { code: commands.join("; "), dynamic: true, transparent: true };
      const delegate = delegatedArgv(input.slice(first, i), true);
      if (delegate.code !== undefined) commands.push(delegate.code);
      dynamic ||= delegate.code === undefined || delegate.dynamic === true;
    }
    return { code: commands.join("; "), dynamic, transparent: true };
  }
  if (head === "xargs") {
    const index = optionIndex(argv, XARGS_VALUES, 1);
    return index === argv.length ? { code: "", transparent: true } : delegatedArgv(input.slice(index), true);
  }
  if (head === "trap") {
    const code = input[argv[1] === "--" ? 2 : 1];
    return !code || code.value === "-" ? { code: "", transparent: true } : codeArgument(code, true);
  }
  if (head === "git") {
    const index = gitSubcommandIndex(argv);
    if (argv[index] === "rebase") {
      const commands: string[] = [];
      let dynamic = false;
      for (let i = index + 1; i < argv.length && argv[i] !== "--"; i++) {
        const arg = argv[i]!;
        if (!["-x", "--exec"].includes(optionName(arg)) && !(shortFlags(arg) && arg.endsWith("x"))) continue;
        const argument = arg.includes("=")
          ? { code: arg.slice(arg.indexOf("=") + 1), dynamic: input[i]!.dynamic }
          : codeArgument(input[++i], true);
        commands.push(argument.code ?? "");
        dynamic ||= argument.code === undefined || argument.dynamic === true;
      }
      if (commands.length) return { code: commands.join("; "), dynamic, transparent: true };
    }
    const submodule = optionIndex(argv, NO_VALUE_OPTIONS, index + 1);
    if (argv[index] === "submodule" && argv[submodule] === "foreach") {
      const code = optionIndex(argv, NO_VALUE_OPTIONS, submodule + 1);
      return { ...codeArgument(input[code], true), code: argv.slice(code).join(" ") };
    }
    if (argv[index] === "bisect" && argv[index + 1] === "run") return delegatedArgv(input.slice(index + 2), false);
  }

  if (head === "ssh" || head === "eval") {
    const index = head === "ssh" ? optionIndex(argv, SSH_VALUES, 1) + 1 : 1;
    const code = input.slice(index);
    return { code: code.length ? code.map((word) => word.value).join(" ") : undefined, transparent: false };
  }
  if (head === "su" || head === "nix-shell") {
    const index = argv.indexOf(head === "su" ? "-c" : "--run");
    return index !== -1 ? codeArgument(input[index + 1], false) : undefined;
  }
  if (["docker", "podman", "kubectl"].includes(head)) {
    const exec = optionIndex(argv, EXEC_VALUES, 1);
    if (argv[exec] === "exec") {
      const target = optionIndex(argv, EXEC_VALUES, exec + 1);
      const command = head === "kubectl" ? argv.indexOf("--", target + 1) + 1 : target + 1;
      if (command > 0) return delegatedArgv(input.slice(command), false);
    }
  }
  return undefined;
}

function inactivePackage(head: string, argv: string[]): boolean {
  const index = ["npm", "pnpm", "yarn", "bun"].includes(head) ? optionIndex(argv, PACKAGE_MANAGER_OPTIONS, 1) : 1;
  const sub = argv[index] ?? "";
  if (PACKAGE_INACTIVE.get(head === "pip3" ? "pip" : head)?.has(sub)) return true;
  if (head === "cargo" && sub === "install") return !argv.slice(2).some((arg) => optionName(arg) === "--path");
  if (head === "go" && sub === "install") {
    const targets = argv.slice(2);
    if (targets.length && targets.every((arg) => /^[^.-][^@]*@[^@]+$/.test(arg))) return true;
    return false;
  }
  return false;
}

const PYTHON_MODULES = words("json sys os re pathlib datetime collections itertools math hashlib base64 csv glob shutil tomllib yaml urllib textwrap time statistics typing");
const NODE_MODULES = words("fs path os url util crypto");
const CODE_MARKERS = /\b(?:assert|should|subprocess|popen|child_process|exec|spawn|system|runpy|execfile|__import__)\b|\bexpect\s*\(|\.(?:equal|strictEqual|deepEqual)\b|\.ok\s*\(/;

function interpreterCode(segment: ShellSegment, input: ShellWord[]): string | undefined {
  const head = basename(input[0]?.value ?? "");
  const python = isPython(head);
  if (!python && !["node", "ruby", "perl"].includes(head)) return undefined;
  const flagIndex = head === "perl" && /^-[pin]+$/.test(input[1]?.value ?? "") ? 2 : 1;
  const flag = input[flagIndex]?.value;
  const inline = python ? flag === "-c" : head === "node" ? ["-e", "-p", "--eval", "--print"].includes(flag ?? "") : flag === "-e";
  return inline ? (input[flagIndex + 1]?.dynamic ? undefined : input[flagIndex + 1]?.value)
    : !flag || (python && flag === "-") ? segment.heredocs.at(-1)?.body : undefined;
}

function codeLiterals(code: string, python: boolean) {
  const literals = new Map<number, string>();
  const parts: string[] = [];
  let start = 0;
  let interpolated = false;
  for (let index = 0; index < code.length; index++) {
    const char = code[index]!;
    if (char === "\\") {
      index++;
      continue;
    }
    if (!"'\"`".includes(char)) continue;
    const quote = python && char !== "`" && code.startsWith(char.repeat(3), index) ? char.repeat(3) : char;
    let end = index + quote.length;
    while (end < code.length && !code.startsWith(quote, end)) end += code[end] === "\\" ? 2 : 1;
    if (end >= code.length) break;
    const literal = code.slice(index + quote.length, end);
    literals.set(index, literal);
    const formatted = python && /(?:^|[^\w])(?:f|fr|rf)$/i.test(code.slice(Math.max(0, index - 3), index));
    interpolated ||= (formatted && literal.includes("{")) || (char === "`" && literal.includes("${"));
    end += quote.length;
    parts.push(code.slice(start, index), "@" + " ".repeat(end - index - 1));
    start = end;
    index = end - 1;
  }
  parts.push(code.slice(start));
  return { masked: parts.join(""), literals, interpolated };
}

function inactiveInterpreter(segment: ShellSegment, input: ShellWord[], kind: CheckKind): boolean {
  const head = basename(input[0]?.value ?? "");
  const python = isPython(head);
  const code = interpreterCode(segment, input);
  if (code === undefined) return false;

  const { masked, literals, interpolated } = codeLiterals(code, python);
  if (interpolated || /['"`]/.test(masked) || CODE_MARKERS.test(masked)) return false;
  if (masked.match(/[A-Za-z_]\w*/g)?.some((token) => isKeyword(token, kind))) return false;

  if (python) {
    for (const match of masked.matchAll(/\b(from|import)\s+([\w.][\w., \t]*)/g)) {
      if (match[1] === "from") {
        if (!PYTHON_MODULES.has(match[2]!.split(/[.\s]/, 1)[0]!)) return false;
      } else {
        const before = masked.slice(Math.max(0, match.index - 128), match.index);
        if (/\bfrom\s+[\w.]+\s+$/.test(before)) continue;
        for (const target of match[2]!.split(",")) if (!PYTHON_MODULES.has(target.trim().split(/[.\s]/, 1)[0]!)) return false;
      }
    }
  }
  if (head === "node") {
    for (const match of masked.matchAll(/\b(?:require\s*\(|import\s*\(|from\b|import(?=\s+@))\s*/g)) {
      const start = match.index + match[0].length;
      const literal = literals.get(start);
      if (!literal || !(NODE_MODULES.has(literal.replace(/^node:/, "")) || /^\.\.?\/[^\n]+\.json$/.test(literal))) return false;
      if (match[0].includes("(") && !/^\s*\)/.test(masked.slice(start + literal.length + 2))) return false;
    }
    if (/\bimport\b/.test(masked) && !/\b(?:from|import)\s*@|\bimport\s*\(/.test(masked)) return false;
  }
  return true;
}

function inlineDelegates(segment: ShellSegment, args: ShellWord[]): string[] {
  const head = basename(args[0]?.value ?? "");
  const code = head === "awk" ? args[1]?.value : interpreterCode(segment, args);
  if (code === undefined || !/\b(?:exec(?:File|Sync|FileSync)?|spawn(?:Sync)?|subprocess|system|popen)\b/.test(code)) return [];
  const { masked, literals } = codeLiterals(code, isPython(head));
  if (!/\b(?:exec(?:File|Sync|FileSync)?|spawn(?:Sync)?|subprocess|system|popen)\b/.test(masked)) return [];
  return [...literals.values()];
}

function mentionsRunner(args: string[], kind: CheckKind): boolean {
  return args.slice(2).some((arg) => arg.split(/[^\w-]+/).some((word) => {
    const name = word.toLowerCase();
    return RUNNERS.has(name) && KEYWORDS[kind].has(name);
  }));
}

interface CheckScan {
  checkLike: boolean;
  nestedCheck: boolean;
}

function inspectChecks(input: ShellInput, kind: CheckKind, depth: number, patterns: ReturnType<typeof ensurePatterns>): CheckScan {
  if (depth > MAX_SHELL_DEPTH) return { checkLike: true, nestedCheck: false };
  let checkLike = input.unreadable;
  let nestedCheck = false;
  const cls = CHECK_CLASS[kind];

  for (const [index, segment] of input.segments.entries()) {
    const args = segment.words.slice(prefixEnd(segment.words, true));
    const argv = args.map((word) => word.value);
    const executable = argv[0] ?? "";
    const base = basename(executable);
    const systemPath = ["/bin/", "/sbin/", "/usr/bin/", "/usr/sbin/"].includes(executable.slice(0, executable.length - base.length));
    const head = systemPath ? base : executable;
    const sub = argv[1];
    const delegate = delegatedCode(segment, input.segments[index - 1], args);
    const nested = segment.nested.map((body) => inspectChecks(body, kind, depth + 1, patterns));
    const delegated = delegate?.code !== undefined
      ? inspectChecks(scanShell(delegate.code, depth + 1), kind, depth + 1, patterns)
      : undefined;
    const match = matchSegment(segment, patterns);
    const matchesKind = match.commandClass === cls || match.commandClass === "composite";
    const inlineCheck = inlineDelegates(segment, args).some((code) => inspectChecks(scanShell(code, depth + 1), kind, depth + 1, patterns).nestedCheck);
    nestedCheck ||= (depth > 0 && matchesKind) || nested.some((body) => body.nestedCheck) || delegated?.nestedCheck === true || inlineCheck;

    // Expansions execute even when the outer command only prints or assigns a value.
    if (nested.some((body) => body.checkLike) || inlineCheck) {
      checkLike = true;
      continue;
    }

    // R6(a), (b)
    if (!head || segment.header || HEADINGS.has(head) || (argv.length === 1 && SYNTAX_ONLY.has(head))) continue;
    if (delegate?.transparent) {
      const coarse = crudeClasses(segment.text);
      checkLike ||= coarse.has(cls) || coarse.has("composite") || delegate.dynamic === true || !delegated || delegated.checkLike;
      continue;
    }
    if (INACTIVE.has(head)) continue;
    const coarse = crudeClasses(segment.text);
    if (!matchesKind && (coarse.has(cls) || coarse.has("composite"))) {
      checkLike = true;
      continue;
    }
    if (head === "git" && GIT_INACTIVE.has(gitSubcommand(argv) ?? "") && !mentionsRunner(argv, kind)) continue;
    if (head === "sed" && !argv.some((arg) => /^(?:e(?:\s|$)|.*\/e$)/.test(arg))) continue;
    if (head === "awk" && !argv.some((arg) => /\bsystem\s*\(/.test(arg))) continue;
    if (head === "gh" && !["run", "workflow", "extension"].includes(sub ?? "") && !(sub === "pr" && argv[2] === "checks")) continue;
    if (head === "brew" && BREW_INACTIVE.has(sub ?? "")) continue;
    if (["docker", "podman", "kubectl"].includes(head) && CONTAINER_INACTIVE.has(sub ?? "")) continue;
    if (head === "command" && /^-[vV]$/.test(sub ?? "")) continue;

    const invocation = match.invocation;
    if (invocation.environments?.has(cls) && cls !== "test") {
      checkLike = true;
      continue;
    }

    // R6(c), (c'), (d)
    if (match.commandClass && !matchesKind && !match.operands.some((word) =>
      !word.value.startsWith("-") && !/[/.]/.test(word.value) && word.value.split(/[-_:]/).some((part) => isKeyword(part, kind)),
    )) continue;
    if (matchesKind && depth === 0) continue;
    if (invocation.stops || invocation.blocked === cls || (invocation.environments && !invocation.environments.has(cls))) continue;

    // R6(e), (f)
    if (inactivePackage(head, argv) || inactiveInterpreter(segment, args, kind)) continue;
    checkLike = true;
  }
  return { checkLike, nestedCheck };
}

/** R6: an opaque execution is uncertainty, never positive evidence. */
export function isCheckLike(command: string, kind: CheckKind): boolean {
  return command.includes("[REDACTED") || inspectChecks(scanShell(command), kind, 0, ensurePatterns(DEFAULT_FIXTURE_PATH)).checkLike;
}

/** R26: identifies recognizable reruns inside an invocation, without attributing its outcome. */
export function containsNestedCheck(command: string, kind: CheckKind): boolean {
  return inspectChecks(scanShell(command), kind, 0, ensurePatterns(DEFAULT_FIXTURE_PATH)).nestedCheck;
}
