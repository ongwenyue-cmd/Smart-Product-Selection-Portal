"use client";

import { useCallback, useEffect, useState } from "react";
import { usePortalStore, forgetCurrentSession } from "@/lib/store";
import { canEdit, type UserRole } from "./roles";

export interface AdminAuthState {
  checked: boolean;
  authenticated: boolean;
  username?: string;
  role?: UserRole;
}

const INITIAL: AdminAuthState = { checked: false, authenticated: false };

export function useAdminSession() {
  const [auth, setAuth] = useState<AdminAuthState>(INITIAL);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/admin", {
        cache: "no-store",
        headers: { "x-ui-lang": usePortalStore.getState().lang },
      });
      const data = await r.json();
      setAuth({
        checked: true,
        authenticated: !!data.authenticated,
        username: data.username,
        role: data.role,
      });
    } catch {
      setAuth({ checked: true, authenticated: false });
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const login = useCallback(async (username: string, password: string, captcha?: string) => {
    const lang = usePortalStore.getState().lang;
    try {
      const r = await fetch("/api/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-ui-lang": lang },
        body: JSON.stringify({ username: username.trim(), password, captcha }),
      });
      const data = await r.json();
      if (!r.ok) {
        return { ok: false, error: data.error || (lang === "zh" ? "登录失败" : "Sign-in failed") };
      }
      await refresh();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }, [refresh]);

  const logout = useCallback(async () => {
    await fetch("/api/admin", { method: "DELETE" });
    // 退出即忘掉当前会话：下次登录一律从新会话开始（刷新页面则仍然续上）
    forgetCurrentSession();
    setAuth({ checked: true, authenticated: false, username: undefined, role: undefined });
  }, []);

  /**
   * 空闲超时后的本地登出：只改本页状态，不删服务端 Cookie。
   * 因为可能只是这个标签页闲置，别的标签页还在用同一个会话；
   * 服务端 30 分钟无活动本来已判失效，留着的 Cookie 也无法再用。
   */
  const expireLocally = useCallback(() => {
    forgetCurrentSession();
    setAuth({ checked: true, authenticated: false, username: undefined, role: undefined });
  }, []);

  return {
    auth,
    role: auth.role,
    username: auth.username,
    isAdmin: canEdit(auth.role),
    canEdit: canEdit(auth.role),
    refresh,
    login,
    logout,
    expireLocally,
  };
}
