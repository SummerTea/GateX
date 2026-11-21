package reqlog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

var (
	// ErrNotRecorded: Elasticsearch answered and holds no document for the id
	// (dropped, not written yet, or expired).
	ErrNotRecorded = errors.New("reqlog: no document recorded for this request")
	// ErrUnavailable: Elasticsearch could not be asked (down, timeout, refused
	// credentials, unreadable answer).
	ErrUnavailable = errors.New("reqlog: Elasticsearch is unavailable")
)

// HasDocumentID reports whether a usage_logs.request_id can have a document at
// all: only ids of the plain "client:" form are document ids (see DocumentID).
func HasDocumentID(requestID string) bool {
	return len(requestID) > len(requestIDPrefix) && strings.HasPrefix(requestID, requestIDPrefix)
}

// maxFetchBytes bounds what Fetch reads of an answer whatever the configured
// body caps are.
const maxFetchBytes = 128 << 20

// fetchLimit is the largest answer Fetch accepts: one document with full bodies
// (JSON escaping can cost up to six bytes per byte) plus the envelope.
func (s *Service) fetchLimit() int64 {
	doc := int64(s.cfg.MaxRequestBytes) + int64(s.cfg.MaxResponseBytes) + tailBytes
	return min(6*doc+(1<<20), maxFetchBytes)
}

// indexAt is the daily index of a document completed at t.
func (s *Service) indexAt(t time.Time) string {
	return s.cfg.IndexPrefix + "-" + t.UTC().Format(indexDateLayout)
}

type mgetRequest struct {
	Docs []mgetRef `json:"docs"`
}

type mgetRef struct {
	Index string `json:"_index"`
	ID    string `json:"_id"`
}

type mgetResponse struct {
	Docs []struct {
		Found  bool            `json:"found"`
		Source json.RawMessage `json:"_source"`
		Error  *struct {
			Type string `json:"type"`
		} `json:"error"`
	} `json:"docs"`
}

// Fetch reads the document with the given id. at is the creation time of the
// usage row: the document lives in the daily index of its completion date,
// which is that day or a neighbour, so exactly three indices are asked in one
// real-time _mget. A missing index is not an error.
//
// It returns the document, ErrNotRecorded, or ErrUnavailable. The request is
// bounded by Config.ReadTimeout and by ctx, uses the writer's client (same
// credentials, TLS and proxy rule, no redirects) and reads a bounded answer.
// Errors never carry bodies or credentials.
func (s *Service) Fetch(ctx context.Context, id string, at time.Time) (*Document, error) {
	if !HasDocumentID(id) {
		return nil, ErrNotRecorded
	}
	day := at.UTC()
	body, err := json.Marshal(mgetRequest{Docs: []mgetRef{
		{Index: s.indexAt(day), ID: id},
		{Index: s.indexAt(day.AddDate(0, 0, -1)), ID: id},
		{Index: s.indexAt(day.AddDate(0, 0, 1)), ID: id},
	}})
	if err != nil {
		return nil, fmt.Errorf("%w: building the request failed", ErrUnavailable)
	}
	ctx, cancel := context.WithTimeout(ctx, s.cfg.ReadTimeout)
	defer cancel()
	req, err := s.newRequest(ctx, http.MethodPost, "/_mget?realtime=true", body, "application/json")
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
	var parsed mgetResponse
	if err := json.Unmarshal(raw, &parsed); err != nil || len(parsed.Docs) == 0 {
		return nil, fmt.Errorf("%w: unreadable answer", ErrUnavailable)
	}
	failed := false
	for _, d := range parsed.Docs {
		switch {
		case d.Found && len(d.Source) > 0:
			var doc Document
			if err := json.Unmarshal(d.Source, &doc); err != nil {
				// This index gave no usable answer; another one may.
				failed = true
				continue
			}
			if doc.RequestID != id {
				// Not the document that was asked for: never hand it out, and
				// keep looking in the other indices.
				continue
			}
			return &doc, nil
		case d.Error != nil && d.Error.Type != "index_not_found_exception":
			failed = true
		}
	}
	if failed {
		// No index held the document and at least one could not be read: "not
		// recorded" would be a guess.
		return nil, fmt.Errorf("%w: an index could not be read", ErrUnavailable)
	}
	return nil, ErrNotRecorded
}
