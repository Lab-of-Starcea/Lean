// Lean Recall(기억 검색) 입출력 계약. 정의는 SPEC.md와 1:1로 맞춘다.
import type { ChatMessage, MemoryCategory, MemorySubject } from "../extract/types.ts";
import type { Person } from "../update/types.ts";

/** 검색 대상 기억. Lean Update의 StoredMemory에 대화방 정보를 더했다. id는 케이스 안에서만 쓰는 r번호 */
export type RecallMemory = {
  id: string;
  subject: MemorySubject;
  /** 대화방 기억(subject.kind === "channel")이 저장된 방. 그 밖에는 처음 뽑힌 방 (참고용) */
  chatId: string;
  content: string;
  category: MemoryCategory;
  importance: 1 | 2 | 3 | 4 | 5;
  occurrenceCount: number;
  createdAt: string;
  updatedAt: string;
};

export type RecallInput = {
  bot: { name: string };
  now: string;
  chatId: string;
  speaker: Person;
  people: Person[];
  /** 지금까지의 최근 대화. 마지막이 지금 사용자 메시지 */
  messages: ChatMessage[];
  /** 보이는 범위 규칙(visibility.ts)을 통과한 기억만 */
  memories: RecallMemory[];
};

export const MAX_RECALL = 5;

export type RecallOutput = { ids: string[] };

/** 필수 기억은 묶음 단위다. 묶음 안의 기억은 서로 바꿔 쓸 수 있다(같은 사실이 두 번 저장된 경우). 하나만 골라도 맞다 */
export type RecallExpected = { required: string[][]; allowed: string[] };

export type LabelSource = { labeler: string; model: string; expected: RecallExpected; notes?: string };

export type GoldenRecallCase = {
  id: string;
  source: { snapshot: string; chatId: string; windowIndex: number; messageId: string; storeRun: string };
  input: RecallInput;
  /** 보이지 않아서 input.memories에서 빠진 기억 (사생활 누출 측정용, id는 x번호) */
  hidden: RecallMemory[];
  expected: RecallExpected;
  /** 두 라벨러의 원래 답과 판정 (결정 사항: LABELING.md "라벨 만드는 법") */
  labels?: {
    a?: LabelSource;
    b?: LabelSource;
    agreed?: boolean;
    adjudication?: LabelSource;
    /** 사람 검토. before는 검토 전 모델 라벨, changed는 사람이 바꿨는지 */
    review?: { before: RecallExpected; changed: boolean; reviewedAt: string };
    /** 모델 검토 (2026-11-30 사용자 결정, CLAUDE.md). before는 검토 전 라벨, requiredChanged는 필수 묶음을 바꿨는지 (사람 검토 대상) */
    modelReview?: { model: string; before: RecallExpected; changed: boolean; requiredChanged: boolean; notes: string; reviewedAt: string };
  };
  notes?: string;
  /** draft: 라벨러 하나만. consensus: 두 라벨러 합의 또는 판정. model-review: 모델 검토자가 확인. human: 사람이 확인 */
  labeledBy: "draft" | "consensus" | "model-review" | "human";
};
