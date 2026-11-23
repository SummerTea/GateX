import { ref } from 'vue'
import { useFeaturesStore } from '@/stores/features'
import { setServerZone } from '@/utils/serverZone'

/**
 * Sets the zone the dashboards work in from the public settings, and says when it is known. A page builds its
 * window and its bucket grid in that zone, so it starts only when this is true (the router has usually read the
 * settings already: then it is true at once). When the settings cannot be read the browser's zone is used.
 */
export function useServerZone() {
  const features = useFeaturesStore()
  const ready = ref(false)
  const done = (): void => {
    setServerZone(features.serverTimezone)
    ready.value = true
  }
  if (features.loaded) done()
  else void features.ensure().finally(done)
  return { ready }
}
