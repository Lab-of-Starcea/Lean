// 모듈 1b(Lean Update) 입출력 계약. 정의는 SPEC.md와 1:1로 맞춘다.
import type { ChatMessage, ExtractedMemory, MemoryCategory, MemorySubject } from "../extract/types.ts";

export type StoredMemory = {
  id: string;
  subject: MemorySubject;
  content: string;
  category: MemoryCategory;
  importance: 1 | 2 | 3 | 4 | 5;
  occurrenceCount: number;
  createdAt: string;
  updatedAt: string;
};

export type IncomingMemory = ExtractedMemory & { id: string };

export type Person = { userKey: string; name: string };

export type UpdateInput = {
  bot: { name: string };
  now: string;
  people: Person[];
  existing: StoredMemory[];
  incoming: IncomingMemory[];
  messages: ChatMessage[];
};

export const UPDATE_ACTIONS = ["add", "reinforce", "revise", "forget", "skip"] as const;
export type UpdateAction = (typeof UPDATE_ACTIONS)[number];

export type UpdateDecision = {
  incoming: string;
  action: UpdateAction;
  targets: string[];
  content?: string;
};

export type UpdateOutput = { decisions: UpdateDecision[] };

export type ExpectedDecision = {
  incoming: string;
  action: UpdateAction;
  targets: string[];
  content?: string;
  alsoAccept?: Array<{ action: UpdateAction; targets: string[] }>;
};

export type GoldenUpdateCase = {
  id: string;
  source: { snapshot: string; chatId: string; windowIndex: number; extractRun: string };
  input: UpdateInput;
  expected: ExpectedDecision[];
  notes?: string;
  labeledBy: "human" | "draft";
};

/** 같은 주인인지 (Erica의 scope + subjectUserKey 비교와 같다) */
export function sameSubject(a: MemorySubject, b: MemorySubject) {
  if (a.kind !== b.kind) return false;
  return a.kind !== "user" || a.userKey === (b as { userKey: string }).userKey;
}
