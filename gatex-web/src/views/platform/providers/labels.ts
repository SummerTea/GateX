import { i18n } from '@/i18n'

/** The console's account page (OAuth, import, proxies, TLS fingerprints, multi-protocol providers). */
export const CONSOLE_URL = '/console/admin/accounts'

/** The platforms of the upstream catalog (constants/platformCatalog.builtin.json), in the order the filter lists them. */
export const PLATFORMS = ['anthropic', 'openai', 'gemini', 'antigravity', 'grok', 'kimi', 'zhipu', 'deepseek', 'minimax', 'opencode_go', 'typesafe', 'command_code', 'cline'] as const

/** Account types the list can be filtered by. */
export const ACCOUNT_TYPES = ['apikey', 'oauth', 'setup-token', 'upstream', 'bedrock', 'service_account'] as const

/** Statuses the list can be filtered by: the stored ones and the runtime ones the server derives. */
export const STATUS_FILTERS = ['active', 'inactive', 'error', 'rate_limited', 'temp_unschedulable', 'unschedulable'] as const

const label = (prefix: string, id: string): string => {
  const { t, te } = i18n.global
  return te(`${prefix}.${id}`) ? t(`${prefix}.${id}`) : id
}

export const platformName = (id: string): string => label('platform.providers.platformName', id)
export const typeName = (id: string): string => label('platform.providers.typeName', id)
