"use client";

import { useCallback, useEffect, useState } from "react";
import { canEdit, type UserRole } from "@/lib/admin/roles";

/**
 * LLM 管理（左栏模块，替代原先藏在对话框里的模型浮层）。
 *
 * 分工与权限：
 * - 一级权限：查看 / 切换 / 新增 / 改名 / 删除 / 连通性测试；
 * - 二级权限：只读清单 + 切换（与 canSwitchModel 一致，不能改配置）；
 * - 三级权限：左栏不出现该模块（仍可在对话框上方看到当前模型名）。
 *
 * 接口地址受服务端白名单约束（lib/rag/baseUrlPolicy.ts），此处只负责把
 * 服务端拒绝原因原样展示，不在前端重复一份规则。
 */
type ModelRow = {
  id: string; name: string; model: string; baseUrl: string; keyConfigured: boolean;
  keyHint: string; keySource: "config" | "env" | "none";
};
type ModelInfo = {
  name: string; model: string; baseUrl: string; source: "custom" | "env";
  envModel: string; envBaseUrl: string; activeId: string; models: ModelRow[];
  allowedHosts?: string[];
};

export default function ModelPanel({
  lang, role, onClose,
}: { lang: "zh" | "en"; role?: UserRole; onClose: () => void }) {
  const zh = lang === "zh";
  const editable = canEdit(role);
  const [info, setInfo] = useState<ModelInfo | null>(null);
  const [draft, setDraft] = useState({ name: "", model: "", baseUrl: "", apiKey: "" });
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editingId, setEditingId] = useState("");
  const [editingName, setEditingName] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/model-config", { cache: "no-store" });
      if (res.status === 401) {
        window.dispatchEvent(new Event("portal:session-expired"));
        return;
      }
      const j = (await res.json()) as ModelInfo;
      if (j && j.model) setInfo(j);
    } catch {
      setMsg({ ok: false, text: zh ? "模型清单读取失败" : "Failed to load models" });
    }
  }, [zh]);

  useEffect(() => { void load(); }, [load]);

  async function callApi(init: { method: string; body?: Record<string, unknown>; url?: string }) {
    if (busy) return null;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(init.url || "/api/model-config", {
        method: init.method,
        headers: { "Content-Type": "application/json" },
        body: init.body ? JSON.stringify(init.body) : undefined,
      });
      const j = (await res.json()) as { ok?: boolean; error?: string; config?: ModelInfo };
      if (!res.ok || !j.ok || !j.config) throw new Error(j.error || (zh ? "操作失败" : "Failed"));
      setInfo(j.config);
      // 通知对话框上方的模型 chip 刷新（否则切换后仍显示旧名字）
      window.dispatchEvent(new Event("portal:model-changed"));
      return j.config;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function addModel() {
    const model = draft.model.trim();
    if (!model) {
      setMsg({ ok: false, text: zh ? "请填写模型名称" : "Model name required" });
      return;
    }
    const cfg = await callApi({
      method: "PUT",
      body: {
        action: "add",
        model,
        name: draft.name.trim(),
        baseUrl: draft.baseUrl.trim(),
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      },
    });
    if (cfg) {
      setDraft({ name: "", model: "", baseUrl: "", apiKey: "" });
      setMsg({ ok: true, text: zh ? "已添加并切换" : "Added and switched" });
    }
  }

  async function selectModel(id: string) {
    if (id === info?.activeId) return;
    const cfg = await callApi({ method: "PUT", body: { action: "select", id } });
    if (cfg) setMsg({ ok: true, text: zh ? "已切换" : "Switched" });
  }

  async function removeModel(id: string) {
    const cfg = await callApi({ method: "DELETE", url: `/api/model-config?id=${encodeURIComponent(id)}` });
    if (cfg) setMsg({ ok: true, text: zh ? "已删除" : "Removed" });
  }

  async function commitName(id: string) {
    const name = editingName.trim();
    setEditingId("");
    if (!name) return;
    const cfg = await callApi({ method: "PUT", body: { action: "rename", id, name } });
    if (cfg) setMsg({ ok: true, text: zh ? "名称已更新" : "Name updated" });
  }

  async function testConnection() {
    if (busy || testing) return;
    const model = draft.model.trim();
    if (!model) {
      setMsg({ ok: false, text: zh ? "请填写模型名称" : "Model name required" });
      return;
    }
    setTesting(true);
    setMsg(null);
    try {
      const res = await fetch("/api/model-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          model,
          baseUrl: draft.baseUrl.trim(),
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
        }),
      });
      const j = (await res.json()) as { ok: boolean; ms?: number; error?: string };
      setMsg(j.ok
        ? { ok: true, text: `${zh ? "连通正常" : "Connected"} · ${j.ms}ms` }
        : { ok: false, text: j.error || (zh ? "连接失败" : "Connection failed") });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  }

  const hosts = (info?.allowedHosts || ["api.deepseek.com"]).slice(0, 5).join(zh ? "、" : ", ");

  return (
    <div className="kb-panel model-panel" role="dialog" aria-label={zh ? "LLM 管理" : "LLM management"}>
      <div className="kb-head">
        <strong>
          {zh ? "LLM 管理" : "LLM management"}
          {editable && <span className="kb-admin-badge">{zh ? "一级权限" : "Level 1"}</span>}
        </strong>
        <button className="kb-close" onClick={onClose} aria-label="close">×</button>
      </div>

      <div className="kb-desc">
        {zh
          ? "管理问答所调用的大模型：多条配置可随时切换，切换后下一轮提问即生效。接口地址仅允许白名单域名，密钥只在服务端使用、不会下发到浏览器。"
          : "Manage the models used for answering: keep several entries and switch at any time; the next question uses the new one. Base URLs are allow-listed, and API keys stay on the server."}
      </div>

      <div className="llm-current">
        <span className="llm-current-label">{zh ? "当前生效" : "Active"}</span>
        <b className="llm-current-name">{info?.name || "—"}</b>
        <span className="llm-current-model">{info?.model || ""}</span>
      </div>

      <div className="model-list">
        {/* 没配过自定义模型时，把环境变量那一个只读地列出来，避免列表空着 */}
        {(info?.models.length ?? 0) === 0 && (
          <div className="model-row is-active">
            <span className="model-row-radio" aria-hidden="true" />
            <div className="model-row-main">
              <b className="model-row-name">{info?.envModel || "—"}</b>
              <span className="model-row-key">{zh ? "来自环境变量" : "From env"}</span>
            </div>
          </div>
        )}
        {(info?.models || []).map((m) => {
          const active = m.id === info?.activeId;
          const editing = editable && editingId === m.id;
          return (
            <div
              key={m.id}
              className={"model-row" + (active ? " is-active" : "")}
              role="button"
              tabIndex={0}
              onClick={() => { if (!editing) selectModel(m.id); }}
              onKeyDown={(e) => {
                if (editing) return;
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectModel(m.id); }
              }}
            >
              <span className="model-row-radio" aria-hidden="true" />
              <div className="model-row-main">
                {editing ? (
                  <input
                    className="model-row-rename"
                    value={editingName}
                    autoFocus
                    spellCheck={false}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setEditingName(e.target.value)}
                    onBlur={() => commitName(m.id)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") { e.preventDefault(); commitName(m.id); }
                      if (e.key === "Escape") { e.preventDefault(); setEditingId(""); }
                    }}
                  />
                ) : (
                  <b className="model-row-name" title={`${m.name} · ${m.model} · ${m.baseUrl}`}>{m.name}</b>
                )}
                <span className="model-row-key">{m.model} · {m.baseUrl.replace(/^https?:\/\//, "")}</span>
              </div>
              {m.keyHint && <span className="model-row-key">{m.keyHint}</span>}
              {editable && (
                <>
                  <button
                    type="button"
                    className="model-row-edit"
                    title={zh ? "修改显示名称" : "Rename"}
                    onClick={(e) => { e.stopPropagation(); setEditingId(m.id); setEditingName(m.name); }}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className="model-row-del"
                    title={zh ? "删除" : "Remove"}
                    onClick={(e) => { e.stopPropagation(); removeModel(m.id); }}
                  >
                    ×
                  </button>
                </>
              )}
            </div>
          );
        })}
      </div>

      {editable && (
        <div className="model-add">
          <div className="model-add-grid">
            <input
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              placeholder={zh ? "显示名称（可空）" : "Display name (optional)"}
              spellCheck={false}
              aria-label={zh ? "显示名称" : "Display name"}
            />
            <input
              value={draft.model}
              onChange={(e) => setDraft((d) => ({ ...d, model: e.target.value }))}
              placeholder={zh ? "模型名称" : "Model name"}
              spellCheck={false}
              aria-label={zh ? "模型名称" : "Model name"}
            />
            <input
              value={draft.baseUrl}
              onChange={(e) => setDraft((d) => ({ ...d, baseUrl: e.target.value }))}
              placeholder={zh ? "接口地址（留空用默认）" : "Base URL (optional)"}
              spellCheck={false}
              aria-label={zh ? "接口地址" : "Base URL"}
            />
            <input
              type="password"
              value={draft.apiKey}
              onChange={(e) => setDraft((d) => ({ ...d, apiKey: e.target.value }))}
              placeholder={zh ? "API Key（留空沿用现有）" : "API Key (optional)"}
              autoComplete="off"
              aria-label="API Key"
            />
            <button type="button" className="model-add-test" disabled={busy || testing} onClick={testConnection}>
              {testing ? (zh ? "测试中…" : "Testing…") : (zh ? "测试" : "Test")}
            </button>
            <button type="button" className="model-add-btn" disabled={busy} onClick={addModel}>
              {zh ? "添加" : "Add"}
            </button>
          </div>
          {/* 接口地址受服务端白名单限制：防止把 key 发到任意地址 */}
          <div className="model-add-hint">
            {zh
              ? `支持接口地址：${hosts} 等。接入其他厂商请在服务器 .env.local 追加 MODEL_ALLOWED_HOSTS 后重启服务。`
              : `Base URL must be an allow-listed host: ${hosts}, etc. To add a provider, set MODEL_ALLOWED_HOSTS in the server .env.local and restart.`}
          </div>
        </div>
      )}

      {msg && <div className={"model-pop-msg" + (msg.ok ? " is-ok" : " is-bad")}>{msg.text}</div>}
    </div>
  );
}
