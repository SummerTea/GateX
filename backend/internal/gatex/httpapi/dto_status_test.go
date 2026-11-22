//go:build unit

package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"
)

// effective_status stays what the upstream row must be (the projection's
// value); display_status describes the membership and says "removed".
func TestMemberViewDisplayStatus(t *testing.T) {
	for _, c := range []struct {
		member, effective, display string
	}{
		{domain.StatusActive, domain.StatusActive, domain.StatusActive},
		{domain.StatusActive, domain.StatusDisabled, domain.StatusDisabled}, // person, team or ancestor is off
		{domain.StatusDisabled, domain.StatusDisabled, domain.StatusDisabled},
		{domain.StatusRemoved, domain.StatusDisabled, domain.StatusRemoved},
	} {
		v := teamsvc.MemberView{Member: domain.Member{Status: c.member}, EffectiveStatus: c.effective}
		raw, err := json.Marshal(toMemberView(v))
		require.NoError(t, err)
		var got map[string]any
		require.NoError(t, json.Unmarshal(raw, &got))
		require.Equal(t, []any{c.member, c.effective, c.display}, []any{got["status"], got["effective_status"], got["display_status"]})
	}
	// The limits item embeds the same view.
	raw, err := json.Marshal(toMemberLimits(teamsvc.MemberLimits{MemberView: teamsvc.MemberView{
		Member: domain.Member{Status: domain.StatusRemoved}, EffectiveStatus: domain.StatusDisabled}}))
	require.NoError(t, err)
	require.Contains(t, string(raw), `"display_status":"removed"`)
	require.Contains(t, string(raw), `"effective_status":"disabled"`)
}
