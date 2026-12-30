"use client";

import { useEffect, useRef, useState } from "react";
import { t, UI } from "@/lib/i18n";
import { usePortalStore } from "@/lib/store";
import { canEngineerMode, type UserRole } from "@/lib/admin/roles";

interface Props {
  role?: UserRole;
  username?: string;
  onLogout: () => void;
  onToggleNav: () => void;
  onToggleReq: () => void;
}

export default function TopBar({ role, username, onLogout, onToggleNav, onToggleReq }: Props) {
  const { lang, setLang, mode, setMode } = usePortalStore();
  const headerRef = useRef<HTMLElement>(null);
  const [tip, setTip] = useState("");

  // 顶栏在窄屏会换成两行、高度随内容变；把实测高度写进 --topbar-h，
  // 左侧抽屉/右侧抽屉的 top 才能贴着顶栏底边，不会压住或悬空。
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const apply = () => {
      document.documentElement.style.setProperty(
        "--topbar-h",
        `${Math.round(el.getBoundingClientRect().height)}px`
      );
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    window.addEventListener("resize", apply);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", apply);
    };
  }, []);

  useEffect(() => {
    if (!tip) return;
    const timer = window.setTimeout(() => setTip(""), 2600);
    return () => window.clearTimeout(timer);
  }, [tip]);

  const enterEngineer = () => {
    if (!canEngineerMode(role)) {
      setTip(lang === "zh" ? "当前账号不可使用工程师模式" : "Engineer mode is unavailable for this account");
      return;
    }
    setMode("engineer");
  };

  return (
    <header className="topbar" ref={headerRef}>
      <button className="mobile-toggle" onClick={onToggleNav} aria-label="menu">≡</button>
      <div className="brand">
        <img src="/logo.svg" alt="Logo" className="brand-logo" />
        <span className="brand-name">{t(UI.brand, lang)}</span>
      </div>
      <div className="topbar-spacer" />
      {tip && <div className="topbar-tip" role="status">{tip}</div>}
      <div className="seg">
        <button
          className={mode === "customer" ? "active" : ""}
          title={t(UI.modeTipCustomer, lang)}
          onClick={() => setMode("customer")}
        >
          {t(UI.customerMode, lang)}
        </button>
        <button
          className={mode === "engineer" ? "active" : ""}
          title={t(UI.modeTipEngineer, lang)}
          onClick={enterEngineer}
        >
          {t(UI.engineerMode, lang)}
        </button>
      </div>
      <button className="lang-btn" onClick={() => setLang(lang === "zh" ? "en" : "zh")}>
        {lang === "zh" ? "EN" : "中文"}
      </button>
      {username && (
        <div className="session-user">
          <span className="session-user-name" title={username}>{username}</span>
          <button className="session-logout" onClick={onLogout} title={lang === "zh" ? "退出登录" : "Sign out"}>
            {lang === "zh" ? "退出" : "Out"}
          </button>
        </div>
      )}
      <button className="mobile-toggle" onClick={onToggleReq} aria-label="panel">⋯</button>
    </header>
  );
}
