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

In **Agent roster**, create or edit a role. Choose **Codex**, **Claude Code**, or **Antigravity (agy)**, select a model and its thinking effort, and enter the system prompt. You can save a role before pairing a provider. The Chief of Staff also offers the built-in workspace planner.

In **Connect local provider**, name your machine and choose **Create provider token**. Download the script into the repository where you want tasks to run. Use **Copy setup command** and paste it into a shell in that directory. The command includes the Site URL and your new provider token. For the private Site owner it also includes the existing Site service token. The command is available in the pairing dialog until you close it. Local development needs only the URL and provider token.

For a private deployment, configure the hosted runtime secrets `BITBAY_SITE_TOKEN` and `BITBAY_PAIRING_OWNER_EMAIL` with the Site's service token and the owner's verified sign-in email. A one-time pairing response supplies the populated command to that owner.

The picker starts with the published model and effort combinations for each CLI. Signed-in local CLIs report what your account can use through Codex’s app server, Claude Code’s model picker, and `agy models`. Their reports add account-specific models and refine the efforts for models they offer. Online providers take precedence over older reports. A fixed-effort model uses **default**. Sources are the [Codex model catalog](https://github.com/openai/codex/blob/main/codex-rs/models-manager/models.json), [Claude Code model configuration](https://code.claude.com/docs/en/model-config), and [Antigravity CLI model list](https://antigravity.google/docs/cli/headless/).

One provider can run tasks for multiple roles. It claims the oldest compatible task with a free workflow slot and invokes the matching CLI in the current repository. Work waits in the queue until a provider reports the exact harness, model, and effort. Open **Run queue** to see pending work, active runs, and the models each machine offers. A step’s **Run queue and providers** menu item filters the view to that step.

Providers send updates, attach artifacts, create follow-ups, consult the Chief of Staff, and select a permitted handoff. Generated images and PDFs can be attached by repository-relative path, up to 5 MB per file. The provider keeps its access tokens out of child processes.

Existing workspaces keep their roles, assignments, prompts, model selections, and pending work. Download the current provider script to advertise capabilities. Existing role-scoped tokens retain that scope. Create a new provider token to serve the whole roster. The old runner download URL and `FOUNDRY_*` environment names are supported, with `BITBAY_*` taking precedence.

For a custom adapter, set `BITBAY_AGENT_COMMAND` to its executable and optionally set `BITBAY_AGENT_ARGS` to a JSON array of arguments. Set `BITBAY_CAPABILITIES` to the combinations the adapter can run, for example `[{"harness":"agy","model":"my-model","efforts":["low","high"]}]`. The adapter receives the task on standard input and returns a JSON handoff on standard output. Its environment includes `BITBAY_HARNESS`, `BITBAY_MODEL` and `BITBAY_THINKING`.

## Verify and build

```sh
npm test
npm run build
```

The build embeds the application assets in a Worker module at `dist/server/index.js`. The deployable hosting manifest is copied to `dist/.openai/hosting.json`.
