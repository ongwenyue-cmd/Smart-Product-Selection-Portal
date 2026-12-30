"use client";

import { create } from "zustand";
import type {
  Lang,
  Mode,
  Message,
  Requirement,
  ProductRecommendation,
  RequestState,
} from "./types";
import { HEAT_SEEDS } from "./mockData";
import type { AgentRequirementItem } from "./rag/types";

const HEAT_KEY = "portal_model_heat";
const loadHeat = (): Record<string, number> => {
  if (typeof window === "undefined") return { ...HEAT_SEEDS };
  try {
    const raw = window.localStorage.getItem(HEAT_KEY);
    if (raw) return { ...HEAT_SEEDS, ...JSON.parse(raw) };
  } catch {}
  return { ...HEAT_SEEDS };
};
const saveHeat = (h: Record<string, number>) => {
  try { window.localStorage.setItem(HEAT_KEY, JSON.stringify(h)); } catch {}
};

/** 会话记录：可逐条删除、可切回；消息随会话一起持久化 */
export interface SessionItem {
  id: string;
  title: { zh: string; en: string };
  /** 该会话的消息（最多保留最近 60 条，避免本地存储膨胀） */
  messages?: Message[];
  updatedAt?: number;
  /** 归属模式：客户 / 工程师各自独立，互不共享；旧数据无此字段，一律视为客户模式 */
  mode?: Mode;
}
/** 旧版本存在浏览器里的 key：仅用于上线首日一次性迁移到服务端 */
const LEGACY_SESSION_KEY = "portal_sessions";
const MAX_SESSION_MESSAGES = 60;
/** 落盘前瘦身：只留最近若干条，超长回答截断，避免撑爆 localStorage */
const slimMessages = (list: Message[]): Message[] =>
  list.slice(-MAX_SESSION_MESSAGES).map((m) =>
    m.text && m.text.length > 6000 ? { ...m, text: `${m.text.slice(0, 6000)}…` } : m
  );
const defaultSessions = (currentId: string, mode: Mode = "customer"): SessionItem[] => [
  { id: currentId, title: { zh: "新会话", en: "New session" }, messages: [], mode },
];
/** 会话归属模式：缺失字段的历史数据按客户模式处理 */
export const sessionMode = (s: SessionItem): Mode => (s.mode === "engineer" ? "engineer" : "customer");
/** 取某个模式下的会话（两种模式互不共享） */
export const sessionsOfMode = (list: SessionItem[], mode: Mode) =>
  list.filter((s) => sessionMode(s) === mode);
/* ---------------------------------------------------------------------------
   会话持久化：从「浏览器 localStorage」改为「服务端按账号存」
   换 IP / 换域名 / 换电脑 / 换浏览器，历史都跟着账号走，不再随源（origin）蒸发。
   --------------------------------------------------------------------------- */
const SESSION_API = "/api/sessions";

/* 当前会话：记在 sessionStorage（仅本标签页、刷新不丢、关标签页失效）。
   刷新页面时据此续上刚才那条会话；退出登录时清掉，保证重新登录一定是新会话。 */
const CURRENT_KEY = "portal_current_session";
const rememberCurrent = (id: string): void => {
  try { window.sessionStorage.setItem(CURRENT_KEY, id); } catch {}
};
const recallCurrent = (): string => {
  try { return window.sessionStorage.getItem(CURRENT_KEY) || ""; } catch { return ""; }
};
export const forgetCurrentSession = (): void => {
  try { window.sessionStorage.removeItem(CURRENT_KEY); } catch {}
};

const sessionOf = (sessions: SessionItem[], id: string) => sessions.find((x) => x.id === id);

/** 待写队列：同一会话只保留最后一次内容，800ms 合并提交，避免流式回答把服务器写爆 */
const pendingPush = new Map<string, SessionItem>();
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pushing = false;

async function flushPush(keepalive = false): Promise<void> {
  pushTimer = null;
  if (pushing) return;
  const items = Array.from(pendingPush.values());
  pendingPush.clear();
  if (!items.length) return;
  pushing = true;
  try {
    for (const item of items) {
      await fetch(SESSION_API, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(item),
        // 只在离开页面时用 keepalive；它受 64KB 限制，大会话带了会直接抛错
        ...(keepalive ? { keepalive: true } : {}),
      }).catch(() => {});
    }
  } finally {
    pushing = false;
    if (pendingPush.size) pushTimer = setTimeout(() => void flushPush(), 300);
  }
}

/** 排一次落盘（消息更新会被高频调用，必须合并） */
function schedulePush(item?: SessionItem): void {
  // messages === undefined 表示「这份会话的正文还没拉下来」，此时写上去会把服务器上的历史清空
  if (!item || item.messages === undefined) return;
  // 空白会话不入库：登录/刷新会生成一条空会话，存上去左栏就会堆一串「新会话」
  if (!item.messages.length) return;
  pendingPush.set(item.id, { ...item, messages: slimMessages(item.messages) });
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => void flushPush(), 800);
}

/** 页面隐藏/关闭前把队列立刻发出去，最后一条回答才不会留在内存里丢掉 */
function flushPushNow(): void {
  if (pushTimer) clearTimeout(pushTimer);
  void flushPush(true);
}

/** 把某条会话排进写队列 */
function persist(sessions: SessionItem[], id: string): void {
  schedulePush(sessionOf(sessions, id));
}

function deleteSessionRemote(id: string): void {
  void fetch(`${SESSION_API}?id=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
}

function deleteAllRemote(mode: Mode): void {
  void fetch(`${SESSION_API}?all=1&mode=${mode}`, { method: "DELETE" }).catch(() => {});
}

/** 列表接口只给最近几条带正文，其余按需单拉 */
async function pullMessages(id: string): Promise<void> {
  try {
    const res = await fetch(`${SESSION_API}?id=${encodeURIComponent(id)}`, { cache: "no-store" });
    const j = (await res.json()) as { ok?: boolean; session?: SessionItem };
    if (!j?.ok || !j.session) return;
    const messages = j.session.messages || [];
    usePortalStore.setState((prev) => ({
      sessions: prev.sessions.map((x) => (x.id === id ? { ...x, messages } : x)),
      // 只有当用户还没往空会话里输入时才回填，避免覆盖正在进行的对话
      messages: prev.sessionId === id && prev.messages.length === 0 ? messages : prev.messages,
    }));
  } catch {
    /* 拉正文失败不影响已展示的列表 */
  }
}

/** 读旧版浏览器记录（仅迁移用，不删键；上传成功后再清） */
function legacySessions(): SessionItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(LEGACY_SESSION_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return (list as SessionItem[]).filter((x) => x && x.id && x.id !== "demo-flame");
  } catch {
    return [];
  }
}

function clearLegacySessions(): void {
  try { window.localStorage.removeItem(LEGACY_SESSION_KEY); } catch {}
}

interface PortalState {
  lang: Lang;
  mode: Mode;
  sessionId: string;
  messages: Message[];
  requirements: Requirement[];
  recommendations: ProductRecommendation[];
  comparedIds: string[];
  streaming: boolean;
  /** 请求结果状态（Expert §10 四态） */
  status: RequestState;
  setStatus: (s: RequestState) => void;
  /** 型号生成工具面板：null 时显示对话工作区 */
  toolPanel: { category: string; series?: string; label: string; variant?: string; nodeId?: string } | null;
  openTool: (category: string, series: string | undefined, label: string, variant?: string, nodeId?: string) => void;
  closeTool: () => void;
  /** 工具生成的型号回传对话 */
  receiveToolModel: (model: string, category: string, series: string, selections: string[]) => void;
  setLang: (l: Lang) => void;
  setMode: (m: Mode) => void;
  /** 登录后进入默认模式并直接开一条空白会话：不继承该模式下的历史会话 */
  beginAfterLogin: (m: Mode) => void;
  addMessage: (m: Message) => void;
  setRequirements: (r: Requirement[]) => void;
  updateRequirement: (id: string, patch: Partial<Requirement>) => void;
  /** Agent 本轮识别出的需求：合并进右栏（用户手工改过的条目不覆盖） */
  applyAgentRequirements: (items: AgentRequirementItem[]) => void;
  setRecommendations: (r: ProductRecommendation[]) => void;
  toggleCompare: (id: string) => void;
  clearCompare: () => void;
  setStreaming: (b: boolean) => void;
  /** 从左侧目录点选型号，带入对话上下文并载入推荐 */
  pickFromCatalog: (model: string, family: string) => void;
  /** 选型工具生成型号后「查看型号参数」：关闭工具面板，回到对话展示该型号参数卡 */
  showModelCard: (
    model: string,
    familyLabel: string,
    opts?: {
      category?: string;
      detail?: Array<{ group: string; items: Array<{ code?: string; text: string }> }>;
    }
  ) => void;
  /** 型号热度（点击/选型累计，用于热门产品动态排名） */
  modelHeat: Record<string, number>;
  bumpHeat: (model: string) => void;
  /** 客户端挂载后从 localStorage 恢复，避免服务端/首帧不一致导致 hydration 报错 */
  hydrate: () => void;
  /** 会话记录列表（可删除、可切换，本地持久化） */
  sessions: SessionItem[];
  removeSession: (id: string) => void;
  /** 批量删除选中的会话（多选后一次删掉） */
  removeSessions: (ids: string[]) => void;
  /** 重命名会话：中英文共用同一段文本，空标题忽略 */
  renameSession: (id: string, title: string) => void;
  createSession: () => void;
  deleteAllSessions: () => void;
  /** 点历史会话切回该会话（恢复其消息） */
  switchSession: (id: string) => void;
}

const now = () =>
  new Date().toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
const newSessionId = () => `SESSION-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
/** 空会话的占位标题：收到首轮输入后会被输入内容替换 */
const currentSessionTitle = { zh: "新会话", en: "New session" };

const PLACEHOLDER_TITLES = new Set([
  currentSessionTitle.zh,
  currentSessionTitle.en,
  "当前会话",
  "Current session",
]);

/** 用首轮输入生成标题：压平空白、过长截断，中英文共用同一段文本 */
const titleFromText = (text: string) => {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (!clean) return currentSessionTitle;
  const max = 18;
  const short = clean.length > max ? `${clean.slice(0, max)}…` : clean;
  return { zh: short, en: short };
};

/**
 * 判断会话内容是否真的变了：末条消息相同即视为没变化。
 * 比较前 200 字（落盘时会截断到 6000 字，长答案不能整段比对，否则每次切换都误判为「有新内容」）。
 */
const sameMessages = (a?: Message[], b?: Message[]) => {
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  const x = a[a.length - 1];
  const y = b[b.length - 1];
  return x.id === y.id && (x.text || "").slice(0, 200) === (y.text || "").slice(0, 200);
};

/** 空白占位会话：还没产生任何消息、标题仍是「新会话」——同一模式下最多只留一条 */
export const isBlankSession = (s: SessionItem, mode?: Mode): boolean =>
  (!mode || sessionMode(s) === mode) &&
  !(s.messages || []).length &&
  (!s.title || !s.title.zh || PLACEHOLDER_TITLES.has(s.title.zh));

/** 去掉多余的空白会话，只保留 keepId 那一条（同模式的其它空白一律清理） */
const dedupeBlank = (list: SessionItem[], keepId: string, mode: Mode): SessionItem[] =>
  list.filter((x) => x.id === keepId || !isBlankSession(x, mode));

/** 记录首轮输入：会话不在列表里就补一条；还叫「新会话」就用输入命名；已有标题不覆盖 */
const touchSession = (
  sessions: SessionItem[],
  sessionId: string,
  text: string,
  messages?: Message[],
  mode: Mode = "customer"
): SessionItem[] => {
  const idx = sessions.findIndex((x) => x.id === sessionId);
  const next = sessions.slice();
  if (idx < 0) {
    next.unshift({
      id: sessionId,
      title: titleFromText(text),
      messages: messages ? slimMessages(messages) : [],
      updatedAt: Date.now(),
      mode,
    });
    return next;
  }
  const cur = sessions[idx].title;
  const placeholder = !cur || !cur.zh || PLACEHOLDER_TITLES.has(cur.zh);
  const nextTitle = titleFromText(text);
  const gotTitle = placeholder && nextTitle.zh !== currentSessionTitle.zh;
  const contentChanged = messages !== undefined && !sameMessages(messages, sessions[idx].messages);
  // 只是切走/切换会话、内容没变时原样返回：不改 updatedAt，列表顺序与「今天/昨天」分组才不会乱跳
  if (!gotTitle && !contentChanged) return sessions;
  next[idx] = {
    ...next[idx],
    title: gotTitle ? nextTitle : next[idx].title,
    ...(contentChanged && messages ? { messages: slimMessages(messages) } : {}),
    updatedAt: Date.now(),
  };
  return next;
};

// 固定初始 sessionId：服务端与客户端首帧必须一致，否则 hydration 失败。
// 新建会话时才用 Date.now() 生成随机 id。
const initialSessionId = "SESSION-CURRENT";

// 型号参数卡的请求序号：连续点选不同型号时，只让最后一次请求落库，避免旧响应覆盖新卡片
let cardSeq = 0;

export const usePortalStore = create<PortalState>((set, get) => {
/** 按型号取真实参数卡：热门产品、目录点选、选型工具回传共用同一条链路 */
const loadModelCard = (model: string, fallback?: ProductRecommendation) => {
  const seq = ++cardSeq;
  fetch(`/api/model-card?model=${encodeURIComponent(model)}`, {
    headers: { "x-ui-lang": get().lang },
  })
    .then((r) => r.json())
    .then((d) => {
      if (seq !== cardSeq) return;
      if (d?.found && d.card) {
        set({ recommendations: [d.card as ProductRecommendation] });
        return;
      }
      // 结构化参数表/价格表都没有：用工具回传的配置清单兜底（只还原选择，不编参数）
      if (fallback) {
        set({ recommendations: [fallback] });
        return;
      }
      // 参数表与价格表都没有这个型号：如实告知，不拼一张假卡片
      const zh = get().lang === "zh";
      set((s) => ({
        messages: [
          ...s.messages,
          {
            id: `a-cardmiss-${Date.now()}`,
            role: "assistant" as const,
            text: zh
              ? `该型号（${model}）的详细参数尚未纳入结构化参数表，也暂未在现行价格表中检索到。可以直接问我这个型号的具体参数或价格，我会按知识库文档继续查。`
              : `Detailed parameters for ${model} are not yet in the structured table or the current price list. Ask me directly and I will search the knowledge base documents.`,
            time: now(),
          },
        ],
      }));
    })
    .catch(() => {});
};

return {
  lang: "zh",
  mode: "customer",
  sessionId: initialSessionId,
  messages: [],
  // 首帧始终使用确定性默认值；localStorage 在挂载后由 hydrate() 恢复
  sessions: defaultSessions(initialSessionId),
  requirements: [],
  recommendations: [],
  comparedIds: [],
  streaming: false,
  status: "idle",
  modelHeat: { ...HEAT_SEEDS },
  hydrate: () => {
    void (async () => {
      let remote: SessionItem[] = [];
      try {
        const res = await fetch(SESSION_API, { cache: "no-store" });
        const j = (await res.json()) as { ok?: boolean; sessions?: SessionItem[] };
        if (j?.ok && Array.isArray(j.sessions)) remote = j.sessions;
      } catch {
        /* 未登录/断网时拿不到，界面先按空白会话起步 */
      }
      // 上线首日：服务端还空、浏览器里有旧记录 → 一次性迁上去
      if (!remote.length) {
        const legacy = legacySessions();
        if (legacy.length) {
          remote = legacy;
          void fetch(SESSION_API, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ bulk: legacy }),
          })
            .then((r) => { if (r.ok) clearLegacySessions(); })
            .catch(() => {});
        }
      }
      // 重新读一次状态：hydrate 是异步的，等结果回来时登录默认模式可能已经切换过了
      const st = get();
      // ① 刷新页面：本标签页记着刚才那条会话 → 原样续上（不会再多出一条空会话）
      const resumedId = recallCurrent();
      const resumed = resumedId
        ? remote.find((x) => x.id === resumedId && sessionMode(x) === st.mode)
        : undefined;
      if (resumed) {
        set({
          // 服务端早期版本可能存过空会话，续上时一并清掉多余的
          sessions: dedupeBlank(remote, resumed.id, st.mode),
          sessionId: resumed.id,
          messages: resumed.messages || [],
          requirements: [],
          recommendations: [],
          comparedIds: [],
          status: "idle",
          streaming: false,
          toolPanel: null,
          modelHeat: loadHeat(),
        });
        // 列表只给最近几条带正文，续上的这条没带上就单独拉
        if (!resumed.messages) void pullMessages(resumed.id);
        return;
      }
      // ② 登录 / 关掉标签页后重开：一律从空白会话起步，历史只留在左栏，不自动接续
      const blankNow = st.sessions.find(
        (x) => x.id === st.sessionId && !(x.messages || []).length && sessionMode(x) === st.mode
      );
      const fresh: SessionItem = blankNow || {
        id: newSessionId(),
        title: currentSessionTitle,
        messages: [],
        updatedAt: Date.now(),
        mode: st.mode,
      };
      set({
        sessions: [fresh, ...remote.filter((x) => x.id !== fresh.id && !isBlankSession(x, st.mode))],
        sessionId: fresh.id,
        messages: [],
        requirements: [],
        recommendations: [],
        comparedIds: [],
        status: "idle",
        streaming: false,
        toolPanel: null,
        modelHeat: loadHeat(),
      });
      rememberCurrent(fresh.id);
    })();
  },
  bumpHeat: (model) => {
    const s = get();
    // 工程师模式无痕：热门点击不落本地记录
    if (s.mode === "engineer") return;
    const next = { ...s.modelHeat, [model]: (s.modelHeat[model] || 0) + 1 };
    saveHeat(next);
    set({ modelHeat: next });
  },
  removeSession: (id) => {
    const s = get();
    const next = s.sessions.filter((x) => x.id !== id);
    deleteSessionRemote(id);
    // 删除的是当前会话：新建空白会话并重置对话上下文（沿用当前模式）
    if (id === s.sessionId) {
      const sid = newSessionId();
      // 新空白会话只补一条：别的空白会话一并清掉
      const withNew = [
        { id: sid, title: currentSessionTitle, messages: [], updatedAt: Date.now(), mode: s.mode },
        ...next.filter((x) => !isBlankSession(x, s.mode)),
      ];
      set({
        sessions: withNew,
        sessionId: sid,
        messages: [],
        requirements: [],
        recommendations: [],
        comparedIds: [],
        status: "idle",
        streaming: false,
        toolPanel: null,
      });
    } else {
      set({ sessions: next });
    }
  },
  removeSessions: (ids) => {
    const s = get();
    const drop = new Set(ids);
    if (!drop.size) return;
    drop.forEach(deleteSessionRemote);
    const next = s.sessions.filter((x) => !drop.has(x.id));
    // 删掉的不是当前会话：列表更新即可，对话区保持不动
    if (!drop.has(s.sessionId)) {
      set({ sessions: next });
      return;
    }
    // 当前会话被删：补一条空白会话并清空对话区（空白会话全局只留一条）
    const sid = newSessionId();
    set({
      sessions: [
        { id: sid, title: currentSessionTitle, messages: [], updatedAt: Date.now(), mode: s.mode },
        ...next.filter((x) => !isBlankSession(x, s.mode)),
      ],
      sessionId: sid,
      messages: [],
      requirements: [],
      recommendations: [],
      comparedIds: [],
      status: "idle",
      streaming: false,
      toolPanel: null,
    });
  },
  renameSession: (id, title) => {
    const s = get();
    const clean = (title || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    const next = s.sessions.map((x) => (x.id === id ? { ...x, title: { zh: clean, en: clean } } : x));
    set({ sessions: next });
    const item = sessionOf(next, id);
    if (!item) return;
    // 只推元数据：这条会话的正文可能还没拉下来（messages undefined），不能覆盖，也不能依赖 persist 的「空消息不写」
    void fetch(SESSION_API, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: item.id,
        title: item.title,
        updatedAt: Date.now(),
        mode: sessionMode(item),
        ...(item.messages ? { messages: item.messages } : {}),
      }),
    }).catch(() => {});
  },
  createSession: () => {
    const s = get();
    // 新建前把当前会话内容落盘，之后还能点回来
    const saved = touchSession(s.sessions, s.sessionId, "", s.messages, s.mode);
    // 当前已经是空白会话：不新建，原地停在这条上（连点「新建」不会再堆一串「新会话」）
    const cur = sessionOf(saved, s.sessionId);
    if (cur && isBlankSession(cur, s.mode)) {
      set({
        sessions: dedupeBlank(saved, cur.id, s.mode),
        sessionId: cur.id,
        messages: [],
        requirements: [],
        recommendations: [],
        comparedIds: [],
        status: "idle",
        streaming: false,
        toolPanel: null,
      });
      return;
    }
    persist(saved, s.sessionId);
    const sid = newSessionId();
    // 新建时顺手清掉历史版本连点留下的多条空白会话
    const withNew = [
      { id: sid, title: currentSessionTitle, messages: [], updatedAt: Date.now(), mode: s.mode },
      ...saved.filter((x) => !isBlankSession(x, s.mode)),
    ];
    set({
      sessions: withNew,
      sessionId: sid,
      messages: [],
      requirements: [],
      recommendations: [],
      comparedIds: [],
      status: "idle",
      streaming: false,
      toolPanel: null,
    });
  },
  switchSession: (id) => {
    const s = get();
    if (!id || id === s.sessionId) return;
    const target = s.sessions.find((x) => x.id === id);
    if (!target) return;
    // 切走前先保存当前会话内容
    const saved = touchSession(s.sessions, s.sessionId, "", s.messages, s.mode);
    persist(saved, s.sessionId);
    set({
      sessions: saved,
      sessionId: id,
      // 会话自带归属模式，切换时以该会话为准，避免串到另一种模式
      mode: sessionMode(target),
      messages: target.messages || [],
      requirements: [],
      recommendations: [],
      comparedIds: [],
      status: "idle",
      streaming: false,
      toolPanel: null,
    });
    // 这条会话的正文没随列表下发，切进来时按需拉
    if (!target.messages) void pullMessages(id);
  },
  deleteAllSessions: () => {
    const s = get();
    // 只清空当前模式下的会话，另一模式的记录保持不动
    const keep = s.sessions.filter((x) => sessionMode(x) !== s.mode);
    const sid = newSessionId();
    const withNew = [{ id: sid, title: currentSessionTitle, messages: [], updatedAt: Date.now(), mode: s.mode }, ...keep];
    deleteAllRemote(s.mode);
    set({
      sessions: withNew,
      sessionId: sid,
      messages: [],
      requirements: [],
      recommendations: [],
      comparedIds: [],
      status: "idle",
      streaming: false,
      toolPanel: null,
    });
  },
  setStatus: (status) => set({ status }),
  toolPanel: null,
  openTool: (category, series, label, variant, nodeId) => set({ toolPanel: { category, series, label, variant, nodeId } }),
  closeTool: () => set({ toolPanel: null }),
  receiveToolModel: (model, category, series, selections) => {
    const stamp = Date.now();
    const summary = selections.length > 0 ? selections.join("、") : "（未记录配置项）";
    // 热度埋点：生成型号计入热门；工程师模式无痕，不记录
    const engineer = get().mode === "engineer";
    const heat = engineer
      ? get().modelHeat
      : { ...get().modelHeat, [model]: (get().modelHeat[model] || 0) + 1 };
    if (!engineer) saveHeat(heat);
    set((s) => ({
      toolPanel: null,
      status: "done",
      modelHeat: heat,
      sessions: touchSession(
        s.sessions,
        s.sessionId,
        `使用型号生成工具：${category}${series ? ` / ${series}` : ""} ${model}`.trim(),
        undefined,
        s.mode
      ),
      messages: [
        ...s.messages,
        {
          id: `u-tool-${stamp}`,
          role: "user" as const,
          text: `使用型号生成工具：${category}${series ? ` / ${series}` : ""}`,
          time: now(),
        },
        {
          id: `a-tool-${stamp + 1}`,
          role: "assistant" as const,
          text: `已生成型号 ${model}（配置：${summary}）。该型号由受控选型规则生成，配置明细请在工具中导出核对；如需技术参数，请切换回对话让我检索。`,
          time: now(),
        },
      ],
    }));
  },
  setLang: (lang) => set({ lang }),
  /** 登录后：进默认模式 + 开一条空白会话，不落到任何历史会话上 */
  beginAfterLogin: (mode) =>
    set(() => {
      const blank: SessionItem = {
        id: newSessionId(),
        title: currentSessionTitle,
        messages: [],
        updatedAt: Date.now(),
        mode,
      };
      // 列表清空到只剩这条空白：历史由随后的 hydrate 从服务端拉回，
      // 顺带避免上一个账号的会话残留在本账号的左栏里。
      return {
        mode,
        sessions: [blank],
        sessionId: blank.id,
        messages: [],
        requirements: [],
        recommendations: [],
        comparedIds: [],
        status: "idle",
        streaming: false,
        toolPanel: null,
      };
    }),
  /** 切换模式：两种模式的会话相互独立，切换时一并切到对应模式自己的会话 */
  setMode: (mode) => {
    const s = get();
    if (s.mode === mode) return;
    // 先落盘当前会话，避免切模式丢内容
    const saved = touchSession(s.sessions, s.sessionId, "", s.messages, s.mode);
    persist(saved, s.sessionId);
    const target = sessionsOfMode(saved, mode)
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
    if (target) {
      set({
        mode,
        sessions: saved,
        sessionId: target.id,
        messages: target.messages || [],
        requirements: [],
        recommendations: [],
        comparedIds: [],
        status: "idle",
        streaming: false,
        toolPanel: null,
      });
      // 该模式最近一条会话的正文若没随列表下发，切过去时补拉
      if (!target.messages) void pullMessages(target.id);
      return;
    }
    // 该模式还没有任何会话：新建一条空白会话
    const sid = newSessionId();
    const withNew = [{ id: sid, title: currentSessionTitle, messages: [], updatedAt: Date.now(), mode }, ...saved];
    set({
      mode,
      sessions: withNew,
      sessionId: sid,
      messages: [],
      requirements: [],
      recommendations: [],
      comparedIds: [],
      status: "idle",
      streaming: false,
      toolPanel: null,
    });
  },
  addMessage: (m) => set((s) => ({
    messages: [...s.messages, m],
    // 首轮用户输入即会话标题；列表里没有当前会话时一并补上
    sessions: m.role === "user" ? touchSession(s.sessions, s.sessionId, m.text, [...s.messages, m], s.mode) : s.sessions,
  })),
  setRequirements: (requirements) => set({ requirements }),
  updateRequirement: (id, patch) =>
    set((s) => ({
      requirements: s.requirements.map((r) =>
        r.id === id ? { ...r, ...patch, edited: true } : r
      ),
    })),
  applyAgentRequirements: (items) => {
    // 去噪：LLM 常把「备注：无」「其他：未提及」一类占位行也写进来，这些不该占面板版面
    const NOISE_LABEL =
      /^(?:备注|备注信息|其他|其它|说明|补充说明|摘要|无|暂无|summary|note|notes|other|others|remark)$/i;
    const NOISE_VALUE =
      /^(?:未提及|未提供|未指定|未明确|未说明|待确认|待定|待补充|待明确|不详|未知|暂无|无|n\/?a|na|none|null|tbd|unknown|—+|-{1,3})$/i;
    const tidy = (s: string) =>
      (s || "")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[：:、，,；;\-\s]+/, "")
        .replace(/[：:、，,；;\s]+$/, "");

    // 用户在面板里改过的条目按「分类+名称」保留，其余用本轮识别结果刷新
    const manual = new Map(
      get().requirements.filter((r) => r.edited).map((r) => [`${r.category}|${r.label.zh}`, r])
    );

    const cleaned: Array<{ category: Requirement["category"]; label: string; value: string; state: Requirement["state"]; quote?: string }> = [];
    const seen = new Set<string>();
    for (const it of items) {
      const label = tidy(it.label);
      if (!label || NOISE_LABEL.test(label)) continue;
      const key = `${it.category}|${label}`;
      if (seen.has(key)) continue;
      let value = tidy(it.value);
      // 占位值是「没内容」，不是「有值」：清空交给面板显示为待补充
      if (NOISE_VALUE.test(value)) value = "";
      // 标了必须满足却没有任何取值，属于自相矛盾的行，直接丢弃
      if (!value && it.state !== "unknown" && !manual.has(key)) continue;
      seen.add(key);
      cleaned.push({ category: it.category, label, value, state: it.state, quote: it.quote ? tidy(it.quote) : undefined });
    }

    const next: Requirement[] = cleaned.map((it, i) => {
      const base: Requirement = {
        id: `req-${it.category}-${i}`,
        label: { zh: it.label, en: it.label },
        value: it.value,
        state: it.state,
        category: it.category,
        ...(it.quote ? { rawExpression: it.quote } : {}),
      };
      const kept = manual.get(`${it.category}|${it.label}`);
      return kept ? { ...base, value: kept.value, edited: true } : base;
    });
    // 用户改过但本轮没再识别到的条目也要留住，否则等于把用户的修正丢掉
    for (const [key, r] of manual) {
      if (!next.some((n) => `${n.category}|${n.label.zh}` === key)) next.push(r);
    }
    set({ requirements: next });
  },
  setRecommendations: (recommendations) => set({ recommendations }),
  toggleCompare: (id) =>
    set((s) => ({
      comparedIds: s.comparedIds.includes(id)
        ? s.comparedIds.filter((x) => x !== id)
        : [...s.comparedIds, id].slice(-3),
    })),
  clearCompare: () => set({ comparedIds: [] }),
  setStreaming: (streaming) => set({ streaming }),
  pickFromCatalog: (model, family) => {
    const isZh = get().lang === "zh";
    const stamp = Date.now();
    // 热度埋点：目录点选型号计入热门；工程师模式无痕，不记录
    const engineer = get().mode === "engineer";
    const heat = engineer
      ? get().modelHeat
      : { ...get().modelHeat, [model]: (get().modelHeat[model] || 0) + 1 };
    if (!engineer) saveHeat(heat);
    set((s) => {
      const hasProductReq = s.requirements.some((r) => r.id === "req-product-nav");
      const productValue = `${family} / ${model}`;
      return {
        modelHeat: heat,
        sessions: touchSession(s.sessions, s.sessionId, productValue, undefined, s.mode),
        messages: [
          ...s.messages,
          {
            id: `u-nav-${stamp}`,
            role: "user" as const,
            text: isZh ? `从产品目录选择：${productValue}` : `From catalog: ${productValue}`,
            time: now(),
          },
          {
            id: `a-nav-${stamp + 1}`,
            role: "assistant" as const,
            text: isZh
              ? `已载入 ${model} 的产品上下文。您可以继续补充应用场景、供电或通信要求，我会结合受控文档给出有依据的选型建议。`
              : `Loaded context for ${model}. You can continue with application, power or communication requirements for evidence-backed recommendations.`,
            time: now(),
          },
        ],
        requirements: hasProductReq
          ? s.requirements.map((r) =>
              r.id === "req-product-nav" ? { ...r, value: productValue } : r
            )
          : [
              {
                id: "req-product-nav",
                label: { zh: "识别产品", en: "Identified product" },
                value: productValue,
                state: "mandatory" as const,
                category: "product" as const,
              },
              ...s.requirements,
            ],
        recommendations: [],
      };
    });
    loadModelCard(model);
  },
  showModelCard: (model, familyLabel, opts) => {
    const isZh = get().lang === "zh";
    const stamp = Date.now();
    const engineer = get().mode === "engineer";
    const heat = engineer
      ? get().modelHeat
      : { ...get().modelHeat, [model]: (get().modelHeat[model] || 0) + 1 };
    if (!engineer) saveHeat(heat);
    // 工具里选了什么，就如实还原成配置清单；技术参数仍以参数表/说明书为准
    const detail = opts?.detail || [];
    const hint =
      opts?.category === "mmp" ? "motor"
      : opts?.category === "spd" ? "spd"
      : opts?.category === "barrier" ? "barrier"
      : opts?.category === "mse" ? "generic"
      : "generic";
    const fallback: ProductRecommendation | undefined = detail.length
      ? {
          id: `model-card-${model.toLowerCase()}`,
          product_name: model,
          category: { zh: familyLabel, en: familyLabel },
          modelCode: model,
          tagline: { zh: "选型配置清单", en: "Configuration summary" },
          match_status: "exact_match",
          imageHint: hint,
          cardKind: "catalog",
          matched_requirements: [
            { zh: "该型号由选型工具按你选择的配置生成", en: "Generated by the selector from your configuration" },
          ],
          unverified_requirements: [],
          compatibility: [],
          specifications: detail.map((d) => ({
            label: { zh: d.group, en: d.group },
            value: d.items.map((i) => i.text).join("；"),
          })),
          strengths: [],
          limitations: [
            {
              zh: "本卡还原的是工具内的配置选择；详细技术参数请按现行说明书核对。",
              en: "This card reflects your selector choices; verify technical parameters against the current manual.",
            },
          ],
          source_documents: [{ docName: "选型工具配置结果" }],
          next_action: "ask_engineer",
        }
      : undefined;
    set((s) => ({
      toolPanel: null,
      modelHeat: heat,
      recommendations: [],
      sessions: touchSession(s.sessions, s.sessionId, `${familyLabel} / ${model}`, undefined, s.mode),
      messages: [
        ...s.messages,
        {
          id: `u-card-${stamp}`,
          role: "user" as const,
          text: isZh ? `查看型号参数：${familyLabel} / ${model}` : `Model parameters: ${familyLabel} / ${model}`,
          time: now(),
        },
      ],
    }));
    loadModelCard(model, fallback);
  },
};
});

// 消息一变就写回当前会话（服务端按账号存），切回旧会话或刷新后仍能看到当时的对话
// 注意：这里只负责「落盘」，不改 updatedAt —— 切会话只是换了 messages 引用，
// 若在此处盖时间戳，被切到的会话就会被顶到「今天」第一行，顺序与日期分组全部乱掉。
usePortalStore.subscribe((s, prev) => {
  if (s.messages === prev.messages) return;
  const idx = s.sessions.findIndex((x) => x.id === s.sessionId);
  if (idx < 0) return;
  const cur = s.sessions[idx];
  const trimmed = slimMessages(s.messages);
  const next = s.sessions.slice();
  next[idx] = { ...cur, messages: trimmed };
  schedulePush(next[idx]);
  usePortalStore.setState({ sessions: next });
});

// 当前会话一旦变化就记到本标签页，刷新后才能续上同一条
usePortalStore.subscribe((s, prev) => {
  if (s.sessionId !== prev.sessionId) rememberCurrent(s.sessionId);
});

// 关闭/切走页面前把没发完的写入发出去（流式回答的最后一段最容易留在这里）
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPushNow);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPushNow();
  });
}
