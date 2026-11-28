import { test } from "node:test";
import assert from "node:assert/strict";
import { validateGoldenCase } from "./golden.ts";
import type { GoldenCase } from "./types.ts";

function golden(evidence?: string[]): GoldenCase {
  return {
    id: "me-001",
    source: { snapshot: "x", chatId: "c", fromMessageId: "t1:u", toMessageId: "t1:a" },
    input: {
      bot: { name: "서리" },
      messages: [
        { id: "t1:u", role: "user", author: "사용자1", userKey: "discord:1", content: "a", createdAt: "2026-09-01T00:00:00.000Z" },
        { id: "t1:a", role: "assistant", author: "서리", content: "b", createdAt: "2026-09-01T00:00:01.000Z" }
      ]
    },
    expected: [{ subjectUserKey: "discord:1", content: "사용자1은 고양이를 키운다.", importanceRange: [3, 3], ...(evidence ? { evidence } : {}) }],
    mustNot: [],
    labeledBy: "draft"
  };
}

test("evidence는 선택이고, 있으면 구간 안의 메시지 id여야 한다", () => {
  assert.deepEqual(validateGoldenCase(golden()), []);
  assert.deepEqual(validateGoldenCase(golden(["t1:u"])), []);
  assert.equal(validateGoldenCase(golden(["nope"])).length, 1);
});
