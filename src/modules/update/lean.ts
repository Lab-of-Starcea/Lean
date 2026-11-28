// Lean Update 프롬프트 입력 만들기와 응답 파싱. 프롬프트 본문은 prompts/<버전>.md.
// 골든셋의 기존 기억 id는 e번호, 새 기억 id는 n번호라서 그대로 보여 준다.
import { extractJson, formatKst } from "../extract/lean-v1.ts";
import type { MemorySubject } from "../extract/types.ts";
import { UPDATE_ACTIONS } from "./types.ts";
import type { UpdateAction, UpdateDecision, UpdateInput, UpdateOutput } from "./types.ts";

export function subjectLabel(s: MemorySubject, names: Map<string, string>) {
  if (s.kind === "channel") return "채널";
  if (s.kind === "self") return "나";
  return names.get(s.userKey) ?? s.userKey;
}

const oneLine = (s: string) => s.replace(/\r?\n/g, " ⏎ ");

export function buildLeanUpdatePrompt(input: UpdateInput, template: string) {
  const me = input.bot.name;
  const names = new Map(input.people.map((p) => [p.userKey, p.name]));
  const existing = input.existing.length
    ? input.existing
        .map((m) => `${m.id} | ${subjectLabel(m.subject, names)} | ${m.category} | 중요도 ${m.importance} | ${m.occurrenceCount}회 | ${formatKst(m.updatedAt).slice(0, 13)} | ${m.content}`)
        .join("\n")
    : "(없음)";
  const incoming = input.incoming
    .map((m) => `${m.id} | ${subjectLabel(m.subject, names)} | ${m.category} | 중요도 ${m.importance} | ${m.content}`)
    .join("\n");
  const lines = input.messages.map((m) => {
    const who = m.role === "assistant" ? `나(${me})` : names.get(m.userKey ?? "") ?? m.author;
    return `${formatKst(m.createdAt)} | ${who}: ${oneLine(m.content)}`;
  });
  const user = [
    `나: ${me}`,
    `지금: ${formatKst(input.now)}`,
    `저장된 기억 (${input.existing.length}개):\n${existing}`,
    `이번 대화에서 새로 뽑은 기억 (${input.incoming.length}개):\n${incoming}`,
    `이번 대화 (참고용, ${input.messages.length}개 메시지):\n${lines.join("\n")}`,
    "새 기억마다 결정을 JSON으로 내라."
  ].join("\n\n");
  return { system: template.replaceAll("{{BOT}}", me).trim(), user };
}

type RawDecision = { new?: unknown; incoming?: unknown; action?: unknown; targets?: unknown; content?: unknown };

export type UpdateParseResult = { output: UpdateOutput | null; error?: string };

export function parseLeanUpdateOutput(text: string): UpdateParseResult {
  const parsed = extractJson(text) as { decisions?: unknown } | undefined;
  if (!parsed || typeof parsed !== "object") return { output: null, error: "json_parse_failed" };
  if (!Array.isArray(parsed.decisions)) return { output: null, error: "decisions_not_array" };
  const decisions: UpdateDecision[] = (parsed.decisions as RawDecision[]).map((d) => {
    const targets = Array.isArray(d?.targets) ? d.targets.map((t) => String(t).trim()) : d?.targets ? [String(d.targets).trim()] : [];
    const action = String(d?.action ?? "").trim() as UpdateAction;
    const content = typeof d?.content === "string" && d.content.trim() ? d.content.trim() : undefined;
    // 값 검증은 채점기(형식 오류)가 한다. 여기서는 타입만 맞춘다.
    return {
      incoming: String(d?.new ?? d?.incoming ?? "").trim(),
      action: (UPDATE_ACTIONS as readonly string[]).includes(action) ? action : action,
      targets: action === "add" || action === "skip" ? [] : targets,
      ...(content && action === "revise" ? { content } : {})
    };
  });
  return { output: { decisions } };
}
