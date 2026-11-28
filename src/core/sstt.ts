// Erica SSTT 로그 고정 스냅샷(data/raw/<날짜>/SSTT.db) 읽기 전용 접근.
// app.db가 유실된 뒤(2026-11-28) 모듈 1a의 대화 원문은 여기서 가져온다.
// SSTT는 "봇에게 말을 건 턴" 단위로만 저장한다. 한 턴 = 사용자 메시지 1개 + 봇 답장 0~1개.
// 사용자 표시 이름은 저장돼 있지 않아서 user_key마다 고정 가명(사용자N)을 붙인다.
import { DatabaseSync } from "node:sqlite";
import type { ChatMessage } from "../modules/memory-extract/types.ts";
import { snapshotPath } from "./snapshot.ts";

export const SSTT_SNAPSHOT = "20261020";
export const SSTT_BOT_NAME = "서리";

/**
 * 골든셋에 쓰는 대화방 기준 (LABELING.md 결정 9).
 * SSTT에는 캐릭터 구분 칸이 없고 다른 캐릭터("라피")의 대화가 섞여 있다.
 * 사용자 말이나 봇 답장에 "서리"가 한 번이라도 나오고 "라피"는 한 번도 안 나오는 Discord 대화방만 쓴다.
 */
export const SEORI_CHAT_RULE = { include: "서리", exclude: "라피" } as const;

export function openSstt(snapshot = SSTT_SNAPSHOT) {
  return new DatabaseSync(snapshotPath(snapshot, "SSTT.db"), { readOnly: true });
}

export type TurnRow = {
  id: string;
  user_key: string;
  created_at_ms: number;
  completed_at_ms: number | null;
  user_text: string;
  assistant_text: string | null;
};

/**
 * 연락처·멘션 마스킹 (LABELING.md 결정 17·19). 골든셋 입력과 모델 입력에 실제 값이 나가지 않게 한다.
 * 역할 멘션은 사용자와 헷갈리지 않게 따로 표시한다.
 */
export function maskSensitive(text: string): string {
  return text
    .replace(/<@&\d+>/g, "[역할멘션]")
    .replace(/<@!?\d+>/g, "[사용자멘션]")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[이메일]")
    .replace(/(?<!\d)(?:\+82[- .]?)?0?1[016789][- .]?[\d*#]{3,4}[- .]?[\d*#]{4}(?!\d)/g, "[전화번호]");
}

/** 턴 하나를 사용자 메시지와 봇 답장으로 펼친다. 빈 텍스트는 버린다. */
export function turnToMessages(row: TurnRow, aliases: Map<string, string>, botName = SSTT_BOT_NAME): ChatMessage[] {
  const out: ChatMessage[] = [];
  if (row.user_text.trim()) {
    out.push({
      id: `${row.id}:u`,
      role: "user",
      author: aliases.get(row.user_key) ?? row.user_key,
      userKey: row.user_key,
      content: maskSensitive(row.user_text),
      createdAt: new Date(row.created_at_ms).toISOString()
    });
  }
  if (row.assistant_text?.trim()) {
    out.push({
      id: `${row.id}:a`,
      role: "assistant",
      author: botName,
      content: maskSensitive(row.assistant_text),
      createdAt: new Date(row.completed_at_ms ?? row.created_at_ms).toISOString()
    });
  }
  return out;
}

const TURN_SELECT = `
  select t.id, t.user_key, t.created_at_ms, t.completed_at_ms,
         case when i.resolved_text <> '' then i.resolved_text else i.content_text end user_text,
         o.assistant_text
  from sstt_turns t
  join sstt_inbound i on i.turn_id = t.id
  left join sstt_outcome o on o.turn_id = t.id`;

/** 결정 9의 기준에 맞는 Discord 대화방 id (정렬됨). */
export function listSeoriChats(db: DatabaseSync, rule = SEORI_CHAT_RULE): string[] {
  const rows = db
    .prepare(
      `select t.chat_id id
       from sstt_turns t
       join sstt_inbound i on i.turn_id = t.id
       left join sstt_outcome o on o.turn_id = t.id
       where t.source = 'discord' and t.chat_id is not null
       group by t.chat_id
       having sum(instr(i.resolved_text || ' ' || i.content_text || ' ' || coalesce(o.assistant_text, ''), ?)) > 0
          and sum(instr(i.resolved_text || ' ' || i.content_text || ' ' || coalesce(o.assistant_text, ''), ?)) = 0
       order by t.chat_id`
    )
    .all(rule.include, rule.exclude) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/**
 * 고정 가명: 대상 대화방들에 나오는 user_key를 첫 등장 시각 순으로 사용자1, 사용자2…
 * 같은 스냅샷·같은 대화방 목록이면 항상 같은 가명이 나온다.
 */
export function buildAliases(db: DatabaseSync, chatIds: readonly string[]): Map<string, string> {
  const placeholders = chatIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `select user_key, min(created_at_ms) first from sstt_turns
       where chat_id in (${placeholders}) group by user_key order by first, user_key`
    )
    .all(...chatIds) as unknown as Array<{ user_key: string }>;
  return new Map(rows.map((r, i) => [r.user_key, `사용자${i + 1}`]));
}

export function loadSsttChatMessages(db: DatabaseSync, chatId: string, aliases: Map<string, string>): ChatMessage[] {
  const rows = db
    .prepare(`${TURN_SELECT} where t.chat_id = ? order by t.created_at_ms, t.rowid`)
    .all(chatId) as unknown as TurnRow[];
  return rows.flatMap((r) => turnToMessages(r, aliases));
}
