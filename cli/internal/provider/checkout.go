package provider

import (
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

func (s *session) repoURL() string {
	return s.origin + "/git/" + s.tenant + "/" + url.PathEscape(s.job.Repo) + ".git"
}

func (s *session) git(ctx context.Context, args ...string) (string, error) {
	dir := s.cwd
	if args[0] == "clone" {
		dir = s.root
	}
	cmd := command(ctx, dir, "git", append([]string{"-c", "core.hooksPath=" + os.DevNull}, args...)...)
	if args[0] == "clone" || args[0] == "push" {
		auth := base64.StdEncoding.EncodeToString([]byte("bitbay:" + s.job.GitToken))
		cmd.Env = append(cmd.Env, "GIT_CONFIG_COUNT=2", "GIT_CONFIG_KEY_0=http.extraHeader",
			"GIT_CONFIG_VALUE_0=Authorization: Basic "+auth, "GIT_CONFIG_KEY_1=credential.helper", "GIT_CONFIG_VALUE_1=", "GIT_TERMINAL_PROMPT=0")
	}
	return execute(cmd, "", nil)
}

func (s *session) checkout(ctx context.Context) error {
	if _, err := s.git(ctx, "clone", "--no-checkout", "--", s.repoURL(), s.cwd); err != nil {
		return err
	}
	start := cmp.Or(s.job.Start, s.job.Base)
	if _, err := s.git(ctx, "checkout", "-B", s.job.Branch, start); err != nil {
		return err
	}
	return s.checkpoint(ctx, "Checked out "+limit(start, 10)+".")
}

func (s *session) publish(ctx context.Context, output payload) error {
	if err := s.checkpoint(ctx, "Collecting Git changes and build artifacts."); err != nil {
		return err
	}
	// Match the leading dot as a glob. A literal prefix makes git add
	// complain about explicitly named ignored directories even on exclusions.
	if _, err := s.git(ctx, "add", "-A", "--", ".", ":(exclude,glob)[.]bitbay/artifacts/**", ":(exclude,glob)[.]relaydeck/artifacts/**"); err != nil {
		return err
	}
	diff, err := s.git(ctx, "diff", "--cached", "--name-only")
	if err != nil {
		return err
	}
	if strings.TrimSpace(diff) != "" {
		if _, err = s.git(ctx, "-c", "user.name=Bitbay agent", "-c", "user.email=agent@bitbay.local", "commit", "-m", s.job.Issue+" "+s.job.Title); err != nil {
			return err
		}
	}
	head, err := s.git(ctx, "rev-parse", "HEAD")
	if err != nil {
		return err
	}
	head = strings.TrimSpace(head)
	if s.check != "" && s.job.Role == "developer" {
		if !filepath.IsAbs(s.check) {
			return errors.New("configure an absolute path for BITBAY_CHECK_COMMAND")
		}
		if err = s.checkpoint(ctx, "Running the configured acceptance check on "+limit(head, 10)+"."); err != nil {
			return err
		}
		checkCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		defer cancel()
		raw, err := execute(command(checkCtx, s.cwd, s.check), jsonText(payload{
			"repository": s.job.Repo, "issue": s.job.Issue, "checkout": s.cwd, "commit": head,
		}), nil)
		if err != nil {
			return err
		}
		var result struct {
			Skip    bool
			Passed  *bool
			Summary string
		}
		if err = json.Unmarshal([]byte(raw), &result); err != nil {
			return err
		}
		if !result.Skip {
			if result.Passed == nil || strings.TrimSpace(result.Summary) == "" {
				return errors.New("the acceptance check must return passed and a summary")
			}
			output["check"] = payload{"head": head, "passed": *result.Passed, "summary": limit(s.redact(strings.TrimSpace(result.Summary)), 1200)}
		}
	}
	artifacts, err := s.upload(ctx)
	if err != nil {
		return err
	}
	if head != s.job.Base {
		if _, err = s.git(ctx, "push", "--", s.repoURL(), "HEAD:refs/heads/"+s.job.Branch); err != nil {
			return err
		}
	}
	if len(artifacts) > 0 {
		return s.checkpoint(ctx, "Uploaded "+strings.Join(artifacts, ", ")+".")
	}
	return nil
}

func (s *session) release(ctx context.Context, notes []instruction) (payload, error) {
	j := s.job
	deploy := j.Role == "deploy"
	adapter, message := s.impact, "Collecting target impact metrics."
	if deploy {
		adapter, message = s.ship, "Invoking the deployment adapter for the approved commit."
	}
	if !filepath.IsAbs(adapter) {
		return nil, errors.New("configure an absolute path to the release or impact adapter")
	}
	instructions := []string{}
	for _, n := range notes {
		instructions = append(instructions, n.Text)
	}
	input := payload{"release": j.Release, "repository": j.Repo, "checkout": s.cwd, "commit": cmp.Or(j.Start, j.Base),
		"idempotencyKey": j.Release["id"], "instructions": instructions}
	if deploy {
		res, err := s.post(ctx, "release-archive?run="+url.QueryEscape(j.ID), "application/json", j.Lease, nil)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		archive := filepath.Join(s.root, "release.zip")
		f, err := os.OpenFile(archive, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return nil, err
		}
		_, err = io.Copy(f, res.Body)
		closeErr := f.Close()
		if err != nil || closeErr != nil {
			return nil, errors.New("unable to download reviewed release")
		}
		input["archive"] = archive
	}
	if err := s.checkpoint(ctx, message); err != nil {
		return nil, err
	}
	raw, err := execute(command(ctx, s.cwd, adapter), jsonText(input), nil)
	if err != nil {
		return nil, err
	}
	var result payload
	if err = json.Unmarshal([]byte(raw), &result); err != nil {
		return nil, err
	}
	summary, _ := result["summary"].(string)
	output := payload{"summary": limit(s.redact(cmp.Or(strings.TrimSpace(summary), "Adapter finished.")), 9000)}
	fields := []string{"healthy", "metrics"}
	if deploy {
		fields = []string{"deploymentId", "url"}
	}
	for _, key := range fields {
		if value, ok := result[key]; ok {
			output[key] = value
		}
	}
	return output, nil
}

func (s *session) upload(ctx context.Context) ([]string, error) {
	root, err := os.OpenRoot(s.cwd)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	var uploaded []string
	var total int64
	for _, dir := range []string{".bitbay", ".relaydeck"} {
		base := dir + "/artifacts"
		for _, part := range []string{dir, base} {
			info, err := root.Lstat(part)
			if errors.Is(err, os.ErrNotExist) {
				break
			}
			if err != nil {
				return nil, err
			}
			if !info.IsDir() {
				return nil, errors.New("artifact directory must be inside the checkout")
			}
		}
		artifacts, err := root.OpenRoot(base)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		defer artifacts.Close()
		err = fs.WalkDir(artifacts.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if entry.IsDir() {
				if strings.Count(name, "/") >= 12 {
					return errors.New("artifact directory is too deep")
				}
				return nil
			}
			if !entry.Type().IsRegular() || slices.Contains(uploaded, name) {
				return nil
			}
			f, err := artifacts.Open(name)
			if err != nil {
				return err
			}
			defer f.Close()
			info, err := f.Stat()
			if err != nil {
				return err
			}
			if !info.Mode().IsRegular() {
				return nil
			}
			total += info.Size()
			if len(uploaded) >= 16 || info.Size() > 20<<20 || total > 40<<20 {
				return errors.New("build artifacts exceed the workspace upload limits")
			}
			q := url.Values{"run": {s.job.ID}, "name": {name}}
			res, err := s.post(ctx, "artifact?"+q.Encode(), "application/octet-stream", s.job.Lease, io.LimitReader(f, info.Size()))
			if err != nil {
				return fmt.Errorf("artifact upload failed: %w", err)
			}
			res.Body.Close()
			uploaded = append(uploaded, name)
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	return uploaded, nil
}
