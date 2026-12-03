/** "jane.doe@domain.com" -> "j***@domain.com". Anything that is not an email becomes "***". */
export function maskEmail(value: string): string {
  const email = value.trim();
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  return `${email[0]}***${email.slice(at)}`;
}

/** Mask a ";" or ","-separated recipient list. */
export function maskRecipients(list: string): string[] {
  return list
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(maskEmail);
}
