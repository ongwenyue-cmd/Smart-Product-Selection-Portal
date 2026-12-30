import fs from "node:fs";
import path from "node:path";
import { DEFAULT_LINES, type LineDef } from "./productLines";

/**
 * 书架目录持久化：data/kb/groups.json。
 * 文件不存在时用 DEFAULT_LINES 播种（只读不写，避免 GET 也改盘）；
 * 增删改由管理端接口显式保存。
 */
const DIR = path.join(process.cwd(), "data", "kb");
const FILE = path.join(DIR, "groups.json");

function sanitize(raw: unknown): LineDef[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LineDef[] = [];
  for (const l of raw) {
    if (!l || typeof l !== "object") continue;
    const zh = String((l as LineDef).zh || "").trim();
    if (!zh) continue;
    const en = String((l as LineDef).en || "").trim() || zh;
    const subs = Array.isArray((l as LineDef).sublines) ? (l as LineDef).sublines : [];
    const sublines = subs
      .map((s) => {
        const szh = String(s?.zh || "").trim();
        return szh ? { zh: szh, en: String(s?.en || "").trim() || szh } : null;
      })
      .filter((s): s is { zh: string; en: string } => !!s);
    out.push({ zh, en, sublines });
  }
  return out.length ? out : null;
}

export function loadLines(): LineDef[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, "utf8")) as { lines?: unknown };
    return sanitize(parsed.lines) || DEFAULT_LINES;
  } catch {
    return DEFAULT_LINES;
  }
}

export function saveLines(lines: LineDef[]): LineDef[] {
  const clean = sanitize(lines) || DEFAULT_LINES;
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ lines: clean }, null, 2), "utf8");
  fs.renameSync(tmp, FILE);
  return clean;
}
