import fs from "node:fs";
import path from "node:path";
import type { KBIndex, KBDocument, KBChunk, RetrievedChunk } from "./types";
import { getProvider } from "./embedder";

const DATA_DIR = path.join(process.cwd(), "data", "kb");
const INDEX_FILE = path.join(DATA_DIR, "index.json");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");

function ensureDirs() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

export function emptyIndex(): KBIndex {
  return {
    schema_version: 1,
    embedding_provider: "bm25-fallback",
    embedding_dim: 512,
    documents: [],
    chunks: [],
  };
}

/**
 * 索引常驻内存：index.json 有 600+ 片段（线上约 26MB），每次 search_knowledge 都
 * 读盘 + JSON.parse 要 100~300ms，而检索本身只要几毫秒。
 * 用 mtime+size 做失效指纹：只有文件真的变了（本进程或少见的外部修改）才重新解析。
 * 命中后直接返回同一对象，调用方只读；写操作一律走 saveIndex，由它同步缓存。
 */
let cachedIndex: KBIndex | null = null;
let cachedStamp: string | null = null;

function fileStamp(): string {
  try {
    const s = fs.statSync(INDEX_FILE);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return "";
  }
}

/** 供管理端在外部覆盖索引后强制重读（如手工替换 index.json） */
export function invalidateIndexCache() {
  cachedIndex = null;
  cachedStamp = null;
}

export function loadIndex(): KBIndex {
  ensureDirs();
  const stamp = fileStamp();
  if (cachedIndex && stamp && stamp === cachedStamp) return cachedIndex;
  if (!stamp) {
    // 文件不存在：返回空索引，且不缓存，避免上传首个文档后仍读到空
    return emptyIndex();
  }
  try {
    const idx = JSON.parse(fs.readFileSync(INDEX_FILE, "utf8")) as KBIndex;
    cachedIndex = idx;
    cachedStamp = stamp;
    return idx;
  } catch {
    // 解析失败（写入中途、文件损坏）：让下一次调用重新读，不污染缓存
    return emptyIndex();
  }
}

export function saveIndex(index: KBIndex) {
  ensureDirs();
  const tmp = INDEX_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(index), "utf8");
  fs.renameSync(tmp, INDEX_FILE);
  // 写盘即同步缓存：调用方持有的对象继续有效，下次 loadIndex 命中同一份
  cachedIndex = index;
  cachedStamp = fileStamp();
}

export function saveUpload(id: string, filename: string, buffer: Buffer): string {
  ensureDirs();
  const safe = filename.replace(/[^\w.\-\u4e00-\u9fa5]/g, "_");
  const fp = path.join(UPLOAD_DIR, `${id}_${safe}`);
  fs.writeFileSync(fp, buffer);
  return fp;
}

export function addDocument(index: KBIndex, doc: KBDocument, chunks: KBChunk[]) {
  index.documents.unshift(doc);
  index.chunks.push(...chunks);
  saveIndex(index);
}

export function removeDocument(index: KBIndex, id: string) {
  index.documents = index.documents.filter((d) => d.id !== id);
  index.chunks = index.chunks.filter((c) => c.document_id !== id);
  saveIndex(index);
}

/**
 * 删除文档对应的物理文件：上传原件 + 解析产生的图页文本缓存。
 * 上传文件名形如 `${id}_原文件名`，只删该 id 前缀的文件，避免误删同名的其它副本。
 * 图页缓存 pages-${id}.json 由 id 精确定位。
 * 返回被删掉的文件的相对名，便于接口回执核对。
 */
export interface DeleteFilesResult {
  removed: string[];
  failed: string[]; // 删除失败的具体文件，供接口回执与前端提示
}

export function deleteDocumentFiles(id: string): DeleteFilesResult {
  const empty: DeleteFilesResult = { removed: [], failed: [] };
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return { ...empty, failed: ["invalid-id"] }; // 拒绝路径穿越
  const removed: string[] = [];
  const failed: string[] = [];
  try {
    for (const f of fs.readdirSync(UPLOAD_DIR)) {
      if (f.startsWith(`${id}_`)) {
        try {
          fs.unlinkSync(path.join(UPLOAD_DIR, f));
          removed.push(`uploads/${f}`);
        } catch {
          failed.push(`uploads/${f}`);
        }
      }
    }
  } catch {
    // 目录不存在：本就没有物理文件，无需清理，不算失败
  }
  const figCache = path.join(UPLOAD_DIR, "..", "figures", `pages-${id}.json`);
  if (fs.existsSync(figCache)) {
    try {
      fs.unlinkSync(figCache);
      removed.push(`figures/pages-${id}.json`);
    } catch {
      failed.push(`figures/pages-${id}.json`);
    }
  }
  return { removed, failed };
}

/** 型号代号：DEMO-1000-A1 / DEMO-2000-B2 */
const CODE_RE = /\b[A-Z]{2,5}\d{0,4}(?:-[A-Z0-9]{1,6}){1,4}\b/gi;

/** 从任意文本里抽出型号代号（大写、去重，且必须含数字）。用于「型号必须优先命中」的检索加权 */
export function extractModelCodes(text: string): string[] {
  const out = new Set<string>();
  for (const m of String(text || "").matchAll(CODE_RE)) {
    const code = m[0].toUpperCase();
    if (/\d/.test(code)) out.add(code);
  }
  return [...out];
}

/** 型号族前缀：DEMO-1000-A1 → DEMO-1000 */
export function familyOf(code: string): string {
  return code.split("-").slice(0, 2).join("-").toUpperCase();
}

/** 混合召回：向量相似度 + 关键词字面命中 + 型号代码强加权（族标签防跨族污染） */
export function retrieve(
  index: KBIndex,
  queryEmbedding: number[],
  query: string,
  topK = 6,
  /** 工程师模式手工选定的检索范围（书架名）；空 = 全库 */
  scope?: { line?: string }
): RetrievedChunk[] {
  const { provider } = getProvider();
  const docMap = new Map(index.documents.map((d) => [d.id, d]));
  const line = (scope?.line || "").trim();
  // 范围由用户显式指定：先按书架筛候选再排序，范围外的片段一律不参与
  const scopeOk = (documentId: string): boolean => !line || (docMap.get(documentId)?.line || "") === line;
  const terms = query.toLowerCase().replace(/[\s\p{P}]/gu, " ").split(/\s+/).filter((t) => t.length >= 2);
  const codes = extractModelCodes(query);
  const fams = [...new Set(codes.map(familyOf))];
  const scored = index.chunks
    .filter((c) => c.embedding && c.embedding.length && scopeOk(c.document_id))
    .map((chunk) => {
      const semantic = provider === "local-minilm" ? cosine(queryEmbedding, chunk.embedding!) : cosine(queryEmbedding, chunk.embedding!);
      const text = chunk.content.toLowerCase();
      const literal = terms.reduce((acc, t) => acc + (text.includes(t) ? 1 : 0), 0) / Math.max(terms.length, 1);
      // 向量模型对型号代号几乎不敏感（DEMO-1000-A1 与 DEMO-1000-B1 在语义空间里几乎同义），
      // 只靠 0.75×语义打分时，带完整型号的片段会被「同品类」片段挤进 20 名开外，
      // 模型拿不到那段就只能答「资料未提供」。所以型号代码必须额外加权。
      const up = chunk.content.toUpperCase();
      const codeHit = codes.some((c) => up.includes(c));
      const famHit = fams.some((f) => (chunk.family || "").toUpperCase() === f || up.includes(f));
      let score = semantic * 0.75 + literal * 0.25;
      if (codeHit) score += 0.45;
      else if (famHit) score += 0.15;
      return { chunk, score, semantic, literal, codeHit };
    })
    .filter((s) => s.score > 0.02)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  // 兜底保证：查询里带完整型号时，至少有一条含该型号的片段进入结果，
  // 即使它被同名族的高相似片段挤到 topK 之外。
  for (const code of codes) {
    if (scored.some((s) => s.chunk.content.toUpperCase().includes(code))) continue;
    const cand = index.chunks
      .filter((c) => c.embedding && c.embedding.length && c.content.toUpperCase().includes(code) && scopeOk(c.document_id))
      .map((c) => ({ chunk: c, score: cosine(queryEmbedding, c.embedding!), semantic: cosine(queryEmbedding, c.embedding!), literal: 1, codeHit: true }))
      .sort((a, b) => b.score - a.score)[0];
    if (cand) {
      if (scored.length >= topK) scored.pop();
      scored.push(cand);
    }
  }

  return scored
    .map((s) => ({ chunk: s.chunk, score: s.score, document: docMap.get(s.chunk.document_id)! }))
    .filter((r) => r.document);
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
