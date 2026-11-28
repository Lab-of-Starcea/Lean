import assert from "node:assert/strict";
import { test } from "node:test";
import { applyDecisions, reinforcedImportance } from "./apply.ts";
import { accumulateStore, hasSubjectOverlap, toIncoming } from "./build.ts";
import { ericaUpdate, memoryFingerprint } from "./erica-baseline.ts";
import { buildLeanUpdatePrompt, parseLeanUpdateOutput } from "./lean.ts";
import { scoreCase, summarize } from "./score.ts";
import type { GoldenUpdateCase, IncomingMemory, StoredMemory } from "./types.ts";

const T = "2026-09-01T00:00:00.000Z";
const NOW = "2026-09-10T12:00:00.000Z";
const u = (userKey: string) => ({ kind: "user" as const, userKey });

const existing: StoredMemory[] = [
  { id: "e1", subject: u("k1"), content: "사용자1은 서울에 산다.", category: "identity", importance: 3, occurrenceCount: 1, createdAt: T, updatedAt: T },
  { id: "e2", subject: u("k1"), content: "사용자1은 민트초코를 싫어한다.", category: "preference", importance: 3, occurrenceCount: 2, createdAt: T, updatedAt: T },
  { id: "e3", subject: u("k2"), content: "사용자2는 고양이를 키운다.", category: "identity", importance: 3, occurrenceCount: 1, createdAt: T, updatedAt: T }
];
const incoming: IncomingMemory[] = [
  { id: "n1", subject: u("k1"), content: "사용자1은 부산으로 이사했다.", category: "identity", importance: 3, evidence: ["m1"] },
  { id: "n2", subject: u("k1"), content: "사용자1은 민트초코를 싫어한다!", category: "preference", importance: 2, evidence: ["m2"] },
  { id: "n3", subject: u("k2"), content: "사용자2가 예전 이야기를 잊어 달라고 했다.", category: "boundary", importance: 4, evidence: ["m3"] },
  { id: "n4", subject: u("k1"), content: "사용자1은 민트초코를 싫어한다", category: "preference", importance: 2, evidence: ["m4"] }
];

function golden(): GoldenUpdateCase {
  return {
    id: "up-test",
    source: { snapshot: "x", chatId: "c", windowIndex: 1, extractRun: "r" },
    input: { bot: { name: "서리" }, now: NOW, people: [{ userKey: "k1", name: "사용자1" }, { userKey: "k2", name: "사용자2" }], existing, incoming, messages: [] },
    expected: [
      { incoming: "n1", action: "revise", targets: ["e1"], content: "사용자1은 부산에 산다." },
      { incoming: "n2", action: "reinforce", targets: ["e2"] },
      { incoming: "n3", action: "forget", targets: ["e3"] },
      { incoming: "n4", action: "skip", targets: [], alsoAccept: [{ action: "reinforce", targets: ["e2"] }] }
    ],
    labeledBy: "human"
  };
}

test("결정 2: 반복 강화 중요도", () => {
  assert.equal(reinforcedImportance(1, 1, 2), 2);
  assert.equal(reinforcedImportance(1, 2, 3), 3);
  assert.equal(reinforcedImportance(4, 2, 2), 4);
});

test("applyDecisions: revise는 대체, forget은 잊음 + 경계 기억, reinforce는 횟수", () => {
  const { memories, notes } = applyDecisions(existing, incoming, golden().expected, NOW);
  assert.deepEqual(notes, []);
  const e1 = memories.find((m) => m.id === "e1")!;
  const e2 = memories.find((m) => m.id === "e2")!;
  const e3 = memories.find((m) => m.id === "e3")!;
  assert.equal(e1.status, "superseded");
  const revised = memories.find((m) => m.id === e1.supersededBy)!;
  assert.equal(revised.content, "사용자1은 부산에 산다.");
  assert.equal(revised.occurrenceCount, 2);
  assert.equal(e2.occurrenceCount, 3);
  assert.equal(e2.importance, 3);
  assert.equal(e3.status, "forgotten");
  assert.ok(memories.some((m) => m.sourceIncoming === "n3" && m.category === "boundary" && m.status === "active"));
  assert.equal(existing[0]!.occurrenceCount, 1, "입력은 바뀌지 않는다");
});

test("Erica 기준선: 지문 같으면 reinforce, 배치 안 중복은 skip, 나머지 add", () => {
  assert.equal(memoryFingerprint("사용자1은 민트초코를 싫어한다!"), memoryFingerprint("사용자1은  민트초코를 싫어한다"));
  const out = ericaUpdate(golden().input);
  assert.deepEqual(out.decisions.map((d) => [d.action, d.targets]), [
    ["add", []],
    ["reinforce", ["e2"]],
    ["add", []],
    ["skip", []]
  ]);
});

test("채점: 정확도, 훼손, 중복, 잊기 실패, alsoAccept", () => {
  const g = golden();
  const s = scoreCase(g, {
    decisions: [
      { incoming: "n1", action: "add", targets: [] },
      { incoming: "n2", action: "revise", targets: ["e2"], content: "x" },
      { incoming: "n3", action: "forget", targets: ["e1"] },
      { incoming: "n4", action: "reinforce", targets: ["e2"] }
    ]
  });
  assert.deepEqual(s.outcomes.map((o) => o.correct), [false, false, false, true]);
  const sum = summarize([s]);
  assert.equal(sum.duplicateLeft, 1); // n1
  assert.equal(sum.damaging, 2); // n2 (정답 reinforce인데 revise), n3 (대상 틀림)
  assert.equal(sum.forgetMissed, 0);
  assert.equal(sum.accuracy, 0.25);
  assert.equal(sum.byAction.revise.recall, 0);
});

test("채점: alsoAccept의 revise·forget은 인정하지 않는다", () => {
  const g = golden();
  g.expected[1] = { incoming: "n2", action: "reinforce", targets: ["e2"], alsoAccept: [{ action: "revise", targets: ["e2"] }] };
  const s = scoreCase(g, { decisions: [{ incoming: "n2", action: "revise", targets: ["e2"], content: "x" }] });
  assert.equal(s.outcomes[1]!.correct, false);
  assert.equal(s.outcomes[1]!.damaging, true); // 정답이 강화인데 수정했으니 훼손으로 센다
});

test("채점: 강화로 인정되는 기억을 지우면 훼손이다", () => {
  const g = golden();
  g.expected[2] = { incoming: "n3", action: "forget", targets: [], alsoAccept: [{ action: "reinforce", targets: ["e3"] }] };
  const s = scoreCase(g, { decisions: [{ incoming: "n3", action: "forget", targets: ["e3"] }] });
  assert.equal(s.outcomes[2]!.correct, false);
  assert.equal(s.outcomes[2]!.damaging, true);
});

test("채점: 파싱 실패와 형식 오류", () => {
  const g = golden();
  assert.equal(scoreCase(g, null).parseFailed, true);
  const s = scoreCase(g, { decisions: [{ incoming: "n1", action: "revise", targets: ["e9"] }] });
  assert.ok(s.formatErrors.some((e) => e.includes("없는 대상")));
  assert.ok(s.formatErrors.some((e) => e.includes("content 없음")));
  assert.ok(s.formatErrors.some((e) => e.includes("결정 누락: n2")));
  assert.equal(summarize([s]).byAction.forget.recall, 0);
});

test("기존 기억 쌓기: 지문이 같으면 합치고 e번호를 붙인다", () => {
  const w = (index: number, at: string, contents: string[]) => ({
    index,
    messages: [{ id: `m${index}`, role: "user" as const, author: "사용자1", userKey: "k1", content: "", createdAt: at }],
    output: { memories: contents.map((content) => ({ subject: u("k1"), content, category: "event" as const, importance: 2 as const, evidence: [] })) }
  });
  const store = accumulateStore([w(1, "2026-09-02T00:00:00Z", ["B", "C"]), w(0, "2026-09-01T00:00:00Z", ["A"]), w(2, "2026-09-03T00:00:00Z", ["a!"])], 2);
  assert.deepEqual(store.map((m) => [m.id, m.content, m.occurrenceCount]), [["e1", "A", 2], ["e2", "C", 1]]);
  const inc = toIncoming(w(3, NOW, ["D"]).output);
  assert.equal(inc[0]!.id, "n1");
  assert.equal(hasSubjectOverlap(store, inc), true);
});

test("Lean 프롬프트와 파싱", () => {
  const { user } = buildLeanUpdatePrompt(golden().input, "{{BOT}}");
  assert.match(user, /e1 \| 사용자1 \| identity/);
  assert.match(user, /n3 \| 사용자2 \| boundary/);
  const r = parseLeanUpdateOutput('```json\n{"decisions":[{"new":"n1","action":"revise","targets":["e1"],"content":"부산"},{"new":"n2","action":"add","targets":["e2"]}]}\n```');
  assert.deepEqual(r.output!.decisions, [
    { incoming: "n1", action: "revise", targets: ["e1"], content: "부산" },
    { incoming: "n2", action: "add", targets: [] }
  ]);
  assert.equal(parseLeanUpdateOutput("nope").output, null);
});
