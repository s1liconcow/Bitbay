package provider

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
)

func TestDiscoverModelsWithoutNode(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/tags" || r.Method != "GET" || r.Header.Get("Authorization") != "" {
			t.Error("unexpected discovery request")
		}
		io.WriteString(w, `{"models":[{"name":"local:7b"},{"name":"invalid model"}]}`)
	}))
	defer srv.Close()
	t.Setenv("OLLAMA_HOST", srv.URL)
	t.Setenv("OLLAMA_MODEL", "local:7b")
	result := discover(t.Context(), "Ollama")
	if result.err != nil || len(result.models) != 1 || !result.models[0].IsDefault || result.models[0].Model != "local:7b" {
		t.Fatal(result)
	}
	if runtime.GOOS == "windows" {
		return
	}
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("BITBAY_TOKEN", "must-not-leak")
	for name, script := range map[string]string{
		"codex": `
[ "$1" = app-server ]
read -r init
echo '{"id":1,"result":{}}'
read -r initialized
read -r account
echo '{"id":2,"result":{"requiresOpenaiAuth":true,"account":{}}}'
read -r list
echo '{"id":3,"result":{"nextCursor":"page","data":[{"model":"hidden","hidden":true}]}}'
read -r list
case "$list" in *page*) ;; *) exit 1;; esac
echo '{"id":4,"result":{"data":[{"model":"test","isDefault":true,"supportedReasoningEfforts":[{"reasoningEffort":"high"},{"reasoningEffort":"unsupported"}],"defaultReasoningEffort":"high"}]}}'`,
		"claude": `
if [ "$1" = auth ]; then echo '{"loggedIn":true}'; exit 0; fi
read -r request
id=${request#*'"request_id":"'}
id=${id%%'"'*}
echo '{"type":"control_response","response":{"request_id":"'"$id"'","response":{"models":[{"value":"default","resolvedModel":"test","supportedEffortLevels":["high"]}]}}}'`,
		"agy": `
[ "$1" = models ]
echo 'test-high (Available)'`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\nset -e\n[ -z \"$BITBAY_TOKEN\" ]\n"+script+"\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"Codex CLI", "Claude Code", "Antigravity"} {
		r := discover(t.Context(), name)
		if r.err != nil || len(r.models) != 1 {
			t.Fatalf("%s: %+v", name, r)
		}
		m := r.models[0]
		if m.Model != "test" || m.Harness != name || !slices.Equal(m.Efforts, []string{"high"}) || m.IsDefault != (name != "Antigravity") || (name == "Codex CLI" && m.DefaultEffort != "high") {
			t.Errorf("%s: %+v", name, m)
		}
	}
}
