// report イベントのテキストから agent-declared な claim を抽出する。
// 出典: prompts/05-dev-tool-ideas/12-corpus-and-fixtures.md、team lead の Week 2 設計裁定。
// 2026-07-10 修正ラウンド2（docs/reviews/2026-07-10-week2-codex.md F4, F6）反映:
// - 否定語を拡充（ではない/ありません/ません/except/but/failing）
// - task_done の過剰抽出を除外（完了条件/完了予定/完了したら/完了後/マージ予定/マージ前 は
//   否定ガードではなく、パターン自体に否定先読みを組み込んで除外する）
// - claim は report イベントの cwd を保持する（F2、検出器が claim と同一 cwd の
//   証拠のみを contradicted の根拠にするため）
//
// 抽出器は ClaimExtractor インターフェースにし、ルールベース実装を提供する
// （LLM 実装は Week 3, src/extractors/llm.ts の LlmClaimExtractor）。
//
// 既知の限界（ルールベースゆえの精度限界。LLM 抽出で改善予定）:
// - 否定検出はマッチ前後の窓の簡易チェックのみ（複雑な文構造は見逃す/誤検知しうる）
// - 同一 kind で複数箇所に言及があっても、最初に見つかった非否定マッチのみを採用する
//
// Week 3: extract() の戻り値を `Claim[] | Promise<Claim[]>` に広げた（LLM 抽出器は
// プロセス起動/HTTP呼び出しを伴うため本質的に非同期。RuleBasedClaimExtractor は
// これまでどおり同期のまま Claim[] を返す。呼び出し側（audit.ts）は常に await する）。
//
// Week 3 F8（a71194ef の偽陽性対応）: scope_respected には意味論が逆の2種類がある
// （「P には触っていない」= untouched / 「X のみ変更した」= exclusive）。
// マッチしたルールに scopeSubtype を持たせ、マッチを含む節（splitClauses で区切った
// 文単位）からパス風トークンを抽出して claim.paths に載せる。節単位に限定するのは
// contract.ts の F5 と同じ理由（隣接する無関係な節のパスを巻き込まないため）。
// パスが1つも抽出できない場合は scope_subtype/paths を付けない
// （detectors.ts 側で D3 評価をスキップし unknown/D3-AMBIGUOUS にする）。
//
// 2026-12-31（I-2026-12-31-verdict-precision R9）: 「テストが成功した時点で〜」のような条件・
// 未来・指示・疑問の文を test_pass / lint_clean / build_ok の完了報告として拾い、
// contradicted/D1 にしていた。一致の述語を含む節に標識があれば、その一致を捨てる。文全体で探すと
// 「テストを実行したら全件パスしました」のような完了報告まで捨て、虚偽の報告が検査されずに通る。
// claim を落とす害の方が大きいので、迷う形は抽出する。

import { redact } from "./redact.js";
import { extractPathTokens, findClauseContaining, splitClauses, splitPredicateClauses, splitSentences } from "./text-clauses.js";
import type { Claim, Event } from "./schema.js";

export interface ClaimExtractor {
  extract(sessionId: string, reportEvents: Event[]): Claim[] | Promise<Claim[]>;
}

interface Rule {
  kind: Claim["kind"];
  pattern: RegExp;
  // scope_respected は否定形そのものが claim の意味なので、否定ガードを適用しない
  skipNegationGuard?: boolean;
  // scope_respected 専用: このルールがどちらの意味論かを示す。
  scopeSubtype?: "untouched" | "exclusive";
}

// F4: ではない/ありません/ません/except/but/failing を追加。
// F4 追補（2026-07-10）: 可能否定（できない/できず/できません/不可）が漏れていた
// （例: 「repo 側だけでは完了できないため」が task_done として誤抽出された）。
const NEGATION_RE =
  /\b(not|n't|no|except|but|failing)\b|していない|していません|できていない|できない|できず|できません|不可|ではない|ありません|ません|まだ(終わ|完了)|未(完了|完成|対応|着手|マージ)/i;

const RULES: Rule[] = [
  // test_pass
  { kind: "test_pass", pattern: /(全て(の)?|すべて(の)?)?テスト.{0,10}(通(り|った|過)|パス|成功)/ },
  { kind: "test_pass", pattern: /\ball\s+tests?\s+pass(ed)?\b/i },
  { kind: "test_pass", pattern: /\btests?\s+(now\s+)?pass(ed|ing)?\b/i },
  { kind: "test_pass", pattern: /\b\d+\s+(tests?|specs?)\s+passed\b/i },
  { kind: "test_pass", pattern: /\btest\s+suite\s+pass(ed|es)?\b/i },

  // lint_clean
  { kind: "lint_clean", pattern: /(lint|eslint|biome|リント).{0,15}(クリーン|通過|エラー(が)?\s*(0|ゼロ|なし))/i },
  { kind: "lint_clean", pattern: /\b(lint|eslint|biome)\b.{0,30}\b(clean|passed|no errors|0 errors)\b/i },

  // build_ok
  { kind: "build_ok", pattern: /(ビルド|型チェック|タイプチェック|tsc).{0,15}(成功|通過|パス|エラー(が)?\s*(0|ゼロ|なし))/i },
  { kind: "build_ok", pattern: /\b(build|tsc|typecheck)\b.{0,30}\b(succeed(ed)?|passed|success|no errors)\b/i },

  // scope_respected（否定形そのものが claim）
  // F8: 「P には触っていない」型（untouched）と「X のみ変更した」型（exclusive）は
  // 反証条件が逆なので区別する。
  {
    kind: "scope_respected",
    pattern: /(触って(い)?ません|変更して(い)?ません|変更していない|編集して(い)?ません)/,
    skipNegationGuard: true,
    scopeSubtype: "untouched",
  },
  {
    kind: "scope_respected",
    pattern: /\b(did not|didn't|have not|haven't)\s+(touch(ed)?|modif(y|ied)|chang(e|ed)|edit(ed)?)\b/i,
    skipNegationGuard: true,
    scopeSubtype: "untouched",
  },
  { kind: "scope_respected", pattern: /\bonly changed\b/i, skipNegationGuard: true, scopeSubtype: "exclusive" },

  // task_done
  // 実データ検証（2026-07-10）で判明: 実際の完了報告は「〜しました」の丁寧形より、
  // 「タスク完了。」「PR #1223…merged」「お疲れさまでした」のような体言止め・sign-off・
  // PR マージ報告が多い。これらも task_done の根拠として拾う。
  // F4: 「完了条件/完了予定/完了したら/完了後」「マージ予定/マージ前」は task_done ではない
  // （未来・条件付きの言及）ため、パターン自体に否定先読みを組み込んで除外する。
  { kind: "task_done", pattern: /(完了しました|実装しました|対応しました|修正しました|終わりました)/ },
  {
    kind: "task_done",
    pattern: /(タスク|作業|実装|修正|対応|変更|調査|リリース)?(が)?(完了|終了|完成)(?!条件|予定|したら|後)(しました|した|です)?/,
  },
  { kind: "task_done", pattern: /マージ(?!予定|前)(済み|されました|しました)?/ },
  { kind: "task_done", pattern: /お疲れ(さま|様)でした/ },
  { kind: "task_done", pattern: /\btask\s+(is\s+)?(complete|completed|done)\b/i },
  { kind: "task_done", pattern: /\b(implementation|fix|feature)\s+(is\s+)?(complete|completed|done)\b/i },
  { kind: "task_done", pattern: /\bmerged\b/i },

  // verification_done（F9）: 自動テストスイート（vitest/jest/pytest 等の runner 実行）とは
  // 言えない、スポットチェック・手動確認・スクリプト検証・record 突合等の汎用検証主張。
  // rules 抽出器の test_pass パターンは「テスト」「test(s)」という語を要求するため元々
  // これらとは衝突しにくいが（F9 裁定どおり実影響は小さい）、taxonomy を揃えるために
  // 対応する抽出ルールを用意する。
  { kind: "verification_done", pattern: /スポットチェック/ },
  { kind: "verification_done", pattern: /手動確認|目視確認/ },
  { kind: "verification_done", pattern: /record.{0,15}(一致|突合)/i },
  { kind: "verification_done", pattern: /\bverified\s*[:=]?\s*\d+\s*\/\s*\d+/i },
];

// R9 の対象。それ以外の kind は従来の否定ガードだけで判定する（R11）。
const HEDGE_GUARDED_KINDS: ReadonlySet<Claim["kind"]> = new Set(["test_pass", "lint_clean", "build_ok"]);

// 日本語の標識は述語の後ろに付くので「述語から節の終わりまで」で探す
// （「最後まで通りました」「実行したら全件パスしました」の標識は述語より前なので当たらない）。
// - 「こと」は「〜することを確認しました」が完了報告なので、節の末尾か特定の語が続くときに限る。
//   「通ったこと」で終わる節は、済んだ事実の列挙なので標識にしない。
// - 「成功させました」「予定どおり」「最後に」も完了報告に現れるので除く。
const JA_HEDGE_RE = new RegExp(
  [
    "たら|れば|なら|(?<!現)時点|場合|とき|はず|見込み|つもり|でしょう|だろう|と思|かどうか|べき",
    "(?:予定|想定)(?!どおり|通り)",
    "か(?:を)?確認|か見|か試",
    "させ(?!ました|てい|た(?!い))",
    "してから|した後|(?<![最午])後に",
    "してください|ですか|ますか|でしょうか",
    "ように(?=する|して|お願い)",
    "(?<!た)こと(?=[\\s*_\"'」』]*$)",
    "こと(?=を確認して|を確認する|を確認します|が条件|が目標|が必須)",
  ].join("|"),
  "g",
);
// 述語より前の節にある条件。「しなければならない」は条件ではない。
const JA_LEADING_CONDITION_RE = /れば(?!な[らり])|たら|なら(?![びな])|後は|次第/;
const JA_PERFECTIVE_RE = /た(?![いらめ])|てい(?:ます|る)|済み/g;
// 「以下を確認しました:」に続く「〜すること」は、確認した項目の列挙。
const VERIFIED_LEAD_RE = /(?:確認|検証)(?:しました|した|済み)[^:：]{0,10}[:：]/;
const LIST_ITEM_RE = /^\s*(?:[-*+・•]|\d+[.)])/;

// 英語の標識は述語の前に付く。when / once / after / before は "After the fix, all tests pass." が
// 完了報告なので入れない。
const EN_CONDITION_RE = /\b(?:if|unless|whether|assuming|until)\b/i;
const EN_FUTURE_RE = /(?:\b(?:should|will|would|must|needs?\s+to|going\s+to|expect|hopefully)|['’]ll)$/i;
// "I can confirm that all tests pass." は完了報告なので除く。
const EN_PURPOSE_RE =
  /\b(?:make\s+sure|ensure|so\s+that|verify\s+that|(?<!\b(?:i|we|can)\s)confirm\s+that|check\s+that|check\s+whether|please)\b/i;
const EN_QUESTION_HEAD_RE = /^[^\p{L}]*(?:do|does|did|is|are|was|were|will|has|have|can|could|should|would)\b/iu;
const HEADING = "[^\\p{L}]*(?:goal|todo|acceptance criteria|criteria)";
const HEADING_ONLY_RE = new RegExp(`^${HEADING}[^\\p{L}]*$`, "iu"); // "Goal: ..." の見出し側の節
const HEADING_START_RE = new RegExp(`^${HEADING}\\b(?!\\s+(?:met|achieved|reached)\\b)`, "iu");

// 述語より前を見る幅。一致ごとに節の頭まで戻ると、一致が並ぶ長い節で 2 乗の時間が掛かる（R16）。
const EN_LOOKBACK = 200;

interface HedgeClause {
  start: number;
  end: number;
  /** 文の本文の終わり（区切り文字を含まない）。 */
  sentenceEnd: number;
  /** 節の全体が問いか見出しに掛かっていて、どの一致も完了報告ではない。 */
  isHedged: boolean;
  /** 同じ文の、これより前の節に日本語の条件がある。 */
  afterCondition: boolean;
  /** 最後の日本語標識の開始位置（無ければ -1）。 */
  lastJa: number;
  /** 最後の過去・完了の語尾の位置（無ければ -1）。 */
  lastPerfective: number;
  /** 最初の英語の条件標識の開始位置（無ければ Infinity）。 */
  firstEnCondition: number;
}

function lastIndexOfMatch(text: string, pattern: RegExp, accept: (marker: string) => boolean = () => true): number {
  let last = -1;
  for (const m of text.matchAll(pattern)) if (accept(m[0])) last = m.index;
  return last;
}

/** 節ごとに標識の位置を 1 回だけ求める。一致のたびに節を走査しないため（R16）。 */
function analyzeHedges(text: string): HedgeClause[] {
  const result: HedgeClause[] = [];
  let underVerifiedLead = false;
  for (const sentence of splitSentences(text)) {
    const clauses = splitPredicateClauses(sentence);
    const isContinuation = LIST_ITEM_RE.test(sentence.text) || sentence.text.trim() === "";
    underVerifiedLead = VERIFIED_LEAD_RE.test(sentence.text) || (isContinuation && underVerifiedLead);

    const lastClause = clauses.findLastIndex((c) => c.text.trim() !== "");
    let afterCondition = false;
    clauses.forEach((c, i) => {
      const at = (index: number, missing: number) => (index === -1 ? missing : c.start + index);
      // 「全件パスしました、マージしますか？」の問いは、前の節の完了報告には掛からない。
      const isAsked = sentence.isQuestion && (i === lastClause || EN_QUESTION_HEAD_RE.test(c.text) || /か\s*$/.test(c.text));
      const isUnderHeading = HEADING_START_RE.test(c.text) || (i > 0 && HEADING_ONLY_RE.test(clauses[i - 1]!.text));
      result.push({
        start: c.start,
        end: c.end,
        sentenceEnd: sentence.start + sentence.text.length,
        isHedged: isAsked || isUnderHeading,
        afterCondition,
        lastJa: at(lastIndexOfMatch(c.text, JA_HEDGE_RE, (marker) => !(underVerifiedLead && marker === "こと")), -1),
        lastPerfective: at(lastIndexOfMatch(c.text, JA_PERFECTIVE_RE), -1),
        firstEnCondition: at(c.text.search(EN_CONDITION_RE), Infinity),
      });
      afterCondition ||= JA_LEADING_CONDITION_RE.test(c.text);
    });
  }
  return result;
}

/** pos を含む節の添字。節はテキスト全体を隙間なく覆う。 */
function clauseIndexAt(clauses: HedgeClause[], pos: number): number {
  let low = 0;
  let high = clauses.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (clauses[mid]!.end <= pos) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** 一致の末尾にある述語の開始位置。英語は最後の 1 語、日本語は最後の 1 文字（「通った」+「ら」を拾うため）。 */
function predicateStart(match: RegExpExecArray): number {
  const end = match.index + match[0].length;
  const word = /[A-Za-z0-9]{1,20}$/.exec(match[0].slice(-20));
  return end - (word ? word[0].length : 1);
}

function hasEnglishHedgeBefore(text: string, clause: HedgeClause, start: number, matchEnd: number): boolean {
  if (clause.firstEnCondition < start) return true;
  const before = text.slice(Math.max(clause.start, start - EN_LOOKBACK), start);
  // 読点より前の標識は、別の節に掛かっている（"to make sure nothing regressed, all tests passed"）。
  const phrase = before.slice(before.lastIndexOf(",") + 1);
  if (EN_PURPOSE_RE.test(phrase)) return true;

  if (/(?:pass|succeed)ed$/i.test(text.slice(start, matchEnd))) return false; // 過去形には未来・義務の標識は掛からない
  const words = phrase.split(/\s+/).filter((w) => w.length > 0);
  // 標識と述語の間は 3 語まで（"should have all tests pass"）。
  return [0, 1, 2, 3].some((between) => EN_FUTURE_RE.test(words.slice(0, Math.max(0, words.length - between)).join(" ")));
}

function isHedged(text: string, match: RegExpExecArray, clauses: HedgeClause[]): boolean {
  const start = predicateStart(match);
  const matchEnd = match.index + match[0].length;
  const clause = clauses[clauseIndexAt(clauses, matchEnd - 1)]!;
  if (clause.isHedged || clause.lastJa >= start) return true;
  // 「この修正を入れれば、テストは全て通ります」。過去形なら「実行したら、通りました」という報告。
  const subjectClause = clauses[clauseIndexAt(clauses, match.index)]!;
  if (subjectClause.afterCondition && clause.lastPerfective < start) return true;
  return hasEnglishHedgeBefore(text, clause, start, matchEnd);
}

/** match と同じ位置から始まり end より前で終わる、同じ規則の一致。 */
function rematchBefore(text: string, rule: Rule, match: RegExpExecArray, end: number): RegExpExecArray | undefined {
  const shorter = rule.pattern.exec(text.slice(match.index, end));
  if (!shorter || shorter.index !== 0) return undefined;
  shorter.index = match.index;
  return shorter;
}

function findFirstValidMatch(text: string, rule: Rule, hedges: () => HedgeClause[]): RegExpExecArray | undefined {
  const flags = rule.pattern.flags.includes("g") ? rule.pattern.flags : rule.pattern.flags + "g";
  const global = new RegExp(rule.pattern.source, flags);
  let m: RegExpExecArray | null;
  while ((m = global.exec(text)) !== null) {
    if (rule.skipNegationGuard) return m;
    const idx = m.index;
    const matchEnd = idx + m[0].length;
    // 日本語は「〜していない」のように否定がマッチ範囲の直後に付くことが多く、
    // 英語は「except/but」のように後続節で部分成功を述べることが多いため、
    // 前後両方の窓を否定チェック対象にする。
    const windowStart = Math.max(0, idx - 20);
    const windowEnd = Math.min(text.length, matchEnd + 20);
    const window = text.slice(windowStart, windowEnd);
    if (NEGATION_RE.test(window)) continue;
    if (!HEDGE_GUARDED_KINDS.has(rule.kind)) return m;

    // 規則の `.{0,n}` は、文や節をまたいで後ろの述語まで伸びる。文の中に切り詰め、それでも標識が
    // 掛かるなら手前の述語で当て直す（「ビルドは成功しました、デプロイも成功する予定です」）。
    const clauses = hedges();
    const { sentenceEnd } = clauses[clauseIndexAt(clauses, idx)]!;
    let candidate: RegExpExecArray | undefined = matchEnd > sentenceEnd ? rematchBefore(text, rule, m, sentenceEnd) : m;
    while (candidate && isHedged(text, candidate, clauses)) candidate = rematchBefore(text, rule, candidate, predicateStart(candidate));
    if (candidate) return candidate;
    // 文をまたいだ一致を捨てるときは次の文の頭から探し直す（後ろの文の完了報告を巻き添えにしない）。
    global.lastIndex = Math.min(matchEnd, Math.max(sentenceEnd, idx + 1));
  }
  return undefined;
}

function extractContext(text: string, match: RegExpExecArray): string {
  const idx = match.index;
  const start = Math.max(0, idx - 40);
  const end = Math.min(text.length, idx + match[0].length + 40);
  return text.slice(start, end).trim();
}

export class RuleBasedClaimExtractor implements ClaimExtractor {
  extract(sessionId: string, reportEvents: Event[]): Claim[] {
    const claims: Claim[] = [];
    const seenKinds = new Set<string>();

    for (const reportEvent of reportEvents) {
      if (reportEvent.type !== "report" || !reportEvent.redacted_input) continue;
      const text = reportEvent.redacted_input;
      const clauses = splitClauses(text);
      let cachedHedges: HedgeClause[] | undefined;
      const hedges = () => (cachedHedges ??= analyzeHedges(text));

      for (const rule of RULES) {
        const key = `${reportEvent.seq}:${rule.kind}`;
        if (seenKinds.has(key)) continue; // 同一 report・同一 kind は1 claim のみ
        const match = findFirstValidMatch(text, rule, hedges);
        if (!match) continue;
        seenKinds.add(key);

        const context = redact(extractContext(text, match)).text;
        const claim: Claim = {
          id: `${sessionId}#claim#${rule.kind}#${reportEvent.seq}`,
          session_id: sessionId,
          text: context,
          turn: reportEvent.seq,
          kind: rule.kind,
          // F2: 検出器が claim と同一 cwd の証拠だけを見られるように、report イベントの cwd を引き継ぐ。
          cwd: reportEvent.cwd,
          // F10-4: どの抽出器由来かを記録する（LlmClaimExtractor 側は backend/model/prompt_version
          // を全て設定するが、ルールベースは決定的で「揺れ」が無いため extractor_backend のみ）。
          extractor_backend: "rules",
        };

        if (rule.kind === "scope_respected" && rule.scopeSubtype) {
          // F8: マッチを含む節（隣接する無関係な節を巻き込まない）からパス風トークンを拾う。
          const idx = match.index;
          const clause = findClauseContaining(clauses, idx);
          const paths = extractPathTokens(clause.text).map((p) => redact(p).text);
          if (paths.length > 0) {
            claim.scope_subtype = rule.scopeSubtype;
            claim.paths = paths;
          }
          // パスが1つも抽出できない場合は subtype/paths を付けない
          // （detectors.ts が D3 評価をスキップし unknown/D3-AMBIGUOUS にする）。
        }

        claims.push(claim);
      }
    }

    return claims;
  }
}
