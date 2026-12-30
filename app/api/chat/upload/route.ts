import { NextRequest, NextResponse } from "next/server";
import { readAdminSession } from "@/lib/admin/auth";
import { auditAttachment } from "@/lib/audit";
import {
  ATTACH_MAX_BYTES,
  attachmentExt,
  attachmentSupport,
  saveAttachment,
} from "@/lib/chatAttachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 提示语双语文案：界面语言由前端随表单一起送来，避免中文提示漏到英文界面 */
const TEXT = {
  denied: {
    zh: "请先登录后再上传文件",
    en: "Please sign in before uploading files.",
  },
  "no-file": {
    zh: "没有收到文件",
    en: "No file received.",
  },
  image: {
    zh: "图片与扫描件的内容识别正在开发中，暂不支持。请上传可直接复制文字的 PDF、Word、Excel 或 CSV。",
    en: "Image and scanned-document recognition is still in development and not supported yet. Please upload a PDF, Word, Excel or CSV file whose text can be copied.",
  },
  "legacy-doc": {
    zh: "旧版 .doc 无法解析，请另存为 .docx 后再上传。",
    en: "Legacy .doc files cannot be parsed. Save it as .docx and upload again.",
  },
  type: {
    zh: "不支持的文件类型。可上传 PDF、Word、Excel、CSV、Markdown、TXT。",
    en: "Unsupported file type. Allowed: PDF, Word, Excel, CSV, Markdown, TXT.",
  },
  "too-big": {
    zh: "文件过大，单个文件上限 20 MB。",
    en: "File is too large. The limit is 20 MB per file.",
  },
  empty: {
    zh: "文件是空的",
    en: "The file is empty.",
  },
  "empty-text": {
    zh: "这个文件里没抽到可读文字（可能是扫描件或纯图片页），目前无法解析。",
    en: "No readable text was extracted from this file (it may be a scan or image-only page), so it cannot be parsed.",
  },
  parse: {
    zh: "解析失败",
    en: "Parsing failed",
  },
} as const;

type Code = keyof typeof TEXT;

/**
 * 对话框附件上传：解析成文本，仅暂存服务端供本会话问答引用。
 * 明确不入库：这里不触碰知识库目录、不写切片、不建向量索引。
 */
export async function POST(req: NextRequest) {
  let lang: "zh" | "en" = "zh";
  /** 按 code + 语言取提示语；suffix 用于拼接文件名/大小等动态信息 */
  const fail = (code: Code, status: number, suffix?: { zh: string; en: string }) => {
    const base = TEXT[code][lang];
    const tail = suffix ? suffix[lang] : "";
    return NextResponse.json(
      { ok: false, code, message: base + tail },
      { status }
    );
  };

  const session = readAdminSession(req);
  if (!session) return fail("denied", 401);

  try {
    const form = await req.formData();
    const rawLang = form.get("lang");
    if (rawLang === "en") lang = "en";

    const entry = form.get("file");
    // 不用 instanceof File：Node 18 无全局 File，鸭子类型判断更稳
    if (!entry || typeof entry === "string" || typeof entry.arrayBuffer !== "function") {
      return fail("no-file", 400);
    }
    const file = entry as unknown as {
      name?: string;
      size: number;
      arrayBuffer: () => Promise<ArrayBuffer>;
    };

    const name = file.name || (lang === "en" ? "untitled" : "未命名文件");
    const ext = attachmentExt(name);
    const support = attachmentSupport(name);

    if (support === "image") {
      auditAttachment(req, "reject-image", `${name} ${file.size}B`);
      return fail("image", 200);
    }
    if (support === "legacy-doc") return fail("legacy-doc", 200);
    if (support !== "ok") {
      return fail("type", 200, {
        zh: ext ? `（.${ext}）` : "",
        en: ext ? ` (.${ext})` : "",
      });
    }
    if (file.size > ATTACH_MAX_BYTES) {
      const mb = (file.size / 1024 / 1024).toFixed(1);
      return fail("too-big", 200, { zh: `（${mb} MB）`, en: ` (${mb} MB)` });
    }
    if (file.size === 0) return fail("empty", 400);

    const buffer = Buffer.from(await file.arrayBuffer());
    const meta = await saveAttachment(name, buffer);

    if (meta.chars < 20) {
      auditAttachment(req, "reject-empty-text", `${name} ${file.size}B 抽出${meta.chars}字`);
      return fail("empty-text", 200);
    }

    auditAttachment(req, "upload", `${name} ${file.size}B -> ${meta.chars}字/${meta.pages}页`);
    return NextResponse.json({ ok: true, meta });
  } catch (e) {
    const reason = (e as Error).message || "";
    auditAttachment(req, "upload-failed", reason);
    return fail("parse", 400, {
      zh: `：${reason || "文件可能已损坏"}`,
      en: `: ${reason || "the file may be corrupted"}`,
    });
  }
}
