import type { Lang } from "@/lib/types";

/**
 * 服务端读取界面语言：优先自定义头 x-ui-lang（前端 fetch 统一带上），
 * 其次 URL 上的 ?lang=；都没有则按中文处理。
 */
export function reqLang(req: Request): Lang {
  const header = req.headers.get("x-ui-lang");
  if (header === "en" || header === "zh") return header;
  try {
    const q = new URL(req.url).searchParams.get("lang");
    return q === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
}

/** 按语言二选一，避免各处重复写三元表达式 */
export function pick(lang: Lang, zh: string, en: string): string {
  return lang === "en" ? en : zh;
}
