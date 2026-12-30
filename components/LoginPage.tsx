"use client";

import { useEffect, useState, type FormEvent } from "react";

interface Props {
  lang: "zh" | "en";
  /** 系统主动登出的原因（如长时间未操作），仅在登录页顶部提示一次 */
  notice?: string;
  onLogin: (username: string, password: string, captcha?: string) => Promise<{ ok: boolean; error?: string }>;
  onLang: () => void;
}

export default function LoginPage({ lang, notice, onLogin, onLang }: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [captcha, setCaptcha] = useState("");
  const [captchaSrc, setCaptchaSrc] = useState("/api/captcha");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function refreshCaptcha() {
    setCaptcha("");
    setCaptchaSrc(`/api/captcha?t=${Date.now()}`);
  }

  useEffect(() => { refreshCaptcha(); }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    const result = await onLogin(username, password, captcha);
    setBusy(false);
    if (!result.ok) {
      setError(result.error || (lang === "zh" ? "登录失败" : "Sign-in failed"));
      refreshCaptcha();
      return;
    }
    setPassword("");
  }

  return (
    <div className="login-screen">
      <div className="login-bg" aria-hidden="true" />
      <div className="login-card">
        <div className="login-top">
          <img src="/logo.svg" alt="Logo" className="login-logo" />
          <button className="login-lang" type="button" onClick={onLang}>
            {lang === "zh" ? "EN" : "中文"}
          </button>
        </div>
        <div className="login-title">{lang === "zh" ? "智能选型平台" : "Smart Selector Portal"}</div>
        {notice && <div className="login-notice">{notice}</div>}
        <form className="login-form" onSubmit={submit}>
          <label className="login-label" htmlFor="login-user">{lang === "zh" ? "账号" : "Username"}</label>
          <input
            id="login-user"
            className="login-input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={lang === "zh" ? "请输入账号" : "Username"}
            autoComplete="username"
            autoFocus
          />
          <label className="login-label" htmlFor="login-pass">{lang === "zh" ? "密码" : "Password"}</label>
          <input
            id="login-pass"
            className="login-input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={lang === "zh" ? "请输入密码" : "Password"}
            autoComplete="current-password"
          />
          <label className="login-label" htmlFor="login-captcha">{lang === "zh" ? "验证码" : "Captcha"}</label>
          <div className="login-captcha">
            <input
              id="login-captcha"
              className="login-input"
              value={captcha}
              onChange={(e) => setCaptcha(e.target.value)}
              placeholder={lang === "zh" ? "请输入右侧字符" : "Enter the characters"}
              autoComplete="off"
              spellCheck={false}
            />
            <img
              src={captchaSrc}
              alt={lang === "zh" ? "点击刷新验证码" : "Click to refresh captcha"}
              title={lang === "zh" ? "点击刷新" : "Click to refresh"}
              onClick={refreshCaptcha}
            />
          </div>
          <button className="login-btn" type="submit" disabled={busy || !username || !password || !captcha}>
            {busy
              ? (lang === "zh" ? "登录中…" : "Signing in…")
              : (lang === "zh" ? "登录" : "Sign in")}
          </button>
        </form>
        {error && <div className="login-error">{error}</div>}
      </div>
    </div>
  );
}
