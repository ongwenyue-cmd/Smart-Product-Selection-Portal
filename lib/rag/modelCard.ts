import fs from "node:fs";
import path from "node:path";

import type {
  LocalizedText,
  ProductRecommendation,
  SourceRef,
  Specification,
} from "@/lib/types";
import { getModelDetail } from "./catalog";
import { lookupPrice } from "./price";

/**
 * 型号参数卡：左侧「热门产品」或目录点选某个具体型号时，直接给出该型号的参数卡。
 *
 * 数据来源只有两处，均为受控数据，不做任何推断补全：
 *  1) data/catalog/structured_knowledge_base.json —— 结构化参数表
 *  2) 知识库上传的价格表（xlsx）—— 型号面价（按通道配置分行）
 * 查不到就如实告知没查到，不编参数。以下为示例实现，字段映射请按自身数据调整。
 */

const L = (zh: string, en: string): LocalizedText => ({ zh, en });

type Family = "sample" | "generic";

interface CatalogProduct {
  model: string;
  desc?: string;
  ch?: string;
  input?: string;
  output?: string;
  alias?: string[];
}

interface RawCatalog {
  specs?: Record<string, string>;
  products?: Record<string, CatalogProduct[]>;
}

let cached: RawCatalog | null = null;

function catalog(): RawCatalog {
  if (cached) return cached;
  const file = path.join(process.cwd(), "data", "catalog", "structured_knowledge_base.json");
  try {
    cached = JSON.parse(fs.readFileSync(file, "utf8")) as RawCatalog;
  } catch {
    cached = {};
  }
  return cached;
}

/** 按型号前缀判断产品大类（示例：DEMO- 前缀为示例产品，其余归为通用） */
export function familyOf(model: string): Family {
  return /^DEMO/i.test(model.toUpperCase()) ? "sample" : "generic";
}

const FAMILY_LABEL: Record<Family, LocalizedText> = {
  sample: L("示例设备", "Sample device"),
  generic: L("产品", "Product"),
};

/** 结构化参数表里的字段名 → 参数卡上可读的参数名（示例字段） */
const SPEC_LABEL: Record<string, LocalizedText> = {
  power: L("供电电源", "Power supply"),
  accuracy: L("测量精度", "Accuracy"),
  temp: L("工作温度", "Operating temperature"),
  mount: L("安装方式", "Mounting"),
  protection: L("防护等级", "Ingress protection"),
  communication: L("通信接口", "Communication"),
  response: L("响应时间", "Response time"),
  insulation: L("绝缘强度", "Insulation"),
  cert: L("认证", "Approval"),
};

const SOURCE: Record<Family, SourceRef> = {
  sample: { docName: "示例产品手册.md", version: "示例", page: "结构化参数表" },
  generic: { docName: "结构化参数表", page: "structured_knowledge_base.json" },
};

const PRICE_SRC: SourceRef = { docName: "知识库价格表", page: "价格表" };

function spec(label: LocalizedText, value: string, source?: SourceRef): Specification {
  return { label, value, ...(source ? { source } : {}) };
}

/** 价格表列头已写「面价」时不再重复包一层 */
function priceLabel(raw: string): LocalizedText {
  const text = raw && raw !== "面价" ? `面价（${raw}）` : "面价";
  return L(text, "List price");
}

/** 结构化参数表里能直接读到的参数 + 编码逐段解读 */
function buildFromDetail(model: string, family: Family): ProductRecommendation | null {
  const detail = getModelDetail(model) as unknown as
    | ({ found: false })
    | ({ found: true; codeMap: string[]; specs?: Record<string, string> } & CatalogProduct);
  if (!detail.found) return null;

  const src = SOURCE[family];
  const rows: Specification[] = [];

  if (detail.ch) rows.push(spec(L("通道配置", "Channels"), detail.ch, src));
  if (detail.input) rows.push(spec(L("输入", "Input"), detail.input, src));
  if (detail.output) rows.push(spec(L("输出", "Output"), detail.output, src));

  const table = detail.specs || catalog().specs || {};
  for (const [key, label] of Object.entries(SPEC_LABEL)) {
    const value = table[key];
    if (value) rows.push(spec(label, value, src));
  }

  const notes: LocalizedText[] = [];
  if (detail.desc) notes.push(L(detail.desc, detail.desc));
  const codeMap = (detail.codeMap || []).slice(0, 6);
  for (const line of codeMap) notes.push(L(line, line));
  if (detail.alias?.length) {
    notes.push(L(`常见叫法：${detail.alias.slice(0, 4).join("、")}`, `Also called: ${detail.alias.slice(0, 4).join(", ")}`));
  }

  return {
    id: `model-card-${model.toLowerCase()}`,
    product_name: model,
    category: FAMILY_LABEL[family],
    modelCode: model,
    tagline: L(detail.desc || FAMILY_LABEL[family].zh, detail.desc || FAMILY_LABEL[family].en),
    match_status: "exact_match",
    imageHint: family,
    cardKind: "catalog",
    matched_requirements: notes,
    unverified_requirements: [],
    compatibility: [],
    specifications: rows,
    strengths: [],
    limitations: [
      L(
        "参数取自结构化参数表；下单前请以现行受控说明书与认证证书复核。",
        "Parameters come from the structured parameter table; verify against current controlled manuals and certificates before ordering."
      ),
    ],
    source_documents: [src],
    next_action: "view_details",
  };
}

/** 只有价格表条目、没有结构化参数的型号：只给能确证的信息，不补参数 */
function buildFromPrice(model: string, family: Family): ProductRecommendation | null {
  const p = lookupPrice(model);
  if (!p.found && !p.options?.length) return null;

  const rows: Specification[] = [];
  if (p.found && p.entry) {
    if (p.entry.desc) rows.push(spec(L("说明", "Description"), p.entry.desc, PRICE_SRC));
    if (p.entry.io) rows.push(spec(L("通道 / 输入输出", "Channels"), p.entry.io, PRICE_SRC));
    rows.push(spec(priceLabel(p.entry.priceLabel), `${p.entry.price} 元`, PRICE_SRC));
  } else if (p.options?.length) {
    for (const opt of p.options) {
      rows.push(spec(L(`面价 · ${opt.io || "标准配置"}`, `List price · ${opt.io || "standard"}`), `${opt.price} 元`, PRICE_SRC));
    }
  }

  const notes: LocalizedText[] = [L("型号参数明细尚未纳入结构化参数表，价格与配置取自现行价格表。", "Detailed parameters are not yet in the structured table; configuration and price come from the current price list.")];

  return {
    id: `model-card-${model.toLowerCase()}`,
    product_name: model,
    category: FAMILY_LABEL[family],
    modelCode: model,
    tagline: L(FAMILY_LABEL[family].zh, FAMILY_LABEL[family].en),
    match_status: "needs_confirmation",
    imageHint: family,
    cardKind: "catalog",
    matched_requirements: notes,
    unverified_requirements: [],
    compatibility: [],
    specifications: rows,
    strengths: [],
    limitations: [
      L(
        "该型号的技术参数需与产品工程师核对后再用于设计选型。",
        "Technical parameters for this model must be confirmed with a product engineer before use in design."
      ),
    ],
    source_documents: [PRICE_SRC],
    next_action: "ask_engineer",
  };
}

/** 给已有参数卡补上现行价格（价格表里有才算，不推测） */
function withPrice(card: ProductRecommendation, model: string): ProductRecommendation {
  const p = lookupPrice(model);
  const rows = [...card.specifications];
  if (p.found && p.entry) {
    rows.push(spec(priceLabel(p.entry.priceLabel), `${p.entry.price} 元`, PRICE_SRC));
  } else if (p.options?.length) {
    for (const opt of p.options.slice(0, 4)) {
      rows.push(spec(L(`面价 · ${opt.io || "标准配置"}`, `List price · ${opt.io || "standard"}`), `${opt.price} 元`, PRICE_SRC));
    }
  }
  const docs = p.found || p.options?.length ? [...card.source_documents, PRICE_SRC] : card.source_documents;
  return { ...card, specifications: rows, source_documents: docs };
}

/** 主入口：型号 → 参数卡（查不到返回 null，由前端如实提示） */
export function buildModelCard(model: string): ProductRecommendation | null {
  const clean = model.trim().toUpperCase();
  if (!clean) return null;
  const family = familyOf(clean);

  const card = buildFromDetail(clean, family);
  if (card) return withPrice(card, clean);
  return buildFromPrice(clean, family);
}
