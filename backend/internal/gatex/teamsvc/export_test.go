package teamsvc

// WithTestPasswordCost returns d with a (below-default) bcrypt cost, for tests
// only: production wiring cannot reach the unexported field.
func WithTestPasswordCost(d Deps, cost int) Deps {
	d.testOnlyPasswordCost = cost
	return d
}
