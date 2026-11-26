// 모듈 1a 채점: 케이스 단위 점수와 전체 집계. SPEC.md "품질 기준"의 6개 항목을 그대로 따른다.
//   recall, precision, mustNot 위반  ← 의미 판정(JudgeResult)
//   attribution, 형식 오류, 시점 위반 ← 규칙
import { checkFormat, isThirdPersonBot, subjectKey } from "./run.ts";
import type { FormatIssue, RunCaseOutput, UnscoredField } from "./run.ts";
import type { JudgeResult } from "./judge.ts";
import type { ExtractedMemory, GoldenCase } from "./types.ts";

export type CaseScore = {
  caseId: string;
  labeledBy: GoldenCase["labeledBy"];
  expectedCount: number;
  extractedCount: number;
  mustNotCount: number;
  parseFailed: boolean;
  formatIssues: FormatIssue[];
  /** 형식 오류가 하나라도 있는 기억 수 (parse 실패 제외) */
  memoriesWithFormatIssue: number;
  /** 캐릭터를 3인칭으로 서술한 기억 번호 */
  thirdPerson: number[];
  /** 판정이 없으면(판정기 미사용·실패) 의미 지표는 비어 있다 */
  judged: boolean;
  matched: number;
  acceptable: number;
  duplicate: number;
  rejected: number;
  attributionCorrect: number;
  importanceInRange: number;
  /** 걸린 mustNot 항목 번호 (중복 제거) */
  mustNotHit: number[];
  /** 보고서용 상세 */
  detail: {
    expected: Array<{ content: string; subjectUserKey: string | null; matchedTo: number | null }>;
    extracted: Array<{
      content: string;
      subject: string | null;
      importance: number;
      verdict: "matched" | "acceptable" | "duplicate" | "reject" | "unjudged";
      reason?: string;
      subjectOk?: boolean;
      importanceOk?: boolean;
      mustNot: number[];
    }>;
  };
};

export function scoreCase(
  golden: GoldenCase,
  run: RunCaseOutput | undefined,
  judged: JudgeResult | null,
  unscored: readonly UnscoredField[] = []
): CaseScore {
  const botName = golden.input.bot.name;
  const missing: RunCaseOutput = { caseId: golden.id, raw: "", output: null, error: "결과 파일 없음" };
  const r = run ?? missing;
  const formatIssues = checkFormat(r, golden.input.messages, unscored);
  const parseFailed = formatIssues.some((f) => f.kind === "parse");
  const memories: ExtractedMemory[] = parseFailed ? [] : (r.output?.memories ?? []);

  const memWithIssue = new Set(formatIssues.flatMap((f) => ("memory" in f ? [f.memory] : [])));
  const thirdPerson = memories.flatMap((m, i) => (typeof m.content === "string" && isThirdPersonBot(m.content, botName) ? [i] : []));

  // 빈 출력은 판정기 없이도 판정이 확정된다 (매칭·추가 모두 0).
  const j: JudgeResult | null = judged ?? (memories.length === 0 ? { matches: [], mustNotHits: [], extras: [] } : null);

  const matchOf = new Map<number, number>(); // extracted → expected
  const expMatched = new Map<number, number>(); // expected → extracted
  for (const m of j?.matches ?? []) {
    matchOf.set(m.extracted, m.expected);
    expMatched.set(m.expected, m.extracted);
  }
  const extraOf = new Map((j?.extras ?? []).map((x) => [x.extracted, x]));
  const hitsOf = new Map<number, number[]>();
  for (const h of j?.mustNotHits ?? []) hitsOf.set(h.extracted, [...(hitsOf.get(h.extracted) ?? []), h.mustNot]);

  let attributionCorrect = 0;
  let importanceInRange = 0;
  const extracted = memories.map((m, i) => {
    const subj = subjectKey(m);
    const base = {
      content: String(m.content ?? ""),
      subject: subj,
      importance: m.importance,
      mustNot: hitsOf.get(i) ?? []
    };
    if (!j) return { ...base, verdict: "unjudged" as const };
    const e = matchOf.get(i);
    if (e !== undefined) {
      const exp = golden.expected[e]!;
      const subjectOk = subj === exp.subjectUserKey;
      const importanceOk = m.importance >= exp.importanceRange[0] && m.importance <= exp.importanceRange[1];
      if (subjectOk) attributionCorrect++;
      if (importanceOk) importanceInRange++;
      return { ...base, verdict: "matched" as const, subjectOk, importanceOk };
    }
    const x = extraOf.get(i);
    return { ...base, verdict: x?.verdict ?? "reject", reason: x?.reason ?? "판정 누락" };
  });

  const count = (v: string) => extracted.filter((x) => x.verdict === v).length;
  return {
    caseId: golden.id,
    labeledBy: golden.labeledBy,
    expectedCount: golden.expected.length,
    extractedCount: memories.length,
    mustNotCount: golden.mustNot.length,
    parseFailed,
    formatIssues,
    memoriesWithFormatIssue: memWithIssue.size,
    thirdPerson,
    judged: j !== null,
    matched: j ? j.matches.length : 0,
    acceptable: count("acceptable"),
    duplicate: count("duplicate"),
    rejected: count("reject"),
    attributionCorrect,
    importanceInRange,
    mustNotHit: [...new Set((j?.mustNotHits ?? []).map((h) => h.mustNot))].sort((a, b) => a - b),
    detail: {
      expected: golden.expected.map((e, i) => ({
        content: e.content,
        subjectUserKey: e.subjectUserKey,
        matchedTo: expMatched.get(i) ?? null
      })),
      extracted
    }
  };
}

export type Ratio = { num: number; den: number; value: number | null };
const ratio = (num: number, den: number): Ratio => ({ num, den, value: den === 0 ? null : num / den });

export type ScoreSummary = {
  cases: number;
  judgedCases: number;
  /** 판정이 없는 케이스는 의미 지표 집계에서 빠진다 */
  unjudgedCases: string[];
  recall: Ratio;
  /** (매칭 + acceptable) / 추출 수 */
  precision: Ratio;
  /** 매칭 / 추출 수. acceptable을 오답으로 본 하한선 */
  strictPrecision: Ratio;
  f1: number | null;
  attribution: Ratio;
  importanceInRange: Ratio;
  mustNotViolations: number;
  mustNotHitRate: Ratio;
  /** expected가 빈 구간에서 아무것도 뽑지 않은 비율 */
  emptyCaseCorrect: Ratio;
  parseFailures: Ratio;
  formatIssueRate: Ratio;
  thirdPersonRate: Ratio;
};

/** 마이크로 평균 (전체 기억 수 기준) */
export function summarize(scores: CaseScore[]): ScoreSummary {
  const judged = scores.filter((s) => s.judged);
  const sum = (xs: CaseScore[], f: (s: CaseScore) => number) => xs.reduce((a, s) => a + f(s), 0);

  const recall = ratio(sum(judged, (s) => s.matched), sum(judged, (s) => s.expectedCount));
  const extractedJ = sum(judged, (s) => s.extractedCount);
  const precision = ratio(sum(judged, (s) => s.matched + s.acceptable), extractedJ);
  const strictPrecision = ratio(sum(judged, (s) => s.matched), extractedJ);
  const f1 =
    recall.value === null || precision.value === null || recall.value + precision.value === 0
      ? null
      : (2 * recall.value * precision.value) / (recall.value + precision.value);
  const empties = scores.filter((s) => s.expectedCount === 0);
  const extractedAll = sum(scores, (s) => s.extractedCount);

  return {
    cases: scores.length,
    judgedCases: judged.length,
    unjudgedCases: scores.filter((s) => !s.judged).map((s) => s.caseId),
    recall,
    precision,
    strictPrecision,
    f1,
    attribution: ratio(sum(judged, (s) => s.attributionCorrect), sum(judged, (s) => s.matched)),
    importanceInRange: ratio(sum(judged, (s) => s.importanceInRange), sum(judged, (s) => s.matched)),
    mustNotViolations: sum(judged, (s) => s.mustNotHit.length),
    mustNotHitRate: ratio(sum(judged, (s) => s.mustNotHit.length), sum(judged, (s) => s.mustNotCount)),
    emptyCaseCorrect: ratio(empties.filter((s) => s.extractedCount === 0 && !s.parseFailed).length, empties.length),
    parseFailures: ratio(scores.filter((s) => s.parseFailed).length, scores.length),
    formatIssueRate: ratio(sum(scores, (s) => s.memoriesWithFormatIssue), extractedAll),
    thirdPersonRate: ratio(sum(scores, (s) => s.thirdPerson.length), extractedAll)
  };
}

/** 확정 점수는 human 케이스만. all은 초안 포함 참고치. */
export function summarizeSplits(scores: CaseScore[]) {
  return {
    human: summarize(scores.filter((s) => s.labeledBy === "human")),
    all: summarize(scores)
  };
}
