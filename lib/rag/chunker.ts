import type { KBChunk, KBDocument } from "./types";
import type { ParsedPage } from "./parser";

const CHUNK_SIZE = 900;
const CHUNK_OVERLAP = 120;

/**
 * 型号族识别（示例）。按自身的型号命名规则补充前缀模式，保持「型号族」原子切片即可。
 * 示例命中形如 DEMO-1000 / DEMO-2000 的前缀。
 */
export function detectFamily(text: string): string | null {
  const patterns = [
    /\b(DEMO-?\d{3,4})\b/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

/**
 * 语义切片：优先按型号族边界切，避免跨族污染；族内再按长度与句子边界切。
 * 每个 chunk 保留 locator（页码/行号），供引证。
 */
export function chunkPages(pages: ParsedPage[], doc: KBDocument): KBChunk[] {
  const chunks: KBChunk[] = [];
  let idx = 0;
  const now = new Date().toISOString();

  for (const page of pages) {
    const family = detectFamily(page.text);
    const segments = splitText(page.text, CHUNK_SIZE, CHUNK_OVERLAP);
    for (const seg of segments) {
      chunks.push({
        id: `${doc.id}-c${idx}`,
        document_id: doc.id,
        chunk_index: idx++,
        content: seg,
        embedding: null,
        locator: page.locator,
        family: detectFamily(seg) || family,
        token_estimate: Math.ceil(seg.length / 1.6),
        created_at: now,
      });
    }
  }
  return chunks;
}

function splitText(text: string, size: number, overlap: number): string[] {
  if (text.length <= size) return [text];
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    if (end < text.length) {
      // 尽量在句末/换行处断开
      const window = text.slice(start + Math.floor(size * 0.6), end);
      const breakAt = Math.max(window.lastIndexOf("。"), window.lastIndexOf("\n"), window.lastIndexOf(". "));
      if (breakAt >= 0) end = start + Math.floor(size * 0.6) + breakAt + 1;
    }
    out.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return out.filter((s) => s.length >= 10);
}
