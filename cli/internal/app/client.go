package app

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const defaultURL = "https://bitbay.dchalloner.workers.dev"

type config struct {
	URL   string `json:"url"`
	Token string `json:"token"`
}
type client struct {
	URL, Token string
	HTTP       *http.Client
}

func configPath() (string, error) {
	if p := os.Getenv("BITBAY_CONFIG"); p != "" {
		return p, nil
	}
	dir, err := os.UserConfigDir()
	return filepath.Join(dir, "bitbay", "config.json"), err
}
func readConfig() (config, error) {
	p, err := configPath()
	if err != nil {
		return config{}, err
	}
	b, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return config{}, nil
	}
	if err != nil {
		return config{}, err
	}
	var c config
	err = json.Unmarshal(b, &c)
	return c, err
}
func saveConfig(c config) error {
	p, err := configPath()
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	f, err := os.CreateTemp(filepath.Dir(p), ".bitbay-config-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = f.Chmod(0600); err == nil {
		_, err = f.Write(b)
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	// Windows cannot replace an open destination; no file handles remain here.
	return os.Rename(f.Name(), p)
}
func validURL(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", errors.New("use a workspace origin, such as https://bitbay.example.com")
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")) {
		return "", errors.New("use HTTPS (HTTP is allowed only on loopback)")
	}
	return strings.TrimRight(raw, "/"), nil
}
func newClient(origin, token string) (*client, error) {
	origin, err := validURL(origin)
	if err != nil {
		return nil, err
	}
	if !strings.HasPrefix(token, "rdp.") && !strings.HasPrefix(token, "rdr.") && !strings.HasPrefix(token, "rdc.") {
		return nil, errors.New("connect with `bitbay auth login`, or set BITBAY_AGENT_TOKEN for an active task")
	}
	return &client{origin, token, &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func (c *client) pair(ctx context.Context) error {
	res, err := c.request(ctx, "POST", "/api/provider/pair", "application/json", strings.NewReader("{}"))
	if err != nil {
		return err
	}
	defer res.Body.Close()
	var result struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&result); err != nil {
		return err
	}
	if !strings.HasPrefix(result.Token, "rdp.") {
		return errors.New("Bitbay did not issue a provider credential")
	}
	c.Token = result.Token
	return nil
}
func (a *application) workspace() (string, config, error) {
	c, err := readConfig()
	if err != nil {
		return "", c, err
	}
	origin := a.origin
	if origin == "" {
		origin = os.Getenv("BITBAY_URL")
	}
	if origin == "" {
		origin = c.URL
	}
	if origin == "" {
		origin = defaultURL
	}
	return origin, c, nil
}
func (a *application) client() (*client, error) {
	origin, c, err := a.workspace()
	if err != nil {
		return nil, err
	}
	token := os.Getenv("BITBAY_AGENT_TOKEN")
	if token == "" {
		token = os.Getenv("BITBAY_TOKEN")
	}
	if token == "" {
		if c.URL != "" && strings.TrimRight(origin, "/") != strings.TrimRight(c.URL, "/") {
			return nil, errors.New("saved credentials belong to a different origin; run auth login --url for this workspace")
		}
		token = c.Token
	}
	return newClient(origin, token)
}
func (c *client) request(ctx context.Context, method, path, contentType string, body io.Reader) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.URL+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", contentType)
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("could not reach Bitbay: %w", err)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		defer res.Body.Close()
		var e struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&e)
		if e.Error == "" {
			e.Error = http.StatusText(res.StatusCode)
		}
		return nil, fmt.Errorf("Bitbay (%d): %s", res.StatusCode, e.Error)
	}
	return res, nil
}
func (c *client) call(ctx context.Context, command string, args map[string]any) (any, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	body, err := json.Marshal(map[string]any{"command": command, "args": args, "requestId": hex.EncodeToString(id[:])})
	if err != nil {
		return nil, err
	}
	res, err := c.request(ctx, "POST", "/api/cli", "application/json", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var value any
	err = json.NewDecoder(io.LimitReader(res.Body, 16<<20)).Decode(&value)
	return value, err
}
