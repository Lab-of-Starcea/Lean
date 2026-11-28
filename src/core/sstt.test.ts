import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { buildAliases, listSeoriChats, loadSsttChatMessages, maskSensitive, turnToMessages } from "./sstt.ts";

const base = { id: "t1", user_key: "discord:1", created_at_ms: Date.UTC(2026, 8, 1), completed_at_ms: Date.UTC(2026, 8, 1, 0, 0, 3) };

test("턴 하나를 사용자 메시지와 서리 답장으로 펼친다", () => {
  const msgs = turnToMessages({ ...base, user_text: "안녕", assistant_text: "응" }, new Map([["discord:1", "사용자1"]]));
  assert.deepEqual(
    msgs.map((m) => [m.id, m.role, m.author, m.userKey]),
    [["t1:u", "user", "사용자1", "discord:1"], ["t1:a", "assistant", "서리", undefined]]
  );
  assert.equal(msgs[1]!.createdAt, "2026-09-01T00:00:03.000Z");
});

test("답장이 없거나 빈 턴은 사용자 메시지만 남긴다", () => {
  assert.equal(turnToMessages({ ...base, user_text: "안녕", assistant_text: null }, new Map()).length, 1);
  assert.equal(turnToMessages({ ...base, user_text: " ", assistant_text: "" }, new Map()).length, 0);
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table sstt_turns (id text primary key, bot_id text, chat_id text, user_key text, source text,
      created_at_ms integer, completed_at_ms integer);
    create table sstt_inbound (turn_id text primary key, content_text text default '', resolved_text text default '');
    create table sstt_outcome (turn_id text primary key, assistant_text text default '');
  `);
  const turn = db.prepare("insert into sstt_turns values (?, 'b', ?, ?, ?, ?, ?)");
  const inb = db.prepare("insert into sstt_inbound values (?, ?, ?)");
  const out = db.prepare("insert into sstt_outcome values (?, ?)");
  const add = (id: string, chat: string, user: string, t: number, text: string, reply: string, source = "discord") => {
    turn.run(id, chat, user, source, t, t + 1);
    inb.run(id, text, text);
    out.run(id, reply);
  };
  add("a1", "A", "discord:2", 10, "서리야", "왜");
  add("a2", "A", "discord:1", 20, "밥 먹었어?", "응");
  add("b1", "B", "discord:3", 5, "라피야", "응");
  add("b2", "B", "discord:3", 6, "서리 알아?", "몰라");
  add("c1", "C", "discord:4", 1, "안녕", "안녕");
  add("d1", "D", "studio:1", 1, "서리 테스트", "응", "studio");
  return db;
}

test("서리가 나오고 라피가 안 나오는 Discord 방만 고른다", () => {
  assert.deepEqual(listSeoriChats(fixture()), ["A"]);
});

test("가명은 첫 등장 순으로 고정되고 메시지가 시간순으로 펼쳐진다", () => {
  const db = fixture();
  const aliases = buildAliases(db, ["A"]);
  assert.deepEqual([...aliases], [["discord:2", "사용자1"], ["discord:1", "사용자2"]]);
  const msgs = loadSsttChatMessages(db, "A", aliases);
  assert.deepEqual(msgs.map((m) => `${m.author}:${m.content}`), ["사용자1:서리야", "서리:왜", "사용자2:밥 먹었어?", "서리:응"]);
});

test("연락처와 멘션을 가린다 (결정 17·19)", () => {
  assert.equal(maskSensitive("<@123456789012345678> 야 <@!42> <@&777>"), "[사용자멘션] 야 [사용자멘션] [역할멘션]");
  assert.equal(maskSensitive("번호 010-1234-5678 이나 01012345678, +82 10 1234 5678"), "번호 [전화번호] 이나 [전화번호], [전화번호]");
  assert.equal(maskSensitive("010-****-5678 / a.b@ex.com"), "[전화번호] / [이메일]");
  assert.equal(maskSensitive("2026-09-25 3시, id 1234567890"), "2026-09-25 3시, id 1234567890");
});

test("펼칠 때 마스킹이 적용된다", () => {
  const [u] = turnToMessages({ ...base, user_text: "<@1> 010-1111-2222", assistant_text: null }, new Map());
  assert.equal(u!.content, "[사용자멘션] [전화번호]");
});
