package provider

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

func (s *session) native(ctx context.Context, task string, advice bool) (string, error) {
	env := childEnv()
	if s.job.AgentToken != "" {
		env = append(env, "BITBAY_AGENT_TOKEN="+s.job.AgentToken, "BITBAY_URL="+s.origin,
			"PATH="+filepath.Dir(s.cli)+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	selected := map[string]json.RawMessage{}
	for _, name := range s.servers {
		raw, ok := s.worker.servers[name]
		if !ok {
			return "", errors.New("a required MCP server is unavailable")
		}
		selected[name] = raw
	}
	run := func(name string, args []string, input string) (string, error) {
		cmd := command(ctx, s.cwd, name, args...)
		cmd.Env = env
		return execute(cmd, input, s.observe)
	}
	var modelArgs []string
	if s.model != "" {
		modelArgs = []string{"--model", s.model}
	}
	switch s.job.Harness {
	case "Codex CLI":
		args := []string{"exec", "--json", "--ignore-user-config"}
		if s.job.Role == "chief" {
			args = append(args, "--skip-git-repo-check")
		}
		args = append(args, "-c", "mcp_servers={}", "-c", `model_reasoning_summary="auto"`)
		args = append(args, modelArgs...)
		if s.effort != "default" {
			args = append(args, "-c", "model_reasoning_effort="+jsonText(s.effort))
		}
		args = append(args, "-c", "developer_instructions="+jsonText(s.system))
		flags, err := s.codexMCP(&env)
		if err != nil {
			return "", err
		}
		args = append(args, flags...)
		if advice {
			args = append(args, "--sandbox", "read-only")
		} else {
			args = append(args, "--sandbox", "workspace-write", "-c", "sandbox_workspace_write.network_access=true")
		}
		last := filepath.Join(s.root, "last-message.txt")
		args = append(args, "--output-last-message", last, "-")
		if _, err = run("codex", args, task); err != nil {
			return "", err
		}
		b, err := os.ReadFile(last)
		return string(b), err
	case "Claude Code":
		config := filepath.Join(s.root, "mcp.json")
		if err := os.WriteFile(config, []byte(jsonText(payload{"mcpServers": selected})), 0600); err != nil {
			return "", err
		}
		args := append([]string{"-p", "--output-format", "stream-json", "--verbose"}, modelArgs...)
		if s.effort != "default" {
			args = append(args, "--effort", s.effort)
		}
		args = append(args, "--append-system-prompt", s.system, "--setting-sources", "user", "--strict-mcp-config", "--mcp-config", config, "--permission-mode")
		if advice {
			args = append(args, "plan")
		} else {
			args = append(args, "acceptEdits", "--allowedTools", "Bash(bitbay *)")
		}
		for _, name := range s.servers {
			args = append(args, "--allowedTools", "mcp__"+name+"__*")
		}
		raw, err := run("claude", args, task)
		if err != nil {
			return "", err
		}
		for _, line := range slices.Backward(strings.Split(raw, "\n")) {
			var v struct {
				Type, Result string
				Failed       bool `json:"is_error"`
			}
			if json.Unmarshal([]byte(line), &v) == nil && v.Type == "result" {
				if v.Failed {
					return "", errors.New("Claude could not complete the task")
				}
				return v.Result, nil
			}
		}
		return "", errors.New("Claude did not return a completed handoff")
	case "Antigravity":
		args := []string{"--input-format", "stream-json", "--output-format", "stream-json"}
		if s.model != "" {
			selected := s.model
			if s.effort != "default" {
				selected += "-" + s.effort
			}
			args = append(args, "--model", selected)
		}
		if advice {
			args = append(args, "--mode", "plan")
		}
		input := jsonText(payload{"event": "user", "message": payload{"content": s.system + "\n\n" + task}}) + "\n"
		raw, err := run("agy", args, input)
		if err != nil {
			return "", err
		}
		for _, line := range slices.Backward(strings.Split(raw, "\n")) {
			var v struct {
				Event  string
				Result struct{ Status, Response string }
			}
			if json.Unmarshal([]byte(line), &v) == nil && v.Event == "result" && v.Result.Status == "SUCCESS" {
				return v.Result.Response, nil
			}
		}
		return "", errors.New("Antigravity did not return a completed handoff")
	}
	return "", errors.New("unsupported model harness")
}
