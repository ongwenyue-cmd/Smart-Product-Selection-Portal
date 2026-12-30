import { NextRequest, NextResponse } from "next/server";
import { addModel, describeModelConfig, removeModel, renameModel, selectModel, testModel } from "@/lib/rag/modelConfig";
import { isSuperSession, readAdminSession } from "@/lib/admin/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 模型清单 + 当前生效项（需登录：清单里有接口地址与密钥后四位，不对匿名开放） */
export async function GET(req: NextRequest) {
  const session = readAdminSession(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: "请先登录" }, { status: 401 });
  }
  // 密钥后四位只给超级管理员；工程师/普通用户拿不到任何密钥片段
  return Response.json(describeModelConfig({ keyHint: session.r === "super_admin" }));
}

/** action: add 新增 | select 切换 | rename 改显示名 | test 连通性测试 */
export async function PUT(req: NextRequest) {
  const session = readAdminSession(req);
  if (!session) return NextResponse.json({ ok: false, error: "请先登录" }, { status: 401 });
  if (session.r === "user") return NextResponse.json({ ok: false, error: "当前账号不可切换模型" }, { status: 403 });
  try {
    const body = await req.json() as {
      action?: string; id?: string; name?: string;
      model?: string; baseUrl?: string; apiKey?: string;
    };
    const action = body.action || "add";
    // 工程师只能切换已有模型；增删改/连通性测试限超级管理员
    if (action !== "select" && !isSuperSession(req)) {
      return NextResponse.json({ ok: false, error: "仅一级权限可修改模型配置" }, { status: 403 });
    }

    if (action === "test") {
      // 测试结果一律 200，由前端读 ok 字段展示，避免把"连不通"当成接口异常
      return Response.json(await testModel(body));
    }
    const result = action === "select"
      ? selectModel(String(body.id || ""))
      : action === "rename"
        ? renameModel(String(body.id || ""), String(body.name || ""))
        : addModel(body);
    if (!result.ok) return Response.json(result, { status: 400 });
    return Response.json(result);
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

/** 删除某个模型 */
export async function DELETE(req: NextRequest) {
  if (!isSuperSession(req)) return NextResponse.json({ ok: false, error: "仅超级管理员可修改模型配置" }, { status: 403 });
  const id = req.nextUrl.searchParams.get("id") || "";
  const result = removeModel(id);
  if (!result.ok) return Response.json(result, { status: 400 });
  return Response.json(result);
}
