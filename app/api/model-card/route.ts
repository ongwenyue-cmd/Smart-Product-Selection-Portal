import { NextRequest, NextResponse } from "next/server";
import { buildModelCard } from "@/lib/rag/modelCard";
import { pick, reqLang } from "@/lib/api-lang";

/**
 * GET /api/model-card?model=DEMO-1000-A1
 * 返回该型号的真实参数卡（结构化参数表 + 现行价格表）；查不到返回 found=false。
 */
export async function GET(req: NextRequest) {
  const lang = reqLang(req);
  const model = (req.nextUrl.searchParams.get("model") || "").trim();
  if (!model) {
    return NextResponse.json(
      { found: false, error: pick(lang, "缺少 model 参数", "Missing model parameter") },
      { status: 400 }
    );
  }
  try {
    const card = buildModelCard(model);
    if (!card) return NextResponse.json({ found: false, model });
    return NextResponse.json({ found: true, model, card });
  } catch (e) {
    return NextResponse.json(
      {
        found: false, model,
        error: (e as Error).message || pick(lang, "参数卡生成失败", "Failed to build the parameter card"),
      },
      { status: 500 }
    );
  }
}
