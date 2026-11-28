// Lean v1 기억 추출 프롬프트와 응답 파싱.
// 프롬프트 본문은 prompts/lean-v1.md에 있다. 프롬프트를 바꾸면 버전을 올리고 같은 골든셋으로 다시 잰다.
//
// Erica 기준선과 다른 점(설계 의도):
// - 메시지와 화자를 짧은 번호(m1, u1)로 보여 주고, 코드가 실제 id·userKey로 되돌린다.
//   긴 id를 모델이 베껴 쓰다 틀리는 것을 막고, evidence·subject를 기계적으로 검증할 수 있게 한다.
// - 시각을 한국 시간 + 요일로 보여 준다. 상대 날짜("다음 주 금요일")를 절대 날짜로 바꾸기 쉽게.
// - 요약·newFacts 없이 기억 후보만 받는다(모듈 1a의 책임만).
// - 후처리로 결과를 고치지 않는다. 개수 상한·안전 필터·내용 수정 없이 모델 출력을 그대로 채점에 넘긴다.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ChatMessage, ExtractInput, ExtractOutput, ExtractedMemory, MemorySubject } from "./types.ts";

export const LEAN_V1_PROMPT_VERSION = "lean-v1";

const PROMPT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "prompts/lean-v1.md");

export function leanV1SystemPrompt(botName: string, template = readFileSync(PROMPT_FILE, "utf8")) {
  return template.replaceAll("{{BOT}}", botName).trim();
}

/** 프롬프트에 쓰는 짧은 번호 ↔ 실제 id·userKey */
export type PromptRefs = {
  messageIds: Map<string, string>; // "m3" → message.id
  speakers: Map<string, string>; // "u1" → userKey
};

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** ISO 시각 → "2026-09-18(목) 21:03" (한국 시간, UTC+9 고정) */
export function formatKst(iso: string) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t + 9 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}(${WEEKDAYS[d.getUTCDay()]}) ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function oneLine(s: string) {
  return s.replace(/\r?\n/g, " ⏎ ");
}

export function buildLeanV1Prompt(input: ExtractInput, template?: string) {
  const me = input.bot.name;
  const refs: PromptRefs = { messageIds: new Map(), speakers: new Map() };
  const speakerOf = new Map<string, string>(); // userKey → "u1"
  const speakerNames = new Map<string, Set<string>>(); // "u1" → 표시 이름들

  const lines = input.messages.map((m: ChatMessage, i) => {
    const ref = `m${i + 1}`;
    refs.messageIds.set(ref, m.id);
    let who: string;
    if (m.role === "assistant") {
      who = `나(${me})`;
    } else {
      const key = m.userKey ?? `unknown:${m.author}`;
      let label = speakerOf.get(key);
      if (!label) {
        label = `u${speakerOf.size + 1}`;
        speakerOf.set(key, label);
        refs.speakers.set(label, key);
        speakerNames.set(label, new Set());
      }
      speakerNames.get(label)!.add(m.author);
      who = `${label} ${m.author}`;
    }
    return `${ref} | ${formatKst(m.createdAt)} | ${who}: ${oneLine(m.content)}`;
  });

  const roster = [...speakerNames].map(([label, names]) => `- ${label}: ${[...names].join(" / ")}`);
  const user = [
    `나: ${me}`,
    `참여자 (사용자 ${roster.length}명):\n${roster.join("\n")}`,
    `대화 구간 (${input.messages.length}개 메시지):\n${lines.join("\n")}`,
    "이 구간에서 기억할 것을 JSON으로 내라."
  ].join("\n\n");

  return { system: leanV1SystemPrompt(me, template), user, refs };
}

// ---- 응답 파싱 ----

/** 응답 텍스트에서 JSON 객체 하나를 꺼낸다. 코드펜스나 앞뒤 설명이 붙어도 받는다. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

type RawMemory = {
  subject?: unknown;
  category?: unknown;
  importance?: unknown;
  content?: unknown;
  evidence?: unknown;
};

/** 파싱 중 알게 된 것. 결과를 고치지는 않고 기록만 한다(debug용). */
export type ParseNote = { memory: number; note: string };

function resolveSubject(raw: unknown, refs: PromptRefs, i: number, notes: ParseNote[]): MemorySubject {
  const s = typeof raw === "string" ? raw.trim() : typeof raw === "object" && raw ? String((raw as { userKey?: unknown }).userKey ?? (raw as { kind?: unknown }).kind ?? "") : "";
  if (s === "channel") return { kind: "channel" };
  if (s === "self" || s === "나") return { kind: "self" };
  const key = refs.speakers.get(s);
  if (key) return { kind: "user", userKey: key };
  if ([...refs.speakers.values()].includes(s)) return { kind: "user", userKey: s };
  notes.push({ memory: i, note: `알 수 없는 subject: ${JSON.stringify(raw)}` });
  // 그대로 넘겨서 채점기가 형식 오류(subject-unknown-user)로 잡게 한다.
  return { kind: "user", userKey: s };
}

function resolveEvidence(raw: unknown, refs: PromptRefs, i: number, notes: ParseNote[]): string[] {
  const list = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
  const realIds = new Set(refs.messageIds.values());
  const out: string[] = [];
  for (const r of list) {
    const s = String(r).trim();
    const ref = /^\d+$/.test(s) ? `m${s}` : s;
    const id = refs.messageIds.get(ref) ?? (realIds.has(s) ? s : undefined);
    if (id) {
      if (!out.includes(id)) out.push(id);
    } else {
      notes.push({ memory: i, note: `구간에 없는 evidence: ${s}` });
      // 그대로 남겨서 채점기가 형식 오류(evidence-outside)로 잡게 한다.
      out.push(s);
    }
  }
  return out;
}

export type LeanParseResult = { output: ExtractOutput | null; error?: string; notes: ParseNote[] };

export function parseLeanV1Output(text: string, refs: PromptRefs): LeanParseResult {
  const parsed = extractJson(text) as { memories?: unknown } | undefined;
  if (!parsed || typeof parsed !== "object") return { output: null, error: "json_parse_failed", notes: [] };
  if (!Array.isArray(parsed.memories)) return { output: null, error: "memories_not_array", notes: [] };

  const notes: ParseNote[] = [];
  const memories: ExtractedMemory[] = (parsed.memories as RawMemory[]).map((m, i) => ({
    subject: resolveSubject(m?.subject, refs, i, notes),
    content: typeof m?.content === "string" ? m.content.trim() : String(m?.content ?? ""),
    // 값 검증은 채점기(형식 오류)가 한다. 여기서는 타입만 맞춘다.
    category: m?.category as ExtractedMemory["category"],
    importance: (typeof m?.importance === "string" ? Number(m.importance) : m?.importance) as ExtractedMemory["importance"],
    evidence: resolveEvidence(m?.evidence, refs, i, notes)
  }));
  return { output: { memories }, notes };
}
