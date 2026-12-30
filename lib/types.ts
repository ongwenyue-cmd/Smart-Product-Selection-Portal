// ============================================================
// Frontend–Backend connection contract (Expert PDF §10)
// 前端只渲染结构化数据，不自行编造规格或计算兼容性。
// 所有字段对齐专家给出的 recommendation payload 示例。
// ============================================================

import type { CostInfo, UsageInfo } from "./rag/pricing";
import type { FigureRef } from "./rag/figures";

export type Lang = "zh" | "en";
export type Mode = "customer" | "engineer";

/** 请求状态 — 专家 PDF §10：loading / streaming / empty / error / partial-result */
export type RequestState =
  | "idle"
  | "loading"
  | "streaming"
  | "done"
  | "partial"
  | "empty"
  | "error";

/** 需求三态 — Expert §4 / Appendix B */
export type RequirementState = "mandatory" | "preferred" | "unknown";

/** 匹配分类 — Expert §8 (禁止用百分比匹配分做主指标) */
export type MatchStatus = "exact_match" | "alternative" | "needs_confirmation";

export interface LocalizedText {
  zh: string;
  en: string;
}

/** 需求识别面板中的一个参数 */
export interface Requirement {
  id: string;
  label: LocalizedText;
  /** 用户原话（保留，不与规范化值混同 — Appendix B） */
  rawExpression?: string;
  /** 规范化后的工程值 */
  value: string;
  state: RequirementState;
  category: "product" | "application" | "functional" | "technical" | "environment";
  /** 文档证据（可选） */
  source?: SourceRef;
  /** 用户在需求面板手工改过：下一轮带入，且不会被 Agent 的新识别结果覆盖 */
  edited?: boolean;
}

/** 文档/证据引用 */
export interface SourceRef {
  docName: string;
  version?: string;
  page?: string;
  url?: string;
}

/** 规格项 */
export interface Specification {
  label: LocalizedText;
  value: string;
  source?: SourceRef;
  /** 不同版本文档给出冲突值 — Expert §7 / Appendix B */
  conflict?: {
    values: string[];
    note: LocalizedText;
  };
}

/** 推荐产品 — 对齐专家 payload，并扩展工程卡片所需字段 */
export interface ProductRecommendation {
  id: string;
  product_name: string;
  category: LocalizedText;
  modelCode: string;
  tagline: LocalizedText;
  match_status: MatchStatus;
  /** 可视化占位（原型阶段用几何示意，不冒充产品实拍） */
  imageHint: string;
  /**
   * catalog = 由「具体型号」直接生成的型号参数卡（热门产品/目录点选），
   * 不带需求匹配语义，前端按型号解读渲染；缺省为需求匹配卡。
   */
  cardKind?: "catalog";
  matched_requirements: LocalizedText[];
  unverified_requirements: LocalizedText[];
  /** 兼容性检查（强制要求逐条显式呈现） */
  compatibility: Array<{
    requirement: LocalizedText;
    passed: boolean;
    state: "verified" | "unknown" | "conflict";
  }>;
  specifications: Specification[];
  strengths: LocalizedText[];
  limitations: LocalizedText[];
  source_documents: SourceRef[];
  next_action: "view_details" | "compare" | "ask_engineer";
}

/** 澄清问题卡片 */
export interface ClarificationQuestion {
  id: string;
  question: LocalizedText;
  options: Array<{
    value: string;
    label: LocalizedText;
    meaning: LocalizedText;
  }>;
}

/** 对话消息 */
export type MessageRole = "user" | "assistant" | "system";
export interface Message {
  id: string;
  role: MessageRole;
  text: string;
  time: string;
  /** RAG 答案：Markdown 富文本渲染 */
  rich?: boolean;
  /** 助手消息可携带结构化产物 */
  payload?: {
    requirements?: Requirement[];
    clarification?: ClarificationQuestion;
    recommendations?: ProductRecommendation[];
  };
  /** 本轮调用的 token 用量与折算费用（仅助手消息） */
  billing?: {
    usage: UsageInfo;
    cost: CostInfo;
  };
  /** 说明书原图（接线图/尺寸图/结构图），随答案一起持久化 */
  figures?: FigureRef[];
}

/** API 请求体（未来后端对接用） */
export interface SelectionRequest {
  message: string;
  sessionId: string;
  requirements: Requirement[];
  mode: Mode;
  lang: Lang;
}

/** API 响应体 — typed，替代自由文本解析 */
export interface SelectionResponse {
  reply: LocalizedText;
  requirements: Requirement[];
  clarification?: ClarificationQuestion;
  recommendations: ProductRecommendation[];
  meta?: {
    interpretedCategory?: string;
    confidence?: string;
    sourceVersion?: string;
    /** 结构化结果状态：前端据此渲染 done/partial/empty/error 态 */
    status?: RequestState;
    /** error 态的可读原因（不暴露内部堆栈） */
    errorMessage?: LocalizedText;
  };
}
