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
		return "Windows PowerShell", "& ([scriptblock]::Create((curl.exe -fsSL " + origin + "/install.ps1 | Out-String)))", nil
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
		Use: "setup", Short: "Show one command to install, sign in and start the provider",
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

  Install Bitbay, sign in and start your provider

  %s

  If prompted, paste a setup code from Providers → Link provider.
  Requires Node.js 22+, Git and your model harness. Leave the terminal open.

`, heading.Render("◈  BITBAY  /  SETUP"), muted.Render(platform+" · "+runtime.GOARCH), install)
			return err
		},
	}
}
