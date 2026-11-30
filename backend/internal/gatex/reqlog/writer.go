package reqlog

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	bulkPath = "/_bulk?filter_path=errors,items.*.status,items.*.error.type,items.*.error.reason"
	// maxESResponseBytes bounds what is read of an Elasticsearch response.
	maxESResponseBytes = 8 << 20
	// bulkBytesPerSecond is the slowest transfer a bulk request is given time
	// for beyond tuning.httpTimeout: a 90 MB document gets about 22 seconds
	// more, an ordinary batch nothing noticeable.
	bulkBytesPerSecond = 4 << 20
	timeLayout         = "2006-01-02T15:04:05.000Z"
	// indexMonthLayout fills the {yyyy.mm} of the index pattern.
	indexMonthLayout = "2006.01"
)

// maxDocumentBytes bounds one encoded document (its two NDJSON lines). A
// document larger than bulk_max_bytes is sent alone, so this is also the
// largest bulk request: below Elasticsearch's default http.max_content_length
// (100 MB), whatever the escaping of the bodies costs (see fitDocument). It is
// a variable only so tests can shrink it.
var maxDocumentBytes = 90 << 20

// indexPrefix is the index pattern without its month placeholder.
func (c *Config) indexPrefix() string { return strings.TrimSuffix(c.IndexPattern, monthPlaceholder) }

// indexOf is the monthly index of a document whose @timestamp is t.
func (s *Service) indexOf(t time.Time) string {
	return s.cfg.indexPrefix() + t.UTC().Format(indexMonthLayout)
}

// indexWildcard matches every monthly index of the pattern.
func (s *Service) indexWildcard() string { return s.cfg.indexPrefix() + "*" }

// templateName is the name GateX stores its index template under: a name of
// its own, so a template another pipeline keeps for the same indices is never
// overwritten.
func (s *Service) templateName() string {
	return "gatex-" + strings.TrimSuffix(s.cfg.indexPrefix(), "-")
}

// newHTTPClient builds the Elasticsearch client: plain net/http, no redirects.
func newHTTPClient(es ESConfig) (*http.Client, error) {
	tlsConfig := &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: es.TLSSkipVerify, //nolint:gosec // operator opt-in (es.tls_skip_verify)
	}
	if es.CAFile != "" {
		pem, err := os.ReadFile(es.CAFile)
		if err != nil {
			return nil, fmt.Errorf("es.ca_file: %w", err)
		}
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pem) {
			return nil, errors.New("es.ca_file holds no PEM certificate")
		}
		tlsConfig.RootCAs = pool
	}
	// No proxy unless es.proxy_url names one: the environment's HTTP(S)_PROXY
	// must never carry prompts or the Elasticsearch credentials.
	var proxy func(*http.Request) (*url.URL, error)
	if es.ProxyURL != "" {
		u, err := url.Parse(es.ProxyURL)
		if err != nil {
			return nil, errors.New("es.proxy_url is not a valid URL")
		}
		proxy = http.ProxyURL(u)
	}
	return &http.Client{
		Transport: &http.Transport{
			Proxy:               proxy,
			DialContext:         (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			TLSClientConfig:     tlsConfig,
			TLSHandshakeTimeout: 5 * time.Second,
			MaxIdleConns:        4,
			MaxIdleConnsPerHost: 4,
			IdleConnTimeout:     90 * time.Second,
			ForceAttemptHTTP2:   true,
		},
		// A redirect is a failed request: credentials never follow one.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}, nil
}

// newRequest builds an authenticated Elasticsearch request. The writer and the
// reader share it, and the client it is sent with: same credentials, TLS
// settings and proxy rule, and no redirects.
func (s *Service) newRequest(ctx context.Context, method, path string, body []byte, contentType string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, s.cfg.ES.URL+path, bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("building the Elasticsearch request failed")
	}
	req.Header.Set("Content-Type", contentType)
	switch {
	case s.cfg.ES.APIKey != "":
		req.Header.Set("Authorization", "ApiKey "+s.cfg.ES.APIKey)
	case s.cfg.ES.Username != "" || s.cfg.ES.Password != "":
		req.SetBasicAuth(s.cfg.ES.Username, s.cfg.ES.Password)
	}
	return req, nil
}

// post sends one request. The error and the returned values never contain the
// request body or credentials.
func (s *Service) post(method, path string, body []byte, contentType string) (status int, respBody []byte, retryAfter time.Duration, err error) {
	ctx, cancel := context.WithTimeout(s.runCtx, s.requestTimeout(len(body)))
	defer cancel()
	req, err := s.newRequest(ctx, method, path, body, contentType)
	if err != nil {
		return 0, nil, 0, err
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return 0, nil, 0, err
	}
	defer func() { _ = resp.Body.Close() }()
	respBody, err = io.ReadAll(io.LimitReader(resp.Body, maxESResponseBytes))
	if err != nil {
		return resp.StatusCode, nil, 0, err
	}
	return resp.StatusCode, respBody, parseRetryAfter(resp.Header.Get("Retry-After")), nil
}

// requestTimeout bounds a request with a body of n bytes: the fixed timeout,
// plus the time n bytes take at bulkBytesPerSecond.
func (s *Service) requestTimeout(n int) time.Duration {
	return s.tun.httpTimeout + time.Duration(int64(n)*int64(time.Second)/bulkBytesPerSecond)
}

// parseRetryAfter reads a Retry-After value (seconds or an HTTP date).
func parseRetryAfter(v string) time.Duration {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0
	}
	if secs, err := strconv.Atoi(v); err == nil {
		if secs <= 0 {
			return 0
		}
		return time.Duration(secs) * time.Second
	}
	if at, err := http.ParseTime(v); err == nil {
		if d := time.Until(at); d > 0 {
			return d
		}
	}
	return 0
}

// sleep waits for d; false means the service is stopping.
func (s *Service) sleep(d time.Duration) bool {
	if d <= 0 {
		return !s.stopped.Load()
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return true
	case <-s.stopCh:
		return false
	}
}

// run is the single writer goroutine.
func (s *Service) run() {
	defer close(s.done)
	if s.cfg.ES.ManageTemplate && !s.ensureTemplate() {
		// Stopped before the template existed: nothing may be written.
		s.dropQueued()
		return
	}
	b := &batch{}
	ticker := time.NewTicker(s.cfg.FlushInterval)
	defer ticker.Stop()
	for {
		select {
		case <-s.stopCh:
			s.finalFlush(b)
			return
		case d := <-s.q:
			s.add(b, d)
		case <-ticker.C:
			s.flush(b)
		}
	}
}

// ensureTemplate PUTs the index template until Elasticsearch accepts it.
// Without it bodies would be indexed by dynamic mapping, so nothing is written
// before: while it fails the circuit is open and documents are dropped.
func (s *Service) ensureTemplate() bool {
	body, err := json.Marshal(templateBody(s.indexWildcard(), s.cfg.ES.NumberOfReplicas))
	if err != nil {
		s.log.Error("gatex reqlog: building the index template failed", "error", err)
		return false
	}
	wait := s.tun.templateRetry
	for {
		if s.stopped.Load() {
			return false
		}
		status, _, _, err := s.post(http.MethodPut, "/_index_template/"+s.templateName(), body, "application/json")
		if err == nil && status/100 == 2 {
			s.log.Info("gatex reqlog: index template installed", "template", s.templateName(), "pattern", s.indexWildcard())
			return true
		}
		s.log.Error("gatex reqlog: installing the index template failed; request logs are dropped until it succeeds",
			"status", status, "error", err, "retry_in", wait)
		s.openCircuit(wait)
		s.dropQueued()
		if !s.sleep(wait) {
			return false
		}
		wait = min(wait*2, s.tun.templateRetryMx)
	}
}

// templateBody is indexTemplate plus the configured index settings. With
// replicas nil the template carries no "settings" at all (Elasticsearch's
// defaults apply); otherwise index.number_of_replicas is set, which is what a
// single-node cluster needs (0) to keep its indices green.
func templateBody(pattern string, replicas *int) map[string]any {
	tmpl := indexTemplate(pattern)
	if replicas != nil {
		if inner, ok := tmpl["template"].(map[string]any); ok {
			inner["settings"] = map[string]any{"index": map[string]any{"number_of_replicas": *replicas}}
		}
	}
	return tmpl
}

// indexTemplate is the composable template of the monthly indices (pattern is
// the wildcard of the index pattern). The field names are AIStack's gateway
// body log; nothing is mapped dynamically, ids are exact (term queries on
// client_request_id / request_id), and bodies and headers are stored but not
// indexed.
func indexTemplate(pattern string) map[string]any {
	keyword := map[string]any{"type": "keyword"}
	date := map[string]any{"type": "date"}
	long := map[string]any{"type": "long"}
	boolean := map[string]any{"type": "boolean"}
	body := map[string]any{"type": "text", "index": false}
	headers := map[string]any{"type": "object", "enabled": false}
	return map[string]any{
		"index_patterns": []string{pattern},
		"priority":       200,
		"template": map[string]any{
			"mappings": map[string]any{
				"dynamic": false,
				"properties": map[string]any{
					"@timestamp":              date,
					"created_at":              date,
					"started_at":              date,
					"client_request_id":       keyword,
					"request_id":              keyword,
					"user_id":                 long,
					"api_key_id":              long,
					"group_id":                long,
					"account_id":              long,
					"platform":                keyword,
					"method":                  keyword,
					"path":                    keyword,
					"path_truncated":          boolean,
					"model":                   keyword,
					"requested_model":         keyword,
					"upstream_model":          keyword,
					"status_code":             map[string]any{"type": "integer"},
					"response_id":             keyword,
					"stream":                  boolean,
					"client_aborted":          boolean,
					"duration_ms":             long,
					"request_header":          headers,
					"response_header":         headers,
					"request_content_type":    keyword,
					"request_body":            body,
					"request_body_bytes":      long,
					"request_body_truncated":  boolean,
					"response_body":           body,
					"response_body_bytes":     long,
					"response_body_truncated": boolean,
					"response_body_tail":      body,
					"body_omitted_reason":     keyword,
				},
			},
		},
	}
}

// batch is the NDJSON of the documents waiting for the next bulk request;
// ends[i] is the offset just past document i (action line and source line).
type batch struct {
	buf  []byte
	ends []int
}

// reset empties the batch. A buffer that one oversized document grew far past
// limit (bulk_max_bytes) is given back instead of being kept for good.
func (b *batch) reset(limit int) {
	if cap(b.buf) > 2*limit {
		b.buf = nil
	} else {
		b.buf = b.buf[:0]
	}
	b.ends = b.ends[:0]
}

type bulkAction struct {
	Index bulkActionMeta `json:"index"`
}

type bulkActionMeta struct {
	Index string `json:"_index"`
	ID    string `json:"_id"`
}

// Document is the stored document in AIStack's gateway body-log format: what
// the writer indexes and the reader returns. Headers are already allowlisted
// and bodies are verbatim. Tokens and cost are not here (PostgreSQL has them).
type Document struct {
	// Timestamp is the completion time; the month of the index is its month.
	Timestamp string `json:"@timestamp"`
	// CreatedAt equals Timestamp (AIStack's readers sort on either).
	CreatedAt string `json:"created_at"`
	StartedAt string `json:"started_at"`
	// ClientRequestID is the bare client request id: the document id, and the
	// join key of usage_logs.request_id ("client:" + it) and
	// ops_error_logs.client_request_id.
	ClientRequestID string `json:"client_request_id"`
	// RequestID is the server request id (the X-Request-Id of the answer).
	RequestID string `json:"request_id,omitempty"`
	UserID    int64  `json:"user_id"`
	APIKeyID  int64  `json:"api_key_id"`
	GroupID   *int64 `json:"group_id,omitempty"`
	// AccountID is the upstream account that served the request (the last one
	// tried), when the gateway selected one.
	AccountID      *int64 `json:"account_id,omitempty"`
	Platform       string `json:"platform,omitempty"`
	Method         string `json:"method"`
	Path           string `json:"path"`
	PathTruncated  bool   `json:"path_truncated,omitempty"`
	Model          string `json:"model,omitempty"`
	RequestedModel string `json:"requested_model,omitempty"`
	UpstreamModel  string `json:"upstream_model,omitempty"`
	StatusCode     int    `json:"status_code"`
	// ResponseID is the id the answer written to the client carried
	// (response_id.go); absent when it carried none.
	ResponseID    string `json:"response_id,omitempty"`
	Stream        bool   `json:"stream"`
	ClientAborted bool   `json:"client_aborted"`
	DurationMS    int64  `json:"duration_ms"`
	// RequestHeader and ResponseHeader are objects, as AIStack stores them.
	RequestHeader         HeaderMap `json:"request_header,omitempty"`
	ResponseHeader        HeaderMap `json:"response_header,omitempty"`
	RequestContentType    string    `json:"request_content_type,omitempty"`
	RequestBody           string    `json:"request_body,omitempty"`
	RequestBodyBytes      int64     `json:"request_body_bytes"`
	RequestBodyTruncated  bool      `json:"request_body_truncated"`
	ResponseBody          string    `json:"response_body,omitempty"`
	ResponseBodyBytes     int64     `json:"response_body_bytes"`
	ResponseBodyTruncated bool      `json:"response_body_truncated"`
	// ResponseBodyTail is the last 16 KiB of a truncated stream (not contiguous
	// with ResponseBody).
	ResponseBodyTail  string `json:"response_body_tail,omitempty"`
	BodyOmittedReason string `json:"body_omitted_reason,omitempty"`
}

// HeaderMap is a stored header object. Reading it accepts any JSON values (a
// document another pipeline wrote may hold numbers or lists) and keeps them as
// their JSON text.
type HeaderMap map[string]string

// UnmarshalJSON reads an object of strings or of any other JSON values.
func (h *HeaderMap) UnmarshalJSON(b []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	if raw == nil {
		*h = nil
		return nil
	}
	out := make(HeaderMap, len(raw))
	for k, v := range raw {
		var s string
		if json.Unmarshal(v, &s) == nil {
			out[k] = s
			continue
		}
		out[k] = string(v)
	}
	*h = out
	return nil
}

// encode writes the two NDJSON lines of d. Bodies are stored verbatim; a body
// of undeclared type that is not UTF-8 text is omitted as binary.
func (s *Service) encode(d *document) ([]byte, error) {
	completed := d.completedAt.UTC()
	src := Document{
		Timestamp:             completed.Format(timeLayout),
		CreatedAt:             completed.Format(timeLayout),
		StartedAt:             d.startedAt.UTC().Format(timeLayout),
		ClientRequestID:       d.id,
		RequestID:             d.serverRequestID,
		UserID:                d.userID,
		APIKeyID:              d.apiKeyID,
		GroupID:               d.groupID,
		AccountID:             d.accountID,
		Platform:              d.platform,
		Method:                d.method,
		Path:                  d.path,
		PathTruncated:         d.pathTruncated,
		Model:                 d.model,
		RequestedModel:        d.requestedModel,
		UpstreamModel:         d.upstreamModel,
		StatusCode:            d.status,
		ResponseID:            d.responseID,
		Stream:                d.stream,
		ClientAborted:         d.clientAborted,
		DurationMS:            d.completedAt.Sub(d.startedAt).Milliseconds(),
		RequestHeader:         d.reqHeaders,
		ResponseHeader:        d.respHeaders,
		RequestContentType:    d.reqContentType,
		RequestBodyBytes:      d.reqBytes,
		RequestBodyTruncated:  d.reqTruncated,
		ResponseBodyBytes:     d.respBytes,
		ResponseBodyTruncated: d.respTruncated,
		BodyOmittedReason:     d.omitted,
	}
	if len(d.reqBody) > 0 {
		text, ok := textHead(d.reqBody, d.reqTruncated)
		switch {
		case ok:
			src.RequestBody = text
		case d.reqSniff:
			src.RequestBodyTruncated = false
			if src.BodyOmittedReason == "" {
				src.BodyOmittedReason = omitBinary
			}
		default:
			src.RequestBody = string(d.reqBody)
		}
	}
	if len(d.respBody) > 0 {
		text, ok := textHead(d.respBody, d.respTruncated)
		switch {
		case ok:
			src.ResponseBody = text
		case d.respSniff:
			src.ResponseBodyTruncated = false
			if src.BodyOmittedReason == "" {
				src.BodyOmittedReason = omitBinary
			}
		default:
			src.ResponseBody = string(d.respBody)
		}
		if len(d.respTail) > 0 && (ok || !d.respSniff) {
			if tail, tailOK := textTail(d.respTail); tailOK {
				src.ResponseBodyTail = tail
			} else if !d.respSniff {
				src.ResponseBodyTail = string(d.respTail)
			}
		}
	}

	action := bulkAction{Index: bulkActionMeta{Index: s.indexOf(completed), ID: d.id}}
	lines, err := encodeLines(action, &src)
	if err != nil || len(lines) <= maxDocumentBytes {
		return lines, err
	}
	return fitDocument(action, &src, len(lines))
}

// encodeLines writes the action and source lines of one document.
func encodeLines(action bulkAction, src *Document) ([]byte, error) {
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(action); err != nil {
		return nil, err
	}
	if err := enc.Encode(src); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// fitDocument makes a document that encoded to size bytes, more than
// maxDocumentBytes, fit: the bodies are cut (the larger first) by as many raw
// bytes as the encoding is over, which takes at least as many encoded bytes
// away whatever the escaping, and are marked truncated. If the metadata alone
// would still not fit, the bodies are left out (body_omitted_reason
// too_large).
func fitDocument(action bulkAction, src *Document, size int) ([]byte, error) {
	over := size - maxDocumentBytes
	cut := func(body *string, flag *bool) {
		if over <= 0 || *body == "" {
			return
		}
		keep := max(len(*body)-over, 0)
		kept, _ := cutText(*body, keep)
		over -= len(*body) - len(kept)
		*body, *flag = kept, true
	}
	if len(src.RequestBody) >= len(src.ResponseBody) {
		cut(&src.RequestBody, &src.RequestBodyTruncated)
		cut(&src.ResponseBody, &src.ResponseBodyTruncated)
	} else {
		cut(&src.ResponseBody, &src.ResponseBodyTruncated)
		cut(&src.RequestBody, &src.RequestBodyTruncated)
	}
	lines, err := encodeLines(action, src)
	if err != nil || len(lines) <= maxDocumentBytes {
		return lines, err
	}
	src.RequestBody, src.ResponseBody, src.ResponseBodyTail = "", "", ""
	src.RequestBodyTruncated, src.ResponseBodyTruncated = false, false
	src.BodyOmittedReason = omitTooLarge
	return encodeLines(action, src)
}

// add encodes d into the batch and flushes when the batch is full. The body
// buffers of d are released here: from now on its bytes count against
// bulk_max_bytes, not against the in-flight budget.
func (s *Service) add(b *batch, d *document) {
	lines, err := s.encode(d)
	s.discard(d)
	if err != nil {
		s.stats.rejected.Add(1)
		s.warnRateLimited(&s.warnEncode, "gatex reqlog: encoding a document failed", "error", err)
		return
	}
	if len(b.ends) > 0 && len(b.buf)+len(lines) > s.cfg.BulkMaxBytes {
		s.flush(b)
	}
	b.buf = append(b.buf, lines...)
	b.ends = append(b.ends, len(b.buf))
	if len(b.buf) >= s.cfg.BulkMaxBytes {
		s.flush(b)
	}
}

// finalFlush is the bounded flush of Stop: one attempt per batch, no retries.
func (s *Service) finalFlush(b *batch) {
	for {
		select {
		case d := <-s.q:
			s.add(b, d)
		default:
			s.flush(b)
			return
		}
	}
}

type bulkResponse struct {
	Errors bool                  `json:"errors"`
	Items  []map[string]bulkItem `json:"items"`
}

type bulkItem struct {
	Status int `json:"status"`
	Error  *struct {
		Type   string `json:"type"`
		Reason string `json:"reason"`
	} `json:"error"`
}

// flush sends the batch and empties it. Whatever happens, the batch is gone
// afterwards: written, rejected, or lost with a failed batch.
func (s *Service) flush(b *batch) {
	n := len(b.ends)
	if n == 0 {
		return
	}
	defer b.reset(s.cfg.BulkMaxBytes)
	if s.circuitIsOpen() {
		s.stats.droppedCircuit.Add(uint64(n))
		return
	}
	resp, ok := s.sendBulk(b.buf, n, true)
	if !ok {
		return
	}
	retry, _ := s.settle(resp, n, false)
	if len(retry) == 0 {
		return
	}
	// Items refused with 429/5xx get exactly one more request, after the same
	// backoff a refused batch gets. While stopping there is no time for it.
	if !s.sleep(s.tun.retryBackoff) {
		s.stats.rejected.Add(uint64(len(retry)))
		return
	}
	var again []byte
	for _, i := range retry {
		start := 0
		if i > 0 {
			start = b.ends[i-1]
		}
		again = append(again, b.buf[start:b.ends[i]]...)
	}
	resp, ok = s.sendBulk(again, len(retry), false)
	if !ok {
		return
	}
	// Elasticsearch still pushes back on most of the batch: stop feeding it.
	if _, busy := s.settle(resp, len(retry), true); 2*busy > n {
		s.openCircuit(s.tun.circuitOpen)
		s.dropQueued()
		s.warnRateLimited(&s.warnOverload, "gatex reqlog: Elasticsearch is overloaded (most items answered 429/5xx); capture paused",
			"busy_items", busy, "batch", n, "paused_for", s.tun.circuitOpen)
	}
}

// isTimeout reports a request that ran into its deadline (a hanging or
// unreachable Elasticsearch), as opposed to one that failed fast.
func isTimeout(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var ne net.Error
	return errors.As(err, &ne) && ne.Timeout()
}

// sendBulk posts one bulk body. A transport error, 429 or 5xx is retried with
// backoff when retry is set; giving up counts a failed batch, opens the
// circuit and drops what is queued.
func (s *Service) sendBulk(body []byte, docs int, retry bool) (bulkResponse, bool) {
	var (
		status int
		err    error
	)
	for attempt := 0; ; attempt++ {
		var (
			respBody   []byte
			retryAfter time.Duration
		)
		status, respBody, retryAfter, err = s.post(http.MethodPost, bulkPath, body, "application/x-ndjson")
		if err == nil && status/100 == 2 {
			var resp bulkResponse
			if err = json.Unmarshal(respBody, &resp); err == nil {
				return resp, true
			}
			err = errors.New("unreadable bulk response")
		}
		retryable := err != nil || status == http.StatusTooManyRequests || status >= 500
		// A timeout is not retried: every retry of a hanging Elasticsearch
		// would cost another full timeout before the circuit opens.
		if !retry || !retryable || isTimeout(err) || attempt >= s.tun.maxRetries || s.stopped.Load() {
			break
		}
		wait := s.tun.retryBackoff << attempt
		if status == http.StatusTooManyRequests && retryAfter > 0 {
			wait = min(retryAfter, s.tun.maxRetryAfter)
		}
		if !s.sleep(wait) {
			break
		}
	}
	s.stats.failedBatches.Add(1)
	s.log.Error("gatex reqlog: bulk request failed; documents dropped and capture paused",
		"status", status, "error", err, "documents", docs, "paused_for", s.tun.circuitOpen)
	s.openCircuit(s.tun.circuitOpen)
	s.dropQueued()
	return bulkResponse{}, false
}

// settle counts the per-item results of an accepted bulk request. It returns
// the positions that may be retried (429/5xx, unless final) and how many items
// were answered 429/5xx.
func (s *Service) settle(resp bulkResponse, docs int, final bool) (retry []int, busy int) {
	if !resp.Errors {
		s.stats.written.Add(uint64(docs))
		return nil, 0
	}
	var (
		rejected    int
		firstStatus int
		firstType   string
		firstReason string
	)
	for i := 0; i < docs; i++ {
		item, ok := bulkItemAt(resp, i)
		switch {
		case ok && item.Status/100 == 2:
			s.stats.written.Add(1)
			continue
		case ok && (item.Status == http.StatusTooManyRequests || item.Status >= 500):
			busy++
			if !final {
				retry = append(retry, i)
				continue
			}
		}
		rejected++
		if rejected == 1 && ok {
			firstStatus = item.Status
			if item.Error != nil {
				firstType, firstReason = item.Error.Type, truncateText(item.Error.Reason, 256)
			}
		}
	}
	if rejected > 0 {
		s.stats.rejected.Add(uint64(rejected))
		s.warnRateLimited(&s.warnRejected, "gatex reqlog: Elasticsearch rejected documents",
			"count", rejected, "status", firstStatus, "type", firstType, "reason", firstReason)
	}
	return retry, busy
}

func bulkItemAt(resp bulkResponse, i int) (bulkItem, bool) {
	if i >= len(resp.Items) {
		return bulkItem{}, false
	}
	for _, item := range resp.Items[i] {
		return item, true
	}
	return bulkItem{}, false
}

func truncateText(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "") + "..."
}
