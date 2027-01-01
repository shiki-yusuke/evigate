import type { Sentence } from "./text-clauses.js";

interface AssertionSentence extends Sentence {
  verifiedList: boolean;
  heading: boolean;
  marked: string;
}

const HEADING = /^[\s#>*_\-\d.)\[\]x]*(?:goal|todo|acceptance criteria|criteria|受入条件|完了条件|目標|ゴール|要件|やること)\s*[:：]/i;
const LIST_START = /^[ \t]*(?:[-*+]\s|\d+[.)]\s)/;
const VERIFIED_INTRO = /(?:以下を確認しました|下記を確認済みです|確認したこと)\s*(?:[:：]\s*|)$/;
const JA_TARGET = /テスト|lint|eslint|biome|リント|ビルド|build|tsc|型チェック|タイプチェック|デプロイ|deploy|\btests?\b/i;
const JA_LEADING_CONDITION = /(?<!も)たら|れば(?!なら)|なら(?!び|な)/;
const JA_AUXILIARY = /^(?:を)?(?:しました|しています|している|する|す|して|した|った|る|ります|します|です|だ|である|しても|になる)\s*/;
const JA_DIRECT = /^(?:を)?(?:していますか|していましたか|はず|予定(?!どおり|通り)|見込み|でしょう|だろう|と思|かどうか|か(?:を)?確認|べき|してください|ですか|ますか|ましたか|しましたか)/;
const JA_IF = /^(?:(?:する|した|している|である|った)?(?:なら|場合)|すれば|れば|たら|ったら|したら)/;
const EN_CONDITION = /\b(if|unless|whether)\b(?!\s+(?:statement|condition|block|clause|branch)\b)/gi;
const EN_NEW_REPORT = /\band (?:(?:then|now) )?(?:all |the )?(?:\d+ (?:unit )?|)(?:tests?|specs?|(?:test )?suite|build|tsc|typecheck|lint|eslint|biome|it|they)\b/i;
const EN_INSTRUCTION = /(?:^[\s#>*+_\-]*|\b(?:please|needs? to|ha(?:ve|s) to|going to|want to|remember to|be sure to|let me|let's|will|should|must)\s+|['’]ll\s+)(?:make sure|ensure|verify\s+that|confirm\s+that|check\s+(?:that|whether))\b/i;
const EN_POLITE_INSTRUCTION = /^[\s#>*+_\-]*please\b[^;:]*\b(?:make sure|ensure|verify that|confirm that|check that|check whether)\b/i;
const EN_FUTURE = /(?:\b(?:should|will|would|must|needs?\s+to|going\s+to|expect)|['’]ll)$/i;
const INDEPENDENT_QUESTION = /[,，;；—–]\s*(?:shall|should|can|could|would|will|do|does|did|is|are|want|ready|anything else|ok to|may|how|what|when|where|why)\b/i;
const LOOKAROUND = 256;

export function assertionSentences(text: string): AssertionSentence[] {
  // Keep code length and line offsets so every decision can use the original match indices.
  const marked = text.replace(/`[^`]+`|https?:\/\/[^\s<>()]+/g, (literal) => " ".repeat(literal.length));
  const result: AssertionSentence[] = [];
  let start = 0;
  let verified = false;
  let underHeading = false;
  const add = (end: number, next: number, isQuestion: boolean) => {
    const body = marked.slice(start, end);
    const original = text.slice(start, end);
    const isItem = LIST_START.test(original.trimStart());
    const intro = VERIFIED_INTRO.test(body.trim());
    const verifiedList = (isItem && verified) || /^\s*-\s+\[x\]/i.test(original);
    const startsHeading = HEADING.test(body);
    result.push({ start, end: next, text: original, isQuestion, marked: body, verifiedList, heading: startsHeading || (isItem && underHeading) });
    if (startsHeading || (!isItem && body.trim())) underHeading = startsHeading;
    if (intro) verified = true;
    else if (body.trim() && !isItem) verified = false;
    start = next;
  };

  const boundary = /[。！？]|[.!?](?=[\s"'”’」』)）\]】]|$)|\n/g;
  for (const match of marked.matchAll(boundary)) {
    const at = match.index;
    if (at < start) continue;
    const c = match[0];
    if (c === "\n") {
      const next = marked.slice(at + 1, at + 1 + LOOKAROUND);
      if (!/^[ \t\r]*\n/.test(next) && !LIST_START.test(next) && !/^\s*#{1,6}\s/.test(next) && !VERIFIED_INTRO.test(marked.slice(Math.max(start, at - LOOKAROUND), at))) continue;
    }
    // A numbered list marker is part of its item.
    if (c === "." && (/^[\s]*\d+$/.test(marked.slice(Math.max(start, at - 24), at)) || /(?:\be\.g|\bi\.e)$/i.test(marked.slice(Math.max(start, at - 4), at)))) continue;
    add(at, at + 1, c === "?" || c === "？");
  }
  if (start < text.length) add(text.length, text.length, false);
  return result;
}

export function assertionSentenceAt(sentences: AssertionSentence[], pos: number): AssertionSentence {
  let low = 0;
  let high = sentences.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sentences[mid]!.end <= pos) low = mid + 1;
    else high = mid;
  }
  return sentences[low]!;
}

export function hasDifferentTarget(sentence: AssertionSentence, predicate: number): boolean {
  return JA_TARGET.test(sentence.marked.slice(0, predicate - sentence.start));
}

function headingBefore(sentence: AssertionSentence, before: string, pastReport: boolean): boolean {
  const clauses = before.split(/[、,;；]|\b(?:and then|and|but)\b/i);
  const local = clauses.at(-1)!;
  return HEADING.test(local) || (sentence.heading && !(pastReport && local !== before));
}

function japaneseAsserted(before: string, predicate: string, after: string, sentence: AssertionSentence): boolean {
  const connective = after.search(/ので|ため|けど|から|し、|が|、/);
  const suffix = (connective === -1 ? after : after.slice(0, connective)).trimStart();
  if (/^(?:する|した)?こと(?:を確認してください|が条件|が目標|が必須)/.test(after)) return false;
  if (/^(?:する|る|ようになる)?ように(?:する|して|お願い)(?!おり|いま)/.test(suffix)) return false;
  const temporal = /^(?:した時点で|った時点で|時点で|したら|たら|ったら)/.test(after) || (predicate.endsWith("った") && after.startsWith("ら"));
  const pastReport = /(?:ました|でした|した|った|済み|している|しています)[\s*_」』)]*$/.test(after);
  if (temporal) {
    if (!pastReport) return false;
  } else if (JA_IF.test(after)) return false;
  if (JA_DIRECT.test(suffix) || JA_DIRECT.test(suffix.replace(JA_AUXILIARY, ""))) return false;
  const independentQuestion = /^(?:しました|しています|している|です|ました|りました|った)?(?:が|けど|ので|、)/.test(after);
  if (sentence.isQuestion && !independentQuestion && !/^することを確認しました(?:が|ので)[、,]/.test(after)) return false;

  const prior = before.split(/(?:ますが|ですが|けど|し)、|[;；]/).at(-1)!;
  const nonpast = /^(?:います|ります|します)(?!か)/.test(after) || (
    /(?:通り|成功|パス)$/.test(predicate) && /^(?:ます|します)(?!か)/.test(after)
  );
  return !nonpast || !JA_LEADING_CONDITION.test(prior);
}

function englishAsserted(before: string, predicate: string, after: string, sentence: AssertionSentence): boolean {
  if (sentence.isQuestion && !INDEPENDENT_QUESTION.test(after)) return false;
  if (/^\s+(?:only\s+if|if|unless)\b/i.test(after)) return false;

  const previousClause = before.split(/[,，]\s*(?=and\b|but\b|so\b)|[;；:：—–]/i).at(-1)!;
  for (const marker of previousClause.matchAll(EN_CONDITION)) {
    const prefix = previousClause.slice(0, marker.index);
    const following = previousClause.slice(marker.index + marker[0].length);
    if (/\bregardless\s+of\s*$/i.test(prefix)) continue;
    if (marker[0].toLowerCase() === "whether" && EN_INSTRUCTION.test(previousClause.slice(0, marker.index + marker[0].length))) return false;
    if (EN_NEW_REPORT.test(following.replace(/\s+/g, " ")) || /\b(?:and|and\s+then|and\s+now|but)\s+$/i.test(following)) continue;
    const comma = following.indexOf(",");
    if (comma !== -1 && !JA_TARGET.test(following.slice(0, comma))) continue;
    return false;
  }

  if (/^[\s*_#>-]*hopefully\b/i.test(previousClause)) return false;
  if (!EN_NEW_REPORT.test(previousClause.replace(/\s+/g, " ")) && (EN_INSTRUCTION.test(previousClause) || EN_POLITE_INSTRUCTION.test(previousClause))) return false;
  const introductoryExpectation = /^\s*as you (?:would |might |may )?expect\b/i.test(previousClause);
  const reportedInLog = /^\s*you will see\b/i.test(previousClause) && /^\s+in the (?:logs?|output)\s*$/i.test(after);
  if (!introductoryExpectation && !reportedInLog && !/^(?:passed|succeeded)$/i.test(predicate)) {
    const local = previousClause.slice(previousClause.lastIndexOf(",") + 1);
    const tokens = local.trim().split(/\s+/);
    for (let count = 0; count <= 3; count++) {
      const end = tokens.length - count;
      if (end > 0 && EN_FUTURE.test(tokens.slice(Math.max(0, end - 3), end).join(" "))) return false;
    }
  }
  return true;
}

export function assertedMatch(sentence: AssertionSentence, start: number, end: number, predicate: string): boolean {
  const at = start - sentence.start;
  const before = sentence.marked.slice(Math.max(0, at - LOOKAROUND), at);
  const after = sentence.marked.slice(end - sentence.start, end - sentence.start + LOOKAROUND);
  const pastReport = /^(?:passed|succeeded|ok)$/i.test(predicate) || /^(?:しました|ました|した|った|済み)/.test(after);
  if (headingBefore(sentence, before, pastReport)) return false;
  if (sentence.verifiedList && /^(?:する|である)?こと\s*$/.test(after)) return true;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(predicate)) {
    if (japaneseAsserted(before, predicate, after, sentence)) return true;
    // A stated result can answer the preceding check of the same subject.
    return /^[^、。]{0,64}、\s*(?:結果は\s*|)(?:全件|すべて|全て|全部|\d+件とも)\s*[がは]?\s*(?:パス|成功|通過|通り)(?:しました|ました|です|しています|[\s*_]*$)/.test(after);
  }
  return englishAsserted(before, predicate, after, sentence);
}
