import { NextResponse } from "next/server";
import { llmGateStats } from "@/lib/rag/llmGate";
import { figureCacheStats } from "@/lib/rag/figures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 轻量运维探针：只看进程健康度，不含任何业务数据与凭据。
 * 用来观察长时间运行后内存是否单调上涨、LLM 闸门是否堆积。
 */
export function GET() {
  const m = process.memoryUsage();
  const mb = (n: number) => Math.round((n / 1048576) * 10) / 10;
  return NextResponse.json(
    {
      ok: true,
      uptime_s: Math.round(process.uptime()),
      mem: { rss_mb: mb(m.rss), heap_used_mb: mb(m.heapUsed), heap_total_mb: mb(m.heapTotal) },
      llm: llmGateStats(),
      caches: figureCacheStats(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
