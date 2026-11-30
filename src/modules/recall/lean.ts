// Lean Recall 프롬프트 입력 만들기와 응답 파싱. 프롬프트 본문은 prompts/<버전>.md. 라벨러도 같은 입력을 본다.
import { extractJson, formatKst } from "../extract/lean-v1.ts";
import { subjectLabel } from "../update/lean.ts";
import type { RecallInput, RecallOutput } from "./types.ts";

const oneLine = (s: string) => s.replace(/\r?\n/g, " ⏎ ");

export function formatRecallInput(input: RecallInput) {
  const me = input.bot.name;
  const names = new Map(input.people.map((p) => [p.userKey, p.name]));
  const memories = input.memories.length
    ? input.memories
        .map((m) => `${m.id} | ${subjectLabel(m.subject, names)} | ${m.category} | 중요도 ${m.importance} | ${m.occurrenceCount}회 | ${formatKst(m.updatedAt).slice(0, 10)} | ${oneLine(m.content)}`)
        .join("\n")
    : "(없음)";
  const lines = input.messages.map((m, i) => {
    const who = m.role === "assistant" ? `나(${me})` : names.get(m.userKey ?? "") ?? m.author;
    const mark = i === input.messages.length - 1 ? "  ← 지금 메시지" : "";
    return `${formatKst(m.createdAt)} | ${who}: ${oneLine(m.content)}${mark}`;
  });
  return [
    `나: ${me}`,
    `지금: ${formatKst(input.now)}`,
    `지금 말한 사람: ${input.speaker.name}`,
    `최근 대화 (${input.messages.length}개, 마지막이 지금 메시지):\n${lines.join("\n")}`,
    `저장된 기억 (${input.memories.length}개, id | 주인 | 분류 | 중요도 | 반복 | 마지막 갱신일 | 내용):\n${memories}`
  ].join("\n\n");
}

export function buildLeanRecallPrompt(input: RecallInput, template: string) {
  return {
    system: template.replaceAll("{{BOT}}", input.bot.name).trim(),
    user: `${formatRecallInput(input)}\n\n지금 답하기 전에 떠올릴 기억을 JSON으로 내라.`
  };
}

export type RecallParseResult = { output: RecallOutput | null; error?: string };

export function parseLeanRecallOutput(text: string): RecallParseResult {
  const parsed = extractJson(text) as { ids?: unknown; memories?: unknown } | undefined;
  if (!parsed || typeof parsed !== "object") return { output: null, error: "json_parse_failed" };
  const raw = Array.isArray(parsed.ids) ? parsed.ids : Array.isArray(parsed.memories) ? parsed.memories : null;
  if (!raw) return { output: null, error: "ids_not_array" };
  // 개수와 id 검증은 채점기(형식 오류)가 한다.
  return { output: { ids: raw.map((x) => String(typeof x === "object" && x && "id" in x ? (x as { id: unknown }).id : x).trim()).filter(Boolean) } };
}
