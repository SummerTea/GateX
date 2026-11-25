/**
 * Upstream settings GateX reads: the public settings and, for the platform administrator, the admin settings.
 * The few switches GateX edits go through its own per-key endpoint (系统设置), never through upstream's
 * whole-object PUT /admin/settings.
 */
import { http } from './http'

/** The part of upstream's PublicSettings (dto/settings.go) GateX uses; GET /settings/public needs no login. */
export interface PublicSettingsLite {
  payment_enabled: boolean
  risk_control_enabled: boolean
  backend_mode_enabled: boolean
  model_plaza_enabled: boolean
  channel_monitor_enabled: boolean
  available_channels_enabled: boolean
  /** Members may see their failed requests (GET /usage/errors answers 403 while off). */
  allow_user_view_error_requests?: boolean
  /** The IANA zone of the server (dto.PublicSettings.ServerTimezone): the zone upstream cuts its days and keys its buckets in. */
  server_timezone?: string
}

export async function getPublicSettings(signal?: AbortSignal): Promise<PublicSettingsLite> {
  return (await http.get<PublicSettingsLite>('/settings/public', { signal })).data
}

/** The part of upstream's SystemSettings (GET /admin/settings, administrators only) that holds flags not in the public settings. */
export interface AdminSettingsLite extends PublicSettingsLite {
  ops_monitoring_enabled: boolean
}

/**
 * `passive`: a background read (the menu's flags). A 423 "compliance not acknowledged" then only fails the
 * read; it does not take the administrator to the confirmation page as a page's own request would.
 */
export async function getAdminSettings(signal?: AbortSignal, opts: { passive?: boolean } = {}): Promise<AdminSettingsLite> {
  return (await http.get<AdminSettingsLite>('/admin/settings', { signal, skipComplianceRedirect: opts.passive === true })).data
}

/** The upstream switches 系统设置 edits (backend internal/gatex/syssettings), in page order. */
export const SYSTEM_SWITCHES = ['model_plaza_enabled', 'ops_monitoring_enabled', 'allow_user_view_error_requests'] as const
export type SystemSwitchKey = (typeof SYSTEM_SWITCHES)[number]
export type SystemSwitches = Record<SystemSwitchKey, boolean>

/** The answer of GET and PATCH /gatex/admin/settings (httpapi/handlers_settings.go systemSettingsView). */
export interface SystemSwitchesView {
  values: SystemSwitches
  /** Switches a server config overrides (ops.enabled=false turns ops monitoring off whatever is stored). */
  locked: SystemSwitchKey[]
}

/** GET /gatex/admin/settings: every switch, as upstream parses it. */
export async function getSystemSwitches(signal?: AbortSignal): Promise<SystemSwitchesView> {
  return (await http.get<SystemSwitchesView>('/gatex/admin/settings', { signal })).data
}

/** PATCH /gatex/admin/settings: writes only the keys given; the answer is every switch after the write. */
export async function setSystemSwitches(patch: Partial<SystemSwitches>): Promise<SystemSwitchesView> {
  return (await http.patch<SystemSwitchesView>('/gatex/admin/settings', patch)).data
}
