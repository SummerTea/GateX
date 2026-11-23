/** The ways into the request list: everything, only the failures, the slowest, the slowest to the first token. */
export const REQUEST_PRESETS = {
  all: { kind: 'all', sort: 'created_at_desc' },
  error: { kind: 'error', sort: 'created_at_desc' },
  duration: { kind: 'all', sort: 'duration_desc' },
  ttft: { kind: 'success', sort: 'ttft_desc' }
} as const
export type RequestPreset = keyof typeof REQUEST_PRESETS
