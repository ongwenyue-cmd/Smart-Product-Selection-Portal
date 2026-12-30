"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { langHeader } from "@/lib/i18n";

interface Props {
  lang: "zh" | "en";
  onClose: () => void;
}

export default function RolePanel({ lang, onClose }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  // 面板打开后不因点击外部而关闭，避免正在编辑的文件丢失；仅由关闭按钮或触发按钮显式关闭
  const [content, setContent] = useState("");
  const [original, setOriginal] = useState("");
  const [updatedAt, setUpdatedAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/role", { cache: "no-store", headers: langHeader(lang) });
      const data = await r.json();
      if (r.status === 401) {
        setContent("");
        setOriginal("");
        setUpdatedAt("");
        setMsg(lang === "zh" ? "登录已失效，正在返回登录页…" : "Session expired. Returning to sign-in…");
        window.location.reload();
        return;
      }
      setContent(data.content || "");
      setOriginal(data.content || "");
      setUpdatedAt(data.updated_at || "");
    } catch (e) {
      setMsg(lang === "zh" ? `读取失败：${(e as Error).message}` : `Load failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [lang]);

  useEffect(() => {
    load();
  }, [load]);

  async function save() {
    if (busy || content.trim().length < 200) {
      setMsg(lang === "zh" ? "设定内容至少 200 字" : "At least 200 characters required");
      return;
    }
    setBusy(true);
    setMsg(lang === "zh" ? "正在保存…" : "Saving…");
    try {
      const r = await fetch("/api/role", {
        method: "PUT",
        headers: { "Content-Type": "application/json", "x-ui-lang": lang },
        body: JSON.stringify({ content }),
      });
      const data = await r.json();
      if (r.status === 401) {
        setMsg(lang === "zh" ? "登录已失效，正在返回登录页…" : "Session expired. Returning to sign-in…");
        window.location.reload();
        return;
      }
      if (!data.ok) throw new Error(data.error || (lang === "zh" ? "保存失败" : "Save failed"));
      setOriginal(content);
      setUpdatedAt(data.updated_at);
      setMsg(lang === "zh" ? "已保存，下一次提问立即生效（旧答案缓存自动失效）" : "Saved. Effective on the next question.");
    } catch (e) {
      setMsg(lang === "zh" ? `保存失败：${(e as Error).message}` : `Save failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  const dirty = content !== original;

  return (
    <div className="kb-panel role-panel" ref={panelRef}>
      <div className="kb-head">
        <strong>
          {lang === "zh" ? "角色设定" : "Role settings"}
          <span className="kb-admin-badge">{lang === "zh" ? "一级权限" : "Level 1"}</span>
        </strong>
        <button className="kb-close" onClick={onClose} aria-label="close">×</button>
      </div>
      <div className="kb-desc">
        {lang === "zh"
          ? "定义助手的角色、选型边界与报价规则。保存后无需重启，下一次提问立即生效；修改前的版本自动备份为 .bak。"
          : "Define the assistant role, selection boundaries and pricing rules. Changes apply to the next question without restart."}
      </div>
      <div className="role-file">
        data/role/role_prompt.md
        {updatedAt ? ` · ${new Date(updatedAt).toLocaleString()}` : ""}
        {dirty ? ` · ${lang === "zh" ? "未保存" : "unsaved"}` : ""}
      </div>
      <textarea
        className="role-editor"
        value={content}
        onChange={(e) => setContent(e.target.value)}
        spellCheck={false}
        aria-label={lang === "zh" ? "角色设定内容" : "Role settings content"}
      />
      {msg && <div className="kb-msg">{msg}</div>}
      <div className="role-actions">
        <button className="kb-upload" onClick={save} disabled={busy || !dirty}>
          {busy ? (lang === "zh" ? "处理中…" : "Working…") : (lang === "zh" ? "保存设定" : "Save")}
        </button>
        <button className="role-secondary" onClick={load} disabled={busy}>
          {lang === "zh" ? "放弃修改" : "Discard"}
        </button>
      </div>
    </div>
  );
}
