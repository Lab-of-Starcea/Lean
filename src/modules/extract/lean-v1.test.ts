import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLeanV1Prompt, extractJson, formatKst, parseLeanV1Output } from "./lean-v1.ts";
import type { ExtractInput } from "./types.ts";

// 가상의 대화 (실제 데이터 아님)
const input: ExtractInput = {
  bot: { name: "서리" },
  messages: [
    { id: "msg-aaa", role: "user", author: "하늘 [LV.5]", userKey: "discord:111", content: "나 민트초코 진짜 싫어", createdAt: "2026-09-18T12:03:00Z" },
    { id: "msg-bbb", role: "assistant", author: "서리", content: "헐 왜~", createdAt: "2026-09-18T12:03:30Z" },
    { id: "msg-ccc", role: "user", author: "민준", userKey: "discord:222", content: "다음 주 금요일에\n시험임", createdAt: "2026-09-18T12:04:00Z" },
    { id: "msg-ddd", role: "user", author: "하늘", userKey: "discord:111", content: "긁?", createdAt: "2026-09-18T12:05:00Z" }
  ]
};

test("한국 시간과 요일로 표시한다", () => {
  assert.equal(formatKst("2026-09-18T12:03:00Z"), "2026-09-18(금) 21:03");
  assert.equal(formatKst("2026-09-18T16:00:00Z"), "2026-09-19(토) 01:00");
});

test("메시지는 m번호, 사용자는 u번호로 보이고 refs로 되돌릴 수 있다", () => {
  const { system, user, refs } = buildLeanV1Prompt(input, "봇 {{BOT}}, {{BOT}}는 금지");
  assert.equal(system, "봇 서리, 서리는 금지");
  assert.match(user, /^m1 \| 2026-09-18\(금\) 21:03 \| u1 하늘 \[LV\.5\]: 나 민트초코 진짜 싫어$/m);
  assert.match(user, /^m2 \| .* \| 나\(서리\): 헐 왜~$/m);
  assert.match(user, /^m3 \| .* \| u2 민준: 다음 주 금요일에 ⏎ 시험임$/m);
  assert.match(user, /- u1: 하늘 \[LV\.5\] \/ 하늘/);
  assert.equal(refs.messageIds.get("m4"), "msg-ddd");
  assert.equal(refs.speakers.get("u2"), "discord:222");
  // 실제 id·userKey는 프롬프트에 드러나지 않는다
  assert.doesNotMatch(user, /msg-aaa|discord:111/);
});

test("실제 프롬프트 파일에 캐릭터 이름이 채워진다", () => {
  const { system } = buildLeanV1Prompt(input);
  assert.doesNotMatch(system, /\{\{BOT\}\}/);
  assert.match(system, /"서리"의 장기 기억/);
});

test("응답을 ExtractOutput으로 바꾸며 번호를 실제 id·userKey로 되돌린다", () => {
  const { refs } = buildLeanV1Prompt(input, "");
  const raw = JSON.stringify({
    memories: [
      { subject: "u1", category: "preference", importance: 3, content: "하늘은 민트초코를 싫어한다.", evidence: ["m1"] },
      { subject: "u2", category: "plan", importance: "3", content: "민준은 2026-09-25경 시험이 있다.", evidence: ["m3", "3"] },
      { subject: "channel", category: "event", importance: 2, content: "x", evidence: ["msg-ddd"] }
    ]
  });
  const r = parseLeanV1Output(raw, refs);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.notes, []);
  assert.deepEqual(r.output!.memories[0], {
    subject: { kind: "user", userKey: "discord:111" },
    category: "preference",
    importance: 3,
    content: "하늘은 민트초코를 싫어한다.",
    evidence: ["msg-aaa"]
  });
  assert.equal(r.output!.memories[1]!.importance, 3);
  assert.deepEqual(r.output!.memories[1]!.evidence, ["msg-ccc"]); // 중복 제거
  assert.deepEqual(r.output!.memories[2]!.subject, { kind: "channel" });
  assert.deepEqual(r.output!.memories[2]!.evidence, ["msg-ddd"]);
});

test("모르는 번호는 고치지 않고 그대로 넘겨 채점기가 잡게 한다", () => {
  const { refs } = buildLeanV1Prompt(input, "");
  const r = parseLeanV1Output('{"memories":[{"subject":"u9","category":"identity","importance":4,"content":"y","evidence":["m99"]}]}', refs);
  assert.deepEqual(r.output!.memories[0]!.subject, { kind: "user", userKey: "u9" });
  assert.deepEqual(r.output!.memories[0]!.evidence, ["m99"]);
  assert.equal(r.notes.length, 2);
});

test("빈 결과, 코드펜스, 파싱 실패", () => {
  const { refs } = buildLeanV1Prompt(input, "");
  assert.deepEqual(parseLeanV1Output('{"memories":[]}', refs).output, { memories: [] });
  assert.deepEqual(parseLeanV1Output('```json\n{"memories":[]}\n```', refs).output, { memories: [] });
  assert.equal(parseLeanV1Output('{"memories":[', refs).error, "json_parse_failed");
  assert.equal(parseLeanV1Output('{"items":[]}', refs).error, "memories_not_array");
  assert.deepEqual(extractJson('설명 {"a":1} 끝'), { a: 1 });
});
