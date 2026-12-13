package provider

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
)

type model struct {
	Harness       string   `json:"harness"`
	Model         string   `json:"model"`
	Efforts       []string `json:"efforts"`
	IsDefault     bool     `json:"isDefault,omitempty"`
	DefaultEffort string   `json:"defaultEffort,omitempty"`
}

type catalog struct {
	models []model
	err    error
}

var modelID = regexp.MustCompile(`^[@a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,119}$`)
var efforts = []string{"default", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"}

func capabilities(raw string) ([]model, error) {
	if raw == "" {
		return []model{}, nil
	}
	invalid := errors.New("BITBAY_CAPABILITIES must list supported harness, model and efforts")
	var rows []model
	if json.Unmarshal([]byte(raw), &rows) != nil || rows == nil || len(rows) > 128 {
		return nil, invalid
	}
	for _, m := range rows {
		switch m.Harness {
		case "Codex CLI", "Claude Code", "Antigravity", "Ollama":
		default:
			return nil, invalid
		}
		if !modelID.MatchString(m.Model) || m.Efforts == nil {
			return nil, invalid
		}
		for _, e := range m.Efforts {
			if !slices.Contains(efforts, e) {
				return nil, invalid
			}
		}
	}
	return rows, nil
}

func discover(ctx context.Context, harness string) catalog {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	var rows []model
	var err error
	switch harness {
	case "Codex CLI":
		rows, err = codexCatalog(ctx)
	case "Claude Code":
		rows, err = claudeCatalog(ctx)
	case "Antigravity":
		rows, err = agyCatalog(ctx)
	case "Ollama":
		rows, err = ollamaCatalog(ctx)
	}
	result := catalog{models: []model{}, err: err}
	for _, m := range rows {
		if len(result.models) == 128 {
			break
		}
		if !modelID.MatchString(m.Model) {
			continue
		}
		m.Harness = harness
		m.Efforts = slices.DeleteFunc(m.Efforts, func(e string) bool { return !slices.Contains(efforts, e) })
		if !slices.Contains(m.Efforts, m.DefaultEffort) {
			m.DefaultEffort = ""
		}
		result.models = append(result.models, m)
	}
	return result
}

// Catalog probes run outside the checkout and end as soon as the harness
// answers, even when it normally stays open for more requests.
func probe(ctx context.Context, name string, args []string, query func(*json.Encoder, *bufio.Scanner) error) error {
	cmd := command(ctx, os.TempDir(), name, args...)
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	stop := context.AfterFunc(ctx, func() { _ = out.Close() })
	defer stop()
	scanner := bufio.NewScanner(out)
	scanner.Buffer(nil, 4<<20)
	return query(json.NewEncoder(in), scanner)
}

func codexCatalog(ctx context.Context) ([]model, error) {
	var rows []model
	err := probe(ctx, "codex", []string{"app-server"}, func(send *json.Encoder, lines *bufio.Scanner) error {
		id := 0
		var result struct {
			RequiresOpenaiAuth bool
			Account            any
			NextCursor         *string
			Data               []struct {
				Model, DefaultReasoningEffort string
				IsDefault, Hidden             bool
				SupportedReasoningEfforts     []struct{ ReasoningEffort string }
			}
		}
		request := func(method string, params payload) error {
			id++
			if err := send.Encode(payload{"method": method, "id": id, "params": params}); err != nil {
				return err
			}
			for lines.Scan() {
				var msg struct {
					ID     int
					Error  any
					Result json.RawMessage
				}
				if json.Unmarshal(lines.Bytes(), &msg) != nil || msg.ID != id {
					continue
				}
				if msg.Error != nil {
					break
				}
				result.NextCursor = nil
				result.Data = nil
				return json.Unmarshal(msg.Result, &result)
			}
			return errors.New("Codex could not list models")
		}
		if err := request("initialize", payload{"clientInfo": payload{"name": "bitbay", "title": "bitbay", "version": "1"}}); err != nil {
			return err
		}
		if err := send.Encode(payload{"method": "initialized"}); err != nil {
			return err
		}
		if err := request("account/read", payload{"refreshToken": false}); err != nil {
			return err
		}
		if result.RequiresOpenaiAuth && result.Account == nil {
			return nil
		}
		for {
			if err := request("model/list", payload{"cursor": result.NextCursor}); err != nil {
				return err
			}
			for _, row := range result.Data {
				if row.Hidden {
					continue
				}
				m := model{Model: row.Model, IsDefault: row.IsDefault, DefaultEffort: row.DefaultReasoningEffort}
				for _, level := range row.SupportedReasoningEfforts {
					m.Efforts = append(m.Efforts, level.ReasoningEffort)
				}
				if len(m.Efforts) == 0 {
					m.Efforts = []string{"default"}
				}
				rows = append(rows, m)
			}
			if result.NextCursor == nil || *result.NextCursor == "" || len(rows) >= 128 {
				return nil
			}
		}
	})
	if err != nil {
		return nil, err
	}
	return rows, nil
}

func addModel(rows []model, id string, levels []string) []model {
	if id == "" || id == "default" {
		return rows
	}
	i := slices.IndexFunc(rows, func(m model) bool { return m.Model == id })
	if i < 0 {
		if len(rows) >= 128 {
			return rows
		}
		i = len(rows)
		rows = append(rows, model{Model: id})
	}
	if len(levels) == 0 {
		levels = []string{"default"}
	}
	for _, e := range levels {
		if !slices.Contains(rows[i].Efforts, e) {
			rows[i].Efforts = append(rows[i].Efforts, e)
		}
	}
	return rows
}

func claudeCatalog(ctx context.Context) ([]model, error) {
	authCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	raw, err := execute(command(authCtx, os.TempDir(), "claude", "auth", "status"), "", nil)
	if err != nil {
		return nil, err
	}
	var auth struct{ LoggedIn bool }
	if err = json.Unmarshal([]byte(raw), &auth); err != nil || !auth.LoggedIn {
		return nil, err
	}
	var rows []model
	args := []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"}
	err = probe(ctx, "claude", args, func(send *json.Encoder, lines *bufio.Scanner) error {
		id := uuid()
		if err := send.Encode(payload{"type": "control_request", "request_id": id, "request": payload{"subtype": "initialize"}}); err != nil {
			return err
		}
		for lines.Scan() {
			var msg struct {
				Type     string
				Response struct {
					ID       string `json:"request_id"`
					Response struct {
						Models []struct {
							Value, ResolvedModel  string
							SupportedEffortLevels []string
						}
					}
				}
			}
			if json.Unmarshal(lines.Bytes(), &msg) != nil || msg.Type != "control_response" || msg.Response.ID != id {
				continue
			}
			models := msg.Response.Response.Models
			if models == nil {
				break
			}
			var def string
			for _, m := range models {
				if m.Value == "default" {
					def = m.ResolvedModel
				}
				for _, name := range []string{m.Value, m.ResolvedModel} {
					rows = addModel(rows, name, m.SupportedEffortLevels)
				}
			}
			for i := range rows {
				rows[i].IsDefault = rows[i].Model == def
			}
			return nil
		}
		return errors.New("Claude did not report its available models")
	})
	return rows, err
}

func agyCatalog(ctx context.Context) ([]model, error) {
	raw, err := execute(command(ctx, os.TempDir(), "agy", "models"), "", nil)
	if err != nil {
		return nil, err
	}
	slug := regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)
	var rows []model
	for line := range strings.SplitSeq(raw, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 || !slug.MatchString(fields[0]) {
			continue
		}
		name, effort := fields[0], "default"
		if i := strings.LastIndexByte(name, '-'); i > 0 && slices.Contains([]string{"low", "medium", "high", "xhigh", "max"}, name[i+1:]) {
			name, effort = name[:i], name[i+1:]
		}
		rows = addModel(rows, name, []string{effort})
	}
	return rows, nil
}
