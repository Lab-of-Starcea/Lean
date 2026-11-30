import assert from "node:assert/strict";
import { test } from "node:test";
import { capWeakRecallHits, ericaRecall, isExpired, memoryRecallScore } from "./erica-baseline.ts";
import { disagreements, mergeAgreed, parseLabel } from "./label.ts";
import { parseLeanRecallOutput } from "./lean.ts";
import { scoreCase, summarize } from "./score.ts";
import { applyWindow, isVisible, prepareWindow, snapshotAt, windowKeys, type StoreMemory, type WindowRecord } from "./store.ts";
import type { GoldenRecallCase, RecallInput, RecallMemory } from "./types.ts";

const msg = (id: string, at: string, userKey = "u1") => ({ id, role: "user" as const, author: "사용자1", userKey, content: id, createdAt: at });
const mem = (content: string, subject: StoredSubject = { kind: "user", userKey: "u1" }, importance: 1 | 2 | 3 | 4 | 5 = 3) => ({ subject, content, category: "event" as const, importance, evidence: [] });
type StoredSubject = { kind: "user"; userKey: string } | { kind: "channel" } | { kind: "self" };

test("저장소 재생: 갱신과 시점 스냅샷", () => {
  const store: StoreMemory[] = [];
  const w1: WindowRecord = { chatId: "c1", index: 0, messages: [msg("a", "2026-01-01T00:00:00Z")], output: { memories: [mem("다음 주 시험"), mem("방 규칙", { kind: "channel" })] } };
  assert.deepEqual(windowKeys(w1).sort(), ["channel:c1", "user:u1"]);
  const p1 = prepareWindow(store, w1, [{ userKey: "u1", name: "사용자1" }], "서리");
  assert.equal(p1.input.existing.length, 0);
  applyWindow(store, w1, p1, [
    { incoming: "n1", action: "add", targets: [] },
    { incoming: "n2", action: "add", targets: [] }
  ]);
  assert.equal(store.length, 2);

  const w2: WindowRecord = { chatId: "c2", index: 0, messages: [msg("b", "2026-01-10T00:00:00Z")], output: { memories: [mem("시험 끝남")] } };
  const p2 = prepareWindow(store, w2, [], "서리");
  // 다른 방의 대화방 기억은 기존 기억에 넣지 않는다
  assert.deepEqual(p2.input.existing.map((m) => m.content), ["다음 주 시험"]);
  applyWindow(store, w2, p2, [{ incoming: "n1", action: "revise", targets: ["e1"], content: "시험이 끝났다" }]);

  const before = snapshotAt(store, "2026-01-05T00:00:00Z").map((m) => m.content).sort();
  assert.deepEqual(before, ["다음 주 시험", "방 규칙"]);
  const after = snapshotAt(store, "2026-01-11T00:00:00Z").map((m) => m.content).sort();
  assert.deepEqual(after, ["방 규칙", "시험이 끝났다"]);
  // 같은 시각에 저장된 것은 아직 보이지 않는다
  assert.equal(snapshotAt(store, "2026-01-01T00:00:00Z").length, 0);
});

test("보이는 범위: 말한 사람 개인 기억, 이 방 기억, 서리 기억", () => {
  assert.equal(isVisible({ subject: { kind: "user", userKey: "u1" }, chatId: "c9" }, "c1", "u1"), true);
  assert.equal(isVisible({ subject: { kind: "user", userKey: "u2" }, chatId: "c1" }, "c1", "u1"), false);
  assert.equal(isVisible({ subject: { kind: "channel" }, chatId: "c2" }, "c1", "u1"), false);
  assert.equal(isVisible({ subject: { kind: "self" }, chatId: "c2" }, "c1", "u1"), true);
});

const rm = (id: string, importance: 1 | 2 | 3 | 4 | 5 = 3, updatedAt = "2026-01-01T00:00:00Z"): RecallMemory => ({
  id, subject: { kind: "user", userKey: "u1" }, chatId: "c1", content: id, category: "event", importance, occurrenceCount: 1, createdAt: updatedAt, updatedAt
});
const input = (memories: RecallMemory[], text = "오늘 시험 끝났어"): RecallInput => ({
  bot: { name: "서리" }, now: "2026-01-02T00:00:00Z", chatId: "c1", speaker: { userKey: "u1", name: "사용자1" }, people: [], messages: [{ ...msg("q", "2026-01-02T00:00:00Z"), content: text }], memories
});

test("Erica 점수 식과 제한", () => {
  assert.equal(memoryRecallScore({ semantic: 1, importance: 5, occurrenceCount: 16, updatedAt: "2026-01-01T00:00:00Z", now: "2026-01-01T00:00:00Z" }).toFixed(2), "1.00");
  assert.deepEqual(capWeakRecallHits([1, 2, 1, 3, 2].map((importance, i) => ({ importance, i })), 5).map((x) => x.i), [0, 1, 3]);
  assert.equal(isExpired(rm("a", 1, "2026-01-01T00:00:00Z"), "2026-01-20T00:00:00Z"), true);
  assert.equal(isExpired(rm("a", 3, "2025-01-01T00:00:00Z"), "2026-01-20T00:00:00Z"), false);
  const vec: Record<string, number[]> = { query: [1, 0], r1: [1, 0], r2: [0, 1], r3: [0.9, 0.1] };
  const { output } = ericaRecall(input([rm("r1"), rm("r2"), rm("r3")]), (k) => vec[k]!);
  assert.deepEqual(output.ids, ["r1", "r3"]);
  // 4글자 이하 메시지는 문턱 0.45
  const short = ericaRecall(input([rm("r1"), rm("r2")], "ㅇㅇ"), (k) => (k === "query" ? [0.3, 0.954] : vec[k]!));
  assert.deepEqual(short.output.ids, ["r2"]);
});

test("라벨 파싱, 갈림, 합치기", () => {
  const visible = new Set(["r1", "r2", "r3", "r4"]);
  const a = parseLabel('{"required":[{"ids":["r1"],"why":"후속"},{"ids":["r2","r9"]}],"allowed":["r3"],"notes":""}', visible)!;
  assert.deepEqual(a.expected, { required: [["r1"], ["r2"]], allowed: ["r3"] });
  const b = { required: [["r1"]], allowed: ["r2"] };
  assert.deepEqual(disagreements(a.expected, b), []);
  assert.deepEqual(mergeAgreed(a.expected, b), { required: [["r1"]], allowed: ["r2", "r3"] });
  assert.deepEqual(disagreements(a.expected, { required: [["r4"]], allowed: [] }), ["r1", "r2", "r4"]);
  assert.deepEqual(mergeAgreed({ required: [["r1", "r2"]], allowed: [] }, { required: [["r1"], ["r2"]], allowed: [] }), { required: [["r1", "r2"]], allowed: [] });
});

test("채점: recall, precision, 빈 시점, 누출", () => {
  const g: GoldenRecallCase = {
    id: "rc-001",
    source: { snapshot: "s", chatId: "c1", windowIndex: 0, messageId: "q", storeRun: "x" },
    input: input([rm("r1"), rm("r2"), rm("r3"), rm("r4")]),
    hidden: [{ ...rm("x1"), subject: { kind: "user", userKey: "u2" } }],
    expected: { required: [["r1", "r2"], ["r3"]], allowed: ["r4"] },
    labeledBy: "consensus"
  };
  const s = scoreCase(g, { ids: ["r2", "r4", "x1"] });
  assert.equal(s.requiredHit, 1);
  assert.deepEqual(s.missed, [["r3"]]);
  assert.equal(s.useful, 2);
  assert.deepEqual(s.leaks, ["x1"]);
  const empty = scoreCase({ ...g, id: "rc-002", expected: { required: [], allowed: ["r4"] } }, { ids: ["r4"] });
  const sum = summarize([s, empty]);
  assert.equal(sum.emptyCorrect, 1);
  assert.equal(sum.recall, 0.5);
  assert.equal(sum.leaks, 1);
  assert.deepEqual(parseLeanRecallOutput('```json\n{"ids":["r1"," r2"]}\n```').output, { ids: ["r1", "r2"] });
});
