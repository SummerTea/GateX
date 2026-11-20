//go:build integration

package store_test

import (
	"os"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/gatex/internal/testharness"
)

func TestMain(m *testing.M) { os.Exit(testharness.Run(m)) }
