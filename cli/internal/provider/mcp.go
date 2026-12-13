package provider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

type mcpServer struct {
	Type, Command, URL string
	Args               []string
	Env, Headers       map[string]string
}

func (w *worker) loadMCP(path string) error {
	if path == "" {
		return nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var config struct{ MCPServers map[string]json.RawMessage }
	invalid := errors.New("invalid local MCP server registry")
	if json.Unmarshal(b, &config) != nil || config.MCPServers == nil || len(config.MCPServers) > 64 {
		return invalid
	}
	namePattern := regexp.MustCompile(`^[a-z][a-z0-9_-]{0,47}$`)
	for name, raw := range config.MCPServers {
		var server mcpServer
		if !namePattern.MatchString(name) || json.Unmarshal(raw, &server) != nil {
			return invalid
		}
		for _, values := range []map[string]string{server.Env, server.Headers} {
			for _, v := range values {
				if len(v) >= 4 {
					w.secrets = append(w.secrets, v)
				}
			}
		}
	}
	slices.SortFunc(w.secrets, func(a, b string) int { return len(b) - len(a) })
	w.servers = config.MCPServers
	return nil
}

// RunMCP is the stdio bridge used by Codex for per-server environment values.
// Only the path to a private settings file appears in the process arguments.
func RunMCP(ctx context.Context, path string, in io.Reader, out, stderr io.Writer) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var server mcpServer
	if json.Unmarshal(raw, &server) != nil || server.Command == "" || (server.Type != "" && server.Type != "stdio") {
		return errors.New("invalid MCP stdio settings")
	}
	cmd := command(ctx, "", server.Command, server.Args...)
	for key, value := range server.Env {
		if key == "" || strings.Contains(key, "=") {
			return errors.New("invalid MCP environment key")
		}
		cmd.Env = append(cmd.Env, key+"="+value)
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = in, out, stderr
	return cmd.Run()
}

func (s *session) codexMCP(env *[]string) ([]string, error) {
	var flags []string
	for i, name := range s.servers {
		set := func(k, v string) { flags = append(flags, "-c", "mcp_servers."+name+"."+k+"="+v) }
		raw := s.worker.servers[name]
		var server mcpServer
		if err := json.Unmarshal(raw, &server); err != nil {
			return nil, err
		}
		switch {
		case server.Command != "" && (server.Type == "" || server.Type == "stdio"):
			if len(server.Env) > 0 {
				file := filepath.Join(s.root, "mcp-"+name+".json")
				if err := os.WriteFile(file, raw, 0600); err != nil {
					return nil, err
				}
				server.Command = s.cli
				server.Args = []string{"provider", "mcp-stdio", file}
			}
			if server.Args == nil {
				server.Args = []string{}
			}
			set("command", jsonText(server.Command))
			set("args", jsonText(server.Args))
		case server.Type == "http" && server.URL != "":
			u, err := url.Parse(server.URL)
			if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
				return nil, errors.New("use an HTTP MCP URL with credentials in headers")
			}
			set("url", jsonText(server.URL))
			var headers []string
			for n, key := range slices.Sorted(maps.Keys(server.Headers)) {
				id := fmt.Sprintf("BITBAY_LOCAL_HEADER_%d_%d", i, n)
				*env = append(*env, id+"="+server.Headers[key])
				headers = append(headers, jsonText(key)+"="+jsonText(id))
			}
			if len(headers) > 0 {
				set("env_http_headers", "{"+strings.Join(headers, ",")+"}")
			}
		default:
			return nil, fmt.Errorf("unsupported local MCP transport for %s", name)
		}
	}
	return flags, nil
}
