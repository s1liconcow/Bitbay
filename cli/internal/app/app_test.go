package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func runCLI(t *testing.T, args ...string) (string, error) {
	t.Helper()
	cmd := New("test")
	var out bytes.Buffer
	cmd.SetOut(&out)
	cmd.SetErr(&out)
	cmd.SilenceUsage = true
	cmd.SilenceErrors = true
	cmd.SetArgs(args)
	err := cmd.ExecuteContext(context.Background())
	return out.String(), err
}
func TestAgentJSONAndArtifactRoundTrip(t *testing.T) {
	token := "rdr.workspace.run-test.secret"
	var uploaded []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("missing task credential")
			w.WriteHeader(401)
			return
		}
		if r.URL.Path == "/api/cli/artifact" {
			if r.Method == "POST" {
				var b bytes.Buffer
				_, _ = b.ReadFrom(r.Body)
				uploaded = b.Bytes()
				_, _ = w.Write([]byte(`{"id":"artifact-test"}`))
			} else {
				_, _ = w.Write(uploaded)
			}
			return
		}
		var body struct {
			Command   string `json:"command"`
			RequestID string `json:"requestId"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.RequestID == "" {
			t.Error("missing idempotency key")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[{"id":"repo","name":"Design 🚀"}]`))
	}))
	defer srv.Close()
	t.Setenv("BITBAY_CONFIG", filepath.Join(t.TempDir(), "missing.json"))
	t.Setenv("BITBAY_AGENT_TOKEN", token)
	t.Setenv("BITBAY_URL", srv.URL)
	out, err := runCLI(t, "repos", "list", "--json", "--no-input")
	if err != nil {
		t.Fatal(err)
	}
	if !json.Valid([]byte(out)) || strings.Contains(out, "\x1b") || strings.Contains(out, token) {
		t.Fatalf("invalid machine output: %q", out)
	}
	dir := t.TempDir()
	file := filepath.Join(dir, "report.bin")
	data := []byte{0, 1, 2, 255}
	if err = os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = runCLI(t, "--json", "artifacts", "upload", file); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, "download.bin")
	if _, err = runCLI(t, "--json", "artifacts", "download", "artifact-test", "--output", dest); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(dest)
	if !bytes.Equal(b, data) {
		t.Fatal("binary bytes changed")
	}
	if _, err = runCLI(t, "artifacts", "download", "artifact-test", "-o", dest, "--json"); err == nil {
		t.Fatal("overwrote an existing file")
	}
}
func TestCredentialsStayBoundToOrigin(t *testing.T) {
	t.Setenv("BITBAY_CONFIG", filepath.Join(t.TempDir(), "config.json"))
	t.Setenv("BITBAY_AGENT_TOKEN", "")
	t.Setenv("BITBAY_TOKEN", "")
	t.Setenv("BITBAY_URL", "")
	if err := saveConfig(config{"https://one.example", "rdp.workspace.provider.secret"}); err != nil {
		t.Fatal(err)
	}
	if _, err := (&application{origin: "https://two.example"}).client(); err == nil {
		t.Fatal("sent saved credentials to another origin")
	}
	for _, origin := range []string{"http://external.example", "https://user:password@example.com", "https://example.com/path", "https://example.com?secret=1"} {
		if _, err := validURL(origin); err == nil {
			t.Fatalf("accepted unsafe origin %q", origin)
		}
	}
}
func TestNoInputDoesNotPromptAndErrorsAreUseful(t *testing.T) {
	t.Setenv("BITBAY_CONFIG", filepath.Join(t.TempDir(), "missing.json"))
	t.Setenv("BITBAY_TOKEN", "")
	t.Setenv("BITBAY_AGENT_TOKEN", "")
	out, err := runCLI(t, "auth", "login", "--json", "--no-input")
	if err == nil || !strings.Contains(err.Error(), "token-stdin") {
		t.Fatalf("unexpected result %s %v", out, err)
	}
	out, err = runCLI(t, "tools", "--json")
	if err != nil || !json.Valid([]byte(out)) {
		t.Fatal(out, err)
	}
}
func TestTerminalTextCannotInjectControlSequences(t *testing.T) {
	if got := safe("hello\x1b[2J\x1b]0;bad\x07world"); strings.ContainsAny(got, "\x1b\x07") {
		t.Fatal("untrusted terminal escapes rendered")
	}
}

func TestSetupCodeIsExchangedOnceAndOnlyProviderTokenIsSaved(t *testing.T) {
	const code = "rdc.workspace.provider.one-time"
	const token = "rdp.workspace.provider.durable"
	var redeemed bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" {
			t.Error("expected POST")
		}
		switch r.URL.Path {
		case "/api/provider/pair":
			if r.Header.Get("Authorization") != "Bearer "+code || redeemed {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			redeemed = true
			_ = json.NewEncoder(w).Encode(map[string]string{"token": token})
		case "/api/cli":
			if r.Header.Get("Authorization") != "Bearer "+token {
				t.Error("wrong credential used for status")
			}
			_, _ = w.Write([]byte(`{"workspace":"QA"}`))
		default:
			t.Error("unexpected endpoint")
		}
	}))
	defer srv.Close()
	t.Setenv("BITBAY_CONFIG", filepath.Join(t.TempDir(), "login.json"))
	t.Setenv("BITBAY_URL", "https://old.example")
	t.Setenv("BITBAY_TOKEN", "rdp.workspace.other.stale")
	for i, input := range []string{code + "\r\n", code, ""} {
		cmd := New("test")
		var out bytes.Buffer
		cmd.SetIn(strings.NewReader(input))
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"auth", "login", "--url", srv.URL, "--no-input", "--token-stdin", "--json"})
		err := cmd.ExecuteContext(context.Background())
		if (err == nil) != (i == 0) || strings.Contains(out.String(), token) || strings.Contains(out.String(), code) {
			t.Fatalf("unexpected login result on attempt %d", i)
		}
		if saved, err := readConfig(); err != nil || saved.URL != srv.URL || saved.Token != token {
			t.Fatal("provider login wasn't preserved")
		}
	}
}

func TestSetupIsOfflineAndUsesTheSelectedWorkspace(t *testing.T) {
	t.Setenv("BITBAY_CONFIG", filepath.Join(t.TempDir(), "missing.json"))
	t.Setenv("BITBAY_URL", "https://old.example")
	t.Setenv("BITBAY_TOKEN", "rdp.workspace.provider.secret")
	guideText, err := runCLI(t, "setup", "--url", "https://new.example/")
	if err != nil || strings.Count(guideText, "curl") != 1 || strings.Contains(guideText, "bitbay auth") || strings.Contains(guideText, "bitbay provider") {
		t.Fatal(guideText, err)
	}
	out, err := runCLI(t, "setup", "--url", "https://new.example/", "--json", "--no-input")
	var guide map[string]string
	if err != nil || json.Unmarshal([]byte(out), &guide) != nil ||
		!strings.Contains(guide["install"], "https://new.example/install.") ||
		guide["login"] != "bitbay auth login --url https://new.example" ||
		strings.Contains(out, "secret") || strings.Contains(out, "old.example") {
		t.Fatal(out, err)
	}
	for _, platform := range []string{"darwin", "linux", "windows"} {
		_, cmd, err := installCommand(platform, "https://demo.example")
		if err != nil || (platform == "windows") != strings.Contains(cmd, "/install.ps1") ||
			(platform != "windows") != strings.HasSuffix(cmd, "/install.sh | sh") {
			t.Fatal(platform, cmd, err)
		}
	}
	if _, err := runCLI(t, "setup", "--url", "https://host.example;echo", "--json"); err == nil {
		t.Fatal("unsafe host was included in a shell command")
	}
}

func TestHookOnlyForwardsPublicEnvelope(t *testing.T) {
	var requests int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		var body struct {
			Command string
			Args    map[string]any
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if body.Command != "activity.record" || body.Args["kind"] != "tool.completed" || body.Args["tool"] != "Read" || len(body.Args) != 2 {
			t.Errorf("unexpected envelope: %#v", body)
		}
		w.Write([]byte(`{"recorded":true}`))
	}))
	defer srv.Close()
	t.Setenv("BITBAY_URL", srv.URL)
	t.Setenv("BITBAY_AGENT_TOKEN", "rdr.workspace.run-test.secret")
	for _, name := range []string{"PostToolUse", "NotAnEvent"} {
		cmd := New("test")
		cmd.SetIn(strings.NewReader(`{"hook_event_name":"` + name + `","tool_name":"Read","tool_input":"private","tool_response":"private","transcript_path":"/secret"}`))
		cmd.SetArgs([]string{"hook"})
		if err := cmd.ExecuteContext(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if requests != 1 {
		t.Fatalf("got %d requests", requests)
	}
}
