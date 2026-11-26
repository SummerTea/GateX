package providers

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

// ModelFetcher reads the model ids an upstream offers live
// (service.AccountTestService.FetchUpstreamSupportedModels). It never falls
// back to a default list: a failure is an error.
type ModelFetcher interface {
	FetchUpstreamSupportedModels(ctx context.Context, account *service.Account) ([]string, error)
}

// SetModelFetcher enables DiscoverModels; call it before the service is used.
func (s *Service) SetModelFetcher(f ModelFetcher) { s.fetcher = f }

// Why a discovery failed. The messages the API answers with are fixed: the
// upstream's own error text may carry the request URL, and for some platforms
// the URL carries the key.
var (
	// ErrDiscoverUnavailable: no fetcher is configured.
	ErrDiscoverUnavailable = errors.New("gatex providers: model discovery is not configured")
	// ErrDiscoverUnsupported: the platform has no live model list.
	ErrDiscoverUnsupported = errors.New("gatex providers: the platform has no model list to read")
	// ErrDiscoverConfig: the address or key is refused before any request is made.
	ErrDiscoverConfig = errors.New("gatex providers: the address or key cannot be used to read models")
	// ErrDiscoverAuth: the upstream refused the key (HTTP 401 or 403).
	ErrDiscoverAuth = errors.New("gatex providers: the upstream refused the key")
	// ErrDiscoverNoList: the upstream has no model list endpoint (HTTP 404 or 405).
	ErrDiscoverNoList = errors.New("gatex providers: the upstream has no model list")
	// ErrDiscoverUnreachable: no usable answer from the upstream (not reached,
	// connection failed, or a body that is no model list).
	ErrDiscoverUnreachable = errors.New("gatex providers: the upstream could not be reached")
	// ErrDiscoverTimeout: the upstream did not answer in time.
	ErrDiscoverTimeout = errors.New("gatex providers: the upstream did not answer in time")
	// ErrDiscoverUpstream: the upstream answered with an HTTP error.
	ErrDiscoverUpstream = errors.New("gatex providers: the upstream could not give its models")
)

// discoverTimeout bounds one model list request.
const discoverTimeout = 20 * time.Second

// DiscoverInput names what to read the models of: a saved provider (AccountID
// alone), or the connection of one not saved yet.
type DiscoverInput struct {
	AccountID      int64
	Platform       string
	BaseURL        string
	APIKey         string
	OpenAIProtocol string
}

// account builds the in-memory account of an unsaved connection, the way a
// create writes its credentials. It is never stored.
func (in *DiscoverInput) account() (*service.Account, error) {
	in.Platform = strings.TrimSpace(in.Platform)
	in.BaseURL = strings.TrimSpace(in.BaseURL)
	in.APIKey = strings.TrimSpace(in.APIKey)
	in.OpenAIProtocol = strings.TrimSpace(in.OpenAIProtocol)
	if !contains(VendorPlatforms, in.Platform) {
		return nil, invalid("platform", "unsupported platform")
	}
	if err := firstErr(validProtocol(in.Platform, in.OpenAIProtocol), validURL("base_url", in.BaseURL, true), validAPIKey(in.APIKey, true)); err != nil {
		return nil, err
	}
	a := &service.Account{Name: "model-discovery", Platform: in.Platform, Type: service.AccountTypeAPIKey, Status: service.StatusActive, Schedulable: true,
		Credentials: map[string]any{"base_url": in.BaseURL, "api_key": in.APIKey}}
	if in.Platform == service.PlatformOpenAI {
		proto := in.OpenAIProtocol
		if proto == "" {
			proto = defaultProtocol(in.BaseURL)
		}
		a.Extra = openAIExtra(nil, proto, in.BaseURL)
	}
	return a, nil
}

// DiscoverModels reads the live model ids of an upstream: sorted, without
// duplicates. An unsaved connection is only used for the request; a saved
// provider is read from its account (ErrNotFound for an account that is not a
// provider, a field error on account_id for a private deployment: only vendors
// have a model list to pick from).
func (s *Service) DiscoverModels(ctx context.Context, in DiscoverInput) ([]string, error) {
	if s.fetcher == nil {
		return nil, ErrDiscoverUnavailable
	}
	var acc *service.Account
	if in.AccountID != 0 {
		if in.AccountID < 0 || in.Platform != "" || in.BaseURL != "" || in.APIKey != "" || in.OpenAIProtocol != "" {
			return nil, invalid("account_id", "a positive id alone, or the connection without it")
		}
		row, err := s.row(ctx, s.db, in.AccountID, false)
		if err != nil {
			return nil, err
		}
		// A private deployment is set up the other way round (the model is known, the key may be a stand-in).
		if row.Kind != KindVendor {
			return nil, invalid("account_id", "a vendor provider")
		}
		a, err := s.account(ctx, in.AccountID)
		if err != nil {
			return nil, err
		}
		acc = a
	} else {
		a, err := in.account()
		if err != nil {
			return nil, err
		}
		acc = a
	}
	ctx, cancel := context.WithTimeout(ctx, discoverTimeout)
	defer cancel()
	ids, err := s.fetcher.FetchUpstreamSupportedModels(ctx, acc)
	if err != nil {
		return nil, s.discoverError(err, acc)
	}
	seen := make(map[string]bool, len(ids))
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if id = strings.TrimSpace(id); id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	sort.Strings(out)
	return out, nil
}

// discoverError turns the fetcher's error into one of the sentinels. The
// original is dropped (logged by kind and status only): it can carry the URL.
func (s *Service) discoverError(err error, acc *service.Account) error {
	status := 0
	kind := ""
	var se *service.UpstreamModelSyncError
	if errors.As(err, &se) {
		status, kind = se.StatusCode, string(se.Kind)
	}
	s.log.Warn("gatex providers: model discovery failed", "account_id", acc.ID, "platform", acc.Platform, "kind", kind, "status", status, "timeout", errors.Is(err, context.DeadlineExceeded))
	switch {
	case se != nil && se.Kind == service.UpstreamModelSyncErrorUnsupported:
		return ErrDiscoverUnsupported
	case se != nil && se.Kind == service.UpstreamModelSyncErrorConfiguration:
		return ErrDiscoverConfig
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return ErrDiscoverAuth
	case status == http.StatusNotFound || status == http.StatusMethodNotAllowed:
		return ErrDiscoverNoList
	case errors.Is(err, context.DeadlineExceeded):
		return ErrDiscoverTimeout
	case status != 0:
		return ErrDiscoverUpstream
	}
	return ErrDiscoverUnreachable
}
