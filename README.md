# <img src="public/brand/bitbay.svg" width="176" alt="bitbay">

bitbay is a shared software factory for people and coding agents. The Chief of Staff turns intent into issues. The issue board follows each one from intake through your team's custom workflow.

## Run locally

Use Node.js 22 LTS or newer.

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:4173. Development mode uses `.bitbay/data` on disk and picks up an existing `.sites-runtime/data` directory if present. Set `BITBAY_DATA_DIR` to use a different local directory.

To exercise passkeys locally, set the owner, auth secret, and SMTP settings below, then run `npm run dev -- --auth` and open `http://localhost:4173`. Use a local test mailbox and a separate `BITBAY_DATA_DIR`.

## Host bitbay

Run bitbay on any Node.js or container host that can reach a private S3-compatible bucket. The bucket can be with a separate provider. Its API must support strongly consistent reads and conditional `PutObject` with both `If-None-Match: *` and `If-Match`. bitbay uses those conditions to preserve concurrent edits and retried handoffs across server instances.

1. Create the bucket. Give the app `GetObject`, `PutObject` and `DeleteObject` access to its keys. On AWS S3, also grant `ListBucket` on the bucket so a missing key returns a 404.
2. Set the following in your host's environment. On a VM, save them in a private `.env` file.

   ```dotenv
   BITBAY_ORIGIN=https://bitbay.example.com
   BITBAY_OWNER='{"email":"ada@example.com","name":"Ada Torres","id":"user-ada"}'
   BITBAY_AUTH_SECRET=REPLACE_WITH_AT_LEAST_32_RANDOM_BYTES
   BITBAY_EMAIL_FROM=access@example.com
   BITBAY_SMTP_URL=smtps://USER:PASSWORD@smtp.example.com:465
   BITBAY_S3_BUCKET=bitbay-workspace
   AWS_REGION=us-east-1
   ```

   Generate the auth secret with `openssl rand -hex 32`. The initial owner's email must receive verification codes. The optional `id` links their account to an existing board identity. Bitbay creates the owner once and stores subsequent membership changes in the workspace bucket. Use a verified SMTP sender and percent-encode special characters in SMTP credentials.

   The AWS SDK can use a workload role or the standard `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` variables. Set `AWS_SESSION_TOKEN` for temporary credentials. Use these same variables for access keys from other providers.

   Leave `BITBAY_S3_ENDPOINT` unset for AWS S3. For a compatible service, set it to the provider's S3 API endpoint and use the provider's signing region. Custom endpoints default to path-style requests. Set `BITBAY_S3_PATH_STYLE=false` if yours requires virtual-host addressing. Set `BITBAY_S3_PREFIX` to reserve a namespace in a shared bucket.

   For Cloudflare R2, use `https://<account-id>.r2.cloudflarestorage.com` and `AWS_REGION=auto`. [R2 S3 API documentation](https://developers.cloudflare.com/r2/api/s3/api/)
3. Start the Node service. On a managed host, use `npm ci --omit=dev` to install and `npm start` to run it. The app listens on `0.0.0.0` and uses the host's `PORT` when supplied, or `4173`. On a VM running its own reverse proxy, bind to loopback.

   ```sh
   npm ci --omit=dev
   HOST=127.0.0.1 node --env-file=.env src/serve.js
   ```

   For Docker on a VM, keep the container's default listening address and publish its port on loopback.

   ```sh
   docker build -t bitbay .
   docker run -d --restart unless-stopped --name bitbay \
     --env-file .env -p 127.0.0.1:4173:4173 bitbay
   ```

4. Route HTTPS for `BITBAY_ORIGIN` to the app port. Forward the `Authorization` header for provider requests. If your VM runs Caddy, point DNS at the VM and use this configuration.

   ```caddyfile
   bitbay.example.com {
     reverse_proxy 127.0.0.1:4173
   }
   ```

5. Open `/login`, choose **Set up a passkey or recover access**, verify the owner's email address, and create a passkey. Open **Members and access** from the board to invite teammates.

If you already operate S3 Append Proxy, you can set `BITBAY_S3_ENDPOINT` to its native S3 listener. Use the gateway's client credentials and keep reads in live-validation mode with a zero cache TTL. The upstream bucket still supplies the write conditions. [S3 Append Proxy gateway setup](https://github.com/s1liconcow/s3-append-proxy/blob/main/docs/s3-api.md)

### Deploy on Cloudflare Workers and R2

The `bitbay` Worker serves the UI and API and stores the workspace, accounts, and artifacts in a private `bitbay-production` R2 bucket. Set the bucket, canonical HTTPS origin, and sender for your account in `cloudflare.config.ts`. The deployed origin is `https://bitbay.dchalloner.workers.dev`. The `EMAIL` binding is restricted to the configured Cloudflare Email Sending address. Enable sending for its domain and verify the required DNS records before the first deploy.

```sh
npm ci
npx cf build
npx cf deploy --secrets-file .env.cloudflare
```

Sign in with `npx cf auth login` before deploying. Put `BITBAY_OWNER` and `BITBAY_AUTH_SECRET` in the private `.env.cloudflare` file using the same format shown above. Cloudflare stores them as Worker secrets. Open `/login` to enroll the first owner. [Cloudflare CLI deployment reference](https://developers.cloudflare.com/cf/projects/)

### Sign in and manage access

Choose **Sign up** to verify your email and register a passkey. Name your private workspace, then take the short tour of the board, Chief of Staff, agent roster and run queue. Each new workspace starts with one **Demo project**. You can replay the tour from the workspace menu.

Choose **Share → Members and invitations** to invite a teammate. An invitation opens the workspace that issued it. Someone who already has a verified account can accept with their existing session. Use **Switch workspace** in the workspace menu to move between teams or create another workspace. Workspace owners, roles, boards, files and providers are scoped to each team.

Sign in with a passkey at `/login`. Use **Your account** to add a backup passkey, remove one, or sign out. Adding and removing passkeys requires a sign-in within the last ten minutes. If you lose your passkey, verify your email and create a replacement. Passkeys are tied to the workspace hostname.

In **Members and access**, owners and admins can email invitations and revoke pending links. New accounts verify the exact recipient address and create a passkey. Invitations expire after seven days and can be accepted once. Role changes and membership removals take effect on the next request.

| Role | Workspace access |
| --- | --- |
| Viewer | Read the board, activity, attachments and run traces |
| Operator | Viewer access, plus edit issues, attach files, use the Chief of Staff and manage runs |
| Admin | Operator access, plus manage providers, workflows, projects and non-owner members |
| Owner | Admin access and ownership management |

### Move an existing workspace

Reuse the existing bucket, or stop writes and copy `factory/workspace-v1.json`, `factory/auth-v1.json` if present, `files/`, and `traces/` to the target bucket. Include `workspaces/` for all additional tenants. Preserve keys, content types, and custom metadata. Point `BITBAY_S3_PREFIX` to the copied namespace if you used a prefix. Existing accounts, invitations and provider tokens retain access to the original workspace when you upgrade. Update `BITBAY_URL` on each provider machine if the URL changes.

When upgrading from Basic auth, provision `BITBAY_OWNER` before deploying the new version. Set its optional `id` to the matching `members[].id` in the workspace JSON to preserve the owner's assignments and attribution. Invite returning members from **Members and access** and choose **Link previous board identity** to keep their existing IDs. Everyone enrolls a new passkey. Existing passkey users also need to enroll again if you change the workspace hostname.

## Work with agents

In **Chief of Staff**, choose **Set up workflow** or ask for help setting up the project's stages and agent roles. Preview the handoffs and choose each role's harness. Applying the proposal configures that project in one operation. Occupied stages stay available to their existing issues.

- **Research swarm** splits work into parallel follow-ups and gives the research lead a synthesis stage. Queue synthesis when the follow-ups have reported. [Anthropic's multi-agent research system](https://www.anthropic.com/research/multi-agent-research-system)
- **Adversarial review** pairs implementation with critique and independent verification. The default roles use Codex, Claude Code and Antigravity. [Du et al., multiagent debate](https://arxiv.org/abs/2305.14325)
- **Evaluator–optimizer** routes a draft between an author and an evaluator until it is ready for human approval. [Anthropic's evaluator–optimizer workflow](https://www.anthropic.com/research/building-effective-agents)

Admins can open **Manage projects** from the project picker or workspace menu. Archiving asks for confirmation, cancels pending runs and keeps the project available to restore. Deletion requires typing the project name and removes its issues, briefings, project-specific roles, runs and files.

Open **Workflow** to assign roles to each step and choose its handoff routes. Under **Start runs**, select **When an issue enters** to queue work when someone creates, moves, or reopens an issue there. Approved Chief of Staff proposals and agent handoffs use the same setting. **On agent handoff** keeps the previous workflow behavior. **Manually** waits for someone to queue a run. Steps with no roles are human-only. Changing this setting applies to future arrivals.

In **Agent roster**, create or edit a role. Choose **Codex**, **Claude Code**, or **Antigravity (agy)** and enter the system prompt. **Use provider defaults** follows an available model and effort for that harness, using its published catalog before a provider connects. New roles start on an available harness when possible. Choosing a model or effort pins both values. The Chief of Staff also offers the built-in workspace planner.

In **Connect local provider**, name your machine and choose **Create provider token**. Download the script into the repository where you want tasks to run. Use **Copy setup command** before closing the dialog and paste it into a shell in that directory. The command sets `BITBAY_URL` and `BITBAY_RUNNER_TOKEN`, then starts the provider.

The picker starts with the published model and effort combinations for each CLI. Signed-in local CLIs report what your account can use through Codex’s app server, Claude Code’s model picker, and `agy models`. Their reports add account-specific models and refine the efforts for models they offer. Online providers take precedence over older reports. A fixed-effort model uses **default**. Sources are the [Codex model catalog](https://github.com/openai/codex/blob/main/codex-rs/models-manager/models.json), [Claude Code model configuration](https://code.claude.com/docs/en/model-config), and [Antigravity CLI model list](https://antigravity.google/docs/cli/headless/).

One provider can run tasks for multiple roles. It claims the oldest compatible task with a free workflow slot and invokes the matching CLI in the current repository. Work waits in the queue until a provider reports the exact harness, model, and effort. Open **Run queue** to see pending work, active runs, and the models each machine offers. A step’s **Run queue and providers** menu item filters the view to that step.

Providers send updates, attach artifacts, create follow-ups, consult the Chief of Staff, and select a permitted handoff. Generated images and PDFs can be attached by repository-relative path, up to 5 MB per file. The provider keeps its access tokens out of child processes.

Open an issue’s **Lifecycle** tab to read the original request, the Chief of Staff’s proposal, who approved it, and the stages and sessions that followed. Completed issues open on this tab. Enable **Display → Completed issues** to find them on the board. Follow-up issues link back to the source issue and show its originating intent.

Each provider attempt keeps its own role, model, machine, outcome, and handoff. **Explore full trace** opens the recorded request, provider events, tool calls and results. Token counts come from provider-reported usage. Earlier issues show the evidence Bitbay retained. Download and restart the current provider script to capture detailed events from future runs.

Existing workspaces keep their roles, assignments, prompts, model selections, and pending work. Download the current provider script to advertise capabilities. Existing role-scoped tokens retain that scope. Create a new provider token to serve the whole roster. The old runner download URL and `FOUNDRY_*` environment names are supported, with `BITBAY_*` taking precedence.

### Bring your own API key

For bring-your-own-key (BYOK) runs, configure your model provider’s API key on the runner machine using the environment variable your harness or adapter expects. Start the runner in that environment so the harness or adapter can use the key.

For a custom adapter, set `BITBAY_AGENT_COMMAND` to its executable and optionally set `BITBAY_AGENT_ARGS` to a JSON array of arguments. Set `BITBAY_CAPABILITIES` to the combinations the adapter can run, for example `[{"harness":"agy","model":"my-model","efforts":["low","high"]}]`. The adapter receives the task on standard input and returns a JSON handoff on standard output. Its environment includes `BITBAY_HARNESS`, `BITBAY_MODEL` and `BITBAY_THINKING`.

Custom handoffs can also include a `trace` array of events such as `{"type":"tool_call","id":"call-1","name":"read","input":{"path":"README.md"}}` and `{"type":"tool_result","id":"call-1","output":"…"}`, plus a `usage` object with `input_tokens` and `output_tokens`. Reuse the call ID when reporting the result.

## Verify and build

```sh
npm test
npm run build
```

The build packages the Node service and its assets in `dist/`. To run from that directory, install dependencies with `npm ci --omit=dev` and start with `npm start` using the hosting environment above.
