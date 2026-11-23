/**
 * The status to show for a membership: the server's `display_status`, which is `removed` for a removed
 * membership and the effective status otherwise. (`effective_status` alone says whether the membership can
 * be used, and reads `disabled` for a removed one.) An answer without the field is read the same way.
 */
export function displayStatus(m: { display_status?: string; status: string; effective_status: string }): string {
  return m.display_status || (m.status === 'removed' ? 'removed' : m.effective_status)
}

/** One rule for the second line under a name: the e-mail is shown when there is a display name and it is not the e-mail itself. */
export const showEmailUnder = (name: string | null | undefined, email: string | null | undefined): boolean => !!name && !!email && name !== email
