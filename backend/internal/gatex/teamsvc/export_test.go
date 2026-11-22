package teamsvc

// SetPurgeHookForTest runs fn at the start of every purgeMember (between the
// caller's checks and the purge's own decision) and returns a restore function.
func SetPurgeHookForTest(fn func(memberID int64)) func() {
	old := purgeHook
	purgeHook = fn
	return func() { purgeHook = old }
}

// SetPurgeCrashHookForTest runs fn between a committed purge claim and the
// upstream delete; a non-nil error stops the purge there, as a crash would.
func SetPurgeCrashHookForTest(fn func(memberID int64) error) func() {
	old := purgeCrashHook
	purgeCrashHook = fn
	return func() { purgeCrashHook = old }
}

// WithTestPasswordCost returns d with a (below-default) bcrypt cost, for tests
// only: production wiring cannot reach the unexported field.
func WithTestPasswordCost(d Deps, cost int) Deps {
	d.testOnlyPasswordCost = cost
	return d
}
