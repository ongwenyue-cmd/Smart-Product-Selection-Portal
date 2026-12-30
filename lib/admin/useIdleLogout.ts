"use client";

import { useEffect, useRef } from "react";

/**
 * 无操作自动退出（与服务端 IDLE_TTL_SECONDS 对齐，均为 30 分钟）。
 *
 * 两条线各管一件事：
 * 1) 有操作 → 节流打一次 /api/admin，让服务端把「最后活动」推到当前（滑动续期）；
 * 2) 无操作满 30 分钟 → 先问一次服务端（?probe=1，不续签）：
 *    - 服务端说还有效：说明别的标签页在操作，重置本页计时，不踢人；
 *    - 服务端说无效：本页立即回登录页并提示原因。
 * 服务端仍是最终裁判：即使前端被绕过，30 分钟没活动后任何鉴权请求一律 401。
 */
const IDLE_MS = 30 * 60 * 1000;
/** 活动时最多每分钟续签一次，避免每动一下就写 Set-Cookie */
const PING_GAP_MS = 60 * 1000;
/** 空闲检查粒度 */
const CHECK_MS = 20 * 1000;

export function useIdleLogout(active: boolean, onIdle: () => void) {
  const onIdleRef = useRef(onIdle);
  onIdleRef.current = onIdle;

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let lastActivity = Date.now();
    let lastPing = Date.now();
    let checking = false;

    const ping = () => {
      const now = Date.now();
      if (now - lastPing < PING_GAP_MS) return;
      lastPing = now;
      fetch("/api/admin", { cache: "no-store" }).catch(() => {
        /* 网络抖动不当作退出 */
      });
    };

    const mark = () => {
      lastActivity = Date.now();
      ping();
    };

    const events: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"];
    events.forEach((name) => window.addEventListener(name, mark, { passive: true }));
    const onVisible = () => {
      if (document.visibilityState === "visible") mark();
    };
    document.addEventListener("visibilitychange", onVisible);

    const timer = window.setInterval(async () => {
      if (stopped || checking) return;
      if (Date.now() - lastActivity < IDLE_MS) return;
      checking = true;
      try {
        const r = await fetch("/api/admin?probe=1", { cache: "no-store" });
        const d = (await r.json()) as { authenticated?: boolean };
        if (stopped) return;
        if (d.authenticated) {
          // 别的标签页还在用，会话仍然有效：只重置本页计时
          lastActivity = Date.now();
        } else {
          stopped = true;
          onIdleRef.current();
        }
      } catch {
        /* 探测失败（断网等）不下结论，下一轮再试 */
      } finally {
        checking = false;
      }
    }, CHECK_MS);

    return () => {
      stopped = true;
      window.clearInterval(timer);
      events.forEach((name) => window.removeEventListener(name, mark));
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active]);
}
