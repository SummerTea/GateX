// Package reqlog captures gateway request and response bodies and writes them
// to Elasticsearch asynchronously. It is off by default. Nothing in it may
// block or fail a gateway request: every overload or Elasticsearch failure ends
// in a counted drop.
//
// What is stored
//
//   - One document per authenticated HTTP request on the gateway chains, in the
//     daily index <index_prefix>-YYYY.MM.DD (completion date, UTC). WebSocket
//     upgrades are not captured.
//   - req_body is the body as the gateway forwarded it to the handler, not the
//     bytes on the wire: a Content-Encoding is already decoded (req_bytes is
//     the decoded size), a UTF-8 BOM is stripped, and for composite groups the
//     model has already been rewritten to the upstream model.
//   - Bodies are stored verbatim up to max_request_bytes / max_response_bytes;
//     binary and multipart bodies, and every body of the routes in
//     bodyDeniedRoutes, are replaced by their size and body_omitted_reason.
//   - Headers are an allowlist; credentials are never written.
//
// Retention is not managed here. GateX creates no ILM/ISM policy: the operator
// attaches one to <index_prefix>-* (30 days is the recommended retention). With
// es.manage_template=false GateX does not PUT the index template either, and
// the operator must provide a mapping that does not index the bodies.
package reqlog

import (
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/spf13/viper"
)

// Config keys (config.yaml gatex.request_log.*, or env GATEX_REQUEST_LOG_*).
// They are read once at startup from the process-wide viper.
const (
	keyPrefix = "gatex.request_log."

	KeyEnabled             = keyPrefix + "enabled"
	KeyESURL               = keyPrefix + "es.url"
	KeyESUsername          = keyPrefix + "es.username"
	KeyESPassword          = keyPrefix + "es.password"
	KeyESAPIKey            = keyPrefix + "es.api_key"
	KeyESTLSSkipVerify     = keyPrefix + "es.tls_skip_verify"
	KeyESCAFile            = keyPrefix + "es.ca_file"
	KeyESProxyURL          = keyPrefix + "es.proxy_url"
	KeyESManageTemplate    = keyPrefix + "es.manage_template"
	KeyESNumberOfReplicas  = keyPrefix + "es.number_of_replicas"
	KeyIndexPrefix         = keyPrefix + "index_prefix"
	KeyQueueSize           = keyPrefix + "queue_size"
	KeyMaxRequestBytes     = keyPrefix + "max_request_bytes"
	KeyMaxResponseBytes    = keyPrefix + "max_response_bytes"
	KeyInflightBudgetBytes = keyPrefix + "inflight_budget_bytes"
	KeyFlushInterval       = keyPrefix + "flush_interval"
	KeyBulkMaxBytes        = keyPrefix + "bulk_max_bytes"
	KeyCaptureErrors       = keyPrefix + "capture_errors"
	KeyTeamAdminRead       = keyPrefix + "team_admin_read"
)

// ESConfig is the Elasticsearch connection. APIKey wins over basic auth.
type ESConfig struct {
	URL           string
	Username      string
	Password      string
	APIKey        string
	TLSSkipVerify bool
	CAFile        string
	// ProxyURL is the only proxy ever used. Empty (the default) dials
	// Elasticsearch directly: HTTP(S)_PROXY from the environment is ignored, so
	// prompts and credentials never travel through an egress proxy by accident.
	ProxyURL string
	// ManageTemplate (default true) lets GateX PUT the index template of
	// <index_prefix>-*. When false the operator owns the mapping.
	ManageTemplate bool
	// NumberOfReplicas, when set, is written to the index template as
	// index.number_of_replicas. Nil (the default) sends no setting at all, so
	// Elasticsearch's own default (1) applies. A single-node cluster needs 0, or
	// its indices stay yellow. Ignored when ManageTemplate is false. It applies to
	// indices created after the template is written (from the next day's index).
	NumberOfReplicas *int
}

// Config is the request-log configuration. It holds credentials: never log it.
type Config struct {
	Enabled             bool
	ES                  ESConfig
	IndexPrefix         string
	QueueSize           int
	MaxRequestBytes     int
	MaxResponseBytes    int
	InflightBudgetBytes int64
	FlushInterval       time.Duration
	BulkMaxBytes        int
	CaptureErrors       bool
	// TeamAdminRead (default true) lets a team admin read the stored bodies of
	// the members in its scope. Off, only the owner of a request and the
	// platform admin can. It is enforced by the read endpoint, not here.
	TeamAdminRead bool
	// ReadTimeout bounds one document read (default 5s). It is not read from
	// configuration; tests shorten it.
	ReadTimeout time.Duration
}

// DefaultConfig is the configuration with nothing set: the feature is off.
func DefaultConfig() Config {
	return Config{
		ES:                  ESConfig{ManageTemplate: true},
		IndexPrefix:         "gatex-reqlog",
		QueueSize:           2048,
		MaxRequestBytes:     256 << 10,
		MaxResponseBytes:    256 << 10,
		InflightBudgetBytes: 64 << 20,
		FlushInterval:       time.Second,
		BulkMaxBytes:        4 << 20,
		CaptureErrors:       true,
		TeamAdminRead:       true,
	}
}

// LoadConfig reads the configuration from v; unset keys keep their defaults.
func LoadConfig(v *viper.Viper) Config {
	c := DefaultConfig()
	if v == nil {
		return c
	}
	c.Enabled = v.GetBool(KeyEnabled)
	c.ES.URL = strings.TrimSpace(v.GetString(KeyESURL))
	c.ES.Username = v.GetString(KeyESUsername)
	c.ES.Password = v.GetString(KeyESPassword)
	c.ES.APIKey = strings.TrimSpace(v.GetString(KeyESAPIKey))
	c.ES.TLSSkipVerify = v.GetBool(KeyESTLSSkipVerify)
	c.ES.CAFile = strings.TrimSpace(v.GetString(KeyESCAFile))
	c.ES.ProxyURL = strings.TrimSpace(v.GetString(KeyESProxyURL))
	if v.IsSet(KeyESManageTemplate) {
		c.ES.ManageTemplate = v.GetBool(KeyESManageTemplate)
	}
	// An empty value (a blank environment variable) is "not set".
	if v.IsSet(KeyESNumberOfReplicas) && strings.TrimSpace(v.GetString(KeyESNumberOfReplicas)) != "" {
		n, err := strconv.Atoi(strings.TrimSpace(v.GetString(KeyESNumberOfReplicas)))
		if err != nil {
			n = -1 // rejected by validate, with the key's name and without the value
		}
		c.ES.NumberOfReplicas = &n
	}
	if v.IsSet(KeyIndexPrefix) {
		c.IndexPrefix = strings.TrimSpace(v.GetString(KeyIndexPrefix))
	}
	if v.IsSet(KeyQueueSize) {
		c.QueueSize = v.GetInt(KeyQueueSize)
	}
	if v.IsSet(KeyMaxRequestBytes) {
		c.MaxRequestBytes = v.GetInt(KeyMaxRequestBytes)
	}
	if v.IsSet(KeyMaxResponseBytes) {
		c.MaxResponseBytes = v.GetInt(KeyMaxResponseBytes)
	}
	if v.IsSet(KeyInflightBudgetBytes) {
		c.InflightBudgetBytes = v.GetInt64(KeyInflightBudgetBytes)
	}
	if v.IsSet(KeyFlushInterval) {
		c.FlushInterval = v.GetDuration(KeyFlushInterval)
	}
	if v.IsSet(KeyBulkMaxBytes) {
		c.BulkMaxBytes = v.GetInt(KeyBulkMaxBytes)
	}
	if v.IsSet(KeyCaptureErrors) {
		c.CaptureErrors = v.GetBool(KeyCaptureErrors)
	}
	if v.IsSet(KeyTeamAdminRead) {
		c.TeamAdminRead = v.GetBool(KeyTeamAdminRead)
	}
	return c
}

// Limits a misconfiguration cannot exceed.
const (
	maxBodyCapBytes  = 8 << 20
	maxQueueSize     = 1 << 16
	minBulkBytes     = 64 << 10
	maxBulkBytes     = 64 << 20
	maxInflightBytes = 4 << 30
	maxReplicas      = 10
)

// validate checks the configuration of an enabled feature and replaces
// non-positive sizes by their defaults. Its errors never contain credentials.
func (c *Config) validate() error {
	d := DefaultConfig()
	esURL, err := validateURL("es.url", c.ES.URL)
	if err != nil {
		return err
	}
	c.ES.URL = esURL
	if strings.TrimSpace(c.ES.ProxyURL) != "" {
		proxyURL, err := validateURL("es.proxy_url", c.ES.ProxyURL)
		if err != nil {
			return err
		}
		c.ES.ProxyURL = proxyURL
	} else {
		c.ES.ProxyURL = ""
	}

	if n := c.ES.NumberOfReplicas; n != nil && (*n < 0 || *n > maxReplicas) {
		return fmt.Errorf("es.number_of_replicas must be a whole number between 0 and %d", maxReplicas)
	}
	if c.IndexPrefix == "" {
		c.IndexPrefix = d.IndexPrefix
	}
	if !validIndexPrefix(c.IndexPrefix) {
		return fmt.Errorf("index_prefix %q is not a valid index name prefix", c.IndexPrefix)
	}
	c.QueueSize = clampInt(c.QueueSize, d.QueueSize, 1, maxQueueSize)
	c.MaxRequestBytes = clampInt(c.MaxRequestBytes, d.MaxRequestBytes, 1, maxBodyCapBytes)
	c.MaxResponseBytes = clampInt(c.MaxResponseBytes, d.MaxResponseBytes, 1, maxBodyCapBytes)
	c.BulkMaxBytes = clampInt(c.BulkMaxBytes, d.BulkMaxBytes, minBulkBytes, maxBulkBytes)
	if c.InflightBudgetBytes <= 0 {
		c.InflightBudgetBytes = d.InflightBudgetBytes
	}
	c.InflightBudgetBytes = min(c.InflightBudgetBytes, maxInflightBytes)
	if c.FlushInterval <= 0 {
		c.FlushInterval = d.FlushInterval
	}
	if c.FlushInterval < 10*time.Millisecond {
		c.FlushInterval = 10 * time.Millisecond
	}
	if c.ReadTimeout <= 0 {
		c.ReadTimeout = 5 * time.Second
	}
	return nil
}

// validateURL accepts an http(s) URL with a host and nothing that could hold a
// secret (userinfo, query, fragment); it returns it without a trailing slash.
func validateURL(name, raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New(name + " is empty")
	}
	u, err := url.Parse(raw)
	if err != nil {
		// url.Parse errors quote their input, which may hold credentials.
		return "", errors.New(name + " is not a valid URL")
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", errors.New(name + " must be an http(s) URL with a host")
	}
	if u.User != nil {
		return "", errors.New(name + " must not contain credentials")
	}
	if u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New(name + " must not contain a query or a fragment")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

// clampInt replaces a non-positive v by def and bounds the result.
func clampInt(v, def, lo, hi int) int {
	if v <= 0 {
		v = def
	}
	return min(max(v, lo), hi)
}

// validIndexPrefix accepts lowercase index name prefixes: [a-z0-9][a-z0-9._-]*.
func validIndexPrefix(p string) bool {
	if p == "" || len(p) > 100 {
		return false
	}
	for i := 0; i < len(p); i++ {
		ch := p[i]
		switch {
		case ch >= 'a' && ch <= 'z', ch >= '0' && ch <= '9':
		case i > 0 && (ch == '.' || ch == '_' || ch == '-'):
		default:
			return false
		}
	}
	return true
}
