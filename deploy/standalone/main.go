// Bitbay standalone. The outer process owns the SSD, S3 and Raft credentials.
// Only a verified leader runs the application or drains its journal.
package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

var bundle []byte
var version = "dev"
var (
	data     = flag.String("data", ".bitbay/server", "private SSD directory")
	listen   = flag.String("listen", "127.0.0.1:3000", "HTTP address")
	origin   = flag.String("origin", os.Getenv("BITBAY_ORIGIN"), "canonical HTTPS origin (HTTP on loopback)")
	name     = flag.String("bucket", os.Getenv("BITBAY_BUCKET"), "private S3 bucket")
	prefix   = flag.String("prefix", "bitbay/v1", "exclusive S3 key prefix")
	endpoint = flag.String("endpoint", os.Getenv("AWS_ENDPOINT_URL"), "S3 endpoint origin")
	region   = flag.String("region", os.Getenv("AWS_REGION"), "S3 region (default us-east-1)")
	local    = flag.String("local", "", "directory object store for offline use instead of S3")
	ack      = flag.String("ack", "object", "wait for object publication or acknowledge SSD commit (ssd)")
	interval = flag.Duration("flush", 20*time.Millisecond, "group commit interval for the archive")
	cache    = flag.Int64("cache-mib", 1024, "maximum clean pack cache MiB")
	limit    = flag.Int64("pending-mib", 512, "backpressure threshold for staged writes in MiB")
	node     = flag.String("node", "", "Raft voter ID")
	peers    = flag.String("peers", "", "static Raft voters, id=host:port,id=host:port,...")
	info     = flag.Bool("version", false, "show build version")
)

func main() {
	flag.Parse()
	if *info {
		fmt.Println("bitbay-server", version)
		return
	}
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
func run() error {
	syscall.Umask(0077)
	if flag.NArg() != 0 || (*name == "") == (*local == "") {
		return errors.New("choose one of -bucket or -local; see -help")
	}
	if *region == "" {
		*region = "us-east-1"
	}
	if (*ack != "object" && *ack != "ssd") || *limit < 1 || *cache < 0 || *limit > 1<<40 || *cache > 1<<40 || *interval < time.Millisecond || *interval > 30*time.Second {
		return errors.New("invalid ack, cache, pending or flush setting")
	}
	if *origin == "" {
		*origin = "http://" + *listen
	}
	u, err := url.Parse(*origin)
	if err != nil || u.Host == "" || u.User != nil || u.Scheme+"://"+u.Host != *origin || u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")) {
		return errors.New("provide -origin https://hostname without a path; HTTP allowed only on loopback")
	}
	dir, err := filepath.Abs(*data)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	fi, err := os.Stat(dir)
	if err != nil {
		return err
	}
	if fi.Mode().Perm()&0077 != 0 {
		return errors.New("SSD directory must be private (0700)")
	}
	var a archive
	if *local != "" {
		path, e := filepath.Abs(*local)
		if e != nil {
			return e
		}
		*local = path
		if path == dir {
			return errors.New("use separate archive and SSD directories")
		}
		a = directory(path)
	} else {
		a, err = newBucket(*name, *endpoint, *region, *prefix)
		if err != nil {
			return err
		}
	}
	s, err := openStore(dir, a, *cache<<20)
	if err != nil {
		return err
	}
	defer s.db.Close()
	secret := os.Getenv("BITBAY_AUTH_SECRET")
	if secret == "" && *local != "" && *peers == "" {
		path := filepath.Join(dir, "auth-secret")
		b, e := os.ReadFile(path)
		if errors.Is(e, os.ErrNotExist) {
			b = []byte(rand.Text() + rand.Text())
			e = atomicFile(path, b, true)
		}
		if e != nil {
			return e
		}
		secret = string(b)
	}
	if len(secret) < 32 {
		return errors.New("set a stable BITBAY_AUTH_SECRET of at least 32 random bytes")
	}
	// A changed target, cluster or authentication secret requires explicit
	// cold recovery. Never replay a live journal into an unrelated bucket.
	identity := hash(encode([]string{*local, *name, *endpoint, *prefix, *region, *node, *peers, hash([]byte(secret))}))
	idfile := filepath.Join(dir, "identity")
	if b, e := os.ReadFile(idfile); e == nil {
		if string(b) != identity {
			return errors.New("SSD identity mismatch; check bucket, peers and auth secret")
		}
	} else if errors.Is(e, os.ErrNotExist) {
		if s.info().Stream != "" {
			return errors.New("missing SSD identity")
		}
		if err := atomicFile(idfile, []byte(identity), true); err != nil {
			return err
		}
	} else {
		return e
	}
	runtime, err := unpack(dir)
	if err != nil {
		return err
	}
	closeRaft, err := s.cluster(dir, *node, *peers)
	if err != nil {
		return err
	}
	defer closeRaft()
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	stats := make(chan os.Signal, 1)
	signal.Notify(stats, syscall.SIGUSR1)
	defer signal.Stop(stats)
	statusCtx, stopStats := context.WithCancel(ctx)
	var reporters sync.WaitGroup
	reporters.Go(func() {
		for {
			select {
			case <-statusCtx.Done():
				return
			case <-stats:
				m := s.info()
				log.Printf("leader=%t committed=%d archived=%d pending_bytes=%d", s.leader(), m.Next, m.Through, m.Bytes)
			}
		}
	})
	defer func() { stopStats(); reporters.Wait() }()
	var active atomic.Pointer[httputil.ReverseProxy]
	ln, err := net.Listen("tcp", *listen)
	if err != nil {
		return err
	}
	public := &http.Server{ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 90 * time.Second, ReadTimeout: 2 * time.Minute,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/healthz" {
				w.WriteHeader(200)
				return
			}
			p := active.Load()
			if p == nil || !s.verify() {
				w.WriteHeader(503)
				return
			}
			if r.URL.Path == "/readyz" {
				w.WriteHeader(200)
				return
			}
			p.ServeHTTP(w, r)
		})}
	go func() {
		if e := public.Serve(ln); e != nil && !errors.Is(e, http.ErrServerClosed) {
			log.Print(e)
			cancel()
		}
	}()
	defer public.Close()
	log.Printf("Bitbay %s at %s, ack=%s", version, *origin, *ack)
	for ctx.Err() == nil {
		if s.leader() {
			if err := serveTerm(ctx, s, dir, runtime, secret, &active); err != nil && ctx.Err() == nil {
				if errors.Is(err, errFenced) || s.raft == nil {
					return err
				}
				log.Printf("term ended: %v", err)
			}
		}
		select {
		case <-ctx.Done():
		case <-time.After(250 * time.Millisecond):
		}
	}
	return nil
}

// The reverse proxy preserves streaming and WebSocket upgrades. Do not trust
// caller-supplied proxy headers or propagate cloud credentials to either JS runtime.
func serveTerm(parent context.Context, s *store, dir, runtime, secret string, active *atomic.Pointer[httputil.ReverseProxy]) error {
	term := uint64(0)
	if s.raft != nil {
		term = s.raft.CurrentTerm()
		if err := s.raft.Barrier(10 * time.Second).Error(); err != nil {
			return err
		}
	}
	valid := func() bool { return s.raft == nil || s.leader() && s.raft.CurrentTerm() == term }
	if err := s.recover(parent); err != nil {
		return err
	}
	if !valid() {
		return nil
	}
	sock, err := os.MkdirTemp("", "bitbay-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(sock)
	storage, err := net.Listen("unix", filepath.Join(sock, "store"))
	if err != nil {
		return err
	}
	b := newBridge(s, *limit<<20, *ack == "ssd")
	priv := &http.Server{Handler: b, ReadHeaderTimeout: 5 * time.Second}
	ctx, cancel := context.WithCancel(context.Background())
	fatal := make(chan error, 1)
	var wg sync.WaitGroup
	wg.Go(func() { b.writer(ctx) })
	wg.Go(func() { b.flusher(ctx, *interval, fatal) })
	wg.Go(func() { priv.Serve(storage) })
	defer func() { cancel(); priv.Close(); wg.Wait() }()
	cmd := exec.Command(filepath.Join(runtime, "node"), "app.cjs")
	cmd.Dir = runtime
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGKILL}
	cmd.Stderr = os.Stderr
	cmd.Stdout = os.Stdout
	cmd.Env = []string{"ORIGIN=" + *origin, "DATA=" + dir, "SOCKETS=" + sock, "AUTH_SECRET=" + secret}
	for _, k := range []string{"BITBAY_APPS", "BITBAY_OBJGIT_URL", "BITBAY_OBJGIT_WORKSPACE", "OBJGIT_TOKEN", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "BITBAY_EMAIL_FROM", "BITBAY_MAIL_URL", "BITBAY_MAIL_KEY", "BITBAY_AI_URL", "BITBAY_AI_KEY", "BITBAY_AI_MODEL", "BITBAY_MAILBOXES", "BITBAY_MAIL_SENDER"} {
		if v := os.Getenv(k); v != "" {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	app := filepath.Join(sock, "app")
	dial := func(ctx context.Context, _, _ string) (net.Conn, error) {
		return new(net.Dialer).DialContext(ctx, "unix", app)
	}
	tr := &http.Transport{DialContext: dial, MaxIdleConnsPerHost: 128, IdleConnTimeout: time.Minute}
	defer tr.CloseIdleConnections()
	proxy := &httputil.ReverseProxy{Transport: tr, Rewrite: func(req *httputil.ProxyRequest) {
		req.Out.URL.Scheme = "http"
		req.Out.URL.Host = "bitbay"
		req.Out.Host = req.In.Host
		ip, _, _ := net.SplitHostPort(req.In.RemoteAddr)
		req.Out.Header.Set("CF-Connecting-IP", ip)
	}}
	defer func() {
		active.Store(nil)
		syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}()
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	started := time.Now()
	for valid() {
		select {
		case <-parent.Done():
			active.Store(nil)
			cmd.Process.Signal(syscall.SIGTERM)
			select {
			case <-done:
			case <-time.After(4 * time.Second):
			}
			flush, stop := context.WithTimeout(context.Background(), 15*time.Second)
			close(b.force)
			b.notify()
			if !b.wait(flush, s.info().Next) {
				log.Print("shutdown with pending writes; restart on this SSD")
			} else {
				log.Printf("archive drained through %d", s.info().Through)
			}
			stop()
			return nil
		case err := <-fatal:
			return err
		case err := <-done:
			return fmt.Errorf("application exited: %v", err)
		case <-ticker.C:
			if active.Load() == nil {
				if _, err := os.Stat(app); err == nil {
					active.Store(proxy)
					log.Printf("ready, leader=%s", *node)
				} else if time.Since(started) > 30*time.Second {
					return errors.New("application startup timed out")
				}
			}
		}
	}
	return nil
}

func unpack(dir string) (string, error) {
	if len(bundle) == 0 {
		return "", errors.New("missing bundle; run the standalone build script")
	}
	path := filepath.Join(dir, "runtime-"+hash(bundle)[:24])
	if _, err := os.Stat(path); err == nil {
		return path, nil
	}
	tmp, err := os.MkdirTemp(dir, "runtime-new-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	gz, err := gzip.NewReader(bytes.NewReader(bundle))
	if err != nil {
		return "", err
	}
	defer gz.Close()
	r := tar.NewReader(gz)
	for {
		h, e := r.Next()
		if e == io.EOF {
			break
		}
		if e != nil {
			return "", e
		}
		if h.Typeflag == tar.TypeDir {
			continue
		}
		if !filepath.IsLocal(h.Name) || h.Typeflag != tar.TypeReg {
			return "", errors.New("invalid payload file")
		}
		dest := filepath.Join(tmp, h.Name)
		if err = os.MkdirAll(filepath.Dir(dest), 0700); err != nil {
			return "", err
		}
		mode := os.FileMode(0600)
		if h.Name == "node" || h.Name == "workerd" {
			mode = 0700
		}
		f, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
		if err != nil {
			return "", err
		}
		_, e = io.Copy(f, r)
		err = f.Close()
		if e != nil {
			return "", e
		}
		if err != nil {
			return "", err
		}
	}
	if _, err = io.Copy(io.Discard, gz); err != nil {
		return "", err
	}
	return path, os.Rename(tmp, path)
}
