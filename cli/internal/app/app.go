package app

import (
	"charm.land/huh/v2"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/s1liconcow/Bitbay/cli/internal/provider"
	"github.com/spf13/cobra"
	"golang.org/x/term"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

type application struct {
	origin        string
	json, noInput bool
}

func New(version string) *cobra.Command {
	a := &application{}
	root := &cobra.Command{Use: "bitbay", Short: "A clear view of your agents, code, and work.", Long: "Bitbay — your engineering workspace, at the command line.\n\nRun `bitbay setup` for one command to install, sign in and start your provider.\nUse `bitbay mission --watch` to follow your agents.", Version: version}
	root.PersistentFlags().StringVar(&a.origin, "url", "", "Bitbay workspace origin")
	root.PersistentFlags().BoolVar(&a.json, "json", false, "Output JSON, without styling or prompts")
	root.PersistentFlags().BoolVar(&a.noInput, "no-input", false, "Never prompt for input")
	root.RunE = func(cmd *cobra.Command, args []string) error {
		if len(args) > 0 {
			return fmt.Errorf("unknown command %q", args[0])
		}
		if a.json {
			return a.call(cmd, "status", nil)
		}
		return cmd.Help()
	}
	status := &cobra.Command{Use: "status", Short: "Show the connected workspace and identity", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error { return a.call(c, "status", nil) }}
	root.AddCommand(status, a.setup(), a.auth(), a.repos(), a.artifacts(), a.runs(), a.providers(), a.memory())
	issues := &cobra.Command{Use: "issues", Short: "Inspect the issue board", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error { return a.call(c, "issues.list", nil) }}
	root.AddCommand(issues)
	var watch bool
	mission := &cobra.Command{Use: "mission", Short: "Mission Control: live work, models, tokens and spend", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error {
		cl, err := a.client()
		if err != nil {
			return err
		}
		if watch {
			if a.json || a.noInput || !term.IsTerminal(int(os.Stdout.Fd())) {
				return errors.New("--watch needs an interactive terminal; agents should use runs list --json")
			}
			return watchMission(c.Context(), cl)
		}
		v, err := cl.call(c.Context(), "runs.list", nil)
		if err != nil {
			return err
		}
		return a.output(c, v, "runs.list")
	}}
	mission.Flags().BoolVar(&watch, "watch", false, "Open the live Charm dashboard (q to leave)")
	root.AddCommand(mission)
	tools := &cobra.Command{Use: "tools", Short: "Print the agent command contract", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error {
		return json.NewEncoder(c.OutOrStdout()).Encode(map[string]any{"version": 1, "commands": []string{"status", "repos list", "repos create NAME", "repos read REPO [PATH]", "repos clone REPO DIRECTORY", "repos push REPO [DIRECTORY]", "issues", "runs list", "runs inspect [ID]", "memory query WORDS... [--repo ID] [--issue ID] [--run ID] [--kind KIND] [--limit N]", "memory checkout [ID] [--repo ID] [--issue ID] [--run ID] [--kind KIND] [--after N] [--through N] [--limit N] [--output FILE]", "memory contribute TEXT|--stdin [--issue ID] [--repo ID]", "artifacts list [--run ID]", "artifacts upload FILE [--run ID]", "artifacts download ID --output FILE"}, "automation": "Use --json --no-input. BITBAY_AGENT_TOKEN expires with the active task. All repository access stays in the token's workspace. Task pushes use the assigned run branch; merges remain in the review workflow."})
	}}
	root.AddCommand(tools)
	return root
}
func (a *application) call(cmd *cobra.Command, command string, args map[string]any) error {
	cl, err := a.client()
	if err != nil {
		return err
	}
	v, err := cl.call(cmd.Context(), command, args)
	if err != nil {
		return err
	}
	return a.output(cmd, v, command)
}
func (a *application) login(c *cobra.Command, stdin, reuse bool) (*client, error) {
	origin, saved, err := a.workspace()
	if err != nil {
		return nil, err
	}
	token := os.Getenv("BITBAY_TOKEN")
	if stdin {
		b, err := io.ReadAll(io.LimitReader(c.InOrStdin(), 4096))
		if err != nil {
			return nil, err
		}
		token = strings.TrimSpace(string(b))
		if token == "" {
			return nil, errors.New("missing setup code or provider token")
		}
	} else if reuse && token == "" && saved.URL == strings.TrimRight(origin, "/") {
		token = saved.Token
	}
	if token == "" {
		if a.json || a.noInput || !term.IsTerminal(int(os.Stdin.Fd())) {
			return nil, errors.New("use the setup command from Providers, BITBAY_TOKEN or --token-stdin")
		}
		prompt := huh.NewInput().Title("Setup code or provider token").
			Description("Get a code in Providers → Link provider.").EchoMode(huh.EchoModePassword).Value(&token)
		fields := []huh.Field{prompt}
		if a.origin == "" {
			fields = append([]huh.Field{huh.NewInput().Title("Workspace").Value(&origin)}, fields...)
		}
		if err := huh.NewForm(huh.NewGroup(fields...)).Run(); err != nil {
			return nil, err
		}
	}
	token = strings.TrimSpace(token)
	if !strings.HasPrefix(token, "rdp.") && !strings.HasPrefix(token, "rdc.") {
		return nil, errors.New("enter a setup code or provider token from Providers")
	}
	cl, err := newClient(origin, token)
	if err != nil {
		return nil, err
	}
	if strings.HasPrefix(token, "rdc.") {
		if err = cl.pair(c.Context()); err != nil {
			return nil, err
		}
	}
	v, err := cl.call(c.Context(), "status", nil)
	if err != nil {
		return nil, err
	}
	if saved.Token != cl.Token || saved.URL != cl.URL {
		if err = saveConfig(config{cl.URL, cl.Token}); err != nil {
			return nil, err
		}
	}
	return cl, a.output(c, v, "status")
}

func (a *application) auth() *cobra.Command {
	group := &cobra.Command{Use: "auth", Short: "Connect this computer to a workspace"}
	var stdin bool
	login := &cobra.Command{Use: "login", Short: "Sign in with a setup code or provider token", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error {
		_, err := a.login(c, stdin, false)
		return err
	}}
	login.Flags().BoolVar(&stdin, "token-stdin", false, "Read the token from stdin, without echoing it")
	logout := &cobra.Command{Use: "logout", Short: "Remove the saved local credential", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error {
		p, err := configPath()
		if err != nil {
			return err
		}
		err = os.Remove(p)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return a.output(c, map[string]any{"signedOut": true}, "status")
	}}
	group.AddCommand(login, logout)
	return group
}
func (a *application) repos() *cobra.Command {
	g := &cobra.Command{Use: "repos", Short: "Discover, create and work with workspace repositories"}
	g.AddCommand(&cobra.Command{Use: "list", Short: "List all accessible repositories", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error { return a.call(c, "repos.list", nil) }})
	var description, branch string
	create := &cobra.Command{Use: "create NAME", Short: "Create a workspace repository", Args: cobra.ExactArgs(1), RunE: func(c *cobra.Command, args []string) error {
		return a.call(c, "repos.create", map[string]any{"name": args[0], "description": description})
	}}
	create.Flags().StringVar(&description, "description", "", "Repository description")
	g.AddCommand(create)
	read := &cobra.Command{Use: "read REPO [PATH]", Short: "Read a repository tree or text file", Args: cobra.RangeArgs(1, 2), RunE: func(c *cobra.Command, args []string) error {
		p := ""
		if len(args) > 1 {
			p = args[1]
		}
		return a.call(c, "repos.read", map[string]any{"repo": args[0], "path": p, "branch": branch})
	}}
	read.Flags().StringVar(&branch, "branch", "main", "Branch to inspect")
	g.AddCommand(read)
	g.AddCommand(&cobra.Command{Use: "clone REPO DIRECTORY", Short: "Clone a repository without storing credentials in Git", Args: cobra.ExactArgs(2), RunE: func(c *cobra.Command, args []string) error { return a.git(c, args[0], args[1], false) }})
	g.AddCommand(&cobra.Command{Use: "push REPO [DIRECTORY]", Short: "Push HEAD to this task's review branch", Args: cobra.RangeArgs(1, 2), RunE: func(c *cobra.Command, args []string) error {
		dir := "."
		if len(args) > 1 {
			dir = args[1]
		}
		return a.git(c, args[0], dir, true)
	}})
	return g
}
func (a *application) git(c *cobra.Command, repo, dir string, push bool) error {
	cl, err := a.client()
	if err != nil {
		return err
	}
	if strings.ContainsAny(repo, "/\\ .:") {
		return errors.New("use a workspace repository ID")
	}
	parts := strings.Split(cl.Token, ".")
	if len(parts) != 4 {
		return errors.New("invalid credential")
	}
	endpoint := cl.URL + "/git/" + parts[1] + "/" + repo + ".git"
	args := []string{"clone", "--", endpoint, dir}
	if push {
		if parts[0] != "rdr" {
			return errors.New("push requires an active task token")
		}
		v, e := cl.call(c.Context(), "runs.inspect", map[string]any{"id": parts[2]})
		if e != nil {
			return e
		}
		r, ok := v.(map[string]any)
		if !ok {
			return errors.New("task is unavailable")
		}
		branch, _ := r["branch"].(string)
		if branch == "" {
			return errors.New("this task has no writable review branch")
		}
		args = []string{"-C", dir, "push", "--", endpoint, "HEAD:refs/heads/" + branch}
	}
	cmd := exec.CommandContext(c.Context(), "git", args...)
	cmd.Env = withoutEnv("GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_", "GIT_ASKPASS")
	cmd.Env = append(cmd.Env, "GIT_CONFIG_COUNT=3", "GIT_CONFIG_KEY_0=http.extraHeader", "GIT_CONFIG_VALUE_0=Authorization: Basic "+base64.StdEncoding.EncodeToString([]byte("bitbay:"+cl.Token)), "GIT_CONFIG_KEY_1=credential.helper", "GIT_CONFIG_VALUE_1=", "GIT_CONFIG_KEY_2=core.hooksPath", "GIT_CONFIG_VALUE_2="+os.DevNull, "GIT_TERMINAL_PROMPT=0")
	cmd.Stdout = c.ErrOrStderr()
	cmd.Stderr = c.ErrOrStderr()
	if err = cmd.Run(); err != nil {
		return fmt.Errorf("git operation failed: %w", err)
	}
	return a.output(c, map[string]any{"repo": repo, "directory": dir, "pushed": push}, "status")
}
func (a *application) runs() *cobra.Command {
	g := &cobra.Command{Use: "runs", Short: "Inspect task status, milestones and usage"}
	g.AddCommand(&cobra.Command{Use: "list", Short: "List agent tasks", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error { return a.call(c, "runs.list", nil) }}, &cobra.Command{Use: "inspect [ID]", Short: "Read a task and its progress log", Args: cobra.MaximumNArgs(1), RunE: func(c *cobra.Command, args []string) error {
		id := ""
		if len(args) > 0 {
			id = args[0]
		}
		return a.call(c, "runs.inspect", map[string]any{"id": id})
	}})
	return g
}
func (a *application) providers() *cobra.Command {
	g := &cobra.Command{Use: "provider", Short: "Run agents on this computer"}
	var login, stdin bool
	start := &cobra.Command{Use: "start", Short: "Start the bundled provider (requires Node 22+ and a model harness)", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error {
		if a.json {
			return errors.New("provider start is a long-running worker; use runs list --json for status")
		}
		if stdin && !login {
			return errors.New("--token-stdin requires --login")
		}
		// Check prerequisites before consuming a one-time setup code.
		if err := exec.CommandContext(c.Context(), "node", "-e", "process.exit(Number(process.versions.node.split('.')[0]) < 22 ? 1 : 0)").Run(); err != nil {
			return errors.New("install Node.js 22+ to run local model harnesses")
		}
		var cl *client
		var err error
		if login {
			if _, err = exec.LookPath("git"); err != nil {
				return errors.New("install Git before starting your provider")
			}
			cl, err = a.login(c, stdin, true)
		} else {
			cl, err = a.client()
		}
		if err != nil {
			return err
		}
		if !strings.HasPrefix(cl.Token, "rdp.") {
			return errors.New("provider start needs a provider token")
		}
		dir, err := os.MkdirTemp("", "bitbay-provider-*")
		if err != nil {
			return err
		}
		defer os.RemoveAll(dir)
		file := filepath.Join(dir, "provider.mjs")
		if err = os.WriteFile(file, provider.Script, 0600); err != nil {
			return err
		}
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		cmd := exec.CommandContext(c.Context(), "node", file)
		cmd.Env = withoutEnv("BITBAY_TOKEN", "BITBAY_AGENT_TOKEN", "BITBAY_URL", "BITBAY_CLI")
		cmd.Env = append(cmd.Env, "BITBAY_TOKEN="+cl.Token, "BITBAY_URL="+cl.URL, "BITBAY_CLI="+exe)
		cmd.Stdout = c.OutOrStdout()
		cmd.Stderr = c.ErrOrStderr()
		cmd.Stdin = c.InOrStdin()
		return cmd.Run()
	}}
	start.Flags().BoolVar(&login, "login", false, "Sign in first or reuse the saved provider for this origin")
	start.Flags().BoolVar(&stdin, "token-stdin", false, "Read a setup code or provider token from stdin")
	g.AddCommand(start)
	return g
}
func withoutEnv(prefixes ...string) []string {
	out := []string{}
	for _, e := range os.Environ() {
		key := strings.SplitN(e, "=", 2)[0]
		keep := true
		for _, p := range prefixes {
			if key == p || strings.HasSuffix(p, "_") && strings.HasPrefix(key, p) {
				keep = false
			}
		}
		if keep {
			out = append(out, e)
		}
	}
	return out
}
func (a *application) artifacts() *cobra.Command {
	g := &cobra.Command{Use: "artifacts", Short: "Upload and download files across the workspace"}
	var listRun, uploadRun, name, output string
	list := &cobra.Command{Use: "list", Short: "List artifacts from all tasks", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error {
		return a.call(c, "artifacts.list", map[string]any{"run": listRun})
	}}
	list.Flags().StringVar(&listRun, "run", "", "Filter by task ID")
	g.AddCommand(list)
	upload := &cobra.Command{Use: "upload FILE", Short: "Upload an explicit file as a task artifact", Args: cobra.ExactArgs(1), RunE: func(c *cobra.Command, args []string) error {
		cl, err := a.client()
		if err != nil {
			return err
		}
		f, err := os.Open(args[0])
		if err != nil {
			return err
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() || info.Size() > 20<<20 {
			return errors.New("choose a regular file of at most 20 MiB")
		}
		if name == "" {
			name = filepath.Base(args[0])
		}
		q := url.Values{"name": {name}}
		if uploadRun != "" {
			q.Set("run", uploadRun)
		}
		res, err := cl.request(c.Context(), "POST", "/api/cli/artifact?"+q.Encode(), "application/octet-stream", io.LimitReader(f, 20<<20+1))
		if err != nil {
			return err
		}
		defer res.Body.Close()
		var v any
		if err = json.NewDecoder(res.Body).Decode(&v); err != nil {
			return err
		}
		return a.output(c, v, "status")
	}}
	upload.Flags().StringVar(&uploadRun, "run", "", "Active task (automatic with a task token)")
	upload.Flags().StringVar(&name, "name", "", "Artifact name, including an optional folder")
	g.AddCommand(upload)
	download := &cobra.Command{Use: "download ID --output FILE", Short: "Download an artifact; never overwrite an existing file", Args: cobra.ExactArgs(1), RunE: func(c *cobra.Command, args []string) error {
		if output == "" {
			return errors.New("choose a destination with --output")
		}
		cl, err := a.client()
		if err != nil {
			return err
		}
		res, err := cl.request(c.Context(), "GET", "/api/cli/artifact?id="+url.QueryEscape(args[0]), "application/json", nil)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		f, err := os.OpenFile(output, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		n, err := io.Copy(f, io.LimitReader(res.Body, 20<<20+1))
		closeErr := f.Close()
		if err != nil || closeErr != nil || n > 20<<20 {
			_ = os.Remove(output)
			return errors.New("download did not complete within the artifact size limit")
		}
		return a.output(c, map[string]any{"id": args[0], "file": output, "bytes": n}, "status")
	}}
	download.Flags().StringVarP(&output, "output", "o", "", "Destination file (required)")
	g.AddCommand(download)
	return g
}
