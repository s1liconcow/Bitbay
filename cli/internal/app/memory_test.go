package app

import (
	"encoding/json"
	"github.com/ncruces/go-sqlite3/driver"
	"github.com/ncruces/go-sqlite3/ext/fts5"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMemoryCLI(t *testing.T) {
	dir := t.TempDir()
	token := "rdr.workspace.test.secret"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Command, RequestID string
			Args               map[string]any
		}
		if err := json.NewDecoder(r.Body).Decode(&b); err != nil || b.RequestID == "" || r.URL.Path != "/api/cli" || r.Header.Get("Authorization") != "Bearer "+token {
			t.Errorf("invalid memory request: %v", err)
		}
		var result any
		switch b.Command {
		case "memory.query":
			if b.Args["query"] != "release café" || b.Args["issue"] != "ENG-1" || b.Args["kind"] != "note" {
				t.Error(b.Args)
			}
			result = map[string]any{"entries": []map[string]any{{"id": "m1", "text": "release café"}}}
		case "memory.contribute":
			if b.Args["repo"] != "app" || b.Args["text"] != "release café" {
				t.Error(b.Args)
			}
			result = map[string]any{"id": "m1"}
		case "memory.checkout":
			if b.Args["repo"] != "app" {
				t.Error(b.Args)
			}
			if b.Args["after"] == float64(0) {
				result = map[string]any{"through": 4, "next": 2, "entries": []map[string]any{{"id": "m1", "seq": 2, "text": "release café"}}}
			} else {
				if b.Args["through"] != float64(4) || b.Args["after"] != float64(2) {
					t.Error("missing snapshot boundary")
				}
				result = map[string]any{"through": 4, "next": nil, "entries": []map[string]any{{"id": "m2", "seq": 4, "text": "release notes"}}}
			}
		default:
			t.Error(b.Command)
		}
		_ = json.NewEncoder(w).Encode(result)
	}))
	defer srv.Close()
	t.Setenv("BITBAY_CONFIG", filepath.Join(dir, "config.json"))
	t.Setenv("BITBAY_AGENT_TOKEN", token)
	t.Setenv("BITBAY_URL", srv.URL)
	for _, args := range [][]string{
		{"tools"},
		{"memory", "contribute", "--repo", "app", "release café"},
		{"memory", "query", "release", "café", "--issue", "ENG-1", "--kind", "note"},
	} {
		out, err := runCLI(t, append(args, "--json", "--no-input")...)
		if err != nil || !json.Valid([]byte(out)) || strings.Contains(out, token) || (args[0] == "tools" && !strings.Contains(out, "memory checkout")) {
			t.Fatalf("output %s: %v", out, err)
		}
	}
	dest := filepath.Join(dir, "shared.sqlite")
	export := []string{"memory", "checkout", "--repo", "app", "--output", dest, "--limit", "1", "--json"}
	if out, err := runCLI(t, export...); err != nil || !strings.Contains(out, `"entries":2`) {
		t.Fatalf("export %s: %v", out, err)
	}
	if _, err := runCLI(t, export...); err == nil {
		t.Fatal("overwrote existing checkout")
	}
	info, err := os.Stat(dest)
	if err != nil || info.Size() == 0 {
		t.Fatal("missing database")
	}
	db, err := driver.Open(dest, fts5.Register)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var hits int
	if err := db.QueryRow("SELECT count(*) FROM memory WHERE memory MATCH 'release'").Scan(&hits); err != nil || hits != 2 {
		t.Fatalf("offline FTS5: %d %v", hits, err)
	}
}
