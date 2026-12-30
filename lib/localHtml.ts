import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 本地 HTML 程序「价格查询」路径配置。
 * 只在 data/config/local-html.json 保存一条绝对路径字符串，
 * 绝不复制/上传程序本体到平台目录。iframe 通过服务端路由实时读取原文件。
 */
const FILE = path.join(process.cwd(), "data", "config", "local-html.json");

export interface BrowseEntry {
  name: string;
  path: string;
  type: "dir" | "file";
}

const isHtmlFile = (p: string) => /\.(html?|htm)$/i.test(p);

/** 禁止浏览/代理的系统敏感目录（大小写不敏感） */
const DENY_SEGMENTS = [
  "windows", "system32", "syswow64", "programdata", "program files",
  "program files (x86)", "appdata", "node_modules", ".git", ".next",
];
/** 判断路径是否落入敏感目录；用于目录浏览与资源代理 */
function isDenied(p: string): boolean {
  const norm = path.resolve(p).replace(/[\\/]/g, "/").toLowerCase();
  return DENY_SEGMENTS.some((seg) => norm.split("/").includes(seg));
}

/** 规范化并校验一个本地 HTML 文件路径；非法返回 null */
function safeHtmlPath(input: string): string | null {
  const p = String(input || "").trim();
  if (!p) return null;
  const abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(p);
  if (!isHtmlFile(abs)) return null;
  try {
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  } catch {
    return null;
  }
  return abs;
}

export function getLocalHtmlPath(): string {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, "utf8")) as { filePath?: unknown };
    return typeof raw?.filePath === "string" ? raw.filePath : "";
  } catch {
    return "";
  }
}

export function setLocalHtmlPath(input: string): { ok: boolean; error?: string; filePath?: string } {
  const abs = safeHtmlPath(input);
  if (!abs) {
    return { ok: false, error: "请选择存在的 .html / .htm 文件" };
  }
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify({ filePath: abs }, null, 2), "utf8");
    return { ok: true, filePath: abs };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export function clearLocalHtmlPath(): void {
  try {
    fs.unlinkSync(FILE);
  } catch {
    /* 不存在则忽略 */
  }
}

/** 当前配置路径是否仍有效（文件还在） */
export function configuredPathStatus(): { path: string; exists: boolean } {
  const p = getLocalHtmlPath();
  return { path: p, exists: !!p && !!safeHtmlPath(p) };
}

/** 浏览本地目录：只列子目录与 html 文件，供「手动选择程序位置」 */
export function browseLocalDir(dir?: string): {
  current: string;
  parent: string;
  entries: BrowseEntry[];
} {
  const home = os.homedir();
  let target = dir && dir.trim() ? path.resolve(dir.trim()) : home;
  try {
    if (isDenied(target) || !fs.existsSync(target) || !fs.statSync(target).isDirectory()) target = home;
  } catch {
    target = home;
  }
  let entries: BrowseEntry[] = [];
  try {
    entries = fs
      .readdirSync(target, { withFileTypes: true })
      .filter((e) => !isDenied(path.join(target, e.name)) && (e.isDirectory() || (e.isFile() && isHtmlFile(e.name))))
      .map((e) => ({
        name: e.name,
        path: path.join(target, e.name),
        type: e.isDirectory() ? ("dir" as const) : ("file" as const),
      }))
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  } catch {
    /* 无权限时给空列表 */
  }
  return { current: target, parent: path.dirname(target), entries };
}

/** 已固化 HTML 所在目录（供相对资源代理），无有效配置时返回空串 */
export function configuredHtmlDir(): string {
  const abs = safeHtmlPath(getLocalHtmlPath());
  return abs ? path.dirname(abs) : "";
}

/** 读取配置的 HTML 原文件内容（不写盘、不复制） */
export function readConfiguredHtml(): { html: string; dir: string } | null {
  const p = getLocalHtmlPath();
  const abs = safeHtmlPath(p);
  if (!abs) return null;
  try {
    return { html: fs.readFileSync(abs, "utf8"), dir: path.dirname(abs) };
  } catch {
    return null;
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

/** 读取 HTML 同目录的相对资源（供 base 代理），校验不得越出该目录 */
export function readAsset(
  dir: string,
  rel: string
): { data: Buffer; type: string } | null {
  try {
    const base = fs.realpathSync(path.resolve(dir));
    const target = fs.realpathSync(path.resolve(base, rel));
    if (!target.startsWith(base + path.sep) || isDenied(target)) return null;
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
    const type = MIME[path.extname(target).toLowerCase()] || "application/octet-stream";
    return { data: fs.readFileSync(target), type };
  } catch {
    return null;
  }
}
