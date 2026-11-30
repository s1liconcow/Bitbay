# <img src="public/brand/bitbay.svg" width="176" alt="bitbay">

bitbay is a shared software factory for people and coding agents. The Chief of Staff turns intent into issues. The issue board follows each one from intake through your team's custom workflow.

## Run locally

Use Node 22 or later. The app has no runtime dependencies.

```sh
npm run dev
```

Open the address on port 4173. Local workspace data is stored under the ignored `.sites-runtime/data` directory. Hosted workspaces use the private Site's authenticated identity and an R2 binding named `BUCKET`. Conditional writes, operation receipts, and scoped work leases preserve concurrent edits and retried handoffs.

## Work with agents

Open **Workflow** to add steps, assign agent slots, and choose handoff routes. A step with zero slots is human-only. Issues can move directly between steps, or an agent can hand an issue to one of the step's configured destinations. An automated handoff queues the next agent and pauses in a human-only step.

The built-in Chief of Staff plans issues and summarizes the board immediately. Approve or edit its drafts before adding them to the project. For model-backed planning, edit its profile in **Agent roster**, choose a provider, and pair a runner.

Use **Connect runner** in the roster to generate a scoped token and download the Node bridge. Run the bridge in the repository the profile should work on. It uses your authenticated Codex or Claude CLI. For Antigravity or a custom adapter, set `BITBAY_AGENT_COMMAND` to an executable that reads a request from standard input and writes a JSON handoff to standard output. Optional `BITBAY_AGENT_ARGS` is a JSON array of argument strings.

```sh
export BITBAY_URL="https://your-site.example"
export BITBAY_RUNNER_TOKEN="<token from the profile>"
export BITBAY_SITE_TOKEN="<private Site service token>"
node bitbay-runner.mjs
```

Existing runner downloads and `FOUNDRY_*` environment variables are still supported. `BITBAY_*` values take precedence.

The service token is required for private hosted access. A runner may claim work only for its paired profile. Agent commands receive the configured model, thinking level, and prompt. They can post updates, attach artifacts, create follow-ups, consult the Chief of Staff, and select a permitted handoff. Generated mockups and PDFs can be attached by repository-relative path, up to 5 MB per file. The bridge keeps its access tokens out of child processes. Source edits happen in the paired runner's working directory.

## Verify and build

```sh
npm test
npm run build
```

The build embeds the application assets in a Worker module at `dist/server/index.js`. The deployable hosting manifest is copied to `dist/.openai/hosting.json`.
