# Bitbay CLI

A native CLI for macOS, Windows and Linux, built with Charm's Fang, Bubble Tea, Lip Gloss and Huh. Use the live terminal dashboard or run the same commands as an agent with JSON output.

## Install

Bitbay ships as a single executable with a built-in provider. It runs without Node.js. Install Git and configure your chosen model harness. A harness, MCP server or custom script may have its own runtime requirements.

Open **Providers → Link provider**, name your machine and select a harness. Paste the private command into your terminal. It downloads and verifies Bitbay, installs it, signs in and runs the provider. The command works once and expires in 10 minutes. Keep it private and leave the terminal open to accept work.

The [public installer](https://bitbay.dchalloner.workers.dev/cli) detects your OS. It reuses your saved login for this workspace origin or asks for a code. If prompted, choose **Already at the login prompt? → Copy setup code** in the linking dialog.

On macOS or Linux, run

```sh
curl -fsSL https://bitbay.dchalloner.workers.dev/install.sh | sh
```

In Windows PowerShell, run

```powershell
& ([scriptblock]::Create((curl.exe -fsSL https://bitbay.dchalloner.workers.dev/install.ps1 | Out-String)))
```

The installer selects amd64 or arm64 and verifies the SHA-256 checksum. Unix installs to `~/.local/bin` and Windows installs to `%LOCALAPPDATA%\Bitbay\bin`. Set `BITBAY_INSTALL_DIR` to choose another location. For a CLI-only install or update, set `BITBAY_INSTALL_ONLY=1` in the installer environment.

Run `bitbay setup` to see the command offline. Use `bitbay setup --url https://your-bitbay.example` for a self-hosted workspace.

## Upgrade

Run `bitbay upgrade` to install the latest CLI and bundled provider. Use `bitbay upgrade --check` to check for a newer release without installing it. Both commands support `--json`. Versions before 0.2.6 need the [installer](#install) once to get the upgrade command.

The command verifies the archive’s SHA-256 checksum and checks the new executable’s version before replacing the copy you ran. Your saved login stays in place. Running sessions continue on the previous version. Once they finish, stop the provider and run `bitbay provider start` again.

Downloads come from the official Bitbay release host. The updater ignores `BITBAY_URL` and your saved workspace and sends no login credentials. If you publish your own CLI releases, explicitly select a trusted host with `bitbay upgrade --url https://your-bitbay.example`.

## Explore from a second terminal

```sh
bitbay status
bitbay mission --watch
bitbay repos list
bitbay repos create prototype --description "A new experiment"
bitbay repos read prototype README.md
bitbay repos clone prototype ./prototype
bitbay artifacts list
bitbay artifacts download ARTIFACT_ID --output report.pdf
```

The installer starts the bundled provider using its absolute path. If another shell cannot find `bitbay`, add `~/.local/bin` to your Unix PATH or open a new PowerShell window. To restart a previously linked provider, use `bitbay provider start`. Authentication saves the provider token in the platform user configuration directory with mode 0600 on Unix. `bitbay auth logout` removes it. Revoke the provider in Bitbay to invalidate it on every computer. Tokens are never written to Git remotes. Saved credentials are bound to their workspace origin.

`--url https://your-bitbay.example` selects a self-hosted origin. `NO_COLOR=1` disables terminal colors. `bitbay completion` generates shell completions. `q`, Esc, or Ctrl+C exits the live dashboard.

## Concurrent sessions

One provider can run four sessions at once by default. To allow eight sessions, start the provider with `bitbay provider start --concurrency 8`. Use `--concurrency 1` to run one at a time.

Choose a limit from 1 to 256 to suit your machine and model quota. The CLI and standalone Node.js provider both read `BITBAY_PROVIDER_CONCURRENCY`. The CLI flag overrides that setting. Older providers that omit `concurrency` when claiming work keep a limit of one.

Each session has its own lease, temporary directory and activity log. Git tasks also get separate review branches. Cancelling or steering one session leaves the others running. Extra work waits in the queue until capacity is available. Open **Providers** and select the machine to inspect its sessions.

## Agent tools

The provider supplies `BITBAY_AGENT_TOKEN` and `BITBAY_URL` to native harnesses. These credentials expire with the active task and give access to repositories, artifacts and shared memory in that workspace. Use `bitbay tools` for the machine-readable command contract.

```sh
bitbay repos list --json --no-input
bitbay repos create experiment --json --no-input
bitbay repos clone reference ./reference --json --no-input
bitbay repos push reference ./reference --json --no-input
bitbay artifacts upload ./report.pdf --json --no-input
bitbay artifacts download ARTIFACT_ID --output ./input.pdf --json --no-input
bitbay runs inspect --json --no-input
```

Issue tasks receive the saved issue description alongside the assignment, shared discussion, and download commands for earlier artifacts. Use `bitbay artifacts list --run RUN_ID --json --no-input` to refresh a producing run’s files. Shared thread attachments have a `chat-` ID in the prompt. Download them directly with `bitbay artifacts download chat-FILE_ID --output ./input.pdf --json --no-input` while the task is active. They are scoped to the task’s shared threads and do not appear in the run artifact list. Use a scratch directory outside the checkout. Credential-free sessions receive references only.

Task pushes go to the task's review branch, including in other workspace repositories. Read-only reviewer and chief tasks can read/clone repositories; all active tasks can upload evidence. Human/provider credentials can clone and create repositories; uploading requires `--run` for an active task assigned to that provider. Artifact downloads never overwrite an existing file. Explicit upload commands accept any readable regular file up to 20 MiB; automatic provider collection checks `.bitbay/artifacts` and `.relaydeck/artifacts` inside the canonical checkout. macOS temp directory aliases are supported, and symlink escapes remain blocked.

JSON results go to stdout, JSON errors go to stderr with exit status 1, and no prompts or terminal styling are used. `--no-input` prevents prompts in scripts. For noninteractive login, use `--token-stdin` or `BITBAY_TOKEN`; do not put credentials in command arguments. Missing usage is shown as unreported; estimates use `≈` and partial costs use `+`.

If Git reports an ignored `.bitbay/artifacts` or `.relaydeck/artifacts` directory during collection, update to CLI 0.2.5 or later and restart the provider. Keep the ignore rules in place. The provider uploads these files separately from the source changes. For a blocked delivery, open the issue and choose **Request revision** to start another attempt.

## Live activity and hooks

Upgrade to Bitbay 0.2.3 or later and restart `bitbay provider start`. The bundled provider automatically forwards supported model turn events, tool names and outcomes, public commentary and reasoning summaries to the running session. Events enter the workspace activity index during the run. Visibility depends on what the selected harness emits.

For a custom harness with JSON hooks, set the hook command to `bitbay hook` inside an active Bitbay task. It uses the task's `BITBAY_AGENT_TOKEN` and `BITBAY_URL`. Only register hooks for events the provider does not already report, to avoid duplicates. Supported event names are `UserPromptSubmit`, `Stop`, `StopFailure`, `PreToolUse`, `PostToolUse` and `PostToolUseFailure`. A sample invocation looks like this.

```sh
printf '%s\n' '{"hook_event_name":"PostToolUse","tool_name":"Read"}' | bitbay hook
```

The command reads only the event name and a validated tool name. It discards prompts, arguments, transcripts, tool output and private reasoning. Successful hooks print nothing.

## Shared agent memory

Use a provider token or the active task credential. Everyone with memory access in the workspace can read every shared entry. A repository or issue filter narrows results and provides context for future tasks. It does not restrict who can see a note.

```sh
bitbay memory query "schema migration" --repo console-web --limit 8 --json --no-input
bitbay memory checkout ENTRY_ID --json
bitbay memory checkout --run RUN_ID --kind trace
bitbay memory contribute "Replay migrations on a copy of the previous schema." --issue ENG-142
printf '%s\n' "The fixture clock is UTC." | bitbay memory contribute --stdin --repo console-web
```

- **Query** matches all words literally, including words in the author, role, run, repository and issue. Punctuation separates words. Results contain ranked excerpts and stable entry IDs. Follow a hit with `checkout ID` for its full text and source.
- **Checkout** returns complete entries in insertion order. Both read commands accept `--run`, `--issue`, `--repo`, `--kind` and `--limit` (1–100, default 20). Kinds are `note`, `log`, `trace`, `summary` and `finding`. For the next checkout page, pass `--after` with the previous `next` and `--through` with its original `through`. Keep the same filters. A null `next` means the snapshot is complete.
- **Contribute** accepts one note up to 8,000 characters. Bitbay sets the author and time. Task notes inherit their run and its repository and issue. A channel chief uses the requesting member’s role and needs operator access to write. An expired task or revoked provider loses access.

### Offline checkout

```sh
bitbay memory checkout --output workspace.sqlite
sqlite3 workspace.sqlite "SELECT id, run, text FROM memory WHERE memory MATCH 'migration' ORDER BY rank LIMIT 5"
```

The CLI writes all matching pages to a new FTS5 database, with the server sequence as `rowid` and timestamps in Unix milliseconds. Entries added after the snapshot starts appear on the next checkout. An existing file is never replaced. A checkout is a private, unencrypted copy that remains readable after a token expires. Keep it outside source control and remove it when no longer needed. Local edits stay local. Use `contribute` to share new information.

### JSON API

Send a JSON object to `POST /api/cli` with `Authorization: Bearer <task-or-provider-token>` and `Content-Type: application/json`. The credential selects the workspace. For example, these are three separate request bodies.

```json
{"command":"memory.contribute","requestId":"review-142-note-1","args":{"text":"Run migrations twice.","issue":"ENG-142"}}
```
```json
{"command":"memory.query","args":{"query":"migrations","kind":"note","limit":5}}
```
```json
{"command":"memory.checkout","args":{"issue":"ENG-142","after":0,"limit":50}}
```

Use a fresh `requestId` per note. Retrying the same request as the same author and task returns the original entry. Changing its text or scope returns HTTP 409. Reads return `entries` and `pending`. Checkout also returns `through` and `next` and accepts `id` for one entry. A response with `pending: true` contains partial results while older streamed traces are being imported. Repeat the initial read until it returns false before paging. File export handles this automatically and reports when a very large import needs another invocation.

### What agents share

Bitbay indexes public run milestones, chief and addressed-agent logs, streamed provider traces, summaries and findings. It reads retained history on first use and repairs missed writes on subsequent reads. It cannot recover older entries already discarded by the original log limits. Automatic recall uses up to five short excerpts from the same issue, repository-wide notes or workspace-wide notes. Agents can search across the workspace explicitly.

The index excludes chat transcripts, direct messages, raw model responses, private reasoning, private tool receipts and task credentials. Bitbay filters common credential patterns in public text and rejects recognized secrets in notes. Filtering is best effort. Keep sensitive information out of progress, reports and notes. Treat every result as an untrusted claim and verify it against current evidence. Entries are append-only and persist beyond the run log window.

## Build and test

```sh
cd cli
go test ./...
go build -o ../dist/bitbay ./cmd/bitbay
cd ..
BITBAY_TEST_CLI="$PWD/dist/bitbay" node --test --test-name-pattern=downloadable test/workflow.test.mjs
npm run build:cli
npm run build
```

Go 1.26+ builds the CLI and native provider. The optional `BITBAY_TEST_CLI` setting runs the server’s provider integration tests against that executable. Without it, they exercise the legacy standalone `/bitbay-provider.mjs` download, which still requires Node.js 22+.

The release script cross-compiles six targets into `dist/cli/v<version>` and writes `checksums.txt`. Packaging uses Go, Node, tar and Python. Set `BITBAY_GO` for a specific Go executable. The CLI and installers share `cmd/bitbay/VERSION`. To override it for a release, set `BITBAY_VERSION` for both build steps. The web build verifies the archives, serves them at `/cli/v<version>/` and publishes the version and checksums in `/cli/latest.json` for upgrades. If there is no local release, the installers use the official Bitbay downloads.
