// 기존 기억 목록을 만들려고 서리 대화방의 모든 구간에 Lean Extract(lean-v4)를 돌린다. SPEC.md "케이스 만드는 법".
//
//   pnpm extract-all:update [--prompt lean-v4] [--model claude-sonnet-5-5] [--concurrency 4] [--window-size 40] [--out 폴더이름]
//
// 출력: data/runs/update/extract-all/<prompt>__<model>[__w<크기>]/<chatId>/<구간번호 3자리>.json (git 제외)
// --window-size가 기본(40)이 아니면 폴더 이름 끝에 __w<크기>가 붙는다. --out으로 폴더 이름을 직접 정할 수 있다.
// 이미 있는 파일은 건너뛴다(이어 돌리기).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { SSTT_BOT_NAME, buildAliases, listSeoriChats, loadSsttChatMessages, openSstt } from "../../src/core/sstt.ts";
import { buildLeanV1Prompt, parseLeanV1Output } from "../../src/modules/extract/lean-v1.ts";
import { DEFAULT_WINDOW_OPTIONS, splitWindows } from "../../src/modules/extract/windows.ts";
import { isFatalLlmError, llmBackend } from "../core/llm.ts";
import { EXTRACT_ALL_DIR, ROOT, callClaude, pool } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    prompt: { type: "string", default: "lean-v4" },
    model: { type: "string", default: "claude-sonnet-5-5" },
    concurrency: { type: "string", default: "4" },
    "window-size": { type: "string", default: String(DEFAULT_WINDOW_OPTIONS.size) },
    out: { type: "string" }
  }
});
const windowSize = Number(args["window-size"]);
if (!Number.isInteger(windowSize) || windowSize < DEFAULT_WINDOW_OPTIONS.minMessages) {
  throw new Error(`--window-size는 ${DEFAULT_WINDOW_OPTIONS.minMessages} 이상의 정수: ${args["window-size"]}`);
}
const template = readFileSync(path.join(ROOT, "src/modules/extract/prompts", `${args.prompt}.md`), "utf8");
const sizeSuffix = windowSize === DEFAULT_WINDOW_OPTIONS.size ? "" : `__w${windowSize}`;
const outRoot = path.join(EXTRACT_ALL_DIR, args.out ?? `${args.prompt}__${args.model}${sizeSuffix}`);

const db = openSstt();
const chatIds = listSeoriChats(db);
const aliases = buildAliases(db, chatIds);
type Job = { chatId: string; index: number; file: string; messages: ReturnType<typeof loadSsttChatMessages> };
const jobs: Job[] = [];
for (const chatId of chatIds) {
  splitWindows(loadSsttChatMessages(db, chatId, aliases), { ...DEFAULT_WINDOW_OPTIONS, size: windowSize }).forEach((messages, index) => {
    jobs.push({ chatId, index, messages, file: path.join(outRoot, chatId, `${String(index).padStart(3, "0")}.json`) });
  });
}
const todo = jobs.filter((j) => !existsSync(j.file));
console.log(`대화방 ${chatIds.length}개, 구간 ${jobs.length}개 중 ${todo.length}개 실행`);

let tokensIn = 0, tokensOut = 0, failed = 0, done = 0;
await pool(todo, Number(args.concurrency), async (j) => {
  const { system, user, refs } = buildLeanV1Prompt({ bot: { name: SSTT_BOT_NAME }, messages: j.messages }, template);
  let record: Record<string, unknown>;
  try {
    const r = await callClaude({ model: args.model!, system, user, maxTokens: 4000 });
    const parsed = parseLeanV1Output(r.text, refs);
    tokensIn += r.usage.input;
    tokensOut += r.usage.output;
    if (!parsed.output) {
      // 파싱 실패는 파일로 남기지 않는다. 다음 실행 때 다시 돈다.
      failed++;
      console.log(`  ${j.chatId}/${j.index}: 파싱 실패 (${parsed.error})`);
      return;
    }
    record = { chatId: j.chatId, index: j.index, windowSize, prompt: args.prompt, model: args.model, backend: llmBackend(), messages: j.messages, raw: r.text, output: parsed.output };
  } catch (error) {
    if (isFatalLlmError(error)) throw error;
    failed++;
    console.log(`  ${j.chatId}/${j.index}: 실패 ${String(error)}`);
    return; // 파일을 쓰지 않아 다음 실행 때 다시 돈다
  }
  mkdirSync(path.dirname(j.file), { recursive: true });
  writeFileSync(j.file, JSON.stringify(record, null, 2));
  if (++done % 20 === 0) console.log(`  ${done}/${todo.length}`);
});
console.log(`완료. 실패 ${failed}개, 입력 토큰 ${tokensIn}, 출력 토큰 ${tokensOut}`);
console.log(`위치: ${path.relative(ROOT, outRoot)}`);
