// Erica 기억 검색 기준선. 원본: Erica src/lib/memory/recall.ts (searchMemories), src/lib/memory/policy.ts.
// - 검색어는 지금 사용자 메시지 한 줄뿐 (앞 대화를 보지 않는다).
// - 점수 = 코사인 유사도 0.85 + 중요도 0.08 + 반복 0.04 + 최신성(180일) 0.03.
// - 메시지가 4글자 이하면 0.45, 아니면 0.25 미만을 버린다. 최대 5개, 중요도 2 이하는 2개까지.
// - 중요도 1은 14일, 2는 30일 뒤 만료된다 (memoryExpiresAt). 만료 시점은 마지막 갱신부터 센다(근사).
// - KNN 24개 후보를 먼저 뽑고 점수로 다시 정렬한다.
// - 임베딩 대상은 Erica가 "제목\n내용"이었는데 Lean 기억엔 제목이 없어 내용만 쓴다.
// - Mercury Decide 재정렬은 재현하지 않는다 (선택 기능, 외부 서비스).
import type { RecallInput, RecallMemory, RecallOutput } from "./types.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export function memoryRecallScore(input: { semantic: number; importance: number; occurrenceCount: number; updatedAt: string; now: string }) {
  const importance = Math.max(0, Math.min(1, (input.importance - 1) / 4));
  const repetition = Math.max(0, Math.min(1, Math.log2(Math.max(1, input.occurrenceCount)) / 4));
  const ageDays = Math.max(0, (Date.parse(input.now) - Date.parse(input.updatedAt)) / DAY_MS);
  const recency = Math.max(0, 1 - ageDays / 180);
  return input.semantic * 0.85 + importance * 0.08 + repetition * 0.04 + recency * 0.03;
}

export function isSufficientRecallScore(score: number, queryLength: number) {
  return queryLength <= 4 ? score >= 0.45 : score >= 0.25;
}

export function capWeakRecallHits<T extends { importance: number }>(rows: T[], limit = 5, weakLimit = 2) {
  const selected: T[] = [];
  let weak = 0;
  for (const row of rows) {
    if (row.importance <= 2 && weak >= weakLimit) continue;
    selected.push(row);
    if (row.importance <= 2) weak += 1;
    if (selected.length >= limit) break;
  }
  return selected;
}

export function isExpired(m: Pick<RecallMemory, "importance" | "updatedAt">, now: string) {
  const days = m.importance <= 1 ? 14 : m.importance === 2 ? 30 : 0;
  return days > 0 && Date.parse(m.updatedAt) + days * DAY_MS <= Date.parse(now);
}

export function cosine(a: number[], b: number[]) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export const ericaQuery = (input: RecallInput) => input.messages.at(-1)?.content ?? "";

export type EricaTrace = { id: string; semantic: number; score: number; expired: boolean }[];

/** embed: 기억 id 또는 "query" → 벡터 */
export function ericaRecall(input: RecallInput, embed: (key: string) => number[]): { output: RecallOutput; trace: EricaTrace } {
  const query = ericaQuery(input);
  const q = embed("query");
  const scored = input.memories.map((m) => {
    const semantic = cosine(q, embed(m.id));
    return { m, semantic, score: memoryRecallScore({ semantic, importance: m.importance, occurrenceCount: m.occurrenceCount, updatedAt: m.updatedAt, now: input.now }), expired: isExpired(m, input.now) };
  });
  const knn = scored.filter((s) => !s.expired).sort((a, b) => b.semantic - a.semantic).slice(0, 24);
  const hits = capWeakRecallHits(
    knn
      .filter((s) => isSufficientRecallScore(s.score, query.trim().length))
      .sort((a, b) => b.score - a.score)
      .map((s) => ({ ...s, importance: s.m.importance })),
    5
  );
  return {
    output: { ids: hits.map((h) => h.m.id) },
    trace: scored
      .sort((a, b) => b.score - a.score)
      .map((s) => ({ id: s.m.id, semantic: Number(s.semantic.toFixed(4)), score: Number(s.score.toFixed(4)), expired: s.expired }))
  };
}
