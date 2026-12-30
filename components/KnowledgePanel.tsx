"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { langHeader } from "@/lib/i18n";
import { UNGROUPED, lineLabel, type LineDef } from "@/lib/rag/productLines";

interface Doc {
  id: string;
  filename: string;
  source_type: string;
  category: string;
  /** 书架（产品线）与抽屉（子线）；空串代表未分组 / 未细分 */
  line?: string;
  subline?: string;
  status: string;
  chunk_count: number;
  error?: string;
  created_at: string;
}

interface Stats {
  documents: number;
  chunks: number;
  provider: string;
  embedding_dim: number;
  /** 当前进程是否已真正加载向量模型（false 时 provider 只是初值，不代表降级） */
  loaded?: boolean;
  /** 索引里声明的模型与维度（真实可信，进程刚启动也有值） */
  index_provider?: string | null;
  index_dim?: number | null;
}

/**
 * provider 标识 → 面板文案。
 * 注意：不能写成 `provider === "local-minilm" ? … : "BM25 降级"`，
 * 换模型（bge）后会被误判成降级，面板显示与实际能力不符。新模型必须在此登记。
 */
function providerLabel(p?: string | null, dim?: number | null): string {
  if (!p) return "未加载";
  const map: Record<string, string> = {
    "local-bge-small-zh": "bge-small-zh",
    "local-bge-base-zh": "bge-base-zh",
    "local-minilm": "MiniLM",
    "bm25-fallback": "BM25 降级",
  };
  const name = map[p] || (p.startsWith("local-") ? p.slice(6) : p);
  return dim ? `${name} ${dim} 维` : name;
}

interface Props {
  lang: "zh" | "en";
  onClose: () => void;
}

/** 单个文件的处理阶段（服务端 NDJSON 事件驱动的真实状态） */
type Stage = "queued" | "parse" | "chunk" | "embed" | "save" | "ready" | "failed";

interface Task {
  i: number;
  name: string;
  size: number;
  stage: Stage;
  pages?: number;
  chunks?: number;
  done?: number;
  cold?: boolean;
  error?: string;
}

interface KBEvent {
  t: string;
  i?: number;
  stage?: Stage;
  name?: string;
  size?: number;
  pages?: number;
  chunks?: number;
  done?: number;
  total?: number;
  cold?: boolean;
  status?: string;
  error?: string;
  provider?: string;
  results?: Array<{ filename: string; status: string; chunks: number; error?: string }>;
}

/** 重建向量索引的进度状态 */
interface RebuildProg {
  done: number;
  total: number;
  started: number;
  cold?: boolean;
  finished?: boolean;
  error?: string;
}

type Phase = "idle" | "uploading" | "processing" | "done";

/** 删除回执：四步各自状态，complete=false 说明有步骤没清干净 */
interface DeleteStep { key: string; label: string; ok: boolean; detail: string }
interface DeleteReport { filename: string; complete: boolean; steps: DeleteStep[] }

/** 分组路径值：`书架|||子线`，用于下拉与移动操作（子线可空） */
const SEP = "|||";
const pathOf = (line: string, subline: string) => `${line}${SEP}${subline}`;
const parsePath = (v: string) => {
  const [line, subline = ""] = v.split(SEP);
  return { line: line ?? "", subline };
};

interface SubBucket { key: string; name: string; docs: Doc[] }
interface Shelf {
  key: string;
  name: string;
  docs: number;
  chunks: number;
  subs: SubBucket[];
}

/**
 * 把扁平文档按「书架 → 子线」两级组装：
 * 目录里已声明的书架 / 子线即使没有文档也保留（便于上传前先看到目标位置），
 * 数据里出现但目录没有的名字追加在后面；未归类文档放最后。
 */
function buildShelves(docs: Doc[], defs: LineDef[]): Shelf[] {
  const byLine = new Map<string, Doc[]>();
  for (const d of docs) {
    const k = d.line || UNGROUPED;
    byLine.set(k, [...(byLine.get(k) || []), d]);
  }

  const make = (key: string, name: string, def: LineDef | undefined): Shelf => {
    const list = byLine.get(key) || [];
    byLine.delete(key);
    const buckets = new Map<string, Doc[]>();
    for (const d of list) {
      const s = d.subline || "";
      buckets.set(s, [...(buckets.get(s) || []), d]);
    }
    const subs: SubBucket[] = [];
    for (const s of def?.sublines || []) {
      subs.push({ key: pathOf(key, s.zh), name: s.zh, docs: buckets.get(s.zh) || [] });
      buckets.delete(s.zh);
    }
    for (const [s, v] of buckets) {
      if (!s) continue;
      subs.push({ key: pathOf(key, s), name: s, docs: v });
      buckets.delete(s);
    }
    const noSub = buckets.get("") || [];
    if (noSub.length) subs.push({ key: pathOf(key, ""), name: "", docs: noSub });
    return {
      key,
      name,
      docs: list.length,
      chunks: list.reduce((n, d) => n + (d.chunk_count || 0), 0),
      subs,
    };
  };

  const out: Shelf[] = defs.map((def) => make(def.zh, def.zh, def));
  for (const [name] of [...byLine]) {
    if (name === UNGROUPED) continue;
    out.push(make(name, name, undefined));
  }
  const un = byLine.get(UNGROUPED);
  if (un?.length) out.push(make(UNGROUPED, "", undefined));
  return out;
}

export default function KnowledgePanel({ lang, onClose }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  // 面板打开后不因点击外部而关闭，避免正在编辑的文件丢失；仅由关闭按钮或触发按钮显式关闭
  const [docs, setDocs] = useState<Doc[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [delReport, setDelReport] = useState<DeleteReport | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [uploadPct, setUploadPct] = useState(0);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [rb, setRb] = useState<RebuildProg | null>(null);
  const [rbElapsed, setRbElapsed] = useState(0);
  // 书架目录与两级折叠状态
  const [groups, setGroups] = useState<LineDef[]>([]);
  const [filter, setFilter] = useState("");
  // 默认只列出书架；点书架展开子线，点子线才展开文件（逐级展开）
  const [openShelves, setOpenShelves] = useState<Set<string>>(new Set());
  const [openSubs, setOpenSubs] = useState<Set<string>>(new Set());
  // 文档归类：一次只展开一条
  const [movingId, setMovingId] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState("");
  // 新增书架 / 子线：adding = "line" 或某书架名
  const [adding, setAdding] = useState<string | null>(null);
  const [addName, setAddName] = useState("");
  // 上传目标书架（默认按文件名自动归类）
  const [target, setTarget] = useState("__auto");
  const fileRef = useRef<HTMLInputElement>(null);
  // 面板只在全局登录的超管下由左栏打开，无需二次登录校验
  const isAdmin = true;
  const zh = lang === "zh";

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/kb", { cache: "no-store", headers: langHeader(lang) });
      const data = await r.json();
      if (r.status === 401) {
        setDocs([]);
        setStats(null);
        setMsg(zh ? "登录已失效，正在返回登录页…" : "Session expired. Returning to sign-in…");
        window.location.reload();
        return;
      }
      setDocs(data.documents || []);
      setGroups(data.groups || []);
      setStats(data.stats || null);
    } catch {
      setMsg(zh ? "无法读取知识库状态" : "Cannot load knowledge base");
    }
  }, [lang, zh]);

  useEffect(() => {
    load();
  }, [load]);

  // 重建期间每 0.5s 走一次已用时间：首批（加载模型）可能十几秒没有事件，避免看着像卡住
  const rbStarted = rb?.started ?? 0;
  useEffect(() => {
    if (!busy || !rbStarted) return;
    setRbElapsed(0);
    const id = setInterval(() => setRbElapsed(Math.round((Date.now() - rbStarted) / 1000)), 500);
    return () => clearInterval(id);
  }, [busy, rbStarted]);

  /** 单文件进度系数：0~1，用于整体进度条 */
  function taskFraction(t: Task): number {
    if (t.stage === "ready" || t.stage === "failed") return 1;
    if (t.stage === "save") return 0.95;
    if (t.stage === "embed") {
      const total = t.chunks || 0;
      return 0.2 + (total ? Math.min(t.done || 0, total) / total : 0) * 0.75;
    }
    if (t.stage === "chunk") return 0.2;
    if (t.stage === "parse") return 0.08;
    return 0;
  }

  function stageText(t: Task): string {
    switch (t.stage) {
      case "queued":
        return phase === "uploading" ? (zh ? "上传中…" : "Uploading…") : zh ? "排队中" : "Queued";
      case "parse":
        return zh ? "解析文档…" : "Parsing…";
      case "chunk":
        return zh
          ? `已解析 ${t.pages ?? 0} 页，正在切片…`
          : `${t.pages ?? 0} pages parsed, chunking…`;
      case "embed": {
        const l = zh
          ? `向量化 ${t.done ?? 0}/${t.chunks ?? 0}`
          : `Embedding ${t.done ?? 0}/${t.chunks ?? 0}`;
        return t.cold && !t.done ? `${l}${zh ? "（首次加载模型，稍等）" : " (loading model…)"}` : l;
      }
      case "save":
        return zh ? `写入索引（${t.chunks ?? 0} 切片）…` : `Writing index (${t.chunks ?? 0} chunks)…`;
      case "ready":
        return zh ? `完成 · ${t.chunks ?? 0} 切片` : `Done · ${t.chunks ?? 0} chunks`;
      case "failed":
        return zh ? "失败" : "Failed";
    }
  }

  /** 处理流式事件 */
  const onEvent = useCallback((ev: KBEvent) => {
    if (ev.t === "start") {
      setPhase("processing");
      setTasks((prev) => prev); // 任务列表已在上传前预置
      return;
    }
    if (ev.t === "file" && typeof ev.i === "number") {
      const i = ev.i;
      setTasks((prev) =>
        prev.map((t) =>
          t.i === i
            ? {
                ...t,
                stage: (ev.status === "failed" ? "failed" : ev.status === "ready" ? "ready" : (ev.stage || t.stage)) as Stage,
                pages: ev.pages ?? t.pages,
                chunks: ev.chunks ?? t.chunks,
                done: ev.done ?? t.done,
                cold: ev.cold ?? t.cold,
                error: ev.error ?? t.error,
              }
            : t
        )
      );
    }
  }, []);

  /** 用 XHR：既能拿到上传字节进度，也能边收边解析 NDJSON（上传 / 重建索引共用） */
  function streamRequest(
    method: "POST" | "PUT",
    body: FormData | null,
    onEv: (ev: KBEvent) => void
  ): Promise<KBEvent> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, "/api/kb");
      const h = langHeader(lang) as Record<string, string>;
      Object.keys(h).forEach((k) => xhr.setRequestHeader(k, h[k]));

      let cursor = 0;
      let buf = "";
      let finished: KBEvent | null = null;

      const consume = (text: string) => {
        buf += text;
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) {
            try {
              const ev = JSON.parse(line) as KBEvent;
              if (ev.t === "done") finished = ev;
              else if (ev.t === "error") setMsg(`${zh ? "处理失败" : "Failed"}: ${ev.error || ""}`);
              else onEv(ev);
            } catch {
              /* 半行/坏行，等下一块 */
            }
          }
          idx = buf.indexOf("\n");
        }
      };

      if (body) {
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) {
            setPhase("uploading");
            setUploadPct(Math.min(99, Math.round((e.loaded / e.total) * 100)));
          }
        };
      }
      xhr.onprogress = () => {
        const t = xhr.responseText;
        consume(t.slice(cursor));
        cursor = t.length;
      };
      xhr.onload = () => {
        const t = xhr.responseText;
        consume(t.slice(cursor));
        cursor = t.length;
        if (xhr.status === 401) {
          reject(new Error(zh ? "仅一级权限可编辑知识库" : "Only Level 1 access can edit the knowledge base"));
          return;
        }
        if (xhr.status >= 400) {
          let m = "";
          try { m = (JSON.parse(t) as { error?: string }).error || ""; } catch { /* 非 JSON */ }
          reject(new Error(m || `HTTP ${xhr.status}`));
          return;
        }
        resolve(finished ?? { t: "done", results: [] });
      };
      xhr.onerror = () => reject(new Error(zh ? "网络中断，请重试" : "Network error, please retry"));
      xhr.send(body);
    });
  }

  async function upload(files: FileList | null) {
    if (!files?.length || busy || !isAdmin) return;
    const list = Array.from(files);
    setBusy(true);
    setMsg("");
    setUploadPct(0);
    setPhase("uploading");
    setRb(null);
    setTasks(list.map((f, i) => ({ i, name: f.name, size: f.size, stage: "queued" })));
    try {
      const form = new FormData();
      list.forEach((f) => form.append("file", f));
      form.append("category", "产品资料");
      form.append("line", target === "__auto" ? "__auto" : parsePath(target).line);
      if (target !== "__auto") form.append("subline", parsePath(target).subline || "__none");
      const final = await streamRequest("POST", form, onEvent);
      setUploadPct(100);
      setPhase("done");
      const ok = (final.results || []).filter((x) => x.status === "ready").length;
      const bad = (final.results || []).filter((x) => x.status === "failed");
      setMsg(
        bad.length
          ? zh
            ? `${ok} 个入库，${bad.length} 个失败：${bad[0].error || ""}`
            : `${ok} indexed, ${bad.length} failed: ${bad[0].error || ""}`
          : zh
          ? `${ok} 个文件已入库，会话中立即可用`
          : `${ok} files indexed and ready in chat`
      );
      if (target !== "__auto") {
        const p = parsePath(target);
        revealPath(p.line, p.subline === "__none" ? "" : p.subline);
      }
      await load();
    } catch (e) {
      setPhase("done");
      setTasks((prev) =>
        prev.map((t) => (t.stage === "ready" ? t : { ...t, stage: "failed", error: (e as Error).message }))
      );
      setMsg(zh ? `上传失败：${(e as Error).message}` : `Upload failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function remove(id: string) {
    if (!isAdmin) return;
    setBusy(true);
    const doc = docs.find((d) => d.id === id);
    try {
      const r = await fetch(`/api/kb?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (r.status === 401) {
        setMsg(zh ? "登录已失效，正在返回登录页…" : "Session expired. Returning to sign-in…");
        window.location.reload();
        return;
      }
      const data = await r.json() as {
        ok?: boolean; complete?: boolean; error?: string;
        steps?: Array<{ key: string; label: string; ok: boolean; detail: string }>;
      };
      if (data.error) {
        setMsg(data.error);
        return;
      }
      const steps = data.steps || [];
      setDelReport({
        filename: doc?.filename || id,
        complete: data.complete ?? steps.every((s) => s.ok),
        steps,
      });
      setMsg("");
      await load();
    } catch (e) {
      setMsg(zh ? `删除请求失败：${(e as Error).message}` : `Delete failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  async function rebuild() {
    if (busy || !isAdmin) return;
    setBusy(true);
    setMsg("");
    setRb({ done: 0, total: 0, started: Date.now() });
    try {
      const final = await streamRequest("PUT", null, (ev) => {
        if (ev.t === "start") {
          setRb((prev) => (prev ? { ...prev, total: ev.total || 0 } : { done: 0, total: ev.total || 0, started: Date.now() }));
        } else if (ev.t === "progress") {
          setRb((prev) =>
            prev ? { ...prev, done: ev.done ?? prev.done, total: ev.total ?? prev.total, cold: ev.cold } : prev
          );
        }
      });
      setRb((prev) => (prev ? { ...prev, done: final.chunks ?? prev.done, total: final.chunks ?? prev.total, finished: true } : prev));
      setMsg(
        zh
          ? `已重建 ${final.chunks} 个切片，向量：${providerLabel(final.provider)}`
          : `Rebuilt ${final.chunks} chunks (${final.provider})`
      );
      await load();
    } catch (e) {
      setRb((prev) => (prev ? { ...prev, finished: true, error: (e as Error).message } : prev));
      setMsg(zh ? `重建失败：${(e as Error).message}` : `Rebuild failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  // ---- 书架 / 子线 ----
  /** 中英文对照：目录里登记过的名字给英文，用户自建的回落中文 */
  const enMap = new Map<string, string>();
  groups.forEach((l) => {
    enMap.set(l.zh, l.en || l.zh);
    l.sublines.forEach((s) => enMap.set(s.zh, s.en || s.zh));
  });
  const disp = (name: string) =>
    name ? (lang === "en" ? enMap.get(name) || name : name) : zh ? "未分组" : "Ungrouped";

  const keyword = filter.trim().toLowerCase();
  const shelves = buildShelves(
    keyword ? docs.filter((d) => d.filename.toLowerCase().includes(keyword)) : docs,
    groups
  ).filter((s) => !keyword || s.docs > 0);

  // 逐级展开：书名架默认收起；带筛选关键字时全部展开，方便直接看命中文件
  const hasKeyword = keyword.length > 0;
  const openShelf = (k: string) =>
    setOpenShelves((prev) => {
      const n = new Set(prev);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const openSub = (k: string) =>
    setOpenSubs((prev) => {
      const n = new Set(prev);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  /** 归类/上传后把目标书架与子线展开，让用户立刻看到文件落到哪里 */
  const revealPath = (line?: string, subline?: string) => {
    const lk = line || UNGROUPED;
    setOpenShelves((prev) => new Set(prev).add(lk));
    setOpenSubs((prev) => new Set(prev).add(pathOf(lk, subline || "")));
  };

  /** 文档归类：只改索引元数据，不重新向量化 */
  async function submitMove(id: string) {
    const p = parsePath(moveTarget);
    setBusy(true);
    try {
      const r = await fetch("/api/kb", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(langHeader(lang) as Record<string, string>) },
        body: JSON.stringify({
          action: "move",
          id,
          line: p.line,
          subline: p.subline === "__none" ? "" : p.subline,
        }),
      });
      const data = (await r.json()) as { error?: string };
      if (!r.ok) {
        setMsg(data.error || (zh ? "归类失败" : "Move failed"));
        return;
      }
      setMovingId(null);
      revealPath(p.line, p.subline === "__none" ? "" : p.subline);
      await load();
    } catch (e) {
      setMsg(zh ? `归类失败：${(e as Error).message}` : `Move failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  /** 新增书架（kind=line）或某书架下的子线 */
  async function submitGroup(kind: "line" | "subline", shelf: string) {
    const name = addName.trim();
    if (!name) {
      setAdding(null);
      return;
    }
    setBusy(true);
    try {
      const r = await fetch("/api/kb", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(langHeader(lang) as Record<string, string>) },
        body: JSON.stringify(kind === "line" ? { action: "addLine", zh: name } : { action: "addSubline", line: shelf, zh: name }),
      });
      const data = (await r.json()) as { error?: string };
      if (!r.ok) {
        setMsg(data.error || (zh ? "新增失败" : "Failed to add"));
        return;
      }
      setAdding(null);
      setAddName("");
      // 新建后自动展开到新书架 / 新子线，便于马上上传或归类
      if (kind === "line") revealPath(name, "");
      else revealPath(shelf, name);
      await load();
    } catch (e) {
      setMsg(zh ? `新增失败：${(e as Error).message}` : `Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  /** 新增书架 / 子线的行内输入 */
  const addRow = (kind: "line" | "subline", shelf: string) => (
    <div className="kb-add-row" key={`add-${kind}-${shelf}`}>
      <input
        className="kb-add-input"
        autoFocus
        value={addName}
        placeholder={kind === "line" ? (zh ? "书架名称，如 示例产品线 A" : "Shelf name") : zh ? "子线名称，如 系列 A1" : "Drawer name"}
        onChange={(e) => setAddName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submitGroup(kind, shelf);
          if (e.key === "Escape") setAdding(null);
        }}
      />
      <button className="kb-add-ok" disabled={busy} onClick={() => void submitGroup(kind, shelf)}>
        {zh ? "确定" : "OK"}
      </button>
      <button className="kb-add-cancel" onClick={() => setAdding(null)}>
        {zh ? "取消" : "Cancel"}
      </button>
    </div>
  );

  const docRow = (d: Doc) => (
    <div className="kb-doc" key={d.id}>
      <div className="kb-doc-main">
        <span className={`kb-doc-status ${d.status}`} />
        <span className="kb-doc-name" title={d.filename}>{d.filename}</span>
      </div>
      <div className="kb-doc-meta">
        {d.source_type.toUpperCase()} · {d.chunk_count} {zh ? "切片" : "chunks"} · {new Date(d.created_at).toLocaleDateString()}
      </div>
      {d.error && <div className="kb-doc-error">{d.error}</div>}
      <div className="kb-doc-acts">
        <button
          className="kb-doc-btn"
          onClick={() => {
            setMovingId(movingId === d.id ? null : d.id);
            setMoveTarget(pathOf(d.line || UNGROUPED, d.subline || ""));
          }}
        >
          {zh ? "归类" : "Move"}
        </button>
        <button className="kb-doc-btn danger" onClick={() => remove(d.id)}>
          {zh ? "删除" : "Delete"}
        </button>
      </div>
      {movingId === d.id && (
        <div className="kb-doc-move">
          <select className="kb-move-select" value={moveTarget} onChange={(e) => setMoveTarget(e.target.value)}>
            <option value={pathOf(UNGROUPED, "")}>{zh ? "未分组" : "Ungrouped"}</option>
            {groups.map((l) =>
              l.sublines.length === 0 ? (
                <option value={pathOf(l.zh, "__none")} key={`${l.zh}-none`}>
                  {lineLabel(l, lang)}
                </option>
              ) : (
                l.sublines.map((s) => (
                  <option value={pathOf(l.zh, s.zh)} key={`${l.zh}-${s.zh}`}>
                    {lineLabel(l, lang)} / {lang === "en" ? s.en || s.zh : s.zh}
                  </option>
                ))
              )
            )}
          </select>
          <button className="kb-add-ok" disabled={busy} onClick={() => void submitMove(d.id)}>
            {zh ? "保存" : "Save"}
          </button>
          <button className="kb-add-cancel" onClick={() => setMovingId(null)}>
            {zh ? "取消" : "Cancel"}
          </button>
        </div>
      )}
    </div>
  );

  // ---- 进度汇总 ----
  const shown = tasks.length > 0 && phase !== "idle";
  const doneCount = tasks.filter((t) => t.stage === "ready" || t.stage === "failed").length;
  const overall =
    phase === "uploading"
      ? uploadPct
      : shown
      ? Math.round((tasks.reduce((s, t) => s + taskFraction(t), 0) / tasks.length) * 100)
      : 0;
  const running = phase === "uploading" || phase === "processing";
  const headline = !shown
    ? ""
    : phase === "uploading"
    ? zh
      ? `正在上传 ${tasks.length} 个文件 · ${uploadPct}%`
      : `Uploading ${tasks.length} files · ${uploadPct}%`
    : running
    ? zh
      ? `正在处理 ${doneCount}/${tasks.length} 个文件`
      : `Processing ${doneCount}/${tasks.length} files`
    : zh
    ? `处理完成 ${doneCount}/${tasks.length} 个文件`
    : `Finished ${doneCount}/${tasks.length} files`;

  return (
    <div className="kb-panel" ref={panelRef}>
      <div className="kb-head">
        <strong>
          {zh ? "知识库" : "Knowledge base"}
          {isAdmin && <span className="kb-admin-badge">{zh ? "一级权限" : "Level 1"}</span>}
        </strong>
        <button className="kb-close" onClick={onClose} aria-label="close">×</button>
      </div>

      <div className="kb-desc">
            {zh
              ? "上传 PDF / Word / Excel / Markdown，自动解析、切片并向量化。文档按产品线（书架）与子线分层管理，上传时可指定归入位置，也可随时归类。"
              : "Upload PDF / Word / Excel / Markdown. Files are parsed, chunked and indexed automatically. Documents are organised by product line (shelf) and sub-line; pick the target when uploading or move them later."}
          </div>

          <div className="kb-actions">
            <button className="kb-upload" onClick={() => fileRef.current?.click()} disabled={busy}>
              {busy ? (zh ? "处理中…" : "Processing…") : (zh ? "＋ 上传文档（可多选）" : "＋ Upload documents")}
            </button>
            <div className="kb-tip">
              <button className="kb-rebuild" onClick={rebuild} disabled={busy}>
                {zh ? "重建向量索引" : "Rebuild index"}
              </button>
              <div className="kb-tip-body" role="tooltip">
                <p className="kb-tip-lead">
                  {zh
                    ? "重新计算知识库中已有内容的向量表示，使检索按当前模型重新建立对应关系。无需重新上传文件，原始文档不作任何改动。"
                    : "Recomputes the vector representation of existing content so that retrieval matches under the current model. No re-upload is required, and the original documents remain unchanged."}
                </p>
                <div className="kb-tip-row">
                  <span className="kb-tip-label need">{zh ? "需要时" : "Needed"}</span>
                  <span>
                    {zh
                      ? "更换或升级检索模型之后；或此前模型加载失败、检索退化为关键词匹配，现已恢复。"
                      : "After the retrieval model is changed or upgraded, or when a previous model failed to load and retrieval had degraded to keyword matching."}
                  </span>
                </div>
                <div className="kb-tip-row">
                  <span className="kb-tip-label skip">{zh ? "不需要" : "Not needed"}</span>
                  <span>
                    {zh
                      ? "日常上传或删除文档时已同步完成计算；重命名、调整分类不涉及向量，无需重建。"
                      : "Uploads and deletions are computed as they occur; renaming or recategorizing does not involve vectors."}
                  </span>
                </div>
                <div className="kb-tip-foot">
                  {zh
                    ? `全库${stats ? ` ${stats.chunks} ` : " "}条内容将逐条重新计算，预计需数分钟。此期间服务负载较高，提问响应会相应延迟。`
                    : `All ${stats ? `${stats.chunks} ` : ""}passages are recomputed individually, which takes several minutes. Service load is high during this period, so responses may be delayed.`}
                </div>
              </div>
            </div>
          </div>
          <div className="kb-target">
            <span className="kb-target-label">{zh ? "入库到" : "Shelve into"}</span>
            <select className="kb-target-select" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="__auto">{zh ? "自动归类（按文件名）" : "Auto (by filename)"}</option>
              {groups.map((l) =>
                l.sublines.length === 0 ? (
                  <option value={pathOf(l.zh, "__none")} key={`t-${l.zh}`}>
                    {lineLabel(l, lang)}
                  </option>
                ) : (
                  l.sublines.map((s) => (
                    <option value={pathOf(l.zh, s.zh)} key={`t-${l.zh}-${s.zh}`}>
                      {lineLabel(l, lang)} / {lang === "en" ? s.en || s.zh : s.zh}
                    </option>
                  ))
                )
              )}
            </select>
          </div>
          <input ref={fileRef} type="file" multiple accept=".pdf,.docx,.doc,.xlsx,.xls,.csv,.md,.txt" hidden onChange={(e) => upload(e.target.files)} />

          {shown && (
            <div className={`kb-prog ${phase}`}>
              <div className="kb-prog-head">
                <span className="kb-prog-title">{headline}</span>
                <span className="kb-prog-pct">{overall}%</span>
              </div>
              <div className="kb-prog-bar">
                <i style={{ width: `${overall}%` }} />
              </div>
              <div className="kb-tasks">
                {tasks.map((t) => {
                  const pct = Math.round(taskFraction(t) * 100);
                  return (
                    <div className={`kb-task ${t.stage}`} key={t.i}>
                      <div className="kb-task-top">
                        <span className="kb-task-name" title={t.name}>{t.name}</span>
                        <span className="kb-task-stage">{stageText(t)}</span>
                      </div>
                      <div className="kb-task-bar">
                        <i style={{ width: `${pct}%` }} />
                      </div>
                      {t.error && <div className="kb-task-error">{t.error}</div>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {rb && (
            <div className={`kb-prog rb ${rb.finished ? (rb.error ? "failed" : "done") : "processing"}`}>
              <div className="kb-prog-head">
                <span className="kb-prog-title">
                  {rb.finished
                    ? rb.error
                      ? zh ? "重建失败" : "Rebuild failed"
                      : zh ? `重建完成 · ${rb.total} 切片` : `Rebuilt · ${rb.total} chunks`
                    : rb.done === 0
                    ? zh
                      ? `正在重建向量索引 0/${rb.total || "?"} · 首批需加载模型`
                      : `Rebuilding 0/${rb.total || "?"} · loading model`
                    : zh
                    ? `正在重建向量索引 ${rb.done}/${rb.total}`
                    : `Rebuilding ${rb.done}/${rb.total}`}
                </span>
                <span className="kb-prog-pct">{rbElapsed}s</span>
              </div>
              <div className="kb-prog-bar">
                <i style={{ width: `${rb.total ? Math.round((rb.done / rb.total) * 100) : 0}%` }} />
              </div>
              {rb.error ? (
                <div className="kb-task-error">{rb.error}</div>
              ) : (
                <div className="kb-prog-note">
                  {rb.finished
                    ? zh
                      ? "已按当前嵌入模型重算全部切片向量，新提问立即生效。"
                      : "All chunk vectors recomputed with the current model."
                    : zh
                    ? "重建不重新上传文件；期间提问会变慢，完成前仍使用旧向量。"
                    : "No re-upload needed. Answers may be slower while it runs and still use the old vectors."}
                </div>
              )}
            </div>
          )}

          {stats && (
            <div className="kb-stats">
              {zh
                ? `文档 ${stats.documents} · 切片 ${stats.chunks} · 向量 ${
                    stats.loaded
                      ? providerLabel(stats.provider, stats.embedding_dim)
                      : providerLabel(stats.index_provider || stats.provider, stats.index_dim || stats.embedding_dim)
                  }`
                : `${stats.documents} docs · ${stats.chunks} chunks · ${
                    stats.loaded
                      ? providerLabel(stats.provider, stats.embedding_dim)
                      : providerLabel(stats.index_provider || stats.provider, stats.index_dim || stats.embedding_dim)
                  }`}
            </div>
          )}
          {msg && <div className="kb-msg">{msg}</div>}
          {delReport && (
            <div className={"kb-del-report" + (delReport.complete ? " is-complete" : " is-partial")}>
              <div className="kb-del-head">
                <b>{delReport.complete
                  ? (zh ? "已彻底删除" : "Fully removed")
                  : (zh ? "删除未完成，部分步骤失败" : "Deletion incomplete — some steps failed")}</b>
                <span title={delReport.filename}>{delReport.filename}</span>
                <button type="button" onClick={() => setDelReport(null)} aria-label={zh ? "关闭" : "Close"}>×</button>
              </div>
              <div className="kb-del-steps">
                {delReport.steps.map((s) => (
                  <div className={"kb-del-step" + (s.ok ? " is-ok" : " is-bad")} key={s.key}>
                    <span className="kb-del-mark">{s.ok ? "✓" : "✕"}</span>
                    <span className="kb-del-label">{s.label}</span>
                    <span className="kb-del-detail">{s.detail}</span>
                  </div>
                ))}
              </div>
              {!delReport.complete && (
                <div className="kb-del-hint">
                  {zh
                    ? "失败步骤的资料可能仍被 Agent 查到。请检查对应文件占用/权限后重新上传并删除，或联系技术人员手动清理。"
                    : "Failed steps may leave data searchable. Check file locks/permissions, then re-upload and delete again, or ask an admin to clean up manually."}
                </div>
              )}
            </div>
          )}
          <div className="kb-tree-tools">
            <input
              className="kb-search"
              value={filter}
              placeholder={zh ? "筛选文档…" : "Filter documents…"}
              onChange={(e) => setFilter(e.target.value)}
            />
            <button className="kb-addline" disabled={busy} onClick={() => { setAdding("line"); setAddName(""); }}>
              {zh ? "＋ 新建书架" : "＋ New shelf"}
            </button>
          </div>
          {adding === "line" && addRow("line", "")}

          {docs.length === 0 && !keyword && (
            <div className="kb-empty">{zh ? "暂无文档，上传后即可在对话中提问。" : "No documents yet."}</div>
          )}
          {keyword && shelves.length === 0 && (
            <div className="kb-empty">{zh ? "没有匹配的文档。" : "No matching documents."}</div>
          )}

          {/* 书架（产品线）→ 抽屉（子线）→ 文档：各产品线分开管理，避免文档混在一张长列表里 */}
          <div className="kb-tree">
            {shelves.map((sh) => {
              const sOpen = hasKeyword || openShelves.has(sh.key);
              return (
                <section className={"kb-shelf" + (sOpen ? " is-open" : "")} key={sh.key || "__ungrouped"}>
                  <div className="kb-shelf-head">
                    <button
                      className="kb-shelf-toggle"
                      onClick={() => {
                        // 筛选态由关键字决定展开，点击不折叠
                        if (!hasKeyword) openShelf(sh.key);
                      }}
                      aria-expanded={sOpen}
                    >
                      <span className="kb-shelf-caret">{sOpen ? "▾" : "▸"}</span>
                      <span className="kb-shelf-name">{disp(sh.name)}</span>
                      <span className="kb-shelf-count">
                        {sh.docs} {zh ? "份" : "docs"} · {sh.chunks} {zh ? "切片" : "chunks"}
                      </span>
                    </button>
                    {sh.key !== UNGROUPED && (
                      <button
                        className="kb-shelf-add"
                        title={zh ? "新增子线" : "New drawer"}
                        disabled={busy}
                        onClick={() => {
                          // 行内输入行在书架体内，先展开再进入编辑
                          setOpenShelves((prev) => new Set(prev).add(sh.key));
                          setAdding(sh.key);
                          setAddName("");
                        }}
                      >
                        ＋
                      </button>
                    )}
                  </div>

                  {sOpen && (
                    <div className="kb-shelf-body">
                      {adding === sh.key && addRow("subline", sh.key)}
                      {sh.subs.length === 0 && (
                        <div className="kb-shelf-empty">
                          {zh ? "该书架暂无文档，上传时可选择归入这里。" : "No documents yet."}
                        </div>
                      )}
                      {sh.subs.map((sub) => {
                        const subOpen = hasKeyword || openSubs.has(sub.key);
                        return (
                          <div className="kb-sub" key={sub.key}>
                            <button
                              className="kb-sub-head"
                              onClick={() => {
                                if (!hasKeyword) openSub(sub.key);
                              }}
                              aria-expanded={subOpen}
                            >
                              <span className="kb-sub-caret">{subOpen ? "▾" : "▸"}</span>
                              <span className="kb-sub-name">{sub.name ? disp(sub.name) : zh ? "未细分" : "Unsorted"}</span>
                              <span className="kb-sub-count">{sub.docs.length}</span>
                            </button>
                            {subOpen && (
                              <div className="kb-sub-body">
                                {sub.docs.length === 0 && (
                                  <div className="kb-shelf-empty">
                                    {zh ? "该子线暂无文档，上传时可选择归入这里。" : "No documents in this drawer yet."}
                                  </div>
                                )}
                                {sub.docs.map((d) => docRow(d))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
    </div>
  );
}
