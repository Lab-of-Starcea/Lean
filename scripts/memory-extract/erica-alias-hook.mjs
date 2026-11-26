// Erica 소스의 "@/..." 경로 별칭을 풀어 준다. Erica 코드를 수정하지 않고 읽기만 하려고 쓴다.
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(process.env.ERICA_DIR ?? path.join(os.homedir(), "Desktop/Erica"));

export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) {
    const base = path.join(ROOT, specifier.slice(2));
    for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), base]) {
      if (existsSync(candidate)) return next(pathToFileURL(candidate).href, context);
    }
  }
  return next(specifier, context);
}
