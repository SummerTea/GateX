package httpapi

import (
	"context"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/gatex/usage"
)

// North-bound model -> south-bound provider distribution, platform admin only
// (see usage/model_providers.go for the data and its limits).

// Both endpoints take start_time, end_time, timezone, model (required, the raw
// usage_logs.model column) and granularity (day|hour, default day). All
// percentiles are returned, so the page switches them without refetching.

func (a *API) modelProviders(c *gin.Context) {
	start, end, loc, ok := dashboardRange(c)
	if !ok {
		return
	}
	model, gran, ok := providerParams(c)
	if !ok {
		return
	}
	f := usage.DashboardFilter{Model: model}
	a.dashboardServe(c, dashboardKey("providers", start, end, loc, f, gran), func(ctx context.Context) (any, error) {
		return a.d.Usage.ModelProviders(ctx, start, end, model, gran)
	})
}

func (a *API) modelProviderDetail(c *gin.Context) {
	id, ok := pathID(c, "account_id")
	if !ok {
		return
	}
	start, end, loc, ok := dashboardRange(c)
	if !ok {
		return
	}
	model, gran, ok := providerParams(c)
	if !ok {
		return
	}
	f := usage.DashboardFilter{Model: model}
	a.dashboardServe(c, dashboardKey("provider-detail", start, end, loc, f, gran, id), func(ctx context.Context) (any, error) {
		return a.d.Usage.ProviderDetail(ctx, start, end, model, gran, id)
	})
}

func providerParams(c *gin.Context) (model, gran string, ok bool) {
	model, ok = queryText(c, "model", 200)
	if !ok {
		return "", "", false
	}
	if strings.TrimSpace(model) == "" {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "model is required")
		return "", "", false
	}
	gran = c.Query("granularity")
	switch gran {
	case "":
		gran = usage.GranularityDay
	case usage.GranularityDay, usage.GranularityHour:
	default:
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid granularity")
		return "", "", false
	}
	return model, gran, true
}

// errorDays: start_time, end_time, timezone, optional group_id and platform.
func (a *API) errorDays(c *gin.Context) {
	start, end, loc, ok := dashboardRange(c)
	if !ok {
		return
	}
	groupID, ok := queryID(c, "group_id")
	if !ok {
		return
	}
	platform, ok := queryText(c, "platform", 50)
	if !ok {
		return
	}
	platform = strings.TrimSpace(platform)
	f := usage.DashboardFilter{GroupID: groupID, Model: platform}
	a.dashboardServe(c, dashboardKey("error-days", start, end, loc, f), func(ctx context.Context) (any, error) {
		return a.d.Usage.ErrorDays(ctx, start, end, groupID, platform)
	})
}

func (a *API) activeMembers(c *gin.Context) {
	a.dashboardServe(c, "active-members", func(ctx context.Context) (any, error) {
		return a.d.Usage.ActiveMembers(ctx)
	})
}
