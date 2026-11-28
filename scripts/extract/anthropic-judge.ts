// Claude로 의미 판정을 하는 Judge 구현. 응답 정리(sanitize)는 호출하는 쪽(judgeCases)이 한다.
// 경로는 LLM_BACKEND로 고른다 (scripts/core/llm.ts). claude-cli 경로는 구조화 출력이 없어서
// 스키마를 시스템 프롬프트에 붙이고 응답에서 JSON을 꺼낸다. 판정 캐시 키(id)에 경로가 들어가 서로 섞이지 않는다.
import { extractJson } from "../../src/modules/extract/lean-v1.ts";
import { JUDGE_SCHEMA, JUDGE_SYSTEM, buildJudgePrompt } from "../../src/modules/extract/judge.ts";
import type { Judge, JudgeRequest, JudgeResult } from "../../src/modules/extract/judge.ts";
import { complete, llmBackend } from "../core/llm.ts";

export const DEFAULT_JUDGE_MODEL = "claude-opus-5-5";

export function createAnthropicJudge(opts: { model?: string; effort?: "low" | "medium" | "high" } = {}): Judge {
  const model = opts.model ?? DEFAULT_JUDGE_MODEL;
  const effort = opts.effort ?? "high";
  const backend = llmBackend();
  const system = backend === "api"
    ? JUDGE_SYSTEM
    : `${JUDGE_SYSTEM}\n\n응답은 아래 JSON 스키마를 따르는 JSON 객체 하나만 낸다. 설명이나 코드펜스는 쓰지 않는다.\n${JSON.stringify(JUDGE_SCHEMA)}`;
  return {
    id: backend === "api" ? `anthropic:${model}:${effort}` : `claude-cli:${model}`,
    async judge(req: JudgeRequest): Promise<JudgeResult> {
      const res = await complete({
        model,
        system,
        user: buildJudgePrompt(req),
        maxTokens: 32000,
        thinking: true,
        apiExtra: { output_config: { effort, format: { type: "json_schema", schema: JUDGE_SCHEMA as unknown as Record<string, unknown> } } }
      });
      if (res.stopReason === "refusal") throw new Error("판정 거절");
      if (res.stopReason === "max_tokens") throw new Error("판정 응답이 max_tokens에서 잘림");
      const parsed = backend === "api" ? (JSON.parse(res.text) as unknown) : extractJson(res.text);
      if (!parsed || typeof parsed !== "object") throw new Error("판정 응답에서 JSON을 찾지 못함");
      return parsed as JudgeResult;
    }
  };
}
