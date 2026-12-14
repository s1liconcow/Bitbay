package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/gob"
	"errors"
	"io"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/hashicorp/raft"
	raftbolt "github.com/hashicorp/raft-boltdb/v2"
	bolt "go.etcd.io/bbolt"
)

const maxValue = 64 << 20

func (s *store) commit(c command) ([]result, error) {
	if s.raft == nil {
		return s.apply(c, 0), nil
	}
	var b bytes.Buffer
	if err := gob.NewEncoder(&b).Encode(c); err != nil {
		return nil, err
	}
	f := s.raft.Apply(b.Bytes(), 5*time.Second)
	if err := f.Error(); err != nil {
		return nil, err
	}
	return f.Response().([]result), nil
}
func (s *store) Apply(l *raft.Log) any {
	var c command
	must(gob.NewDecoder(bytes.NewReader(l.Data)).Decode(&c))
	return s.apply(c, l.Index)
}

// A read transaction pins a consistent point in time. Persist runs outside
// Raft's apply loop and includes every not-yet-archived payload.
type snapshot struct{ tx *bolt.Tx }
type row struct{ Bucket, Key, Value []byte }

func (s *store) Snapshot() (raft.FSMSnapshot, error) {
	tx, err := s.db.Begin(false)
	return &snapshot{tx}, err
}
func (s *snapshot) Persist(sink raft.SnapshotSink) error {
	enc := gob.NewEncoder(sink)
	err := s.tx.ForEach(func(name []byte, b *bolt.Bucket) error {
		return b.ForEach(func(k, v []byte) error { return enc.Encode(row{name, k, v}) })
	})
	if err == nil {
		err = enc.Encode(row{})
	}
	if err != nil {
		sink.Cancel()
		return err
	}
	return sink.Close()
}
func (s *snapshot) Release() { s.tx.Rollback() }
func (s *store) Restore(r io.ReadCloser) error {
	defer r.Close()
	dec := gob.NewDecoder(r)
	return s.db.Update(func(tx *bolt.Tx) error {
		for _, b := range [][]byte{meta, index, dirty, pending} {
			if err := tx.DeleteBucket(b); err != nil {
				return err
			}
			if _, err := tx.CreateBucket(b); err != nil {
				return err
			}
		}
		for {
			var v row
			if err := dec.Decode(&v); err != nil {
				return err
			}
			if v.Bucket == nil {
				return nil
			}
			b := tx.Bucket(v.Bucket)
			if b == nil {
				return errors.New("unknown snapshot bucket")
			}
			if err := b.Put(v.Key, v.Value); err != nil {
				return err
			}
		}
	})
}

// Private membership is fixed. Pin a cluster-specific Ed25519 public key
// in both directions. Only voters provisioned with the same random secret
// can complete the TLS handshake, including snapshot transfers.
type transport struct {
	net.Listener
	config *tls.Config
}

func (t transport) Dial(addr raft.ServerAddress, timeout time.Duration) (net.Conn, error) {
	return tls.DialWithDialer(&net.Dialer{Timeout: timeout}, "tcp", string(addr), t.config)
}
func peerTLS(secret string) (*tls.Config, error) {
	if len(secret) < 32 {
		return nil, errors.New("set BITBAY_RAFT_KEY to a random cluster secret of at least 32 bytes")
	}
	seed := sha256.Sum256([]byte("bitbay/raft/v1/" + secret))
	key := ed25519.NewKeyFromSeed(seed[:])
	pub := key.Public().(ed25519.PublicKey)
	cert := &x509.Certificate{SerialNumber: big.NewInt(1), DNSNames: []string{"voter.bitbay.internal"},
		NotBefore: time.Unix(0, 0), NotAfter: time.Date(2120, 1, 1, 0, 0, 0, 0, time.UTC),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth}}
	raw, err := x509.CreateCertificate(rand.Reader, cert, cert, pub, key)
	if err != nil {
		return nil, err
	}
	parsed, err := x509.ParseCertificate(raw)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	pool.AddCert(parsed)
	return &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{raw}, PrivateKey: key}},
		RootCAs: pool, ClientCAs: pool, ClientAuth: tls.RequireAndVerifyClientCert,
		ServerName: "voter.bitbay.internal", MinVersion: tls.VersionTLS13}, nil
}
func (s *store) cluster(dir, id, peers string) (func(), error) {
	if id == "" && peers == "" {
		return func() {}, nil
	}
	config := raft.DefaultConfig()
	config.LocalID = raft.ServerID(id)
	config.LogLevel = "WARN"
	config.SnapshotThreshold = 1024
	config.TrailingLogs = 128
	config.SnapshotInterval = 30 * time.Second
	servers := raft.Configuration{}
	parts := strings.Split(peers, ",")
	sort.Strings(parts)
	addresses := map[string]bool{}
	ids := map[string]bool{}
	var local string
	for _, item := range parts {
		name, addr, _ := strings.Cut(item, "=")
		h, p, err := net.SplitHostPort(addr)
		if name == "" || ids[name] || addresses[addr] || err != nil || h == "" || p == "" {
			return nil, errors.New("expected unique voter IDs and addresses in -peers id=host:port,...")
		}
		addresses[addr] = true
		ids[name] = true
		if name == id {
			local = addr
		}
		servers.Servers = append(servers.Servers, raft.Server{ID: raft.ServerID(name), Address: raft.ServerAddress(addr), Suffrage: raft.Voter})
	}
	if local == "" || len(parts) < 3 || len(parts)%2 == 0 {
		return nil, errors.New("use an odd number of at least three voters including -node")
	}
	cfg, err := peerTLS(os.Getenv("BITBAY_RAFT_KEY"))
	if err != nil {
		return nil, err
	}
	ln, err := tls.Listen("tcp", local, cfg)
	if err != nil {
		return nil, err
	}
	network := raft.NewNetworkTransport(transport{ln, cfg}, 4, 10*time.Second, os.Stderr)
	logs, err := raftbolt.NewBoltStore(filepath.Join(dir, "raft.db"))
	if err != nil {
		return nil, err
	}
	snaps, err := raft.NewFileSnapshotStore(dir, 2, os.Stderr)
	if err != nil {
		return nil, err
	}
	exists, err := raft.HasExistingState(logs, logs, snaps)
	if err != nil {
		return nil, err
	}
	if !exists {
		if s.info().Stream != "" {
			return nil, errors.New("Raft state missing from an initialized SSD")
		}
		if err := raft.BootstrapCluster(config, logs, logs, snaps, network, servers); err != nil {
			return nil, err
		}
	}
	r, err := raft.NewRaft(config, s, logs, logs, snaps, network)
	if err != nil {
		return nil, err
	}
	s.raft = r
	return func() { r.Shutdown().Error(); network.Close(); logs.Close() }, nil
}
func (s *store) leader() bool { return s.raft == nil || s.raft.State() == raft.Leader }
func (s *store) verify() bool {
	return s.raft == nil || s.leader() && s.raft.VerifyLeader().Error() == nil
}
