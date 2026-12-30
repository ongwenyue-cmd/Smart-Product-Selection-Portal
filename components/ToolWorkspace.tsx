"use client";

import { useEffect, useRef, useState } from "react";
import { t, UI } from "@/lib/i18n";
import { usePortalStore } from "@/lib/store";
import { CATALOG_TREE, inferFamily, type CatalogNode } from "@/lib/mockData";

interface ModelMessage {
  source: "model-selector";
  type: "model-generated" | "model-card-request";
  model: string;
  category?: string;
  series?: string;
  selections?: Record<string, unknown>;
  detail?: Array<{ group: string; items: Array<{ code?: string; text: string }> }>;
}

/** 按节点 id 找回目录树里的本地化标题，切语言后工具页标题也跟着变 */
function findToolNode(id?: string): CatalogNode | null {
  if (!id) return null;
  const walk = (nodes: CatalogNode[]): CatalogNode | null => {
    for (const n of nodes) {
      if (n.id === id) return n;
      if (n.children && n.children.length) {
        const hit = walk(n.children);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(CATALOG_TREE);
}

/** 生成工具页地址（只在挂载时用一次，后续变化走消息，不重载 iframe） */
function buildSrc(
  panel: { category: string; series?: string; label?: string; variant?: string },
  lang: string
) {
  const p = new URLSearchParams({ category: panel.category });
  if (panel.series) p.set("series", panel.series);
  if (panel.label) p.set("label", panel.label);
  if (panel.variant) p.set("variant", panel.variant);
  p.set("lang", lang);
  return `/tools/selector.html?${p.toString()}`;
}

export default function ToolWorkspace() {
  const { lang, toolPanel, closeTool, receiveToolModel, showModelCard } = usePortalStore();
  const receivedRef = useRef(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const readyRef = useRef(false);
  const lastPanelRef = useRef("");
  // 系列身份只由「大类 + 系列 + 变体」决定；label 会随界面语言变化，不能参与比较，
  // 否则切英文会被当成换系列、把已选配置清空
  const panelKey = toolPanel
    ? [toolPanel.category, toolPanel.series || "", toolPanel.variant || ""].join("|")
    : "";
  const node = findToolNode(toolPanel?.nodeId);
  const panelLabel = node ? t(node.label, lang) : toolPanel?.label || "";
  const mountLabelRef = useRef(panelLabel);

  // 首次挂载时定下 iframe 地址；切系列/切语言都不改它
  const [frameSrc] = useState(() =>
    toolPanel ? buildSrc({ ...toolPanel, label: mountLabelRef.current }, lang) : ""
  );

  function post(msg: Record<string, unknown>) {
    try {
      frameRef.current?.contentWindow?.postMessage({ source: "portal", ...msg }, "*");
    } catch {
      /* 忽略跨域异常 */
    }
  }

  // 切换语言：热切换，不重载工具（重载会丢掉已选项）
  function postLang() {
    post({ type: "set-lang", lang });
  }

  // 切换系列：工具内就地切换并重渲染，同样不重载
  function postPanel() {
    if (!toolPanel) return;
    post({
      type: "set-series",
      category: toolPanel.category,
      series: toolPanel.series || "",
      label: panelLabel,
      variant: toolPanel.variant || "",
    });
  }

  useEffect(() => {
    if (!readyRef.current) return;
    postLang();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  // 左侧导航点另一个系列/产品大类：通知工具页就地切换
  useEffect(() => {
    if (!panelKey || lastPanelRef.current === panelKey) return;
    lastPanelRef.current = panelKey;
    if (readyRef.current) postPanel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelKey]);

  useEffect(() => {
    receivedRef.current = false;
    function onMessage(e: MessageEvent) {
      const data = e.data as ModelMessage | undefined;
      if (!data || data.source !== "model-selector") return;
      // 工具内点「点击查看型号参数」：关掉工具面板，回到对话区展示该型号参数卡
      if (data.type === "model-card-request") {
        const model = String(data.model || "").trim();
        if (!model) return;
        closeTool();
        showModelCard(model, t(inferFamily(model), lang), {
          category: String(data.category || ""),
          detail: Array.isArray(data.detail) ? data.detail : [],
        });
        return;
      }
      if (data.type !== "model-generated" || receivedRef.current) return;
      receivedRef.current = true;
      // 把 selections 对象压成"键=值"摘要，写进对话消息
      const parts: string[] = [];
      for (const [key, value] of Object.entries(data.selections || {})) {
        if (value === undefined || value === null || value === "") continue;
        parts.push(`${key}=${typeof value === "object" ? JSON.stringify(value) : value}`);
      }
      receiveToolModel(String(data.model || ""), String(data.category || ""), String(data.series || ""), parts.slice(0, 8));
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [receiveToolModel, showModelCard, closeTool, lang]);

  if (!toolPanel) return null;

  return (
    <main className="center tool-center">
      <div className="tool-head">
        <div className="tool-head-title">
          <div>
            <h1>{panelLabel}</h1>
          </div>
        </div>
        <button className="tool-back" onClick={closeTool}>
          ← {t(UI.toolBackToChat, lang)}
        </button>
      </div>
      <iframe
        ref={frameRef}
        className="tool-frame"
        src={frameSrc}
        title={t(UI.toolWorkspaceTitle, lang)}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
        onLoad={() => {
          readyRef.current = true;
          lastPanelRef.current = panelKey;
          postLang();
          postPanel();
        }}
      />
    </main>
  );
}
