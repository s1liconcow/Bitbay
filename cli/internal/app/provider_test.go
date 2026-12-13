package app

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestProviderLoginAndOllamaTaskWithoutNode(t *testing.T) {
	// The installer checks Git before pairing. This planning task needs no
	// checkout, so an otherwise empty PATH is sufficient for the whole run.
	dir := t.TempDir()
	git := "git"
	if runtime.GOOS == "windows" {
		git += ".exe"
	}
	if err := os.WriteFile(filepath.Join(dir, git), []byte("unused"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("BITBAY_CONFIG", filepath.Join(dir, "config.json"))
	t.Setenv("BITBAY_MCP_CONFIG", "")
	t.Setenv("BITBAY_CAPABILITIES", `[{"harness":"Ollama","model":"local","efforts":["high"]}]`)
	t.Setenv("BITBAY_TOKEN", "")
	t.Setenv("BITBAY_AGENT_TOKEN", "")
	const code = "rdc.workspace.machine.one-time"
	token := "rdp.workspace.machine." + strings.Repeat("a", 43)
	var claims, pairs, finishes atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		if r.URL.Path == "/api/provider/pair" {
			if auth != "Bearer "+code || pairs.Add(1) != 1 {
				t.Error("unexpected pair request")
			}
			fmt.Fprintf(w, `{"token":%q}`, token)
			return
		}
		if r.URL.Path == "/api/generate" {
			var v struct{ Model, Think, Prompt, Format string }
			if auth != "" || json.NewDecoder(r.Body).Decode(&v) != nil || v.Model != "local" || v.Think != "high" || v.Prompt != "Plan" || v.Format != "json" {
				t.Error("unexpected model request")
			}
			w.Header().Set("Content-Type", "application/x-ndjson")
			fmt.Fprintln(w, `{"response":"{\"reply\":\"Ready\"}","done":true,"prompt_eval_count":8,"eval_count":3}`)
			return
		}
		if auth != "Bearer "+token {
			t.Error("missing provider credential")
		}
		switch r.URL.Path {
		case "/api/cli":
			fmt.Fprint(w, `{"workspace":"Test"}`)
		case "/api/provider/claim":
			var v struct {
				Protocol, Concurrency int
				Models                []struct{ Model string }
			}
			if json.NewDecoder(r.Body).Decode(&v) != nil || v.Protocol != 5 || v.Concurrency != 1 || len(v.Models) != 1 || v.Models[0].Model != "local" {
				t.Error("invalid claim")
			}
			if claims.Add(1) > 1 {
				w.WriteHeader(http.StatusUnauthorized)
				fmt.Fprint(w, `{"error":"test complete"}`)
				return
			}
			fmt.Fprint(w, `{"harness":"Ollama","job":{"role":"chief","id":"test","lease":"active","prompt":"Plan","harness":"Ollama","runtime":{"model":"local","effort":"high"}}}`)
		case "/api/provider/heartbeat":
			fmt.Fprint(w, `{"status":"Running"}`)
		case "/api/provider/finish":
			var v struct {
				Answer, Lease, Run string
				Failed             bool
				Usage              struct{ Calls, InputTokens, OutputTokens int }
			}
			if json.NewDecoder(r.Body).Decode(&v) != nil || v.Failed || v.Run != "test" || v.Lease != "active" || v.Answer != `{"reply":"Ready"}` || v.Usage.Calls != 1 || v.Usage.InputTokens != 8 || v.Usage.OutputTokens != 3 {
				t.Errorf("unexpected finish: %+v", v)
			}
			finishes.Add(1)
			fmt.Fprint(w, `{"status":"Submitted"}`)
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
		}
	}))
	defer srv.Close()
	t.Setenv("OLLAMA_HOST", srv.URL)
	t.Setenv("BITBAY_URL", srv.URL)
	for i := 0; i < 2; i++ {
		cmd := New("test")
		var log bytes.Buffer
		cmd.SilenceErrors, cmd.SilenceUsage = true, true
		cmd.SetOut(&log)
		cmd.SetErr(&log)
		args := []string{"provider", "start", "--login", "--url", srv.URL, "--no-input", "--concurrency", "1"}
		if i == 0 {
			args = append(args, "--token-stdin")
			cmd.SetIn(strings.NewReader(code + "\r\n"))
		}
		cmd.SetArgs(args)
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		err := cmd.ExecuteContext(ctx)
		cancel()
		if err == nil || !strings.Contains(err.Error(), "test complete") || strings.Contains(log.String(), token) || strings.Contains(log.String(), code) {
			t.Fatalf("unexpected provider result: %v, %s", err, log.String())
		}
	}
	if pairs.Load() != 1 || finishes.Load() != 1 || claims.Load() != 3 {
		t.Fatal("pairing, task, or saved login did not run")
	}
}

func TestProviderChecksGitBeforePairing(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	_, err := runCLI(t, "provider", "start", "--login", "--token-stdin", "--no-input")
	if err == nil || !strings.Contains(err.Error(), "install Git") {
		t.Fatal(err)
	}
}

func TestProviderConcurrencyValidatedBeforeLogin(t *testing.T) {
	for _, value := range []string{"0", "257", "-1", "1.5", "many"} {
		t.Setenv("BITBAY_PROVIDER_CONCURRENCY", value)
		_, err := runCLI(t, "provider", "start", "--login", "--no-input")
		if err == nil || !strings.Contains(err.Error(), "--concurrency") {
			t.Fatalf("accepted invalid concurrency %q: %v", value, err)
		}
	}
}
