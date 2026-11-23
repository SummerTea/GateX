/** Upstream settings GateX reads (read-only): the public settings and, for the platform administrator, the admin settings. */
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
