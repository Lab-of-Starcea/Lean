// Erica 기억 갱신 기준선. LLM을 쓰지 않는다.
// 원본: Erica src/lib/engine/compact.ts (approveCandidate, findCandidateMemoryMatch, 대기 후보 병합)
//       src/lib/memory/policy.ts (memoryFingerprint)
// - 같은 주인 안에서 지문이 같으면 reinforce, 아니면 add.
// - 같은 배치 안의 앞선 새 기억과 지문이 같으면 skip (Erica는 대기 후보끼리 횟수를 합쳤다).
// - Lean 기억에는 제목이 없어 지문은 내용만으로 만든다.
// - 임베딩 0.94 → 사람 검토 단계는 재현하지 않는다 (SPEC.md "Erica 기준선").
import { sameSubject } from "./types.ts";
import type { UpdateDecision, UpdateInput, UpdateOutput } from "./types.ts";

/** Erica memoryFingerprint와 같은 정규화 (제목 없이 내용만) */
export function memoryFingerprint(content: string) {
  return content
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function ericaUpdate(input: UpdateInput): UpdateOutput {
  const decisions: UpdateDecision[] = [];
  const seen: Array<{ subject: UpdateInput["incoming"][number]["subject"]; fp: string }> = [];
  for (const m of input.incoming) {
    const fp = memoryFingerprint(m.content);
    if (seen.some((s) => s.fp === fp && sameSubject(s.subject, m.subject))) {
      decisions.push({ incoming: m.id, action: "skip", targets: [] });
      continue;
    }
    seen.push({ subject: m.subject, fp });
    const match = input.existing.find((e) => sameSubject(e.subject, m.subject) && memoryFingerprint(e.content) === fp);
    decisions.push(match ? { incoming: m.id, action: "reinforce", targets: [match.id] } : { incoming: m.id, action: "add", targets: [] });
  }
  return { decisions };
}
