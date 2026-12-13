package provider

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"
)

func uuid() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// Never inherit provider, release, or Git credentials in a checkout subprocess.
func childEnv() []string {
	env := []string{}
	for _, pair := range os.Environ() {
		key, _, _ := strings.Cut(pair, "=")
		key = strings.ToUpper(key)
		if strings.HasPrefix(key, "BITBAY_") || strings.HasPrefix(key, "RELAYDECK_") || strings.HasPrefix(key, "GIT_") || key == "CLAUDE_CODE_EFFORT_LEVEL" {
			continue
		}
		env = append(env, pair)
	}
	return env
}

func command(ctx context.Context, dir, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir, cmd.Env = dir, childEnv()
	cmd.WaitDelay = 2 * time.Second
	return cmd
}

// Bound captured output even for long-running, verbose model sessions.
type tail struct {
	max int
	buf []byte
}

func (t *tail) Write(p []byte) (int, error) {
	n := len(p)
	if n >= t.max {
		t.buf = append(t.buf[:0], p[n-t.max:]...)
	} else {
		if extra := len(t.buf) + n - t.max; extra > 0 {
			t.buf = t.buf[extra:]
		}
		t.buf = append(t.buf, p...)
	}
	return n, nil
}

type events struct {
	observe func(event)
	line    []byte
	skip    bool
}

func (e *events) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 {
		part, remaining, complete := bytes.Cut(p, []byte("\n"))
		p = remaining
		if len(e.line)+len(part) > 1_000_000 {
			e.skip = true
		}
		if !e.skip {
			e.line = append(e.line, part...)
		}
		if complete {
			var v event
			if !e.skip && json.Unmarshal(e.line, &v) == nil {
				e.observe(v)
			}
			e.skip, e.line = false, e.line[:0]
		}
	}
	return n, nil
}

func execute(cmd *exec.Cmd, input string, observe func(event)) (string, error) {
	stdout, stderr := &tail{max: 1_000_000}, &tail{max: 16_000}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = strings.NewReader(input), stdout, stderr
	lines := &events{observe: observe}
	if observe != nil {
		cmd.Stdout = io.MultiWriter(stdout, lines)
	}
	err := cmd.Run()
	if observe != nil && len(lines.line) > 0 {
		_, _ = lines.Write([]byte("\n"))
	}
	if err != nil {
		detail := credentialPattern.ReplaceAllString(string(stderr.buf), "[credential]")
		return "", fmt.Errorf("%s: %w. %s", cmd.Args[0], err, detail[max(0, len(detail)-1200):])
	}
	return string(stdout.buf), nil
}

func jsonText(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}
