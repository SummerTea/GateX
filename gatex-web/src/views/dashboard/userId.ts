/** The upstream user id of a route parameter: a positive decimal integer and nothing else (`-5`, `0x10`, `1e3`, `007`, ` 5` are not ids); 0 when it is not one. */
export function userIdOf(param: unknown): number {
  const raw = String(Array.isArray(param) ? param[0] : (param ?? ''))
  if (!/^[1-9]\d*$/.test(raw)) return 0
  const n = Number(raw)
  return Number.isSafeInteger(n) ? n : 0
}
