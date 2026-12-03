//go:build unit

package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/catalog"
)

// The wire shape of GET /admin/catalog/serving: a group that is not there yet
// is null, lists are never null (the card reads them without guards), and a
// source keeps what the catalog read, empty strings included.
func TestCatalogServingDTO(t *testing.T) {
	raw, err := json.Marshal(toCatalogServing(&catalog.Serving{}))
	require.NoError(t, err)
	require.JSONEq(t, `{"group_id":null,"models":[]}`, string(raw))

	gid := int64(41)
	raw, err = json.Marshal(toCatalogServing(&catalog.Serving{GroupID: &gid, Models: []catalog.ServingModel{
		{ID: 3, Code: "glm-5.3", Platform: "openai", DisplayName: "GLM-5.3", Status: "published", PendingAction: "delist", Sources: []catalog.ServingSource{
			{AccountID: 14, AccountName: "glm-selfhost", ProviderKind: "self_hosted", UpstreamModel: "glm-5.3", Enabled: true},
			{AccountID: 5, ProviderKind: "", UpstreamModel: "zai-org/GLM-5.3", Enabled: false},
		}},
		{ID: 4, Code: "glm-5.3-flash", Platform: "openai", Status: "published"},
	}}))
	require.NoError(t, err)
	require.JSONEq(t, `{"group_id":41,"models":[
  {"id":3,"code":"glm-5.3","platform":"openai","display_name":"GLM-5.3","status":"published","pending_action":"delist","sources":[
    {"account_id":14,"account_name":"glm-selfhost","provider_kind":"self_hosted","vendor_name":"","upstream_model":"glm-5.3","enabled":true},
    {"account_id":5,"account_name":"","provider_kind":"","vendor_name":"","upstream_model":"zai-org/GLM-5.3","enabled":false}]},
  {"id":4,"code":"glm-5.3-flash","platform":"openai","display_name":"","status":"published","pending_action":"","sources":[]}]}`, string(raw))
}
