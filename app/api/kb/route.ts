import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import fs from "node:fs";
import { detectSourceType, parseDocument } from "@/lib/rag/parser";
import { chunkPages } from "@/lib/rag/chunker";
import { embed, getProvider, initEmbedding } from "@/lib/rag/embedder";
import { loadIndex, saveIndex, addDocument, removeDocument, saveUpload, deleteDocumentFiles } from "@/lib/rag/store";
import { clearCache } from "@/lib/rag/cache";
import { clearFigureCache } from "@/lib/rag/figures";
import { inferGroup, UNGROUPED } from "@/lib/rag/productLines";
import { loadLines, saveLines } from "@/lib/rag/productLineStore";
import { isSuperSession } from "@/lib/admin/auth";
import { pick, reqLang } from "@/lib/api-lang";
import type { KBDocument } from "@/lib/rag/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 列出知识库文档 */
export async function GET(req: NextRequest) {
  if (!isSuperSession(req)) {
    return NextResponse.json(
      { error: pick(reqLang(req), "仅一级权限可查看知识库", "Only Level 1 access can view the knowledge base") },
      { status: 401 }
    );
  }
  const index = loadIndex();
  // 让面板状态反映索引实际使用的 embedding，而不是模块初始值
  initEmbedding(index);
  // 升级前入库的文档没有分组字段：按文件名推断一次并写回，避免面板里全落到「未分组」
  let patched = false;
  for (const d of index.documents) {
    if (typeof d.line === "string" && typeof d.subline === "string") continue;
    const g = inferGroup(d.filename);
    d.line = g.line;
    d.subline = g.subline;
    patched = true;
  }
  if (patched) saveIndex(index);
  return NextResponse.json({
    documents: index.documents,
    groups: loadLines(),
    stats: {
      documents: index.documents.length,
      chunks: index.chunks.length,
      ...getProvider(),
      configured: index.embedding_provider,
    },
  });
}

/** 每批向量化的条数：分批才能上报真实进度（本地 MiniLM 逐条推理，长文档可达数十秒） */
const EMBED_BATCH = 16;

type KBEvent = Record<string, unknown>;
/** 客户端断开时置位，让生成器尽快停下（否则会白跑完整个向量化） */
interface StreamCtl { stop: boolean }

/** 把事件流包成 NDJSON 响应，逐条 flush，前端可实时显示阶段与进度 */
function ndjson(run: (ctl: StreamCtl) => AsyncGenerator<KBEvent>): Response {
  const enc = new TextEncoder();
  const ctl: StreamCtl = { stop: false };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (o: KBEvent) => controller.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
      try {
        for await (const ev of run(ctl)) {
          if (ctl.stop) break;
          send(ev);
        }
      } catch (e) {
        if (!ctl.stop) {
          try { send({ t: "error", error: (e as Error).message }); } catch { /* 已断开 */ }
        }
      } finally {
        try { controller.close(); } catch { /* 已断开 */ }
      }
    },
    cancel() {
      ctl.stop = true;
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
      Connection: "keep-alive",
    },
  });
}

/** 让出一拍事件循环：本地推理是 CPU 密集的，不松手会把其它请求饿住 */
function yieldLoop(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

/** 上传并入库（支持多文件），流式回报每个文件的解析 / 切片 / 向量化进度 */
export async function POST(req: NextRequest) {
  const lang = reqLang(req);
  if (!isSuperSession(req)) {
    return NextResponse.json(
      { error: pick(lang, "仅一级权限可编辑知识库", "Only Level 1 access can edit the knowledge base") },
      { status: 401 }
    );
  }

  let form: FormData;
  let files: File[];
  try {
    form = await req.formData();
    files = form.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  if (!files.length) {
    return NextResponse.json({ error: pick(lang, "未收到文件", "No files received") }, { status: 400 });
  }

  const category = (form.get("category") as string) || "产品资料";
  /** 上传目标书架：__auto 或不传则按文件名自动归类；__none 表示该书架下不细分 */
  const rawLine = String(form.get("line") || "");
  const rawSub = String(form.get("subline") || "");
  const autoGroup = !rawLine || rawLine === "__auto";

  async function* run(ctl: StreamCtl): AsyncGenerator<KBEvent> {
    const index = loadIndex();
    // 首次向量化要加载模型（下载 / 反量化），先告诉前端，免得停在 0/N 看起来卡死
    let modelReady = false;
    const results: Array<{ filename: string; status: string; chunks: number; error?: string }> = [];

    yield { t: "start", total: files.length, names: files.map((f) => f.name) };

    for (let fi = 0; fi < files.length; fi++) {
      if (ctl.stop) return;
      const file = files[fi];
      const id = crypto.randomUUID();
      const filename = file.name;
      const type = detectSourceType(filename);
      const buffer = Buffer.from(await file.arrayBuffer());
      const grp = autoGroup ? inferGroup(filename) : { line: rawLine, subline: rawSub === "__none" ? "" : rawSub };
      const doc: KBDocument = {
        id,
        filename,
        source_type: type,
        category,
        line: grp.line,
        subline: grp.subline,
        size_bytes: file.size,
        status: "indexing",
        chunk_count: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        version: 1,
      };
      try {
        yield { t: "file", i: fi, stage: "parse", name: filename, size: file.size, type };
        const pages = await parseDocument(buffer, type, filename);
        if (!pages.length) throw new Error(pick(lang, "文档无可解析内容", "No extractable content in this document"));
        yield { t: "file", i: fi, stage: "chunk", pages: pages.length };

        const chunks = chunkPages(pages, doc);
        if (!chunks.length) throw new Error(pick(lang, "文档无可解析内容", "No extractable content in this document"));
        yield { t: "file", i: fi, stage: "embed", chunks: chunks.length, done: 0, cold: !modelReady };

        const vectors: number[][] = [];
        for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
          const part = chunks.slice(i, i + EMBED_BATCH);
          const v = await embed(part.map((c) => c.content), "passage");
          modelReady = true;
          vectors.push(...v);
          yield {
            t: "file", i: fi, stage: "embed",
            chunks: chunks.length, done: Math.min(i + EMBED_BATCH, chunks.length),
          };
          if (ctl.stop) return;
          await yieldLoop();
        }

        yield { t: "file", i: fi, stage: "save", chunks: chunks.length };
        chunks.forEach((c, i) => { c.embedding = vectors[i]; });
        const p = getProvider();
        index.embedding_provider = p.provider;
        index.embedding_dim = p.embedding_dim;
        doc.chunk_count = chunks.length;
        doc.status = "ready";
        addDocument(index, doc, chunks);
        saveUpload(id, filename, buffer);
        results.push({ filename, status: "ready", chunks: chunks.length });
        yield { t: "file", i: fi, stage: "ready", chunks: chunks.length, status: "ready" };
      } catch (e) {
        doc.status = "failed";
        doc.error = (e as Error).message;
        index.documents.unshift(doc);
        saveIndex(index);
        results.push({ filename, status: "failed", chunks: 0, error: doc.error });
        yield { t: "file", i: fi, stage: "failed", status: "failed", error: doc.error };
      }
    }

    // 新增资料后让旧答案缓存失效，否则同一问题仍会命中上传前的回答
    clearCache();
    yield {
      t: "done",
      results,
      stats: { documents: index.documents.length, chunks: index.chunks.length, ...getProvider() },
    };
  }

  return ndjson(run);
}

/** 重建向量索引（切换 embedding 方案后调用，无需重新上传）：分批推进并流式上报进度 */
export async function PUT(req: NextRequest) {
  const lang = reqLang(req);
  if (!isSuperSession(req)) {
    return NextResponse.json(
      { error: pick(lang, "仅一级权限可编辑知识库", "Only Level 1 access can edit the knowledge base") },
      { status: 401 }
    );
  }

  const index = loadIndex();
  if (!index.chunks.length) {
    return NextResponse.json(
      { error: pick(lang, "知识库为空", "The knowledge base is empty") },
      { status: 400 }
    );
  }

  async function* run(ctl: StreamCtl): AsyncGenerator<KBEvent> {
    const total = index.chunks.length;
    let done = 0;
    let cold = true;
    yield { t: "start", total };

    for (let i = 0; i < total; i += EMBED_BATCH) {
      if (ctl.stop) return; // 前端已断开：不写索引，下次重建从头来
      const part = index.chunks.slice(i, i + EMBED_BATCH);
      const vectors = await embed(part.map((c) => c.content), "passage");
      vectors.forEach((v, k) => { part[k].embedding = v; });
      done = Math.min(i + EMBED_BATCH, total);
      const coldNow = cold;
      cold = false;
      yield { t: "progress", done, total, cold: coldNow };
      await yieldLoop();
    }

    const p = getProvider();
    index.embedding_provider = p.provider;
    index.embedding_dim = p.embedding_dim;
    saveIndex(index);
    yield { t: "done", chunks: total, ...p };
  }

  return ndjson(run);
}

/** 书架目录与文档归类：只改元数据，不涉及向量，改完无需重建索引 */
export async function PATCH(req: NextRequest) {
  const lang = reqLang(req);
  if (!isSuperSession(req)) {
    return NextResponse.json(
      { error: pick(lang, "仅一级权限可编辑知识库", "Only Level 1 access can edit the knowledge base") },
      { status: 401 }
    );
  }

  let body: { action?: string; id?: string; line?: string; subline?: string; zh?: string; en?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: pick(lang, "请求格式不正确", "Invalid request") }, { status: 400 });
  }
  const action = String(body.action || "");

  if (action === "move") {
    const id = String(body.id || "");
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      return NextResponse.json({ error: pick(lang, "非法 ID", "Invalid ID") }, { status: 400 });
    }
    const index = loadIndex();
    const doc = index.documents.find((d) => d.id === id);
    if (!doc) return NextResponse.json({ error: pick(lang, "文档不存在", "Document not found") }, { status: 404 });
    doc.line = String(body.line ?? UNGROUPED);
    doc.subline = String(body.subline ?? UNGROUPED);
    doc.updated_at = new Date().toISOString();
    saveIndex(index);
    return NextResponse.json({ ok: true, document: doc });
  }

  if (action === "addLine" || action === "addSubline") {
    const zh = String(body.zh || "").trim();
    if (!zh) return NextResponse.json({ error: pick(lang, "名称不能为空", "Name is required") }, { status: 400 });
    const en = String(body.en || "").trim() || zh;
    const lines = loadLines();

    if (action === "addLine") {
      if (lines.some((l) => l.zh === zh)) {
        return NextResponse.json(
          { error: pick(lang, `书架「${zh}」已存在`, `Shelf "${zh}" already exists`) },
          { status: 400 }
        );
      }
      lines.push({ zh, en, sublines: [] });
    } else {
      const lineName = String(body.line || "").trim();
      const line = lines.find((l) => l.zh === lineName);
      if (!line) return NextResponse.json({ error: pick(lang, "找不到该书架", "Shelf not found") }, { status: 404 });
      if (line.sublines.some((s) => s.zh === zh)) {
        return NextResponse.json(
          { error: pick(lang, `子线「${zh}」已存在`, `Drawer "${zh}" already exists`) },
          { status: 400 }
        );
      }
      line.sublines.push({ zh, en });
    }
    return NextResponse.json({ ok: true, groups: saveLines(lines) });
  }

  return NextResponse.json({ error: pick(lang, "未知操作", "Unknown action") }, { status: 400 });
}

/** 删除文档 */
export async function DELETE(req: NextRequest) {
  const lang = reqLang(req);
  if (!isSuperSession(req)) {
    return NextResponse.json(
      { error: pick(lang, "仅一级权限可编辑知识库", "Only Level 1 access can edit the knowledge base") },
      { status: 401 }
    );
  }
  const id = req.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json(
      { error: pick(lang, "缺少 id", "Missing id") },
      { status: 400 }
    );
  }
  /**
   * 删除分四步，每步独立 try/catch 并回报状态。任何一步失败都要让前端看见——
   * 只回一个 ok:true 会把"索引删了但缓存还在"这种半吊子状态藏起来。
   */
  type Step = { key: string; label: string; ok: boolean; detail: string };
  const steps: Step[] = [];
  const label = (zh: string, en: string) => pick(lang, zh, en);
  const stepOk = (key: string, zh: string, en: string, detail = "") =>
    steps.push({ key, label: label(zh, en), ok: true, detail });
  const stepFail = (key: string, zh: string, en: string, err: unknown) =>
    steps.push({ key, label: label(zh, en), ok: false, detail: err instanceof Error ? err.message : String(err) });

  // 0. id 合法性：非法 id 直接标失败，避免"索引原本不存在"被误报成成功
  const validId = /^[A-Za-z0-9_-]+$/.test(id);
  if (!validId) {
    steps.push({
      key: "id", label: label("文档 ID", "Document ID"), ok: false,
      detail: label(`非法 ID：${id}`, `Invalid ID: ${id}`),
    });
  }

  // 1. 索引记录（removeDocument 内部会 saveIndex，写盘失败会抛）
  if (validId) {
    try {
      const index = loadIndex();
      const existed = index.documents.some((d) => d.id === id);
      removeDocument(index, id);
      stepOk("index", "索引记录", "Index entry", existed ? label("已移除", "Removed") : label("原本不存在", "Not present"));
    } catch (e) {
      stepFail("index", "索引记录", "Index entry", e);
    }
  }

  // 2. 物理原件 + 图页文本缓存文件
  try {
    const res = deleteDocumentFiles(id);
    const detail = [
      ...res.removed.map((f) => `${label("已删", "removed")} ${f}`),
      ...res.failed.map((f) => `${label("删除失败", "failed")} ${f}`),
    ].join("；") || label("无需清理", "Nothing to remove");
    steps.push({ key: "files", label: label("物理文件", "Files"), ok: res.failed.length === 0, detail });
  } catch (e) {
    stepFail("files", "物理文件", "Files", e);
  }

  // 3. 图页内存缓存
  try {
    clearFigureCache(id);
    stepOk("figureCache", "图页缓存", "Figure cache", label("已清空", "Cleared"));
  } catch (e) {
    stepFail("figureCache", "图页缓存", "Figure cache", e);
  }

  // 4. 答案缓存
  try {
    clearCache();
    stepOk("answerCache", "答案缓存", "Answer cache", label("已清空", "Cleared"));
  } catch (e) {
    stepFail("answerCache", "答案缓存", "Answer cache", e);
  }

  const complete = steps.every((s) => s.ok);
  return NextResponse.json({
    ok: complete,
    complete,
    steps,
    documents: loadIndex().documents.length,
  });
}
