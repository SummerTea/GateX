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

// errorSummary: start_time, end_time, timezone, granularity (default day), and
// the optional group_id, platform (the ops page's filters) and model (the
// dashboard's, the raw ops_error_logs.model column). The granularity is
// checked by the service against the shared bucket formats (usage.bucketFormat,
// ErrInvalidGranularity → 400): every granularity the dashboard's buckets know
// is one here, without a list of its own.
func (a *API) errorSummary(c *gin.Context) {
	start, end, loc, ok := dashboardRange(c)
	if !ok {
		return
	}
	gran := c.Query("granularity")
	if gran == "" {
		gran = usage.GranularityDay
	}
	var f usage.ErrorSummaryFilter
	if f.GroupID, ok = queryID(c, "group_id"); !ok {
		return
	}
	if f.Platform, ok = queryText(c, "platform", 50); !ok {
		return
	}
	if f.Model, ok = queryText(c, "model", 200); !ok {
		return
	}
	f.Platform, f.Model = strings.ToLower(strings.TrimSpace(f.Platform)), strings.TrimSpace(f.Model)
	key := dashboardKey("error-summary", start, end, loc, usage.DashboardFilter{GroupID: f.GroupID, Model: f.Model}, gran, f.Platform)
	a.dashboardServe(c, key, func(ctx context.Context) (any, error) {
		return a.d.Usage.ErrorSummary(ctx, start, end, gran, f)
	})
}

func (a *API) activeMembers(c *gin.Context) {
	a.dashboardServe(c, "active-members", func(ctx context.Context) (any, error) {
		return a.d.Usage.ActiveMembers(ctx)
	})
}
