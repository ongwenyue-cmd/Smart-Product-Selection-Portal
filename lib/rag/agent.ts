import type { RetrievedChunk, AgentStep } from "./types";
import { detectIntent } from "./llm";
import { extractSelectionParams, matchModel, type SelectionParams, type CatalogHit } from "./catalog";

export type { AgentStep } from "./types";

export interface AgentAnalysis {
  intent: "compare" | "selection" | "qa";
  models: string[];
  topics: string[];
  queries: string[];
  steps: AgentStep[];
  params: SelectionParams | null;
  catalogHit: CatalogHit | null;
}

const MODEL_RE = /([A-Z]{1,5}\d{0,4}(?:-[A-Z0-9]{1,8}){1,5})/g;
const FAMILY_RE = /(DEMO-?\d{3,4})/g;
const TOPICS: Array<[RegExp, string]> = [
  [/面价|价格|多少钱|报价|费用/, "面价"],
  [/输入|信号|热电偶|热电阻|Pt100|mV|电流|电压/, "输入信号"],
  [/输出|4~20mA|4-20mA|继电器/, "输出信号"],
  [/通道|一入|二入|1入|2入|一进|二进/, "通道配置"],
  [/供电|电源|24V|20~30/, "供电"],
  [/安装|导轨|底板/, "安装"],
  [/认证|防护|SIL|Ex/, "认证"],
  [/精度|误差|温漂|响应|冷端/, "精度指标"],
  [/应用|场景|场合|用于/, "应用场景"],
];

/** 纯本地解析：意图 → 参数 → 结构化选型表 → 检索计划，全程零 LLM */
export function analyze(question: string, mode: "customer" | "engineer"): AgentAnalysis {
  const t0 = Date.now();
  const intent = detectIntent(question);
  const upper = question.toUpperCase();
  const models = Array.from(new Set([
    ...(upper.match(MODEL_RE) || []),
    ...(upper.match(FAMILY_RE) || []),
  ])).filter((m) => m.length >= 4).slice(0, 5);
  const topics = TOPICS.filter(([re]) => re.test(question)).map(([, name]) => name).slice(0, 5);

  const params = intent === "selection" ? extractSelectionParams(question) : null;
  const catalogHit = params ? matchModel(params) : null;

  const queries = [question.trim()];
  if (models.length) queries.push(...models.slice(0, 4));
  if (params) {
    const bits = [params.input, params.output, params.channels].filter(Boolean);
    if (bits.length) queries.push(bits.join(" "));
    if (params.input) queries.push(`${params.category || "产品"} ${params.input} 型号`);
    if (catalogHit) queries.push(`${catalogHit.primary} 输入信号 选型代码`);
  } else if (topics.length) {
    queries.push(topics.join(" "));
  }

  const steps: AgentStep[] = [];
  if (intent === "compare") {
    steps.push({ id: "intent", label: "识别意图", detail: `识别为型号对比：${models.join(" 与 ") || "按描述对比"}`, status: "done", ms: 1 });
    steps.push({ id: "entities", label: "抽取实体", detail: models.length ? `锁定型号 ${models.join("、")}` : "未给出明确型号代号", status: "done", ms: 1 });
    steps.push({ id: "topics", label: "归纳关注点", detail: topics.length ? `关注：${topics.join("、")}` : "关注：通用参数", status: "done", ms: 1 });
  } else if (intent === "selection") {
    const ev = params?.evidence || [];
    steps.push({
      id: "intent", label: "识别意图",
      detail: `识别为选型推荐（触发：${ev.slice(0, 3).join("、") || "选型需求"}）`,
      status: "done", ms: 1,
    });
    steps.push({
      id: "params", label: "解析需求参数",
      detail: [
        params?.category ? `品类=${params.category}` : "",
        params?.input ? `输入=${params.input}` : "",
        params?.output ? `输出=${params.output}` : "",
        params?.channels ? `通道=${params.channels}` : "",
        params?.features?.length ? `附加=${params.features.join("、")}` : "",
      ].filter(Boolean).join(" · ") || "未提取到明确参数",
      status: "done", ms: 1,
    });
    if (catalogHit) {
      steps.push({
        id: "catalog", label: "结构化选型表匹配",
        detail: `命中 ${catalogHit.primary}（${catalogHit.desc}）· 匹配度 ${catalogHit.score} · ${catalogHit.reason.slice(0, 2).join("；")}`,
        status: "done", ms: 1,
      });
      steps.push({
        id: "code", label: "拆解选型代码",
        detail: catalogHit.codeMap.join(" / "),
        status: "done", ms: 1,
      });
    } else {
      steps.push({
        id: "catalog", label: "结构化选型表匹配",
        detail: "选型表未直接命中，转为文档检索确认",
        status: "done", ms: 1,
      });
    }
  } else {
    steps.push({ id: "intent", label: "识别意图", detail: "识别为技术问答", status: "done", ms: 1 });
    steps.push({ id: "entities", label: "抽取实体", detail: models.length ? `型号：${models.join("、")}` : "未发现明确型号", status: "done", ms: 1 });
    steps.push({ id: "topics", label: "归纳关注点", detail: topics.length ? `关注：${topics.join("、")}` : "通用查询", status: "done", ms: 1 });
  }
  steps.push({
    id: "plan", label: "制定检索计划",
    detail: `${queries.length} 路检索：整句${models.length ? " + 型号代号" : ""}${params ? " + 需求参数" + (catalogHit ? " + 命中型号" : "") : topics.length ? " + 主题词" : ""}`,
    status: "done", ms: Date.now() - t0,
  });

  void mode;
  return { intent, models, topics, queries, steps, params, catalogHit };
}

/** 召回后整理：去重、保留实质片段、按预算截断，显著降低 LLM 输入 token */
export function compressContext(retrieved: RetrievedChunk[], mode: "customer" | "engineer", question: string) {
  const before = retrieved.reduce((n, r) => n + r.chunk.content.length, 0);
  const maxChunks = mode === "engineer" ? 8 : 5;
  const perChunk = mode === "engineer" ? 1200 : 900;
  const seen = new Set<string>();
  const kept: RetrievedChunk[] = [];
  for (const r of retrieved) {
    const key = r.chunk.content.slice(0, 80).replace(/\s+/g, "");
    if (seen.has(key)) continue;
    seen.add(key);
    if (/^## 子系列[:：]?\s*[A-Z]/.test(r.chunk.content.trim()) && retrieved.length > 4) continue;
    const content = r.chunk.content.length > perChunk
      ? r.chunk.content.slice(0, perChunk) + "…（节选）"
      : r.chunk.content;
    kept.push({ ...r, chunk: { ...r.chunk, content } });
    if (kept.length >= maxChunks) break;
  }
  const after = kept.reduce((n, r) => n + r.chunk.content.length, 0);
  void question;
  return {
    chunks: kept,
    before,
    after,
    saved: before ? Math.round((1 - after / before) * 100) : 0,
  };
}
