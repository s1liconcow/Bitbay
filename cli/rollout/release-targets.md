# Release runner setup

Use one private runner per trust boundary. A runner can serve several repositories and destinations. It polls Bitbay for approved deployments and health checks. It does not run a model or execute code from the release.

1. On the runner machine, use Node.js 22 or newer. Create a private directory outside your checkout. Download /bitbay-release.mjs from your Bitbay origin and save targets.json beside it. Use the examples below. Restrict access to the directory, configuration and credentials to the runner account.
2. In a private workspace, open Providers → Automatic setup. Choose Release runner and run the one-time setup command from that directory. Pairing writes targets.json.auth with the origin and a revocable credential. Restart with `node bitbay-release.mjs targets.json`. For unattended operation a provider token in BITBAY_TOKEN and an explicit BITBAY_URL also work.
3. Under Repositories → Release target select the advertised profile and save. Each profile applies to one repository. Changes to the local profile require a restart, re-selection and fresh confirmation. Use unique, descriptive names including the environment. The workspace sees the labels, strategy, a keyed fingerprint and public results. Keep secrets out of labels, deployment IDs, metric names and the optional public HTTPS url.
4. Review the destination in the issue or review message. All assigned reviews and operator approval are required. You can also explicitly deploy the latest approved archive from its issue. Check the release session for progress and the impact monitor for later measurements.

## MCP targets

MCP defines how to call tools. Each service supplies its own operations. Use a trusted deployment-capable server with credentials scoped to the destination. Copy the tool names, JSON argument shapes and response paths from that server. A read-only, interactive-only or documentation server cannot deploy. The names below illustrate a release service, not vendor defaults.

```json
{
  "targets": [{
    "name": "store-production",
    "repo": "store",
    "platform": "Google Cloud",
    "url": "https://store.example.org/",
    "mcp": { "url": "https://deploy.example.org/mcp", "headers": { "Authorization": "Bearer REPLACE_LOCALLY" } },
    "steps": [5, 25, 100],
    "soakSeconds": 60,
    "rollback": true,
    "tools": {
      "stage": {
        "name": "create_revision",
        "arguments": { "service": "store", "ref": "$commit", "requestId": "$idempotencyKey" },
        "result": { "deploymentId": "revision.id" }
      },
      "check": {
        "name": "probe_revision",
        "arguments": { "service": "store", "version": "$deploymentId" },
        "result": {
          "deploymentId": "revision.id", "percent": "traffic",
          "healthy": { "path": "status", "equals": "READY" },
          "pending": { "path": "status", "equals": "STARTING" },
          "metrics": "measurements"
        }
      },
      "promote": {
        "name": "route_revision",
        "arguments": { "service": "store", "version": "$deploymentId", "traffic": "$percent", "requestId": "$idempotencyKey" }
      },
      "rollback": {
        "name": "restore_previous",
        "arguments": { "service": "store", "ifCurrent": "$deploymentId", "requestId": "$idempotencyKey" },
        "result": { "deploymentId": "restored.id" }
      }
    }
  }]
}
```

For local stdio replace the mcp object with `{"command":"/opt/release/bin/cloud-mcp","args":["--stdio"],"env":{"PROFILE":"store"}}`. For Streamable HTTP use HTTPS or loopback. Redirects are rejected. The runner checks tools/list before any mutation. A tool can return structuredContent or JSON text. Omit result when the output already uses the fields below. Result paths use dot-separated keys and optional exact equality. Mapped fields must exist.

Choose a strategy that matches the actual service and account.

| Platform | Candidate and traffic controls to map |
| --- | --- |
| AWS | Stage a Lambda version and weight its alias, or use the service's managed ECS deployment and verify the task revision. |
| Google Cloud | Stage a Cloud Run revision with no traffic, then route percentages to it. |
| Microsoft Azure | Use Container Apps revisions with traffic weights or an App Service staging slot and swap. |
| Vercel | Verify a preview deployment, promote it to production, then verify the production alias. |
| Cloudflare | Stage a Worker version and shift deployment weights. For static sites Bitbay also has a built-in Cloudflare MCP connection. |
| Fly.io | Use a health-checked rolling or blue-green Machines deployment and verify the active release. |
| Other MCP servers | Set platform to the service name and map the supported operations. Use a trusted wrapper for tools that need several calls per operation. |

- For a staged cutover use steps [100] (default). For a canary choose up to ten increasing integer percentages ending at 100. The runner checks the staged version at 0% and each live step. Set soakSeconds from 0 to 3600 to wait and sample a second time at each healthy live step.
- For provider-managed deployment use steps [] and omit promote. Stage must perform the rollout. Check must verify the live version, without requiring a traffic percentage.
- Stage must use $commit (a server that can fetch this exact Bitbay commit) or $archiveBase64 (the full reviewed ZIP with source, artifacts, review evidence and release.json). The runner verifies the ZIP's SHA-256 first. Only send the archive to a trusted service. Publish only the intended content. Never serve the ZIP root.
- Available whole JSON values include $repo, $releaseId, $commit, $sha256, $percent and $idempotencyKey. $archiveBase64 is available during stage and $deploymentId after staging. Put fixed account, region and resource arguments in the local configuration. No shell or string interpolation occurs.
- Stage returns a non-secret deploymentId. Promote takes that ID and the requested traffic share. Check must report the observed deploymentId, healthy (boolean), percent (number for staged strategies) and optionally numeric metrics. A pending response is polled up to 12 times at five-second intervals. Use the service's own readiness, error and latency limits. Later monitor samples also apply the Release engineer's alert rules.
- Mutations must deduplicate $idempotencyKey across lost replies. For an intrinsically idempotent operation with no request-key field, set idempotent to true on that tool only. A reclaimed job rechecks its last acknowledged step. An explicit manual retry is a new attempt.
- Enable rollback only with a conditional restore operation that checks the candidate still owns traffic. An unhealthy live step triggers restore and a health check on the returned previous deploymentId at 100%. If the outcome is unknown, the version mismatches, a tool fails, or rollback is unavailable, promotion stops for operator inspection. A failure before traffic moves leaves the staged candidate inactive. Later monitoring alerts require operator action. Verify the actual live version before retrying.

## Raw SSH

Use an SSH config alias, a pinned known_hosts entry, a dedicated restricted user and an absolute path to an operator-installed program. The runner uses non-interactive OpenSSH with strict host key verification. No MCP server is required.

```json
{
  "targets": [{
    "repo": "store", "name": "production", "platform": "Linux",
    "ssh": { "host": "store-prod", "program": "/opt/bitbay/bitbay-ssh.py" },
    "steps": [100], "rollback": true
  }]
}
```

A working Python 3 example for a Unix static site is available at /bitbay-ssh.py on your Bitbay origin. Edit ROOT, LIVE and PREFIX on the host. Make the script executable. Configure a static-only web server to serve ROOT/current and let it traverse the release directories. Only put public files in source/public/ in the ZIP (public/ in Git). The example rejects hidden files, requires index.html, stages a fresh directory, switches a symlink atomically and probes the live version marker and homepage. Retain previous versions for rollback. The first release has no previous version to restore.

For another workload install your own program. Its only argument is stage, check, promote or rollback. It receives JSON on stdin using the same fields as the MCP placeholders without the dollar signs. Stage receives the full archiveBase64. Write one JSON object on stdout using the result fields above. Promote can return {}. Exit nonzero to stop. Serialize transitions, guard against concurrent changes, drain old instances and retain a verified rollback target.
