# Deploy Bitbay on Google Cloud

One Terraform deployment supports two modes. Start with `pilot` to add a run log service to a Cloudflare workspace. Apply `full` to the same state to host the Bitbay application on GCP too.

| | Pilot | Full |
|---|---|---|
| Public HTTPS | Bearer-protected append gateway on Cloud Run | Gateway and Bitbay web app on Cloud Run |
| Run logs | Pinned Rust append proxy on a private Compute Engine VM, separate SSD Persistent Disk, asynchronous archive to a dedicated R2 prefix | Same journal, IP and archive |
| Background jobs | Existing Cloudflare deployment | Cloud Tasks invokes a private Cloud Run worker with OIDC |
| Live rooms | Existing Cloudflare Durable Object | celld 0.6.3 runs the same WorkspaceLive class and a SQLite rate limiter. Its single-node fleet uses private GCS storage |
| App data and sign-in | Existing Cloudflare deployment | Direct conditional S3 requests to the configured R2 bucket. Git, workspace state, account records, encrypted tokens and artifacts keep their existing object keys |
| Hosted providers | Existing Cloudflare deployment | Vertex AI, Chromium screenshots and Resend verification mail. Local providers continue to poll the web service |

The VM has no external address. The gateway terminates HTTPS, validates the bearer, allows GET, HEAD and POST on run streams, and forwards to the VM. Only the dedicated Cloud Run subnet can reach the application listeners on the VM. The celld operator port binds to loopback. The web app checks workspace membership before connecting a browser to a live room. The job service accepts requests only from its Cloud Tasks dispatch identity.

## 1. Bootstrap

Use a billed GCP project, an authenticated Google Cloud CLI, Terraform 1.9 or newer, Git, jq, and Docker with Buildx. The deploying identity needs permission to enable APIs, create the resources in these two Terraform roots, set their IAM bindings, push images and add secret versions. The organization must allow public Cloud Run invocation on the web and gateway services. The gateway authenticates its data requests inside the application.

Run from the Bitbay repository root. Set a region that supports Cloud Run Direct VPC egress and Cloud Tasks.

```sh
export PROJECT_ID=your-gcp-project REGION=us-central1 ZONE=us-central1-a NAME=bitbay MODE=pilot
export TF_VAR_project_id="$PROJECT_ID" TF_VAR_region="$REGION" TF_VAR_zone="$ZONE"
export TF_VAR_name="$NAME" TF_VAR_mode="$MODE"
gcloud auth application-default login
gcloud services enable serviceusage.googleapis.com cloudresourcemanager.googleapis.com --project "$PROJECT_ID"
terraform -chdir=deploy/gcp/terraform/bootstrap init
terraform -chdir=deploy/gcp/terraform/bootstrap apply
```

Bootstrap creates the image repository, enables the APIs for the selected mode, and creates empty Secret Manager secrets. Terraform only references secret names and versions. Keep the bootstrap and service Terraform states separately. For a shared deployment, configure a GCS backend in each root with a separate prefix in your existing restricted state bucket.

## 2. Supply private runtime values

For optional [ObjGit on R2](../objgit/README.md) in full mode, run the authenticated daemon behind HTTPS and set `objgit` in the service variables as shown in [the example](terraform/full.tfvars.example). Set the `$NAME-objgit-token` secret to the same bearer as the daemon. Bootstrap creates the empty secret. Only the web app and task worker receive it when ObjGit is configured. Omit the `workspace` field to enable ObjGit for all workspaces. Keep the existing app bucket for workspace state and older Git objects.

Create a private R2 archive bucket and bucket-scoped R2 S3 read/write credentials. Reserve the configured archive prefix exclusively for this journal. Use a separate credential scoped to the application bucket in full mode. The R2 account ID and bucket names go in the ordinary Terraform variables.

| Secret Manager suffix (prefixed with `$NAME-`) | Value |
|---|---|
| `trace-access-key`, `trace-secret-key` | R2 S3 access key ID and secret for the run log archive |
| `trace-bearer` | A random single-line token of at least 32 characters, shared by the server-side trace clients |
| `git-access-key`, `git-secret-key` (full) | R2 S3 credentials for Bitbay's existing object layout |
| `auth-secret` (full) | For an existing installation use its exact AUTH_SECRET. Generate a new value of at least 32 random bytes for a fresh workspace installation |
| `mail-key` (full) | A Resend API key authorized to send from the address configured as `mail_from` |

Load each value from a private local file. The example gives one secret a version. Repeat for the other secrets in your chosen mode. Supply single-line values without a trailing newline, especially when transferring the existing auth secret.

```sh
gcloud secrets versions add "$NAME-trace-access-key" \
  --project "$PROJECT_ID" --data-file=/secure/path/trace-access-key
```

## 3. Publish and deploy

Copy `pilot.tfvars.example` or `full.tfvars.example` to `deploy/gcp/terraform/deployment.tfvars` and fill in the actual values. The publishing script builds Linux/amd64 images, pins the proxy source commit, pushes the images and writes immutable digests. Its terminal progress goes to stderr.

```sh
cp "deploy/gcp/terraform/$MODE.tfvars.example" deploy/gcp/terraform/deployment.tfvars
# Edit deployment.tfvars before applying.
deploy/gcp/publish-images.sh > deploy/gcp/terraform/images.auto.tfvars.json
terraform -chdir=deploy/gcp/terraform init
terraform -chdir=deploy/gcp/terraform plan -var-file=deployment.tfvars -out=deployment.tfplan
terraform -chdir=deploy/gcp/terraform apply deployment.tfplan
terraform -chdir=deploy/gcp/terraform output
```

To promote a pilot, export `MODE=full` and `TF_VAR_mode=full`. Reapply bootstrap, populate the four additional secrets, republish images and apply the full settings in the same service state. Keep the existing zone, archive bucket and prefix. The VM is recreated when its boot configuration changes and reattaches the existing journal. Allow a short interruption. A single zonal VM is part of both profiles. Restart recovery uses the persistent disk. Multi-zone Raft failover would require additional voters, disks and authenticated TLS peer endpoints.

## 4. Exercise the pilot

Wait until the first archive write succeeds. Cloud-init installs Docker and starts the systemd services after the VM boots. For a disposable smoke stream:

```sh
endpoint=$(terraform -chdir=deploy/gcp/terraform output -raw trace_url)
bearer=$(gcloud secrets versions access latest --secret="$NAME-trace-bearer" --project "$PROJECT_ID")
stream="$endpoint/v1/objects/runs/qa/smoke-$(date +%s)"
curl --fail-with-body -H "Authorization: Bearer $bearer" -H 'Idempotency-Key: first-record' \
  --data-binary 'ready' "$stream"
curl --fail-with-body -H "Authorization: Bearer $bearer" -H 'Idempotency-Key: first-record' \
  --data-binary 'ready' "$stream"
curl --fail-with-body -H "Authorization: Bearer $bearer" -H 'Range: bytes=0-4' "$stream"
unset bearer
```

The retry returns the original receipt and the range contains `ready` once. Only server-side clients should hold the gateway bearer.

To connect a Cloudflare QA workspace, set `BITBAY_TRACE_URL` to the gateway output and `BITBAY_TRACE_WORKSPACE` to that private workspace's ID **before** the Cloudflare build. Add `TRACE_TOKEN` with the matching bearer to the existing private Cloudflare secrets file, alongside the original auth secret. Deploy these bindings with the normal Cloudflare workflow. Full GCP mode wires the same protocol directly over the VPC.

```sh
npm run build
npx cf build
npx cf deploy --secrets-file /secure/path/bitbay.cloudflare.env
```

Use the command in **Providers** to update the CLI, sign in and start the provider. It reuses the saved login for that origin. For a new machine, use the private command from **Link provider**. Claim a fresh run and check **Activity** for progress. New providers negotiate streaming at claim time. Each line has a stable retry ID and the inspector reads by byte offset. Lease renewals, steering, approvals, hosted agents and older providers continue to use the existing workspace transaction path.

## Full deployment and cutover

The `app_url` output is the canonical HTTPS origin. Choose a Vertex model enabled in your project and region. Point local providers at the app with `BITBAY_URL`. The GCP app keeps the existing Slack and Linear webhook paths. For staging, use a separate app bucket and a test workspace. For cutover, preserve the existing origin through the ingress or forwarder, keep the original auth secret, and switch queue processing in a coordinated window. Existing passkeys and browser sessions are bound to the old hostname. A new hostname requires re-enrollment or account recovery. DNS, custom certificates, the existing Cloudflare Worker and external sender verification are administered separately.

The SQLite database behind each live room also stores shared notes and the FTS5 index of public agent activity. Back up the live fleet’s GCS storage with your other persistent data. Restoring only the R2 workspace state recovers retained log history but cannot restore contributed notes.

celld handles Bitbay's live rooms. Its native R2 binding writes under its own fleet prefix. The app accesses real R2 directly so it can use the current Git history. In 0.6.3, the Node APIs Bitbay uses for AES-GCM integration credentials and Git pack parsing do not pass the compatibility probes. Those paths run in the Node container. [celld compatibility](https://github.com/denoland/celld/blob/v0.6.3/docs/cloudflare-compat.md) · [Proxy durability modes](https://github.com/s1liconcow/s3-append-proxy/blob/c46a13b41885451da82fa333ab35e96cc3e086eb/docs/local-tier.md)

The journal disk has Terraform destroy protection. Keep the original disk and archive together during recovery. The VM reads Secret Manager at service startup and places the proxy environment in `/run`. After rotating secrets, restart the corresponding VM services and roll new Cloud Run revisions so every client uses the same values. For boot diagnostics, use the GCE serial console output and `journalctl -u cloud-final -u bitbay@append -u bitbay@live` through your administrative access.

## Validate without GCP

```sh
terraform -chdir=deploy/gcp/terraform/bootstrap init -backend=false
terraform -chdir=deploy/gcp/terraform/bootstrap validate
terraform -chdir=deploy/gcp/terraform init -backend=false
terraform -chdir=deploy/gcp/terraform validate
terraform -chdir=deploy/gcp/terraform test
npm ci && npm test
npm ci --prefix deploy/gcp/runtime
node --test deploy/gcp/tests/*.test.mjs
```
