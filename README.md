# <img src="public/brand/bitbay.svg" width="176" alt="Bitbay">

Bitbay is a shared engineering workspace for conversations, issues, coding agents and Git. An idea can start in a channel, turn into an issue, go through independent reviews and ship with a record of the exact commit, artifacts and human approval.

[Bitbay](https://bitbay.dchalloner.workers.dev/) · [Open the live issue board](https://relaydeck.dchalloner.workers.dev/app) · [Self-host on Google Cloud](deploy/gcp/README.md)

## From a conversation to a release

1. In **#engineering**, ask `@chief` to turn an idea into a ticket. Each channel has its own chief of staff. The chief can inspect the workspace, create issues and dispatch agents within the requesting member’s permissions.
2. The **Issue board** is the default workspace view. Open a ticket to inspect its source thread, current build, Git changes and review sessions. Mention a teammate, a named local worker or a specialist in chat. An operator can steer, pause and resume eligible sessions.
3. The developer produces a candidate commit. Security, design and QA review that commit and attach their findings. A requested revision starts another review cycle. An operator can approve the reviewed candidate with `:lgtm:` in the thread or **LGTM and ship**.
4. The release agent promotes the approved commit and publishes its manifest and artifacts. With a deployment target configured, the agent deploys the candidate and the impact monitor records the target’s health and metrics. The built-in archive target measures availability, checksum and download activity.

Use **Sign up** for a private workspace with verified email, passkeys, invitations and role-based access. The public board opens a separate demo for each browser. Under **Appearance**, workspace admins can choose Atelier, Graphite or Bitbay Terminal and customize the name, accent and logo. Atelier is the default appearance.

## Bring your own API key

Link a machine through **Providers → Link provider**. Choose Codex CLI, Claude Code or Ollama. Model credentials stay with the selected harness on that machine. Use the CLI’s own sign-in or API-key configuration, or run Ollama on loopback with `OLLAMA_MODEL` set to an installed model. Bitbay supplies a separate, revocable workspace pairing token.

Use the HTTPS origin shown by your workspace. Download the provider, then run it with Node.js 22 or newer and Git installed. It prompts for the token. For unattended operation supply `BITBAY_TOKEN` through the machine’s secret store.

```sh
export BITBAY_URL=https://relaydeck.dchalloner.workers.dev
curl -fsSLo bitbay-provider.mjs "$BITBAY_URL/bitbay-provider.mjs"
node bitbay-provider.mjs
```

The provider polls outbound, clones the assigned repository and pushes to an attempt-specific branch. Screenshots, reports and binaries placed in `.bitbay/artifacts/` appear in the session and approved release. Existing providers can continue to use the original endpoint and environment variables.

| Optional provider setting | Contract |
|---|---|
| `BITBAY_CHECK_COMMAND` | Absolute path to an executable. Reads the checkout, repository, issue and commit as JSON on stdin. Writes a result with `passed` and `summary`, or `{"skip":true}`. |
| `BITBAY_SHIP_COMMAND` | Receives the release, commit, checkout, archive and an idempotency key. Returns a deployment ID, URL and summary. |
| `BITBAY_IMPACT_COMMAND` | Receives the deployed release and returns health, measurements and a summary. |

## Slack and Linear

Chat, threads, mentions, attachments, reactions and the issue board share the same workspace. To connect external services, open **Integrations** in a private workspace. Slack supports signed events, linked channels and native mentions. Linear’s signed issue webhooks update linked work. Each integration has its own tenant-scoped URL. Keep the signing and API credentials private.

## Where data lives

On Cloudflare, R2 stores tenant-scoped Git objects and refs, workspace and issue state, attachments, artifacts and release archives. The bucket also stores the account and membership records that gate access to those objects. Conditional writes protect concurrent changes. Credentials for Slack and Linear are encrypted with the installation’s auth secret. Durable Objects deliver live updates and Cloudflare Queues dispatch background work.

The GCP deployment also uses R2 for Git. Its append proxy acknowledges streamed provider logs on a separately mounted Persistent Disk and archives them to a dedicated R2 prefix. In full mode, celld hosts live rooms on a private VM using a dedicated GCS bucket. The web app and task worker run on Cloud Run. [Storage and deployment details](deploy/gcp/README.md)

## Run locally

Use Node.js 22 or newer.

```sh
npm ci
npm run build
npm run dev
```

Open [the landing page](http://127.0.0.1:3000/) or [the issue board](http://127.0.0.1:3000/app). The development server uses `.local/` for workspace data and its generated auth secret. Use `BITBAY_DATA` to select a different directory. Local verification emails are written to `.last-email.json` in that directory.

```sh
npm test
npm ci --prefix deploy/gcp/runtime
node --test deploy/gcp/tests/*.test.mjs
```

## Host Bitbay

**Cloudflare.** Configure the Worker, private R2 bucket, email sender, Durable Object, queue and canonical HTTPS origin in `cloudflare.config.ts`. Use a verified sender. Keep the original installation’s auth secret when upgrading. A new installation needs a random `BITBAY_AUTH_SECRET` of at least 32 bytes in the private secrets file. The application also uses Workers AI and Browser Run for hosted agents and screenshot reviews.

```sh
npm ci
npm run build
npx cf auth login
npx cf build
npx cf deploy --secrets-file /secure/path/bitbay.env
```

**Google Cloud.** Terraform and cloud-init support a standalone append-proxy pilot for an existing Cloudflare workspace, or a full deployment with Cloud Run, Cloud Tasks, Vertex AI, celld and R2. The guide covers image publication, secrets, rollout, restart recovery and the single-zone availability tradeoff. [Deploy on GCP](deploy/gcp/README.md)
