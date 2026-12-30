import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { detectSourceType, parseDocument } from "@/lib/rag/parser";

/**
 * 对话框附件：解析后只落 data/attachments（临时目录，带 TTL），
 * 绝不写入知识库目录、不建向量、不进切片 —— 对话框上传的文件一律不允许入库。
 */
const DIR = path.join(process.cwd(), "data", "attachments");
export const ATTACH_MAX_BYTES = 20 * 1024 * 1024;
export const ATTACH_MAX_CHARS = 20000;
export const ATTACH_MAX_FILES = 5;
const ATTACH_TTL_MS = 12 * 60 * 60 * 1000;

const OK_EXT = new Set(["pdf", "docx", "xlsx", "xls", "csv", "md", "markdown", "txt"]);
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff", "heic", "svg"]);

export interface ChatAttachmentMeta {
  id: string;
  name: string;
  ext: string;
  size: number;
  pages: number;
  chars: number;
  truncated: boolean;
  createdAt: number;
}

export type AttachSupport = "ok" | "image" | "legacy-doc" | "unsupported";

/** 能不能解析：图片/扫描件预留入口但暂不支持（需 OCR 或视觉模型） */
export function attachmentSupport(name: string): AttachSupport {
  const ext = (name.toLowerCase().split(".").pop() || "").trim();
  if (OK_EXT.has(ext)) return "ok";
  if (IMAGE_EXT.has(ext)) return "image";
  if (ext === "doc") return "legacy-doc";
  return "unsupported";
}

export const attachmentExt = (name: string) => (name.toLowerCase().split(".").pop() || "").trim();

function pruneExpired(): void {
  try {
    if (!fs.existsSync(DIR)) return;
    const now = Date.now();
    for (const f of fs.readdirSync(DIR)) {
      if (!f.endsWith(".json")) continue;
      const p = path.join(DIR, f);
      try {
        if (now - fs.statSync(p).mtimeMs > ATTACH_TTL_MS) fs.unlinkSync(p);
      } catch {
        /* 单个文件清理失败不影响上传 */
      }
    }
  } catch {
    /* 清理失败忽略 */
  }
}

/** 解析并暂存：返回界面展示用的元信息；正文留在服务端，前端只拿 id */
export async function saveAttachment(name: string, buffer: Buffer): Promise<ChatAttachmentMeta> {
  pruneExpired();
  const safeName = (name || "未命名").slice(0, 160);
  const pages = await parseDocument(buffer, detectSourceType(safeName), safeName);
  const joined = pages
    .map((p) => `［${p.locator}］${p.text}`)
    .join("\n\n")
    .trim();
  const truncated = joined.length > ATTACH_MAX_CHARS;
  const text = truncated ? joined.slice(0, ATTACH_MAX_CHARS) : joined;
  const meta: ChatAttachmentMeta = {
    id: `att-${crypto.randomBytes(9).toString("hex")}`,
    name: safeName,
    ext: attachmentExt(safeName),
    size: buffer.length,
    pages: pages.length,
    chars: text.length,
    truncated,
    createdAt: Date.now(),
  };
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, `${meta.id}.json`), JSON.stringify({ meta, text }), "utf8");
  return meta;
}

/** 取回附件正文；过期或已被清理则返回 null（前端提示重新上传） */
export function readAttachment(id: string): { meta: ChatAttachmentMeta; text: string } | null {
  if (!/^att-[a-f0-9]{18}$/.test(id)) return null;
  const p = path.join(DIR, `${id}.json`);
  try {
    if (!fs.existsSync(p)) return null;
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as { meta: ChatAttachmentMeta; text: string };
    if (!raw?.meta || typeof raw.text !== "string") return null;
    if (Date.now() - (raw.meta.createdAt || 0) > ATTACH_TTL_MS) return null;
    return raw;
  } catch {
    return null;
  }
}
