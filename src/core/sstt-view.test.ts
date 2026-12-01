import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { NO_CHAT, buildViewIndex, loadChatTurns, maskForView, maskJson, presentChats, searchTurns } from "./sstt-view.ts";

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table sstt_turns (id text primary key, bot_id text, chat_id text, user_key text, source text, status text,
      discord_message_id text, guild_id text, channel_id text, created_at_ms integer, completed_at_ms integer);
    create table sstt_inbound (turn_id text primary key, content_text text default '', resolved_text text default '',
      raw_json text default '{}', accepted_json text default '{}', ignored_json text default '[]');
    create table sstt_outcome (turn_id text primary key, user_message_id text, assistant_message_id text, prompt_run_id text,
      usage_event_id text, assistant_text text default '', command text, side_effects_json text default '{}', error_json text);
    create table sstt_media (id text primary key, turn_id text, kind text, source_url text default '', mime text, name text,
      bytes integer, sha256 text, local_path text, downloaded integer default 0, error text);
  `);
  const turn = db.prepare("insert into sstt_turns values (?, 'b', ?, ?, ?, ?, null, ?, null, ?, ?)");
  const inb = db.prepare("insert into sstt_inbound (turn_id, content_text, resolved_text) values (?, ?, ?)");
  const out = db.prepare("insert into sstt_outcome (turn_id, assistant_text, side_effects_json) values (?, ?, ?)");
  const fx = (key: string, score: number, delta: number) =>
    JSON.stringify({ writebacks: { affinity: { status: "updated", userKey: key, score, delta, stageLabel: "어색한 사이" }, boundary: { state: "guarded" } }, modelId: "m", route: "llm" });
  const add = (id: string, chat: string | null, user: string, t: number, text: string, reply: string | null, opts: { source?: string; status?: string } = {}) => {
    turn.run(id, chat, user, opts.source ?? "discord", opts.status ?? (reply === null ? "inbound_only" : "completed"), chat ? "123456789012345678" : null, t, reply === null ? null : t + 1);
    inb.run(id, text, text);
    if (reply !== null) out.run(id, reply, fx(user, -5, 1));
  };
  add("a1", "A", "discord:2", 10, "서리야 010-1234-5678", "왜");
  add("a2", "A", "discord:1", 20, "밥 먹었어? 1234567890123456789", "응");
  add("b1", "B", "discord:3", 5, "라피야", "응");
  add("c1", "C", "discord:4", 1, "서리 라피 둘 다", "응");
  add("d1", "D", "discord:5", 2, "안녕", "", { status: "blocked" });
  add("s1", "S", "studio:local", 3, "서리 테스트", "응", { source: "studio" });
  add("n1", null, "discord:6", 30, "답 없는 말", null);
  db.prepare("insert into sstt_media (id, turn_id, kind, mime, name, bytes) values ('m1', 'a2', 'image', 'image/png', 'photo.png', 10)").run();
  return db;
}

test("대화방을 서리, 라피, 섞임, 이름 없음, 스튜디오, 답 없는 턴으로 묶는다", () => {
  const index = buildViewIndex(fixture());
  const byGroup = Object.fromEntries(index.chats.map((c) => [c.group, index.chatIds.get(c.key)]));
  assert.deepEqual(byGroup, { 서리: "A", 라피: "B", 섞임: "C", "이름 없음": "D", 스튜디오: "S", "답 없는 턴": null });
  assert.equal(index.chats.find((c) => c.group === "답 없는 턴")?.key, NO_CHAT);
  assert.equal(index.totals.chats, 5);
});

test("가명은 골든셋처럼 서리 대화방 사용자부터 매기고 나머지는 이어서 매긴다", () => {
  const index = buildViewIndex(fixture());
  assert.equal(index.aliases.get("discord:2"), "사용자1");
  assert.equal(index.aliases.get("discord:1"), "사용자2");
  assert.equal(index.aliases.get("discord:4"), "사용자3");
  const seori = presentChats(index).find((c) => c.group === "서리")!;
  assert.deepEqual(seori.users, ["사용자1", "사용자2"]);
  assert.deepEqual(presentChats(index, { raw: true }).find((c) => c.group === "서리")!.users, ["discord:2", "discord:1"]);
});

test("턴은 기본으로 가명과 가린 글, raw면 원래 값", () => {
  const db = fixture();
  const index = buildViewIndex(db);
  const key = index.chats.find((c) => c.group === "서리")!.key;
  const [t1, t2] = loadChatTurns(db, index, key)!;
  assert.equal(t1!.user, "사용자1");
  assert.equal(t1!.userText, "서리야 [전화번호]");
  assert.equal(t1!.where, null);
  assert.deepEqual(t1!.affinity, { score: -5, delta: 1, stage: "어색한 사이", status: "updated" });
  assert.equal(t1!.boundary, "guarded");
  assert.ok(!t1!.sideEffects!.includes("discord:2") && t1!.sideEffects!.includes("사용자1"));
  assert.equal(t2!.userText, "밥 먹었어? [id]");
  assert.deepEqual(t2!.media, [{ kind: "image", name: null, mime: "image/png", bytes: 10 }]);
  const raw = loadChatTurns(db, index, key, { raw: true })!;
  assert.equal(raw[0]!.user, "discord:2");
  assert.equal(raw[0]!.userText, "서리야 010-1234-5678");
  assert.equal(raw[0]!.where?.guildId, "123456789012345678");
  assert.equal(raw[1]!.media[0]!.name, "photo.png");
  assert.equal(loadChatTurns(db, index, "nope"), null);
  assert.equal(loadChatTurns(db, index, NO_CHAT)!.length, 1);
});

test("검색은 가린 모드에서 가린 글에서만 찾는다", () => {
  const db = fixture();
  const index = buildViewIndex(db);
  assert.deepEqual(searchTurns(db, index, "밥").map((h) => [h.turnId, h.side, h.user]), [["a2", "user", "사용자2"]]);
  assert.equal(searchTurns(db, index, "010-1234").length, 0);
  assert.equal(searchTurns(db, index, "010-1234", { raw: true }).length, 1);
  assert.equal(searchTurns(db, index, "왜")[0]!.side, "assistant");
  assert.equal(searchTurns(db, index, "  ").length, 0);
});

test("화면용 가리기는 글 속 Discord id와 닫히지 않은 멘션도 가린다", () => {
  assert.equal(maskForView("<:smile:123456789012345678> <@1234567"), "<:smile:[id]> [사용자멘션]");
});

test("JSON의 사용자 키와 긴 숫자 id를 가린다", () => {
  const out = maskJson(`{"userKey":"discord:9","guild":"123456789012345678","n":42}`, new Map([["discord:9", "사용자7"]]));
  assert.equal(out, `{"userKey":"사용자7","guild":"[id]","n":42}`);
});
