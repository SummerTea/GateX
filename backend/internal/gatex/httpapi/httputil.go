package httpapi

import (
	"errors"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
)

const (
	// DefaultPageSize and MaxPageSize bound every list endpoint.
	DefaultPageSize = 20
	MaxPageSize     = 100
	// DefaultBodyLimit is the largest accepted request body.
	DefaultBodyLimit int64 = 64 << 10
	// MaxGroupIDs bounds PUT /teams/:id/groups.
	MaxGroupIDs = 1000
)

// parseID parses a path or query id strictly: digits only, positive, within int64.
func parseID(raw string) (int64, bool) {
	if raw == "" || len(raw) > 19 {
		return 0, false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return 0, false
		}
	}
	v, err := strconv.ParseUint(raw, 10, 63)
	if err != nil || v == 0 {
		return 0, false
	}
	return int64(v), true
}

// pathID reads a strict positive id from the route; on failure it answers 400.
func pathID(c *gin.Context, name string) (int64, bool) {
	id, ok := parseID(c.Param(name))
	if !ok {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid "+name)
		return 0, false
	}
	return id, true
}

// pageParams is a validated page request.
type pageParams struct {
	Page, Size int
}

func (p pageParams) store() store.Page {
	return store.Page{Limit: p.Size, Offset: (p.Page - 1) * p.Size}
}

// parsePage reads page / page_size. Non-numeric or non-positive values are
// rejected; a page size above MaxPageSize is capped.
func parsePage(c *gin.Context) (pageParams, bool) {
	p := pageParams{Page: 1, Size: DefaultPageSize}
	if raw := c.Query("page"); raw != "" {
		v, ok := parseID(raw)
		if !ok || v > math.MaxInt32 {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid page")
			return p, false
		}
		p.Page = int(v)
	}
	if raw := c.Query("page_size"); raw != "" {
		v, ok := parseID(raw)
		if !ok {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid page_size")
			return p, false
		}
		if v > MaxPageSize {
			v = MaxPageSize
		}
		p.Size = int(v)
	}
	return p, true
}

// bindJSON decodes and validates the request body into dst. It answers 413 for
// an oversized body and 400 for anything else wrong with it.
func bindJSON(c *gin.Context, dst any) bool {
	if err := c.ShouldBindJSON(dst); err != nil {
		return bindFailed(c, err)
	}
	return true
}

// bindOptionalJSON is bindJSON for endpoints whose body may be empty.
func bindOptionalJSON(c *gin.Context, dst any) bool {
	if c.Request.ContentLength == 0 {
		return true
	}
	if err := c.ShouldBindJSON(dst); err != nil {
		if errors.Is(err, io.EOF) {
			return true
		}
		return bindFailed(c, err)
	}
	return true
}

func bindFailed(c *gin.Context, err error) bool {
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		failReason(c, http.StatusRequestEntityTooLarge, ReasonBodyTooLarge, "request body too large")
		return false
	}
	failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid request body")
	return false
}

// parseTimeParam parses an RFC 3339 instant or a YYYY-MM-DD date in loc.
// dateOnly reports the second form.
func parseTimeParam(raw string, loc *time.Location) (t time.Time, dateOnly bool, err error) {
	if t, err = time.Parse(time.RFC3339, raw); err == nil {
		return t, false, nil
	}
	t, err = time.ParseInLocation("2006-01-02", raw, loc)
	return t, true, err
}

// namedLocation resolves an IANA zone name. "Local" is refused: it would mean
// the server's own zone, which is nothing a client may select or learn.
func namedLocation(tz string) (*time.Location, bool) {
	if tz == "" || len(tz) > 64 || strings.EqualFold(tz, "Local") {
		return nil, false
	}
	loc, err := time.LoadLocation(tz)
	return loc, err == nil
}

// queryLocation honours the frontend's `timezone` query parameter for
// date-only values; anything unknown falls back to UTC.
func queryLocation(c *gin.Context) *time.Location {
	if loc, ok := namedLocation(strings.TrimSpace(c.Query("timezone"))); ok {
		return loc
	}
	return time.UTC
}

// strictLocation is queryLocation for the endpoints that answer 400 for a
// timezone they do not know instead of silently using UTC. Absent is UTC.
func strictLocation(c *gin.Context) (*time.Location, bool) {
	tz := strings.TrimSpace(c.Query("timezone"))
	if tz == "" {
		return time.UTC, true
	}
	loc, ok := namedLocation(tz)
	if !ok {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid timezone")
	}
	return loc, ok
}

// queryBool reads a boolean flag ("1", "true"); absent is false.
func queryBool(c *gin.Context, name string) (bool, bool) {
	switch strings.ToLower(c.Query(name)) {
	case "", "0", "false":
		return false, true
	case "1", "true":
		return true, true
	}
	failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid "+name)
	return false, false
}
