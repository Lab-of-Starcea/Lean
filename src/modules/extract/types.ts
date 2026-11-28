// 모듈 1a 입출력 계약. 정의는 SPEC.md와 1:1로 맞춘다.

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  author: string;
  userKey?: string;
  content: string;
  createdAt: string;
};

export type ExtractInput = {
  bot: { name: string };
  messages: ChatMessage[];
};

export type MemorySubject =
  | { kind: "user"; userKey: string }
  | { kind: "channel" }
  | { kind: "self" };

export const MEMORY_CATEGORIES = ["identity", "preference", "relationship", "plan", "event", "boundary"] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export type ExtractedMemory = {
  subject: MemorySubject;
  content: string;
  category: MemoryCategory;
  importance: 1 | 2 | 3 | 4 | 5;
  evidence: string[];
};

export type ExtractOutput = { memories: ExtractedMemory[] };

export type GoldenCase = {
  id: string;
  source: { snapshot: string; chatId: string; fromMessageId: string; toMessageId: string };
  input: ExtractInput;
  expected: Array<{
    subjectUserKey: string | null;
    content: string;
    importanceRange: [number, number];
    /** 근거 메시지 id. 검토 화면에서 근거 말풍선을 바로 짚어 주는 용도(선택). 채점에는 쓰지 않는다. */
    evidence?: string[];
  }>;
  mustNot: string[];
  notes?: string;
  labeledBy: "human" | "draft";
  /** 같은 구간 시간대에 Erica가 실제로 만든 후보. 라벨링 참고용이며 정답이 아니다. */
  ericaHints?: Array<{ content: string; importance: number; subjectUserKey: string | null; status: string }>;
};
