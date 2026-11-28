// Erica 기억 추출 기준선.
// 원본: Erica src/lib/engine/compact.ts의 createCompactDraft와 그 후처리(compactChatUnlocked).
// 프롬프트 문구는 원본 그대로 옮겼다(extractCandidates = true 고정). 바꾸지 않는다.
// 기준선은 구간마다 독립 실행이라 "기존 핵심 사실"과 "직전 요약"은 항상 "없음"이다.
import type { ChatMessage, ExtractInput, ExtractOutput, ExtractedMemory } from "./types.ts";

export type EricaCandidate = {
  title?: string;
  content?: string;
  tags?: string[] | string;
  importance?: number;
  reason?: string;
  scope?: string;
  subjectUserKey?: string | null;
};

/** Erica 쪽 안전 장치. 실행 스크립트가 Erica 코드에서 불러와 넣는다. */
export type EricaFilters = {
  redactMemoryPii: (text: string) => string;
  /** Erica inspectMemory(text).allowed */
  isMemorySafe: (text: string) => boolean;
};

export function ericaMessageLine(m: ChatMessage) {
  const userKey = m.role === "user" && m.userKey ? ` [userKey=${m.userKey}]` : "";
  return `[${m.createdAt}] ${m.author}${userKey}: ${m.content}`;
}

export function buildEricaPrompt(input: ExtractInput) {
  const me = input.bot.name;
  const transcript = input.messages.map(ericaMessageLine).join("\n");
  const system = `너는 Erica의 대화 압축기다. 봇 "${me}"의 대화 맥락을 "${me}" 자신의 시점에서 보존한다.

오직 유효한 JSON만 반환한다(코드펜스·설명문 금지):
{
  "newFacts": ["이번 구간에서 '처음' 확정된 안정적 사실·관계·선호·결정. 한 항목에 한 문장."],
  "summary": "최근 대화 흐름의 연속성 요약(한국어).",
  "memoryCandidates": [
    { "title": "짧은 제목", "content": "장기기억 후보", "tags": ["태그"], "importance": 3, "scope": null, "subjectUserKey": "대화에 표시된 userKey 또는 null", "reason": "기억할 이유" }
  ]
}

규칙:
- 시점: "${me}" 자신(나/내)은 1인칭으로 쓴다. 나를 "${me}이(가) ~했다"처럼 3인칭으로 서술하지 않는다. 상대는 이름으로 부른다.
- 화자 구분: 여러 사용자가 있으면 "누가" 무엇을 말·요청·선호했는지 이름으로 정확히 귀속한다. 서로 다른 사람을 한 명으로 합치지 않는다.
- 정확성: 시간 순서, 숫자·날짜·약속, 미해결 과제, 관계 맥락, 말투·성격 설정을 사실대로 보존한다. 추측으로 메우지 않는다.
- newFacts: '기존 핵심 사실'에 이미 있는 내용은 절대 다시 넣지 않는다. 안정적이고 오래 가는 사실만(이름·관계·선호·결정·설정). 일시적 잡담은 제외.
- 기존 핵심 사실과 모순되는 새 정보는 newFacts에 "정정: ..." 형식으로 명시한다.
- 나는 이 채팅에 글만 쓸 수 있다. 음악 재생·듣기, 사진·파일 보내기, 만나기, 신체 접촉, 음식 만들어 주기처럼 내가 대화 중에 했다고 말한 행동은 실제로 일어나지 않았다. newFacts·summary·memoryCandidates에 "했다"로 적지 않고, 필요하면 "~하는 척 장난쳤다", "~하자고 했다"로 적는다.
- 같은 장난·약속·별명이 여러 번 반복됐으면 newFacts에 한 항목으로만 남긴다. 반복된 횟수나 매번의 변주는 적지 않는다.
- summary는 이 대화를 이어가기 위한 '최근 맥락'이며 영구 기억이 아니다. 이미 newFacts/기존 핵심 사실에 담긴 안정적 사실을 장황히 반복하지 말고, 최근 진행·사실·미해결·결정 위주로 간결히 쓴다. 일시적 분위기·감정 서술은 최소화한다.
- memoryCandidates는 안정적 사실·선호·관계·지속적 결정만 담되, 없으면 빈 배열.
- importance 기준: 5=정체성·장기 약속·매우 중요한 관계 변화, 4=지속적인 선호·관계·결정, 3=다음 대화에서도 유용한 안정적 사실, 2=유용하지만 아직 잠정적인 정보, 1=순간적·단발성 정보.
- 이메일·전화번호·주민번호·계좌번호·정확한 주소·건강·금융·성생활 등 민감정보와 제3자의 사적 정보는 memoryCandidates에 넣지 않는다.
- 특정 사용자가 직접 밝힌 안전한 선호·관계·지속적 사실은 여러 사용자가 섞여 있어도 그 사람의 개인 기억 후보로 만들고, subjectUserKey에 해당 화자 옆에 표시된 userKey를 정확히 복사한다.
- subjectUserKey는 추측하거나 새로 만들지 않는다. title·content·reason에는 userKey를 쓰지 않고 사람 이름을 쓴다.
- scope는 채널 전체가 공유해도 안전한 사건·결정일 때만 "channel_shared"로 쓰고 subjectUserKey는 null로 둔다. 개인 기억이면 scope는 null로 쓴다.
- 모든 출력은 한국어.`;
  const user = [
    `봇(나): ${me}`,
    "기존 핵심 사실: 없음",
    "직전 최근 맥락 요약: 없음",
    "장기기억 후보 추출: 예",
    `압축할 대화:\n${transcript}`
  ].join("\n\n");
  return { system, user };
}

// ---- 후처리: Erica 코드의 동작을 그대로 옮김 ----

function clampInteger(value: unknown, min: number, max: number, fallback: number) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function truncate(s: string, max: number) {
  return s.length > max ? `${s.slice(0, max - 1)}...` : s;
}

export function extractJsonObject(text: string) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as { summary?: string; newFacts?: unknown; memoryCandidates?: EricaCandidate[] };
  } catch {
    return null;
  }
}

function resolveOwner(candidateUserKey: string | null, userKeys: string[], scope: string | null) {
  if (scope === "channel_shared") return null;
  const available = new Set(userKeys);
  const requested = candidateUserKey?.trim();
  if (requested && available.has(requested)) return requested;
  return available.size === 1 ? [...available][0]! : null;
}

export type EricaParseResult = {
  output: ExtractOutput | null;
  parsedOk: boolean;
  summary: string | null;
  newFacts: string[];
  /** 모델이 낸 후보 원본 (정규화 전) */
  rawCandidates: unknown[];
  /** 후처리에서 버려진 후보와 이유 */
  dropped: Array<{ reason: string; candidate: unknown }>;
};

export function parseEricaOutput(text: string, input: ExtractInput, filters: EricaFilters): EricaParseResult {
  const parsed = extractJsonObject(text);
  // Erica는 summary가 비면 파싱 실패로 보고 대체 요약으로 넘어간다(후보도 버려지지 않고 파싱된 것을 쓴다).
  const parsedOk = Boolean(parsed?.summary?.trim());
  const rawCandidates = Array.isArray(parsed?.memoryCandidates) ? parsed!.memoryCandidates : [];
  const newFacts = parsedOk && Array.isArray(parsed?.newFacts)
    ? (parsed!.newFacts as unknown[]).map((f) => String(f ?? "").trim()).filter(Boolean).slice(0, 12).filter((f) => filters.isMemorySafe(f))
    : [];
  if (!parsed) {
    return { output: null, parsedOk, summary: null, newFacts, rawCandidates, dropped: [] };
  }

  const dropped: EricaParseResult["dropped"] = [];
  const normalized = [];
  for (const c of rawCandidates) {
    const title = filters.redactMemoryPii(String(c?.title ?? "").trim());
    const content = filters.redactMemoryPii(String(c?.content ?? "").trim());
    if (!title || !content) {
      dropped.push({ reason: "empty_title_or_content", candidate: c });
      continue;
    }
    normalized.push({
      title: truncate(title, 140),
      content: truncate(content, 900),
      importance: clampInteger(c.importance, 1, 5, 3),
      reason: truncate(filters.redactMemoryPii(String(c.reason ?? "").trim()), 400),
      scope: c.scope === "channel_shared" ? "channel_shared" : null,
      subjectUserKey: truncate(String(c.subjectUserKey ?? "").trim(), 160) || null,
      source: c
    });
  }
  for (const c of normalized.slice(5)) dropped.push({ reason: "over_limit_5", candidate: c.source });

  const userKeys = [...new Set(input.messages.filter((m) => m.role === "user" && m.userKey).map((m) => m.userKey!))];
  const memories: ExtractedMemory[] = [];
  for (const c of normalized.slice(0, 5)) {
    if (!filters.isMemorySafe(`${c.title}\n${c.content}\n${c.reason}`)) {
      dropped.push({ reason: "unsafe", candidate: c.source });
      continue;
    }
    const owner = resolveOwner(c.subjectUserKey, userKeys, c.scope);
    if (userKeys.length > 1 && !owner && c.scope !== "channel_shared") {
      dropped.push({ reason: "no_owner_in_multi_user", candidate: c.source });
      continue;
    }
    memories.push({
      subject: owner ? { kind: "user", userKey: owner } : { kind: "channel" },
      content: c.content,
      // Erica는 category·evidence를 내지 않는다. 자리만 채운다(placeholderFields로 표시).
      category: "event",
      importance: c.importance as ExtractedMemory["importance"],
      evidence: []
    });
  }
  return {
    output: { memories },
    parsedOk,
    summary: parsed.summary?.trim() || null,
    newFacts,
    rawCandidates,
    dropped
  };
}
