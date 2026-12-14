package main

import (
	"bytes"
	"compress/flate"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/hashicorp/raft"
	bolt "go.etcd.io/bbolt"
)

// The only mutable remote key is HEAD. Its conditional replacement publishes an
// ordered prefix of the journal. A checkpoint plus a small delta bounds recovery
// to two metadata GETs even after many years of writes.
type archive interface {
	get(context.Context, string) ([]byte, string, error)
	put(context.Context, string, []byte, string) (string, error)
}

var errMissing = errors.New("missing object")
var errFenced = errors.New("archive changed outside this journal; stop other writers and check the prefix")
var meta, index, dirty, pending = []byte("meta"), []byte("index"), []byte("dirty"), []byte("pending")
var statusKey = []byte("status")
var headKey = []byte("head")

type ref struct {
	Pack           string
	Offset, Length int
	Hash           string
	Seq            uint64
	Compressed     bool
	HasWork        bool `json:",omitempty"`
}

// All workspace writes are JSON.stringify snapshots. Avoid fetching every
// dormant workspace (and expired demo) at each leadership transition.
func hasWork(key string, b []byte) bool {
	return strings.HasSuffix(key, "workspace.json") && (bytes.Contains(b, []byte(`"status":"working"`)) || bytes.Contains(b, []byte(`"status":"queued"`)))
}
func (r ref) tag() string { return fmt.Sprintf("\"%x-%s\"", r.Seq, r.Hash) }

type manifest struct {
	Version                      int
	Stream, Previous, Checkpoint string
	Through                      uint64
	Groups                       int
	Delta                        map[string]ref
}
type status struct {
	Stream, ETag  string
	Next, Through uint64
	Bytes         int64
	Applied       uint64
}
type write struct {
	Key, Match string
	Data       []byte
}
type result struct {
	Code int
	Tag  string
	Seq  uint64
}
type command struct {
	Writes  []write
	Limit   int64
	Init    *status
	Base    map[string]ref
	Publish *manifest
	ETag    string
}
type store struct {
	db     *bolt.DB
	raft   *raft.Raft
	remote archive
	cache  *packCache
}

func hash(b []byte) string { sum := sha256.Sum256(b); return hex.EncodeToString(sum[:]) }
func seq(n uint64) []byte  { return binary.BigEndian.AppendUint64(nil, n) }
func must(err error) {
	if err != nil {
		panic(err)
	}
}
func encode(v any) []byte { b, err := json.Marshal(v); must(err); return b }
func decode[T any](b []byte) (v T) {
	if b != nil {
		must(json.Unmarshal(b, &v))
	}
	return
}
func zip(b []byte) []byte {
	var out bytes.Buffer
	w, err := flate.NewWriter(&out, flate.BestSpeed)
	must(err)
	_, err = w.Write(b)
	must(err)
	must(w.Close())
	return out.Bytes()
}
func unzip(b []byte, limit int64) ([]byte, error) {
	r := flate.NewReader(bytes.NewReader(b))
	defer r.Close()
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if int64(len(data)) > limit {
		return nil, errors.New("archive entry too large")
	}
	return data, err
}
func openStore(dir string, a archive, cacheBytes int64) (*store, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	db, err := bolt.Open(filepath.Join(dir, "journal.db"), 0600, &bolt.Options{Timeout: time.Second, InitialMmapSize: 64 << 20})
	if err != nil {
		return nil, err
	}
	err = db.Update(func(tx *bolt.Tx) error {
		for _, k := range [][]byte{meta, index, dirty, pending} {
			if _, err := tx.CreateBucketIfNotExists(k); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		db.Close()
		return nil, err
	}
	return &store{db: db, remote: a, cache: newCache(filepath.Join(dir, "packs"), cacheBytes)}, nil
}
func current(tx *bolt.Tx) status { return decode[status](tx.Bucket(meta).Get(statusKey)) }
func (s *store) info() (m status) {
	must(s.db.View(func(tx *bolt.Tx) error { m = current(tx); return nil }))
	return
}

// Each pending record is key length, key, then raw bytes. Keep all versions
// until publication, even when a second update replaces a dirty key.
func record(k string, b []byte) []byte {
	buf := make([]byte, 2+len(k)+len(b))
	binary.BigEndian.PutUint16(buf, uint16(len(k)))
	copy(buf[2:], k)
	copy(buf[2+len(k):], b)
	return buf
}
func split(b []byte) (string, []byte) {
	n := int(binary.BigEndian.Uint16(b)) + 2
	return string(b[2:n]), b[n:]
}
func lookup(tx *bolt.Tx, key []byte) ref {
	if v := tx.Bucket(dirty).Get(key); v != nil {
		return decode[ref](v)
	}
	return decode[ref](tx.Bucket(index).Get(key))
}

// All decisions affecting replication, including the quota, use command data
// and committed state only. No clock, randomness or network in the FSM.
func (s *store) apply(c command, applied uint64) []result {
	out := make([]result, len(c.Writes))
	must(s.db.Update(func(tx *bolt.Tx) error {
		st := current(tx)
		if applied > 0 && applied <= st.Applied {
			return nil
		}
		switch {
		case c.Init != nil:
			if st.Stream == "" {
				st = *c.Init
				if c.Publish != nil {
					must(tx.Bucket(meta).Put(headKey, encode(c.Publish)))
				}
				for k, v := range c.Base {
					must(tx.Bucket(index).Put([]byte(k), encode(v)))
				}
			}
		case c.Publish != nil:
			m := c.Publish
			if st.ETag != m.Previous || st.Stream != m.Stream || m.Through > st.Next || m.Through <= st.Through {
				break
			}
			for n := st.Through + 1; n <= m.Through; n++ {
				raw := tx.Bucket(pending).Get(seq(n))
				k, _ := split(raw)
				r := m.Delta[k]
				if r.Seq < n || r.Seq > m.Through {
					panic("invalid journal watermark")
				}
				st.Bytes -= int64(len(raw))
				must(tx.Bucket(pending).Delete(seq(n)))
				if r.Seq == n {
					must(tx.Bucket(index).Put([]byte(k), encode(r)))
					if lookup(tx, []byte(k)).Seq == n {
						must(tx.Bucket(dirty).Delete([]byte(k)))
					}
				}
			}
			st.Through = m.Through
			st.ETag = c.ETag
			must(tx.Bucket(meta).Put(headKey, encode(m)))
		default:
			for i, w := range c.Writes {
				k := []byte(w.Key)
				prior := lookup(tx, k)
				if w.Match == "*" && prior.Seq != 0 || w.Match != "" && w.Match != "*" && (prior.Seq == 0 || w.Match != prior.tag()) {
					out[i] = result{Code: 412, Seq: prior.Seq}
					continue
				}
				size := int64(2 + len(k) + len(w.Data))
				if size+st.Bytes > c.Limit {
					out[i].Code = 507
					continue
				}
				st.Next++
				r := ref{Seq: st.Next, Hash: hash(w.Data), HasWork: hasWork(w.Key, w.Data)}
				must(tx.Bucket(pending).Put(seq(st.Next), record(w.Key, w.Data)))
				must(tx.Bucket(dirty).Put(k, encode(r)))
				st.Bytes += size
				out[i] = result{Code: 200, Tag: r.tag(), Seq: st.Next}
			}
		}
		st.Applied = applied
		return tx.Bucket(meta).Put(statusKey, encode(st))
	}))
	return out
}
func (s *store) read(ctx context.Context, key string) ([]byte, string, error) {
	return s.readIfChanged(ctx, key, "", nil)
}
func (s *store) readIfChanged(ctx context.Context, key, cached string, confirmed func(context.Context, uint64) bool) ([]byte, string, error) {
	var r ref
	var b []byte
	err := s.db.View(func(tx *bolt.Tx) error {
		r = lookup(tx, []byte(key))
		if r.Seq == 0 {
			return errMissing
		}
		if cached == r.tag() {
			return nil
		}
		if r.Pack == "" {
			_, v := split(tx.Bucket(pending).Get(seq(r.Seq)))
			b = bytes.Clone(v)
		}
		return nil
	})
	if err != nil {
		return nil, "", err
	}
	if r.Pack == "" && confirmed != nil && !confirmed(ctx, r.Seq) {
		return nil, "", errors.New("archive confirmation timed out")
	}
	if cached == r.tag() {
		return nil, cached, nil
	}
	if r.Pack != "" {
		b, err = s.cache.get(ctx, s.remote, r)
		if err != nil {
			return nil, "", fmt.Errorf("cannot load committed pack: %v", err)
		}
	}
	if r.Pack == "" && hash(b) != r.Hash {
		return nil, "", errors.New("journal checksum mismatch")
	}
	return b, r.tag(), nil
}

func (s *store) head(ctx context.Context) (manifest, string, error) {
	b, tag, err := s.remote.get(ctx, "HEAD")
	if err != nil {
		return manifest{}, "", err
	}
	var h manifest
	b, err = unzip(b, 128<<20)
	if err != nil {
		return h, "", err
	}
	if json.Unmarshal(b, &h) != nil || h.Version != 1 || h.Stream == "" || tag == "" || h.Delta == nil || h.Through == 0 {
		return h, "", errors.New("invalid archive HEAD")
	}
	return h, tag, nil
}
func (s *store) recover(ctx context.Context) error {
	st := s.info()
	h, tag, err := s.head(ctx)
	if errors.Is(err, errMissing) {
		if st.ETag != "" {
			return errFenced
		}
		if st.Stream != "" {
			return nil
		}
		_, err = s.commit(command{Init: &status{Stream: rand.Text()}})
		return err
	}
	if err != nil {
		return err
	}
	if st.Stream != "" {
		if tag == st.ETag {
			return nil
		}
		// A leader can crash between the remote CAS and the replicated eviction.
		if h.Previous != st.ETag || h.Stream != st.Stream || h.Through <= st.Through || h.Through > st.Next {
			return errFenced
		}
		_, err = s.commit(command{Publish: &h, ETag: tag})
		return err
	}
	base := map[string]ref{}
	if h.Checkpoint != "" {
		if !shaKey.MatchString(h.Checkpoint) {
			return errors.New("invalid checkpoint reference")
		}
		data, _, err := s.remote.get(ctx, "indexes/"+h.Checkpoint)
		if err != nil {
			return err
		}
		if hash(data) != h.Checkpoint {
			return errors.New("checkpoint checksum mismatch")
		}
		data, err = unzip(data, 1<<30)
		if err != nil {
			return err
		}
		if err = json.Unmarshal(data, &base); err != nil {
			return err
		}
	}
	if base == nil {
		return errors.New("empty archive index")
	}
	for k, v := range h.Delta {
		base[k] = v
	}
	for k, v := range base {
		if k == "" || len(k) > 4096 || v.Seq == 0 || v.Seq > h.Through || !shaKey.MatchString(v.Pack) || !shaKey.MatchString(v.Hash) {
			return errors.New("invalid archive index")
		}
	}
	_, err = s.commit(command{Init: &status{Stream: rand.Text(), ETag: tag, Next: h.Through, Through: h.Through}, Base: base, Publish: &h})
	return err
}

// Drain a bounded contiguous prefix. Coalesce repeated overwrites within
// that prefix, never publish a workspace reference ahead of its Git objects.
func (s *store) drain(ctx context.Context) (bool, error) {
	st := s.info()
	if st.Next == st.Through {
		return false, nil
	}
	h := manifest{Version: 1, Delta: map[string]ref{}}
	// The last confirmed HEAD is part of the atomic eviction transaction.
	// Warm drains need no metadata GET. A failed CAS re-reads the authority.
	if st.ETag != "" {
		err := s.db.View(func(tx *bolt.Tx) error {
			return json.Unmarshal(tx.Bucket(meta).Get(headKey), &h)
		})
		if err != nil {
			return false, err
		}
	}
	if h.Groups >= 64 || len(h.Delta) > 2048 {
		base := map[string]ref{}
		err := s.db.View(func(tx *bolt.Tx) error {
			return tx.Bucket(index).ForEach(func(k, v []byte) error { base[string(k)] = decode[ref](v); return nil })
		})
		if err != nil {
			return false, err
		}
		data := zip(encode(base))
		h.Checkpoint = hash(data)
		if _, err = s.remote.put(ctx, "indexes/"+h.Checkpoint, data, ""); err != nil {
			return false, err
		}
		h.Groups = 0
		h.Delta = map[string]ref{}
	}
	h.Stream = st.Stream
	h.Previous = st.ETag
	h.Groups++
	type item struct {
		data []byte
		seq  uint64
	}
	batch := map[string]item{}
	var order []string
	err := s.db.View(func(tx *bolt.Tx) error {
		total := 0
		for n := st.Through + 1; n <= st.Next && n <= st.Through+512; n++ {
			raw := tx.Bucket(pending).Get(seq(n))
			if raw == nil {
				return errFenced
			}
			if total != 0 && total+len(raw) > 8<<20 {
				break
			}
			total += len(raw)
			k, b := split(raw)
			if _, found := batch[k]; !found {
				order = append(order, k)
			}
			batch[k] = item{bytes.Clone(b), n}
			h.Through = n
		}
		return nil
	})
	if err != nil {
		return false, err
	}
	pack := []byte("BB1")
	for _, k := range order {
		v := batch[k]
		b := v.data
		r := ref{Seq: v.seq, Hash: hash(b), Offset: len(pack), HasWork: hasWork(k, b)}
		if len(b) > 4096 {
			if z := zip(b); len(z)*10 < len(b)*9 {
				r.Compressed = true
				b = z
			}
		}
		r.Length = len(b)
		h.Delta[k] = r
		pack = append(pack, b...)
	}
	id := hash(pack)
	for _, k := range order {
		r := h.Delta[k]
		r.Pack = id
		h.Delta[k] = r
	}
	if _, err = s.remote.put(ctx, "packs/"+id, pack, ""); err != nil {
		return false, err
	}
	s.cache.add(id, pack)
	tag, err := s.remote.put(ctx, "HEAD", zip(encode(h)), st.ETag)
	if err != nil {
		if e := s.recover(ctx); e != nil {
			return false, e
		}
		if s.info().Through <= st.Through {
			return false, err
		}
		return true, nil
	}
	_, err = s.commit(command{Publish: &h, ETag: tag})
	return true, err
}
