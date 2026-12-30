/**
 * 知识库数据契约
 * 字段命名对齐 PostgreSQL + pgvector 表结构，后续迁移只换存储层，不改前端与检索逻辑。
 */

import type { CostInfo, UsageInfo } from "./pricing";
import type { FigureRef } from "./figures";

export type DocStatus = "indexing" | "ready" | "failed";
export type SourceType = "pdf" | "docx" | "xlsx" | "md" | "txt";

/** 对应表 kb_documents */
export interface KBDocument {
  id: string;
  filename: string;
  source_type: SourceType;
  category: string;
  /** 产品线（书架）：如「示例产品线 A」；空串表示未分组 */
  line?: string;
  /** 子线（抽屉）：如「系列 A1」；空串表示该书架下未细分 */
  subline?: string;
  size_bytes: number;
  status: DocStatus;
  chunk_count: number;
  error?: string;
  created_at: string;
  updated_at: string;
  version: number;
}

/** 对应表 kb_chunks（embedding 列对应 pgvector vector(N)） */
export interface KBChunk {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  embedding: number[] | null;
  /** 页码（PDF）/ 行号（XLSX）/ 段落序号（MD） */
  locator: string;
  /** 型号族标签，用于防跨族污染过滤 */
  family: string | null;
  token_estimate: number;
  created_at: string;
}

/** 磁盘持久化结构：data/kb/index.json */
export interface KBIndex {
  schema_version: number;
  /** 生成向量的 provider 标识：local-bge-small-zh / local-bge-base-zh / local-minilm / bm25-fallback */
  embedding_provider: string;
  embedding_dim: number;
  documents: KBDocument[];
  chunks: KBChunk[];
}

/** 检索命中（带相似度与出处） */
export interface RetrievedChunk {
  chunk: KBChunk;
  score: number;
  document: KBDocument;
}

/** RAG 会话请求/响应 */
export interface RAGRequest {
  question: string;
  mode: "customer" | "engineer";
  sessionId?: string;
  intentHint?: "compare" | "selection" | "qa";
}

/** Agent 本轮从对话中识别出的需求（右栏「需求识别」数据源） */
export interface AgentRequirementItem {
  category: "product" | "application" | "functional" | "technical" | "environment";
  label: string;
  value: string;
  state: "mandatory" | "preferred" | "unknown";
  /** 用户原话片段，没有则空串 */
  quote?: string;
}

export interface RAGResponse {
  answer: string;
  retrieved: RetrievedChunk[];
  intent: "compare" | "selection" | "qa";
  requirements?: Record<string, string>;
  requirements_detail?: AgentRequirementItem[];
  recommendations?: Array<{ model: string; reason: string }>;
  /** 说明书原图（接线图/尺寸图/结构图），随答案一起渲染 */
  figures?: FigureRef[];
  meta: {
    provider: string;
    model: string;
    status: "done" | "empty" | "error";
    latency_ms: number;
    fallback?: string;
    /** 本轮 token 用量（多次工具调用已累加） */
    usage?: UsageInfo;
    /** 按 DeepSeek 现行单价折算的费用（人民币） */
    cost?: CostInfo;
    agent?: {
      steps: number;
      context_before: number;
      context_after: number;
      saved_percent: number;
      cached: boolean;
    };
  };
}

/** Agent 思考步骤（流式返回，供前端实时展示推理过程） */
export interface AgentStep {
  id: string;
  label: string;
  detail: string;
  status: "running" | "done" | "skip";
  llm?: boolean;
  ms?: number;
}

export type AgentStreamEvent =
  | { type: "step"; step: AgentStep }
  | { type: "answer"; data: RAGResponse }
  | { type: "error"; message: string };
