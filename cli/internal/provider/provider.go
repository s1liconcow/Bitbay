// Package provider runs Bitbay's local worker directly in the CLI.
package provider

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

type payload map[string]any

type worker struct {
	http                       *http.Client
	origin, token, tenant, cli string
	out                        io.Writer
	logMu                      sync.Mutex
	servers                    map[string]json.RawMessage
	secrets                    []string
	check, ship, impact        string
}

type instruction struct{ ID, By, Text string }

type job struct {
	ID, Role, Harness, Lease, GitToken, AgentToken       string
	Repo, Branch, Start, Base, Issue, Title, Description string
	Prompt, SystemInstructions                           string
	RequiredFiles                                        []string
	Steers                                               []instruction
	Streamed                                             bool
	Release                                              map[string]any
	Template                                             *struct {
		Kind, Model, Effort string
		MCPServers          []string
	}
	Runtime struct{ Model, Effort string }
}

type reply struct {
	Harness, Status string
	Job             *job
	Instructions    []instruction
}

type apiError struct {
	status  int
	message string
}

func (e *apiError) Error() string { return fmt.Sprintf("Bitbay (%d): %s", e.status, e.message) }

func status(err error) int {
	var e *apiError
	if errors.As(err, &e) {
		return e.status
	}
	return 0
}

func (w *worker) post(ctx context.Context, action, contentType, lease string, body io.Reader) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, "POST", w.origin+"/api/provider/"+action, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+w.token)
	req.Header.Set("Content-Type", contentType)
	if lease != "" {
		req.Header.Set("X-Run-Lease", lease)
	}
	res, err := w.http.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode/100 != 2 {
		defer res.Body.Close()
		var v struct{ Error string }
		_ = json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&v)
		return nil, &apiError{res.StatusCode, cmp.Or(v.Error, http.StatusText(res.StatusCode))}
	}
	return res, nil
}

func (w *worker) api(ctx context.Context, action string, data payload) (reply, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	b, err := json.Marshal(data)
	if err != nil {
		return reply{}, err
	}
	res, err := w.post(ctx, action, "application/json", "", bytes.NewReader(b))
	if err != nil {
		return reply{}, err
	}
	defer res.Body.Close()
	var r reply
	err = json.NewDecoder(io.LimitReader(res.Body, 16<<20)).Decode(&r)
	return r, err
}

func pause(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

func adapter(name string) string {
	return cmp.Or(os.Getenv("BITBAY_"+name+"_COMMAND"), os.Getenv("RELAYDECK_"+name+"_COMMAND"))
}

var tokenPattern = regexp.MustCompile(`^rdp\.([a-z0-9-]+)\.[a-z0-9-]+\.[A-Za-z0-9_-]{43}$`)
var credentialPattern = regexp.MustCompile(`rd[cpgr]\.[\w.-]+`)

func (w *worker) redact(s string) string {
	for _, secret := range w.secrets {
		s = strings.ReplaceAll(s, secret, "[redacted]")
	}
	return credentialPattern.ReplaceAllString(s, "[credential]")
}

// The CLI may use one shared writer for both output streams.
func (w *worker) log(dst io.Writer, args ...any) {
	w.logMu.Lock()
	defer w.logMu.Unlock()
	fmt.Fprintln(dst, args...)
}

// Run polls a validated workspace origin using the CLI's non-redirecting client.
func Run(ctx context.Context, client *http.Client, origin, token string, concurrency int, out, stderr io.Writer) error {
	match := tokenPattern.FindStringSubmatch(token)
	if match == nil {
		return errors.New("invalid provider token")
	}
	cli, err := os.Executable()
	if err != nil {
		return err
	}
	w := &worker{http: client, origin: origin, token: token, tenant: match[1], cli: cli, out: out,
		check: adapter("CHECK"), ship: adapter("SHIP"), impact: adapter("IMPACT")}
	if err := w.loadMCP(os.Getenv("BITBAY_MCP_CONFIG")); err != nil {
		return err
	}
	override := os.Getenv("BITBAY_CAPABILITIES")
	models, err := capabilities(override)
	if err != nil {
		return err
	}
	machine, _ := os.Hostname()
	aliases := slices.AppendSeq([]string{}, maps.Keys(w.servers))
	slices.Sort(aliases)
	claim := payload{
		"machine": machine, "protocol": 5, "mcpServers": aliases, "concurrency": concurrency,
		"deployCapable": filepath.IsAbs(w.ship) && filepath.IsAbs(w.impact),
	}
	fmt.Fprintf(out, "Connecting provider to %s…\n", origin)
	connected := false
	var nextDiscovery time.Time
	var pending chan catalog
	var sessions sync.WaitGroup
	// A single poller owns discovery and claims. A buffered completion per
	// slot lets every session clean up even when the poller is shutting down.
	completed := make(chan error, concurrency)
	running := 0
	ctx, cancel := context.WithCancel(ctx)
	defer func() {
		cancel()
		sessions.Wait()
		if pending != nil {
			<-pending // Wait for a running catalog probe to release its process.
		}
	}()
	for ctx.Err() == nil {
		select {
		case result := <-pending:
			pending = nil
			models = result.models
			if result.err != nil {
				nextDiscovery = time.Now().Add(30 * time.Second)
			}
		default:
		}
		claim["models"] = models
		r, err := w.api(ctx, "claim", claim)
		if err == nil {
			if !connected {
				fmt.Fprintf(out, "Provider connected (session limit %d). Leave this terminal open to accept work.\n", concurrency)
				connected = true
			}
			// Discovery may involve a slow harness. Never hold up an assigned lease.
			if override == "" && r.Harness != "" && pending == nil && time.Now().After(nextDiscovery) {
				nextDiscovery = time.Now().Add(5 * time.Minute)
				pending = make(chan catalog, 1)
				go func(ch chan catalog) { ch <- discover(ctx, r.Harness) }(pending)
			}
			var retry <-chan time.Time
			if r.Job != nil {
				running++
				sessions.Go(func() { completed <- w.work(ctx, r.Job) })
				if running < concurrency {
					continue
				}
			} else {
				retry = time.After(5 * time.Second)
			}
			select {
			case <-ctx.Done():
				return nil
			case <-retry:
			case workErr := <-completed:
				running--
				if workErr != nil && ctx.Err() == nil {
					w.log(stderr, w.redact(workErr.Error()))
				}
			}
		}
		if err != nil && ctx.Err() == nil {
			if status(err) == 401 || status(err) == 403 {
				return errors.New(w.redact(err.Error()))
			}
			w.log(stderr, w.redact(err.Error()))
			_ = pause(ctx, 7*time.Second)
		}
	}
	return nil
}
