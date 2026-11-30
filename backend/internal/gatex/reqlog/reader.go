package reqlog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

var (
	// ErrNotRecorded: Elasticsearch answered and holds no document for the id
	// (dropped, not written or not searchable yet, or deleted by retention).
	ErrNotRecorded = errors.New("reqlog: no document recorded for this request")
	// ErrUnavailable: Elasticsearch could not be asked (down, timeout, refused
	// credentials, unreadable or partial answer).
	ErrUnavailable = errors.New("reqlog: Elasticsearch is unavailable")
)

// fetchEnvelopeBytes is what an answer may hold beyond the document itself.
const fetchEnvelopeBytes = 1 << 20

// fetchLimit is the largest answer Fetch accepts: one document with full bodies
// (JSON escaping can cost up to six bytes per byte) plus the envelope, and
// never more than the largest document the writer sends (maxDocumentBytes).
func (s *Service) fetchLimit() int64 {
	doc := int64(s.cfg.MaxRequestBytes) + int64(s.cfg.MaxResponseBytes) + tailBytes
	return min(6*doc, int64(maxDocumentBytes)) + fetchEnvelopeBytes
}

// plausibleDocumentID: a client request id is normally a UUID the gateway
// generated (middleware.ClientRequestID). An id with a prefix (the forced usage
// ids hold a ':'), blanks or control characters, or of unusual length is not
// one.
func plausibleDocumentID(id string) bool {
	if id == "" || len(id) > 128 {
		return false
	}
	for i := 0; i < len(id); i++ {
		if ch := id[i]; ch <= ' ' || ch == ':' || ch == 0x7f {
			return false
		}
	}
	return true
}

// fetchIndices are the monthly indices a document recorded around at can be
// in: its month, and the neighbouring one when at is within a day of the month
// boundary (the row's time and the document's @timestamp are taken a moment
// apart).
func (s *Service) fetchIndices(at time.Time) []string {
	at = at.UTC()
	out := []string{s.indexOf(at)}
	for _, t := range []time.Time{at.AddDate(0, 0, -1), at.AddDate(0, 0, 1)} {
		if idx := s.indexOf(t); idx != out[0] && (len(out) == 1 || out[1] != idx) {
			out = append(out, idx)
		}
	}
	return out
}

// bodyLogQuery is AIStack's lookup of a body-log document (esBodyLogQuery in
// AIStack's sub2api module): the id in any of the id fields, newest first.
func bodyLogQuery(id string) map[string]any {
	should := make([]any, 0, 8)
	for _, field := range []string{"client_request_id", "request_id", "uuid", "uId"} {
		should = append(should,
			map[string]any{"term": map[string]any{field: id}},
			map[string]any{"term": map[string]any{field + ".keyword": id}},
		)
	}
	return map[string]any{
		"size": 1,
		"query": map[string]any{"bool": map[string]any{
			"should": should, "minimum_should_match": 1,
		}},
		"sort": []any{
			map[string]any{"@timestamp": map[string]any{"order": "desc", "missing": "_last", "unmapped_type": "date"}},
			map[string]any{"created_at": map[string]any{"order": "desc", "missing": "_last", "unmapped_type": "date"}},
		},
	}
}

type searchResponse struct {
	Shards *struct {
		Failed int `json:"failed"`
	} `json:"_shards"`
	Hits struct {
		Hits []struct {
			Source json.RawMessage `json:"_source"`
		} `json:"hits"`
	} `json:"hits"`
}

// Fetch reads the document of the request whose client request id is id (bare,
// or the "client:" form of usage_logs.request_id). at is when PostgreSQL
// recorded the request: the document lives in the monthly index of its
// completion, that month or a neighbour (fetchIndices). A missing index is not
// an error.
//
// It returns the document, ErrNotRecorded, or ErrUnavailable. The request is
// bounded by Config.ReadTimeout and by ctx, uses the writer's client (same
// credentials, TLS and proxy rule, no redirects) and reads a bounded answer.
// Errors never carry bodies or credentials.
func (s *Service) Fetch(ctx context.Context, id string, at time.Time) (*Document, error) {
	id = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(id), requestIDPrefix))
	if !plausibleDocumentID(id) {
		// Forced usage ids ("web_search:…") and junk never reach Elasticsearch.
		return nil, ErrNotRecorded
	}
	body, err := json.Marshal(bodyLogQuery(id))
	if err != nil {
		return nil, fmt.Errorf("%w: building the request failed", ErrUnavailable)
	}
	indices := s.fetchIndices(at)
	for i := range indices {
		indices[i] = url.PathEscape(indices[i])
	}
	path := "/" + strings.Join(indices, ",") +
		"/_search?ignore_unavailable=true&allow_no_indices=true&filter_path=_shards.failed,hits.hits._source"
	ctx, cancel := context.WithTimeout(ctx, s.cfg.ReadTimeout)
	defer cancel()
	req, err := s.newRequest(ctx, http.MethodPost, path, body, "application/json")
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		if isTimeout(err) {
			return nil, fmt.Errorf("%w: timeout", ErrUnavailable)
		}
		return nil, fmt.Errorf("%w: request failed", ErrUnavailable)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		// Redirects end here too: the client never follows one.
		return nil, fmt.Errorf("%w: status %d", ErrUnavailable, resp.StatusCode)
	}
	limit := s.fetchLimit()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, fmt.Errorf("%w: reading the answer failed", ErrUnavailable)
	}
	if int64(len(raw)) > limit {
		return nil, fmt.Errorf("%w: answer larger than %d bytes", ErrUnavailable, limit)
	}
	var parsed searchResponse
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, fmt.Errorf("%w: unreadable answer", ErrUnavailable)
	}
	if len(parsed.Hits.Hits) > 0 && len(parsed.Hits.Hits[0].Source) > 0 {
		var doc Document
		if err := json.Unmarshal(parsed.Hits.Hits[0].Source, &doc); err != nil {
			return nil, fmt.Errorf("%w: unreadable document", ErrUnavailable)
		}
		// The query also matches request_id; only the document of this client
		// request id is ever handed out.
		if strings.TrimPrefix(doc.ClientRequestID, requestIDPrefix) == id {
			return &doc, nil
		}
	}
	if parsed.Shards != nil && parsed.Shards.Failed > 0 {
		// Nothing found and part of the data could not be searched: "not
		// recorded" would be a guess.
		return nil, fmt.Errorf("%w: a shard could not be searched", ErrUnavailable)
	}
	return nil, ErrNotRecorded
}
