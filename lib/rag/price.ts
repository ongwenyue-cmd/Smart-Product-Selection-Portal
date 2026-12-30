import fs from "node:fs";
import path from "node:path";
import { loadIndex } from "./store";

/**
 * 确定性报价：从知识库上传的 xlsx 价格表中建立「型号 → 面价」索引。
 * 价格是结构化数据，不交给语义检索，也不交给模型推测。
 *
 * 唯一数据源是 index.json 中 status=ready 的 xlsx 文档：uploads 目录只是文件载体。
 * 绕过界面直接放进 uploads 的文件不在索引里，查价工具一律看不见——杜绝"删了还能查"。
 */

export interface PriceEntry {
  model: string;
  price: number;
  priceLabel: string;
  desc: string;
  io: string;
  sheet: string;
  file: string;
}

export interface PriceLookup {
  found: boolean;
  model?: string;
  entry?: PriceEntry;
  normalized?: string;
  candidates?: string[];
  needsChannel?: boolean;
  options?: Array<{ io: string; price: number }>;
}

interface PriceCache {
  stamp: string;
  entries: Map<string, PriceEntry[]>;
}

let cache: PriceCache | null = null;

function uploadsDir(): string {
  return path.join(process.cwd(), "data", "kb", "uploads");
}

function normModel(s: unknown): string {
  return String(s || "").trim().toUpperCase().replace(/\s+/g, "");
}

function isModel(s: string): boolean {
  return /^(?=.*[A-Z])[A-Z0-9（）()/+\-]+$/.test(s);
}

/** 通道配置归一：二入二出 / 2入2出 / 2进2出 → 2入2出 */
export function normChannel(s: unknown): string {
  return String(s || "")
    .trim()
    .replace(/[一二两]/g, "2")
    .replace(/三/g, "3")
    .replace(/四/g, "4")
    .replace(/进/g, "入")
    .replace(/\s+/g, "");
}

/** 只认索引里 ready 的 xlsx 文档，返回其 `${id}_文件名` 物理文件清单 */
function indexedPriceFiles(dir: string): string[] {
  const index = loadIndex();
  // 以索引为准：只有界面上传并已 ready 的表格文档才参与查价
  const ready = new Set(
    index.documents
      .filter((d) => d.status === "ready" && d.source_type === "xlsx" && /^[A-Za-z0-9_-]+$/.test(d.id))
      .map((d) => d.id),
  );
  if (!ready.size) return [];
  const out: string[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (!/\.(xlsx|xls)$/i.test(f)) continue;
    // 上传时物理名为 `${id}_原文件名`，id 白名单外的文件（手工拷入等）一律忽略
    const id = f.indexOf("_") >= 0 ? f.slice(0, f.indexOf("_")) : "";
    if (ready.has(id)) out.push(f);
  }
  return out;
}

export function loadPriceIndex(): Map<string, PriceEntry[]> {
  const dir = uploadsDir();
  if (!fs.existsSync(dir)) return new Map();
  const files = indexedPriceFiles(dir);
  // stamp 同时包含索引指纹与文件指纹：增删/改名文档时即使文件未变也能让缓存失效
  const index = loadIndex();
  const indexStamp = index.documents
    .filter((d) => d.status === "ready" && d.source_type === "xlsx")
    .map((d) => `${d.id}:${d.version}`)
    .sort()
    .join("|");
  const stamp = indexStamp + "#" + files
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return `${f}:${st.mtimeMs}:${st.size}`;
    })
    .join("|");
  if (cache && cache.stamp === stamp) return cache.entries;

  // 同一型号常按通道配置占多行（如 DEMO-1000 1入1出900 / 2入2出1500），必须保留全部
  const entries = new Map<string, PriceEntry[]>();
  for (const file of files) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const XLSX = require("xlsx") as typeof import("xlsx");
      const wb = XLSX.read(fs.readFileSync(path.join(dir, file)), { type: "buffer" });
      for (const sheet of wb.SheetNames) {
        const ws = wb.Sheets[sheet];
        if (!ws) continue;
        const rows = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, defval: "" });
        if (!rows.length) continue;

        // 合并单元格的值向下填充（型号表的「说明」常跨多行合并）
        const merges = (ws["!merges"] || []) as Array<{ s: { r: number; c: number }; e: { r: number; c: number } }>;
        for (const mg of merges) {
          const v = rows[mg.s.r]?.[mg.s.c];
          if (String(v ?? "").trim() === "") continue;
          for (let r = mg.s.r; r <= mg.e.r; r++) {
            for (let c = mg.s.c; c <= mg.e.c; c++) {
              if (!rows[r]) rows[r] = [];
              if (String(rows[r][c] ?? "").trim() === "") rows[r][c] = v;
            }
          }
        }

        // 找真正的列头：同一行同时含「型号」和「面价/销售价/价格」
        let hr = -1, mi = -1, pi = -1, di = -1, ii = -1, priceLabel = "面价";
        for (let i = 0; i < Math.min(rows.length, 12); i++) {
          const vals = rows[i].map((x) => String(x ?? "").trim());
          const m = vals.findIndex((v) => v === "型号");
          const p = vals.findIndex((v) => /^(面价|销售价|价格|含税价)$/.test(v));
          if (m >= 0 && p >= 0) {
            hr = i;
            mi = m;
            pi = p;
            priceLabel = vals[p];
            di = vals.findIndex((v) => v === "说明" || v === "描述" || v === "产品名称");
            ii = vals.findIndex((v) => /输入输出|通道/.test(v));
            break;
          }
        }
        if (hr < 0) continue;

        for (let i = hr + 1; i < rows.length; i++) {
          const model = normModel(rows[i]?.[mi]);
          if (!isModel(model)) continue;
          const price = Number(String(rows[i]?.[pi] ?? "").replace(/[,¥￥\s]/g, ""));
          if (!Number.isFinite(price) || price <= 0) continue;
          const entry: PriceEntry = {
            model,
            price,
            priceLabel,
            desc: di >= 0 ? String(rows[i]?.[di] ?? "").trim() : "",
            io: ii >= 0 ? String(rows[i]?.[ii] ?? "").trim() : "",
            sheet,
            file,
          };
          const list = entries.get(model) || [];
          if (!list.some((x) => x.io === entry.io && x.price === entry.price)) list.push(entry);
          entries.set(model, list);
        }
      }
    } catch {
      // 单个价格文件解析失败不影响其他文件
    }
  }
  cache = { stamp, entries };
  return entries;
}

/** 精确查价；带后缀的订货型号先原样查，再尝试去后缀。同型号多行时按通道配置选。 */
export function lookupPrice(input: string, channels = ""): PriceLookup {
  const idx = loadPriceIndex();
  const q = normModel(input);
  if (!q) return { found: false };

  let list = idx.get(q);
  let normalized: string | undefined;
  // 去掉常见订货后缀 /W00、/W01 后再查
  const base = q.replace(/\/[A-Z0-9]+$/, "");
  if (!list?.length && base !== q && idx.has(base)) {
    list = idx.get(base);
    normalized = base;
  }

  if (!list?.length) {
    const candidates = Array.from(idx.keys()).filter((k) => k.startsWith(base)).slice(0, 6);
    return { found: false, normalized: base, candidates };
  }

  // 同一型号多行：按用户给的通道配置定唯一价
  const options = list.map((e) => ({ io: e.io, price: e.price }));
  const ch = normChannel(channels);
  if (ch) {
    const hit = list.find((e) => normChannel(e.io) === ch)
      || list.find((e) => normChannel(e.io).includes(ch) || ch.includes(normChannel(e.io)));
    if (hit) return { found: true, model: hit.model, entry: hit, normalized };
    return { found: false, normalized, needsChannel: true, candidates: options.map((o) => `${o.io}（${o.price}元）`), options };
  }

  if (list.length === 1) return { found: true, model: list[0].model, entry: list[0], normalized };
  // 没给通道且价格不唯一：交给模型追问用户，不能擅自取其中一条
  return { found: false, normalized, needsChannel: true, candidates: options.map((o) => `${o.io}（${o.price}元）`), options };
}

export function priceIndexStats() {
  const idx = loadPriceIndex();
  const files = new Set<string>();
  let rows = 0;
  for (const list of idx.values()) {
    rows += list.length;
    for (const e of list) files.add(e.file);
  }
  return { models: idx.size, rows, files: Array.from(files) };
}
