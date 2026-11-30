package reqlog

import (
	"encoding/json"
	"strings"
	"unicode/utf8"
)

// The response id is the id the answer written to the client carries: the
// chatcmpl-… of a Chat Completions answer, the msg_… of an Anthropic message,
// the resp_… of a Responses answer, the responseId of a Gemini answer. It is
// read from the bytes the gateway actually wrote, after every conversion, so it
// is the id the client saw, never one of an upstream attempt that was retried
// or translated away.
//
// The extraction is AIStack's (sub2api internal/pkg/responseid, the observer of
// its body-log middleware), with the same fields and budgets:
//
//   - JSON: the top-level "id", else the top-level "responseId" (Gemini).
//   - SSE: per complete event, by its "type" (else its "event:" name):
//     response.* takes response.id, else the top-level response_id;
//     message_start takes message.id; an event without a type takes
//     responseId, else the top-level id when "object" is absent or a chat
//     completion (chunk). The first event that yields an id wins. SSE "id:"
//     lines, ids of output items and tool calls are never taken.
//
// Only the fields it looks for are kept; every other string is skipped byte by
// byte, so the state does not grow with the body. A value longer than 1 KiB, a
// captured token longer than 8 KiB or nesting deeper than 64 levels yields no
// id. A failure never affects the answer: the id is simply absent.

const (
	maxResponseIDBytes = 1024
	maxIDTokenBytes    = 8 * maxResponseIDBytes
	maxIDJSONDepth     = 64
)

// responseIDObserver follows one response across writes. The zero value is
// ready to use.
type responseIDObserver struct {
	id                    string
	fields                idJSONFields
	stream, initialized   bool
	linePrefix            []byte
	lineKind              byte
	lineBytes             int
	leadingSpace, afterCR bool
	eventName             []byte
	hasData               bool
}

// observeResponseID feeds p (bytes the client was sent) to o.
func observeResponseID[T []byte | string](o *responseIDObserver, p T, stream bool) {
	if !o.initialized {
		o.initialized, o.stream = true, stream
	}
	if o.id != "" {
		return
	}
	if !o.stream {
		consumeJSON(&o.fields, p)
		return
	}
	for i := 0; i < len(p); i++ {
		if o.id != "" {
			return
		}
		c := p[i]
		if o.afterCR {
			o.afterCR = false
			if c == '\n' {
				continue
			}
		}
		if c == '\r' || c == '\n' {
			o.endLine()
			o.afterCR = c == '\r'
			continue
		}
		o.lineBytes++
		if o.lineKind == 0 {
			if c == ':' {
				switch string(o.linePrefix) {
				case "data":
					o.lineKind, o.hasData = 'd', true
				case "event":
					o.lineKind = 'e'
					o.eventName = o.eventName[:0]
				default:
					o.lineKind = 'x'
				}
				o.leadingSpace = true
			} else if len(o.linePrefix) < 16 {
				o.linePrefix = append(o.linePrefix, c)
			} else {
				o.lineKind = 'x'
			}
			continue
		}
		if o.leadingSpace {
			o.leadingSpace = false
			if c == ' ' {
				continue
			}
		}
		switch o.lineKind {
		case 'd':
			o.fields.consume(c)
		case 'e':
			if len(o.eventName) < 128 {
				o.eventName = append(o.eventName, c)
			}
		}
	}
}

func (o *responseIDObserver) endLine() {
	if o.lineBytes == 0 {
		o.endEvent()
	} else if o.lineKind == 'd' {
		// Several data lines of one event are joined by a newline: two JSON
		// tokens must never run into one.
		o.fields.consume('\n')
	}
	o.lineBytes, o.lineKind = 0, 0
	o.linePrefix = o.linePrefix[:0]
}

func (o *responseIDObserver) endEvent() {
	if o.id == "" && o.hasData && o.fields.complete && !o.fields.failed {
		o.id = o.fields.streamID(string(o.eventName))
	}
	o.fields = idJSONFields{}
	o.hasData = false
	o.eventName = o.eventName[:0]
}

// finish returns the id. A stream may lack its final blank line; an
// interrupted one keeps the id of an earlier complete event.
func (o *responseIDObserver) finish() string {
	if o.stream {
		o.endEvent()
	} else if !o.fields.failed && o.id == "" {
		o.id = o.fields.values["id"]
		if o.id == "" {
			o.id = o.fields.values["responseId"]
		}
	}
	return o.id
}

type idFrame struct {
	kind, phase byte
	path, key   string
}

// idJSONFields understands just enough JSON structure to find the fields.
type idJSONFields struct {
	stack                                       []idFrame
	values                                      map[string]string
	quoted, escaped, keyToken, capture, literal bool
	started, complete, failed                   bool
	// topID: values["id"] is set.
	topID bool
	token []byte
}

// consumeJSON feeds a whole JSON body. Strings that are not captured are
// skipped up to their next quote or backslash in one loop, and the body is
// left alone once its top-level "id" is known (finish takes it whatever
// follows).
func consumeJSON[T []byte | string](j *idJSONFields, p T) {
	for i := 0; i < len(p); i++ {
		if j.failed || j.complete || j.topID {
			return
		}
		if j.quoted && !j.capture && !j.escaped {
			for i < len(p) && p[i] != '"' && p[i] != '\\' {
				i++
			}
			if i == len(p) {
				return
			}
		}
		j.consume(p[i])
	}
}

func (j *idJSONFields) wantsValue() bool {
	return len(j.stack) == 0 && !j.started || len(j.stack) > 0 && j.stack[len(j.stack)-1].phase == 'v'
}

func (j *idJSONFields) valueDone() {
	if len(j.stack) == 0 {
		j.complete = true
		return
	}
	j.stack[len(j.stack)-1].phase = ','
}

// field names the field the current value belongs to, when it is one of those
// looked for.
func (j *idJSONFields) field() string {
	if len(j.stack) == 0 {
		return ""
	}
	f := j.stack[len(j.stack)-1]
	if f.kind != '{' {
		return ""
	}
	switch f.path {
	case "$":
		switch f.key {
		case "id", "responseId", "response_id", "type", "object":
			return f.key
		}
	case "response", "message":
		if f.key == "id" {
			return f.path + ".id"
		}
	}
	return ""
}

func (j *idJSONFields) consume(c byte) {
	if j.failed || j.complete {
		return
	}
	if j.quoted {
		if j.capture {
			if len(j.token) < maxIDTokenBytes {
				j.token = append(j.token, c)
			} else {
				j.capture = false
				j.token = nil
			}
		}
		if j.escaped {
			j.escaped = false
			return
		}
		if c == '\\' {
			j.escaped = true
			return
		}
		if c != '"' {
			return
		}
		j.quoted = false
		var value string
		if j.capture && utf8.Valid(j.token) {
			_ = json.Unmarshal(j.token, &value)
		}
		if j.keyToken {
			f := &j.stack[len(j.stack)-1]
			f.key, f.phase = value, ':'
		} else {
			if key := j.field(); key != "" && len(value) <= maxResponseIDBytes && strings.TrimSpace(value) != "" {
				if j.values == nil {
					j.values = make(map[string]string)
				}
				if j.values[key] == "" {
					j.values[key] = value
					j.topID = j.topID || key == "id"
				}
			}
			j.valueDone()
		}
		j.token = j.token[:0]
		return
	}
	if j.literal {
		if !strings.ContainsRune(" \t\r\n,]}", rune(c)) {
			if len(j.token) < 64 {
				j.token = append(j.token, c)
			} else {
				j.failed = true
			}
			return
		}
		if !json.Valid(j.token) {
			j.failed = true
			return
		}
		j.literal = false
		j.token = j.token[:0]
		j.valueDone()
	}
	if strings.ContainsRune(" \t\r\n", rune(c)) {
		return
	}
	switch c {
	case '{', '[':
		if !j.wantsValue() || len(j.stack) >= maxIDJSONDepth {
			j.failed = true
			return
		}
		path := ""
		if len(j.stack) == 0 {
			if c == '{' {
				path = "$"
			}
		} else {
			parent := j.stack[len(j.stack)-1]
			if c == '{' && parent.path == "$" && (parent.key == "response" || parent.key == "message") {
				path = parent.key
			}
		}
		j.started = true
		phase := byte('v')
		if c == '{' {
			phase = 'k'
		}
		j.stack = append(j.stack, idFrame{kind: c, phase: phase, path: path})
	case '}', ']':
		if len(j.stack) == 0 {
			j.failed = true
			return
		}
		f := j.stack[len(j.stack)-1]
		if c == '}' && (f.kind != '{' || f.phase != 'k' && f.phase != ',') || c == ']' && (f.kind != '[' || f.phase != 'v' && f.phase != ',') {
			j.failed = true
			return
		}
		j.stack = j.stack[:len(j.stack)-1]
		j.valueDone()
	case ':':
		if len(j.stack) == 0 || j.stack[len(j.stack)-1].phase != ':' {
			j.failed = true
			return
		}
		j.stack[len(j.stack)-1].phase = 'v'
	case ',':
		if len(j.stack) == 0 || j.stack[len(j.stack)-1].phase != ',' {
			j.failed = true
			return
		}
		f := &j.stack[len(j.stack)-1]
		f.phase, f.key = 'v', ""
		if f.kind == '{' {
			f.phase = 'k'
		}
	case '"':
		j.keyToken = len(j.stack) > 0 && j.stack[len(j.stack)-1].kind == '{' && j.stack[len(j.stack)-1].phase == 'k'
		if !j.keyToken && !j.wantsValue() {
			j.failed = true
			return
		}
		j.quoted, j.capture = true, j.keyToken || j.field() != ""
		j.token = j.token[:0]
		if j.capture {
			j.token = append(j.token, c)
		}
	default:
		if !j.wantsValue() {
			j.failed = true
			return
		}
		j.literal = true
		j.token = append(j.token[:0], c)
	}
}

func (j *idJSONFields) streamID(event string) string {
	kind := j.values["type"]
	if kind == "" {
		kind = event
	}
	if strings.HasPrefix(kind, "response.") {
		if id := j.values["response.id"]; id != "" {
			return id
		}
		return j.values["response_id"]
	}
	if kind == "message_start" {
		return j.values["message.id"]
	}
	if kind != "" {
		return ""
	}
	if id := j.values["responseId"]; id != "" {
		return id
	}
	if object := j.values["object"]; object == "" || object == "chat.completion.chunk" || object == "chat.completion" {
		return j.values["id"]
	}
	return ""
}
