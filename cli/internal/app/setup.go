package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"runtime"

	"github.com/spf13/cobra"
)

func installCommand(platform, origin string) (string, string, error) {
	// The origin will be pasted unquoted into a shell.
	if !regexp.MustCompile(`^https?://[a-zA-Z0-9.:\[\]-]+$`).MatchString(origin) {
		return "", "", errors.New("use a workspace origin without shell metacharacters")
	}
	switch platform {
	case "windows":
		return "Windows PowerShell", "curl.exe -fsSL " + origin + "/install.ps1 | Out-String | Invoke-Expression", nil
	case "darwin", "linux":
		name := "Linux"
		if platform == "darwin" {
			name = "macOS"
		}
		return name, "curl -fsSL " + origin + "/install.sh | sh", nil
	default:
		return "", "", errors.New("installers are available for macOS, Linux and Windows")
	}
}

func (a *application) setup() *cobra.Command {
	return &cobra.Command{
		Use: "setup", Short: "Show this computer's install, login and provider instructions",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			raw, _, err := a.workspace()
			if err != nil {
				return err
			}
			origin, err := validURL(raw)
			if err != nil {
				return err
			}
			platform, install, err := installCommand(runtime.GOOS, origin)
			if err != nil {
				return err
			}
			login := "bitbay auth login --url " + origin
			if a.json {
				return json.NewEncoder(c.OutOrStdout()).Encode(map[string]string{
					"os": runtime.GOOS, "arch": runtime.GOARCH, "install": install,
					"login": login, "verify": "bitbay status", "start": "bitbay provider start",
					"dashboard": "bitbay mission --watch",
				})
			}
			_, err = fmt.Fprintf(c.OutOrStdout(), `
%s  %s

%s
  %s

%s
  In Providers, choose Link provider and create a token.
  Paste it when prompted, then check the workspace name.

  %s
  bitbay status

%s
  Install Node.js 22+, Git and your selected model harness.
  Leave this process running to accept tasks.

  bitbay provider start

%s
  bitbay mission --watch

`,
				heading.Render("◈  BITBAY  /  SETUP"), muted.Render(platform+" · "+runtime.GOARCH),
				heading.Render("Install or update"), install, heading.Render("Connect your workspace"), login,
				heading.Render("Run a provider on this computer"), heading.Render("Follow work in another terminal"))
			return err
		},
	}
}
