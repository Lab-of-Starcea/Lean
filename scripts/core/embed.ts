// 임베딩 호출. OpenRouter의 OpenAI 호환 임베딩 API를 쓴다 (2026-11-30 사용자 결정, .env의 OPENROUTER_API_KEY).
// Erica와 같은 openai/text-embedding-3-small, 768차원. 결과는 파일로 캐시해서 같은 글을 두 번 부르지 않는다.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const EMBED_MODEL = "openai/text-embedding-3-small";
export const EMBED_DIMENSIONS = 768;

function normalize(v: number[]) {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return n ? v.map((x) => x / n) : v;
}

export class EmbeddingCache {
  private map = new Map<string, number[]>();
  private dirty = false;
  private file: string;
  constructor(file: string) {
    this.file = file;
    if (existsSync(file)) this.map = new Map(Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, number[]>));
  }
  static key(text: string) {
    return createHash("sha256").update(`${EMBED_MODEL}|${EMBED_DIMENSIONS}|${text}`).digest("hex").slice(0, 24);
  }
  get(text: string) {
    return this.map.get(EmbeddingCache.key(text));
  }
  /** 캐시에 없는 글만 묶어서 부른다 */
  async ensure(texts: string[]) {
    const todo = [...new Set(texts.map((t) => t.slice(0, 8000)))].filter((t) => !this.map.has(EmbeddingCache.key(t)));
    for (let i = 0; i < todo.length; i += 64) {
      const batch = todo.slice(i, i + 64);
      const vectors = await embedBatch(batch);
      batch.forEach((t, j) => this.map.set(EmbeddingCache.key(t), vectors[j]!));
      this.dirty = true;
    }
    return todo.length;
  }
  save() {
    if (!this.dirty) return;
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.map)));
    this.dirty = false;
  }
}

async function embedBatch(input: string[]): Promise<number[][]> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error(".env에 OPENROUTER_API_KEY가 없습니다");
  for (let attempt = 0; ; attempt++) {
    const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: EMBED_MODEL, input, dimensions: EMBED_DIMENSIONS })
    });
    if (res.ok) {
      const body = (await res.json()) as { data?: Array<{ index: number; embedding: number[] }> };
      const data = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
      if (data.length !== input.length) throw new Error(`임베딩 개수가 다름: ${data.length}/${input.length}`);
      // dimensions를 무시하는 공급자가 있어도 Erica처럼 앞 768개를 쓴다. text-embedding-3은 앞부분만 잘라도 되는 모델이다.
      return data.map((d) => normalize(d.embedding.slice(0, EMBED_DIMENSIONS)));
    }
    const text = await res.text();
    if (attempt < 4 && (res.status === 429 || res.status >= 500)) {
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
      continue;
    }
    throw new Error(`OpenRouter 임베딩 실패 ${res.status}: ${text.slice(0, 300)}`);
  }
}
