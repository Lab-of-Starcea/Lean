// 추출 실행 결과(run)의 파일 형식과 규칙 기반 형식 검사.
// 기준선(Erica)과 Lean 프롬프트 모두 이 형식으로 결과를 남기고, 채점기는 이것만 읽는다.
//
// data/runs/memory-extract/<runId>/
//   meta.json                RunMeta
//   outputs/<caseId>.json    RunCaseOutput
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { MEMORY_CATEGORIES } from "./types.ts";
import type { ChatMessage, ExtractedMemory, ExtractOutput } from "./types.ts";

export type RunMeta = {
  runId: string;
  system: string; // 예: "erica-baseline", "lean-v1"
  model: string;
  promptVersion: string;
  createdAt: string;
  /**
   * 이 시스템이 원래 내지 않아서 실행 스크립트가 기본값으로 채운 필드. 채점에서 뺀다.
   * 예: Erica는 evidence·category를 내지 않는다 → ["evidence", "category"]
   */
  unscoredFields?: UnscoredField[];
};

export const UNSCORED_FIELDS = ["evidence", "category"] as const;
export type UnscoredField = (typeof UNSCORED_FIELDS)[number];

export type RunCaseOutput = {
  caseId: string;
  /** 모델 원문 응답. 파싱이 실패해도 항상 남긴다. */
  raw: string;
  /** ExtractOutput으로 변환한 결과. JSON 파싱 자체가 실패하면 null. */
  output: ExtractOutput | null;
  /** 파싱·변환 실패 사유 */
  error?: string;
};

export type FormatIssue =
  | { kind: "parse"; detail: string }
  | { kind: "shape"; memory: number; detail: string }
  | { kind: "evidence-missing"; memory: number }
  | { kind: "evidence-outside"; memory: number; ids: string[] }
  | { kind: "subject-unknown-user"; memory: number; userKey: string };

/**
 * 규칙으로 잡는 형식 오류. 기억 단위로 보고한다.
 * 형식 오류가 있는 기억도 의미 판정(recall/precision)에서는 그대로 쓴다. 두 지표를 섞지 않기 위해서다.
 */
export function checkFormat(
  run: RunCaseOutput,
  messages: ChatMessage[],
  unscored: readonly UnscoredField[] = []
): FormatIssue[] {
  if (run.output === null || run.output === undefined) {
    return [{ kind: "parse", detail: run.error ?? "output이 null" }];
  }
  if (!Array.isArray(run.output.memories)) return [{ kind: "parse", detail: "memories가 배열이 아님" }];

  const ids = new Set(messages.map((m) => m.id));
  const userKeys = new Set(messages.map((m) => m.userKey).filter((k): k is string => Boolean(k)));
  const issues: FormatIssue[] = [];

  run.output.memories.forEach((m, i) => {
    const shape = shapeProblems(m, unscored);
    for (const detail of shape) issues.push({ kind: "shape", memory: i, detail });
    if (unscored.includes("evidence")) {
      // 채점 제외
    } else if (!Array.isArray(m.evidence) || m.evidence.length === 0) {
      issues.push({ kind: "evidence-missing", memory: i });
    } else {
      const outside = m.evidence.filter((id) => !ids.has(id));
      if (outside.length > 0) issues.push({ kind: "evidence-outside", memory: i, ids: outside });
    }
    if (m.subject?.kind === "user" && !userKeys.has(m.subject.userKey)) {
      issues.push({ kind: "subject-unknown-user", memory: i, userKey: m.subject.userKey });
    }
  });
  return issues;
}

function shapeProblems(m: ExtractedMemory, unscored: readonly UnscoredField[]): string[] {
  const out: string[] = [];
  if (typeof m.content !== "string" || m.content.trim() === "") out.push("content 비어 있음");
  if (!unscored.includes("category") && !MEMORY_CATEGORIES.includes(m.category)) out.push(`category 값이 이상함: ${String(m.category)}`);
  if (!Number.isInteger(m.importance) || m.importance < 1 || m.importance > 5) {
    out.push(`importance 범위 밖: ${String(m.importance)}`);
  }
  const s = m.subject as { kind?: string; userKey?: unknown } | undefined;
  if (!s || !["user", "channel", "self"].includes(String(s.kind))) out.push("subject.kind 값이 이상함");
  else if (s.kind === "user" && (typeof s.userKey !== "string" || s.userKey === "")) out.push("subject.userKey 없음");
  return out;
}

/**
 * 시점 위반 (규칙): 캐릭터를 3인칭 주어로 서술한 것. 예: "서리는 ~", "서리가 ~", "서리의 ~".
 * 문장 안 어디에 있든 잡는다. "서리라고 부른다"처럼 호칭으로 쓰인 경우는 잡지 않는다.
 */
export function isThirdPersonBot(content: string, botName: string): boolean {
  if (!botName) return false;
  const escaped = botName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[\\s"'“‘(])${escaped}(은|는|이|가|의|에게|한테|도)(?=\\s|$|[,.])`).test(content);
}

/** subject를 골든셋 형식(userKey | null)으로. self는 골든셋에 없으므로 "self"로 남긴다. */
export function subjectKey(m: ExtractedMemory): string | null | "self" {
  if (m.subject?.kind === "user") return m.subject.userKey;
  if (m.subject?.kind === "self") return "self";
  return null;
}

export function loadRun(runDir: string): { meta: RunMeta; outputs: Map<string, RunCaseOutput> } {
  const meta = JSON.parse(readFileSync(path.join(runDir, "meta.json"), "utf8")) as RunMeta;
  const outDir = path.join(runDir, "outputs");
  const outputs = new Map<string, RunCaseOutput>();
  if (existsSync(outDir)) {
    for (const f of readdirSync(outDir).filter((f) => f.endsWith(".json")).sort()) {
      const run = JSON.parse(readFileSync(path.join(outDir, f), "utf8")) as RunCaseOutput;
      outputs.set(run.caseId, run);
    }
  }
  return { meta, outputs };
}
