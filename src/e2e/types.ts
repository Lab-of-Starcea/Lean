// 끝에서 끝까지 평가의 골든셋과 판정 형식. 정의는 SPEC.md, LABELING.md와 맞춘다.
import type { ChatMessage, MemorySubject } from "../modules/extract/types.ts";
import type { Person } from "../modules/update/types.ts";

/** 정답 사실. id는 케이스 안에서만 쓴다: 필수 f번호, 허용 a번호, 옛 사실 s번호 */
export type Fact = { id: string; text: string; evidence: string[]; why?: string };
/** 옛 사실: text는 이 시점에 이미 바뀐 내용, current는 지금 맞는 내용 */
export type StaleFact = Fact & { current: string };
export type E2EExpected = { required: Fact[]; allowed: Fact[]; stale: StaleFact[] };

export type FactLabel = { labeler: string; model: string; expected: E2EExpected; notes?: string };

export type HistoryInfo = {
  /** 히스토리에 넣은 구간 (대화방, 구간 번호) */
  windows: Array<{ chatId: string; index: number }>;
  messages: number;
  chars: number;
  /** 길어서 덜어 낸 경우, 남은 첫 구간의 시작 시각 */
  truncatedBefore?: string;
};

export type E2ECase = {
  id: string;
  source: { snapshot: string; chatId: string; windowIndex: number; messageId: string };
  point: {
    now: string;
    chatId: string;
    speaker: Person;
    people: Person[];
    /** 지금 메시지까지 최근 대화 (마지막이 지금 메시지) */
    messages: ChatMessage[];
  };
  history: HistoryInfo;
  expected: E2EExpected;
  labels?: {
    a?: FactLabel;
    b?: FactLabel;
    /** 판정: A와 B를 합친 최종 답. agreed는 두 라벨러의 필수 사실이 뜻으로 같았는지 */
    judge?: FactLabel & { agreed: boolean };
    modelReview?: { model: string; before: E2EExpected; changed: boolean; requiredChanged: boolean; notes: string; reviewedAt: string };
    review?: { before: E2EExpected; changed: boolean; reviewedAt: string };
  };
  /**
   * Lean Extract 결정(src/modules/extract/LABELING.md)으로 본 사실별 저장 대상 여부 (policy:e2e, LABELING.md 결정 2).
   * excluded인 필수 사실은 점수에서 빼고, 그런 사실을 저장하거나 꺼낸 횟수를 따로 센다.
   */
  policy?: { model: string; facts: Record<string, PolicyCall> };
  notes?: string;
  labeledBy: "draft" | "consensus" | "model-review" | "human";
};

export type PolicyCall = { verdict: "store" | "excluded" | "borderline"; decision?: string; why: string };

export const VERDICTS = ["required", "allowed", "stale", "false", "irrelevant"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** 꺼낸 기억 하나의 판정. key는 주인과 내용으로 만든다 (memoryKey) */
export type MemoryVerdict = {
  key: string;
  subject: MemorySubject;
  content: string;
  verdict: Verdict;
  /** 담은 정답 사실 id (required면 f번호가 하나 이상) */
  facts: string[];
  why: string;
  model: string;
  /** Mythos 검토 (stale, false 판정만) */
  review?: { model: string; before: Verdict; changed: boolean; why: string; reviewedAt: string };
};

export type CaseVerdicts = { caseId: string; verdicts: Record<string, MemoryVerdict> };

/** 실행 결과: 꺼낸 기억 */
export type RecalledMemory = { id: string; gid: string; subject: MemorySubject; content: string; visible: boolean };
export type E2ECaseOutput = {
  caseId: string;
  recalled: RecalledMemory[] | null;
  visibleCount: number;
  raw?: string;
  error?: string;
  latencyMs?: number;
  usage?: { input: number; output: number };
};

/** 저장소 감사 (attribute:e2e). facts는 사실 id별로 그 사실을 담은 지금 기억(now)과 지난 기억(past), memories는 v, h 번호의 저장소 gid */
export type StoreAudit = { caseId: string; store: string; model: string; facts: Record<string, { now: string[]; past: string[] }>; memories: Record<string, string> };
