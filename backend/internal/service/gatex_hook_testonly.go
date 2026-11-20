//go:build unit || integration

package service

// SetGatexTokenGuardRequired sets the fail-closed flag explicitly. It exists only
// in unit and integration test builds so tests can restore the default; it is
// not compiled into production binaries.
func SetGatexTokenGuardRequired(required bool) { gatexGuardRequired.Store(required) }
