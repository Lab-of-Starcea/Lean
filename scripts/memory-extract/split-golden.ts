// 자동 개선 루프용 골든셋 분할: dev(프롬프트를 고칠 때 보는 쪽) / holdout(마지막에 한 번만 재는 쪽).
// 사용: pnpm split:memory-extract [--seed 20261128] [--holdout 12]
// 출력: data/golden/memory-extract-split.json  { seed, dev: [...], holdout: [...] } (이미 있으면 덮어쓰지 않는다)
// 빈 구간 여부 × 1:1/다인원 층마다 비율대로 나눠서 두 쪽의 성격을 맞춘다.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadGoldenDir } from "../../src/modules/memory-extract/golden.ts";
import { seededRandom, shuffle } from "../../src/modules/memory-extract/windows.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { values } = parseArgs({ options: { seed: { type: "string", default: "20261128" }, holdout: { type: "string", default: "12" } } });
const out = path.join(ROOT, "data/golden/memory-extract-split.json");
if (existsSync(out)) {
  console.log(`이미 있음: ${path.relative(ROOT, out)} (분할은 한 번 정하면 바꾸지 않는다)`);
  process.exit(0);
}

const cases = loadGoldenDir(path.join(ROOT, "data/golden/memory-extract")).map((x) => x.golden).filter((g) => g.labeledBy === "human");
const rand = seededRandom(Number(values.seed));
const strata = new Map<string, string[]>();
for (const g of cases) {
  const users = new Set(g.input.messages.map((m) => m.userKey).filter(Boolean));
  const key = `${g.expected.length === 0 ? "empty" : "has"}-${users.size > 1 ? "multi" : "solo"}`;
  strata.set(key, [...(strata.get(key) ?? []), g.id]);
}
const ratio = Number(values.holdout) / cases.length;
const dev: string[] = [], holdout: string[] = [];
for (const key of [...strata.keys()].sort()) {
  const ids = shuffle(strata.get(key)!.sort(), rand);
  const n = Math.round(ids.length * ratio);
  holdout.push(...ids.slice(0, n));
  dev.push(...ids.slice(n));
}
dev.sort(); holdout.sort();
writeFileSync(out, JSON.stringify({ seed: Number(values.seed), dev, holdout }, null, 2) + "\n");
console.log(`dev ${dev.length}개 / holdout ${holdout.length}개 → ${path.relative(ROOT, out)}`);
console.log(`dev: ${dev.join(",")}`);
console.log(`holdout: ${holdout.join(",")}`);
