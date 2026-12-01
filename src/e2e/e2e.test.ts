import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage } from "../modules/extract/types.ts";
import { buildHistory, historyWindows, type RawWindow } from "./history.ts";
import { parseAttribution, parseFacts, parseVerdicts } from "./label.ts";
import { attributionOf, memoryKey, scoreCase, summarize } from "./score.ts";
import type { CaseVerdicts, E2ECase, E2ECaseOutput, StoreAudit } from "./types.ts";

const msg = (id: string, at: string, userKey?: string, content = "안녕"): ChatMessage => ({
  id,
  role: userKey ? "user" : "assistant",
  author: userKey ? `이름${userKey}` : "서리",
  ...(userKey ? { userKey } : {}),
  content,
  createdAt: at
});

const windows: RawWindow[] = [
  { chatId: "roomA", index: 0, messages: [msg("a1", "2026-01-01T00:00:00Z", "u1"), msg("a2", "2026-01-01T00:01:00Z")] },
  { chatId: "roomB", index: 0, messages: [msg("b1", "2026-01-02T00:00:00Z", "u1"), msg("b2", "2026-01-02T00:01:00Z")] },
  { chatId: "roomB", index: 1, messages: [msg("b3", "2026-01-03T00:00:00Z", "u2")] },
  { chatId: "roomA", index: 1, messages: [msg("a3", "2026-01-04T00:00:00Z", "u2")] },
  { chatId: "roomA", index: 2, messages: [msg("a4", "2026-01-05T00:00:00Z", "u1")] }
];

test("히스토리: 먼저 끝난 구간 중 지금 방이거나 말한 사람이 말한 구간만", () => {
  const ws = historyWindows(windows, { now: "2026-01-05T00:00:00Z", chatId: "roomA", speakerKey: "u1" });
  assert.deepEqual(ws.map((w) => `${w.chatId}#${w.index}`), ["roomA#0", "roomB#0", "roomA#1"]);
});

test("히스토리: 길면 오래된 구간부터 덜어 낸다", () => {
  const names = new Map([["u1", "가"], ["u2", "나"]]);
  const full = buildHistory(windows, { now: "2026-01-05T00:00:00Z", chatId: "roomA", speakerKey: "u1", bot: "서리", names }, 1_000_000);
  assert.equal(full.info.windows.length, 3);
  assert.equal(full.info.truncatedBefore, undefined);
  const cut = buildHistory(windows, { now: "2026-01-05T00:00:00Z", chatId: "roomA", speakerKey: "u1", bot: "서리", names }, full.info.chars - 10);
  assert.equal(cut.info.windows.length, 2);
  assert.equal(cut.info.truncatedBefore, "2026-01-02T00:00:00Z");
  assert.ok(!cut.text.includes("[a1]"));
});

test("사실 응답 파싱: id를 다시 매기고 없는 근거 id는 버린다", () => {
  const text = '```json\n{"required":[{"fact":"시험이 다음 주","evidence":["a1","zz"],"why":"후속"}],"allowed":[],"stale":[{"fact":"서울에 산다","current":"부산으로 이사","evidence":["b1"]}],"notes":"","agreed":true}\n```';
  const p = parseFacts(text, new Set(["a1", "b1"]))!;
  assert.equal(p.expected.required[0]!.id, "f1");
  assert.deepEqual(p.expected.required[0]!.evidence, ["a1"]);
  assert.equal(p.expected.stale[0]!.id, "s1");
  assert.equal(p.expected.stale[0]!.current, "부산으로 이사");
  assert.equal(p.agreed, true);
  assert.equal(parseFacts("모르겠다"), null);
});

test("판정, 감사 파싱: 받은 id를 모두 답해야 한다", () => {
  const v = '{"verdicts":[{"id":"m1","verdict":"required","facts":["f1"],"why":"x"},{"id":"m2","verdict":"stale","facts":["s1"],"why":"y"}]}';
  assert.equal(parseVerdicts(v, new Set(["m1", "m2"]))!.get("m2")!.verdict, "stale");
  assert.equal(parseVerdicts(v, new Set(["m1", "m2", "m3"])), null);
  const a = parseAttribution('{"facts":[{"id":"f1","now":[],"past":["h1"]}]}', new Set(["f1"]))!;
  assert.deepEqual(a.get("f1"), { now: [], past: ["h1"] });
});

const golden = (required: string[], stale: string[] = []): E2ECase => ({
  id: "e2e-001",
  source: { snapshot: "s", chatId: "roomA", windowIndex: 2, messageId: "a4" },
  point: { now: "2026-01-05T00:00:00Z", chatId: "roomA", speaker: { userKey: "u1", name: "가" }, people: [], messages: [] },
  history: { windows: [], messages: 0, chars: 0 },
  expected: { required: required.map((id) => ({ id, text: id, evidence: [] })), allowed: [], stale: stale.map((id) => ({ id, text: id, evidence: [], current: "지금" })) },
  labeledBy: "consensus"
});
const u1 = { kind: "user" as const, userKey: "u1" };

test("채점: 필수 도착, 틀린 기억, 무관, 판정 없음", () => {
  const c = golden(["f1", "f2"]);
  const out: E2ECaseOutput = {
    caseId: c.id,
    visibleCount: 10,
    recalled: [
      { id: "r1", gid: "g1", subject: u1, content: "시험", visible: true },
      { id: "r2", gid: "g2", subject: u1, content: "서울", visible: true },
      { id: "r3", gid: "g3", subject: u1, content: "날씨", visible: true },
      { id: "r4", gid: "g4", subject: u1, content: "새 기억", visible: true }
    ]
  };
  const verdict = (content: string, v: "required" | "stale" | "irrelevant", facts: string[] = []) => ({ key: memoryKey(u1, content), subject: u1, content, verdict: v, facts, why: "", model: "m" });
  const vs: CaseVerdicts = { caseId: c.id, verdicts: Object.fromEntries([verdict("시험", "required", ["f1"]), verdict("서울", "stale"), verdict("날씨", "irrelevant")].map((v) => [v.key, v])) };
  const audit: StoreAudit = { caseId: c.id, store: "s", model: "m", facts: { f1: { now: ["v1"], past: [] }, f2: { now: [], past: ["h1"] } }, memories: {} };
  const s = scoreCase(c, out, vs, attributionOf(c, audit));
  assert.deepEqual(s.hit, ["f1"]);
  assert.deepEqual(s.missed, ["f2"]);
  assert.equal(s.stages?.f2, "update");
  assert.equal(s.wrong.length, 1);
  assert.equal(s.irrelevant, 1);
  assert.equal(s.unjudged, 1);
  assert.equal(s.useful, 1);
  const sum = summarize([s]);
  assert.equal(sum.recall, 0.5);
  assert.equal(sum.stages.update, 1);
  assert.equal(sum.stale, 1);
});

test("채점: 빈 시점은 무관이나 틀린 기억이 없어야 정답, 실패는 모두 놓침", () => {
  const empty = golden([]);
  const ok = scoreCase(empty, { caseId: empty.id, visibleCount: 3, recalled: [] }, undefined);
  assert.equal(summarize([ok]).emptyCorrect, 1);
  const failed = scoreCase(golden(["f1"]), { caseId: "e2e-001", visibleCount: 3, recalled: null, error: "x" }, undefined);
  assert.equal(failed.failed, true);
  assert.deepEqual(failed.missed, ["f1"]);
});

test("감사: 옛 사실이 지금 기억에 남아 있으면 센다", () => {
  const c = golden(["f1"], ["s1"]);
  const audit: StoreAudit = { caseId: c.id, store: "s", model: "m", facts: { f1: { now: [], past: [] }, s1: { now: ["v2"], past: [] } }, memories: {} };
  const a = attributionOf(c, audit)!;
  assert.equal(a.missed.f1, "extract");
  assert.deepEqual(a.staleActive, ["s1"]);
});

test("Extract 결정상 저장하지 않는 필수 사실은 점수에서 빼고 따로 센다", () => {
  const c: E2ECase = { ...golden(["f1", "f2"]), policy: { model: "m", facts: { f1: { verdict: "excluded", decision: "15", why: "" }, f2: { verdict: "store", why: "" } } } };
  const verdict = (content: string, facts: string[]) => ({ key: memoryKey(u1, content), subject: u1, content, verdict: "required" as const, facts, why: "", model: "m" });
  const vs: CaseVerdicts = { caseId: c.id, verdicts: Object.fromEntries([verdict("결석 이유", ["f1"])].map((v) => [v.key, v])) };
  const out: E2ECaseOutput = { caseId: c.id, visibleCount: 3, recalled: [{ id: "r1", gid: "g1", subject: u1, content: "결석 이유", visible: true }] };
  const audit: StoreAudit = { caseId: c.id, store: "s", model: "m", facts: { f1: { now: ["v1"], past: [] }, f2: { now: [], past: [] } }, memories: {} };
  const s = scoreCase(c, out, vs, attributionOf(c, audit), audit);
  assert.equal(s.required, 1);
  assert.deepEqual(s.missed, ["f2"]);
  assert.equal(s.recalled, 0);
  assert.equal(s.policyRecalled, 1);
  assert.equal(s.policyStored, 1);
  const off = scoreCase(c, out, vs, undefined, audit, false);
  assert.equal(off.required, 2);
  assert.deepEqual(off.hit, ["f1"]);
});
