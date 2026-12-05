package handler

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// A private upstream path may contain a standard endpoint's segment
// (/qwen3/v1/embeddings); a passthrough call is still recorded as /x/{model}.
func TestNormalizeInboundEndpointCustomPassthrough(t *testing.T) {
	for path, want := range map[string]string{
		"/x/qwen3-embedding-0.6b/qwen3/v1/embeddings": "/x/qwen3-embedding-0.6b",
		"/x/asr-process/tuling/asrc/v3/process":       "/x/asr-process",
		"/x/whisper-asr":                              "/x/whisper-asr",
		"/x/whisper-asr/":                             "/x/whisper-asr",
	} {
		require.Equal(t, want, NormalizeInboundEndpoint(path), path)
	}
	require.Equal(t, EndpointEmbeddings, NormalizeInboundEndpoint("/v1/embeddings"), "standard entries unchanged")
}
