package httpapi

import (
	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/gatex/catalog"
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
)

// GET /admin/catalog/serving: the public group and the models it serves now,
// with the sources of each (catalog.Service.Serving says what "now" means).
// Platform administrator only (the /admin group's guards); read only, so the
// audit middleware has nothing to record. The ops page's 并发 / 排队 card
// lists these models under the public group and their sources as providers.

type catalogServingSourceDTO struct {
	AccountID int64 `json:"account_id"`
	// AccountName is "" when the account no longer exists.
	AccountName string `json:"account_name"`
	// ProviderKind is self_hosted or vendor; "" (with VendorName "") when the
	// account is no longer a model provider.
	ProviderKind  string `json:"provider_kind"`
	VendorName    string `json:"vendor_name"`
	UpstreamModel string `json:"upstream_model"`
	Enabled       bool   `json:"enabled"`
}

type catalogServingModelDTO struct {
	ID          int64  `json:"id"`
	Code        string `json:"code"`
	Platform    string `json:"platform"`
	DisplayName string `json:"display_name"`
	Status      string `json:"status"`
	// PendingAction: "" none, publish (a newer version is queued; the sources
	// are the version serving meanwhile), delist (a delist not complete yet; a
	// reconciliation takes the model off the allowlist first thing, so it may
	// no longer take requests).
	PendingAction string                    `json:"pending_action"`
	Sources       []catalogServingSourceDTO `json:"sources"`
}

type catalogServingDTO struct {
	// GroupID is the public group, null before the first publication.
	GroupID *int64                   `json:"group_id"`
	Models  []catalogServingModelDTO `json:"models"`
}

func toCatalogServing(s *catalog.Serving) catalogServingDTO {
	out := catalogServingDTO{GroupID: s.GroupID, Models: make([]catalogServingModelDTO, 0, len(s.Models))}
	for _, m := range s.Models {
		dto := catalogServingModelDTO{ID: m.ID, Code: m.Code, Platform: m.Platform, DisplayName: m.DisplayName, Status: m.Status,
			PendingAction: m.PendingAction, Sources: make([]catalogServingSourceDTO, 0, len(m.Sources))}
		for _, x := range m.Sources {
			dto.Sources = append(dto.Sources, catalogServingSourceDTO{AccountID: x.AccountID, AccountName: x.AccountName,
				ProviderKind: x.ProviderKind, VendorName: x.VendorName, UpstreamModel: x.UpstreamModel, Enabled: x.Enabled})
		}
		out.Models = append(out.Models, dto)
	}
	return out
}

func (a *API) catalogServing(c *gin.Context) {
	s, err := a.d.Catalog.Serving(c.Request.Context())
	if err != nil {
		catalogFail(c, err)
		return
	}
	response.Success(c, toCatalogServing(s))
}
