import crypto from "node:crypto";

/** 本地 SVG 图形验证码：答案只存服务端内存，Cookie 里只放随机 id */
export const CAPTCHA_COOKIE = "portal_captcha";
export const CAPTCHA_TTL_SECONDS = 300;

const CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const COLORS = ["#003087", "#0a5a95", "#a85f06", "#1b2733"];
const store = new Map<string, { answer: string; exp: number }>();
const attempts = new Map<string, { fails: number; lockedUntil: number }>();

const rand = (max: number) => crypto.randomInt(max);
const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function renderSvg(answer: string): string {
  const w = 128;
  const h = 42;
  const chars = answer.split("").map((ch, i) => {
    const x = 15 + i * 27;
    const y = 29 + rand(4);
    const rotate = rand(29) - 14;
    const size = 20 + rand(4);
    const color = COLORS[rand(COLORS.length)];
    return `<text x="${x}" y="${y}" transform="rotate(${rotate} ${x} ${y})" font-family="Arial, Helvetica, sans-serif" font-size="${size}" font-weight="700" fill="${color}">${escapeXml(ch)}</text>`;
  }).join("");
  const lines = Array.from({ length: 4 }, () => {
    const x1 = rand(w); const y1 = rand(h); const x2 = rand(w); const y2 = rand(h);
    const color = COLORS[rand(COLORS.length)];
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-opacity="0.35" stroke-width="1.2"/>`;
  }).join("");
  const dots = Array.from({ length: 18 }, () =>
    `<circle cx="${rand(w)}" cy="${rand(h)}" r="1" fill="#5f7080" fill-opacity="0.4"/>`
  ).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#f5f8fa" stroke="#d5e3f0"/>${lines}${dots}${chars}</svg>`;
}

export function createCaptcha(): { id: string; svg: string } {
  const now = Date.now();
  for (const [key, value] of store) {
    if (value.exp < now) store.delete(key);
  }
  const id = crypto.randomUUID();
  const answer = Array.from({ length: 4 }, () => CHARS[rand(CHARS.length)]).join("");
  store.set(id, { answer, exp: now + CAPTCHA_TTL_SECONDS * 1000 });
  return { id, svg: renderSvg(answer) };
}

/** 验证码一次性使用：无论对错都删除，防止重放 */
export function verifyCaptcha(id: string, input: string): boolean {
  if (!id || !input) return false;
  const hit = store.get(id);
  store.delete(id);
  if (!hit || hit.exp < Date.now()) return false;
  return hit.answer.toLowerCase() === input.trim().toLowerCase();
}

export function loginGuard(ip: string): { locked: boolean; waitSeconds: number } {
  const hit = attempts.get(ip);
  if (!hit) return { locked: false, waitSeconds: 0 };
  if (hit.lockedUntil > 0) {
    if (hit.lockedUntil <= Date.now()) {
      attempts.delete(ip);
      return { locked: false, waitSeconds: 0 };
    }
    return { locked: true, waitSeconds: Math.ceil((hit.lockedUntil - Date.now()) / 1000) };
  }
  return { locked: false, waitSeconds: 0 };
}

/** 账号密码错误才计入失败；验证码错误不计入，避免误锁正常用户 */
export function recordLoginFailure(ip: string): { fails: number; waitSeconds: number } {
  const now = Date.now();
  const hit = attempts.get(ip) || { fails: 0, lockedUntil: 0 };
  if (hit.lockedUntil > now) return { fails: hit.fails, waitSeconds: Math.ceil((hit.lockedUntil - now) / 1000) };
  const fails = hit.fails + 1;
  const lockedUntil = fails >= 5 ? now + 15 * 60 * 1000 : 0;
  attempts.set(ip, { fails, lockedUntil });
  return { fails, waitSeconds: Math.ceil((lockedUntil - now) / 1000) };
}

export function clearLoginFailures(ip: string): void {
  attempts.delete(ip);
}
