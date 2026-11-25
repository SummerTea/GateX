//go:build unit || integration

package gatex

import "github.com/Wei-Shaw/sub2api/internal/gatex/logincaptcha"

// LoginCaptchaForTest returns the built-in login CAPTCHA (nil unless the mode is
// math). Compiled only with the unit or integration build tags.
func (m *Module) LoginCaptchaForTest() *logincaptcha.Service { return m.loginCaptcha }
