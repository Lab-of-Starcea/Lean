// 모델 검토자(사람 검토 대신 최상위 모델)의 공용 도구. 2026-11-30 사용자 결정: 먼저 지난 사람 검토와 일치율을 잰다.
// 모듈별 스크립트: scripts/extract/model-review.ts, scripts/update/model-review.ts, scripts/recall/model-review.ts
// 결과: data/runs/model-review/<모듈>/<케이스>.json (실제 대화가 들어 있으므로 커밋하지 않는다)
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/**
 * claude -p로 부른다 (LLM_BACKEND=claude-cli). 다른 모델로 재려면 REVIEW_MODEL, REVIEW_EFFORT.
 * 2026-12-01 사용자 결정: Mythos 5.2 대신 Opus 5.5 추론 high. 같은 사람 검토와의 일치율이 Update 98.3%(Mythos 97.2%),
 * Recall 필수 19/19(Mythos 18/19)였다. Extract는 여전히 사람이 검토한다(Opus high F1 90.1, Mythos 92.8, 초안 98.8).
 */
export const REVIEW_MODEL = process.env.REVIEW_MODEL ?? "claude-opus-5-5";
export const REVIEW_EFFORT = process.env.REVIEW_EFFORT ?? "high";
export const reviewDir = (module: string) => path.join(ROOT, "data/runs/model-review", module, REVIEW_EFFORT ? `${REVIEW_MODEL}__effort-${REVIEW_EFFORT}` : REVIEW_MODEL);

/** 마크다운 파일에서 "## 제목" 절들을 뽑는다 (다음 같은 수준 제목 전까지) */
export function markdownSections(file: string, headings: string[]) {
  const text = readFileSync(path.join(ROOT, file), "utf8");
  const lines = text.split("\n");
  const out: string[] = [];
  for (const h of headings) {
    const start = lines.findIndex((l) => l.replace(/^#+\s*/, "") === h && /^#{2,3} /.test(l));
    if (start < 0) throw new Error(`${file}에 "${h}" 절이 없습니다`);
    const level = lines[start]!.match(/^#+/)![0].length;
    let end = lines.findIndex((l, i) => i > start && new RegExp(`^#{1,${level}} `).test(l));
    if (end < 0) end = lines.length;
    out.push(lines.slice(start, end).join("\n").trim());
  }
  return out.join("\n\n");
}

/** 검토자 지시문: 라벨링 기준 전문 + SPEC의 정답 정의 + 출력 형식 */
export function reviewerSystem(o: { module: string; labeling: string; spec: string; task: string; output: string }) {
  return `너는 ${o.module} 골든셋의 최종 검토자다. 사람 검토자 대신 정답 라벨을 확정한다.
${o.task}
판단 기준은 아래 라벨링 가이드(확정된 결정 전부)와 스펙의 정답 정의를 그대로 따른다. 가이드의 "제안 (사용자 확인 전)" 항목도 지금은 그대로 따른다.

# 라벨링 가이드

${o.labeling}

# 스펙의 정답 정의

${o.spec}

# 출력

${o.output}`;
}
