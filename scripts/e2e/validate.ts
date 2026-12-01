// 골든셋 형식 검증과 진행률. SPEC.md "골든셋".
//
//   pnpm validate:e2e
import { loadCases, loadSplit } from "./common.ts";
import { existsSync } from "node:fs";
import { SPLIT_FILE } from "./common.ts";

const cases = loadCases();
const errors: string[] = [];
const ids = new Set<string>();
for (const c of cases) {
  if (ids.has(c.id)) errors.push(`${c.id}: id 중복`);
  ids.add(c.id);
  const e = c.expected;
  const all = [...e.required, ...e.allowed, ...e.stale];
  if (new Set(all.map((f) => f.id)).size !== all.length) errors.push(`${c.id}: 사실 id 중복`);
  for (const f of all) if (!f.text.trim()) errors.push(`${c.id} ${f.id}: 빈 사실`);
  for (const s of e.stale) if (!s.current?.trim()) errors.push(`${c.id} ${s.id}: 옛 사실에 지금 내용이 없음`);
  if (e.required.length > 5) errors.push(`${c.id}: 필수 사실 ${e.required.length}개 (5개 넘음, notes 확인)`);
  if (c.point.messages.at(-1)?.id !== c.source.messageId) errors.push(`${c.id}: 최근 대화 마지막이 시점 메시지가 아님`);
}
const by = (k: string) => cases.filter((c) => c.labeledBy === k).length;
console.log(`케이스 ${cases.length}개: draft ${by("draft")}, consensus ${by("consensus")}, model-review ${by("model-review")}, human ${by("human")}`);
console.log(`필수 있음 ${cases.filter((c) => c.expected.required.length).length}, 옛 사실 있음 ${cases.filter((c) => c.expected.stale.length).length}, 히스토리 잘림 ${cases.filter((c) => c.history.truncatedBefore).length}`);
const judged = cases.filter((c) => c.labels?.judge);
if (judged.length) console.log(`판정 ${judged.length}개 중 두 라벨러 합의 ${judged.filter((c) => c.labels!.judge!.agreed).length}`);
const reviewed = cases.filter((c) => c.labels?.modelReview);
if (reviewed.length) {
  const req = reviewed.filter((c) => c.labels!.modelReview!.requiredChanged);
  console.log(`Mythos 검토 ${reviewed.length}개: 고침 ${reviewed.filter((c) => c.labels!.modelReview!.changed).length}, 필수 바뀜 ${req.length} (${req.map((c) => c.id).join(", ") || "없음"})`);
}
if (existsSync(SPLIT_FILE)) {
  const split = loadSplit();
  const missing = [...split.dev, ...split.holdout].filter((id) => !ids.has(id));
  const chats = (xs: string[]) => new Set(cases.filter((c) => xs.includes(c.id)).map((c) => c.source.chatId));
  const overlap = [...chats(split.dev)].filter((ch) => chats(split.holdout).has(ch));
  console.log(`분할: dev ${split.dev.length}, holdout ${split.holdout.length}`);
  if (missing.length) errors.push(`분할에 없는 케이스: ${missing.join(", ")}`);
  if (overlap.length) errors.push(`dev와 holdout에 같이 든 대화방 ${overlap.length}개`);
}
if (errors.length) {
  console.log(`오류 ${errors.length}개`);
  for (const e of errors) console.log(`  ${e}`);
  process.exitCode = 1;
} else console.log("형식 오류 없음");
