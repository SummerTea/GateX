package guard

import (
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// builtinSpan is a byte range in the original text.
type builtinSpan struct {
	Start, End int
}

// Byte classes used by the boundary checks. A recogniser that ignores its
// neighbours turns "138001380001" into a phone number and "abc@example.comx"
// into an address, so every candidate is rejected when the byte just outside
// the match belongs to the same token class.
const (
	asciiDigits = "0123456789"
	asciiAlnum  = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
	// emailLocalBytes is the local-part alphabet: an address glued to one more
	// of these bytes is a longer address, not this one.
	emailLocalBytes = asciiAlnum + "._%+-"
	// emailRightBytes is what may not follow an address. A dot is deliberately
	// absent because prose ends a sentence with one.
	emailRightBytes = asciiAlnum + "-"
	// secretTokenBytes is the alphabet of an API key or token.
	secretTokenBytes = asciiAlnum + "_-"
)

// The recognisers are pre-compiled package variables. RE2 runs in linear time
// on the input length, so a hostile request cannot turn one of them into a
// backtracking bomb; a hand-written scanner would have to re-earn that
// guarantee, which is why there is none here.
var (
	// phoneCNRe is a mainland mobile number: 11 digits, 1 then 3-9.
	phoneCNRe = regexp.MustCompile(`1[3-9][0-9]{9}`)

	// idCardCNRe is the 18-character shape of a resident identity card. The
	// checksum and the calendar date are verified separately: the shape alone
	// accepts 1 in 11 random 18-digit strings.
	idCardCNRe = regexp.MustCompile(
		`[1-9][0-9]{5}(?:19|20)[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])[0-9]{3}[0-9Xx]`)

	// bankCardRe is any run of 13-19 digits. Luhn, the all-same rejection and
	// the timestamp rejection are applied afterwards.
	bankCardRe = regexp.MustCompile(`[0-9]{13,19}`)

	// emailRe is local@label(.label)+tld. The local part is capped at 64 bytes
	// and the TLD at 24 letters, both per RFC 5321 practice.
	emailRe = regexp.MustCompile(
		`[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,24}`)

	// privateKeyBeginRe and privateKeyEndRe are case-sensitive on purpose: PEM
	// armour is upper-case, and a lower-case lookalike is prose about PEM.
	privateKeyBeginRe = regexp.MustCompile(`-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----`)
	privateKeyEndRe   = regexp.MustCompile(`-----END [A-Z0-9 ]{0,32}PRIVATE KEY-----`)

	// cloudAKSKPatterns are the fixed-shape credentials. Each one is anchored on
	// a vendor prefix that is long enough to keep the false-positive rate low.
	cloudAKSKPatterns = []*regexp.Regexp{
		regexp.MustCompile(`AKIA[0-9A-Z]{16}`),                        // AWS long-term
		regexp.MustCompile(`ASIA[0-9A-Z]{16}`),                        // AWS temporary
		regexp.MustCompile(`LTAI[A-Za-z0-9]{16,24}`),                  // Alibaba Cloud
		regexp.MustCompile(`AKID[A-Za-z0-9]{32}`),                     // Tencent Cloud
		regexp.MustCompile(`(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}`), // GitHub
		regexp.MustCompile(`github_pat_[A-Za-z0-9_]{22,255}`),         // GitHub fine-grained
		regexp.MustCompile(`glpat-[A-Za-z0-9_-]{20,64}`),              // GitLab
	}

	// openAIStyleKeyRe is the sk- family. Its shape is not enough: a placeholder
	// such as "sk-xxxxxxxx..." has exactly the length of a real key, so the
	// entropy test below is what separates the two.
	openAIStyleKeyRe = regexp.MustCompile(`sk-(?:proj-|ant-api03-)?[A-Za-z0-9_-]{32,160}`)
)

// openAIStylePrefixes are the fixed prefixes of the sk- family, longest first.
// They are stripped before the entropy test: the prefix is not secret material
// and would only dilute the measurement.
var openAIStylePrefixes = []string{"sk-proj-", "sk-ant-api03-", "sk-"}

const (
	// privateKeyEndWindow bounds the search for the matching END marker. A real
	// PEM block is far smaller; a larger window would let one stray BEGIN drag
	// the span across most of the request.
	privateKeyEndWindow = 16 << 10
	// privateKeyBareWindow bounds the span of an unterminated block, so a
	// truncated key still gets masked without swallowing the whole text.
	privateKeyBareWindow = 4 << 10
)

// detectBuiltin runs one recogniser over the original text. It returns byte
// ranges, never rune indices: the caller masks the original bytes.
//
// The spans come back ordered by start offset and free of exact duplicates, so
// the caller can merge them with the keyword and regex hits without sorting.
func detectBuiltin(code DetectorCode, text string) []builtinSpan {
	if text == "" {
		return nil
	}
	var spans []builtinSpan
	switch code {
	case DetectorCodePhoneCN:
		spans = detectPhoneCN(text)
	case DetectorCodeIDCardCN:
		spans = detectIDCardCN(text)
	case DetectorCodeBankCard:
		spans = detectBankCard(text)
	case DetectorCodeEmail:
		spans = detectEmail(text)
	case DetectorCodePrivateKey:
		spans = detectPrivateKey(text)
	case DetectorCodeCloudAKSK:
		spans = detectCloudAKSK(text)
	default:
		// An unknown code matches nothing. The rule store refuses to bind one,
		// so this is only reachable from a hand-built snapshot.
		return nil
	}
	return sortSpans(spans)
}

// boundedBy reports whether text[start:end] is not glued to a neighbouring byte
// that belongs to the same token class.
func boundedBy(text string, start, end int, leftSet, rightSet string) bool {
	if start > 0 && strings.IndexByte(leftSet, text[start-1]) >= 0 {
		return false
	}
	if end < len(text) && strings.IndexByte(rightSet, text[end]) >= 0 {
		return false
	}
	return true
}

// sortSpans orders spans by start offset and drops exact duplicates. Two
// patterns of the same detector can land on the same range; the caller must not
// see the same hit twice.
func sortSpans(spans []builtinSpan) []builtinSpan {
	if len(spans) < 2 {
		return spans
	}
	sort.Slice(spans, func(i, j int) bool {
		if spans[i].Start != spans[j].Start {
			return spans[i].Start < spans[j].Start
		}
		return spans[i].End < spans[j].End
	})
	out := spans[:1]
	for _, s := range spans[1:] {
		if s == out[len(out)-1] {
			continue
		}
		out = append(out, s)
	}
	return out
}

// detectPhoneCN finds mainland mobile numbers.
func detectPhoneCN(text string) []builtinSpan {
	var out []builtinSpan
	for _, m := range phoneCNRe.FindAllStringIndex(text, -1) {
		if !boundedBy(text, m[0], m[1], asciiDigits, asciiDigits) {
			continue
		}
		out = append(out, builtinSpan{Start: m[0], End: m[1]})
	}
	return out
}

// idCardWeights and idCardCheckCodes are the GB 11643 ISO 7064 Mod 11-2
// checksum: the first 17 digits are weighted, summed, and the remainder indexes
// the check character.
var idCardWeights = [17]int{7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2}

const idCardCheckCodes = "10X98765432"

// detectIDCardCN finds resident identity card numbers that pass both the
// checksum and the calendar date.
func detectIDCardCN(text string) []builtinSpan {
	var out []builtinSpan
	for _, m := range idCardCNRe.FindAllStringIndex(text, -1) {
		if !boundedBy(text, m[0], m[1], asciiAlnum, asciiAlnum) {
			continue
		}
		if !validIDCardCN(text[m[0]:m[1]]) {
			continue
		}
		out = append(out, builtinSpan{Start: m[0], End: m[1]})
	}
	return out
}

// validIDCardCN verifies the check character and the birth date of an
// 18-character identity card number.
func validIDCardCN(s string) bool {
	if len(s) != 18 {
		return false
	}
	sum := 0
	for i := 0; i < 17; i++ {
		c := s[i]
		if c < '0' || c > '9' {
			return false
		}
		sum += int(c-'0') * idCardWeights[i]
	}
	want := idCardCheckCodes[sum%11]
	got := s[17]
	if got == 'x' {
		got = 'X'
	}
	if got != want {
		return false
	}
	return validCalendarDate(s[6:14])
}

// validCalendarDate reports whether yyyymmdd is a real date. time.Date
// normalises an impossible day (30 February becomes 2 March), so a round trip
// rejects it without a leap-year table of our own.
func validCalendarDate(yyyymmdd string) bool {
	if len(yyyymmdd) != 8 {
		return false
	}
	y, err := strconv.Atoi(yyyymmdd[0:4])
	if err != nil {
		return false
	}
	m, err := strconv.Atoi(yyyymmdd[4:6])
	if err != nil {
		return false
	}
	d, err := strconv.Atoi(yyyymmdd[6:8])
	if err != nil {
		return false
	}
	t := time.Date(y, time.Month(m), d, 0, 0, 0, 0, time.UTC)
	return t.Year() == y && int(t.Month()) == m && t.Day() == d
}

// detectBankCard finds card numbers that pass Luhn and are not obviously
// something else.
func detectBankCard(text string) []builtinSpan {
	var out []builtinSpan
	for _, m := range bankCardRe.FindAllStringIndex(text, -1) {
		if !boundedBy(text, m[0], m[1], asciiDigits, asciiDigits) {
			continue
		}
		digits := text[m[0]:m[1]]
		// A run of one repeated digit is a placeholder or a test value, never a
		// card number.
		if allSameByte(digits) {
			continue
		}
		// A 14-digit run starting with 19 or 20 is the shape of a
		// YYYYMMDDHHMMSS timestamp, which is far more common in logs and
		// payloads than a 14-digit card.
		if looksLikeTimestamp(digits) {
			continue
		}
		if !luhnValid(digits) {
			continue
		}
		out = append(out, builtinSpan{Start: m[0], End: m[1]})
	}
	return out
}

// allSameByte reports whether every byte of s is the same.
func allSameByte(s string) bool {
	if s == "" {
		return false
	}
	for i := 1; i < len(s); i++ {
		if s[i] != s[0] {
			return false
		}
	}
	return true
}

// looksLikeTimestamp reports whether digits has the YYYYMMDDHHMMSS shape.
func looksLikeTimestamp(digits string) bool {
	if len(digits) != 14 {
		return false
	}
	return strings.HasPrefix(digits, "19") || strings.HasPrefix(digits, "20")
}

// luhnValid is the Luhn mod-10 check, walking from the rightmost digit.
func luhnValid(digits string) bool {
	sum := 0
	double := false
	for i := len(digits) - 1; i >= 0; i-- {
		d := int(digits[i] - '0')
		if double {
			d *= 2
			if d > 9 {
				d -= 9
			}
		}
		sum += d
		double = !double
	}
	return sum%10 == 0
}

// detectEmail finds mail addresses.
func detectEmail(text string) []builtinSpan {
	var out []builtinSpan
	for _, m := range emailRe.FindAllStringIndex(text, -1) {
		if !boundedBy(text, m[0], m[1], emailLocalBytes, emailRightBytes) {
			continue
		}
		out = append(out, builtinSpan{Start: m[0], End: m[1]})
	}
	return out
}

// detectPrivateKey finds PEM private key blocks. The span covers the whole
// block when the END marker is close enough, because masking only the header
// would leave the key material in the request.
func detectPrivateKey(text string) []builtinSpan {
	var out []builtinSpan
	covered := 0
	for _, m := range privateKeyBeginRe.FindAllStringIndex(text, -1) {
		if m[0] < covered {
			// A BEGIN inside a block already covered is part of that block's
			// body, not a second key.
			continue
		}
		start, headerEnd := m[0], m[1]
		var end int

		windowEnd := headerEnd + privateKeyEndWindow
		if windowEnd > len(text) {
			windowEnd = len(text)
		}
		if loc := privateKeyEndRe.FindStringIndex(text[headerEnd:windowEnd]); loc != nil {
			end = headerEnd + loc[1]
		} else {
			// Unterminated or truncated: cover a bounded tail so the body is
			// still masked, and stop at the first blank line because that is
			// where the key material ends in practice.
			end = headerEnd + privateKeyBareWindow
			if end > len(text) {
				end = len(text)
			}
			if cut := blankLineIndex(text[headerEnd:end]); cut >= 0 {
				end = headerEnd + cut + 1
			}
		}
		covered = end
		out = append(out, builtinSpan{Start: start, End: end})
	}
	return out
}

// blankLineIndex returns the offset of the newline that ends the last non-empty
// line of s, or -1 when s has no blank line.
func blankLineIndex(s string) int {
	for i := 0; i+1 < len(s); i++ {
		if s[i] != '\n' {
			continue
		}
		if s[i+1] == '\n' {
			return i
		}
		if s[i+1] == '\r' && i+2 < len(s) && s[i+2] == '\n' {
			return i
		}
	}
	return -1
}

// detectCloudAKSK finds cloud and source-host access keys.
func detectCloudAKSK(text string) []builtinSpan {
	var out []builtinSpan
	for _, re := range cloudAKSKPatterns {
		for _, m := range re.FindAllStringIndex(text, -1) {
			if !boundedBy(text, m[0], m[1], secretTokenBytes, secretTokenBytes) {
				continue
			}
			out = append(out, builtinSpan{Start: m[0], End: m[1]})
		}
	}
	for _, m := range openAIStyleKeyRe.FindAllStringIndex(text, -1) {
		if !boundedBy(text, m[0], m[1], secretTokenBytes, secretTokenBytes) {
			continue
		}
		if !looksRandom(text[m[0]:m[1]]) {
			continue
		}
		out = append(out, builtinSpan{Start: m[0], End: m[1]})
	}
	return out
}

// looksRandom applies the entropy gate to an sk- style key. A real key is
// drawn from a large alphabet, so it carries well over 3.5 bits per byte and
// uses many distinct characters; "sk-xxxxxxxx..." carries none.
func looksRandom(token string) bool {
	body := token
	for _, p := range openAIStylePrefixes {
		if strings.HasPrefix(body, p) {
			body = body[len(p):]
			break
		}
	}
	if body == "" {
		return false
	}
	return shannonEntropy(body) >= 3.5 && distinctBytes(body) >= 8
}

// shannonEntropy returns the Shannon entropy of s in bits per byte.
func shannonEntropy(s string) float64 {
	if s == "" {
		return 0
	}
	var counts [256]int
	for i := 0; i < len(s); i++ {
		counts[s[i]]++
	}
	n := float64(len(s))
	var h float64
	for _, c := range counts {
		if c == 0 {
			continue
		}
		p := float64(c) / n
		h -= p * math.Log2(p)
	}
	return h
}

// distinctBytes counts the distinct byte values in s.
func distinctBytes(s string) int {
	var seen [256]bool
	n := 0
	for i := 0; i < len(s); i++ {
		if seen[s[i]] {
			continue
		}
		seen[s[i]] = true
		n++
	}
	return n
}
