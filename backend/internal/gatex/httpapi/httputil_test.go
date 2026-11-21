//go:build unit

package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestParseID(t *testing.T) {
	for in, want := range map[string]int64{"1": 1, "42": 42, "9223372036854775807": 9223372036854775807} {
		got, ok := parseID(in)
		require.True(t, ok, in)
		require.Equal(t, want, got)
	}
	for _, bad := range []string{"", "0", "-1", "+1", "01x", "1.5", " 1", "1 ", "9223372036854775808", "99999999999999999999", "0x10", "１２"} {
		_, ok := parseID(bad)
		require.False(t, ok, "%q", bad)
	}
}

func ginCtx(query string) (*gin.Context, *httptest.ResponseRecorder) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/x?"+query, nil)
	return c, w
}

func TestParsePage(t *testing.T) {
	c, _ := ginCtx("")
	p, ok := parsePage(c)
	require.True(t, ok)
	require.Equal(t, pageParams{Page: 1, Size: DefaultPageSize}, p)
	require.Equal(t, 0, p.store().Offset)

	c, _ = ginCtx("page=3&page_size=500")
	p, ok = parsePage(c)
	require.True(t, ok)
	require.Equal(t, MaxPageSize, p.Size, "page size is capped")
	require.Equal(t, 2*MaxPageSize, p.store().Offset)

	for _, q := range []string{"page=0", "page=-1", "page=x", "page_size=0", "page_size=-5", "page=9999999999999"} {
		c, w := ginCtx(q)
		_, ok := parsePage(c)
		require.False(t, ok, q)
		require.Equal(t, 400, w.Code, q)
	}
}

func TestIdempotencyKeyPrecedence(t *testing.T) {
	cases := []struct {
		header, body, want string
		err                bool
	}{
		{"", "", "", false},
		{"h-1", "", "h-1", false},
		{"", "b-1", "b-1", false},
		{"k", "k", "k", false},
		{"  k ", "k", "k", false},
		{"h-1", "b-1", "", true},
	}
	for _, tc := range cases {
		got, err := idempotencyKey(tc.header, tc.body)
		require.Equal(t, tc.err, err != nil, "%+v", tc)
		require.Equal(t, tc.want, got, "%+v", tc)
	}
}

func TestParseTimeParam(t *testing.T) {
	loc, err := time.LoadLocation("Asia/Shanghai")
	require.NoError(t, err)
	got, dateOnly, err := parseTimeParam("2026-11-21", loc)
	require.NoError(t, err)
	require.True(t, dateOnly)
	require.Equal(t, time.Date(2026, 11, 20, 16, 0, 0, 0, time.UTC), got.UTC())
	got, dateOnly, err = parseTimeParam("2026-11-21T10:00:00Z", loc)
	require.NoError(t, err)
	require.False(t, dateOnly)
	require.Equal(t, 10, got.UTC().Hour())
	_, _, err = parseTimeParam("yesterday", loc)
	require.Error(t, err)
}

func TestQueryBool(t *testing.T) {
	for q, want := range map[string]bool{"": false, "subtree=1": true, "subtree=true": true, "subtree=0": false, "subtree=false": false} {
		c, _ := ginCtx(q)
		got, ok := queryBool(c, "subtree")
		require.True(t, ok, q)
		require.Equal(t, want, got, q)
	}
	c, w := ginCtx("subtree=maybe")
	_, ok := queryBool(c, "subtree")
	require.False(t, ok)
	require.Equal(t, 400, w.Code)
}

func TestBindJSONOversize(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(BodyLimit(64))
	r.POST("/x", func(c *gin.Context) {
		var v struct {
			Email string `json:"email" binding:"required,max=10"`
		}
		if bindJSON(c, &v) {
			c.JSON(200, gin.H{})
		}
	})
	do := func(body string) int {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/x", strings.NewReader(body)))
		return w.Code
	}
	require.Equal(t, 200, do(`{"email":"a@b"}`))
	require.Equal(t, 400, do(`{"email":""}`), "validation")
	require.Equal(t, 400, do(`{"email":"averyveryverylongvalue"}`), "validation max")
	require.Equal(t, 400, do(`not json`))
	require.Equal(t, 413, do(`{"email":"a@b","pad":"`+strings.Repeat("x", 200)+`"}`), "oversize by Content-Length")
	// chunked: no Content-Length, the reader limit trips instead
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/x", strings.NewReader(`{"email":"a@b","pad":"`+strings.Repeat("x", 200)+`"}`))
	req.ContentLength = -1
	r.ServeHTTP(w, req)
	require.Equal(t, 413, w.Code)
}
