// 끝에서 끝까지 평가 스크립트 공용: 경로, 골든셋 읽기, 분할, 원본 구간, 저장소.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SSTT_BOT_NAME, buildAliases, listSeoriChats, loadSsttChatMessages, openSstt } from "../../src/core/sstt.ts";
import { buildHistory, type RawWindow } from "../../src/e2e/history.ts";
import type { CaseVerdicts, E2ECase } from "../../src/e2e/types.ts";
import { splitWindows } from "../../src/modules/extract/windows.ts";
import type { StoreMemory } from "../../src/modules/recall/store.ts";

export { callClaude, pool } from "../update/common.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const BOT = SSTT_BOT_NAME;
export const GOLDEN_DIR = path.resolve(process.env.GOLDEN_DIR ?? path.join(ROOT, "data/golden/e2e"));
export const POOL_DIR = path.resolve(process.env.E2E_POOL_DIR ?? path.join(ROOT, "data/golden/e2e-pool"));
export const VERDICT_DIR = path.join(ROOT, "data/golden/e2e-verdicts");
export const SPLIT_FILE = path.join(ROOT, "data/golden/e2e-split.json");
export const RUNS_DIR = path.join(ROOT, "data/runs/e2e");
export const STORE_DIR = path.join(ROOT, "data/runs/recall/store");
export const EMBED_CACHE = path.join(ROOT, "data/runs/recall/embeddings.json");
export const LABELING_FILE = path.join(ROOT, "src/e2e/LABELING.md");
export const HISTORY_CHARS = Number(process.env.E2E_HISTORY_CHARS ?? 160_000);

export function loadCases(dir = GOLDEN_DIR): E2ECase[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as E2ECase);
}
export const saveCase = (dir: string, c: E2ECase) => writeFileSync(path.join(dir, `${c.id}.json`), JSON.stringify(c, null, 2) + "\n");

export type Split = { dev: string[]; holdout: string[] };
export const loadSplit = (): Split => JSON.parse(readFileSync(SPLIT_FILE, "utf8")) as Split;

/** --cases 값: "dev", "holdout", "dev+holdout", 또는 쉼표로 이은 id */
export function selectCases(cases: E2ECase[], spec?: string) {
  if (!spec) return cases;
  const names = spec.split("+");
  const isSplit = names.every((s) => s === "dev" || s === "holdout");
  const wanted = new Set(isSplit ? names.flatMap((s) => loadSplit()[s as keyof Split]) : spec.split(","));
  return cases.filter((c) => wanted.has(c.id));
}

let windowsCache: RawWindow[] | null = null;
/** SSTT 서리 대화방의 모든 구간 (extract-all과 같은 분할) */
export function loadRawWindows(): RawWindow[] {
  if (windowsCache) return windowsCache;
  const db = openSstt();
  const chatIds = listSeoriChats(db);
  const aliases = buildAliases(db, chatIds);
  const out: RawWindow[] = [];
  for (const chatId of chatIds) splitWindows(loadSsttChatMessages(db, chatId, aliases)).forEach((messages, index) => out.push({ chatId, index, messages }));
  windowsCache = out;
  return out;
}

/** 대화에 나온 사람 이름 (고정 가명) */
export function collectPeople(windows: RawWindow[]) {
  const names = new Map<string, string>();
  for (const w of windows) for (const m of w.messages) if (m.role === "user" && m.userKey && !names.has(m.userKey)) names.set(m.userKey, m.author);
  return [...names].map(([userKey, name]) => ({ userKey, name }));
}

/** 케이스의 히스토리 글 (라벨러, 판정 모델용) */
export function historyFor(c: E2ECase) {
  const names = new Map(collectPeople(loadRawWindows()).map((p) => [p.userKey, p.name]));
  return buildHistory(loadRawWindows(), { now: c.point.now, chatId: c.point.chatId, speakerKey: c.point.speaker.userKey, bot: BOT, names }, HISTORY_CHARS);
}

/** 히스토리 메시지 id 전체 (근거 id 검증용) */
export function historyIds(c: E2ECase) {
  const keep = new Set(c.history.windows.map((w) => `${w.chatId}#${w.index}`));
  return new Set(loadRawWindows().filter((w) => keep.has(`${w.chatId}#${w.index}`)).flatMap((w) => w.messages.map((m) => m.id)));
}

const stores = new Map<string, StoreMemory[]>();
export function loadStore(run: string): StoreMemory[] {
  if (!stores.has(run)) stores.set(run, JSON.parse(readFileSync(path.join(STORE_DIR, run, "store.json"), "utf8")) as StoreMemory[]);
  return stores.get(run)!;
}

export const LEAN_STORE = "lean-v4__claude-sonnet-5-5__lean-v7";
export const ERICA_STORE = "erica-compact__claude-sonnet-5-5__erica";
/** 짧은 이름 → 저장소 실행 이름 */
export const storeRunOf = (s: string) => (s === "lean" ? LEAN_STORE : s === "erica" ? ERICA_STORE : s);

export function loadVerdicts(caseId: string): CaseVerdicts {
  const f = path.join(VERDICT_DIR, `${caseId}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as CaseVerdicts) : { caseId, verdicts: {} };
}
export const saveVerdicts = (v: CaseVerdicts) => writeFileSync(path.join(VERDICT_DIR, `${v.caseId}.json`), JSON.stringify(v, null, 2) + "\n");
