/** `sk-abcdef…wxyz` -> `sk-…wxyz`. Short or empty values collapse to dots so nothing meaningful leaks. */
export function maskSecret(value: string): string {
  if (!value) return ''
  if (value.length <= 8) return '••••'
  const prefix = /^[A-Za-z]{1,8}-/.exec(value)?.[0] ?? ''
  return `${prefix}…${value.slice(-4)}`
}
