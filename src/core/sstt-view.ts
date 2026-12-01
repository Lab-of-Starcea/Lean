// Lean View (System 2)가 쓰는 SSTT 읽기. 대화방 목록, 대화방 한 곳의 턴, 전체 검색.
// 기본은 골든셋과 같은 고정 가명과 가리기(maskSensitive)를 쓴다. raw: true면 원래 user_key와 가리지 않은 글을 돌려준다.
import type { DatabaseSync } from "node:sqlite";
import { SEORI_CHAT_RULE, buildAliases, listSeoriChats, maskSensitive } from "./sstt.ts";

/** 대화방 묶음. 서리 = 골든셋 기준(결정 9), 섞임 = 서리와 라피가 둘 다 나옴. */
export const CHAT_GROUPS = ["서리", "섞임", "라피", "이름 없음", "스튜디오", "답 없는 턴"] as const;
export type ChatGroup = (typeof CHAT_GROUPS)[number];

/** chat_id가 없는 턴(답을 만들기 전에 멈춘 inbound_only)을 모아 보여 주는 가짜 대화방. */
export const NO_CHAT = "none";

export type ChatSummary = {
  key: string;
  group: ChatGroup;
  users: string[];
  turns: number;
  replied: number;
  blocked: number;
  firstMs: number;
  lastMs: number;
};

export type ViewIndex = {
  chats: ChatSummary[];
  /** key → chat_id (NO_CHAT이면 null) */
  chatIds: Map<string, string | null>;
  aliases: Map<string, string>;
  totals: { turns: number; chats: number; users: number; firstMs: number; lastMs: number };
};

export type ViewOptions = { raw?: boolean };

export type TurnMedia = { kind: string; name: string | null; mime: string | null; bytes: number | null };

export type ViewTurn = {
  id: string;
  user: string;
  createdMs: number;
  completedMs: number | null;
  status: string;
  source: string;
  userText: string;
  /** content_text가 resolved_text와 다를 때만 */
  originalText: string | null;
  assistantText: string | null;
  command: string | null;
  media: TurnMedia[];
  affinity: { score: number; delta: number; stage: string | null; status: string } | null;
  boundary: string | null;
  model: string | null;
  route: string | null;
  plan: string | null;
  error: string | null;
  /** side_effects_json 전체 (가린 모드에서는 user_key를 가명으로 바꾸고 가린다) */
  sideEffects: string | null;
  /** raw 모드에서만 */
  where: { chatId: string | null; guildId: string | null; channelId: string | null; userKey: string } | null;
};

export type SearchHit = { chat: string; group: ChatGroup; turnId: string; user: string; createdMs: number; side: "user" | "assistant"; snippet: string };

type ChatRow = { chat_id: string | null; source: string; turns: number; replied: number; blocked: number; first: number; last: number; seori: number; rapi: number };

const TEXT = "i.resolved_text || ' ' || i.content_text || ' ' || coalesce(o.assistant_text, '')";

/**
 * 가명: 골든셋과 같게 서리 대화방에 나오는 사용자부터 사용자1, 사용자2… (buildAliases)
 * 나머지 사용자는 그 뒤 번호를 첫 등장 순으로 이어 붙인다.
 */
export function buildViewAliases(db: DatabaseSync): Map<string, string> {
  const aliases = buildAliases(db, listSeoriChats(db));
  const rest = db
    .prepare(`select user_key, min(created_at_ms) first from sstt_turns where user_key is not null group by user_key order by first, user_key`)
    .all() as unknown as Array<{ user_key: string }>;
  for (const r of rest) if (!aliases.has(r.user_key)) aliases.set(r.user_key, `사용자${aliases.size + 1}`);
  return aliases;
}

function groupOf(r: ChatRow): ChatGroup {
  if (r.chat_id === null) return "답 없는 턴";
  if (r.source !== "discord") return "스튜디오";
  if (r.seori && r.rapi) return "섞임";
  if (r.seori) return "서리";
  if (r.rapi) return "라피";
  return "이름 없음";
}

export function buildViewIndex(db: DatabaseSync): ViewIndex {
  const aliases = buildViewAliases(db);
  const rows = db
    .prepare(
      `select t.chat_id, max(t.source) source, count(*) turns,
              sum(coalesce(o.assistant_text, '') <> '') replied,
              sum(t.status = 'blocked') blocked,
              min(t.created_at_ms) first, max(t.created_at_ms) last,
              sum(instr(${TEXT}, ?)) > 0 seori, sum(instr(${TEXT}, ?)) > 0 rapi
       from sstt_turns t
       join sstt_inbound i on i.turn_id = t.id
       left join sstt_outcome o on o.turn_id = t.id
       group by t.chat_id
       order by first, t.chat_id`
    )
    .all(SEORI_CHAT_RULE.include, SEORI_CHAT_RULE.exclude) as unknown as ChatRow[];
  const usersByChat = new Map<string | null, string[]>();
  const ur = db
    .prepare(`select chat_id, user_key, min(created_at_ms) first from sstt_turns where user_key is not null group by chat_id, user_key order by first`)
    .all() as unknown as Array<{ chat_id: string | null; user_key: string }>;
  for (const r of ur) {
    const list = usersByChat.get(r.chat_id) ?? [];
    list.push(r.user_key);
    usersByChat.set(r.chat_id, list);
  }
  const chatIds = new Map<string, string | null>();
  const chats: ChatSummary[] = rows.map((r, i) => {
    const key = r.chat_id === null ? NO_CHAT : `c${i + 1}`;
    chatIds.set(key, r.chat_id);
    return {
      key,
      group: groupOf(r),
      users: usersByChat.get(r.chat_id) ?? [],
      turns: r.turns,
      replied: r.replied,
      blocked: r.blocked,
      firstMs: r.first,
      lastMs: r.last
    };
  });
  const t = db.prepare(`select count(*) n, count(distinct user_key) u, min(created_at_ms) f, max(created_at_ms) l from sstt_turns`).get() as {
    n: number; u: number; f: number; l: number;
  };
  return {
    chats,
    chatIds,
    aliases,
    totals: { turns: t.n, chats: chats.filter((c) => c.key !== NO_CHAT).length, users: t.u, firstMs: t.f, lastMs: t.l }
  };
}

/** 목록에 보낼 형태: 사용자 키를 가명으로 (raw면 그대로). */
export function presentChats(index: ViewIndex, opts: ViewOptions = {}): ChatSummary[] {
  return index.chats.map((c) => ({ ...c, users: c.users.map((u) => who(u, index.aliases, opts)) }));
}

function who(userKey: string | null, aliases: Map<string, string>, opts: ViewOptions): string {
  if (!userKey) return "알 수 없음";
  return opts.raw ? userKey : (aliases.get(userKey) ?? "알 수 없음");
}

/**
 * 화면용 가리기: 골든셋 가리기(maskSensitive)에 더해 글에 그대로 적힌 Discord id(15~20자리 숫자, 이모지와 링크 속 id 포함)와 닫히지 않은 멘션도 가린다.
 * 골든셋 입력은 바꾸지 않는다 (sstt.ts의 maskSensitive는 그대로).
 */
export function maskForView(text: string): string {
  return maskSensitive(text)
    .replace(/<@[!&]?\d{5,}/g, "[사용자멘션]") // 닫는 >가 없는 멘션
    .replace(/(?<![\w-])\d{15,20}(?![\w-])/g, "[id]");
}

/** 가린 모드의 JSON: user_key를 가명으로 바꾼 다음 연락처와 멘션을 가린다. 그 밖의 긴 숫자 id(Discord)도 가린다. */
export function maskJson(json: string, aliases: Map<string, string>): string {
  const swapped = json.replace(/(?:discord|studio):[\w-]+/g, (k) => aliases.get(k) ?? k);
  return maskForView(swapped);
}

type TurnRow = {
  id: string; user_key: string | null; created_at_ms: number; completed_at_ms: number | null; status: string; source: string;
  chat_id: string | null; guild_id: string | null; channel_id: string | null;
  content_text: string; resolved_text: string; assistant_text: string | null; command: string | null;
  side_effects_json: string | null; error_json: string | null;
};

type SideEffects = {
  writebacks?: { affinity?: { status?: string; score?: number; delta?: number; stageLabel?: string }; boundary?: { state?: string } };
  modelId?: string; route?: string; planCode?: string;
};

function parse(json: string | null): SideEffects | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as SideEffects;
  } catch {
    return null;
  }
}

export function loadChatTurns(db: DatabaseSync, index: ViewIndex, key: string, opts: ViewOptions = {}): ViewTurn[] | null {
  if (!index.chatIds.has(key)) return null;
  const chatId = index.chatIds.get(key) ?? null;
  const rows = db
    .prepare(
      `select t.id, t.user_key, t.created_at_ms, t.completed_at_ms, t.status, t.source, t.chat_id, t.guild_id, t.channel_id,
              i.content_text, i.resolved_text, o.assistant_text, o.command, o.side_effects_json, o.error_json
       from sstt_turns t
       join sstt_inbound i on i.turn_id = t.id
       left join sstt_outcome o on o.turn_id = t.id
       where ${chatId === null ? "t.chat_id is null" : "t.chat_id = ?"}
       order by t.created_at_ms, t.rowid`
    )
    .all(...(chatId === null ? [] : [chatId])) as unknown as TurnRow[];
  const media = new Map<string, TurnMedia[]>();
  const mr = db
    .prepare(
      `select m.turn_id, m.kind, m.name, m.mime, m.bytes from sstt_media m join sstt_turns t on t.id = m.turn_id
       where ${chatId === null ? "t.chat_id is null" : "t.chat_id = ?"} order by m.rowid`
    )
    .all(...(chatId === null ? [] : [chatId])) as unknown as Array<TurnMedia & { turn_id: string }>;
  for (const m of mr) {
    const list = media.get(m.turn_id) ?? [];
    list.push({ kind: m.kind, name: opts.raw ? m.name : null, mime: m.mime, bytes: m.bytes });
    media.set(m.turn_id, list);
  }
  const text = (s: string) => (opts.raw ? s : maskForView(s));
  return rows.map((r) => {
    const fx = parse(r.side_effects_json);
    const aff = fx?.writebacks?.affinity;
    const userText = r.resolved_text || r.content_text;
    return {
      id: r.id,
      user: who(r.user_key, index.aliases, opts),
      createdMs: r.created_at_ms,
      completedMs: r.completed_at_ms,
      status: r.status,
      source: r.source,
      userText: text(userText),
      originalText: r.content_text && r.resolved_text && r.content_text !== r.resolved_text ? text(r.content_text) : null,
      assistantText: r.assistant_text ? text(r.assistant_text) : null,
      command: r.command,
      media: media.get(r.id) ?? [],
      affinity:
        aff && typeof aff.score === "number"
          ? { score: aff.score, delta: aff.delta ?? 0, stage: aff.stageLabel ?? null, status: aff.status ?? "" }
          : null,
      boundary: fx?.writebacks?.boundary?.state ?? null,
      model: fx?.modelId ?? null,
      route: fx?.route ?? null,
      plan: fx?.planCode ?? null,
      error: r.error_json ? (opts.raw ? r.error_json : maskJson(r.error_json, index.aliases)) : null,
      sideEffects: r.side_effects_json ? (opts.raw ? r.side_effects_json : maskJson(r.side_effects_json, index.aliases)) : null,
      where: opts.raw ? { chatId: r.chat_id, guildId: r.guild_id, channelId: r.channel_id, userKey: r.user_key ?? "" } : null
    };
  });
}

/** 글자 검색. 가린 모드에서는 가린 글에서 찾는다(가려진 연락처로는 찾을 수 없다). */
export function searchTurns(db: DatabaseSync, index: ViewIndex, query: string, opts: ViewOptions = {}, limit = 300): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const keyOf = new Map<string | null, ChatSummary>();
  for (const c of index.chats) keyOf.set(index.chatIds.get(c.key) ?? null, c);
  const rows = db
    .prepare(
      `select t.id, t.chat_id, t.user_key, t.created_at_ms, i.content_text, i.resolved_text, o.assistant_text
       from sstt_turns t
       join sstt_inbound i on i.turn_id = t.id
       left join sstt_outcome o on o.turn_id = t.id
       where instr(lower(${TEXT}), lower(?)) > 0
       order by t.created_at_ms, t.rowid`
    )
    .all(q) as unknown as Array<{
      id: string; chat_id: string | null; user_key: string | null; created_at_ms: number;
      content_text: string; resolved_text: string; assistant_text: string | null;
    }>;
  const hits: SearchHit[] = [];
  const needle = q.toLowerCase();
  for (const r of rows) {
    const chat = keyOf.get(r.chat_id);
    if (!chat) continue;
    const sides: Array<["user" | "assistant", string]> = [["user", r.resolved_text || r.content_text], ["assistant", r.assistant_text ?? ""]];
    for (const [side, raw] of sides) {
      const s = opts.raw ? raw : maskForView(raw);
      const at = s.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      hits.push({
        chat: chat.key,
        group: chat.group,
        turnId: r.id,
        user: who(r.user_key, index.aliases, opts),
        createdMs: r.created_at_ms,
        side,
        snippet: snippet(s, at, q.length)
      });
      if (hits.length >= limit) return hits;
    }
  }
  return hits;
}

function snippet(s: string, at: number, len: number, around = 40): string {
  const start = Math.max(0, at - around);
  const end = Math.min(s.length, at + len + around);
  return `${start > 0 ? "…" : ""}${s.slice(start, end).replace(/\s+/g, " ")}${end < s.length ? "…" : ""}`;
}
