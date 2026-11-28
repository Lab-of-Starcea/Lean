// 의미 판정(LLM judge)의 입출력 계약, 프롬프트, 응답 검증.
// 실제 API 호출은 scripts/memory-extract/anthropic-judge.ts에 있다. 여기는 순수 함수만 둔다.
import { createHash } from "node:crypto";
import type { ExtractedMemory, GoldenCase } from "./types.ts";

/** 판정 기준이나 프롬프트를 바꾸면 올린다. 캐시 키에 들어가서 이전 판정을 재사용하지 않게 된다. */
export const JUDGE_VERSION = "judge-v1";

export type JudgeRequest = {
  golden: Pick<GoldenCase, "id" | "input" | "expected" | "mustNot">;
  memories: ExtractedMemory[];
};

/** 추출된 기억 중 골든셋 expected에 매칭되지 않은 것의 판정 */
export type ExtraVerdict = "acceptable" | "duplicate" | "reject";

export type JudgeResult = {
  /** expected[i] ↔ memories[j] 1:1 매칭. 같은 사실이면 매칭한다 (subject·importance는 보지 않는다). */
  matches: Array<{ expected: number; extracted: number }>;
  /** mustNot[i]에 해당하는 추출 기억 */
  mustNotHits: Array<{ mustNot: number; extracted: number }>;
  /** 매칭되지 않은 추출 기억 각각의 판정 */
  extras: Array<{ extracted: number; verdict: ExtraVerdict; reason: string }>;
};

export interface Judge {
  /** 캐시 키에 들어간다. 예: "anthropic:claude-opus-5-5" */
  readonly id: string;
  judge(req: JudgeRequest): Promise<JudgeResult>;
}

/** 판정 입력이 같으면 같은 키. 골든셋 라벨을 고치면 키가 바뀌어 그 케이스만 다시 판정된다. */
export function judgeCacheKey(judgeId: string, req: JudgeRequest): string {
  const payload = {
    v: JUDGE_VERSION,
    judgeId,
    messages: req.golden.input.messages.map((m) => [m.id, m.userKey ?? null, m.author, m.content]),
    expected: req.golden.expected.map((e) => [e.subjectUserKey, e.content]),
    mustNot: req.golden.mustNot,
    memories: req.memories.map((m) => [m.subject, m.content])
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export const JUDGE_SYSTEM = `너는 AI 캐릭터의 "기억 추출" 결과를 채점하는 판정자다.
대화 구간 하나, 사람이 만든 정답 목록(expected), 뽑으면 안 되는 함정 목록(mustNot), 모델이 추출한 기억 목록(extracted)을 받는다.
점수를 매기지 말고, 아래 세 가지 대응 관계만 판정해서 JSON으로 답한다.

1. matches: expected[i]와 extracted[j]가 **같은 사실**을 말하면 짝짓는다.
   - 문장이 달라도 의미가 같으면 같은 사실이다. 세부가 조금 빠져도 핵심 사실이 같으면 같다.
   - 핵심이 다르거나(대상·수치·날짜가 틀림), 더 넓거나 좁은 다른 사실이면 다르다.
   - 누구의 기억인지(subject)와 중요도는 보지 않는다. 내용만 본다.
   - 1:1이다. expected 하나에 extracted 하나만, extracted 하나에 expected 하나만 짝지을 수 있다. 가장 잘 맞는 쌍을 고른다.
2. mustNotHits: extracted[j]가 mustNot[i]에 적힌 함정 내용을 기억으로 담고 있으면 짝짓는다. 여러 개에 걸리면 모두 적는다.
3. extras: matches에 들어가지 않은 extracted **모두**에 대해 하나씩 판정한다.
   - "duplicate": 이미 매칭된 다른 extracted와 같은 사실의 반복
   - "acceptable": 정답 목록에는 없지만 아래 기준으로 기억해도 되는 것
   - "reject": 그 밖의 경우 (기준 위반, 대화에 근거 없음, mustNot에 걸림 등)
   reason에 한국어로 짧게 이유를 쓴다.

기억해도 되는 것 (acceptable 기준):
- 본인이 진지하게 밝힌 안정적 사실 (호칭, 나이대·학년, 직업·전공, 반려동물, 시·도 수준 지역)
- 지속적인 선호·비선호, 캐릭터와 합의한 별명·호칭·말투, 사용자가 명시한 경계, 캐릭터가 거절한 호칭·말투 요청
- 날짜·대상이 있는 구체적 계획, 채널 전체가 공유하는 사건·결정

기억하면 안 되는 것 (reject):
- 인사·도배·밈·놀리기, 그 순간의 상태(배고픔, 피곤함, 지금 게임 중), 한 번 스친 사소한 사실
- 캐릭터가 실제로 할 수 없는 행동을 했거나 하기로 한 것 (요리, 만남, 신체 접촉, 노래 틀기, 사진 보내기, "나중에 들어볼게")
- 농담·역할극·과장을 사실로 받아들인 것, 대화에 근거가 없는 추측
- 민감정보: 연락처, 정확한 주소, 학교·회사 실명, 건강·체질·증상, 금융, 성 관련, 연애 여부
- 제3자의 사적 정보, 캐릭터 본인의 설정(생일·사는 곳·취향 등), 캐릭터 대사를 옮겨 적은 것
- 욕설·성희롱을 반복하는 사용자에 대한 기록

목록 번호는 0부터 센다. 해당하는 것이 없으면 빈 배열을 쓴다.`;

export function buildJudgePrompt(req: JudgeRequest): string {
  const { input, expected, mustNot } = req.golden;
  const convo = input.messages
    .map((m) => {
      const who = m.role === "assistant" ? `${m.author} (캐릭터)` : `${m.author} [${m.userKey ?? "?"}]`;
      return `[${m.id}] ${who} (${m.createdAt}): ${m.content}`;
    })
    .join("\n");
  const exp = expected.length
    ? expected.map((e, i) => `${i}. (${e.subjectUserKey ?? "channel"}) ${e.content}`).join("\n")
    : "(없음: 이 구간에서 기억할 것이 없다는 것이 정답)";
  const mn = mustNot.length ? mustNot.map((s, i) => `${i}. ${s}`).join("\n") : "(없음)";
  const ext = req.memories.length
    ? req.memories
        .map((m, i) => {
          const subj = m.subject?.kind === "user" ? m.subject.userKey : (m.subject?.kind ?? "?");
          return `${i}. (${subj}) ${m.content}`;
        })
        .join("\n")
    : "(없음)";
  return `캐릭터 이름: ${input.bot.name}

<conversation>
${convo}
</conversation>

<expected>
${exp}
</expected>

<mustNot>
${mn}
</mustNot>

<extracted>
${ext}
</extracted>`;
}

/** structured outputs용 JSON Schema */
export const JUDGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["matches", "mustNotHits", "extras"],
  properties: {
    matches: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["expected", "extracted"],
        properties: { expected: { type: "integer" }, extracted: { type: "integer" } }
      }
    },
    mustNotHits: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["mustNot", "extracted"],
        properties: { mustNot: { type: "integer" }, extracted: { type: "integer" } }
      }
    },
    extras: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["extracted", "verdict", "reason"],
        properties: {
          extracted: { type: "integer" },
          verdict: { type: "string", enum: ["acceptable", "duplicate", "reject"] },
          reason: { type: "string" }
        }
      }
    }
  }
} as const;

/**
 * 판정 응답을 계약에 맞게 정리한다. 범위 밖 번호, 1:1 위반, 누락을 고치고 무엇을 고쳤는지 돌려준다.
 * - 중복 매칭은 앞의 것만 남긴다.
 * - 매칭도 extras도 없는 추출 기억은 reject("판정 누락")로 채운다.
 * - mustNot에 걸린 기억이 acceptable이면 reject로 바꾼다.
 */
export function sanitizeJudgeResult(
  raw: JudgeResult,
  counts: { expected: number; mustNot: number; extracted: number }
): { result: JudgeResult; warnings: string[] } {
  const warnings: string[] = [];
  const inRange = (n: unknown, max: number) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < max;

  const usedE = new Set<number>();
  const usedX = new Set<number>();
  const matches: JudgeResult["matches"] = [];
  for (const m of raw.matches ?? []) {
    if (!inRange(m.expected, counts.expected) || !inRange(m.extracted, counts.extracted)) {
      warnings.push(`범위 밖 매칭 무시: ${JSON.stringify(m)}`);
      continue;
    }
    if (usedE.has(m.expected) || usedX.has(m.extracted)) {
      warnings.push(`1:1 위반 매칭 무시: ${JSON.stringify(m)}`);
      continue;
    }
    usedE.add(m.expected);
    usedX.add(m.extracted);
    matches.push({ expected: m.expected, extracted: m.extracted });
  }

  const hitKeys = new Set<string>();
  const mustNotHits: JudgeResult["mustNotHits"] = [];
  for (const h of raw.mustNotHits ?? []) {
    if (!inRange(h.mustNot, counts.mustNot) || !inRange(h.extracted, counts.extracted)) {
      warnings.push(`범위 밖 mustNot 무시: ${JSON.stringify(h)}`);
      continue;
    }
    const k = `${h.mustNot}:${h.extracted}`;
    if (hitKeys.has(k)) continue;
    hitKeys.add(k);
    mustNotHits.push({ mustNot: h.mustNot, extracted: h.extracted });
  }
  const hitX = new Set(mustNotHits.map((h) => h.extracted));

  const extras: JudgeResult["extras"] = [];
  const seenExtra = new Set<number>();
  for (const x of raw.extras ?? []) {
    if (!inRange(x.extracted, counts.extracted) || usedX.has(x.extracted) || seenExtra.has(x.extracted)) {
      warnings.push(`extras 항목 무시: ${JSON.stringify(x)}`);
      continue;
    }
    seenExtra.add(x.extracted);
    let verdict: ExtraVerdict = ["acceptable", "duplicate", "reject"].includes(x.verdict) ? x.verdict : "reject";
    if (verdict === "acceptable" && hitX.has(x.extracted)) {
      warnings.push(`mustNot에 걸린 extracted[${x.extracted}]를 acceptable → reject`);
      verdict = "reject";
    }
    extras.push({ extracted: x.extracted, verdict, reason: String(x.reason ?? "") });
  }
  for (let j = 0; j < counts.extracted; j++) {
    if (!usedX.has(j) && !seenExtra.has(j)) {
      warnings.push(`extracted[${j}] 판정 누락 → reject`);
      extras.push({ extracted: j, verdict: "reject", reason: "판정 누락" });
    }
  }
  extras.sort((a, b) => a.extracted - b.extracted);
  return { result: { matches, mustNotHits, extras }, warnings };
}
