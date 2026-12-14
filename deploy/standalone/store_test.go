package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
)

type objects struct {
	sync.Mutex
	data              map[string][]byte
	unavailable, lost bool
}

func (o *objects) get(_ context.Context, k string) ([]byte, string, error) {
	o.Lock()
	defer o.Unlock()
	if o.unavailable {
		return nil, "", errors.New("offline")
	}
	b, ok := o.data[k]
	if !ok {
		return nil, "", errMissing
	}
	return bytes.Clone(b), hash(b), nil
}
func (o *objects) put(_ context.Context, k string, b []byte, match string) (string, error) {
	o.Lock()
	defer o.Unlock()
	if o.unavailable {
		return "", errors.New("offline")
	}
	if old, ok := o.data[k]; k == "HEAD" && (ok && hash(old) != match || !ok && match != "") {
		return "", errors.New("precondition failed")
	}
	o.data[k] = bytes.Clone(b)
	if k == "HEAD" && o.lost {
		o.lost = false
		return "", errors.New("lost reply")
	}
	return hash(b), nil
}

func openTest(t *testing.T, dir string, remote *objects) *store {
	t.Helper()
	s, err := openStore(dir, remote, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.db.Close() })
	if err := s.recover(t.Context()); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestWriteback(t *testing.T) {
	ctx := t.Context()
	remote := &objects{data: map[string][]byte{}}
	dir := t.TempDir()
	s := openTest(t, dir, remote)
	put := func(k, v, match string) result {
		t.Helper()
		r, err := s.commit(command{Writes: []write{{Key: k, Data: []byte(v), Match: match}}, Limit: 1 << 20})
		if err != nil {
			t.Fatal(err)
		}
		return r[0]
	}
	read := func(s *store, k, v string) {
		t.Helper()
		got, _, err := s.read(ctx, k)
		if err != nil || string(got) != v {
			t.Fatalf("read %s = %q, %v; want %q", k, got, err, v)
		}
	}
	remote.unavailable = true
	a := put("git", "one", "*")
	if a.Code != 200 || put("git", "bad", "*").Code != 412 {
		t.Fatal("create was not exclusive")
	}
	b := put("state", "A", "*")
	if put("state", "B", b.Tag).Code != 200 || put("state", "C", b.Tag).Code != 412 {
		t.Fatal("stale conditional update")
	}
	if _, err := s.drain(ctx); err == nil {
		t.Fatal("offline write claimed archived")
	}
	read(s, "state", "B")
	s.db.Close()
	remote.unavailable = false
	s = openTest(t, dir, remote)
	read(s, "git", "one")
	read(s, "state", "B")
	remote.lost = true
	s.drain(ctx) // HEAD committed, local acknowledgement can be missing
	s.db.Close()
	s = openTest(t, dir, remote)
	if s.info().Bytes != 0 {
		t.Fatal("did not reconcile ambiguous publication")
	}
	for i := 0; i < 70; i++ {
		v := fmt.Sprint(i)
		if put("counter", v, "").Code != 200 {
			t.Fatal("write failed")
		}
		if _, err := s.drain(ctx); err != nil {
			t.Fatal(err)
		}
	}
	cold := openTest(t, t.TempDir(), remote)
	read(cold, "git", "one")
	read(cold, "state", "B")
	read(cold, "counter", "69")
	// A different installation advancing HEAD must fence this stale cache.
	s = cold
	put("counter", "new", "")
	if _, err := s.drain(ctx); err != nil {
		t.Fatal(err)
	}
	s = openTest(t, t.TempDir(), remote)
	read(s, "counter", "new")
	if _, err := openStale(ctx, dir, remote); err == nil {
		t.Fatal("stale cache silently accepted")
	}
	for k := range remote.data {
		if k != "HEAD" {
			remote.data[k] = []byte("corrupt")
		}
	}
	if _, _, err := s.read(ctx, "git"); err == nil {
		t.Fatal("served corrupt bytes")
	}
}
func openStale(ctx context.Context, dir string, remote *objects) (*store, error) {
	s, err := openStore(dir, remote, 0)
	if err != nil {
		return nil, err
	}
	defer s.db.Close()
	return s, s.recover(ctx)
}
func TestConcurrentCAS(t *testing.T) {
	s := openTest(t, t.TempDir(), &objects{data: map[string][]byte{}})
	results := make(chan int, 32)
	for i := range 32 {
		go func() {
			r, _ := s.commit(command{Writes: []write{{Key: "one", Match: "*", Data: []byte{byte(i)}}}, Limit: 2048})
			results <- r[0].Code
		}()
	}
	wins := 0
	for range 32 {
		if <-results == 200 {
			wins++
		}
	}
	if wins != 1 {
		t.Fatalf("%d writers won", wins)
	}
	r, _ := s.commit(command{Writes: []write{{Key: "big", Data: make([]byte, 2048)}}, Limit: 2048})
	if r[0].Code != 507 {
		t.Fatal("did not apply backpressure")
	}
}

type snapshotBuffer struct{ bytes.Buffer }

func (*snapshotBuffer) ID() string    { return "snapshot-test" }
func (*snapshotBuffer) Cancel() error { return nil }
func (*snapshotBuffer) Close() error  { return nil }

func TestSnapshot(t *testing.T) {
	remote := &objects{data: map[string][]byte{}}
	s := openTest(t, t.TempDir(), remote)
	commit := func(v string) {
		w := write{Key: "workspaces/example/workspace.json", Data: []byte(v)}
		if _, err := s.commit(command{Limit: 1 << 20, Writes: []write{w}}); err != nil {
			t.Fatal(err)
		}
	}
	commit(`{"work":[]}`)
	if _, err := s.drain(t.Context()); err != nil {
		t.Fatal(err)
	}
	if len(s.keys("", "workspace.json")) != 0 {
		t.Fatal("inactive workspace in queue")
	}
	data := `{"work":[{"status":"queued"}]}`
	commit(data)
	snap, err := s.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	var buf snapshotBuffer
	if err := snap.Persist(&buf); err != nil {
		t.Fatal(err)
	}
	snap.Release()
	commit("later update")
	if err := s.Restore(&buf); err != nil {
		t.Fatal(err)
	}
	keys := s.keys("", "workspace.json")
	if len(keys) != 1 || s.info().Bytes == 0 {
		t.Fatal("snapshot did not recover staged work")
	}
	if _, err := s.drain(t.Context()); err != nil {
		t.Fatal(err)
	}
	cold := openTest(t, t.TempDir(), remote)
	row, _, err := cold.read(t.Context(), keys[0])
	if err != nil || string(row) != data || len(cold.keys("", "workspace.json")) != 1 {
		t.Fatal("dirty snapshot did not survive publication and cold restore", err)
	}
}
