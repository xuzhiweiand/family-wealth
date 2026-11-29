/** 邮箱校验与脱敏展示 */

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_PATTERN.test(email.trim());
}

/** xuzhiwei@qq.com → xuz***wei@qq.com */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return email;
  if (local.length <= 6) return `${local.slice(0, 1)}***@${domain}`;
  return `${local.slice(0, 3)}***${local.slice(-3)}@${domain}`;
}
