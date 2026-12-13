package app

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func testArchive(t *testing.T, name, contents string, windows bool) []byte {
	t.Helper()
	var b bytes.Buffer
	if windows {
		z := zip.NewWriter(&b)
		w, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = w.Write([]byte(contents)); err != nil {
			t.Fatal(err)
		}
		if err = z.Close(); err != nil {
			t.Fatal(err)
		}
	} else {
		g := gzip.NewWriter(&b)
		w := tar.NewWriter(g)
		if err := w.WriteHeader(&tar.Header{Name: name, Mode: 0755, Size: int64(len(contents))}); err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(contents)); err != nil {
			t.Fatal(err)
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		if err := g.Close(); err != nil {
			t.Fatal(err)
		}
	}
	return b.Bytes()
}

func TestUpgradeArchiveNames(t *testing.T) {
	for _, binary := range []string{"bitbay", "bitbay.exe"} {
		for _, path := range []string{binary, "../" + binary, "other"} {
			var out bytes.Buffer
			data := testArchive(t, path, "program", binary == "bitbay.exe")
			err := unpackCLI(data, binary, &out)
			if path == binary && (err != nil || out.String() != "program") {
				t.Fatalf("invalid extraction for %s: %v", path, err)
			}
			if path != binary && (err == nil || out.Len() != 0) {
				t.Errorf("accepted unexpected path %q", path)
			}
		}
	}
}

func TestUpgradeChecksReleaseWithoutLoginOrDownload(t *testing.T) {
	t.Setenv("BITBAY_TOKEN", "rdp.private")
	t.Setenv("BITBAY_CONFIG", t.TempDir())
	t.Setenv("BITBAY_URL", "https://untrusted.invalid")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.Header.Get("Authorization") != "" || r.URL.Path != "/cli/latest.json" {
			t.Errorf("unexpected release request %s", r.URL)
		}
		ext := ".tar.gz"
		if runtime.GOOS == "windows" {
			ext = ".zip"
		}
		archive := fmt.Sprintf("bitbay_0.10.0_%s_%s%s", runtime.GOOS, runtime.GOARCH, ext)
		fmt.Fprintf(w, "{\"version\":\"0.10.0\",\"archives\":{%q:%q}}", archive, strings.Repeat("a", 64))
	}))
	defer srv.Close()
	for _, version := range []string{"0.9.5", "0.10.0", "1.0.0"} {
		cmd := New(version)
		args := []string{"upgrade", "--url", srv.URL, "--json", "--no-input"}
		if version == "0.9.5" {
			args = append(args, "--check")
		}
		var out bytes.Buffer
		cmd.SetArgs(args)
		cmd.SetOut(&out)
		if err := cmd.Execute(); err != nil {
			t.Fatal(err)
		}
		var result struct {
			Current, Latest string
			Upgraded        bool
		}
		if json.Unmarshal(out.Bytes(), &result) != nil || result.Current != version || result.Latest != "0.10.0" || result.Upgraded {
			t.Errorf("unexpected result %s", out.String())
		}
	}
}

func TestUpgradeOnlyInstallsVerifiedNewerCLI(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the test executable is a shell script")
	}
	const version = "0.10.0"
	const good = "#!/bin/sh\necho bitbay version 0.10.0\n"
	filename := "bitbay_" + version + "_" + runtime.GOOS + "_" + runtime.GOARCH + ".tar.gz"
	for _, scenario := range []string{"success", "redirect", "invalid version", "missing checksum", "bad checksum", "wrong version", "bad archive"} {
		t.Run(scenario, func(t *testing.T) {
			dir := t.TempDir()
			target := filepath.Join(dir, "bitbay")
			if err := os.WriteFile(target, []byte("old"), 0755); err != nil {
				t.Fatal(err)
			}
			archive := testArchive(t, "bitbay", good, false)
			if scenario == "wrong version" {
				archive = testArchive(t, "bitbay", "#!/bin/sh\necho bitbay version 0.9.0\n", false)
			}
			if scenario == "bad archive" {
				archive = []byte("not gzip")
			}
			hash := fmt.Sprintf("%x", sha256.Sum256(archive))
			switch scenario {
			case "missing checksum":
				hash = ""
			case "bad checksum":
				hash = strings.Repeat("0", 64)
			}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/cli/latest.json":
					if scenario == "redirect" {
						http.Redirect(w, r, "/unexpected", http.StatusFound)
						return
					}
					if scenario == "invalid version" {
						fmt.Fprint(w, "{\"version\":\"../../bad\"}")
						return
					}
					fmt.Fprintf(w, "{\"version\":%q,\"archives\":{%q:%q}}", version, filename, hash)
				case "/cli/v" + version + "/" + filename:
					_, _ = w.Write(archive)
				default:
					t.Errorf("unexpected request %s", r.URL)
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()
			latest, changed, err := upgradeCLI(context.Background(), srv.URL, "0.9.9", target, false)
			want := "old"
			if scenario == "success" {
				if err != nil || latest != version || !changed {
					t.Fatalf("upgrade failed: %v", err)
				}
				want = good
			} else if err == nil || changed {
				t.Fatal("accepted invalid release")
			}
			if data, err := os.ReadFile(target); err != nil || string(data) != want {
				t.Fatalf("unexpected file contents after upgrade: %v", err)
			}
			if files, err := os.ReadDir(dir); err != nil || len(files) != 1 {
				t.Fatalf("upgrade left temporary files: %v, %v", files, err)
			}
		})
	}
}
