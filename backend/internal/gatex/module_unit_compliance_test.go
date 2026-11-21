//go:build unit

package gatex

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/bootstrap"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// bootstrap mirrors upstream's compliance constants (it may not import
// internal/service); this fails when upstream changes them.
func TestComplianceConstantsMirrorUpstream(t *testing.T) {
	require.Equal(t, service.AdminComplianceVersion, bootstrap.ComplianceVersion, "a new notice version must be reviewed: initialization records the CURRENT one")
	require.Equal(t, service.AdminComplianceDocumentPathZH, bootstrap.ComplianceDocumentZH)
	require.Equal(t, service.AdminComplianceDocumentPathEN, bootstrap.ComplianceDocumentEN)
	require.Equal(t, "admin_compliance_acknowledgement:7", bootstrap.ComplianceKey(7))
	var ack service.AdminComplianceAcknowledgement
	require.NoError(t, json.Unmarshal([]byte(`{"version":"`+bootstrap.ComplianceVersion+`"}`), &ack))
}
