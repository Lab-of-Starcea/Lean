// Erica 후처리용 안전 장치(개인정보 가림, 안전 분류기)를 Erica 저장소(ERICA_DIR, 기본 ~/Desktop/Erica)에서 수정 없이 불러온다.
// baseline:extract와 extract-all:e2e가 함께 쓴다.
import { register } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { EricaFilters } from "../../src/modules/extract/erica-baseline.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export async function loadEricaFilters(): Promise<EricaFilters> {
  const ericaDir = path.resolve(process.env.ERICA_DIR ?? path.join(os.homedir(), "Desktop/Erica"));
  register(pathToFileURL(path.join(ROOT, "scripts/extract/erica-alias-hook.mjs")));
  const pii = await import(pathToFileURL(path.join(ericaDir, "src/lib/mercury/pii.ts")).href);
  const classifier = await import(pathToFileURL(path.join(ericaDir, "src/lib/mercury/classifier.ts")).href);
  return {
    redactMemoryPii: pii.redactMemoryPii,
    // Erica one.ts inspectMemory와 같은 판정
    isMemorySafe: (text) => classifier.classifySafety({ phase: "memory_pre", text }).memoryAction === "allow_store"
  };
}
