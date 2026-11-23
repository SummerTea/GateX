import { browserZone, isZone, offsetAt, offsetLabel } from './zoned'

/**
 * The zone the dashboards work in: the SERVER's (upstream's `server_timezone`, GET /settings/public). Upstream cuts
 * its days in the `timezone` it is sent and keys its hourly buckets by the zone of its database session, which is that
 * same zone; a browser in another zone would otherwise ask for one day and align buckets in another. Until the public
 * settings are known (or when they carry no usable zone) it is the browser's zone.
 */
let zone = browserZone()

export const getZone = (): string => zone

/** Set from the public settings; anything that is not a zone the runtime knows leaves the browser's. */
export function setServerZone(next: unknown): void {
  zone = isZone(next) ? next : browserZone()
}

/** The `timezone` of every dashboard read (it overrides the browser's that http.ts adds). */
export const withZone = <T extends object>(p: T): T & { timezone: string } => ({ ...p, timezone: zone })

/** `UTC+8` when the dashboard's zone is not the browser's (the offsets differ now), else ''. */
export function zoneNote(now = Date.now()): string {
  const browser = browserZone()
  if (browser === zone || offsetAt(now, browser) === offsetAt(now, zone)) return ''
  return offsetLabel(zone, now)
}
