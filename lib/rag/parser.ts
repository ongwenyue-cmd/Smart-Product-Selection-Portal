import type { SourceType } from "./types";

export interface ParsedPage {
  locator: string;
  text: string;
}

export function detectSourceType(filename: string): SourceType {
  const ext = filename.toLowerCase().split(".").pop() || "";
  if (ext === "pdf") return "pdf";
  if (ext === "docx" || ext === "doc") return "docx";
  if (ext === "xlsx" || ext === "xls" || ext === "csv") return "xlsx";
  if (ext === "md" || ext === "markdown") return "md";
  return "txt";
}

/**
 * 文档 → 带定位信息的文本页。
 * 每种格式都保留定位（页码/行号/段落），供答案引证使用。
 */
export async function parseDocument(buffer: Buffer, type: SourceType, filename: string): Promise<ParsedPage[]> {
  if (type === "md" || type === "txt") {
    const text = buffer.toString("utf8");
    return splitByParagraphs(text).map((p, i) => ({ locator: `段落 ${i + 1}`, text: p }));
  }

  if (type === "pdf") {
    const mod = await import("pdf-parse");
    type PageResult = { num: number; text: string };
    const PDFParse = (mod as unknown as {
      PDFParse: new (o: { data: Uint8Array }) => {
        getText: () => Promise<{ text?: string; pages?: PageResult[]; total?: number }>;
        destroy: () => Promise<void>;
      };
    }).PDFParse;

    // pdf-parse v2 内部用 pdfjs-dist，要求 Uint8Array；传 Buffer 会在部分入口报错
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    try {
      const parsed = await parser.getText();
      // v2 的分页结果在 pages[]（每项带 num），不再用 \f 分隔 text；
      // 用 pages 才能给出真实页码供答案引证。
      const pages = (parsed.pages || [])
        .map((p) => ({ num: p.num, text: (p.text || "").trim() }))
        .filter((p) => p.text.length >= 2);
      if (pages.length) {
        return pages.map((p) => ({ locator: `第 ${p.num} 页`, text: p.text }));
      }
      const whole = (parsed.text || "").trim();
      if (whole.length < 20) {
        throw new Error("PDF 无文本层（可能是扫描件），需先做 OCR 再上传");
      }
      return splitByParagraphs(whole).map((p, i) => ({ locator: `段落 ${i + 1}`, text: p }));
    } catch (e) {
      const msg = (e as Error).message || "";
      if (/password/i.test(msg)) throw new Error("PDF 已加密，需先解除密码再上传");
      throw e;
    } finally {
      await parser.destroy();
    }
  }

  if (type === "docx") {
    const mammoth = (await import("mammoth")).default as {
      extractRawText: (o: { buffer: Buffer }) => Promise<{ value: string }>;
    };
    const r = await mammoth.extractRawText({ buffer });
    return splitByParagraphs(r.value).map((p, i) => ({ locator: `段落 ${i + 1}`, text: p }));
  }

  if (type === "xlsx") {
    const XLSX = await import("xlsx");
    const wb = XLSX.read(buffer, { type: "buffer" });
    const out: ParsedPage[] = [];
    for (const sheetName of wb.SheetNames) {
      const ws = wb.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, defval: "" });
      if (!rows.length) continue;

      // 合并单元格只在左上角存值，向下/向右填充，避免「说明」等字段大面积丢失
      const merges = (ws["!merges"] || []) as Array<{ s: { r: number; c: number }; e: { r: number; c: number } }>;
      for (const mg of merges) {
        const v = rows[mg.s.r]?.[mg.s.c];
        if (v === undefined || String(v).trim() === "") continue;
        for (let r = mg.s.r; r <= mg.e.r; r++) {
          for (let c = mg.s.c; c <= mg.e.c; c++) {
            if (!rows[r]) rows[r] = [];
            if (String(rows[r][c] ?? "").trim() === "") rows[r][c] = v;
          }
        }
      }

      // 真正的列头常常不在第一行（前面是标题/副标题）。用合并前的原始行探测：
      // 必须含「型号」，且不能是「XX价格表 / 年度价格体系」这类标题行。
      let headerRow = 0;
      for (let i = 0; i < Math.min(rows.length, 12); i++) {
        const vals = rows[i].map((x) => String(x ?? "").trim());
        const text = vals.join("");
        const filled = vals.filter(Boolean).length;
        if (filled >= 2 && /型号/.test(text) && !/价格表|价格体系/.test(text)) {
          headerRow = i;
          break;
        }
      }
      const header = rows[headerRow].map((h, j) => String(h ?? "").trim() || `第${j + 1}列`);
      let buf: string[] = [];
      const flush = (start: number) => {
        if (buf.length) out.push({ locator: `${sheetName} 第 ${start} 行起`, text: buf.join("\n") });
        buf = [];
      };
      let start = headerRow + 2;
      for (let i = headerRow + 1; i < rows.length; i++) {
        const cells = rows[i].map(String);
        const line = header
          .map((h, j) => (String(cells[j] ?? "").trim() ? `${h}: ${String(cells[j]).trim()}` : ""))
          .filter(Boolean)
          .join(" | ");
        if (line.trim()) buf.push(line);
        if (buf.length >= 40) { flush(start); start = i + 2; }
      }
      flush(start);
    }
    return out;
  }

  throw new Error(`不支持的文件类型: ${filename}`);
}

function splitByParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 10);
}
