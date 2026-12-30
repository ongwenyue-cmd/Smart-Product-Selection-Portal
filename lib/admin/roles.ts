/** 三级权限：超管全权限 / 工程师可切模式与模型但不可编辑 / 用户仅客户模式 */
export type UserRole = "super_admin" | "engineer" | "user";

export const ROLES: UserRole[] = ["super_admin", "engineer", "user"];

export const roleLabel = (role: UserRole | undefined, lang: "zh" | "en" = "zh"): string => {
  if (role === "super_admin") return lang === "zh" ? "一级权限" : "Level 1";
  if (role === "engineer") return lang === "zh" ? "二级权限" : "Level 2";
  if (role === "user") return lang === "zh" ? "三级权限" : "Level 3";
  return lang === "zh" ? "未登录" : "Signed out";
};

/** 可进入工程师模式：超管 + 工程师 */
export const canEngineerMode = (role?: UserRole) => role === "super_admin" || role === "engineer";
/** 可打开模型清单并切换：超管 + 工程师 */
export const canSwitchModel = (role?: UserRole) => role === "super_admin" || role === "engineer";
/** 可编辑知识库/角色设定/用户管理：仅超管 */
export const canEdit = (role?: UserRole) => role === "super_admin";
