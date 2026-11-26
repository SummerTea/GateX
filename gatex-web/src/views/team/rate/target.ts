import type { RateBinding } from '@/api/ratePolicies'

/** A member by its person, a key by its name (`#id` when the target is gone and nothing is known of it). */
export function targetName(b: RateBinding): string {
  if (b.target_type === 'api_key') return b.key_name || `#${b.target_id}`
  return b.display_name || b.email || `#${b.target_id}`
}
