package handler

// GateX member model grants on an OpenAI Responses WebSocket session: every
// later turn re-projects the allowlist from the current snapshot (the marked
// hook line), so a revoke closes the session on its next turn.

import (
	"sync"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

type wsGrantSource struct {
	mu    sync.Mutex
	group int64
	codes []string
}

func (s *wsGrantSource) PublicGroup() (int64, string, bool) { return s.group, "gatex-public", true }

func (s *wsGrantSource) Allowlist(int64) ([]string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.codes, true
}

func (s *wsGrantSource) PublicNames() ([]string, bool) { return s.Allowlist(0) }

func (s *wsGrantSource) set(codes ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.codes = codes
}

func installWSGrants(t *testing.T, src *wsGrantSource) {
	t.Helper()
	middleware.SetGatexModelGrantSource(src)
	t.Cleanup(func() { middleware.SetGatexModelGrantSource(nil) })
}

func TestGatexWSRevokeClosesTheNextTurn(t *testing.T) {
	for _, mode := range []string{service.OpenAIWSIngressModePassthrough, service.OpenAIWSIngressModeDedicated} {
		t.Run(mode, func(t *testing.T) {
			src := &wsGrantSource{group: 4201, codes: []string{"gpt-5.4"}}
			installWSGrants(t, src)
			runOpenAIResponsesWebSocketUsageLogCase(t, openAIResponsesWSUsageLogCase{
				firstPayload:  `{"type":"response.create","model":"gpt-5.4","stream":false}`,
				secondPayload: `{"type":"response.create","model":"gpt-5.4","stream":false}`,
				group:         wsAllowlistGroup(true, "gpt-5.4"),
				ingressMode:   mode,
				afterFirstUpstreamRequest: func(*service.ChannelService) error {
					src.set() // the grant is revoked while the session is open
					return nil
				},
				secondTurnCloseExpected: true,
			})
		})
	}
}

func TestGatexWSGrantKeepsTheSessionOpen(t *testing.T) {
	src := &wsGrantSource{group: 4201, codes: []string{"gpt-5.4"}}
	installWSGrants(t, src)
	got := runOpenAIResponsesWebSocketUsageLogCase(t, openAIResponsesWSUsageLogCase{
		firstPayload:  `{"type":"response.create","model":"gpt-5.4","stream":false}`,
		secondPayload: `{"type":"response.create","model":"gpt-5.4","stream":false}`,
		group:         wsAllowlistGroup(true, "gpt-5.4"),
	})
	if len(got.clientEvents) != 2 {
		t.Fatalf("expected two completed events, got %d", len(got.clientEvents))
	}
}

func TestGatexWSOtherGroupUnaffected(t *testing.T) {
	src := &wsGrantSource{group: 99} // the session's group (4201) is not the public one
	installWSGrants(t, src)
	got := runOpenAIResponsesWebSocketUsageLogCase(t, openAIResponsesWSUsageLogCase{
		firstPayload:  `{"type":"response.create","model":"gpt-5.4","stream":false}`,
		secondPayload: `{"type":"response.create","model":"gpt-5.4","stream":false}`,
		group:         wsAllowlistGroup(true, "gpt-5.4"),
	})
	if len(got.clientEvents) != 2 {
		t.Fatalf("expected two completed events, got %d", len(got.clientEvents))
	}
}
