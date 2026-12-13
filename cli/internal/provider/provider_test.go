package provider

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func TestSteeringCancelsOnlyNewTurnsAndLeaseLossStopsWork(t *testing.T) {
	var revoked atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/provider/heartbeat" {
			t.Error("unexpected endpoint")
		}
		if revoked.Load() {
			w.WriteHeader(http.StatusConflict)
			return
		}
		io.WriteString(w, `{"instructions":[{"id":"revise","by":"Sam","text":"Retry"}]}`)
	}))
	defer server.Close()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	s := session{worker: &worker{origin: server.URL, http: server.Client()}, job: &job{ID: "run", Lease: "lease"}, cancel: cancel}
	turn, stop := context.WithCancel(ctx)
	defer stop()
	s.turn = stop
	if err := s.checkpoint(ctx, "Working"); err != nil || turn.Err() == nil || ctx.Err() != nil || len(s.instructions) != 1 {
		t.Fatal("steering did not interrupt the active turn", err)
	}
	next, stop := context.WithCancel(ctx)
	defer stop()
	s.turn = stop
	if err := s.checkpoint(ctx, ""); err != nil || next.Err() != nil || len(s.instructions) != 1 {
		t.Fatal("duplicate steering interrupted the new turn", err)
	}
	revoked.Store(true)
	if err := s.checkpoint(ctx, ""); status(err) != 409 || ctx.Err() == nil || next.Err() == nil {
		t.Fatal("lost lease did not cancel the task", err)
	}
}

func TestTraceRetryReusesID(t *testing.T) {
	var attempts atomic.Int32
	var id string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var v struct{ Run, Lease, ID, Text string }
		if r.URL.Path != "/api/provider/trace" || json.NewDecoder(r.Body).Decode(&v) != nil || v.Run != "job" || v.Lease != "lease" || v.Text != "Public progress" || len(v.ID) != 36 {
			t.Error("invalid trace event")
		}
		if attempts.Add(1) == 1 {
			id = v.ID
			w.WriteHeader(503)
			return
		}
		if v.ID != id {
			t.Error("retry changed event ID")
		}
		io.WriteString(w, `{"recorded":true}`)
	}))
	defer server.Close()
	s := session{worker: &worker{origin: server.URL, http: server.Client()}, job: &job{ID: "job", Lease: "lease", Streamed: true}}
	if err := s.checkpoint(t.Context(), "Public progress"); err != nil || attempts.Load() != 2 {
		t.Fatal("trace did not recover", err)
	}
}

func TestGeneratedFilesAndArtifactsStayInCheckout(t *testing.T) {
	dir, outside := t.TempDir(), t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	content := "result"
	for _, name := range []string{"../bad", "/tmp/escape", ".Git/config", `dir\bad`, "a//b", "a/./b"} {
		if err := writeGenerated(root, generatedFile{name, &content}); err == nil {
			t.Errorf("accepted %q", name)
		}
	}
	if err := writeGenerated(root, generatedFile{".bitbay/artifacts/out.txt", &content}); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		return
	}
	if err := root.Symlink(outside, "outside"); err != nil {
		t.Fatal(err)
	}
	if err := writeGenerated(root, generatedFile{"outside/out.txt", &content}); err == nil {
		t.Fatal("followed symlink directory")
	}
	if err := root.Symlink(filepath.Join(outside, "new"), "dangling"); err != nil {
		t.Fatal(err)
	}
	if err := writeGenerated(root, generatedFile{"dangling", &content}); err == nil {
		t.Fatal("followed dangling symlink")
	}
	if err := root.Symlink(outside, ".bitbay/artifacts/leak"); err != nil {
		t.Fatal(err)
	}
	if err := writeGenerated(root, generatedFile{".relaydeck/artifacts/out.txt", new("legacy")}); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if string(data) != content || r.Header.Get("X-Run-Lease") != "lease" || r.URL.Query().Get("name") != "out.txt" {
			t.Error("unexpected upload")
		}
	}))
	defer server.Close()
	s := session{worker: &worker{http: server.Client(), origin: server.URL}, job: &job{Lease: "lease"}, cwd: dir}
	files, err := s.upload(t.Context())
	if err != nil || !slices.Equal(files, []string{"out.txt"}) {
		t.Fatal(files, err)
	}
	if err := root.Rename(".bitbay", "moved"); err != nil {
		t.Fatal(err)
	}
	if err := root.Symlink("moved", ".bitbay"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.upload(t.Context()); err == nil {
		t.Fatal("followed symlink artifact root")
	}
}

func TestOllamaRefusesRemoteAndIncompleteStreams(t *testing.T) {
	s := session{}
	t.Setenv("OLLAMA_HOST", "https://example.com")
	if _, err := s.generate(t.Context(), "", "prompt", "json"); err == nil || !strings.Contains(err.Error(), "loopback") {
		t.Fatal(err)
	}
	for _, redirect := range []bool{false, true} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if redirect {
				http.Redirect(w, r, "/other", 307)
				return
			}
			w.Header().Set("Content-Type", "application/x-ndjson")
			io.WriteString(w, `{"response":"partial","done":false}`)
		}))
		t.Setenv("OLLAMA_HOST", server.URL)
		if _, err := s.generate(t.Context(), "", "prompt", "json"); err == nil {
			t.Fatal("accepted invalid generation")
		}
		server.Close()
	}
}

func TestProviderEnvironmentAndPublicTelemetry(t *testing.T) {
	for _, name := range []string{"BITBAY_TOKEN", "BITBAY_AGENT_TOKEN", "RELAYDECK_TOKEN", "GIT_CONFIG_VALUE_0"} {
		t.Setenv(name, "private-credential")
	}
	if strings.Contains(strings.Join(childEnv(), "\n"), "private-credential") {
		t.Fatal("inherited provider credentials")
	}
	s := session{job: &job{}, model: "local"}
	lines := events{observe: s.observe}
	for _, line := range []string{`{"type":"item.completed","item":{"type":"reasoning","text":"private"}}`,
		`{"type":"assistant","message":{"content":[{"type":"tool_use","input":"private"}]}}`,
		`{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":20,"cached_input_tokens":7}}`,
		`{"type":"result","usage":{"input_tokens":30,"output_tokens":0,"cache_read_input_tokens":10,"cache_creation_input_tokens":5},"total_cost_usd":0.02}`} {
		io.WriteString(&lines, line[:5])
		io.WriteString(&lines, line[5:]+"\r\n")
	}
	data := payload{}
	s.report(data)
	data["events"] = s.pending
	if strings.Contains(jsonText(data), "private") || *s.usage.Input != 55 || *s.usage.Output != 20 || s.usage.Cached != 17 || s.usage.Calls != 2 || s.usage.MissingCost != 1 || *s.usage.Cost != 0.02 {
		t.Fatal(jsonText(data))
	}
}
