//go:build unit

package gatex

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/bootstrap"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// bootstrap mirrors upstream's constants. The key format and the JSON shape
// are verified by reading the written row back through upstream's own reader
// (bootstrap/compliance_test.go).
// bootstrap mirrors upstream's compliance constants (it may not import
// internal/service); this fails when upstream changes them.
func TestComplianceConstantsMirrorUpstream(t *testing.T) {
	require.Equal(t, service.AdminComplianceVersion, bootstrap.ComplianceVersion, "a new notice version must be reviewed: initialization records the CURRENT one")
	require.Equal(t, service.AdminComplianceDocumentPathZH, bootstrap.ComplianceDocumentZH)
	require.Equal(t, service.AdminComplianceDocumentPathEN, bootstrap.ComplianceDocumentEN)
}
