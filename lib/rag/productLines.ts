/**
 * 知识库「书架 / 子线」分类目录（纯数据，前后端共用，不依赖 fs）。
 *
 * 结构：产品线（书架）→ 子线（抽屉）→ 文档。
 * 文档自身带 `line` / `subline` 字段（存于 data/kb/index.json），
 * 目录只负责「有哪些书架可选」，不再复制文档归属。
 * 以下均为示例配置，请按自己的产品线调整 DEFAULT_LINES / RULES / MODEL_LINE_RULES。
 */

export interface SublineDef {
  zh: string;
  en: string;
}

export interface LineDef {
  zh: string;
  en: string;
  sublines: SublineDef[];
}

/** 未归入任何书架的文档归到这里（空字符串作为哨兵值，便于存 JSON） */
export const UNGROUPED = "";

/** 初始书架示例（占位）：请替换为自身产品线 */
export const DEFAULT_LINES: LineDef[] = [
  {
    zh: "示例产品线 A",
    en: "Sample line A",
    sublines: [{ zh: "系列 A1", en: "Series A1" }],
  },
  {
    zh: "示例产品线 B",
    en: "Sample line B",
    sublines: [
      { zh: "系列 B1", en: "Series B1" },
      { zh: "系列 B2", en: "Series B2" },
    ],
  },
  {
    zh: "示例产品线 C",
    en: "Sample line C",
    sublines: [],
  },
];

/**
 * 按文件名推断归属：仅用于升级前入库、没有分组字段的老文档，
 * 以及上传时选择「自动归类」。规则按具体到宽泛排序，先命中先用。
 * 以下为示例规则（匹配 DEMO-A1 / 系列 A1 等字样），请替换为自身命名规则。
 */
const RULES: Array<{ re: RegExp; line: string; subline: string }> = [
  { re: /DEMO-?A1|系列\s*A1/i, line: "示例产品线 A", subline: "系列 A1" },
  { re: /DEMO-?B1|系列\s*B1/i, line: "示例产品线 B", subline: "系列 B1" },
  { re: /DEMO-?B2|系列\s*B2/i, line: "示例产品线 B", subline: "系列 B2" },
  { re: /DEMO-?C|系列\s*C/i, line: "示例产品线 C", subline: "" },
];

export function inferGroup(filename: string): { line: string; subline: string } {
  for (const r of RULES) {
    if (r.re.test(filename)) return { line: r.line, subline: r.subline };
  }
  return { line: UNGROUPED, subline: UNGROUPED };
}

/** 书架名按语言取显示名；用户自建的书架没有英文时回落中文 */
export function lineLabel(l: { zh: string; en?: string }, lang: "zh" | "en"): string {
  if (!l.zh) return lang === "zh" ? "未分组" : "Ungrouped";
  return lang === "en" && l.en ? l.en : l.zh;
}

/**
 * 型号前缀 → 所属书架。
 * 用途：工程师模式选定「检索范围」后，结构化工具（型号详情 / 价格 / 图示）不经过
 * 知识库的书架过滤，必须在此先判归属，否则会出现「范围选 A 线、照样答 B 线型号参数」。
 * 判不出来的前缀返回空字符串，调用方按「不拦」处理，避免误伤新系列。
 */
const MODEL_LINE_RULES: Array<{ re: RegExp; line: string }> = [
  { re: /^DEMO-?A\d/i, line: "示例产品线 A" },
  { re: /^DEMO-?B\d/i, line: "示例产品线 B" },
  { re: /^DEMO-?C\d/i, line: "示例产品线 C" },
];

export function lineOfModel(model: string): string {
  const code = (model || "").trim();
  if (!code) return "";
  for (const r of MODEL_LINE_RULES) if (r.re.test(code)) return r.line;
  return "";
}

/** 类别名 / 子线名 / 书架名 → 所属书架（如「系列 A1」→ 示例产品线 A） */
export function lineOfLabel(label: string, lines: LineDef[] = DEFAULT_LINES): string {
  const t = (label || "").trim();
  if (!t) return "";
  const hit = lines.find(
    (l) => l.zh === t || (l.sublines || []).some((s) => s.zh === t || s.en === t)
  );
  return hit ? hit.zh : "";
}
