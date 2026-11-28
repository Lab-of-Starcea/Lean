// 갱신 결정을 기억 목록에 적용한다. 중요도·횟수는 모델이 아니라 여기서 정한다 (LABELING.md 결정 1~3).
import type { IncomingMemory, StoredMemory, UpdateDecision } from "./types.ts";

export type MemoryStatus = "active" | "superseded" | "forgotten";
export type AppliedMemory = StoredMemory & { status: MemoryStatus; supersededBy?: string; sourceIncoming?: string };

type Importance = StoredMemory["importance"];

function clampImportance(n: number): Importance {
  return Math.max(1, Math.min(5, Math.round(n))) as Importance;
}

/** 결정 2: 반복 강화 시 중요도. Erica compact.ts와 같은 규칙. */
export function reinforcedImportance(existing: number, incoming: number, occurrenceCount: number): Importance {
  const byRepetition = occurrenceCount >= 3 ? 3 : occurrenceCount >= 2 ? 2 : 1;
  return clampImportance(Math.max(existing, incoming, byRepetition));
}

/**
 * 결정을 순서대로 적용한 새 목록을 돌려준다. 입력 배열은 바꾸지 않는다.
 * 대상이 없거나 이미 비활성인 결정은 무시하고 notes에 남긴다.
 */
export function applyDecisions(
  existing: StoredMemory[],
  incoming: IncomingMemory[],
  decisions: UpdateDecision[],
  now: string
): { memories: AppliedMemory[]; notes: string[] } {
  const memories: AppliedMemory[] = existing.map((m) => ({ ...m, status: "active" }));
  const byId = new Map(memories.map((m) => [m.id, m]));
  const incomingById = new Map(incoming.map((m) => [m.id, m]));
  const notes: string[] = [];
  let seq = 0;

  const create = (src: IncomingMemory, fields: Partial<AppliedMemory> = {}): AppliedMemory => {
    const m: AppliedMemory = {
      id: `${src.id}@${now}#${++seq}`,
      subject: src.subject,
      content: src.content,
      category: src.category,
      importance: clampImportance(src.importance),
      occurrenceCount: 1,
      createdAt: now,
      updatedAt: now,
      status: "active",
      sourceIncoming: src.id,
      ...fields
    };
    memories.push(m);
    byId.set(m.id, m);
    return m;
  };

  for (const d of decisions) {
    const src = incomingById.get(d.incoming);
    if (!src) {
      notes.push(`없는 incoming: ${d.incoming}`);
      continue;
    }
    const targets = d.targets.map((id) => byId.get(id)).filter((m): m is AppliedMemory => m?.status === "active");
    if (targets.length !== d.targets.length) notes.push(`${d.incoming}: 없거나 비활성인 대상 무시`);

    switch (d.action) {
      case "add":
        create(src);
        break;
      case "skip":
        break;
      case "reinforce": {
        const t = targets[0];
        if (!t) {
          notes.push(`${d.incoming}: reinforce 대상 없음, add로 처리`);
          create(src);
          break;
        }
        t.occurrenceCount += 1;
        t.importance = reinforcedImportance(t.importance, src.importance, t.occurrenceCount);
        t.updatedAt = now;
        break;
      }
      case "revise": {
        if (targets.length === 0) {
          notes.push(`${d.incoming}: revise 대상 없음, add로 처리`);
          create(src, d.content ? { content: d.content } : {});
          break;
        }
        const next = create(src, {
          content: d.content?.trim() || src.content,
          importance: clampImportance(Math.max(src.importance, ...targets.map((t) => t.importance))),
          occurrenceCount: targets.reduce((s, t) => s + t.occurrenceCount, 0) + 1
        });
        for (const t of targets) {
          t.status = "superseded";
          t.supersededBy = next.id;
          t.updatedAt = now;
        }
        break;
      }
      case "forget": {
        for (const t of targets) {
          t.status = "forgotten";
          t.updatedAt = now;
        }
        // 결정 3: 요청 자체는 경계 기억으로 남긴다.
        create(src, { category: "boundary" });
        break;
      }
    }
  }
  return { memories, notes };
}
