// Erica 전체 흐름 재현 1단계: 서리 대화방의 모든 구간에 Erica 기억 추출(createCompactDraft 원문과 후처리)을 돌린다.
// Lean 쪽 extract-all:update(lean-v4)와 같은 구간, 같은 파일 형식이라 store:recall이 그대로 읽는다. src/e2e/SPEC.md.
//
//   pnpm extract-all:e2e [--model claude-sonnet-5-5] [--concurrency auto]
//
// 출력: data/runs/update/extract-all/erica-compact__<model>/<chatId>/<구간번호 3자리>.json (git 제외)
// 이미 있는 파일은 건너뛴다(이어 돌리기). Erica 안전 장치는 ERICA_DIR(기본 ~/Desktop/Erica)에서 불러온다.
// 기준선과 같이 구간마다 독립 실행이라 Erica 프롬프트의 "기존 핵심 사실"과 "직전 요약"은 "없음"이다.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { SSTT_BOT_NAME, buildAliases, listSeoriChats, loadSsttChatMessages, openSstt } from "../../src/core/sstt.ts";
import { buildEricaPrompt, parseEricaOutput } from "../../src/modules/extract/erica-baseline.ts";
import { splitWindows } from "../../src/modules/extract/windows.ts";
import { isFatalLlmError, llmBackend, concurrencyOf } from "../core/llm.ts";
import { loadEricaFilters } from "../extract/erica-filters.ts";
import { EXTRACT_ALL_DIR, ROOT, callClaude, pool } from "../update/common.ts";

const { values: args } = parseArgs({
  options: {
    model: { type: "string", default: "claude-sonnet-5-5" },
    concurrency: { type: "string", default: "auto" }
  }
});
const outRoot = path.join(EXTRACT_ALL_DIR, `erica-compact__${args.model}`);
const filters = await loadEricaFilters();

const db = openSstt();
const chatIds = listSeoriChats(db);
const aliases = buildAliases(db, chatIds);
type Job = { chatId: string; index: number; file: string; messages: ReturnType<typeof loadSsttChatMessages> };
const jobs: Job[] = [];
for (const chatId of chatIds) {
  splitWindows(loadSsttChatMessages(db, chatId, aliases)).forEach((messages, index) => {
    jobs.push({ chatId, index, messages, file: path.join(outRoot, chatId, `${String(index).padStart(3, "0")}.json`) });
  });
}
const todo = jobs.filter((j) => !existsSync(j.file));
console.log(`대화방 ${chatIds.length}개, 구간 ${jobs.length}개 중 ${todo.length}개 실행`);

let tokensIn = 0, tokensOut = 0, failed = 0, done = 0, memories = 0;
await pool(todo, concurrencyOf(args.concurrency), async (j) => {
  const input = { bot: { name: SSTT_BOT_NAME }, messages: j.messages };
  const { system, user } = buildEricaPrompt(input);
  try {
    // Erica는 압축 호출에 thinking을 켜지 않았고 max_tokens 4000이었다 (run-erica-baseline.ts와 같다).
    const r = await callClaude({ model: args.model!, system, user, maxTokens: 4000 });
    tokensIn += r.usage.input;
    tokensOut += r.usage.output;
    const parsed = parseEricaOutput(r.text, input, filters);
    if (!parsed.output) {
      failed++;
      console.log(`  ${j.chatId}/${j.index}: 파싱 실패`);
      return; // 다음 실행 때 다시 돈다
    }
    memories += parsed.output.memories.length;
    const record = {
      chatId: j.chatId,
      index: j.index,
      prompt: "erica-compact",
      model: args.model,
      backend: llmBackend(),
      messages: j.messages,
      raw: r.text,
      output: parsed.output,
      erica: { parsedOk: parsed.parsedOk, summary: parsed.summary, newFacts: parsed.newFacts, dropped: parsed.dropped }
    };
    mkdirSync(path.dirname(j.file), { recursive: true });
    writeFileSync(j.file, JSON.stringify(record, null, 2));
    if (++done % 20 === 0) console.log(`  ${done}/${todo.length}`);
  } catch (error) {
    if (isFatalLlmError(error)) throw error;
    failed++;
    console.log(`  ${j.chatId}/${j.index}: 실패 ${String(error).slice(0, 200)}`);
  }
});
console.log(`완료. 기억 ${memories}개, 실패 ${failed}개, 입력 토큰 ${tokensIn}, 출력 토큰 ${tokensOut}`);
console.log(`위치: ${path.relative(ROOT, outRoot)}`);
console.log(`다음: pnpm store:recall --update-prompt erica --extract-run erica-compact__${args.model}`);
