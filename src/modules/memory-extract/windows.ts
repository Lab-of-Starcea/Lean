// 대화 → 평가용 구간(window) 분할. SPEC.md "구간 정의" 참고.
import type { ChatMessage } from "./types.ts";

export type WindowOptions = {
  size: number;          // 구간당 최대 메시지 수
  gapHours: number;      // 이 이상 벌어지면 구간을 끊는다
  minMessages: number;   // 이보다 짧은 구간은 버린다
  minUserMessages: number;
};

export const DEFAULT_WINDOW_OPTIONS: WindowOptions = {
  size: 40,
  gapHours: 6,
  minMessages: 15,
  minUserMessages: 5
};

export function splitWindows(messages: ChatMessage[], opts: WindowOptions = DEFAULT_WINDOW_OPTIONS): ChatMessage[][] {
  const gapMs = opts.gapHours * 3600_000;
  const segments: ChatMessage[][] = [];
  let current: ChatMessage[] = [];
  let prevTime: number | null = null;

  for (const m of messages) {
    const t = Date.parse(m.createdAt);
    if (prevTime !== null && t - prevTime >= gapMs && current.length > 0) {
      segments.push(current);
      current = [];
    }
    current.push(m);
    prevTime = t;
  }
  if (current.length > 0) segments.push(current);

  const windows: ChatMessage[][] = [];
  for (const seg of segments) {
    for (let i = 0; i < seg.length; i += opts.size) {
      windows.push(seg.slice(i, i + opts.size));
    }
  }
  return windows.filter(
    (w) => w.length >= opts.minMessages && w.filter((m) => m.role === "user").length >= opts.minUserMessages
  );
}

/** 결정적 난수 (mulberry32). 같은 seed면 같은 샘플이 나와야 골든셋을 재현할 수 있다. */
export function seededRandom(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: readonly T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
