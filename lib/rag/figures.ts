/**
 * 图示服务：把知识库 PDF 的指定页渲染成 PNG，交给 Agent 直接展示。
 *
 * 判定只做两件事，不做区域切图、不建索引文件、不加配置层：
 * 1) 一页里「这张图属于哪个型号」：图题上方最近的产品标题（型号 + 产品名）。
 *    不用页首型号——同一份手册的一页里可能同时出现多个型号的图题与规格，
 *    页首型号只能代表第一个产品；整页没有型号时回退到手册型号。
 * 2) 匹配：型号命中就用；没命中但同手册里有同类产品的图，就给参考图并附一句差异说明；
 *    都没有就返回空，由上层列出该手册里带图的型号，让用户自己选。
 */
import fs from "node:fs";
import path from "node:path";
import { loadIndex } from "./store";

const DATA_DIR = path.join(process.cwd(), "data", "kb");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const FIG_DIR = path.join(DATA_DIR, "figures");
// pdfjs 校验字体目录必须以正斜杠结尾，Windows 反斜杠会被判为「缺少结尾斜杠」
const STD_FONT_DIR = path.join(process.cwd(), "node_modules", "pdfjs-dist", "standard_fonts").replace(/\\/g, "/") + "/";

/** 交付给前端的图引用：不含任何本地路径，只有可访问的 URL 与展示信息 */
export interface FigureRef {
  docId: string;
  /** 原始文件名，仅工程师模式展示 */
  filename: string;
  page: number;
  title: string;
  caption: string;
  url: string;
  width: number;
  height: number;
  /** 不是该型号原图时的差异说明，必须随图展示 */
  caveat?: string;
}

export type FigureKind = "wiring" | "dimension" | "structure";

export interface FigureHit {
  docId: string;
  filename: string;
  page: number;
  title: string;
  score: number;
  snippet: string;
  /** 该页完整文本：让模型能直接引用图上的端子编号表，不必只靠图 */
  pageText: string;
  url: string;
  /** 这张图归属的型号（原始写法），如 DEMO-1000 */
  model: string;
  /** 归属型号的产品名，如 温度变送器 */
  product: string;
  /** 判定依据，工程师模式可用于回溯 */
  evidence: string;
  /** true = 同手册同类产品的参考图，不是该型号原图 */
  isReference: boolean;
  /** 参考图必须转述给用户的差异说明 */
  caveat?: string;
}

export const KIND_LABEL: Record<FigureKind, string> = {
  wiring: "接线图",
  dimension: "外形与安装尺寸图",
  structure: "结构与组成图",
};

/** 图题识别：必须命中真正的图题，技术指标里的"外形尺寸："不算 */
const FIG_PATTERNS: Array<{ kind: FigureKind; re: RegExp }> = [
  { kind: "wiring", re: /应用接线图|接线示意图|端子接线图|接线端子图|接线图/g },
  { kind: "dimension", re: /外形与安装尺寸图|外形尺寸图|安装尺寸图|安装图|开孔尺寸图|尺寸图/g },
  { kind: "structure", re: /原理框图|结构示意图|结构图|框图|组成图|分解图/g },
];

// ==================== 型号与产品名 ====================

// 型号里的连字符、下划线在 PDF 抽文中常被空格拆开，比对前统一去掉分隔符
const squash = (s: string) => s.toLowerCase().replace(/[\s\-_/．.·]/g, "");

const MODEL_RE = /[A-Za-z]{1,5}\d{1,4}[A-Za-z]?(?:-[A-Za-z0-9]{1,8})*/g;
/** 型号键最短长度：短于此的（IP67、P66、AO）都是规格词 */
const MIN_KEY = 5;

/** 品类词：型号后面紧跟这些词才算"这一段的标题"，正文里的顺带提及不算 */
const PRODUCT_WORDS = "变送器|探测器|保护器|采集器|转换器|显示器|控制器|隔离器|模块";
const PRODUCT_RE = new RegExp(`^[\\s:：\\-–—]*([\\u4e00-\\u9fa5A-Za-z0-9（）()、/·\\s]{1,26}?)(${PRODUCT_WORDS})`);

/** 取文本里最长的型号代号（保留原始大小写） */
function longestCode(text: string): string {
  const found = String(text || "").match(MODEL_RE) || [];
  let best = "";
  for (const f of found) if (squash(f).length > squash(best).length) best = f;
  return best;
}

/**
 * 订货号 → 主型号：DEMO-1000-A1 → DEMO-1000。
 * 图页标题只印主型号，"-A1" 是订货后缀，纸上从来不印；
 * 首段过短时（如 DA1- 这类短前缀本身就是型号主体）保留整串，避免误剥。
 */
export function baseModel(model: string): string {
  const raw = String(model || "").trim();
  const cut = raw.indexOf("-");
  if (cut <= 0) return raw;
  const head = raw.slice(0, cut).trim();
  return squash(head).length >= MIN_KEY ? head : raw;
}

/** 型号比对阶梯：整串订货号 → 主型号 → 去尾字母的系列核心（DEMO300E→DEMO300） */
export function modelVariants(model: string): string[] {
  const raw = String(model || "").trim();
  if (!raw) return [];
  const out: string[] = [];
  const push = (s: string) => {
    const k = squash(s);
    // 型号必须是「字母+数字」：普通词组、4-20mA 这类不是型号
    if (k.length < 4 || !/[0-9]/.test(k) || !/[a-z]/.test(k)) return;
    if (!out.includes(k)) out.push(k);
  };
  const code = longestCode(raw) || raw;
  push(code);
  const base = baseModel(code);
  push(base);
  if (/^[A-Za-z]{2,}\d{3,}[A-Za-z]$/.test(base)) push(base.slice(0, -1));
  return out;
}

/** 兼容旧调用 */
export function modelTokens(model: string): string[] {
  return modelVariants(model);
}

/** 从任意文本里取最长的型号代号（小写去分隔符） */
export function modelCode(text: string): string {
  const best = squash(longestCode(text));
  return best.length >= 4 ? best : "";
}

interface ProductSection {
  pos: number;
  model: string;
  product: string;
}

/**
 * 一页里的产品标题：型号 + 紧邻的产品名，如 "DEMO-1000 温度变送器"。
 * 一页可以有多个，"可用 DEMO-2000 代替"这种正文提及不会成为标题。
 */
function productSections(text: string): ProductSection[] {
  const out: ProductSection[] = [];
  const re = new RegExp(MODEL_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const tail = text.slice(m.index + m[0].length, m.index + m[0].length + 30);
    const pm = tail.match(PRODUCT_RE);
    if (!pm) continue;
    const product = (pm[1] + pm[2]).replace(/\s+/g, "").trim();
    if (product.length < 3) continue;
    out.push({ pos: m.index, model: m[0], product });
  }
  return out;
}

/** 产品名规范化，用来判"同类产品"：温度变送器（3 线制）→ 温度变送器 */
const familyKeyOf = (product: string) => String(product || "").replace(/[（(].*?[)）]/g, "").replace(/\s+/g, "");

/** 大类：温变/热电偶/热电阻/电位器同属温度类，接线结构一致 */
function macroFamilyOf(product: string): string {
  const p = familyKeyOf(product);
  if (/温变|热电偶|热电阻|电位器/.test(p)) return "temperature";
  if (/配电/.test(p)) return "power";
  if (/开关量/.test(p)) return "switch";
  if (/采集/.test(p)) return "daq";
  if (/浪涌|电涌/.test(p)) return "spd";
  if (/探测/.test(p)) return "detector";
  if (/信号转换|电流隔离|信号隔离|隔离器|变送|转换/.test(p)) return "signal";
  return p || "unknown";
}

// ==================== 页内图题 → 归属型号 ====================

interface PageFigure {
  page: number;
  kind: FigureKind;
  title: string;
  modelRaw: string;
  product: string;
  evidence: string;
}

interface DocFigures {
  docId: string;
  filename: string;
  /** 说明书标识型号（文件名优先，退回封面型号） */
  docModel: string;
  docProduct: string;
  /** 这本手册里出现过的型号（key → 原始写法），用来判断"手册是否覆盖该型号" */
  models: Record<string, string>;
  /** 型号 → 产品名 */
  products: Record<string, string>;
  figures: PageFigure[];
}

// ==================== 内存缓存上限 ====================
/**
 * 极简 LRU：Map 的迭代顺序即插入顺序，命中时先删后插刷新热度，超限淘汰最旧。
 * 图页文本与 PNG 都是大对象，不设上限会随运行时长单调增长（t3.micro 只有 1.9G）。
 */
function lruGet<K, V>(m: Map<K, V>, k: K): V | undefined {
  const v = m.get(k);
  if (v !== undefined) { m.delete(k); m.set(k, v); }
  return v;
}

function lruSet<K, V>(m: Map<K, V>, k: K, v: V, max: number): void {
  if (m.has(k)) m.delete(k);
  m.set(k, v);
  while (m.size > max) {
    const oldest = m.keys().next().value as K | undefined;
    if (oldest === undefined) break;
    m.delete(oldest);
  }
}

const LIMITS = { docs: 4, pageText: 16, text: 16, png: 24 };

const docCache = new Map<string, DocFigures[]>();

/** 供 /api/health 观测各缓存规模，便于判断是否逼近上限 */
export function figureCacheStats() {
  return { docs: docCache.size, pageText: pageTextCache.size, text: textCache.size, png: pngCache.size };
}

/** 文件名里的型号：说明书-DEMO-1000-V20220311.pdf → DEMO-1000 */
function fileModel(filename: string): string {
  const cleaned = String(filename || "").replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[-_ ]?[Vv]?\d{6,}/g, "");
  return longestCode(cleaned);
}

/** 一页：抓产品标题与图题，图题归属上方最近的产品标题 */
function scanPage(doc: Omit<DocFigures, "models" | "products" | "figures">, page: number, text: string): PageFigure[] {
  const secs = productSections(text);
  const out: PageFigure[] = [];
  for (const { kind, re } of FIG_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      let owner: ProductSection | null = null;
      for (const s of secs) {
        if (s.pos <= m.index) owner = s;
        else break;
      }
      const modelRaw = owner?.model || doc.docModel;
      if (!modelRaw) continue;
      const product = owner?.product || doc.docProduct;
      out.push({
        page,
        kind,
        title: `${modelRaw} ${m[0]}`,
        modelRaw,
        product: product || "",
        evidence: owner
          ? `第 ${page} 页图题「${m[0]}」上方最近的产品标题是「${owner.model} ${owner.product}」`
          : `第 ${page} 页图题「${m[0]}」，该页无产品标题，按说明书标识型号「${doc.docModel}」归属`,
      });
    }
  }
  return out;
}

async function scanDocs(): Promise<DocFigures[]> {
  const index = loadIndex();
  const pdfs = index.documents.filter((d) => d.source_type === "pdf" && d.status === "ready");
  const sig = pdfs.map((d) => `${d.id}:${d.version ?? 1}`).join("|");
  const cached = lruGet(docCache, sig);
  if (cached) return cached;

  const docs: DocFigures[] = [];
  for (const doc of pdfs) {
    let pages: TextPage[] = [];
    try {
      pages = await pageTexts(doc.id);
    } catch {
      continue;
    }
    if (!pages.length) continue;
    const coverSec = productSections(pages[0]?.text || "")[0];
    const head = {
      docId: doc.id,
      filename: doc.filename,
      docModel: fileModel(doc.filename) || coverSec?.model || "",
      docProduct: coverSec?.product || "",
    };
    const models: Record<string, string> = {};
    const products: Record<string, string> = {};
    const figures: PageFigure[] = [];
    for (const p of pages) {
      for (const s of productSections(p.text)) {
        const k = squash(s.model);
        if (k.length < MIN_KEY) continue;
        if (!models[k]) models[k] = s.model;
        if (!products[k]) products[k] = s.product;
      }
      figures.push(...scanPage(head, p.num, p.text));
    }
    docs.push({ ...head, models, products, figures });
  }
  lruSet(docCache, sig, docs, LIMITS.docs);
  return docs;
}

// ==================== 取图 ====================

const pageTextCache = new Map<string, TextPage[]>();

async function pageTextOf(docId: string, page: number): Promise<string> {
  let pages = lruGet(pageTextCache, docId);
  if (!pages) {
    pages = await pageTexts(docId);
    lruSet(pageTextCache, docId, pages, LIMITS.pageText);
  }
  return pages.find((p) => p.num === page)?.text || "";
}

/**
 * 按型号取图：先找图上标注该型号的页；没有就给同手册同类产品的参考图（带差异说明）；
 * 都没有返回空，由上层列出该手册里带图的型号让用户选。绝不跨手册拿别的产品图充数。
 */
export async function findFigures(opts: {
  model?: string;
  kind?: FigureKind;
  keywords?: string;
  limit?: number;
}): Promise<FigureHit[]> {
  const kind: FigureKind = opts.kind && KIND_LABEL[opts.kind] ? opts.kind : "wiring";
  const rawModel = String(opts.model || "").trim();
  const limit = Math.max(1, Math.min(opts.limit ?? 3, 5));
  const extra = String(opts.keywords || "").split(/[,，、\s]+/).filter((s) => s.length >= 2);
  const docs = await scanDocs();
  const variants = modelVariants(rawModel);
  const label = KIND_LABEL[kind];

  const build = async (items: Array<{ d: DocFigures; f: PageFigure; bonus: number; reference: boolean; caveat?: string }>): Promise<FigureHit[]> => {
    const fullCode = variants[0] && variants[0].length >= 8 ? variants[0] : "";
    const hits: FigureHit[] = [];
    const seen = new Set<string>();
    for (const { d, f, bonus, reference, caveat } of items) {
      const key = `${d.docId}#${f.page}`;
      if (seen.has(key)) continue; // 同一页多张同类图只留一条，避免重复展示
      seen.add(key);
      const text = await pageTextOf(d.docId, f.page);
      // 型号规格表里就列着用户给的订货号 → 这页对得上他的具体配置，优先
      let score = 10 + bonus + (fullCode && squash(text).includes(fullCode) ? 3 : 0);
      for (const kw of extra) if (kw && text.includes(kw)) score += 1.5;
      hits.push({
        docId: d.docId,
        filename: d.filename,
        page: f.page,
        title: f.title,
        score,
        snippet: text.slice(0, 120),
        pageText: text,
        url: figureUrl(d.docId, f.page),
        model: f.modelRaw,
        product: f.product,
        evidence: f.evidence,
        isReference: reference,
        caveat,
      });
    }
    hits.sort((a, b) => b.score - a.score || a.page - b.page);
    if (!hits.length) return [];
    // 只留与最佳页同一种图题的页：「接线图」页与故障表里提一句「端子接线图」的页不是一类东西
    const top = hits[0];
    const topMark = top.title.replace(/^\S+\s*/, "");
    return hits
      .filter((h) => h.score >= top.score - 1 && h.title.replace(/^\S+\s*/, "") === topMark)
      .slice(0, limit);
  };

  if (variants.length) {
    // ① 图上就标着这个型号（含订货号整串列在型号规格表里的页）
    const exact = docs.flatMap((d) =>
      d.figures
        .filter((f) => f.kind === kind && variants.includes(squash(f.modelRaw)))
        .map((f) => ({ d, f, bonus: 6, reference: false })),
    );
    if (exact.length) return build(exact);
    // ② 同手册里同类/同大类产品的参考图：型号没单独成页时，别直接判"没有"
    const baseKey = variants[1] || variants[0];
    const targetProduct = docs.map((d) => d.products[baseKey]).find(Boolean) || "";
    const targetFamily = familyKeyOf(targetProduct);
    const targetMacro = macroFamilyOf(targetProduct);
    const holder = docs.filter((d) => d.models[baseKey]);
    if ((targetFamily || targetMacro) && holder.length) {
      const near = holder.flatMap((d) =>
        d.figures
          .filter((f) => f.kind === kind)
          .filter((f) => familyKeyOf(f.product) === targetFamily || macroFamilyOf(f.product) === targetMacro)
          .map((f) => {
            const sameFamily = familyKeyOf(f.product) === targetFamily;
            return {
              d,
              f,
              bonus: sameFamily ? 2 : 0,
              reference: true,
              caveat: sameFamily
                ? `说明书中未单列该型号的${label}页；此图为同系列同类产品「${f.modelRaw} ${f.product}」的${label}，端子排布可参考，端子定义以本型号的型号规格表为准。`
                : `说明书中未单列该型号的${label}页；此图为同系列同大类产品「${f.modelRaw} ${f.product}」的${label}，仅可参考端子排布与安装方式，输入侧接线要求与本型号不同，施工前请核对该型号的型号规格表。`,
            };
          }),
      );
      if (near.length) return build(near);
    }
  } else if (rawModel) {
    // 没给型号、只给了产品名（如"温度变送器"）：按文件名/产品名里含这个词的图页找
    const named = docs.flatMap((d) =>
      d.figures
        .filter((f) => f.kind === kind)
        .filter((f) => d.filename.includes(rawModel) || (!!f.product && f.product.includes(rawModel)))
        .map((f) => ({ d, f, bonus: 2, reference: false })),
    );
    if (named.length) return build(named);
  }

  return [];
}

/**
 * 知识库里收录了哪些型号的某类图示——未命中时用来如实告知用户"有这些、没有那个"，
 * 而不是让模型去猜、去换相近型号重试。
 */
export async function figureCoverage(
  kind: FigureKind = "wiring",
): Promise<Array<{ filename: string; models: string[]; pages: number[] }>> {
  const docs = await scanDocs();
  return docs
    .map((d) => {
      const figs = d.figures.filter((f) => f.kind === kind);
      return {
        filename: d.filename,
        models: [...new Set(figs.map((f) => f.modelRaw))],
        pages: [...new Set(figs.map((f) => f.page))].sort((a, b) => a - b),
      };
    })
    .filter((x) => x.pages.length > 0);
}

// ==================== PDF 页文本与渲染 ====================

type TextPage = { num: number; text: string };

type PdfPageLike = {
  getViewport(o: { scale: number }): { width: number; height: number };
  render(o: Record<string, unknown>): { promise: Promise<void> };
  getTextContent(): Promise<{ items: Array<{ str?: string }> }>;
};

type PdfDocLike = {
  numPages: number;
  getPage(n: number): Promise<PdfPageLike>;
  destroy(): Promise<void>;
};

type PdfjsLike = {
  getDocument(o: Record<string, unknown>): { promise: Promise<PdfDocLike> };
};

const textCache = new Map<string, TextPage[]>();

/** 文档删除后清掉它的图页文本内存缓存，避免已删文档仍能被图页检索命中 */
export function clearFigureCache(docId: string): void {
  textCache.delete(docId);
  pageTextCache.delete(docId);
  docCache.clear(); // 文档清单变了，按签名缓存的整本扫描结果一并失效
}

let pdfjsPromise: Promise<PdfjsLike> | null = null;

function ensureDir() {
  fs.mkdirSync(FIG_DIR, { recursive: true });
}

async function loadPdfjs(): Promise<PdfjsLike> {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs").then((m) => m as unknown as PdfjsLike);
  }
  return pdfjsPromise;
}

function findPdfFile(docId: string): { file: string; filename: string } | null {
  const index = loadIndex();
  const doc = index.documents.find((d) => d.id === docId && d.source_type === "pdf");
  if (!doc) return null;
  if (!fs.existsSync(UPLOAD_DIR)) return null;
  const name = fs.readdirSync(UPLOAD_DIR).find((n) => n.startsWith(`${docId}_`) && n.toLowerCase().endsWith(".pdf"));
  if (!name) return null;
  return { file: path.join(UPLOAD_DIR, name), filename: doc.filename };
}

async function openPdf(docId: string): Promise<{ doc: PdfDocLike; filename: string } | null> {
  const found = findPdfFile(docId);
  if (!found) return null;
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(fs.readFileSync(found.file));
  const task = pdfjs.getDocument({
    data,
    useSystemFonts: false,
    isEvalSupported: false,
    standardFontDataUrl: fs.existsSync(STD_FONT_DIR) ? STD_FONT_DIR : undefined,
    verbosity: 0,
    // 关闭字体/图像之外的额外请求，避免 Node 环境下尝试 fetch
    disableFontFace: true,
  });
  const doc = await task.promise;
  return { doc, filename: found.filename };
}

/** 逐页提取文本（带磁盘缓存），用于定位含图示的页 */
export async function pageTexts(docId: string): Promise<TextPage[]> {
  const mem = lruGet(textCache, docId);
  if (mem) return mem;

  ensureDir();
  const cacheFile = path.join(FIG_DIR, `pages-${docId}.json`);
  if (fs.existsSync(cacheFile)) {
    try {
      const pages = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as TextPage[];
      if (Array.isArray(pages) && pages.length) {
        lruSet(textCache, docId, pages, LIMITS.text);
        return pages;
      }
    } catch {
      /* 缓存损坏则重新生成 */
    }
  }

  const opened = await openPdf(docId);
  if (!opened) return [];
  const { doc } = opened;
  const out: TextPage[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const text = tc.items.map((it) => it.str || "").join(" ").replace(/\s+/g, " ").trim();
      out.push({ num: i, text });
    }
  } finally {
    await doc.destroy().catch(() => undefined);
  }
  lruSet(textCache, docId, out, LIMITS.text);
  try {
    fs.writeFileSync(cacheFile, JSON.stringify(out), "utf8");
  } catch {
    /* 缓存写失败不影响主流程 */
  }
  return out;
}

// 默认按 3 倍渲染：卡片里缩到约 570 CSS px，2 倍在高分屏上会发虚，看不清端子号
export function figureUrl(docId: string, page: number, scale = 3): string {
  return `/api/kb/figure?doc=${encodeURIComponent(docId)}&page=${page}&scale=${scale}`;
}

const pngCache = new Map<string, { buffer: Buffer; width: number; height: number }>();

/** 把某一页渲染成 PNG */
export async function renderFigure(
  docId: string,
  page: number,
  scale = 3,
): Promise<{ buffer: Buffer; width: number; height: number }> {
  const s = Math.max(1, Math.min(scale, 4));
  const key = `${docId}-p${page}-s${s}`;
  const mem = lruGet(pngCache, key);
  if (mem) return mem;

  ensureDir();
  const file = path.join(FIG_DIR, `${key}.png`);
  if (fs.existsSync(file)) {
    const buffer = fs.readFileSync(file);
    const size = pngSize(buffer);
    const entry = { buffer, ...size };
    lruSet(pngCache, key, entry, LIMITS.png);
    return entry;
  }

  const opened = await openPdf(docId);
  if (!opened) throw new Error("图示源文件不存在，请重新上传该说明书");
  const { doc } = opened;
  try {
    if (page < 1 || page > doc.numPages) throw new Error(`页码超出范围（共 ${doc.numPages} 页）`);
    const pdfPage = await doc.getPage(page);
    const viewport = pdfPage.getViewport({ scale: s });
    const width = Math.ceil(viewport.width);
    const height = Math.ceil(viewport.height);
    const { createCanvas } = await import("@napi-rs/canvas");
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    // PDF 页面本身是透明的，垫白底避免前端深色主题下变成黑块
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    await pdfPage.render({ canvasContext: ctx, viewport, canvas }).promise;
    const buffer = canvas.toBuffer("image/png");
    try {
      fs.writeFileSync(file, buffer);
    } catch {
      /* 落盘失败不影响本次返回 */
    }
    const entry = { buffer, width, height };
    lruSet(pngCache, key, entry, LIMITS.png);
    return entry;
  } finally {
    await doc.destroy().catch(() => undefined);
  }
}

/** 从 PNG 头部读像素尺寸，避免读缓存文件时再解一次图 */
function pngSize(buf: Buffer): { width: number; height: number } {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  return { width: 0, height: 0 };
}

/** 组装成前端所需的图引用 */
export async function toFigureRef(hit: FigureHit): Promise<FigureRef> {
  let width = 0;
  let height = 0;
  try {
    const r = await renderFigure(hit.docId, hit.page);
    width = r.width;
    height = r.height;
  } catch {
    /* 尺寸拿不到时前端按自适应处理 */
  }
  return {
    docId: hit.docId,
    filename: hit.filename,
    page: hit.page,
    title: hit.title,
    caption: `第 ${hit.page} 页`,
    url: hit.url,
    width,
    height,
    caveat: hit.caveat,
  };
}
