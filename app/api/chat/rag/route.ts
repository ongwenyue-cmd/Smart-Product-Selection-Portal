import { NextRequest, NextResponse } from "next/server";
import { loadIndex, retrieve } from "@/lib/rag/store";
import { embed, getProvider } from "@/lib/rag/embedder";
import { answer } from "@/lib/rag/llm";
import type { RAGRequest } from "@/lib/rag/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as RAGRequest;
    const question = (body.question || "").trim();
    if (!question) return NextResponse.json({ error: "问题为空" }, { status: 400 });

    const index = loadIndex();
    if (!index.chunks.length) {
      return NextResponse.json({
        answer: "知识库还没有文档。请先在左侧「知识库」入口上传 PDF / Word / Excel / Markdown 资料，我就能基于它们回答选型和技术问题。",
        retrieved: [],
        intent: body.intentHint || "qa",
        meta: { provider: getProvider().provider, model: "", status: "empty", latency_ms: 0 },
      });
    }

    const [queryVec] = await embed([question]);
    const topK = body.intentHint === "compare" ? 8 : 6;
    // 多路召回：整句检索容易被短标题片段占据，按问题里的型号/子系列代号再各查一次，
    // 把「维度与选项」「类型代码」等实质规则片段一并召回。
    const codes = Array.from(new Set(question.toUpperCase().match(/[A-Z]{1,5}\d{1,4}/g) || []))
      .filter((c) => /^(H\d|F\d|TP\d|AI\d|AO\d|DI\d|DO\d|MSB\d|MSC\d|MMP\d|MSU\d)/.test(c))
      .slice(0, 4);
    const pools = [retrieve(index, queryVec, question, topK)];
    for (const code of codes) pools.push(retrieve(index, queryVec, code, 6));
    const seen = new Set<string>();
    const retrieved = pools.flat().filter((r) => {
      if (seen.has(r.chunk.id)) return false;
      seen.add(r.chunk.id);
      return true;
    }).sort((a, b) => b.score - a.score).slice(0, topK + 6);
    const result = await answer({ ...body, question }, retrieved);
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
