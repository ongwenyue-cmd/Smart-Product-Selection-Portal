"use client";

import { useEffect, useRef, useState } from "react";
import TopBar from "@/components/TopBar";
import LeftNav from "@/components/LeftNav";
import ChatWorkspace from "@/components/ChatWorkspace";
import ToolWorkspace from "@/components/ToolWorkspace";
import RequirementPanel from "@/components/RequirementPanel";
import ComparisonModal from "@/components/ComparisonModal";
import LoginPage from "@/components/LoginPage";
import ExternalPage from "@/components/ExternalPage";
import LocalHtmlPage from "@/components/LocalHtmlPage";
import { usePortalStore } from "@/lib/store";
import { useAdminSession } from "@/lib/admin/useAdminSession";
import { useIdleLogout } from "@/lib/admin/useIdleLogout";
import { canEngineerMode } from "@/lib/admin/roles";

export default function Home() {
  const [navOpen, setNavOpen] = useState(false);
  const [reqVisible, setReqVisible] = useState(true);
  const [reqDrawer, setReqDrawer] = useState(false);
  const [externalPage, setExternalPage] = useState<{ title: string; url: string } | null>(null);
  const [localHtmlOpen, setLocalHtmlOpen] = useState(false);
  const comparedIds = usePortalStore((s) => s.comparedIds);
  const toolPanel = usePortalStore((s) => s.toolPanel);
  const sessionId = usePortalStore((s) => s.sessionId);
  const hydrate = usePortalStore((s) => s.hydrate);
  const lang = usePortalStore((s) => s.lang);
  const setLang = usePortalStore((s) => s.setLang);
  const mode = usePortalStore((s) => s.mode);
  const setMode = usePortalStore((s) => s.setMode);
  const beginAfterLogin = usePortalStore((s) => s.beginAfterLogin);
  const { auth, role, username, login, logout, expireLocally } = useAdminSession();
  // 30 分钟无操作自动退出：服务端同时按同一阈值判定，前端只负责及时回到登录页并说明原因
  const [idleExpired, setIdleExpired] = useState(false);
  // 接口直接返回 401（登录超 8 小时 / 服务端判定空闲超时）也回到登录页，与本地空闲计时互补
  const [sessionExpired, setSessionExpired] = useState(false);
  useIdleLogout(auth.checked && auth.authenticated, () => {
    setIdleExpired(true);
    expireLocally();
  });
  useEffect(() => {
    const onExpired = () => {
      setSessionExpired(true);
      expireLocally();
    };
    window.addEventListener("portal:session-expired", onExpired);
    return () => window.removeEventListener("portal:session-expired", onExpired);
  }, [expireLocally]);
  // 会话历史存在服务端：登录成功后拉一次，换设备/换地址/退出再登录都能接上
  useEffect(() => {
    if (!auth.checked || !auth.authenticated) return;
    hydrate();
  }, [auth.checked, auth.authenticated, hydrate]);

  // 登录后按角色进入默认模式：超管/工程师进工程师模式，普通用户进客户模式。
  // 同时直接开一条空白会话 —— 登录后一律从新会话起步，不接续任何历史会话。
  // 只在会话（账号/角色）首次确定时应用一次；之后用户手动切换模式不被拉回。
  const appliedSessionRef = useRef<string>("");
  useEffect(() => {
    if (!auth.checked || !auth.authenticated) return;
    const sessionKey = `${username || ""}|${role || ""}`;
    if (appliedSessionRef.current === sessionKey) return;
    appliedSessionRef.current = sessionKey;
    beginAfterLogin(canEngineerMode(role) ? "engineer" : "customer");
  }, [auth.checked, auth.authenticated, username, role, beginAfterLogin]);

  // 三级账号被切到低权限后，不能停留在工程师模式（权限守卫，与默认模式分离）
  useEffect(() => {
    if (auth.checked && auth.authenticated && !canEngineerMode(role) && mode === "engineer") {
      setMode("customer");
    }
  }, [auth.checked, auth.authenticated, role, mode, setMode]);

  // 左栏发生导航（切换产品分类工具或切换会话）时，自动退出料品编码 / 价格查询等独立界面
  useEffect(() => {
    setExternalPage(null);
    setLocalHtmlOpen(false);
  }, [toolPanel, sessionId]);

  const locked = !auth.checked || !auth.authenticated;

  return (
    <>
      <div className={"shell" + (locked ? " is-locked" : "")}>
        <TopBar
          role={role}
          username={username}
          onLogout={logout}
          onToggleNav={() => setNavOpen((v) => !v)}
          onToggleReq={() => setReqDrawer((v) => !v)}
        />
        <div className="columns">
          <LeftNav
            role={role}
            open={navOpen}
            onCloseNav={() => setNavOpen(false)}
            onOpenExternal={(p) => { setLocalHtmlOpen(false); setExternalPage(p); }}
            onOpenLocalHtml={() => { setExternalPage(null); setLocalHtmlOpen(true); }}
            activeModule={externalPage ? "material" : localHtmlOpen ? "price" : null}
          />
          {localHtmlOpen ? (
            <LocalHtmlPage lang={lang} onBack={() => setLocalHtmlOpen(false)} />
          ) : externalPage ? (
            <ExternalPage
              lang={lang}
              title={externalPage.title}
              url={externalPage.url}
              onBack={() => setExternalPage(null)}
            />
          ) : toolPanel ? (
            <ToolWorkspace />
          ) : (
            <ChatWorkspace role={role} authed={auth.authenticated} />
          )}
          <RequirementPanel
            visible={reqVisible}
            drawerOpen={reqDrawer}
            onToggle={() => setReqVisible((v) => !v)}
            onDrawerClose={() => setReqDrawer(false)}
          />
        </div>
        {comparedIds.length > 0 && <ComparisonModal />}
      </div>
      {!auth.checked && <div className="boot-screen">{lang === "zh" ? "正在加载…" : "Loading…"}</div>}
      {auth.checked && !auth.authenticated && (
        <LoginPage
          lang={lang}
          notice={
            sessionExpired
              ? lang === "zh"
                ? "登录状态已失效（登录超过 8 小时或长时间未操作），请重新登录。"
                : "Your session has expired. Please sign in again."
              : idleExpired
                ? lang === "zh"
                  ? "因超过 30 分钟未操作，已自动退出登录，请重新登录。"
                  : "Signed out automatically after 30 minutes of inactivity. Please sign in again."
                : undefined
          }
          onLogin={async (u, p, c) => {
            const r = await login(u, p, c);
            if (r.ok) { setIdleExpired(false); setSessionExpired(false); }
            return r;
          }}
          onLang={() => setLang(lang === "zh" ? "en" : "zh")}
        />
      )}
    </>
  );
}
