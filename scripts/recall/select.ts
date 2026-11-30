// 라벨러 A가 단 후보(pool)에서 골든셋을 고른다. SPEC.md "케이스 만드는 법" 3.
//
//   pnpm select:recall [--count 100] [--empty-ratio 0.5] [--dev 40] [--seed 20261130]
//   pnpm select:recall --into holdout2 [--count 50]   기존 골든셋에 이어 번호를 매기고 모두 그 분할에 넣는다 (RECALL_POOL_DIR의 후보에서)
//
// 필수가 있는 시점과 빈 시점을 비율대로 섞어 data/golden/recall/rc-NNN.json으로 옮기고 dev/holdout을 나눈다.
// 대화방이 dev와 holdout에 같이 들어가지 않게 대화방 단위로 나눈다. 골든셋 폴더가 이미 있으면 멈춘다.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { seededRandom, shuffle } from "../../src/modules/extract/windows.ts";
import { GOLDEN_DIR, POOL_DIR, SPLIT_FILE, loadCases, loadSplit } from "./common.ts";

const { values: args } = parseArgs({
  options: {
    count: { type: "string", default: "100" },
    "empty-ratio": { type: "string", default: "0.5" },
    dev: { type: "string", default: "40" },
    seed: { type: "string", default: "20261130" },
    into: { type: "string" }
  }
});
const into = args.into as "holdout2" | undefined;
if (into && into !== "holdout2") throw new Error("--into holdout2");
if (!into && existsSync(GOLDEN_DIR)) throw new Error(`${GOLDEN_DIR}가 이미 있습니다.`);
if (into && existsSync(SPLIT_FILE) && (loadSplit()[into]?.length ?? 0) > 0) throw new Error(`분할 ${into}가 이미 있습니다.`);
const rand = seededRandom(Number(args.seed));
const labeled = shuffle(loadCases(POOL_DIR).filter((g) => g.labels?.a), rand);
const count = Number(args.count);
const wantEmpty = Math.round(count * Number(args["empty-ratio"]));
const nonEmpty = labeled.filter((g) => g.labels!.a!.expected.required.length > 0);
const empty = labeled.filter((g) => g.labels!.a!.expected.required.length === 0);
const picked = [...nonEmpty.slice(0, count - Math.min(wantEmpty, empty.length)), ...empty.slice(0, wantEmpty)].slice(0, count);
if (picked.length < count) console.log(`후보가 모자랍니다: 필수 있음 ${nonEmpty.length}, 빈 시점 ${empty.length}`);

if (into) {
  // 기존 골든셋 뒤에 이어 번호를 매기고 모두 into 분할에 넣는다. 기존 케이스와 분할은 건드리지 않는다.
  const start = loadCases().reduce((m, g) => Math.max(m, Number(g.id.slice(3))), 0);
  const ids: string[] = [];
  [...picked].sort((a, b) => a.id.localeCompare(b.id)).forEach((g, i) => {
    const id = `rc-${String(start + i + 1).padStart(3, "0")}`;
    ids.push(id);
    writeFileSync(path.join(GOLDEN_DIR, `${id}.json`), JSON.stringify({ ...g, id, notes: `후보 ${g.id} (${into})` }, null, 2) + "\n");
  });
  writeFileSync(SPLIT_FILE, JSON.stringify({ ...loadSplit(), [into]: ids }, null, 2) + "\n");
  const nE = picked.filter((g) => g.labels!.a!.expected.required.length === 0).length;
  console.log(`${into} ${ids.length}개 (필수 있음 ${picked.length - nE}, 빈 시점 ${nE}), ${ids[0]}~${ids.at(-1)}`);
  process.exit(0);
}

// 대화방 단위로 dev를 채운다.
const byChat = new Map<string, typeof picked>();
for (const g of picked) byChat.set(g.source.chatId, [...(byChat.get(g.source.chatId) ?? []), g]);
const devChats = new Set<string>();
let devCount = 0;
for (const chat of shuffle([...byChat.keys()].sort(), seededRandom(Number(args.seed) + 1))) {
  if (devCount >= Number(args.dev)) break;
  devChats.add(chat);
  devCount += byChat.get(chat)!.length;
}
mkdirSync(GOLDEN_DIR, { recursive: true });
const ordered = [...picked].sort((a, b) => a.id.localeCompare(b.id));
const dev: string[] = [], holdout: string[] = [];
ordered.forEach((g, i) => {
  const id = `rc-${String(i + 1).padStart(3, "0")}`;
  (devChats.has(g.source.chatId) ? dev : holdout).push(id);
  writeFileSync(path.join(GOLDEN_DIR, `${id}.json`), JSON.stringify({ ...g, id, notes: `후보 ${g.id}` }, null, 2) + "\n");
});
writeFileSync(SPLIT_FILE, JSON.stringify({ dev, holdout }, null, 2) + "\n");
const nE = picked.filter((g) => g.labels!.a!.expected.required.length === 0).length;
console.log(`골든셋 ${picked.length}개 (필수 있음 ${picked.length - nE}, 빈 시점 ${nE}), dev ${dev.length} (대화방 ${devChats.size}), holdout ${holdout.length}`);
