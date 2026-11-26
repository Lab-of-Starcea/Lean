// Erica 운영 DB 고정 스냅샷(data/raw/<날짜>/app.db) 읽기 전용 접근.
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { ChatMessage } from "../modules/memory-extract/types.ts";

export const DEFAULT_SNAPSHOT = "20261126";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function snapshotPath(snapshot = DEFAULT_SNAPSHOT, file = "app.db") {
  return path.join(ROOT, "data/raw", snapshot, file);
}

export function openSnapshot(snapshot = DEFAULT_SNAPSHOT) {
  return new DatabaseSync(snapshotPath(snapshot), { readOnly: true });
}

type MessageRow = {
  id: string;
  role: string;
  author_name: string | null;
  content: string;
  metadata: string | null;
  created_at: number;
};

/** Erica는 created_at을 unix 초로 저장한다. */
export function toChatMessage(row: MessageRow): ChatMessage {
  let userKey: string | undefined;
  if (row.role === "user" && row.metadata) {
    const meta = JSON.parse(row.metadata) as { userKey?: unknown };
    if (typeof meta.userKey === "string") userKey = meta.userKey;
  }
  const role = row.role === "assistant" ? "assistant" : "user";
  return {
    id: row.id,
    role,
    author: row.author_name ?? (role === "assistant" ? "Assistant" : "User"),
    ...(userKey ? { userKey } : {}),
    content: row.content,
    createdAt: new Date(row.created_at * 1000).toISOString()
  };
}

export function loadChatMessages(db: DatabaseSync, chatId: string): ChatMessage[] {
  const rows = db
    .prepare(
      "select id, role, author_name, content, metadata, created_at from messages where chat_id = ? order by created_at, rowid"
    )
    .all(chatId) as unknown as MessageRow[];
  return rows.map(toChatMessage);
}
