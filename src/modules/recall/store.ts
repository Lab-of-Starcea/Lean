// 골든셋 재료: 서리 대화방 구간을 시간 순으로 따라가며 기억 저장소를 만들고, 원하는 시점의 모습을 꺼낸다.
// SPEC.md "케이스 만드는 법". 추출은 Lean Extract 결과(extract-all), 갱신은 Lean Update 결정을 apply.ts로 적용한다.
import type { ChatMessage, ExtractOutput, MemorySubject } from "../extract/types.ts";
import { applyDecisions, type MemoryStatus } from "../update/apply.ts";
import { toIncoming } from "../update/build.ts";
import type { Person, StoredMemory, UpdateDecision, UpdateInput } from "../update/types.ts";
import { sameSubject } from "../update/types.ts";
import type { RecallMemory } from "./types.ts";

export type WindowRecord = { chatId: string; index: number; messages: ChatMessage[]; output: ExtractOutput | null };

export type MemoryState = { at: string; status: MemoryStatus; importance: StoredMemory["importance"]; occurrenceCount: number; updatedAt: string };

export type StoreMemory = Omit<StoredMemory, "id" | "importance" | "occurrenceCount" | "updatedAt"> & {
  gid: string;
  chatId: string;
  /** 시간 순 상태 변화. 첫 항목이 처음 저장된 때 */
  history: MemoryState[];
};

export const windowEnd = (w: WindowRecord) => w.messages.at(-1)?.createdAt ?? "";

/** 이 구간의 갱신이 건드릴 수 있는 주인 열쇠. 같은 열쇠를 가진 구간은 시간 순으로 하나씩 처리해야 한다 */
export function subjectKey(s: MemorySubject, chatId: string) {
  return s.kind === "user" ? `user:${s.userKey}` : s.kind === "channel" ? `channel:${chatId}` : "self";
}
export function windowKeys(w: WindowRecord) {
  return [...new Set((w.output?.memories ?? []).filter((m) => m.content?.trim()).map((m) => subjectKey(m.subject, w.chatId)))];
}

const current = (m: StoreMemory) => m.history.at(-1)!;

/** 같은 주인인가. 대화방 기억은 같은 방이어야 같은 주인이다 */
function sameOwner(m: StoreMemory, s: MemorySubject, chatId: string) {
  return sameSubject(m.subject, s) && (s.kind !== "channel" || m.chatId === chatId);
}

export const MAX_UPDATE_EXISTING = 60;

export type PreparedWindow = { input: UpdateInput; localToGid: Map<string, string> };

/**
 * Lean Update 입력 만들기. 기존 기억은 이번 새 기억과 주인이 같은 active 기억 중 최근 갱신된 순으로 최대 maxExisting개.
 * Erica 지문 갱신은 같은 주인의 기억 전체와 비교했으므로 Infinity를 넘긴다 (끝에서 끝까지 평가, src/e2e/SPEC.md).
 */
export function prepareWindow(store: StoreMemory[], w: WindowRecord, people: Person[], bot: string, maxExisting = MAX_UPDATE_EXISTING): PreparedWindow {
  const incoming = toIncoming(w.output);
  const relevant = store
    .filter((m) => current(m).status === "active" && incoming.some((n) => sameOwner(m, n.subject, w.chatId)))
    .sort((a, b) => current(b).updatedAt.localeCompare(current(a).updatedAt))
    .slice(0, maxExisting)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.gid.localeCompare(b.gid));
  const localToGid = new Map<string, string>();
  const existing: StoredMemory[] = relevant.map((m, i) => {
    const id = `e${i + 1}`;
    localToGid.set(id, m.gid);
    const s = current(m);
    return { id, subject: m.subject, content: m.content, category: m.category, importance: s.importance, occurrenceCount: s.occurrenceCount, createdAt: m.createdAt, updatedAt: s.updatedAt };
  });
  const keys = new Set<string>();
  for (const m of w.messages) if (m.userKey) keys.add(m.userKey);
  for (const m of [...existing, ...incoming]) if (m.subject.kind === "user") keys.add(m.subject.userKey);
  return {
    input: { bot: { name: bot }, now: windowEnd(w), people: people.filter((p) => keys.has(p.userKey)), existing, incoming, messages: w.messages },
    localToGid
  };
}

/** 갱신 결정을 저장소에 반영한다 (저장소 배열을 바꾼다). 새로 생긴 기억 수를 돌려준다 */
export function applyWindow(store: StoreMemory[], w: WindowRecord, prep: PreparedWindow, decisions: UpdateDecision[]) {
  const at = windowEnd(w);
  const byGid = new Map(store.map((m) => [m.gid, m]));
  const { memories } = applyDecisions(prep.input.existing, prep.input.incoming, decisions, at);
  let created = 0;
  for (const m of memories) {
    const state: MemoryState = { at, status: m.status, importance: m.importance, occurrenceCount: m.occurrenceCount, updatedAt: m.updatedAt };
    const gid = prep.localToGid.get(m.id);
    if (gid) {
      const target = byGid.get(gid)!;
      const prev = current(target);
      if (prev.status !== state.status || prev.importance !== state.importance || prev.occurrenceCount !== state.occurrenceCount || prev.updatedAt !== state.updatedAt) target.history.push(state);
      continue;
    }
    store.push({
      gid: `${w.chatId}:${w.index}:${++created}`,
      chatId: w.chatId,
      subject: m.subject,
      content: m.content,
      category: m.category,
      createdAt: at,
      history: [state]
    });
  }
  return created;
}

/** t 직전의 저장소 모습 (t보다 먼저 저장되고, t 직전 상태가 active인 기억) */
export function snapshotAt(store: StoreMemory[], t: string) {
  const out: Array<StoreMemory & { state: MemoryState }> = [];
  for (const m of store) {
    if (!(m.createdAt < t)) continue;
    const state = [...m.history].reverse().find((h) => h.at < t);
    if (state?.status === "active") out.push({ ...m, state });
  }
  return out;
}

/**
 * 보이는 범위 (Erica recall.ts의 visibilityFilter와 같다, LABELING.md 결정 1).
 * 개인 기억은 지금 말한 사람 것만, 대화방 기억은 이 방 것만, 서리 자신의 기억은 언제나.
 */
export function isVisible(m: { subject: MemorySubject; chatId: string }, chatId: string, speakerKey: string) {
  if (m.subject.kind === "user") return m.subject.userKey === speakerKey;
  if (m.subject.kind === "channel") return m.chatId === chatId;
  return true;
}

/** 스냅샷을 케이스용 기억 목록으로. 처음 저장된 순서대로 prefix+번호를 붙인다 */
export function toRecallMemories(items: Array<StoreMemory & { state: MemoryState }>, prefix: string): Array<RecallMemory & { gid: string }> {
  return [...items]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.gid.localeCompare(b.gid))
    .map((m, i) => ({
      id: `${prefix}${i + 1}`,
      gid: m.gid,
      subject: m.subject,
      chatId: m.chatId,
      content: m.content,
      category: m.category,
      importance: m.state.importance,
      occurrenceCount: m.state.occurrenceCount,
      createdAt: m.createdAt,
      updatedAt: m.state.updatedAt
    }));
}
