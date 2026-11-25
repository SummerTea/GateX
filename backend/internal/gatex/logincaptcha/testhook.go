//go:build unit || integration

package logincaptcha

import "context"

// Test hooks. Compiled only with the unit or integration build tags, never into
// the server.

// SetGeneratorForTest replaces the question generator.
func (s *Service) SetGeneratorForTest(gen func() (question, answer string, err error)) { s.gen = gen }

// CreateWithAnswerForTest creates a challenge and also returns its answer, so
// tests can solve it. It shares no state between calls (the generator is only
// read), so it is safe to call concurrently.
func (s *Service) CreateWithAnswerForTest(ctx context.Context, clientIP string) (*Challenge, string, error) {
	var answer string
	ch, err := s.create(ctx, clientIP, func() (string, string, error) {
		q, a, err := s.gen()
		answer = a
		return q, a, err
	})
	return ch, answer, err
}

// RenderForTest exposes the PNG renderer.
func RenderForTest(text string) ([]byte, error) { return render(text) }
