import { NextRequest } from "next/server";
import { renderFigure } from "@/lib/rag/figures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 图示出图端点：GET /api/kb/figure?doc=<文档id>&page=<页码>&scale=3
 * 直接把 PDF 的某一页渲染成 PNG 返回，供答案内嵌显示与点开放大。
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const doc = (sp.get("doc") || "").trim();
  const page = Number(sp.get("page") || 0);
  const scale = Number(sp.get("scale") || 3);

  if (!doc || !Number.isFinite(page) || page < 1) {
    return new Response("缺少有效的 doc 或 page 参数", { status: 400 });
  }

  try {
    const { buffer, width, height } = await renderFigure(doc, Math.floor(page), scale);
    const body = new Uint8Array(buffer);
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(body.byteLength),
        // 图页内容随源文件固定，可长期缓存；文件名带 doc/page/scale，天然防串
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Figure-Size": `${width}x${height}`,
      },
    });
  } catch (e) {
    return new Response((e as Error).message || "图示渲染失败", { status: 404 });
  }
}
