# <img src="public/brand/bitbay.svg" width="176" alt="bitbay">

bitbay is a shared software factory for people and coding agents. The Chief of Staff turns intent into issues. The issue board follows each one from intake through your team's custom workflow.

## Run locally

Use Node.js 22 LTS or newer.

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:4173. Development mode uses `.bitbay/data` on disk and picks up an existing `.sites-runtime/data` directory if present. Set `BITBAY_DATA_DIR` to use a different local directory.

## Host bitbay

Run bitbay on any Node.js or container host that can reach a private S3-compatible bucket. The bucket can be with a separate provider. Its API must support strongly consistent reads and conditional `PutObject` with both `If-None-Match: *` and `If-Match`. bitbay uses those conditions to preserve concurrent edits and retried handoffs across server instances.

1. Create the bucket. Give the app `GetObject` and `PutObject` access to its keys. On AWS S3, also grant `ListBucket` on the bucket so a missing key returns a 404.
2. Set the following in your host's environment. On a VM, save them in a private `.env` file.

   ```dotenv
   BITBAY_ORIGIN=https://bitbay.example.com
   BITBAY_USERS={"ada":{"name":"Ada Torres","password":"REPLACE_WITH_A_RANDOM_PASSWORD"}}
   BITBAY_S3_BUCKET=bitbay-workspace
   AWS_REGION=us-east-1
   ```

   Add an entry to `BITBAY_USERS` for each teammate, with a distinct generated password. Browsers prompt for these accounts using HTTP Basic authentication over HTTPS. All configured accounts can access the shared workspace. Update the secret and restart the app to change access.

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

4. Route HTTPS for `BITBAY_ORIGIN` to the app port. Forward the `Authorization` header for browser sign-in and provider requests. If your VM runs Caddy, point DNS at the VM and use this configuration.

   ```caddyfile
   bitbay.example.com {
     reverse_proxy 127.0.0.1:4173
   }
   ```

5. Open the HTTPS URL and sign in. Create an issue and upload a file, then restart bitbay and confirm that both are still available.

If you already operate S3 Append Proxy, you can set `BITBAY_S3_ENDPOINT` to its native S3 listener. Use the gateway's client credentials and keep reads in live-validation mode with a zero cache TTL. The upstream bucket still supplies the write conditions. [S3 Append Proxy gateway setup](https://github.com/s1liconcow/s3-append-proxy/blob/main/docs/s3-api.md)

### Deploy on Cloudflare Workers and R2

The `bitbay` Worker serves the UI and API and stores the workspace and artifacts in a private `bitbay-production` R2 bucket. Create that bucket in the deployment account or set the bucket name in `cloudflare.config.ts`. The deployment uses the account's `workers.dev` subdomain.

```sh
npm ci
npx cf build
npx cf deploy
```

Sign in with `npx cf auth login` before deploying. For the first deploy, use `npx cf deploy --secrets-file .env.cloudflare` and put `BITBAY_USERS` in that file using the same account format shown above. Cloudflare stores it as a Worker secret. [Cloudflare CLI deployment reference](https://developers.cloudflare.com/cf/projects/)

### Move an existing workspace

Reuse the existing bucket, or stop writes and copy `factory/workspace-v1.json`, `files/`, and `traces/` to the target bucket before starting the new instance. Preserve the object keys, content types, and custom metadata. If the old host manages the bucket, obtain an export of these objects before cutover. Point `BITBAY_S3_PREFIX` to the copied namespace if you used a prefix. For returning members, set the account's optional `id` to the matching `members[].id` in the workspace JSON to preserve assignments and attribution. Existing provider tokens are backed by the workspace data. Update `BITBAY_URL` on each provider machine and download the current runner script.

## Work with agents

Open **Workflow** to assign roles to each step and choose its handoff routes. Under **Start runs**, select **When an issue enters** to queue work when someone creates, moves, or reopens an issue there. Approved Chief of Staff proposals and agent handoffs use the same setting. **On agent handoff** keeps the previous workflow behavior. **Manually** waits for someone to queue a run. Steps with no roles are human-only. Changing this setting applies to future arrivals.

In **Agent roster**, create or edit a role. Choose **Codex**, **Claude Code**, or **Antigravity (agy)** and enter the system prompt. **Use provider defaults** follows an available model and effort for that harness, using its published catalog before a provider connects. New roles start on an available harness when possible. Choosing a model or effort pins both values. The Chief of Staff also offers the built-in workspace planner.

In **Connect local provider**, name your machine and choose **Create provider token**. Download the script into the repository where you want tasks to run. Use **Copy setup command** before closing the dialog and paste it into a shell in that directory. The command sets `BITBAY_URL` and `BITBAY_RUNNER_TOKEN`, then starts the provider.

The picker starts with the published model and effort combinations for each CLI. Signed-in local CLIs report what your account can use through Codex’s app server, Claude Code’s model picker, and `agy models`. Their reports add account-specific models and refine the efforts for models they offer. Online providers take precedence over older reports. A fixed-effort model uses **default**. Sources are the [Codex model catalog](https://github.com/openai/codex/blob/main/codex-rs/models-manager/models.json), [Claude Code model configuration](https://code.claude.com/docs/en/model-config), and [Antigravity CLI model list](https://antigravity.google/docs/cli/headless/).

One provider can run tasks for multiple roles. It claims the oldest compatible task with a free workflow slot and invokes the matching CLI in the current repository. Work waits in the queue until a provider reports the exact harness, model, and effort. Open **Run queue** to see pending work, active runs, and the models each machine offers. A step’s **Run queue and providers** menu item filters the view to that step.

Providers send updates, attach artifacts, create follow-ups, consult the Chief of Staff, and select a permitted handoff. Generated images and PDFs can be attached by repository-relative path, up to 5 MB per file. The provider keeps its access tokens out of child processes.

Open an issue’s **Lifecycle** tab to read the original request, the Chief of Staff’s proposal, who approved it, and the stages and sessions that followed. Completed issues open on this tab. Enable **Display → Completed issues** to find them on the board. Follow-up issues link back to the source issue and show its originating intent.

Each provider attempt keeps its own role, model, machine, outcome, and handoff. **Explore full trace** opens the recorded request, provider events, tool calls and results. Token counts come from provider-reported usage. Earlier issues show the evidence Bitbay retained. Download and restart the current provider script to capture detailed events from future runs.

Existing workspaces keep their roles, assignments, prompts, model selections, and pending work. Download the current provider script to advertise capabilities. Existing role-scoped tokens retain that scope. Create a new provider token to serve the whole roster. The old runner download URL and `FOUNDRY_*` environment names are supported, with `BITBAY_*` taking precedence.

For a custom adapter, set `BITBAY_AGENT_COMMAND` to its executable and optionally set `BITBAY_AGENT_ARGS` to a JSON array of arguments. Set `BITBAY_CAPABILITIES` to the combinations the adapter can run, for example `[{"harness":"agy","model":"my-model","efforts":["low","high"]}]`. The adapter receives the task on standard input and returns a JSON handoff on standard output. Its environment includes `BITBAY_HARNESS`, `BITBAY_MODEL` and `BITBAY_THINKING`.

Custom handoffs can also include a `trace` array of events such as `{"type":"tool_call","id":"call-1","name":"read","input":{"path":"README.md"}}` and `{"type":"tool_result","id":"call-1","output":"…"}`, plus a `usage` object with `input_tokens` and `output_tokens`. Reuse the call ID when reporting the result.

## Verify and build

```sh
npm test
npm run build
```

The build packages the Node service and its assets in `dist/`. To run from that directory, install dependencies with `npm ci --omit=dev` and start with `npm start` using the hosting environment above.
