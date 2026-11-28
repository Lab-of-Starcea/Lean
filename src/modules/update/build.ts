// 골든셋 케이스 재료 만들기: 앞선 구간들의 추출 결과를 쌓아 "기존 기억 목록"을 만든다. SPEC.md "케이스 만드는 법".
import type { ChatMessage, ExtractOutput } from "../extract/types.ts";
import { reinforcedImportance } from "./apply.ts";
import { memoryFingerprint } from "./erica-baseline.ts";
import { sameSubject } from "./types.ts";
import type { IncomingMemory, Person, StoredMemory } from "./types.ts";

export type WindowExtraction = { index: number; messages: ChatMessage[]; output: ExtractOutput | null };

export const MAX_EXISTING = 40;

/**
 * 구간 추출 결과를 시간 순으로 쌓는다. 주인과 지문이 같은 것만 합친다(Erica 방식, 결정 2의 중요도 규칙).
 * 최근에 갱신된 maxExisting개만 남기고, 처음 저장된 순서대로 e1, e2…를 붙인다.
 */
export function accumulateStore(windows: WindowExtraction[], maxExisting = MAX_EXISTING): StoredMemory[] {
  const store: StoredMemory[] = [];
  for (const w of [...windows].sort((a, b) => a.index - b.index)) {
    const at = w.messages.at(-1)?.createdAt ?? "";
    for (const m of w.output?.memories ?? []) {
      if (!m.content?.trim()) continue;
      const fp = memoryFingerprint(m.content);
      const same = store.find((s) => sameSubject(s.subject, m.subject) && memoryFingerprint(s.content) === fp);
      if (same) {
        same.occurrenceCount += 1;
        same.importance = reinforcedImportance(same.importance, m.importance, same.occurrenceCount);
        same.updatedAt = at;
        continue;
      }
      store.push({
        id: "",
        subject: m.subject,
        content: m.content.trim(),
        category: m.category,
        importance: m.importance,
        occurrenceCount: 1,
        createdAt: at,
        updatedAt: at
      });
    }
  }
  const kept = [...store]
    .map((m, order) => ({ m, order }))
    .sort((a, b) => b.m.updatedAt.localeCompare(a.m.updatedAt) || b.order - a.order)
    .slice(0, maxExisting)
    .sort((a, b) => a.order - b.order)
    .map((x) => x.m);
  return kept.map((m, i) => ({ ...m, id: `e${i + 1}` }));
}

export function toIncoming(output: ExtractOutput | null): IncomingMemory[] {
  return (output?.memories ?? []).filter((m) => m.content?.trim()).map((m, i) => ({ ...m, id: `n${i + 1}` }));
}

/** 새 기억의 주인 중 기존 기억에도 나오는 주인이 있는가 (겹칠 가능성) */
export function hasSubjectOverlap(existing: StoredMemory[], incoming: IncomingMemory[]) {
  return incoming.some((n) => existing.some((e) => sameSubject(e.subject, n.subject)));
}

/** 기억 문장과 대화에 나오는 사람 이름 (고정 가명) */
export function collectPeople(windows: WindowExtraction[], existing: StoredMemory[], incoming: IncomingMemory[]): Person[] {
  const names = new Map<string, string>();
  for (const w of windows) for (const m of w.messages) if (m.role === "user" && m.userKey && !names.has(m.userKey)) names.set(m.userKey, m.author);
  const used = new Set<string>();
  for (const m of [...existing, ...incoming]) if (m.subject.kind === "user") used.add(m.subject.userKey);
  const last = windows.at(-1);
  for (const m of last?.messages ?? []) if (m.userKey) used.add(m.userKey);
  return [...used].sort().map((userKey) => ({ userKey, name: names.get(userKey) ?? userKey }));
}
