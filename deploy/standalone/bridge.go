package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	bolt "go.etcd.io/bbolt"
)

// Private Unix socket, accessible only to the supervised application.
// Batch queued writes into a single fsync/Raft proposal. The sequence
// returned by the FSM is also the durability barrier in object mode.
type proposal struct {
	w     write
	reply chan result
}
type bridge struct {
	s        *store
	limit    int64
	async    bool
	writes   chan proposal
	wake     chan struct{}
	mu       sync.Mutex
	advanced chan struct{}
	force    chan struct{}
}

func newBridge(s *store, limit int64, async bool) *bridge {
	return &bridge{s: s, limit: limit, async: async, writes: make(chan proposal, 128), wake: make(chan struct{}, 1), force: make(chan struct{}), advanced: make(chan struct{})}
}
func (b *bridge) notify() {
	select {
	case b.wake <- struct{}{}:
	default:
	}
}
func (b *bridge) writer(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case first := <-b.writes:
			replies := []chan result{first.reply}
			c := command{Limit: b.limit, Writes: []write{first.w}}
			size := len(first.w.Data)
			for len(b.writes) > 0 && len(replies) < 64 && size < 4<<20 {
				p := <-b.writes
				replies = append(replies, p.reply)
				c.Writes = append(c.Writes, p.w)
				size += len(p.w.Data)
			}
			results, err := b.s.commit(c)
			for i, r := range replies {
				if err != nil {
					r <- result{Code: 503}
				} else {
					r <- results[i]
				}
			}
			b.notify()
		}
	}
}
func (b *bridge) flusher(ctx context.Context, interval time.Duration, fatal chan<- error) {
	delay := time.Second
	b.notify()
	for {
		select {
		case <-ctx.Done():
			return
		case <-b.wake:
		}
		select {
		case <-ctx.Done():
			return
		case <-b.force:
		case <-time.After(interval):
		}
		for b.s.leader() && ctx.Err() == nil {
			more, err := b.s.drain(ctx)
			if errors.Is(err, errFenced) {
				fatal <- err
				return
			}
			if err != nil {
				log.Printf("archive drain failed, retrying in %s: %v", delay, err)
				select {
				case <-ctx.Done():
					return
				case <-time.After(delay):
				}
				delay = min(delay*2, 30*time.Second)
				continue
			}
			delay = time.Second
			if !more {
				break
			}
			b.mu.Lock()
			close(b.advanced)
			b.advanced = make(chan struct{})
			b.mu.Unlock()
		}
	}
}
func (b *bridge) wait(ctx context.Context, n uint64) bool {
	for {
		b.mu.Lock()
		ch := b.advanced
		b.mu.Unlock()
		if b.s.info().Through >= n {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-ch:
		}
	}
}
func (s *store) keys(prefix, suffix string) []string {
	found := map[string]bool{}
	keys := []string{}
	must(s.db.View(func(tx *bolt.Tx) error {
		for _, name := range [][]byte{dirty, index} {
			cur := tx.Bucket(name).Cursor()
			p := []byte(prefix)
			for k, _ := cur.Seek(p); k != nil && bytes.HasPrefix(k, p); k, _ = cur.Next() {
				if strings.HasSuffix(string(k), suffix) && !found[string(k)] {
					found[string(k)] = true
					if suffix == "workspace.json" && !lookup(tx, k).HasWork {
						continue
					}
					keys = append(keys, string(k))
				}
			}
		}
		return nil
	}))
	return keys
}
func (b *bridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !b.s.verify() {
		w.WriteHeader(503)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	q := r.URL.Query()
	if r.Method == "GET" && r.URL.Path == "/keys" {
		json.NewEncoder(w).Encode(b.s.keys(q.Get("prefix"), q.Get("suffix")))
		return
	}
	k := q.Get("k")
	if r.URL.Path != "/object" || k == "" || len(k) > 4096 {
		w.WriteHeader(400)
		return
	}
	switch r.Method {
	case "GET":
		var confirmed func(context.Context, uint64) bool
		if !b.async {
			confirmed = b.wait
		}
		data, tag, err := b.s.readIfChanged(ctx, k, r.Header.Get("If-None-Match"), confirmed)
		if errors.Is(err, errMissing) {
			w.WriteHeader(404)
			return
		}
		if err != nil {
			log.Printf("read: %v", err)
			w.WriteHeader(503)
			return
		}
		w.Header().Set("ETag", tag)
		if tag == r.Header.Get("If-None-Match") {
			w.WriteHeader(304)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Write(data)
	case "PUT":
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxValue))
		if err != nil {
			w.WriteHeader(413)
			return
		}
		req := proposal{write{k, r.Header.Get("If-Match"), raw}, make(chan result, 1)}
		select {
		case b.writes <- req:
		case <-ctx.Done():
			w.WriteHeader(503)
			return
		}
		select {
		case out := <-req.reply:
			if !b.async && !b.wait(ctx, out.Seq) {
				w.WriteHeader(503)
				return
			}
			if out.Tag != "" {
				w.Header().Set("ETag", out.Tag)
			}
			w.WriteHeader(out.Code)
		case <-ctx.Done():
			w.WriteHeader(503)
		}
	default:
		w.WriteHeader(405)
	}
}
