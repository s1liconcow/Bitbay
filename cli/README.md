# Bitbay CLI

A native CLI for macOS, Windows and Linux, built with Charm's Fang, Bubble Tea, Lip Gloss and Huh. Use the live terminal dashboard or run the same commands as an agent with JSON output.

## Install

Open [the Bitbay installer](https://bitbay.dchalloner.workers.dev/cli) or **Providers** for the command for your computer. Select a different OS to install on another machine.

On macOS or Linux, run

```sh
curl -fsSL https://bitbay.dchalloner.workers.dev/install.sh | sh
```

In Windows PowerShell, run

```powershell
curl.exe -fsSL https://bitbay.dchalloner.workers.dev/install.ps1 | Out-String | Invoke-Expression
```

The installer selects amd64 or arm64 and verifies the SHA-256 checksum. Unix installs to `~/.local/bin` and Windows installs to `%LOCALAPPDATA%\Bitbay\bin`. Set `BITBAY_INSTALL_DIR` to choose another location. If your shell cannot find the command, add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile and run it in the current terminal. Repeat the installation to update the binary.

Run `bitbay setup` to see the install, login and provider instructions offline. Use `bitbay setup --url https://your-bitbay.example` for a self-hosted workspace.

## Connect and explore

Create a provider token in Bitbay → Providers, then:

```sh
bitbay auth login
bitbay status
bitbay mission --watch
bitbay repos list
bitbay repos create prototype --description "A new experiment"
bitbay repos read prototype README.md
bitbay repos clone prototype ./prototype
bitbay artifacts list
bitbay artifacts download ARTIFACT_ID --output report.pdf
bitbay provider start
```

`provider start` bundles the provider; it needs Node.js 22+ and your installed model harness. Repository clone/push needs Git. All other commands are native and have no runtime dependencies. Authentication saves the provider token in the platform user configuration directory with mode 0600 on Unix; `auth logout` removes it. Revoke the provider in Bitbay to invalidate it on every computer. Tokens are never written to Git remotes. Saved credentials are bound to their workspace origin.

`--url https://your-bitbay.example` selects a self-hosted origin. `NO_COLOR=1` disables terminal colors. `bitbay completion` generates shell completions. `q`, Esc, or Ctrl+C exits the live dashboard.

## Agent tools

The provider supplies `BITBAY_AGENT_TOKEN` and `BITBAY_URL` to native harnesses. These credentials expire with the active task and give access to repositories and artifacts in that workspace. Use `bitbay tools` for the machine-readable command contract.

```sh
bitbay repos list --json --no-input
bitbay repos create experiment --json --no-input
bitbay repos clone reference ./reference --json --no-input
bitbay repos push reference ./reference --json --no-input
bitbay artifacts upload ./report.pdf --json --no-input
bitbay artifacts download ARTIFACT_ID --output ./input.pdf --json --no-input
bitbay runs inspect --json --no-input
```

Task pushes go to the task's review branch, including in other workspace repositories. Read-only reviewer and chief tasks can read/clone repositories; all active tasks can upload evidence. Human/provider credentials can clone and create repositories; uploading requires `--run` for an active task assigned to that provider. Artifact downloads never overwrite an existing file. Explicit upload commands accept any readable regular file up to 20 MiB; automatic provider collection checks `.bitbay/artifacts` and `.relaydeck/artifacts` inside the canonical checkout. macOS temp directory aliases are supported, and symlink escapes remain blocked.

JSON results go to stdout, JSON errors go to stderr with exit status 1, and no prompts or terminal styling are used. `--no-input` prevents prompts in scripts. For noninteractive login, use `--token-stdin` or `BITBAY_TOKEN`; do not put credentials in command arguments. Progress consists of public milestones, not private reasoning. Missing usage is shown as unreported; estimates use `≈` and partial costs use `+`.

## Build and test

```sh
cd cli
go test ./...
go build -o bitbay ./cmd/bitbay
cd ..
npm run build:cli
npm run build
```

The release script cross-compiles six targets into `dist/cli/v<version>` and writes `checksums.txt`. It uses Go 1.26+, Node, tar and Python. Set `BITBAY_GO` for a specific Go executable. The CLI and installers share `cmd/bitbay/VERSION`. To override it for a release, set `BITBAY_VERSION` for both build steps. The web build verifies the archives and serves them at `/cli/v<version>/`. If there is no local release, the installers use the official Bitbay downloads. The provider source is embedded from `internal/provider/runner.mjs` and also published at the original downloadable provider URL.
