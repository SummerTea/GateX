package store

import (
	"strconv"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
)

func itoa(n int) string { return strconv.Itoa(n) }

// validScope rejects malformed scope paths before they reach LIKE patterns.
func validScope(scopePath string) error { return domain.ValidatePath(scopePath) }
