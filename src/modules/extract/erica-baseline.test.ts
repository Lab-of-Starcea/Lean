import { test } from "node:test";
import assert from "node:assert/strict";
import { buildEricaPrompt, parseEricaOutput, type EricaFilters } from "./erica-baseline.ts";
import type { ExtractInput } from "./types.ts";

const filters: EricaFilters = {
  redactMemoryPii: (t) => t.replace(/010-\d{4}-\d{4}/g, "[전화번호]"),
  isMemorySafe: (t) => !t.includes("위험")
};

const at = "2026-09-01T00:00:00.000Z";
const multi: ExtractInput = {
  bot: { name: "서리" },
  messages: [
    { id: "m1", role: "user", author: "가", userKey: "u:a", content: "안녕", createdAt: at },
    { id: "m2", role: "user", author: "나", userKey: "u:b", content: "하이", createdAt: at },
    { id: "m3", role: "assistant", author: "서리", content: "반가워", createdAt: at }
  ]
};

test("프롬프트에 userKey가 화자 옆에 붙고 이전 맥락은 없음으로 들어간다", () => {
  const { system, user } = buildEricaPrompt(multi);
  assert.match(system, /봇 "서리"의 대화 맥락/);
  assert.match(user, /가 \[userKey=u:a\]: 안녕/);
  assert.match(user, /서리: 반가워/);
  assert.match(user, /기존 핵심 사실: 없음/);
});

test("Erica 후처리: 귀속, 다인원 무주 후보 버림, 안전 필터, PII 가림, 5개 상한", () => {
  const cands = [
    { title: "t", content: "가는 고양이를 좋아한다", importance: 4, subjectUserKey: "u:a" },
    { title: "t", content: "주인 없음", importance: 3, subjectUserKey: null },
    { title: "t", content: "모두 같이 정함", importance: 9, scope: "channel_shared" },
    { title: "t", content: "위험한 내용", subjectUserKey: "u:b" },
    { title: "", content: "제목 없음" },
    { title: "t", content: "번호 010-1234-5678", subjectUserKey: "u:b" },
    { title: "t", content: "여섯째", subjectUserKey: "u:b" },
    { title: "t", content: "일곱째", subjectUserKey: "u:b" }
  ];
  const text = `설명\n${JSON.stringify({ summary: "요약", newFacts: ["사실"], memoryCandidates: cands })}\n끝`;
  const r = parseEricaOutput(text, multi, filters);
  assert.equal(r.parsedOk, true);
  const contents = r.output!.memories.map((m) => m.content);
  assert.deepEqual(contents, ["가는 고양이를 좋아한다", "모두 같이 정함", "번호 [전화번호]"]);
  assert.deepEqual(r.output!.memories[0]!.subject, { kind: "user", userKey: "u:a" });
  assert.deepEqual(r.output!.memories[1]!.subject, { kind: "channel" });
  assert.equal(r.output!.memories[1]!.importance, 5);
  const reasons = r.dropped.map((d) => d.reason).sort();
  assert.deepEqual(reasons, ["empty_title_or_content", "no_owner_in_multi_user", "over_limit_5", "over_limit_5", "unsafe"]);
});

test("1인 대화면 subjectUserKey가 없어도 그 사람에게 귀속된다", () => {
  const solo: ExtractInput = { bot: { name: "서리" }, messages: multi.messages.filter((m) => m.userKey !== "u:b") };
  const text = JSON.stringify({ summary: "s", memoryCandidates: [{ title: "t", content: "c" }] });
  const r = parseEricaOutput(text, solo, filters);
  assert.deepEqual(r.output!.memories[0]!.subject, { kind: "user", userKey: "u:a" });
  assert.equal(r.output!.memories[0]!.importance, 3);
});

test("JSON이 없으면 output은 null", () => {
  const r = parseEricaOutput("미안, 못 하겠어", multi, filters);
  assert.equal(r.output, null);
  assert.equal(r.parsedOk, false);
});
