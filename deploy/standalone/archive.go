package main

import (
	"bytes"
	"container/list"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
)

// Use a single pooled path-style client. Only HEAD requires conditional
// creation/replacement. All other keys are immutable SHA-256 addresses.
type bucket struct {
	client       *s3.Client
	name, prefix string
}

func newBucket(name, endpoint, region, prefix string) (archive, error) {
	if !regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_./-]*$`).MatchString(prefix) || strings.Contains(prefix, "..") {
		return nil, errors.New("invalid archive prefix")
	}
	key, secret := os.Getenv("AWS_ACCESS_KEY_ID"), os.Getenv("AWS_SECRET_ACCESS_KEY")
	if key == "" || secret == "" {
		return nil, errors.New("set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY")
	}
	opt := s3.Options{
		Region: region, UsePathStyle: true,
		Credentials:                credentials.NewStaticCredentialsProvider(key, secret, os.Getenv("AWS_SESSION_TOKEN")),
		HTTPClient:                 &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
		ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
	}
	if endpoint != "" {
		u, err := url.Parse(endpoint)
		if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
			u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost" || u.Hostname() == "::1")) {
			return nil, errors.New("S3 endpoint must use HTTPS or loopback HTTP")
		}
		opt.BaseEndpoint = &endpoint
	}
	return &bucket{s3.New(opt), name, strings.TrimSuffix(prefix, "/") + "/"}, nil
}
func (b *bucket) get(ctx context.Context, key string) ([]byte, string, error) {
	r, err := b.client.GetObject(ctx, &s3.GetObjectInput{Bucket: &b.name, Key: aws.String(b.prefix + key)})
	if err != nil {
		var api smithy.APIError
		if errors.As(err, &api) && api.ErrorCode() == "NoSuchKey" {
			return nil, "", errMissing
		}
		return nil, "", err
	}
	defer r.Body.Close()
	data, err := io.ReadAll(r.Body)
	return data, aws.ToString(r.ETag), err
}
func (b *bucket) put(ctx context.Context, key string, body []byte, match string) (string, error) {
	req := &s3.PutObjectInput{Bucket: &b.name, Key: aws.String(b.prefix + key), Body: bytes.NewReader(body)}
	if key == "HEAD" {
		if match == "" {
			req.IfNoneMatch = aws.String("*")
		} else {
			req.IfMatch = &match
		}
	}
	r, err := b.client.PutObject(ctx, req)
	if err != nil {
		return "", err
	}
	if aws.ToString(r.ETag) == "" {
		return "", errors.New("S3 PUT did not return an ETag")
	}
	return *r.ETag, nil
}

// Offline backend for development, including multi-process failover tests.
// fsync and rename under a filesystem lock provide the same CAS boundary.
type directory string

func (d directory) get(_ context.Context, k string) ([]byte, string, error) {
	b, err := os.ReadFile(filepath.Join(string(d), k))
	if errors.Is(err, os.ErrNotExist) {
		return nil, "", errMissing
	}
	if err != nil {
		return nil, "", err
	}
	return b, hash(b), nil
}
func (d directory) put(ctx context.Context, k string, b []byte, match string) (string, error) {
	path := filepath.Join(string(d), k)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return "", err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return "", err
	}
	defer dir.Close()
	if k == "HEAD" {
		if err = syscall.Flock(int(dir.Fd()), syscall.LOCK_EX); err != nil {
			return "", err
		}
		_, tag, e := d.get(ctx, k)
		if e != nil && !errors.Is(e, errMissing) {
			return "", e
		}
		if tag != match {
			return "", errFenced
		}
	}
	if err = atomicFile(path, b, true); err != nil {
		return "", err
	}
	return hash(b), dir.Sync()
}
func atomicFile(path string, b []byte, sync bool) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".new-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if err == nil && sync {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}

// The SSD read cache contains only clean packs. A missing or corrupt cache
// entry can always be refilled. Concurrent cold reads share a single GET.
type packCache struct {
	sync.Mutex
	dir         string
	limit, used int64
	entries     map[string]*list.Element
	lru         list.List
	loads       map[string]*load
}
type load struct {
	done chan struct{}
	data []byte
	err  error
}
type entry struct {
	id   string
	size int64
}

var shaKey = regexp.MustCompile("^[0-9a-f]{64}$")

func newCache(dir string, limit int64) *packCache {
	c := &packCache{dir: dir, limit: limit, entries: map[string]*list.Element{}, loads: map[string]*load{}}
	must(os.MkdirAll(dir, 0700))
	files, err := os.ReadDir(dir)
	must(err)
	for _, f := range files {
		if shaKey.MatchString(f.Name()) {
			if info, err := f.Info(); err == nil {
				c.track(f.Name(), info.Size())
			}
		}
	}
	return c
}
func (c *packCache) track(id string, size int64) {
	if old := c.entries[id]; old != nil {
		c.used -= old.Value.(entry).size
		c.lru.Remove(old)
	}
	c.entries[id] = c.lru.PushFront(entry{id, size})
	c.used += size
	for c.used > c.limit && c.lru.Len() > 0 {
		back := c.lru.Back()
		item := back.Value.(entry)
		c.lru.Remove(back)
		delete(c.entries, item.id)
		c.used -= item.size
		os.Remove(filepath.Join(c.dir, item.id))
	}
}
func (c *packCache) add(id string, b []byte) {
	if int64(len(b)) > c.limit {
		return
	}
	c.Lock()
	defer c.Unlock()
	if err := atomicFile(filepath.Join(c.dir, id), b, false); err == nil {
		c.track(id, int64(len(b)))
	}
}
func (r ref) unpack(b []byte) ([]byte, error) {
	var err error
	if r.Compressed {
		b, err = unzip(b, maxValue)
	}
	if err != nil || hash(b) != r.Hash {
		return nil, errors.New("invalid packed value")
	}
	return b, nil
}
func (c *packCache) get(ctx context.Context, a archive, r ref) ([]byte, error) {
	if !shaKey.MatchString(r.Pack) || r.Length < 0 || r.Length > maxValue || r.Offset < 3 || r.Offset > maxValue {
		return nil, errors.New("invalid archive reference")
	}
	c.Lock()
	item := c.entries[r.Pack]
	if item != nil {
		c.lru.MoveToFront(item)
	}
	c.Unlock()
	if item != nil {
		f, err := os.Open(filepath.Join(c.dir, r.Pack))
		if err == nil {
			b := make([]byte, r.Length)
			_, err = f.ReadAt(b, int64(r.Offset))
			f.Close()
			if err == nil {
				if v, e := r.unpack(b); e == nil {
					return v, nil
				}
			}
		}
	}
	c.Lock()
	l, waiting := c.loads[r.Pack]
	if !waiting {
		l = &load{done: make(chan struct{})}
		c.loads[r.Pack] = l
	}
	c.Unlock()
	if waiting {
		select {
		case <-l.done:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	} else {
		l.data, _, l.err = a.get(ctx, "packs/"+r.Pack)
		if l.err == nil && hash(l.data) != r.Pack {
			l.err = fmt.Errorf("pack %s checksum mismatch", r.Pack)
		}
		if l.err == nil {
			c.add(r.Pack, l.data)
		}
		c.Lock()
		delete(c.loads, r.Pack)
		close(l.done)
		c.Unlock()
	}
	if l.err != nil {
		return nil, l.err
	}
	if r.Offset+r.Length > len(l.data) {
		return nil, io.ErrUnexpectedEOF
	}
	return r.unpack(l.data[r.Offset : r.Offset+r.Length])
}
