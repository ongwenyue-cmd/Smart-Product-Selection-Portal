"use client";

import { useState, type FormEvent } from "react";

interface Props {
  lang: "zh" | "en";
  title?: string | null;
  hint?: string;
  onLogin: (username: string, password: string) => Promise<{ ok: boolean; error?: string }>;
}

export default function AdminLogin({ lang, title, hint, onLogin }: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    const result = await onLogin(username, password);
    setBusy(false);
    if (!result.ok) {
      setError(result.error || (lang === "zh" ? "登录失败" : "Login failed"));
      return;
    }
    setPassword("");
  }

  return (
    <div className="kb-auth">
      {title !== null && (
        <div className="kb-auth-title">{title || (lang === "zh" ? "仅一级权限可访问" : "Level 1 access only")}</div>
      )}
      <div className="kb-auth-hint">
        {hint || (lang === "zh"
          ? "登录后才能查看和编辑此内容。"
          : "Sign in to view and edit this content.")}
      </div>
      <form className="kb-auth-form" onSubmit={submit}>
        <input
          className="kb-auth-input"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder={lang === "zh" ? "管理员账号" : "Admin username"}
          autoComplete="username"
          autoFocus
        />
        <input
          className="kb-auth-input"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={lang === "zh" ? "密码" : "Password"}
          autoComplete="current-password"
        />
        <button className="kb-auth-btn" type="submit" disabled={busy}>
          {busy ? (lang === "zh" ? "登录中…" : "Signing in…") : (lang === "zh" ? "登录" : "Sign in")}
        </button>
      </form>
      {error && <div className="kb-auth-error">{error}</div>}
    </div>
  );
}
