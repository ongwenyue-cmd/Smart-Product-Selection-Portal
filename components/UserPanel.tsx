"use client";

import { useCallback, useEffect, useState } from "react";
import type { PublicUser } from "@/lib/admin/auth";
import { ROLES, roleLabel, type UserRole } from "@/lib/admin/roles";

interface Props {
  lang: "zh" | "en";
  onClose: () => void;
}

const zh = (lang: "zh" | "en", a: string, b: string) => (lang === "zh" ? a : b);

export default function UserPanel({ lang, onClose }: Props) {
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [draft, setDraft] = useState({ username: "", password: "", role: "user" as UserRole });
  const [passwords, setPasswords] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const r = await fetch("/api/users", { cache: "no-store" });
    const data = await r.json();
    if (r.ok) setUsers(data.users || []);
    else setMsg({ ok: false, text: data.error || zh(lang, "加载失败", "Load failed") });
  }, [lang]);

  useEffect(() => { load(); }, [load]);

  async function request(init: RequestInit & { url?: string }, okText: string) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(init.url || "/api/users", {
        method: init.method,
        body: init.body,
        headers: { "Content-Type": "application/json" },
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        setMsg({ ok: false, text: data.error || zh(lang, "操作失败", "Operation failed") });
      } else {
        setMsg({ ok: true, text: okText });
        await load();
      }
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="kb-panel um-panel">
      <div className="kb-head">
        <strong>{zh(lang, "用户管理", "User management")}</strong>
        <button className="kb-close" onClick={onClose} aria-label="close">×</button>
      </div>
      <div className="kb-desc">
        {zh(lang, "一级权限：拥有全部权限；二级权限：可切换模式与模型，但不能编辑；三级权限：仅可访问用户模式。",
          "Level 1: full access; Level 2: can switch mode and model but cannot edit; Level 3: customer mode only.")}
      </div>
      <div className="um-list">
        {users.map((u) => (
          <div className="um-row" key={u.id}>
            <div className="um-who" title={u.username}>
              <b>{u.username}</b>
            </div>
            <select
              className="um-select"
              value={u.role}
              disabled={u.username === "admin" || busy}
              onChange={(e) => {
                const role = e.target.value as UserRole;
                void request({
                  method: "PUT",
                  body: JSON.stringify({ id: u.id, role }),
                }, zh(lang, "角色已更新", "Role updated"));
              }}
            >
              {ROLES.map((r) => <option value={r} key={r}>{roleLabel(r, lang)}</option>)}
            </select>
            <input
              className="um-pw"
              type="password"
              value={passwords[u.id] || ""}
              placeholder={zh(lang, "重置密码", "Reset password")}
              onChange={(e) => setPasswords((p) => ({ ...p, [u.id]: e.target.value }))}
            />
            <button
              className="um-btn"
              disabled={busy || !(passwords[u.id] || "").length}
              onClick={() => void request({
                method: "PUT",
                body: JSON.stringify({ id: u.id, password: passwords[u.id] }),
              }, zh(lang, "密码已重置", "Password reset")).then(() => setPasswords((p) => ({ ...p, [u.id]: "" })))}
            >
              {zh(lang, "保存", "Save")}
            </button>
            <button
              className="um-btn is-danger"
              disabled={busy || u.username === "admin"}
              onClick={() => void request({
                method: "DELETE",
                url: `/api/users?id=${encodeURIComponent(u.id)}`,
              }, zh(lang, "账号已删除", "User deleted"))}
            >
              {zh(lang, "删除", "Delete")}
            </button>
          </div>
        ))}
      </div>

      <div className="um-add">
        <div className="um-add-title">{zh(lang, "新增账号", "Add account")}</div>
        <div className="um-add-grid">
          <input value={draft.username} placeholder={zh(lang, "账号", "Username")} onChange={(e) => setDraft({ ...draft, username: e.target.value })} />
          <input type="password" value={draft.password} placeholder={zh(lang, "密码（至少 8 位）", "Password (8+ chars)")} onChange={(e) => setDraft({ ...draft, password: e.target.value })} />
          <select value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as UserRole })}>
            {ROLES.map((r) => <option value={r} key={r}>{roleLabel(r, lang)}</option>)}
          </select>
          <button
            className="um-btn is-primary"
            disabled={busy || !draft.username.trim() || !draft.password}
            onClick={() => void request({
              method: "POST",
              body: JSON.stringify(draft),
            }, zh(lang, "账号已创建", "User created")).then(() => setDraft({ username: "", password: "", role: "user" }))}
          >
            {zh(lang, "添加", "Add")}
          </button>
        </div>
      </div>
      {msg && <div className={"um-msg " + (msg.ok ? "is-ok" : "is-bad")}>{msg.text}</div>}
    </div>
  );
}
