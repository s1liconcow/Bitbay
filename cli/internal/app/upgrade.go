package app

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/spf13/cobra"
)

func (a *application) upgrade(current string) *cobra.Command {
	var check bool
	cmd := &cobra.Command{
		Use: "upgrade", Short: "Download, verify and install the latest Bitbay CLI",
		Long: "Update this executable from the official Bitbay release host. Use --url only with a trusted self-hosted release server. Restart running providers to use the new version.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			// Workspace settings and task environments must never select the
			// source of an executable or send credentials to a release server.
			origin := defaultURL
			if c.Flags().Changed("url") {
				var err error
				if origin, err = validURL(a.origin); err != nil {
					return err
				}
			}
			target, err := os.Executable()
			if err != nil {
				return err
			}
			target, err = filepath.EvalSymlinks(target)
			if err != nil {
				return err
			}
			latest, newer, err := upgradeCLI(c.Context(), origin, current, target, check)
			if err != nil {
				return fmt.Errorf("upgrade Bitbay: %w", err)
			}
			out := c.OutOrStdout()
			if a.json {
				return json.NewEncoder(out).Encode(map[string]any{
					"current": current, "latest": latest, "upgraded": newer && !check,
				})
			}
			switch {
			case !newer:
				fmt.Fprintf(out, "Bitbay %s is up to date.\n", current)
			case check:
				fmt.Fprintf(out, "Bitbay %s is available. Run bitbay upgrade to update from %s.\n", latest, current)
			default:
				fmt.Fprintf(out, "Upgraded Bitbay from %s to %s. Restart running providers to use the new version.\n", current, latest)
			}
			return nil
		},
	}
	cmd.Flags().BoolVar(&check, "check", false, "Check for a newer version without installing it")
	return cmd
}

func versionParts(version string) ([]uint64, error) {
	parts := strings.Split(version, ".")
	var numbers []uint64
	if len(parts) != 3 {
		return nil, errors.New("expected a major.minor.patch CLI version")
	}
	for _, part := range parts {
		n, err := strconv.ParseUint(part, 10, 64)
		if err != nil || strconv.FormatUint(n, 10) != part {
			return nil, errors.New("invalid CLI version")
		}
		numbers = append(numbers, n)
	}
	return numbers, nil
}

func downloadRelease(ctx context.Context, url string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	client := &http.Client{Timeout: 2 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("download %s returned %s", url, res.Status)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if int64(len(data)) > limit {
		return nil, errors.New("release download exceeds size limit")
	}
	return data, err
}

func upgradeCLI(ctx context.Context, origin, current, target string, check bool) (string, bool, error) {
	installed, err := versionParts(current)
	if err != nil {
		return "", false, err
	}
	original, err := os.Stat(target)
	if err != nil {
		return "", false, err
	}
	var release struct {
		Version  string
		Archives map[string]string
	}
	data, err := downloadRelease(ctx, origin+"/cli/latest.json", 64<<10)
	if err != nil {
		return "", false, err
	}
	if err := json.Unmarshal(data, &release); err != nil {
		return "", false, errors.New("invalid CLI release manifest")
	}
	latest, err := versionParts(release.Version)
	if err != nil {
		return "", false, err
	}
	newer := slices.Compare(latest, installed) > 0
	if !newer {
		return release.Version, false, nil
	}

	name, ext := "bitbay", ".tar.gz"
	if runtime.GOOS == "windows" {
		name, ext = "bitbay.exe", ".zip"
	}
	archive := fmt.Sprintf("bitbay_%s_%s_%s%s", release.Version, runtime.GOOS, runtime.GOARCH, ext)
	hash := release.Archives[archive]
	if len(hash) != sha256.Size*2 {
		return "", false, fmt.Errorf("no checksum for %s", archive)
	}
	if check {
		return release.Version, true, nil
	}
	data, err = downloadRelease(ctx, origin+"/cli/v"+release.Version+"/"+archive, 32<<20)
	if err != nil {
		return "", false, err
	}
	if fmt.Sprintf("%x", sha256.Sum256(data)) != hash {
		return "", false, fmt.Errorf("SHA-256 checksum mismatch for %s", archive)
	}

	// Stage on the same filesystem so the final rename is atomic on Unix.
	dir, err := os.MkdirTemp(filepath.Dir(target), ".bitbay-upgrade-*")
	if err != nil {
		return "", false, err
	}
	defer os.Remove(dir)
	staged := filepath.Join(dir, name)
	f, err := os.OpenFile(staged, os.O_CREATE|os.O_EXCL|os.O_WRONLY, original.Mode().Perm())
	if err != nil {
		return "", false, err
	}
	defer os.Remove(staged)
	err = unpackCLI(data, name, f)
	closeErr := f.Close()
	if err != nil {
		return "", false, err
	}
	if closeErr != nil {
		return "", false, closeErr
	}
	probeCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	probe := exec.CommandContext(probeCtx, staged, "--version")
	probe.Env = []string{"NO_COLOR=1"}
	output, err := probe.Output()
	if err != nil || strings.TrimSpace(string(output)) != "bitbay version "+release.Version {
		return "", false, errors.New("downloaded CLI failed its version check")
	}
	if info, err := os.Stat(target); err != nil || !os.SameFile(info, original) {
		return "", false, errors.New("installation changed during upgrade, try again")
	}
	if err := replaceCLI(target, staged); err != nil {
		return "", false, err
	}
	return release.Version, true, nil
}

func unpackCLI(data []byte, name string, out io.Writer) error {
	// Copy exactly one regular executable. Never use an archive path on disk.
	const maxSize = 128 << 20
	invalid := errors.New("invalid Bitbay CLI archive")
	var src io.Reader
	if name == "bitbay.exe" {
		z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
		if err != nil || len(z.File) != 1 || z.File[0].Name != name || !z.File[0].Mode().IsRegular() {
			return invalid
		}
		r, err := z.File[0].Open()
		if err != nil {
			return err
		}
		defer r.Close()
		src = r
	} else {
		gz, err := gzip.NewReader(bytes.NewReader(data))
		if err != nil {
			return invalid
		}
		defer gz.Close()
		r := tar.NewReader(gz)
		h, err := r.Next()
		if err != nil || h.Name != name || h.Typeflag != tar.TypeReg {
			return invalid
		}
		src = r
	}
	n, err := io.Copy(out, io.LimitReader(src, maxSize+1))
	if err != nil {
		return err
	}
	if n == 0 || n > maxSize {
		return invalid
	}
	if r, ok := src.(*tar.Reader); ok {
		if _, err := r.Next(); err != io.EOF {
			return invalid
		}
	}
	return nil
}

func replaceCLI(target, staged string) error {
	if runtime.GOOS != "windows" {
		return os.Rename(staged, target)
	}
	// Windows permits renaming a running executable but not overwriting it.
	backup := staged + ".old"
	if err := os.Rename(target, backup); err != nil {
		return err
	}
	if err := os.Rename(staged, target); err != nil {
		if restoreErr := os.Rename(backup, target); restoreErr != nil {
			return fmt.Errorf("%w (restore the previous CLI from %s: %v)", err, backup, restoreErr)
		}
		return err
	}
	// An active process can keep this locked until it exits.
	_ = os.Remove(backup)
	return nil
}
