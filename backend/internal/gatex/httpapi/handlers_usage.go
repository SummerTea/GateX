package httpapi

import (
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/gatex/usage"
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
)

// usageRange reads start / end: RFC 3339 instants or YYYY-MM-DD dates in the
// `timezone` query parameter's zone (UTC by default); a date-only end includes
// that day. They go together. When both are absent the last 30 days apply,
// unless the endpoint requires a range. loc is the zone date-only values are
// read in.
func usageRange(c *gin.Context, required bool, loc *time.Location) (start, end time.Time, ok bool) {
	rs, re := c.Query("start"), c.Query("end")
	switch {
	case rs == "" && re == "" && required:
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "start and end are required")
		return start, end, false
	case rs == "" && re == "":
		end = time.Now().UTC()
		return end.Add(-defaultUsageWindow), end, true
	case rs == "" || re == "":
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "start and end go together")
		return start, end, false
	}
	var err error
	if start, _, err = parseTimeParam(rs, loc); err != nil {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid start")
		return start, end, false
	}
	var dateOnly bool
	if end, dateOnly, err = parseTimeParam(re, loc); err != nil {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid end")
		return start, end, false
	}
	if dateOnly {
		end = end.AddDate(0, 0, 1)
	}
	return start, end, true
}

// queryID reads an optional strict positive id; absent is 0.
func queryID(c *gin.Context, name string) (int64, bool) {
	raw := c.Query(name)
	if raw == "" {
		return 0, true
	}
	id, ok := parseID(raw)
	if !ok {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid "+name)
	}
	return id, ok
}

// queryText reads an optional exact-match text filter of at most max characters.
func queryText(c *gin.Context, name string, max int) (string, bool) {
	v := strings.TrimSpace(c.Query(name))
	if utf8.RuneCountInString(v) > max || !utf8.ValidString(v) || strings.ContainsRune(v, 0) {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid "+name)
		return "", false
	}
	return v, true
}

// recordFilter reads the usage-record filters.
func recordFilter(c *gin.Context) (f usage.RecordFilter, ok bool) {
	if f.MemberID, ok = queryID(c, "member_id"); !ok {
		return f, false
	}
	if f.APIKeyID, ok = queryID(c, "api_key_id"); !ok {
		return f, false
	}
	if f.GroupID, ok = queryID(c, "group_id"); !ok {
		return f, false
	}
	if f.Model, ok = queryText(c, "model", 200); !ok {
		return f, false
	}
	if f.RequestID, ok = queryText(c, "request_id", 255); !ok {
		return f, false
	}
	if c.Query("stream") != "" {
		v, ok := queryBool(c, "stream")
		if !ok {
			return f, false
		}
		f.Stream = &v
	}
	if raw := c.Query("billing_type"); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 8)
		if err != nil || v < 0 {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid billing_type")
			return f, false
		}
		bt := int8(v)
		f.BillingType = &bt
	}
	return f, true
}

func (a *API) usageRecords(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	q := usage.RecordQuery{Cursor: c.Query("cursor")}
	if q.Subtree, ok = queryBool(c, "subtree"); !ok {
		return
	}
	if q.WithTotal, ok = queryBool(c, "with_total"); !ok {
		return
	}
	loc, ok := strictLocation(c)
	if !ok {
		return
	}
	if q.Start, q.End, ok = usageRange(c, true, loc); !ok {
		return
	}
	if q.Filter, ok = recordFilter(c); !ok {
		return
	}
	switch c.Query("sort_order") {
	case "", "desc":
	case "asc":
		q.Asc = true
	default:
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid sort_order")
		return
	}
	if raw := c.Query("page_size"); raw != "" {
		v, ok := parseID(raw)
		if !ok {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid page_size")
			return
		}
		q.PageSize = int(min(v, usage.MaxRecordPageSize))
	}
	sc := scopeOf(c)
	res, err := a.d.Usage.Records(c.Request.Context(), sc.Actor.Scope(), sc.Platform, id, q)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, res)
}

func (a *API) usageRecord(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	sc := scopeOf(c)
	res, err := a.d.Usage.Record(c.Request.Context(), sc.Actor.Scope(), sc.Platform, id)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, res)
}

func (a *API) usageTrend(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	sub, ok := queryBool(c, "subtree")
	if !ok {
		return
	}
	gran := c.Query("granularity")
	switch gran {
	case "":
		gran = usage.GranularityDay
	case usage.GranularityDay, usage.GranularityHour:
	default:
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid granularity")
		return
	}
	loc, ok := strictLocation(c)
	if !ok {
		return
	}
	start, end, ok := usageRange(c, false, loc)
	if !ok {
		return
	}
	sc := scopeOf(c)
	res, err := a.d.Usage.Trend(c.Request.Context(), sc.Actor.Scope(), sc.Platform, id, sub, start, end, gran, loc)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, res)
}

func (a *API) usageModels(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	sub, ok := queryBool(c, "subtree")
	if !ok {
		return
	}
	loc, ok := strictLocation(c)
	if !ok {
		return
	}
	start, end, ok := usageRange(c, false, loc)
	if !ok {
		return
	}
	sc := scopeOf(c)
	res, err := a.d.Usage.Models(c.Request.Context(), sc.Actor.Scope(), sc.Platform, id, sub, start, end)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, res)
}
