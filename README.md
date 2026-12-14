# <img src="public/brand/bitbay.svg" width="176" alt="Bitbay">

Bitbay is a shared engineering workspace for conversations, issues, coding agents and Git. An idea can start in a channel, turn into an issue, go through independent reviews and ship with a record of the exact commit, artifacts and human approval.

[Bitbay](https://bitbay.dchalloner.workers.dev/) · [Open the live issue board](https://relaydeck.dchalloner.workers.dev/app) · [Standalone Linux server](deploy/standalone/README.md) · [Self-host on Google Cloud](deploy/gcp/README.md)

## From a conversation to a release

1. In **#engineering**, ask `@chief` to turn an idea into a ticket. Each channel has its own chief of staff. The chief can inspect the workspace, create issues and dispatch agents within the requesting member’s permissions.
2. The **Issue board** controls delivery. The default **Design** step assigns the Design reviewer and Prototyper. Each attaches a set of HTML mockups to the issue’s **Work log**. Preview them inline or download a copy. For backend changes, the mockups illustrate the workflow or interface with example inputs and outputs.
3. After all designers finish, the **Build** agents receive the mockups and handoff notes. Each builder starts from the previous builder’s commit. The **Review** agents inspect the resulting candidate independently. Security, product design, QA and any additional assigned reviewers must all pass before an operator can approve the reviewed commit with `:lgtm:` in the thread or **LGTM and ship**.
4. The release agent promotes the approved commit and publishes its manifest and artifacts. With a deployment target configured, the agent deploys the candidate and the impact monitor records the target’s health and metrics. The built-in archive target measures availability, checksum and download activity.

Use **Sign up** for a private workspace with verified email, passkeys, invitations and role-based access. Workspaces use Bitbay Terminal by default. Under **Appearance**, workspace admins can switch to Atelier or Graphite and customize the name, accent and logo.

An owner or admin can ask the Chief of Staff in any workspace channel to design a theme from scratch. For example, try “@chief create a theme called Tidepool with sea glass colors, serif headings, compact cards and a fine grid. Save it for preview.” Open **Preview theme** in the reply to try it in **Appearance**. Choose **Save appearance** to apply it to everyone, or ask the Chief to apply it immediately.

Custom themes live in the workspace. The Chief can mix colors, built-in fonts, spacing, corners, shadows and background patterns without source access, CSS uploads or deployment. Bitbay checks text contrast before saving. The workspace logo, wordmark and accent override survive a theme switch. Select **Use theme color** to clear an accent override. Edits to the active theme take effect immediately. Ask for a new named variation to preview edits first. A workspace can save up to 24 custom themes. Switch away from a theme before asking the Chief to delete it.

When the chief creates an issue, it uses the board's label list. If the model suggests an unsupported label, the chief leaves the issue unlabeled and mentions the omission in the thread. Direct issue submissions and edits still enforce the board's label list.

### Archive, restore or delete a workspace

Open the workspace switcher in the sidebar. Owners can choose **Archive**, type the workspace name and confirm. Members lose access, pending invitations expire and Bitbay stops accepting new work for that workspace. Work already in progress may finish. If you archive your last workspace, you can still sign in to create or restore one.

Under **Archived**, owners can **Restore** the workspace with its members and contents, or choose **Delete** and type the name again to confirm. Restoring can resume integrations and queued work. Deletion permanently removes access in Bitbay. It does not purge stored files or backups. Published sites stay online after either action.

### Recover an earlier label failure

If the chief created a repository and then stopped with “Choose a valid label.”, check **Agent runs** and the issue board for a later attempt first. A Cloudflare operator can resume the saved issue step by sending a JSON message to the deployment's private work queue. Use the original workspace ID, chief job key, repository ID and the failed job's exact `completed` timestamp in milliseconds.

```json
{"tenant":"<workspace-id>","key":"chief-<message-id>","retryIssue":{"repo":"<repository-id>","failedAt":1797000000000}}
```

This only resumes a two-step plan that created the repository and then referenced it as `$repo`. The worker checks the original requester's current permissions and skips recovery if the message was deleted, the issue already exists or the repository already has a delivery or run. Ordinary queue redelivery leaves failed jobs closed.

## Try Orbit Studio

[Open the demo](https://bitbay.dchalloner.workers.dev/app) in a signed-out browser. Each browser gets its own workspace for 24 hours. Mission Control opens first in the demo. Private workspaces still open on the issue board.

- Open a **Mention** to see the highlighted message in its thread. Follow the issue or inspect a linked agent session. Opening a conversation marks its messages as read.
- Select **Start demo run** or post `@qa ENG-139 Check the keyboard shortcuts` in **#design**. Keep the demo open to watch the simulated review progress. Pause, steer or resume it in the session inspector. The agent posts a handoff and mentions you when it finishes.
- Under **Needs attention**, open the ENG-141 diff and merge its two files into the demo repository. Try the keyboard report in **#design → Files** and compare it with the prototyper’s session.

The example sessions and their usage figures are simulated. The demo review reads the issue, thread and run history without invoking a model or changing Git. The ordinary hosted chief and delivery workflows remain available when configured. A saved demo keeps its existing data until its session expires.

## Mission Control activity and usage

In **Agent runs**, open a session and choose **Copy link** to share it with another workspace member. Each row also opens in a new tab with the browser’s usual shortcut. The link opens that run’s inspector, including for Chief of Staff sessions. Workspace and conversation permissions still apply.

Mission Control shows queued and running sessions, their latest execution milestone, elapsed time, and repository/provider waits. The issue board and channel chief also show activity while work is happening. Running indicators stop when work finishes, pauses or fails; animations respect reduced-motion settings. Hosted steps notify connected clients as they execute, with polling as a fallback. Open a session as soon as it is queued to read the task prompt. Linked providers stream turn and tool activity, public agent updates and any reasoning summaries the harness makes available. Private reasoning, raw tool arguments and command output stay out of the activity feed. Upgrade to CLI 0.2.3 and restart the provider to enable these events. See [CLI hooks](cli/README.md#live-activity-and-hooks) for custom harnesses.

Open an issue’s **Work log** to see each agent’s status, summary, findings, files and commit links across revisions. Select an agent’s name for the full session. A revision reuses completed designs unless you choose to restart from the first design step. Moving the issue back to an earlier design or build step also requests a revision. Earlier files and decisions remain on the issue. Text, images and sandboxed HTML can be previewed in Bitbay. Download other formats from the same panel. Use the branch link to inspect the proposed changes and copy the branch-specific URL from the repository.

The task usage table and session inspector show model IDs, input/output tokens, cached input tokens and USD model costs. Hosted inference retains provider usage; the downloadable provider collects Codex turn usage, Claude result usage/cost and Ollama token counts. Download and restart an existing provider to enable the new reporting. Old tasks and unsupported reports show **Not reported**, not zero. Cumulative provider updates are deduplicated within each execution lease and new attempts add to the task total.

Costs supplied by a provider are reported costs. Where a verified Workers AI rate is available, token-based estimates are marked **≈**; the rate table and verification date live in `public/usage.js`. **+** denotes partial usage. Totals cover active tasks and tasks started or completed in the selected period, and display reporting coverage. Cost per reported task excludes tasks without cost reports. These are model usage costs, excluding infrastructure, subscriptions, free-tier allowances and account discounts.

## Bitbay CLI

Open **Providers** as an owner or admin for an automatic setup command. Choose your harness (initially Codex CLI) or select **Manual setup**. Automatic setup adds the machine when you run the command. To name it yourself in advance, use **Link provider**. Copy the single command for macOS, Linux or Windows into your terminal. It downloads and verifies the CLI, installs it, signs in and starts the provider. Leave the terminal open to accept work. The private command works once and expires in 10 minutes. To replace it, open the pending provider and choose **Create new setup command**.

The [Bitbay CLI page](https://bitbay.dchalloner.workers.dev/cli) and `bitbay setup` show the same installer without a private code. It reuses a saved login for that origin or prompts for a setup code. At the prompt, use **Already at the login prompt? → Copy setup code** in the linking dialog.

Use `bitbay mission --watch` to follow tasks and usage. Agents use `--json --no-input` and receive short-lived task credentials for workspace repositories and artifact uploads and downloads.

## Shared agent memory

Each workspace has its own SQLite FTS5 index. Hosted agents and linked workers see up to five relevant notes, findings and summaries when starting work. The channel chief can search earlier sessions, inspect a source or save a note on request. Memory is historical context. It cannot grant permissions or replace the evidence and approval needed to ship.

In **Agent runs**, enter keywords in **Search shared memory** and press Enter. Filter by repository or entry type to narrow the top 100 matches. Select **Read full entry** for a longer excerpt or **Open run** to inspect its source. **Back to runs** clears the search. All workspace members, including viewers, can search.

```sh
bitbay memory contribute "Run the migration twice to check idempotency." --repo console-web
bitbay memory query "migration idempotency" --repo console-web --json
bitbay memory checkout ENTRY_ID
bitbay memory checkout --issue ENG-142 --output investigation.sqlite
```

Update the CLI and restart the provider to pick up the new tools. The [memory command and API guide](cli/README.md#shared-agent-memory) covers filters, offline queries, retries and what gets shared.

## Agent templates

Open **Agent templates** and search by name or chat handle. Workspace admins can edit any agent or duplicate one for a new specialty. Renaming an agent keeps its chat handle and Slack mapping. Older workspaces gain missing templates automatically and keep their existing names, prompts, providers, skills and revisions.

| Chat handle | Default agent | Responsibility |
|---|---|---|
| `@chief` | Chief of Staff | Coordinate work in the channel |
| `@developer` | Developer | Build a delivery candidate unless you select another builder |
| `@security` | Security engineer | Review the candidate for security risks |
| `@design` | Product design reviewer | Review the candidate for usability and accessibility |
| `@qa` | QA reviewer | Review correctness and acceptance evidence |
| `@release` | Release engineer | Report readiness, publish approved changes and monitor impact |
| `@template-engineer` | Software engineer | Implement a separately assigned task |
| `@template-design` | Design reviewer | Provide a separate design consultation |
| `@template-prototyper` | Prototyper | Build and validate a prototype |

An admin can ask `@chief` to change templates, edit the workflow, update the workspace appearance or invite a member using their name, email and role. For example, ask “Move all templates to Codex CLI using MODEL with high thinking effort.” Replace MODEL with a model advertised by your machine. The Chief checks the requester's current permissions and validates the entire selection before applying a batch. A change to the Chief's own template takes effect on the next request.

Choose a harness and a linked provider to see its models and thinking efforts. **Any compatible machine** combines the available choices. A single machine must support the selected model, effort and MCP servers together. **Provider default** lets the provider choose. If a saved selection becomes unavailable, choose a replacement before saving. Entries marked **Provider** in chat address linked machines directly. Manage them in **Providers**.

In **Issue board → Workflow**, set the order, work type and agents for each step. Automatic work starts at the first non-backlog step. New issues use this option by default in the board’s **New issue** dialog. Clear **Start agent delivery** for a manual ticket. A delivery waits in its first step until a project repository is available. Assign implementation templates to build steps and place review steps after the build. Any required specialists without an explicit review assignment appear in the last review step.

Untouched starter templates can run hosted when their local harness is unlinked. The default Software engineer can also use an available linked builder. Edited templates retain their selected runtime. For local design, chat answers and automatic reviews, use a trusted protocol 5 provider. It receives the prompt, skills and relevant context or candidate evidence without a task credential. Each review must still pass independently.

The Release engineer’s prompt guides chat and consultations. Add monitoring rules such as “Take 5 samples” or “Alert if errors > 0” to the prompt. Each approved release retains its settings through deployment and monitoring. Publishing requires all three reviews and human approval, and the repository controls the deployment destination.

To run the Chief of Staff locally, open **Chief of Staff → Edit template**, select a harness and a trusted machine, then save. Download and restart the latest provider (protocol 5) first. The machine receives the channel request, relevant history, workspace context, prompt and pinned skills. It proposes actions without receiving a Git credential. Bitbay validates the plan, checks the requester's current permissions and replies in the original thread. Each planning turn waits up to ten minutes for the linked provider. Bitbay never falls back to hosted inference for a local chief. Built-in commands such as `/brief` still run directly.

The six dedicated channel roles start with **Hosted**. The template editor keeps existing hosted settings until you switch to a local harness. New templates and copies of hosted templates prefer a connected local provider. Open **Providers** to link a machine.

Under **Your account**, change your username across workspaces. Your sign-in email stays the same. Leaving the username blank at signup uses the part of your email before `@`.

Workspaces upgraded from the previous Bitbay recover their saved role names, prompts, harnesses and pinned model settings. Previously automatic selections follow the paired provider’s defaults. Additional custom roles start as consultations. A previously local chief is also available as a worker template.

Open **Agent templates → Skills repository** to browse the workspace's editable Git library of 20 skills. Each folder contains a standalone Bitbay guide (`SKILL.md`) with a link to the pinned source project. Seventeen folders also include the unmodified source instructions (`UPSTREAM.md`) and license. Vercel React Best Practices, Game Playtest and Remotion Best Practices use links only for their upstream references. Bitbay loads only the selected Markdown. Install any required tools separately on the provider.

| Starter templates with default skills | Enabled guides | Use |
|---|---|---|
| Chief of Staff | [To Spec and To Tickets](https://github.com/mattpocock/skills) | Draft specs and sequence work on request |
| Software engineer | [Verify Local](https://github.com/s1liconcow/verify-local), [Systematic Debugging and Verification Before Completion](https://github.com/obra/superpowers) | Reproduce bugs, test recovery and report evidence |
| Design reviewer | [Impeccable](https://impeccable.style/), [Accessibility](https://github.com/addyosmani/web-quality-skills) | Interface design and WCAG 2.2 checks |
| Prototyper | [Pixelcore](https://github.com/xikhar/pixelcore), [Webapp Testing](https://github.com/anthropics/skills/tree/main/skills/webapp-testing) | Pixel art games and browser interaction tests |

Other options include Grill Me, Handoff, Code Review, Vercel React Best Practices, Supabase Postgres Best Practices, Cloudflare Workers Best Practices, Property-Based Testing, Game Feel, Game Playtest, Dogfood and Remotion Best Practices.

In **Edit template → Git skills**, search by name, author or tool, or filter by category or enabled status. Follow the author link to inspect the source. Check or uncheck guides and save. Disabling a skill preserves its commit for later use. Choose **Use latest** on a changed guide to pin just that file from the library's `main` branch when you save. Queued sessions retain their original template revision and pins.

The defaults above apply to new rosters. Existing templates keep their selections, including empty ones. On first use, older libraries receive the new folders in a Git commit. Bitbay skips occupied names, preserves local edits and leaves previously removed guides alone. If a project already uses the name `skills`, Bitbay gives the library a unique name. Automatic delivery waits for a project repository.

The catalog works offline. To refresh a bundled reference during Bitbay development, update the pinned revision in [the catalog](public/skills.js), run `node scripts/snapshot-skills.mjs` and review the source, license and corresponding [Bitbay guide](server/skill-guides.js) together.

For a custom skill, commit a UTF-8 `SKILL.md` to any workspace repository, for example `playbooks/keyboard-review/SKILL.md`. Choose **Add Git skill**, select the repository and path, and enter `main` or a full commit SHA. Set the revision to `main` again to adopt a later edit. A template can enable up to six unique skills, at most 16 KiB each and 32 KiB combined.

The board’s assignments also serve as suggestions for manual delegation. Ask the chief, for example, “@chief Have the design reviewer and prototyper assess ENG-142 in console-web.” You can also use `/delegate ENG-142 console-web design,prototyper` or `/delegate ENG-142 console-web stage` in a channel. Append `--` and an assignment to give the agents more context. The chief posts links to the separate sessions, and each agent replies in that thread. From an issue, **Delegate work** lets you override the stage suggestions. You can address a template directly, for example `@template-design ENG-142 console-web review keyboard navigation`. Mention it again in the same thread to steer an active session. Slack integrations can map template handles to bot users or user groups.

Consultations return findings. Implementation templates produce reviewable Git branches. To use a template for the primary build, choose it under **Start agent delivery → Builder template**. This changes the builder for the issue and keeps the other board steps and human approval in place. Open any templated session to inspect its configuration and send steering instructions.

## Bring your own API key

The Bitbay CLI includes its provider and runs without Node.js. Install Git and configure the harness you want to use. Sign in to Codex CLI, Claude Code or Antigravity, or run Ollama on loopback with `OLLAMA_MODEL` set to an installed model. Model credentials stay with the selected harness on that machine. Bitbay exchanges the setup code for a separate, revocable provider credential and saves it locally. For unattended operation you can supply `BITBAY_TOKEN` through the machine’s secret store.

The provider polls outbound, clones the assigned repository and pushes to an attempt-specific branch. Screenshots, reports and binaries placed in `.bitbay/artifacts/` appear in the session and approved release. Existing providers can continue to use the original endpoint and environment variables.

Each linked provider runs up to four sessions at once by default. To choose a different limit, restart with `bitbay provider start --concurrency 8`. Open **Providers** and select your machine to see its running sessions. Each checkout has its own branch and task credential. Planning turns, reviews and builds share the limit.

Starting in CLI 0.2.6, run `bitbay upgrade` to install the latest version and restart the provider when its sessions finish. For earlier versions, rerun the [installer](https://bitbay.dchalloner.workers.dev/cli) once. Both methods reuse your saved login. See [CLI upgrades](cli/README.md#upgrade) for release checks and self-hosting.

| Optional provider setting | Contract |
|---|---|
| `BITBAY_PROVIDER_CONCURRENCY` | Maximum simultaneous sessions on this provider, from 1 to 256. Defaults to 4. The CLI flag takes precedence. |
| `BITBAY_MCP_CONFIG` | Path to a local JSON file defining named MCP servers for Claude Code or Codex CLI. The machine advertises the aliases. |
| `BITBAY_CAPABILITIES` | Optional JSON array overriding native model discovery, e.g. `[{"harness":"Ollama","model":"qwen3:8b","efforts":["default"]}]`. Declare only model and effort combinations supported by this installation. |
| `BITBAY_CHECK_COMMAND` | Absolute path to an executable. Reads the checkout, repository, issue and commit as JSON on stdin. Writes a result with `passed` and `summary`, or `{"skip":true}`. |
| `BITBAY_SHIP_COMMAND` | Receives the release, commit, checkout, archive and an idempotency key. Returns a deployment ID, URL and summary. |
| `BITBAY_IMPACT_COMMAND` | Receives the deployed release and returns health, measurements and a summary. |

The provider discovers its installed harness’s models and supported effort levels. Ollama discovers installed models on loopback and advertises the default effort. Configure a supported effort explicitly in `BITBAY_CAPABILITIES` to expose it. Sessions with pinned settings wait for a matching provider.

For MCP tools, set `BITBAY_MCP_CONFIG` to a machine-local file with entries such as the following, and select `design-kit` under **MCP servers** in the template. Install the server on that machine first. Both native adapters support stdio and HTTP servers. Keep credentials in the local file or the provider’s environment. Bitbay stores server aliases in the workspace.

```json
{
  "mcpServers": {
    "design-kit": {
      "type": "stdio",
      "command": "/opt/design-tools/bin/design-mcp",
      "args": ["--stdio"]
    }
  }
}
```

## GitHub

In a private workspace, an owner or admin can open **Integrations → Connect GitHub**. Enter `owner/repository` or the GitHub.com HTTPS URL. Leave the branch blank to use GitHub’s default branch, with `main` as the fallback for an empty repository.

- **Import repository** brings that branch and its history into a new Bitbay repository on `main`. All workspace members can read it.
- **Link repository** connects an existing Bitbay branch without transferring commits. To publish a project for the first time, create an empty repository on GitHub or choose a new GitHub branch.
- Open **Sync with GitHub** on the linked branch to **Pull from GitHub** or **Push to GitHub**. Confirm the commit and destination before pushing. **Disconnect** removes the connection and its stored credential while keeping both repositories.

For private repositories and pushes, select **Authorize GitHub**. Approve access in GitHub, then return to Bitbay to finish linking. Public repositories can also be read anonymously. Bitbay verifies the authorization with GitHub MCP and uses the approved credential to sync Git objects. Workspace admins can reauthorize the connection.

For a self-hosted deployment you can configure an OAuth App with callback `<origin>/oauth/github/callback`, set `GITHUB_CLIENT_ID` and store `GITHUB_CLIENT_SECRET` as a server secret. Without a shared OAuth App, GitHub prompts each connecting admin to create and install a private GitHub App on first use. Select the repositories that Bitbay may access during installation.

Sync is manual and fast-forward only. If both sides changed, merge them with a Git client, push the merge to one side and sync again. Each link covers one branch pair. Other branches, tags, Git LFS data and submodule repositories stay separate. A Bitbay review branch under `runs/` can be pushed to the matching branch on GitHub. Pulling into a review branch is disabled to preserve the candidate under review. Bitbay supports up to 1,200 Git objects and 16 MiB of expanded history per branch, with an 8 MiB limit per GitHub pack and per object.

## Deploy through MCP or SSH

A workspace admin can link a **Release runner** under **Providers** and select one of its destinations in **Repositories → Release target**. Use a deployment-capable MCP server for AWS, Google Cloud, Microsoft Azure, Vercel, Cloudflare, Fly.io or another platform, or use OpenSSH directly. Tool names and inputs are configured on the runner. The optional runner uses Node.js 22+ and operates independently of the model providers.

Ask `@release` about the plan or status. The review message and issue show the destination and traffic steps before approval. The runner checks the reviewed ZIP, gates promotion on version-specific health checks and can verify rollback after an unhealthy traffic shift. The existing impact monitor continues after deployment.

See the [setup guide, tool mappings and SSH example](cli/rollout/release-targets.md). The hosted Cloudflare path below works without a runner.

## Launch a site or app with Cloudflare MCP

1. In a private workspace, open **Integrations → Connect Cloudflare MCP** as an admin or owner. Select **Authorize Cloudflare** and approve access in Cloudflare. Choose an authorized account and connect it. Set up a workers.dev subdomain in Cloudflare first.
2. Choose a project in the connection details or open **Repositories → Release target → Cloudflare MCP · Workers**. The default runtime is **Static site**. Set the public folder to a committed, browser-ready site containing `index.html`, for example `public` or `dist`. For server code, choose **Bitbay app · Worker + WebAssembly** as described below. Build framework apps before committing the output. Bitbay runs no repository build command.
3. An operator can inspect the destination and expand the public file list in the issue. **Approve and launch** or a valid LGTM in the delivery thread publishes the approved commit to a stable, public `workers.dev` address for that workspace and repository. To publish the latest approved archive after connecting, open its issue and choose **Launch on Cloudflare**.
4. Use **Open site** or **Copy link** on the release. The ZIP stays available. The impact monitor checks the public homepage and records HTTP status and latency. If deployment fails, correct the target or credentials and choose **Retry launch** on the issue.

The public folder supports up to 2 MiB of static web files in one MCP request, including HTML, CSS, JavaScript, JSON, WebAssembly, images, media and fonts. Keep secrets and private data outside it. Bitbay skips dotfiles, dependency directories, symlinks, source maps and common package and credential files. For a root-level site, use `.` and put nested assets in `assets`, `static`, `images`, `fonts`, `css`, `js`, `media`, `audio` or `img`. Root-level JSON is limited to `manifest.json`. A dedicated public folder is safest.

Bitbay sends fixed deployment operations to [Cloudflare’s MCP server](https://mcp.cloudflare.com/mcp) from the backend. It keeps the token out of models and linked providers. No local MCP configuration is needed. Disconnecting clears repository targets and removes the stored credential. Previously published sites remain online until disabled in Cloudflare.

### Use SQLite, object storage and WebAssembly in a Bitbay app

1. An admin selects **Bitbay app · Worker + WebAssembly** and enables the storage the app needs. If a choice is unavailable, use **Reauthorize Cloudflare for storage**. D1 and R2 each require their own optional account write permission. Enable R2 in Cloudflare before using it.
2. Commit a bundled ES module at `.bitbay/worker.js`. Leave the public folder blank for an API-only app, or include a site. Cloudflare serves matching public assets first and sends other requests to the Worker. An API-only Worker should respond to `HEAD /` with a 2xx status for the impact monitor.
3. Review the server modules, public files and enabled storage before approving. Approval deploys the Worker to the repository’s public address. Treat incoming requests as unauthenticated. Implement access checks in the Worker before exposing private data or accepting writes.

Bitbay supplies the server-only module `./bitbay.js` at launch. Import it from `.bitbay/worker.js` without adding a copy to Git. Its exports use Cloudflare’s native APIs.

| Export | Available in the app Worker |
| --- | --- |
| `sqlite` | The selected [D1 SQLite database](https://developers.cloudflare.com/d1/worker-api/d1-database/) (`env.DB`), including `prepare`, `bind` on statements and `batch`. |
| `objects` | The selected private [R2 bucket](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) (`env.BUCKET`), including `put`, `get`, `list` and `delete`. |
| `wasm` | [WebAssembly](https://developers.cloudflare.com/workers/runtime-apis/webassembly/javascript/). Import a sibling `.wasm` binary as a compiled module and instantiate it in the Worker. |

This example uses both storage options and a compiled `.bitbay/answer.wasm` that exports an `answer()` function. It looks up an optional R2 object named `greeting.txt`.

```js
import { sqlite, objects, wasm } from "./bitbay.js";
import module from "./answer.wasm";

export default {
  async fetch(request) {
    if (request.method === "HEAD" && new URL(request.url).pathname === "/")
      return new Response(null, { status: 204 });
    if (new URL(request.url).pathname !== "/api/answer")
      return new Response(null, { status: 404 });
    const { exports } = await wasm.instantiate(module);
    const row = await sqlite.prepare("SELECT ? AS answer").bind(exports.answer()).first();
    const greeting = await objects.get("greeting.txt");
    return Response.json({ ...row, greeting: greeting ? await greeting.text() : "Hello" });
  },
};
```

The Worker entry point, sibling Wasm binaries and public assets share the 2 MiB limit. Use simple filenames such as `answer.wasm` with letters, digits, dots, hyphens or underscores, starting with a letter or digit. The server modules stay out of the public asset list. Static sites never execute files from `.bitbay/`.

On first launch Bitbay creates the selected resources in the connected account under a unique name shown in the release settings. Each repository has its own storage, separate from Bitbay’s Git, workspace and mailbox data. Disabled storage exports are `undefined`. Removing a binding takes effect on the next launch. Changing the target or disconnecting leaves the data in Cloudflare, where usage and storage charges may continue.

## Email

In a private Cloudflare workspace, open **Integrations → Connect email**. Review the assigned address and select **Connect mailbox**. Owners and admins share the **Email** inbox, read status and sent history. Use **Copy** to share the incoming address, **Compose** for a new message or **Reply** to respond. Bitbay shows the destination before sending, including a different Reply-To address when supplied.

Messages use the installation’s verified sender and direct replies to your workspace address. **Sent** means the provider accepted the message. If a send is unconfirmed, check with the recipient before composing another copy. **Disconnect** stops new mail. Reconnecting the same address restores its history.

Bitbay keeps email in a separate table in the workspace’s SQLite database. Incoming mail cannot run commands or enter shared agent memory. The mailbox displays plain text, converts HTML when needed and omits attachments. Incoming messages can be up to 2 MiB, with the first 32,000 characters retained. Each outgoing email has one recipient and up to 32,000 characters. Each mailbox allows 10 sends per minute and 100 per day, subject to provider limits.

### Configure Email Routing on Cloudflare

1. Enable [Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/) for the sending domain and [Email Routing](https://developers.cloudflare.com/email-service/get-started/route-emails/) on the receiving domain. Keep the sign-in sender separate.
2. Set `BITBAY_MAIL_SENDER` and `BITBAY_MAILBOXES` in the deployment environment for each build and deploy. The second value is a JSON object mapping trusted workspace IDs from the app URL to unique incoming addresses. For example, a single-workspace installation could use the settings below.

   ```sh
   export BITBAY_MAIL_SENDER=workspace@notify.example.com
   export BITBAY_MAILBOXES='{"original":"inbox@example.com"}'
   ```

3. Deploy the Worker. Under **Email Routing → Routing rules**, add each exact incoming address with **Send to a Worker** and select the Bitbay Worker. Keep unrelated routes intact. Connect the mailbox in the workspace before directing mail to it.

Only assigned workspaces can connect. A new signup has no access to the installation’s sender. The local server simulates outbound delivery in `.last-email.json`. The Cloud Run adapter supports account email only.

## Slack and Linear

**Chat.** Type `:` in a channel, direct message, reply or edit to find emoji. Use ↑ and ↓ to choose, Enter or Tab to insert, and Escape to dismiss. The smile button opens a searchable picker. The ordinary ✅ check mark is separate from Bitbay’s `:lgtm:` approval. Type `@` for people and agents, `#` for channels or `/` at the start of a channel message for chief commands. Shift+Enter adds a line. Up Arrow in an empty composer edits your last message.

**Search.** Ctrl/⌘+K opens workspace search. Combine words and filters such as `in:#engineering from:me has:file`. Search inside a conversation with its magnifying glass. Click a channel name or issue ID in a message to follow the link.

**Issues.** Press C to create an issue and Ctrl/⌘+Enter to submit it. Press F to filter or ? for all board shortcuts. Navigate with J/K or the arrow keys and open an issue with Enter. On a focused issue, use S for status, P for priority, A for assignee, I to assign yourself and L for label. In **Display**, choose how to group issues. Dragging across groups updates the corresponding property. The usual delivery approval rules still apply.

Chat, threads, mentions, attachments, reactions and the issue board share the same workspace. To connect external services, open **Integrations** in a private workspace. Slack supports signed events, linked channels and native mentions. Linear’s signed issue webhooks update linked work. Each integration has its own tenant-scoped URL. Keep the signing and API credentials private.

## Where data lives

By default, R2 stores tenant-scoped Git objects and refs, workspace and issue state, attachments, artifacts and release archives. The bucket also stores the account and membership records that gate access to those objects. Conditional writes protect concurrent changes. Credentials for Cloudflare MCP, GitHub, Slack and Linear are encrypted with the installation’s auth secret. The workspace Durable Object delivers live updates and stores shared agent memory in SQLite. Cloudflare Queues dispatch background work.

**[ObjGit on R2](deploy/objgit/README.md)** can store Git history in packs in a separate private R2 bucket. Bitbay keeps the same clone URLs and access checks. Existing commits migrate on demand, and branch updates stay in the workspace transaction with approvals. Enable it for one workspace or the whole installation. No Tigris account is required.

The GCP deployment also uses R2 for Git. Its append proxy acknowledges streamed provider logs on a separately mounted Persistent Disk and archives them to a dedicated R2 prefix. In full mode, celld hosts live rooms on a private VM using a dedicated GCS bucket. The web app and task worker run on Cloud Run. [Storage and deployment details](deploy/gcp/README.md)

## Run locally

Use Node.js 22.13 or newer for built-in SQLite support. The development server stores one database per workspace under the data directory’s `memory/` folder.

```sh
npm ci
npm run build
npm run dev
```

Open [the landing page](http://127.0.0.1:3000/) or [the issue board](http://127.0.0.1:3000/app). The development server uses `.local/` for workspace data and its generated auth secret. Use `BITBAY_DATA` to select a different directory. Local verification emails are written to `.last-email.json` in that directory.

```sh
npm test
npm run test:collaboration
npm ci --prefix deploy/gcp/runtime
node --test deploy/gcp/tests/*.test.mjs
```

The collaboration browser tests start a temporary demo workspace on a free local port. Set `CHROMIUM` to your Chromium executable if it is outside `/usr/bin/chromium`.

## Host Bitbay

**Standalone Linux server.** Run `npm ci && npm run build:standalone` to build `dist/bitbay-server` with the UI, CLI downloads, Git server, Node and workerd included. Use a private S3-compatible bucket with local SSD writeback and optional three-voter Raft. For an offline trial, run `dist/bitbay-server -local .bitbay/objects -data .bitbay/ssd`. [Build, deploy and recover Bitbay](deploy/standalone/README.md)

**Cloudflare.** Configure the Worker, private R2 bucket, email sender, Durable Object, queue and canonical HTTPS origin in `cloudflare.config.ts`. Use a verified sender. Keep the original installation’s auth secret when upgrading. A new installation needs a random `BITBAY_AUTH_SECRET` of at least 32 bytes in the private secrets file. The application also uses Workers AI and Browser Run for hosted agents and screenshot reviews.

```sh
npm ci
npm run build
npx cf auth login
npx cf build
npx cf deploy --secrets-file /secure/path/bitbay.env
```

To serve your own CLI archives, run `npm run build:cli` before `npm run build`. The combined `npm run deploy` command includes both steps. This requires Go 1.26+, tar and Python. Node-only builds fetch CLI binaries from the official Bitbay host and keep login on your own workspace.

For a direct Workers API version upload that preserves an existing asset set with `keep_assets`, use `BITBAY_EMBED_UI=1 npm run build` to include the landing page and workspace HTML, JavaScript and CSS, the shared agent and branding scripts, and account and CLI HTML in `dist/worker.mjs`. This requires worker-first asset routing. Use a full asset deployment when other public files change.

**Google Cloud.** Terraform and cloud-init support a standalone append-proxy pilot for an existing Cloudflare workspace, or a full deployment with Cloud Run, Cloud Tasks, Vertex AI, celld and R2. The guide covers image publication, secrets, rollout, restart recovery and the single-zone availability tradeoff. [Deploy on GCP](deploy/gcp/README.md)
