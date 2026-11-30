package reqlog

import "unicode/utf8"

// The bodies of a document are written into the bulk request straight from
// their captured bytes: no string copy, no encoder buffer, and their encoded
// size is known exactly before anything is written (docPlan). The escaping is
// the one encoding/json writes for a string with HTML escaping off: '"', '\\'
// and the control characters escaped (\n \r \t \b \f, the others as \u00XX),
// U+2028 and U+2029 as \u escapes, and every byte that is not part of valid
// UTF-8 replaced by U+FFFD (three bytes); everything else as it is. The worst
// case is a control character: one byte becomes six. escapedPrefix and appendEscaped agree byte for byte
// (TestEscapedMatchesEncodingJSON).

const hexDigits = "0123456789abcdef"

// replacementChar is U+FFFD in UTF-8.
const replacementChar = "\xef\xbf\xbd"

// U+2028 and U+2029 are escaped (encoding/json does, for JavaScript).
const (
	lineSeparator      = 0x2028
	paragraphSeparator = 0x2029
)

// jsonSafe[c] is true for the ASCII bytes written as they are.
var jsonSafe = func() (t [utf8.RuneSelf]bool) {
	for c := 0x20; c < utf8.RuneSelf; c++ {
		t[c] = c != '"' && c != '\\'
	}
	return t
}()

// escapedUnit is the unit at the start of b (one byte, or one valid rune): how
// many bytes of b it spans and how many its escaping takes.
func escapedUnit(b []byte) (width, size int) {
	c := b[0]
	if c < utf8.RuneSelf {
		switch {
		case jsonSafe[c]:
			return 1, 1
		case c == '"', c == '\\', c == '\n', c == '\r', c == '\t', c == '\b', c == '\f':
			return 1, 2
		}
		return 1, 6 // \u00XX
	}
	r, w := utf8.DecodeRune(b)
	switch {
	case r == utf8.RuneError && w == 1:
		return 1, len(replacementChar)
	case r == lineSeparator, r == paragraphSeparator:
		return w, 6 // \u2028, \u2029
	}
	return w, w
}

// growBuffer makes room for n more bytes in buf: doubling, as append does,
// while the buffer is below limit, and exactly what is needed beyond it. A
// document of limit bytes or more is alone in its batch, so it costs exactly
// its size, not append's rounding (or slices.Grow's temporary, which the
// compiler does not always elide).
func growBuffer(buf []byte, n, limit int) []byte {
	need := len(buf) + n
	if cap(buf) >= need {
		return buf
	}
	out := make([]byte, len(buf), max(need, min(2*cap(buf), limit)))
	copy(out, buf)
	return out
}

// escapedLen is the length of the escaping of b, quotes not included.
func escapedLen(b []byte) int {
	_, size := escapedPrefix(b, -1)
	return size
}

// escapedPrefix returns the longest prefix of b whose escaping takes at most
// limit bytes, and the length of that escaping (limit < 0: all of b). The
// prefix never ends inside a valid rune, so it is the captured bytes up to a
// character boundary, not a repaired copy.
func escapedPrefix(b []byte, limit int) (n, size int) {
	for n < len(b) {
		w, e := 1, 1
		if c := b[n]; c >= utf8.RuneSelf || !jsonSafe[c] {
			w, e = escapedUnit(b[n:])
		}
		if limit >= 0 && size+e > limit {
			break
		}
		n, size = n+w, size+e
	}
	return n, size
}

// appendEscaped appends the escaping of b (quotes not included) to dst.
func appendEscaped(dst, b []byte) []byte {
	start := 0 // the first byte of b not yet copied
	for i := 0; i < len(b); {
		c := b[i]
		if c < utf8.RuneSelf {
			if jsonSafe[c] {
				i++
				continue
			}
			dst = append(dst, b[start:i]...)
			switch c {
			case '"', '\\':
				dst = append(dst, '\\', c)
			case '\n':
				dst = append(dst, '\\', 'n')
			case '\r':
				dst = append(dst, '\\', 'r')
			case '\t':
				dst = append(dst, '\\', 't')
			case '\b':
				dst = append(dst, '\\', 'b')
			case '\f':
				dst = append(dst, '\\', 'f')
			default:
				dst = append(dst, '\\', 'u', '0', '0', hexDigits[c>>4], hexDigits[c&0xf])
			}
			i++
			start = i
			continue
		}
		r, w := utf8.DecodeRune(b[i:])
		switch {
		case r == utf8.RuneError && w == 1:
			dst = append(dst, b[start:i]...)
			dst = append(dst, replacementChar...)
		case r == lineSeparator:
			dst = append(dst, b[start:i]...)
			dst = append(dst, "\\u2028"...)
		case r == paragraphSeparator:
			dst = append(dst, b[start:i]...)
			dst = append(dst, "\\u2029"...)
		default:
			i += w
			continue
		}
		i += w
		start = i
	}
	return append(dst, b[start:]...)
}
