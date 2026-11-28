import { test } from "node:test";
import assert from "node:assert/strict";
import { splitWindows, seededRandom, shuffle } from "./windows.ts";
import type { ChatMessage } from "./types.ts";

const opts = { size: 4, gapHours: 6, minMessages: 2, minUserMessages: 1 };

function msgs(times: number[]): ChatMessage[] {
  return times.map((h, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    author: i % 2 === 0 ? "u" : "bot",
    content: "x",
    createdAt: new Date(Date.UTC(2026, 7, 15) + h * 3600_000).toISOString()
  }));
}

test("6시간 이상 공백에서 구간을 끊는다", () => {
  const w = splitWindows(msgs([0, 1, 2, 9, 10]), opts);
  assert.deepEqual(w.map((x) => x.map((m) => m.id)), [["m0", "m1", "m2"], ["m3", "m4"]]);
});

test("size를 넘으면 잘라서 여러 구간이 된다", () => {
  const w = splitWindows(msgs([0, 0, 0, 0, 0, 0]), opts);
  assert.deepEqual(w.map((x) => x.length), [4, 2]);
});

test("짧거나 사용자 메시지가 부족한 구간은 버린다", () => {
  const w = splitWindows(msgs([0, 9]), opts);
  assert.equal(w.length, 0);
});

test("같은 seed는 같은 순서를 만든다", () => {
  const a = shuffle([1, 2, 3, 4, 5, 6], seededRandom(7));
  const b = shuffle([1, 2, 3, 4, 5, 6], seededRandom(7));
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, [1, 2, 3, 4, 5, 6]);
});
