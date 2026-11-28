// Claude로 의미 판정을 하는 Judge 구현. 응답 정리(sanitize)는 호출하는 쪽(judgeCases)이 한다.
import Anthropic from "@anthropic-ai/sdk";
import { JUDGE_SCHEMA, JUDGE_SYSTEM, buildJudgePrompt } from "../../src/modules/memory-extract/judge.ts";
import type { Judge, JudgeRequest, JudgeResult } from "../../src/modules/memory-extract/judge.ts";

export const DEFAULT_JUDGE_MODEL = "claude-opus-5-5";

export function createAnthropicJudge(opts: { model?: string; effort?: "low" | "medium" | "high" } = {}): Judge {
  const client = new Anthropic();
  const model = opts.model ?? DEFAULT_JUDGE_MODEL;
  const effort = opts.effort ?? "high";
  return {
    id: `anthropic:${model}:${effort}`,
    async judge(req: JudgeRequest): Promise<JudgeResult> {
      const stream = client.messages.stream({
        model,
        max_tokens: 32000,
        system: JUDGE_SYSTEM,
        output_config: {
          effort,
          format: { type: "json_schema", schema: JUDGE_SCHEMA as unknown as Record<string, unknown> }
        },
        messages: [{ role: "user", content: buildJudgePrompt(req) }]
      });
      const msg = await stream.finalMessage();
      if (msg.stop_reason === "refusal") throw new Error(`판정 거절: ${msg.stop_details?.category ?? "unknown"}`);
      if (msg.stop_reason === "max_tokens") throw new Error("판정 응답이 max_tokens에서 잘림");
      const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      return JSON.parse(text) as JudgeResult;
    }
  };
}
