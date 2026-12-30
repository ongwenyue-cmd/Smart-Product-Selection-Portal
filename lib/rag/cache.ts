import type { RAGResponse } from "./types";

interface CacheEntry {
  value: RAGResponse;
  at: number;
}

const store = new Map<string, CacheEntry>();
const TTL = 10 * 60 * 1000;
const MAX = 120;

export function cacheKey(question: string, mode: string): string {
  return `${mode}|${question.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

export function cacheGet(key: string): RAGResponse | null {
  const hit = store.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL) { store.delete(key); return null; }
  return hit.value;
}

export function cacheSet(key: string, value: RAGResponse): void {
  store.set(key, { value, at: Date.now() });
  if (store.size > MAX) {
    const oldest = store.keys().next().value;
    if (oldest) store.delete(oldest);
  }
}

/** 知识库变更（增删文档）后清空答案缓存，避免旧资料生成的答案继续命中 */
export function clearCache(): void {
  store.clear();
}
