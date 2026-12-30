"use client";

import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { t, UI } from "@/lib/i18n";
import type { Mode } from "@/lib/types";
import { usePortalStore } from "@/lib/store";
import { applyClarificationAnswer } from "@/lib/engine";
import { renderAnswer } from "@/lib/rag/render";
import type { RAGResponse, AgentStep } from "@/lib/rag/types";
import type { ClarificationQuestion, Message } from "@/lib/types";
import { type UserRole } from "@/lib/admin/roles";
import ProductCard from "./ProductCard";
import CostBadge from "./CostBadge";
import FigureGallery from "./FigureGallery";

export default function ChatWorkspace({ role, authed = true }: { role?: UserRole; authed?: boolean }) {
  const {
    lang, mode, messages, requirements, recommendations, streaming, status,
    addMessage, setRequirements, applyAgentRequirements, setStreaming, setStatus, sessionId,
  } = usePortalStore();
  const [input, setInput] = useState("");
  // 会话附件：解析在服务端完成，前端只留 id + 摘要；切会话即失效（不入知识库）
  type AttachedFile = { id: string; name: string; pages: number; chars: number; truncated: boolean };
  const [attachments, setAttachments] = useState<AttachedFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // 拖放：dragDepth 计数抵消子元素 dragenter/dragleave 抖动，避免高亮闪烁
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);
  const [clarification, setClarification] = useState<ClarificationQuestion | null>(null);
  const [lastRequest, setLastRequest] = useState<string | null>(null);
  // 本轮请求的中止句柄：切后台超时/关页时主动断开，服务端随即中止模型调用
  const inFlight = useRef<AbortController | null>(null);
  const [sources, setSources] = useState<Record<string, string[]>>({});
  // Agent 思考过程：按消息 id 存步骤，流式逐条渲染
  const [traces, setTraces] = useState<Record<string, AgentStep[]>>({});
  // 实时推理笔录：Agent 每做一步判断就把真实依据流式吐出来
  const [thoughts, setThoughts] = useState<Record<string, string[]>>({});
  // 当前这轮问答的实时思考（模型每调一次工具前写下的自然判断）
  const [liveThoughts, setLiveThoughts] = useState<string[]>([]);
  const [agentMeta, setAgentMeta] = useState<Record<string, NonNullable<RAGResponse["meta"]["agent"]>>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  // 页面长时间不可见（切标签/最小化）→ 60s 后主动中止正在生成的回答。
  // 浏览器不会因为切后台就断开连接，不主动断就会一直烧 token、占着服务端并发位。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onVisibility = () => {
      if (document.hidden) {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          if (!document.hidden || !inFlight.current) return;
          inFlight.current.abort();
          inFlight.current = null;
          setStreaming(false);
          setStatus("error");
          addMessage({
            id: `p-${Date.now()}`,
            role: "assistant",
            text: lang === "zh"
              ? "页面在后台停留超过 60 秒，本轮生成已暂停以节省资源。回到页面后点击「重试」即可继续。"
              : "This page stayed in the background for over 60 seconds, so the current answer was paused to save resources. Click Retry to continue.",
            time: nowTime(),
          });
        }, 60000);
      } else if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (timer) clearTimeout(timer);
    };
  }, [lang, setStreaming, setStatus, addMessage]);
  // 模型清单：chip 只显示当前模型名，点开可切换 / 新增 / 删除（写 data/config/model.json，下一轮问答生效）
  type ModelRow = {
    id: string; name: string; model: string; baseUrl: string; keyConfigured: boolean;
    keyHint: string; keySource: "config" | "env" | "none";
  };
  type ModelInfo = {
    name: string; model: string; baseUrl: string; source: "custom" | "env";
    envModel: string; envBaseUrl: string; activeId: string; models: ModelRow[];
    allowedHosts?: string[];
  };
  const [modelInfo, setModelInfo] = useState<ModelInfo | null>(null);
  // 左栏「LLM 管理」改了模型后通过事件通知这里重新拉一次清单，chip 名字才不会停在旧值
  const [modelTick, setModelTick] = useState(0);
  // 检索范围（仅工程师模式）：空 = 全部资料；只影响 search_knowledge 的书架过滤
  const [scope, setScope] = useState("");
  const [scopeOpen, setScopeOpen] = useState(false);
  const [kbLines, setKbLines] = useState<Array<{ zh: string; en: string }>>([]);
  // 是否已开始对话：决定输入框居中（欢迎态）还是底部长条（对话态）
  const started = messages.some((m) => m.role === "user");

  // 换会话（新建 / 切换 / 切模式）即清空附件：附件只属于当前会话，绝不跨会话、绝不入库
  useEffect(() => {
    setAttachments([]);
    setFileErr(null);
  }, [sessionId]);

  /** 上传并解析：服务端抽文本，前端只拿 id + 摘要；图片/扫描件由服务端明确回「开发中」 */
  const pickFiles = async (files: FileList | null) => {
    if (!files || !files.length || uploading) return;
    setFileErr(null);
    const room = Math.max(0, 5 - attachments.length);
    if (room === 0) {
      setFileErr(lang === "zh" ? "最多同时附加 5 个文件" : "Up to 5 files per message");
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setUploading(true);
    for (const f of Array.from(files).slice(0, room)) {
      const fd = new FormData();
      fd.append("file", f);
      // 把界面语言带给服务端：拒绝原因（图片/类型/超限）要跟着界面语言走
      fd.append("lang", lang);
      try {
        const res = await fetch("/api/chat/upload", { method: "POST", body: fd });
        const j = (await res.json()) as {
          ok?: boolean; message?: string;
          meta?: { id: string; name: string; pages: number; chars: number; truncated: boolean };
        };
        if (!res.ok || !j.ok || !j.meta) {
          setFileErr(j.message || (lang === "zh" ? "上传失败" : "Upload failed"));
          continue;
        }
        const m = j.meta;
        setAttachments((list) => [
          ...list,
          { id: m.id, name: m.name, pages: m.pages, chars: m.chars, truncated: m.truncated },
        ]);
      } catch {
        setFileErr(lang === "zh" ? "上传失败，请重试" : "Upload failed, please retry");
      }
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
  };

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, streaming, clarification, recommendations, traces, liveThoughts]);

  // 拖放兜底：禁止浏览器把拖进来的文件直接当页面打开（否则整页被文件替换、会话丢失）
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  const isFileDrag = (e: ReactDragEvent) =>
    Array.from(e.dataTransfer?.types || []).includes("Files");

  function onDragEnter(e: ReactDragEvent) {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragOver(true);
  }

  function onDragOver(e: ReactDragEvent) {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }

  function onDragLeave(e: ReactDragEvent) {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragOver(false);
  }

  function onDrop(e: ReactDragEvent) {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    if (!e.dataTransfer.files.length) return;
    void pickFiles(e.dataTransfer.files);
  }

  // 拉取模型清单（登录后拉一次，每次增删切换后再拉）
  // 注意：聊天界面在登录页下面就已经挂载，未登录时请求会 401，必须等登录后再拉，
  // 否则 chip 会一直停在占位符「—」。
  useEffect(() => {
    if (!authed) { setModelInfo(null); return; }
    let alive = true;
    fetch("/api/model-config")
      .then(async (r) => {
        if (r.status === 401) {
          // 登录态中途失效（超 8 小时 / 空闲超时）：回到登录页，别让界面停在半残状态
          window.dispatchEvent(new Event("portal:session-expired"));
          return null;
        }
        return (await r.json()) as ModelInfo;
      })
      .then((d) => { if (alive && d && d.model) setModelInfo(d); })
      .catch(() => { /* 配置接口不可用时 chip 退回占位，不影响提问 */ });
    return () => { alive = false; };
  }, [modelTick, authed]);

  // 左栏「LLM 管理」切换/增删模型后广播事件，这里跟着重拉，chip 显示实时生效项
  useEffect(() => {
    const onModelChanged = () => setModelTick((v) => v + 1);
    window.addEventListener("portal:model-changed", onModelChanged);
    return () => window.removeEventListener("portal:model-changed", onModelChanged);
  }, []);

  // 检索范围：记住上次选择；切到客户模式时收起，不把限定带过去
  useEffect(() => {
    try {
      const saved = localStorage.getItem("portal.kbScope") || "";
      if (saved) setScope(saved);
    } catch {
      /* 隐私模式禁写，忽略 */
    }
  }, []);
  useEffect(() => {
    if (mode !== "engineer") setScopeOpen(false);
  }, [mode]);
  // 书架清单：只有工程师模式需要，登录即可读（只是书架名，不含文档内容）
  useEffect(() => {
    if (!authed || mode !== "engineer" || kbLines.length) return;
    let alive = true;
    fetch("/api/kb/lines")
      .then((r) => (r.ok ? r.json() : { lines: [] }))
      .then((d: { lines?: Array<{ zh: string; en: string }> }) => {
        if (alive && Array.isArray(d?.lines)) setKbLines(d.lines);
      })
      .catch(() => {
        /* 清单拿不到就只留「全部资料」，不挡提问 */
      });
    return () => { alive = false; };
  }, [mode, kbLines.length, authed]);
  // 范围弹层：点外部或 Esc 收起
  useEffect(() => {
    if (!scopeOpen) return;
    const close = (e: Event) => {
      const el = e.target as HTMLElement | null;
      if (el && el.closest("[data-panel-trigger='scope']")) return;
      setScopeOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setScopeOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("touchstart", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("touchstart", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [scopeOpen]);

  /** 选定检索范围：立即写入本地偏好，下一轮提问即按该书架检索 */
  function pickScope(next: string) {
    setScope(next);
    setScopeOpen(false);
    try {
      localStorage.setItem("portal.kbScope", next);
    } catch {
      /* 忽略写入失败 */
    }
  }

  function submit(text: string) {
    const trimmed = text.trim();
    if (!trimmed || streaming || uploading) return;
    // 错误演示命令不进入重试历史，否则「重试」会永远重放失败请求
    const isError = /^\/error$|^服务异常$|^service error$/i.test(trimmed);
    setInput("");
    if (!isError) setLastRequest(trimmed);
    addMessage({ id: `u-${Date.now()}`, role: "user", text: trimmed, time: nowTime() });
    setStreaming(true);
    setStatus("loading");
    setClarification(null);
    setLiveThoughts([]);

    // 主路径：RAG 会话助手（向量检索 + DeepSeek 理解生成）；
    // 降级链：RAG 失败 → 知识引擎（结构化规则）→ mock engine，保证界面不崩。
    (async () => {
      const stamp = Date.now();
      const ctrl = new AbortController();
      inFlight.current = ctrl;
      try {
        if (isError) throw new Error("demo-error");
        // 当前会话的历史一并送出，Agent 才能理解「二入二出」这类承接上文的追问
        const history = messages
          .filter((m) => (m.role === "user" || m.role === "assistant") && m.text && !/^(知识库问答服务连接失败|Knowledge base service unreachable)/.test(m.text))
          .slice(-12)
          .map((m) => ({ role: m.role, content: m.text.slice(0, 1500) }));
        const res = await fetch("/api/chat/agent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question: trimmed,
            mode,
            // 界面语言：英文界面下 Agent 必须用英文作答
            lang,
            history,
            sessionId: usePortalStore.getState().sessionId,
            // 用户在右栏「需求识别」手工改过的条目 = 明确确认的条件，带入本轮
            requirements: usePortalStore.getState().requirements
              .filter((r) => r.edited && r.value && r.value.trim())
              .slice(0, 12)
              .map((r) => ({ category: r.category, label: r.label.zh, value: r.value, state: r.state })),
            // 工程师模式 = 无痕：不写服务端会话记忆，也不读写答案缓存
            incognito: mode === "engineer",
            // 会话附件（服务端解析后的暂存 id）：仅本轮引用，不入知识库
            attachments: attachments.map((a) => a.id),
            // 检索范围（仅工程师模式生效）：服务端只在该书架内检索
            scope: mode === "engineer" ? scope : "",
          }),
          // 关页/切后台可立即中止，服务端会同步停掉模型调用（省 token）
          signal: ctrl.signal,
        });
        // 服务端判定登录态已失效（空闲超时或超出 8 小时）：与空闲登出走同一条路径回到登录页，
        // 不再往会话里塞一条「连接失败」，避免把认证问题说成知识库故障
        if (res.status === 401) {
          window.dispatchEvent(new Event("portal:session-expired"));
          setStreaming(false);
          return;
        }
        if (res.status === 429) {
          throw new Error(lang === "zh" ? "请求过于频繁，请稍后再试" : "Too many requests, please slow down");
        }
        if (!res.ok) throw new Error(`Agent HTTP ${res.status}`);
        if (!res.body) throw new Error(lang === "zh" ? "响应流不可用" : "Response stream unavailable");
        const answerId = `a-${stamp}`;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let rag: RAGResponse | null = null;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (!line.trim()) continue;
            const ev = JSON.parse(line);
            if (ev.type === "step") {
              const s = ev.step as AgentStep;
              setTraces((prev) => {
                const cur = prev[answerId] || [];
                const idx = cur.findIndex((x) => x.id === s.id);
                const next = idx >= 0 ? cur.map((x, i) => (i === idx ? s : x)) : [...cur, s];
                return { ...prev, [answerId]: next };
              });
              } else if (ev.type === "thought") {
                const text = String(ev.text || "");
                setThoughts((prev) => ({ ...prev, [answerId]: [...(prev[answerId] || []), text] }));
                setLiveThoughts((prev) => [...prev, text]);
              } else if (ev.type === "answer") {
                rag = ev.data as RAGResponse;
            } else if (ev.type === "error") {
              throw new Error(ev.message);
            }
          }
        }
        if (!rag) throw new Error(lang === "zh" ? "Agent 未返回答案" : "The agent returned no answer");
        // 右栏「需求识别」：用本轮 Agent 真实识别结果刷新（用户手改过的条目保留）
        if (Array.isArray(rag.requirements_detail)) {
          applyAgentRequirements(rag.requirements_detail);
        }
        addMessage({
          id: answerId,
          role: "assistant",
          text: rag.answer,
          time: nowTime(),
          rich: true,
          billing: rag.meta?.cost && rag.meta?.usage ? { usage: rag.meta.usage, cost: rag.meta.cost } : undefined,
          figures: rag.figures?.length ? rag.figures : undefined,
        });
        if (rag.retrieved?.length) {
          setSources((s) => ({ ...s, [answerId]: rag.retrieved.map((r) => `${r.document.filename} · ${r.chunk.locator}`) }));
        }
        if (rag.meta?.agent) setAgentMeta((m) => ({ ...m, [answerId]: rag!.meta.agent! }));
        setStatus(rag.meta?.status === "error" ? "error" : "done");
        setStreaming(false);
        return;
      } catch (e) {
        // 主动中止（切后台超时/关页）：界面已由 visibilitychange 逻辑提示，这里不再报错
        if ((e as Error).name === "AbortError") {
          setStreaming(false);
          return;
        }
        // 不再回退到规则引擎冒充文档回答：明确告知知识库链路失败，可重试
        const detail = (e as Error).message || (lang === "zh" ? "未知错误" : "Unknown error");
        addMessage({
          id: `a-${stamp}`,
          role: "assistant",
          text: lang === "zh"
            ? `知识库问答服务连接失败（${detail}）。请点击重试；本平台不会用规则结果冒充文档依据。`
            : `Knowledge base service unreachable (${detail}). Please retry — rule-based results are never presented as documentary evidence.`,
          time: nowTime(),
        });
        setStatus("error");
        setStreaming(false);
      } finally {
        if (inFlight.current === ctrl) inFlight.current = null;
      }
    })();
  }

  /** 错误恢复：重试上一次请求，保持会话上下文 */
  function retry() {
    if (lastRequest) submit(lastRequest);
  }

  function answerClarify(value: string, label: string) {
    if (!clarification) return;
    addMessage({
      id: `c-${Date.now()}`,
      role: "user",
      text: `${clarification.question.zh} → ${label}`,
      time: nowTime(),
    });
    const updated = applyClarificationAnswer(value, label, requirements);
    setRequirements(updated);
    setClarification(null);
    addMessage({
      id: `ca-${Date.now()}`,
      role: "assistant",
      text: mode === "engineer"
        ? lang === "zh"
          ? `已确认安装环境为「${label}」。防护等级要求状态更新为 mandatory；匹配卡按该环境重新核对，未验证项仍显式保留。`
          : `Installation environment set to "${label}". Ingress protection updated to mandatory; cards re-checked, unverified items remain explicit.`
        : lang === "zh"
        ? `已记录：${label}。这有助于确认环境与防护等级要求，我会据此给出更合适的建议。`
        : `Recorded: ${label}. This helps confirm environment and ingress protection needs.`,
      time: nowTime(),
    });
  }

  return (
    <main className={`center ${started ? "chat-started" : "chat-welcome"}`}>
      <div className="chat-scroll" ref={scrollRef}>
        {messages.map((m: Message) => (
          <div className={`msg ${m.role}`} key={m.id}>
            <div className="msg-avatar">{m.role === "assistant" ? "M" : (lang === "zh" ? "我" : "Me")}</div>
            <div className="msg-body">
              {m.rich && thoughts[m.id]?.length ? <AgentTrace thoughts={thoughts[m.id]} /> : null}
              <div
                className={`msg-bubble ${m.rich ? "rag-answer" : ""}`}
                {...(m.rich ? { dangerouslySetInnerHTML: { __html: renderAnswer(m.text, { cites: mode === "engineer" }) } } : { children: m.text })}
              />
              {/* 出处清单只在工程师模式展示：客户模式下一律不出现引用来源 */}
              {mode === "engineer" && m.rich && sources[m.id]?.length ? (
                <div className="rag-sources">
                  <span className="rag-sources-label">{t(UI.sourceCol, lang)}</span>
                  {sources[m.id].map((s, i) => <span className="rag-source" key={i}>[{i + 1}] {s}</span>)}
                </div>
              ) : null}
              {m.figures?.length ? <FigureGallery figures={m.figures} mode={mode} lang={lang} /> : null}
              {m.billing ? <CostBadge usage={m.billing.usage} cost={m.billing.cost} /> : null}
              <div className="msg-time">{m.time}</div>
            </div>
          </div>
        ))}

        {streaming && (
          <div className="msg assistant">
            <div className="msg-avatar">M</div>
            <div className="msg-body">
              {liveThoughts.length ? (
                <div className="agent-trace is-live" role="status" aria-live="polite">
                  <div className="agent-trace-head">
                    <b>{t(UI.thinkingNow, lang)}</b>
                    <span className="agent-trace-running">{t(UI.thinkingAnalyzing, lang)}<span className="agent-dots">···</span></span>
                  </div>
                  <div className="agent-thought-prose">
                    {liveThoughts.map((p, i) => <p key={i}>{p}</p>)}
                  </div>
                </div>
              ) : (
                <div className="msg-bubble thinking-bubble" role="status" aria-live="polite">
                  <span className="thinking-spinner" />
                  <span>{t(UI.streaming, lang)}</span>
                </div>
              )}
            </div>
          </div>
        )}

        {status === "loading" && !streaming && (
          <div className="state-card loading" role="status" aria-live="polite">
            <div className="state-spinner" />
            <div className="state-title">{t(UI.statusLoading, lang)}</div>
          </div>
        )}

        {status === "empty" && !streaming && (
          <div className="state-card empty" role="status" aria-live="polite">
            <div className="state-title">{t(UI.statusEmptyTitle, lang)}</div>
            <div className="state-body">{t(UI.statusEmptyBody, lang)}</div>
          </div>
        )}

        {status === "error" && !streaming && (
          <div className="state-card error" role="alert" aria-live="assertive">
            <div className="state-title">{t(UI.statusErrorTitle, lang)}</div>
            <div className="state-body">{t(UI.statusErrorBody, lang)}</div>
            <button className="state-retry" onClick={retry}>↻ {t(UI.retry, lang)}</button>
          </div>
        )}

        {clarification && (
          <div className="clarify-card">
            <div className="clarify-head">{t(UI.clarification, lang)}</div>
            <div style={{ fontSize: 13, marginBottom: 10 }}>{t(clarification.question, lang)}</div>
            <div className="clarify-options">
              {clarification.options.map((o) => (
                <button
                  className="clarify-opt"
                  key={o.value}
                  onClick={() => answerClarify(o.value, t(o.label, lang))}
                >
                  <b>{t(o.label, lang)}</b>
                  <span>{t(o.meaning, lang)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {recommendations.length > 0 && (
          <div className="reco-section">
            <div className={`result-status ${status}`}>
              {status === "partial" ? (
                <>
                  <b>◐ {t(UI.statusPartialTitle, lang)}</b>
                  <span>{t(UI.statusPartialBody, lang)}</span>
                </>
              ) : (
                <>
                  <b>✓ {t(mode === "engineer" ? UI.statusDoneHint : UI.statusDoneCustomer, lang)}</b>
                </>
              )}
            </div>
            <div className="reco-section-title">
              {recommendations.some((p) => p.cardKind === "catalog")
                ? t(UI.modelParams, lang)
                : t(UI.recommendations, lang)}
              <span className="count">{recommendations.length}</span>
            </div>
            {mode === "engineer" && recommendations.some((p) => p.cardKind !== "catalog") && (
              <div className="advanced-filter">
                <div className="adv-title">{t(UI.advancedFilter, lang)}</div>
                <div className="adv-hint">{t(UI.advancedFilterHint, lang)}</div>
                <div className="adv-chips">
                  <span className="adv-chip">FOV ≥ 90°</span>
                  <span className="adv-chip">Ex db IIC T6 Gb</span>
                  <span className="adv-chip">DC24V</span>
                  <span className="adv-chip">IP66 / IP67</span>
                  <span className="adv-chip">RS485 / 0–20mA</span>
                </div>
              </div>
            )}
            {recommendations.map((p) => <ProductCard product={p} key={p.id} />)}
          </div>
        )}
      </div>

      <div className="composer-wrap">
        <div className="composer">
          {/* 一口窗口：输入区与操作区同框，发送在右下，模型配置紧挨它左边 */}
          <div
            className={"composer-box" + (dragOver ? " is-drop" : "")}
            onDragEnter={onDragEnter}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            {dragOver && (
              <div className="composer-drop" role="status" aria-live="polite">
                {lang === "zh"
                  ? "松开即可解析：PDF / Word / Excel / CSV / Markdown / TXT"
                  : "Drop to parse: PDF / Word / Excel / CSV / Markdown / TXT"}
              </div>
            )}
            {(attachments.length > 0 || uploading || fileErr) && (
              <div className="composer-files">
                {attachments.map((a) => (
                  <span
                    className="file-chip"
                    key={a.id}
                    title={`${a.name} · ${a.pages} ${lang === "zh" ? "页" : "pages"} · ${a.chars} ${
                      lang === "zh" ? "字" : "chars"
                    }${a.truncated ? (lang === "zh" ? "（内容过长已截断）" : " (truncated)") : ""}`}
                  >
                    <span className="file-chip-name">{a.name}</span>
                    <span className="file-chip-meta">
                      {a.chars >= 1000 ? `${(a.chars / 1000).toFixed(1)}k` : a.chars}
                      {lang === "zh" ? " 字" : ""}
                    </span>
                    <button
                      type="button"
                      className="file-chip-x"
                      onClick={() => setAttachments((list) => list.filter((x) => x.id !== a.id))}
                      aria-label={lang === "zh" ? "移除附件" : "Remove attachment"}
                    >
                      ×
                    </button>
                  </span>
                ))}
                {uploading && (
                  <span className="file-chip is-busy">{lang === "zh" ? "解析中…" : "Parsing…"}</span>
                )}
                {fileErr && <span className="file-chip is-bad">{fileErr}</span>}
              </div>
            )}
            <div className="composer-field">
              <textarea
                value={input}
                aria-label={t(UI.placeholder, lang)}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(input); }
                }}
              />
              {!input && <span className="composer-ph">{t(UI.placeholder, lang)}</span>}
            </div>
            <div className="composer-foot">
              <button
                type="button"
                className="attach-btn"
                onClick={() => fileRef.current?.click()}
                disabled={uploading || streaming}
                title={
                  lang === "zh"
                    ? "上传文件（PDF / Word / Excel / CSV / Markdown）· 也可直接拖放"
                    : "Attach a file (PDF / Word / Excel / CSV / Markdown) · drag & drop supported"
                }
                aria-label={lang === "zh" ? "上传文件" : "Attach a file"}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
                  <path d="M21.4 11.1 12.2 20.3a5.6 5.6 0 0 1-7.9-7.9l9.9-9.9a3.7 3.7 0 0 1 5.2 5.2l-9.8 9.8a1.9 1.9 0 0 1-2.6-2.6l8.9-8.9" />
                </svg>
              </button>
              <input
                ref={fileRef}
                type="file"
                multiple
                hidden
                accept=".pdf,.docx,.xlsx,.xls,.csv,.md,.markdown,.txt,.png,.jpg,.jpeg,.webp"
                onChange={(e) => pickFiles(e.target.files)}
              />
              {/* 检索范围：仅工程师模式显示，选某书架后本轮只在那个产品线里检索 */}
              {mode === "engineer" && (
                <button
                  type="button"
                  className={"model-chip scope-chip" + (scopeOpen ? " is-open" : "")}
                  data-panel-trigger="scope"
                  onClick={() => {
                    setScopeOpen((v) => !v);
                  }}
                  title={
                    lang === "zh"
                      ? "检索范围：只在选定的书架内查资料（仅工程师模式）"
                      : "Search scope: search inside one shelf only (engineer mode)"
                  }
                >
                  <span className="scope-chip-icon" aria-hidden="true">◱</span>
                  <b className="model-chip-name">{scope || (lang === "zh" ? "全部资料" : "All files")}</b>
                  <span className="model-chip-caret" aria-hidden="true">▾</span>
                </button>
              )}
              {/* 当前模型：只做展示，管理入口在左栏「LLM 管理」 */}
              <span
                className="model-chip is-static"
                title={lang === "zh" ? "当前模型（在左栏「LLM 管理」中切换）" : "Current model (switch in LLM management)"}
              >
                <span className="model-chip-dot" />
                <b className="model-chip-name">{modelInfo?.name || modelInfo?.model || "—"}</b>
              </span>
              <button className="send-btn" disabled={!input.trim() || streaming || uploading} onClick={() => submit(input)}>
                {t(UI.send, lang)}
              </button>
            </div>
            {scopeOpen && mode === "engineer" && (
              <div className="model-pop scope-pop" data-panel-trigger="scope" role="dialog" aria-label={lang === "zh" ? "检索范围" : "Search scope"}>
                <div className="model-pop-head">
                  <b>{lang === "zh" ? "检索范围" : "Search scope"}</b>
                </div>
                <div className="model-list">
                  <button className={"model-row" + (scope ? "" : " is-active")} onClick={() => pickScope("")}>
                    <span className="model-row-radio" aria-hidden="true" />
                    <div className="model-row-main">
                      <b className="model-row-name">{lang === "zh" ? "全部资料" : "All files"}</b>
                      <span className="model-row-key">
                        {lang === "zh" ? "不限定产品线（默认）" : "No product-line filter"}
                      </span>
                    </div>
                  </button>
                  {kbLines.map((l) => (
                    <button
                      key={l.zh}
                      className={"model-row" + (scope === l.zh ? " is-active" : "")}
                      onClick={() => pickScope(l.zh)}
                    >
                      <span className="model-row-radio" aria-hidden="true" />
                      <div className="model-row-main">
                        <b className="model-row-name">{lang === "zh" ? l.zh : l.en}</b>
                      </div>
                    </button>
                  ))}
                </div>
                <div className="scope-pop-note">
                  {lang === "zh"
                    ? "选定后，本轮及后续提问只在该书架内检索资料；范围内没有的内容会如实说明，不会用其他产品线顶替。"
                    : "Questions are searched inside the selected shelf only. Missing content is reported as-is, never filled in from other product lines."}
                </div>
              </div>
            )}
          </div>
        </div>
        {started && (
          <div className="composer-disclaimer">
            {lang === "zh"
              ? "AI 生成内容可能存在错误，重要信息请联系技术人员核实"
              : "AI-generated content may be inaccurate. Please verify critical information with technical staff."}
          </div>
        )}
      </div>
    </main>
  );
}

function nowTime() {
  return new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

/** 已完成思考：像人一样自然叙述的推理过程，工具细节不展示 */
function AgentTrace({ thoughts = [] }: { thoughts?: string[] }) {
  const lang = usePortalStore((s) => s.lang);
  const [open, setOpen] = useState(false);
  const paragraphs = thoughts.join("\n").trim().split(/\n+/).filter(Boolean);
  if (!paragraphs.length) return null;
  return (
    <div className="agent-trace">
      <button className="agent-trace-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <b>{t(UI.thinkingDone, lang)}</b>
        <span className="agent-trace-toggle">{open ? t(UI.collapse, lang) : t(UI.expand, lang)}</span>
      </button>
      {open && (
        <div className="agent-thought-prose">
          {paragraphs.map((p, i) => <p key={i}>{p}</p>)}
        </div>
      )}
    </div>
  );
}
