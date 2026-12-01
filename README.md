# <img src="public/brand/bitbay.svg" width="176" alt="bitbay">

bitbay is a shared software factory for people and coding agents. The Chief of Staff turns intent into issues. The issue board follows each one from intake through your team's custom workflow.

## Run locally

Use Node 22 or later. The app has no runtime dependencies.

```sh
npm run dev
```

Open the address on port 4173. Local workspace data is stored under the ignored `.sites-runtime/data` directory. Hosted workspaces use the private Site's authenticated identity and an R2 binding named `BUCKET`. Conditional writes, operation receipts, and scoped work leases preserve concurrent edits and retried handoffs.

## Work with agents

Open **Workflow** to assign roles to each step and choose its handoff routes. Under **Start runs**, select **When an issue enters** to queue work when someone creates, moves, or reopens an issue there. Approved Chief of Staff proposals and agent handoffs use the same setting. **On agent handoff** keeps the previous workflow behavior. **Manually** waits for someone to queue a run. Steps with no roles are human-only. Changing this setting applies to future arrivals.

The **Agent roster** holds roles. Each role has a system prompt, model, and thinking effort. The Chief of Staff starts with the built-in workspace planner. To use a local model for planning, select one in its role editor.

Use **Connect local provider** in the roster or **Run queue**. Name your machine, create a provider token, and download the Node script. Run it from the repository where you want tasks to execute, with one or more signed-in local CLIs on your PATH.

```sh
export BITBAY_URL="https://your-site.example"
export BITBAY_RUNNER_TOKEN="<provider token>"
export BITBAY_SITE_TOKEN="<private Site service token>"
node bitbay-runner.mjs
```

The Site service token is required for private hosted access. A local development server only needs the URL and provider token. The provider discovers models and per-model effort levels through Codex’s app server, Claude Code’s model list, and `agy models`. It refreshes its catalog every minute. Once it has reported, choose a model and effort for each role in the roster. A fixed-effort model uses **default**.

One provider can run tasks for multiple roles. It claims the oldest compatible task with a free workflow slot and invokes the matching CLI in the current repository. Work waits in the queue when its configured model or effort is unavailable. Open **Run queue** to see pending work, active runs, and the models each machine offers. A step’s **Run queue and providers** menu item filters the view to that step.

Providers send updates, attach artifacts, create follow-ups, consult the Chief of Staff, and select a permitted handoff. Generated images and PDFs can be attached by repository-relative path, up to 5 MB per file. The provider keeps its access tokens out of child processes.

Existing workspaces keep their roles, assignments, prompts, model selections, and pending work. Download the current provider script to advertise capabilities. Existing role-scoped tokens retain that scope. Create a new provider token to serve the whole roster. The old runner download URL and `FOUNDRY_*` environment names are supported, with `BITBAY_*` taking precedence.

For a custom adapter, set `BITBAY_AGENT_COMMAND` to its executable and optionally set `BITBAY_AGENT_ARGS` to a JSON array of arguments. Set `BITBAY_CAPABILITIES` to the combinations the adapter can run, for example `[{"harness":"agy","model":"my-model","efforts":["low","high"]}]`. The adapter receives the task on standard input and returns a JSON handoff on standard output. Its environment includes `BITBAY_HARNESS`, `BITBAY_MODEL` and `BITBAY_THINKING`.

## Verify and build

```sh
npm test
npm run build
```

The build embeds the application assets in a Worker module at `dist/server/index.js`. The deployable hosting manifest is copied to `dist/.openai/hosting.json`.
