// 라벨러와 판정 모델이 보는 히스토리(원본 대화) 만들기. SPEC.md "히스토리".
import { formatKst } from "../modules/extract/lean-v1.ts";
import type { ChatMessage } from "../modules/extract/types.ts";
import type { HistoryInfo } from "./types.ts";

export type RawWindow = { chatId: string; index: number; messages: ChatMessage[] };

export const DEFAULT_HISTORY_CHARS = 160_000;
const end = (w: RawWindow) => w.messages.at(-1)?.createdAt ?? "";
const oneLine = (s: string) => s.replace(/\r?\n/g, " ⏎ ");

/** 시점보다 먼저 끝난 구간 중 지금 방이거나 지금 말한 사람이 말한 구간. 시간 순 */
export function historyWindows(all: RawWindow[], p: { now: string; chatId: string; speakerKey: string }) {
  return all
    .filter((w) => end(w) < p.now && (w.chatId === p.chatId || w.messages.some((m) => m.userKey === p.speakerKey)))
    .sort((a, b) => end(a).localeCompare(end(b)) || a.chatId.localeCompare(b.chatId) || a.index - b.index);
}

function windowText(w: RawWindow, here: string, me: string, names: Map<string, string>) {
  const head = `### ${w.chatId === here ? "지금 대화방" : `다른 대화방 ${w.chatId.slice(-6)}`}, 구간 ${w.index} (${formatKst(w.messages[0]?.createdAt ?? "")} ~ ${formatKst(end(w))})`;
  const lines = w.messages.map((m) => `[${m.id}] ${formatKst(m.createdAt)} | ${m.role === "assistant" ? `나(${me})` : names.get(m.userKey ?? "") ?? m.author}: ${oneLine(m.content)}`);
  return `${head}\n${lines.join("\n")}`;
}

/** 히스토리 글과 정보. 길면 오래된 구간부터 덜어 낸다 */
export function buildHistory(
  all: RawWindow[],
  p: { now: string; chatId: string; speakerKey: string; bot: string; names: Map<string, string> },
  maxChars = DEFAULT_HISTORY_CHARS
): { text: string; info: HistoryInfo } {
  const ws = historyWindows(all, p);
  const parts = ws.map((w) => windowText(w, p.chatId, p.bot, p.names));
  let start = 0;
  let total = parts.reduce((s, t) => s + t.length + 2, 0);
  while (total > maxChars && start < parts.length - 1) total -= parts[start++]!.length + 2;
  const kept = ws.slice(start);
  return {
    text: parts.slice(start).join("\n\n") || "(없음)",
    info: {
      windows: kept.map((w) => ({ chatId: w.chatId, index: w.index })),
      messages: kept.reduce((s, w) => s + w.messages.length, 0),
      chars: total,
      ...(start > 0 ? { truncatedBefore: kept[0]?.messages[0]?.createdAt ?? "" } : {})
    }
  };
}

/** 최근 대화 (마지막이 지금 메시지) */
export function formatRecent(messages: ChatMessage[], bot: string, names: Map<string, string>) {
  return messages
    .map((m, i) => `[${m.id}] ${formatKst(m.createdAt)} | ${m.role === "assistant" ? `나(${bot})` : names.get(m.userKey ?? "") ?? m.author}: ${oneLine(m.content)}${i === messages.length - 1 ? "  ← 지금 메시지" : ""}`)
    .join("\n");
}
