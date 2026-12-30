import fs from "node:fs";
import path from "node:path";

/**
 * 结构化选型表连接器（示例实现）
 *
 * 数据源：data/catalog/structured_knowledge_base.json
 * 一张「需求 → 型号」映射表（selection_guide）加按类别分组的产品清单（products），
 * 供工具做确定性查表，不依赖向量检索。未提供该文件时安全降级（查不到 / 不命中）。
 *
 * 期望结构（字段均可省略）：
 * {
 *   "selection_guide": [{ "query": "需求描述关键词", "model": "DEMO-1000-A1 / DEMO-1000-B1", "note": "…" }],
 *   "products": { "类别": [{ "model": "DEMO-1000-A1", "desc": "…", "input": "…", "output": "…", "ch": "…" }] },
 *   "specs": { "power": "DC24V", "temp": "-10~55℃" },
 *   "code_rule": { "1": { "A1": "代码段含义" }, "2": { "B1": "代码段含义" } }
 * }
 */

interface GuideItem {
  query: string;
  model: string;
  note?: string;
  danger?: string;
}

interface ProductItem {
  model: string;
  desc: string;
  ch?: string;
  input?: string;
  output?: string;
  alias?: string[];
}

interface CatalogDoc {
  meta?: Record<string, string>;
  important_rules?: Record<string, unknown>;
  selection_guide?: GuideItem[];
  products?: Record<string, ProductItem[]>;
  specs?: Record<string, string>;
  /** 段序号（1 起，0 段为系列头）→ 代码 → 含义 */
  code_rule?: Record<string, Record<string, string>>;
  glossary?: Record<string, string>;
}

const EMPTY: CatalogDoc = { selection_guide: [], products: {} };

let cachedDoc: CatalogDoc | null = null;

function loadCatalog(): CatalogDoc {
  if (cachedDoc) return cachedDoc;
  const file = path.join(process.cwd(), "data", "catalog", "structured_knowledge_base.json");
  try {
    cachedDoc = JSON.parse(fs.readFileSync(file, "utf8")) as CatalogDoc;
  } catch {
    cachedDoc = EMPTY;
  }
  return cachedDoc;
}

function allProducts(kb: CatalogDoc): ProductItem[] {
  return Object.values(kb.products || {}).flat();
}

/** 从选型代码的编码规则里逐位解释含义 */
function explainCode(model: string, kb: CatalogDoc): string[] {
  const rules = kb.code_rule || {};
  const segs = model.split("-");
  const map: string[] = [`${segs[0]}：系列代码`];
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i];
    const dict = rules[String(i)] || {};
    if (dict[seg]) map.push(`${seg}：${dict[seg]}`);
  }
  return map;
}

/** 按型号查结构化条目（工具 get_model_detail 用） */
export function getModelDetail(model: string) {
  const kb = loadCatalog();
  const product = allProducts(kb).find((x) => x.model.toUpperCase() === model.toUpperCase());
  if (!product) return { found: false, model };
  return {
    found: true,
    ...product,
    codeMap: explainCode(product.model, kb),
    specs: kb.specs,
    source: "结构化选型表 products",
  };
}

export interface SelectionParams {
  category: string;
  input: string;
  output: string;
  channels: string;
  features: string[];
  evidence: string[];
}

/** 本地抽取选型参数：每一条都记录触发词，作为可见推理依据（示例关键词，请按自身产品调整） */
export function extractSelectionParams(q: string): SelectionParams {
  const evidence: string[] = [];
  let category = "";
  if (/变送器|温度变送/.test(q)) { category = "变送器"; evidence.push("变送器"); }
  else if (/控制器|调节器/.test(q)) { category = "控制器"; evidence.push("控制器"); }
  else if (/采集器|采集模块/.test(q)) { category = "采集器"; evidence.push("采集器"); }
  else if (/保护器|保护模块/.test(q)) { category = "保护器"; evidence.push("保护器"); }

  let input = "";
  if (/Pt100|pt100|热电阻|RTD|三线制/i.test(q)) { input = "Pt100热电阻(RTD)"; evidence.push("Pt100输入"); }
  else if (/K型|热电偶|TC输入|E型热电偶|S型热电偶/i.test(q)) { input = "热电偶(TC)"; evidence.push("热电偶输入"); }
  else if (/NAMUR|干接点|开关量|接近开关/i.test(q)) { input = "开关量"; evidence.push("开关量输入"); }
  else if (/4\s*[~～\-]\s*20\s*mA|电流输入|电流信号输入/i.test(q)) { input = "4~20mA电流"; evidence.push("4~20mA输入"); }

  let output = "";
  if (/继电器输出/.test(q)) { output = "继电器"; evidence.push("继电器输出"); }
  else if (/输出[^。；;]{0,12}4\s*[~～\-]\s*20\s*mA|4\s*[~～\-]\s*20\s*mA输出|输出4\s*[~～\-]\s*20/.test(q)) {
    output = "4~20mA"; evidence.push("4~20mA输出");
  }

  let channels = "";
  if (/一入一出|1入1出|一进一出|1进1出|单通道/.test(q)) { channels = "1入1出"; evidence.push("一入一出"); }
  else if (/一入二出|1入2出|一进二出|1进2出/.test(q)) { channels = "1入2出"; evidence.push("一入二出"); }
  else if (/二入二出|2入2出|二进二出|2进2出/.test(q)) { channels = "2入2出"; evidence.push("二入二出"); }

  const features: string[] = [];
  if (/HART/i.test(q)) features.push("HART");
  if (/SIL\s*3/i.test(q)) features.push("SIL3");
  if (/LCD|带显示|液晶/i.test(q)) features.push("带显示");
  if (/24V|20~30V/i.test(q)) features.push("24V供电");

  return { category, input, output, channels, features, evidence };
}

export interface CatalogHit {
  primary: string;
  alternate?: string;
  desc: string;
  reason: string[];
  codeMap: string[];
  source: string;
  score: number;
}

/** 在本地结构化表中做确定性选型，命中后直接给出型号与代码解读 */
export function matchModel(p: SelectionParams): CatalogHit | null {
  if (!p.input && !p.output && !p.channels) return null;
  const kb = loadCatalog();
  const guide = kb.selection_guide || [];
  let best: GuideItem | null = null;
  let bestScore = 0;
  for (const g of guide) {
    const q = String(g.query || "");
    let s = 0;
    if (p.input && q.toUpperCase().includes(p.input.toUpperCase())) s += 3;
    if (p.output && q.includes(p.output)) s += 2;
    if (p.channels && q.includes(p.channels)) s += 2;
    if (p.category && q.includes(p.category)) s += 2;
    if (/Pt100/i.test(p.input) && /Pt100/i.test(q)) s += 3;
    if (/热电偶/.test(p.input) && /热电偶|TC/i.test(q)) s += 3;
    if (/开关量/.test(p.input) && /干接点|NAMUR|开关量/i.test(q)) s += 3;
    if (s > bestScore) { bestScore = s; best = g; }
  }
  if (!best || bestScore < 4) return null;

  const models = best.model.split("/").map((x) => x.replace(/（[^）]*）|\([^)]*\)/g, "").trim()).filter(Boolean);
  const primary = models[0] || "";
  const alternate = models.find((m) => m !== primary);
  const product = allProducts(kb).find((x) => x.model === primary);

  const reason: string[] = [];
  if (p.input) reason.push(`输入 ${p.input}`);
  if (p.output) reason.push(`输出 ${p.output}`);
  if (p.channels) reason.push(`通道 ${p.channels}`);
  if (p.category) reason.push(`类别 ${p.category}`);
  if (p.features.length) reason.push(`附加要求：${p.features.join("、")}`);
  if (product?.desc) reason.push(`选型表条目：${product.desc}`);
  if (best.note) reason.push(best.note);
  if (best.danger) reason.push(`注意：${best.danger}`);

  return {
    primary,
    alternate,
    desc: product?.desc || `${p.input || "信号"}选型设备`,
    reason,
    codeMap: explainCode(primary, kb),
    source: "结构化选型表 selection_guide + 产品清单",
    score: bestScore,
  };
}
