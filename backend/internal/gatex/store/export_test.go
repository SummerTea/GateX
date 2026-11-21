//go:build integration

package store

// SetLockChainHook installs a hook run between lockChain's path read and its
// locks, and returns a function that removes it.
func SetLockChainHook(f func()) (restore func()) {
	lockChainHook = f
	return func() { lockChainHook = nil }
}
