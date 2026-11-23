import { browserZone } from '@/utils/zoned'

/** The IANA zone the mock server reports as `server_timezone` and cuts its days and buckets in (default: the process's, as one machine). */
let zone: string | null = null
export const mockServerZone = (): string => zone ?? browserZone()

/** Test hook: the server is in another zone than the browser. */
export function setMockServerTimezone(next: string | null): void {
  zone = next
}
