"use client";

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { t, UI } from "@/lib/i18n";
import { isBlankSession, sessionsOfMode, usePortalStore, type SessionItem } from "@/lib/store";
import { CATALOG_TREE, inferFamily, type CatalogNode } from "@/lib/mockData";
import KnowledgePanel from "./KnowledgePanel";
import RolePanel from "./RolePanel";
import UserPanel from "./UserPanel";
import LlmBalance from "./LlmBalance";
import ModelPanel from "./ModelPanel";
import { canEdit, canEngineerMode, canSwitchModel, type UserRole } from "@/lib/admin/roles";

interface Props {
  role?: UserRole;
  open: boolean;
  /** 窄屏抽屉模式下点外部关闭 */
  onCloseNav?: () => void;
  /** 打开一级外链界面（料品编码查询） */
  onOpenExternal?: (page: { title: string; url: string }) => void;
  /** 打开价格查询（本地 HTML 程序） */
  onOpenLocalHtml?: () => void;
  /** 当前已打开的外链模块（料品编码查询 / 价格查询）：与知识库/角色/用户面板互斥，同时只允许一个模块打开 */
  activeModule?: "material" | "price" | null;
}

/** 料品编码查询入口（外部报表系统，可选）：在 .env.local 配 NEXT_PUBLIC_MATERIAL_CODE_URL 后启用；
 *  未配置时左栏不显示该模块 */
const MATERIAL_CODE_URL = process.env.NEXT_PUBLIC_MATERIAL_CODE_URL || "";

/** 会话时间分组：今天 / 昨天 / 7 天内 / 30 天内 / 更早（按更新时间倒序） */
const DAY = 86400000;
const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
type SessionGroup = { key: string; label: { zh: string; en: string }; items: SessionItem[] };
const groupSessions = (list: SessionItem[]): SessionGroup[] => {
  const today = startOfToday();
  const buckets: SessionGroup[] = [
    { key: "today", label: { zh: "今天", en: "Today" }, items: [] },
    { key: "yesterday", label: { zh: "昨天", en: "Yesterday" }, items: [] },
    { key: "week", label: { zh: "7 天内", en: "Last 7 days" }, items: [] },
    { key: "month", label: { zh: "30 天内", en: "Last 30 days" }, items: [] },
    { key: "older", label: { zh: "更早", en: "Earlier" }, items: [] },
  ];
  list
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .forEach((s) => {
      const at = s.updatedAt || 0;
      let idx = 4;
      if (at >= today) idx = 0;
      else if (at >= today - DAY) idx = 1;
      else if (at >= today - 6 * DAY) idx = 2;
      else if (at >= today - 29 * DAY) idx = 3;
      buckets[idx].items.push(s);
    });
  return buckets.filter((b) => b.items.length > 0);
};

export default function LeftNav({ role, open, onCloseNav, onOpenExternal, onOpenLocalHtml, activeModule = null }: Props) {
  const { lang, mode, sessions, sessionId, switchSession, removeSession, removeSessions, renameSession, createSession, pickFromCatalog, toolPanel, openTool, modelHeat, bumpHeat } = usePortalStore();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [activeModel, setActiveModel] = useState<string | null>(null);
  // 左侧编辑面板同时只允许打开一个，避免多个面板重叠遮挡
  const [panel, setPanel] = useState<"kb" | "role" | "users" | "llm" | null>(null);
  // 工程师模式的 6 个模块（料品编码 / 价格查询 / 知识库 / 角色 / 用户 / LLM 管理）同一时刻只能开一个：
  // 已有一个打开时，其余模块按钮直接禁用，点了不响应
  const openModule: "material" | "price" | "kb" | "role" | "users" | "llm" | null = panel ?? activeModule;
  const panelBlocked = (m: "kb" | "role" | "users" | "llm") => openModule !== null && openModule !== m;
  const externalBlocked = openModule !== null;
  const togglePanel = (next: "kb" | "role" | "users" | "llm") =>
    setPanel((current) => (current === next ? null : next));
  // 时间分组依赖当前时间：首帧先不分带标题，挂载后再分组，避免服务端与客户端渲染不一致
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // 会话行的「···」菜单：fixed 定位贴在按钮下方，避免被 .nav-section 的 overflow 裁掉
  const [menu, setMenu] = useState<{ id: string; top: number; right: number } | null>(null);
  // 多选：进入后点行切换勾选，底部出现「删除」按钮
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // 重命名：就地编辑当前会话的标题
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  useEffect(() => {
    if (!menu) return;
    // 菜单用「透明遮罩」承接外部点击，不再监听 document 的 mousedown：
    // 否则 mousedown 会先关掉菜单，随后的 click 落在已卸载的节点上，三个选项就都点不动
    const close = () => setMenu(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [menu]);

  const openMenu = (e: ReactMouseEvent<HTMLElement>, id: string) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const gap = 4;
    // 三项菜单的大致高度（触屏 item 更高）；下方放不下就向上翻，避免在手机竖屏/横屏里被挤出可视区
    const estH = window.matchMedia("(max-width: 980px)").matches ? 140 : 96;
    const belowTop = rect.bottom + gap;
    const aboveTop = rect.top - gap - estH;
    const fitsBelow = belowTop + estH <= window.innerHeight - 8;
    setMenu({
      id,
      top: fitsBelow ? belowTop : Math.max(8, aboveTop),
      right: Math.max(8, window.innerWidth - rect.right),
    });
  };
  const menuRef = useRef<HTMLDivElement | null>(null);
  // 用真实高度再兜一次底：极端小屏（横屏）里既放不下方也放不下上方时，夹在视口内
  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    if (!el) return;
    const maxTop = Math.max(8, window.innerHeight - el.offsetHeight - 8);
    if (menu.top > maxTop) setMenu((prev) => (prev ? { ...prev, top: maxTop } : prev));
  }, [menu]);
  const startRename = (id: string) => {
    const target = sessions.find((x) => x.id === id);
    setRenamingId(id);
    setRenameDraft(target ? t(target.title, lang) : "");
    setMenu(null);
  };
  const commitRename = () => {
    if (!renamingId) return;
    const clean = renameDraft.trim();
    if (clean) renameSession(renamingId, clean);
    setRenamingId(null);
    setRenameDraft("");
  };
  const exitMulti = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  const enterMulti = (id: string) => {
    setSelecting(true);
    setSelected(new Set([id]));
    setMenu(null);
  };
  const toggleSelect = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const bulkDelete = () => {
    const ids = Array.from(selected);
    if (!ids.length) return;
    removeSessions(ids);
    exitMulti();
  };

  // 会话按模式隔离：客户模式与工程师模式各看各的
  // 空白会话只显示当前这一条，历史上连点「新建」堆出的多条「新会话」不再列出
  const mySessions = sessionsOfMode(sessions, mode).filter(
    (x) => x.id === sessionId || !isBlankSession(x, mode)
  );
  const groups: SessionGroup[] = mounted
    ? groupSessions(mySessions)
    : [{ key: "all", label: { zh: "", en: "" }, items: mySessions }];

  // 这些模块只在工程师模式下可见；切回客户模式时同时关闭已打开的面板。
  // LLM 管理对二级权限也开放（只能切换，不能改配置），其余三个仍然只给一级权限。
  useEffect(() => {
    if (mode !== "engineer") { setPanel(null); return; }
    if (panel === "llm") { if (!canSwitchModel(role)) setPanel(null); return; }
    if (panel && !canEdit(role)) setPanel(null);
  }, [mode, role, panel]);

  // 窄屏抽屉：点抽屉外（对话区、空白处）即收起；桌面常驻，不受影响
  useEffect(() => {
    if (!open || !onCloseNav) return;
    if (!window.matchMedia("(max-width: 760px)").matches) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el) return;
      if (el.closest(".left-nav") || el.closest(".mobile-toggle")) return;
      // 「···」菜单挂在 body 上，点它或它的遮罩不算「点外部」，否则抽屉会被一起收起
      if (el.closest(".history-menu") || el.closest(".history-menu-scrim")) return;
      // 知识库/角色面板正在编辑时，点外部也不收起左侧抽屉，避免触发按钮消失
      if (panel) return;
      onCloseNav();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
    };
  }, [open, onCloseNav, panel]);

  // 动态热度排名：按累计次数降序取 Top3
  const hotModels = Object.entries(modelHeat)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([model]) => model);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const renderNode = (node: CatalogNode, depth: number) => {
    const isOpen = expanded.has(node.id);
    const hasChildren = !!node.children && node.children.length > 0;
    const pad = 12 + depth * 14;

    if (!hasChildren && node.tool) {
      // 同一 category+series 下可能有多个入口（多个系列共用 basic+series 时），
      // 优先用节点 id 精确判定，避免两个入口同时点亮；无 id 时退回三元组比较
      const active = toolPanel?.nodeId
        ? toolPanel.nodeId === node.id
        : toolPanel?.category === node.tool.category &&
          toolPanel?.series === node.tool.series &&
          (toolPanel?.variant || "") === (node.tool.variant || "");
      return (
        <button
          key={node.id}
          className={`nav-item nav-leaf nav-tool ${active ? "active" : ""}`}
          style={{ paddingLeft: pad }}
          onClick={() => { setActiveModel(null); openTool(node.tool!.category, node.tool!.series, t(node.label, lang), node.tool!.variant, node.id); }}
          title={t(node.label, lang)}
        >
          <span className="nav-leaf-label">{t(node.label, lang)}</span>
        </button>
      );
    }

    if (!hasChildren && node.model) {
      return (
        <button
          key={node.id}
          className={`nav-item nav-leaf ${activeModel === node.model ? "active" : ""}`}
          style={{ paddingLeft: pad }}
          onClick={() => {
            setActiveModel(node.model!);
            pickFromCatalog(node.model!, node.label[lang]);
          }}
          title={node.model}
        >
          <span className="nav-leaf-dot" />
          <span className="nav-leaf-label">{t(node.label, lang)}</span>
        </button>
      );
    }

    return (
      <div key={node.id}>
        <button
          className="nav-item nav-branch"
          style={{ paddingLeft: pad }}
          onClick={() => toggle(node.id)}
        >
          <span className={`nav-caret ${isOpen ? "open" : ""}`}>{isOpen ? "▾" : "▸"}</span>
          <span>{t(node.label, lang)}</span>
        </button>
        {isOpen && node.children && (
          <div className="nav-children">
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
    {panel === "kb" && canEdit(role) && <KnowledgePanel lang={lang} onClose={() => setPanel(null)} />}
    {panel === "role" && canEdit(role) && <RolePanel lang={lang} onClose={() => setPanel(null)} />}
    {panel === "users" && canEdit(role) && <UserPanel lang={lang} onClose={() => setPanel(null)} />}
    {panel === "llm" && canSwitchModel(role) && (
      <ModelPanel lang={lang} role={role} onClose={() => setPanel(null)} />
    )}
    <aside className={`left-nav ${open ? "open" : ""}`}>
      {/* 一级外链界面：仅工程师模式下可见（用户模式隐藏） */}
      {mode === "engineer" && (
        <>
          {MATERIAL_CODE_URL && (
            <div className="nav-section">
              <button
                className="nav-title nav-title-action"
                disabled={externalBlocked}
                title={externalBlocked ? (lang === "zh" ? "请先关闭已打开的模块" : "Close the open module first") : undefined}
                onClick={() => {
                  onOpenExternal?.({
                    title: lang === "zh" ? "料品编码查询" : "Material Code Search",
                    url: MATERIAL_CODE_URL,
                  });
                  onCloseNav?.();
                }}
              >
                {lang === "zh" ? "料品编码查询" : "Material Code Search"}
              </button>
            </div>
          )}
          <div className="nav-section">
            <button
              className="nav-title nav-title-action"
              disabled={externalBlocked}
              title={externalBlocked ? (lang === "zh" ? "请先关闭已打开的模块" : "Close the open module first") : undefined}
              onClick={() => {
                onOpenLocalHtml?.();
                onCloseNav?.();
              }}
            >
              {lang === "zh" ? "价格查询" : "Price Lookup"}
            </button>
          </div>
        </>
      )}
      {/* 产品分类只在客户模式提供；工程师模式专注知识库与角色设定 */}
      {mode !== "engineer" && (
        <div className="nav-section">
          <div className="nav-title">{t(UI.categories, lang)}</div>
          {CATALOG_TREE.map((node) => renderNode(node, 0))}
        </div>
      )}
      {mode === "engineer" && canEdit(role) && (
        <>
          <div className="nav-section" data-panel-trigger="kb">
            <button
              className="nav-title nav-title-action"
              disabled={panelBlocked("kb")}
              title={panelBlocked("kb") ? (lang === "zh" ? "请先关闭已打开的模块" : "Close the open module first") : undefined}
              onClick={() => togglePanel("kb")}
            >
              {lang === "zh" ? "知识库管理" : "Knowledge base"}
            </button>
          </div>
          <div className="nav-section" data-panel-trigger="role">
            <button
              className="nav-title nav-title-action"
              disabled={panelBlocked("role")}
              title={panelBlocked("role") ? (lang === "zh" ? "请先关闭已打开的模块" : "Close the open module first") : undefined}
              onClick={() => togglePanel("role")}
            >
              {lang === "zh" ? "角色设定" : "Role settings"}
            </button>
          </div>
          <div className="nav-section" data-panel-trigger="users">
            <button
              className="nav-title nav-title-action"
              disabled={panelBlocked("users")}
              title={panelBlocked("users") ? (lang === "zh" ? "请先关闭已打开的模块" : "Close the open module first") : undefined}
              onClick={() => togglePanel("users")}
            >
              {lang === "zh" ? "用户管理" : "User management"}
            </button>
          </div>
        </>
      )}
      {/* LLM 管理：一级权限可增删改，二级权限只能查看与切换 */}
      {mode === "engineer" && canSwitchModel(role) && (
        <div className="nav-section" data-panel-trigger="llm">
          <button
            className="nav-title nav-title-action"
            disabled={panelBlocked("llm")}
            title={panelBlocked("llm") ? (lang === "zh" ? "请先关闭已打开的模块" : "Close the open module first") : undefined}
            onClick={() => togglePanel("llm")}
          >
            {lang === "zh" ? "LLM 管理" : "LLM management"}
          </button>
        </div>
      )}
      {/* 模型余额：只对内部人员（工程师模式）显示，客户模式不出现 */}
      {mode === "engineer" && (
        <div className="nav-section">
          <LlmBalance lang={lang} />
        </div>
      )}
      {mode !== "engineer" && (
        <div className="nav-section">
          <div className="nav-title">{t(UI.popular, lang)}</div>
          {hotModels.map((model, i) => {
            const family = inferFamily(model);
            return (
              <button
                key={model}
                className="nav-item hot-item"
                onClick={() => { bumpHeat(model); setActiveModel(model); pickFromCatalog(model, t(family, lang)); }}
              >
                <span className="nav-badge">{String(i + 1).padStart(2, "0")}</span> {model}
              </button>
            );
          })}
        </div>
      )}
      {/* 会话记录：两种模式都有，但各自独立、互不共享 */}
      <div className="nav-section">
        <div className="nav-title nav-title-actions">
          <span>{t(UI.history, lang)}</span>
          <span className="nav-title-btns">
            <button
              className="nav-title-btn"
              title={t(UI.newSession, lang)}
              aria-label={t(UI.newSession, lang)}
              onClick={createSession}
            >
              ＋
            </button>
          </span>
        </div>
        {groups.map((g) => (
          <div className="history-group" key={g.key}>
            {g.label.zh && <div className="history-group-title">{t(g.label, lang)}</div>}
            {g.items.map((s) => (
              <div
                className={`nav-item history-item ${s.id === sessionId ? "active" : ""} ${
                  selecting ? "selecting" : ""
                } ${selected.has(s.id) ? "picked" : ""}`}
                key={s.id}
                onClick={selecting ? () => toggleSelect(s.id) : undefined}
              >
                {selecting && <span className={`history-check ${selected.has(s.id) ? "on" : ""}`} aria-hidden />}
                {renamingId === s.id ? (
                  <input
                    className="history-rename"
                    autoFocus
                    maxLength={40}
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={commitRename}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename();
                      if (e.key === "Escape") {
                        setRenamingId(null);
                        setRenameDraft("");
                      }
                    }}
                  />
                ) : (
                  <button
                    className="history-label"
                    title={`${t(s.title, lang)} · ${s.id}`}
                    onClick={(e) => {
                      if (selecting) {
                        // 行容器已统一处理勾选，这里阻止冒泡避免切换两次
                        e.stopPropagation();
                        toggleSelect(s.id);
                        return;
                      }
                      switchSession(s.id);
                    }}
                  >
                    {t(s.title, lang)}
                  </button>
                )}
                {!selecting && renamingId !== s.id && (
                  <button
                    className="history-more"
                    title={t(UI.moreActions, lang)}
                    aria-label={t(UI.moreActions, lang)}
                    aria-haspopup="menu"
                    onClick={(e) => openMenu(e, s.id)}
                  >
                    ···
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      {/* 多选完成：底部悬浮条，滚到哪都在视口底部，不会被长列表掩盖 */}
      {selecting && (
        <div className="history-bulk">
          <span className="history-bulk-count">
            {t(UI.selectedCount, lang)} {selected.size}
          </span>
          <button className="history-bulk-cancel" onClick={exitMulti}>
            {t(UI.cancelAction, lang)}
          </button>
          <button className="history-bulk-del" disabled={!selected.size} onClick={bulkDelete}>
            {t(UI.deleteAction, lang)}
          </button>
        </div>
      )}
      {/* 会话行「···」菜单：挂到 body，避免左栏的 overflow / transform 让 fixed 定位跑偏 */}
      {menu &&
        mounted &&
        createPortal(
          <>
            {/* 透明遮罩：点外部即关闭；菜单在它上一层，点菜单项不会被吞掉 */}
            <div className="history-menu-scrim" onMouseDown={() => setMenu(null)} />
            <div className="history-menu" role="menu" ref={menuRef} style={{ top: menu.top, right: menu.right }}>
              <button className="history-menu-item" role="menuitem" onClick={() => startRename(menu.id)}>
                {t(UI.renameSession, lang)}
              </button>
              <button className="history-menu-item" role="menuitem" onClick={() => enterMulti(menu.id)}>
                {t(UI.multiSelect, lang)}
              </button>
              <button
                className="history-menu-item danger"
                role="menuitem"
                onClick={() => {
                  removeSession(menu.id);
                  setMenu(null);
                }}
              >
                {t(UI.deleteAction, lang)}
              </button>
            </div>
          </>,
          document.body
        )}
    </aside>
    </>
  );
}
