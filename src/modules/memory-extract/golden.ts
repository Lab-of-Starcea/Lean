// 골든셋 파일 로드와 형식 검증.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { GoldenCase } from "./types.ts";

export function validateGoldenCase(g: GoldenCase, botName = g.input.bot.name): string[] {
  const errors: string[] = [];
  const messageIds = new Set(g.input.messages.map((m) => m.id));
  const userKeys = new Set(g.input.messages.map((m) => m.userKey).filter((k): k is string => Boolean(k)));

  if (!Array.isArray(g.expected)) errors.push("expected가 배열이 아님");
  if (!Array.isArray(g.mustNot)) errors.push("mustNot이 배열이 아님");
  if (g.labeledBy !== "draft" && g.labeledBy !== "human") errors.push(`labeledBy 값이 이상함: ${String(g.labeledBy)}`);

  for (const [i, e] of (g.expected ?? []).entries()) {
    const at = `expected[${i}]`;
    if (typeof e.content !== "string" || e.content.trim() === "") errors.push(`${at}.content 비어 있음`);
    else if (e.content.trimStart().startsWith(botName)) errors.push(`${at}.content가 캐릭터 3인칭으로 시작함`);
    if (e.subjectUserKey !== null && !userKeys.has(e.subjectUserKey)) {
      errors.push(`${at}.subjectUserKey가 이 구간에 없는 userKey: ${e.subjectUserKey}`);
    }
    const r = e.importanceRange;
    if (
      !Array.isArray(r) || r.length !== 2 ||
      !r.every((n) => Number.isInteger(n) && n >= 1 && n <= 5) ||
      r[0]! > r[1]! || r[1]! - r[0]! > 1
    ) {
      errors.push(`${at}.importanceRange 형식 오류: ${JSON.stringify(r)}`);
    }
    if (e.evidence !== undefined) {
      if (!Array.isArray(e.evidence)) errors.push(`${at}.evidence가 배열이 아님`);
      else for (const id of e.evidence) if (!messageIds.has(id)) errors.push(`${at}.evidence에 구간 밖 메시지 id: ${id}`);
    }
  }
  for (const [i, s] of (g.mustNot ?? []).entries()) {
    if (typeof s !== "string" || s.trim() === "") errors.push(`mustNot[${i}] 비어 있음`);
  }
  return errors;
}

export function loadGoldenDir(dir: string): Array<{ file: string; golden: GoldenCase }> {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({ file: f, golden: JSON.parse(readFileSync(path.join(dir, f), "utf8")) as GoldenCase }));
}
