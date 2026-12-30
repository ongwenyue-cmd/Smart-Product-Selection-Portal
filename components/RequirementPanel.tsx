"use client";

import { useEffect, useMemo, useState } from "react";
import { t, UI } from "@/lib/i18n";
import { usePortalStore } from "@/lib/store";
import type { Requirement, Lang } from "@/lib/types";

interface Props {
  visible: boolean;
  drawerOpen: boolean;
  onToggle: () => void;
  /** 窄屏抽屉模式下点外部关闭 */
  onDrawerClose?: () => void;
}

const GROUP_ORDER: Requirement["category"][] = [
  "product",
  "application",
  "functional",
  "technical",
  "environment",
];

/** 待明确区一次最多展示的条数，其余折叠，避免面板被未填项撑满 */
const PENDING_LIMIT = 6;

/** 占位型取值：不算「已确认」内容，只作为待补充提示 */
const PLACEHOLDER_VALUE =
  /^(?:未提及|未提供|未指定|未明确|未说明|待确认|待定|待补充|待明确|不详|未知|暂无|无|n\/?a|na|none|null|tbd|unknown|—+|-{1,3})$/i;

const hasValue = (r: Requirement) => {
  const v = (r.value || "").trim();
  return !!v && !PLACEHOLDER_VALUE.test(v);
};

/** 待明确：Agent 自己标了 unknown，或压根没拿到取值 */
const isPending = (r: Requirement) => r.state === "unknown" || !hasValue(r);

function groupTitle(cat: Requirement["category"], lang: Lang): string {
  const map = {
    product: UI.identifiedProduct,
    application: UI.application,
    functional: UI.functional,
    technical: UI.technical,
    environment: UI.environment,
  };
  return t(map[cat], lang);
}

export default function RequirementPanel({ visible, drawerOpen, onToggle, onDrawerClose }: Props) {
  const { lang, requirements, updateRequirement } = usePortalStore();
  const zh = lang === "zh";

  // 窄屏抽屉：点抽屉外即收起；桌面常驻面板不受影响
  useEffect(() => {
    if (!drawerOpen || !onDrawerClose) return;
    if (!window.matchMedia("(max-width: 760px)").matches) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el) return;
      if (el.closest(".req-dock") || el.closest(".mobile-toggle")) return;
      onDrawerClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
    };
  }, [drawerOpen, onDrawerClose]);

  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());
  const [showAllPending, setShowAllPending] = useState(false);

  const toggleGroup = (cat: string) =>
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  const toggleItem = (id: string) =>
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const confirmed = useMemo(() => requirements.filter((r) => !isPending(r)), [requirements]);
  const pending = useMemo(() => requirements.filter(isPending), [requirements]);
  const mandatoryCount = confirmed.filter((r) => r.state === "mandatory").length;
  const pendingShown = showAllPending ? pending : pending.slice(0, PENDING_LIMIT);

  const renderRow = (r: Requirement, asPending: boolean) => {
    const open = expandedItems.has(r.id);
    return (
      <div className={`req-row ${asPending ? "is-pending" : ""}`} key={r.id}>
        <button
          className="req-row-head"
          onClick={() => toggleItem(r.id)}
          aria-expanded={open}
        >
          <span
            className={`req-dot ${r.state === "mandatory" ? "is-mandatory" : ""} ${
              asPending ? "is-pending" : ""
            }`}
            aria-hidden="true"
          />
          <span className="req-row-body">
            <span className="req-row-label">
              {t(r.label, lang)}
              {r.edited && <span className="req-edited-tag">{t(UI.reqEdited, lang)}</span>}
            </span>
            <span className={`req-row-value ${asPending && !hasValue(r) ? "is-empty" : ""}`}>
              {asPending && !hasValue(r)
                ? zh
                  ? "待补充"
                  : "To be completed"
                : r.value}
            </span>
          </span>
          <span className={`nav-caret ${open ? "open" : ""}`}>{open ? "▾" : "▸"}</span>
        </button>

        {open && (
          <div className="req-detail">
            <div className="req-detail-row">
              <span className="req-detail-label">
                {zh ? "取值（点击可直接修改）" : "Value (click to edit)"}
              </span>
              <div
                className="req-value req-value-edit"
                contentEditable
                suppressContentEditableWarning
                onBlur={(e) =>
                  updateRequirement(r.id, { value: (e.currentTarget.textContent || "").trim() })
                }
              >
                {hasValue(r) ? r.value : ""}
              </div>
            </div>
            {r.rawExpression && (
              <div className="req-detail-row">
                <span className="req-detail-label">{zh ? "用户原话" : "Original wording"}</span>
                <div className="req-detail-content">“{r.rawExpression}”</div>
              </div>
            )}
            {(r.source || r.edited) && (
              <div className="req-detail-row">
                <span className="req-detail-label">{zh ? "来源" : "Source"}</span>
                <div className="req-detail-content">
                  {r.edited
                    ? t(UI.reqSourceManual, lang)
                    : `${r.source?.docName || ""}${
                        r.source?.version ? " · " + r.source.version : ""
                      }${r.source?.page ? " · " + r.source.page : ""}`}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={`req-dock ${visible ? "" : "collapsed"} ${drawerOpen ? "drawer-open" : ""}`}>
      <button
        className="req-toggle"
        onClick={onToggle}
        aria-expanded={visible}
        aria-label={
          visible
            ? zh
              ? "隐藏需求识别"
              : "Hide requirements"
            : zh
            ? "显示需求识别"
            : "Show requirements"
        }
        title={
          visible
            ? zh
              ? "隐藏需求识别"
              : "Hide requirements"
            : zh
            ? "显示需求识别"
            : "Show requirements"
        }
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <polygon points={visible ? "3,1 8,5 3,9" : "7,1 2,5 7,9"} fill="currentColor" />
        </svg>
      </button>

      <aside className="right-panel">
        <div className="right-panel-inner">
          <div className="panel-head">
            <h2>{t(UI.requirements, lang)}</h2>
            <span className="state-tag state-unknown">
              {requirements.length} {zh ? "项" : "items"}
            </span>
          </div>

          {requirements.length === 0 ? (
            <p className="req-empty">{t(UI.reqEmpty, lang)}</p>
          ) : (
            <>
              {/* 一屏摘要：先给结论式数字，再看明细 */}
              <div className="req-summary">
                <span className="req-chip is-ok">
                  <b>{confirmed.length}</b>
                  {zh ? "已确认" : "confirmed"}
                </span>
                {mandatoryCount > 0 && (
                  <span className="req-chip">
                    <b>{mandatoryCount}</b>
                    {zh ? "必须满足" : "mandatory"}
                  </span>
                )}
                {pending.length > 0 && (
                  <span className="req-chip is-warn">
                    <b>{pending.length}</b>
                    {zh ? "待明确" : "to confirm"}
                  </span>
                )}
              </div>

              {confirmed.length > 0 && (
                <section className="req-zone">
                  <div className="req-zone-title">
                    {zh ? "已确认需求" : "Confirmed"}
                    <span className="req-zone-hint">
                      {zh ? "将直接用于筛选与排序" : "used for matching"}
                    </span>
                  </div>
                  {GROUP_ORDER.map((cat) => {
                    const items = confirmed.filter((r) => r.category === cat);
                    if (items.length === 0) return null;
                    const groupCollapsed = collapsedGroups.has(cat);
                    return (
                      <div className="req-group" key={cat}>
                        <button
                          className="req-group-head"
                          onClick={() => toggleGroup(cat)}
                          aria-expanded={!groupCollapsed}
                        >
                          <span className="req-group-title">{groupTitle(cat, lang)}</span>
                          <span className="req-group-meta">
                            <span className="req-count">{items.length}</span>
                            <span className={`nav-caret ${groupCollapsed ? "" : "open"}`}>
                              {groupCollapsed ? "▸" : "▾"}
                            </span>
                          </span>
                        </button>
                        {!groupCollapsed && items.map((r) => renderRow(r, false))}
                      </div>
                    );
                  })}
                </section>
              )}

              {pending.length > 0 && (
                <section className="req-zone req-zone-pending">
                  <div className="req-zone-title">
                    {zh ? "待明确" : "To confirm"}
                    <span className="req-zone-hint">
                      {zh ? "补充后匹配更准" : "improves accuracy"}
                    </span>
                  </div>
                  {pendingShown.map((r) => renderRow(r, true))}
                  {pending.length > pendingShown.length && (
                    <button className="req-more" onClick={() => setShowAllPending(true)}>
                      {zh
                        ? `还有 ${pending.length - pendingShown.length} 项待补充`
                        : `+${pending.length - pendingShown.length} more`}
                    </button>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
