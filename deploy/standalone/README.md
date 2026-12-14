# Bitbay standalone

Deploy **one Linux x86-64 executable**, a private S3-compatible bucket and an SSD directory. Bitbay serves its existing UI, authentication, Git smart HTTP, releases, WebSockets and provider APIs. It includes the CLI downloads for all six client platforms. Workers, R2, Durable Objects, a separate queue, a Git daemon and a database service are all optional.

## Build and run

Use Linux x86-64 with Node 24.22.3, npm, Go 1.26.12, Python 3 available as `python`, GNU tar and gzip. From the repository root, run

```sh
npm ci
npm run build:standalone
dist/bitbay-server -version
dist/bitbay-server -local .bitbay/objects -data .bitbay/ssd
```

Open [the demo](http://127.0.0.1:3000/app). The last command is an offline trial with a directory implementing the object-store protocol. Use localhost or loopback for HTTP. Passkeys require a secure context and a compatible relying-party hostname. The trial generates `ssd/auth-secret`. Preserve it separately if you intend to recover the installation. Without a mail adapter, verification messages go to private JSON files in `ssd/outbox/`. Keep these files secret and remove them after use.

Copy just `dist/bitbay-server` to your host. The build prints its SHA-256. Use a dedicated unprivileged user, a recent glibc Linux distribution with libstdc++ and trusted CA certificates, and a private, executable SSD filesystem. The launcher expands approximately 325 MiB of bundled Node, workerd, code, notices and assets into a versioned directory on first start. Later starts reuse it. JavaScript runs in a supervised child process. Workerd starts on demand for each configured application. There is no runtime package installation or dependency on a source checkout. Keep the old executable and data until an upgrade is verified.

## S3 setup

Create a dedicated bucket or unused prefix with strong read-after-write consistency and atomic conditional PUT support for both `If-Match` and `If-None-Match: *`. Allow GetObject and PutObject within the prefix and enough ListBucket access to distinguish missing objects from access denial. Enable encryption at rest. Keep every key private. Give **one installation** exclusive write access to a prefix. A Raft group counts as one installation.

Provision a stable random `BITBAY_AUTH_SECRET` of at least 32 bytes, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and optionally `AWS_SESSION_TOKEN` through your service manager. Back up the auth secret separately. Temporary credentials need replacement before expiry. The embedded SDK uses path-style S3, the configured region, and SigV4. For another provider set `AWS_ENDPOINT_URL` to its HTTPS endpoint, including any base path. Loopback HTTP is accepted for emulators.

```sh
export AWS_REGION=us-east-1
./bitbay-server -bucket my-private-bucket -prefix engineering/bitbay \
  -data /var/lib/bitbay -origin https://code.example.org \
  -listen 127.0.0.1:3000 -ack object
```

Terminate HTTPS at the host boundary. Forward the original Host, WebSocket upgrades and unmodified Git request bodies. Keep the listener private. Set the origin to the exact external scheme and host without a trailing slash. Bitbay uses the immediate peer IP for abuse limits. Behind an ingress the IP budget is shared. Configure per-client limits there as well.

`-bucket` and `-origin` default to `BITBAY_BUCKET` and `BITBAY_ORIGIN`. The default prefix is `bitbay/v1`. Run `-help` for all flags. A [systemd example](bitbay.service) expects the executable in `/usr/local/bin`, a dedicated `bitbay` user and a root-only `/etc/bitbay.env` with the variables above. The same flags work without systemd.

## Durability and speed

| Mode | Success means | Failure boundary |
| --- | --- | --- |
| `-ack object` (default) | The conditional archive publication covered this write. Reads of staged versions also wait for publication. | After local disk loss, start with a fresh SSD and the same bucket, prefix and secrets. |
| `-ack ssd` | The local journal fsynced the write. The archive drains asynchronously. | A process crash can replay the journal. Losing that SSD before publication can lose acknowledged updates. |
| `-ack ssd -node … -peers …` | A voting majority durably committed the write through Raft. | Three independent voters tolerate one voter loss. A bucket-only restore includes only published writes. |

Object acknowledgment also works with Raft. In either mode a timeout can leave a committed update. Retry with the same Bitbay request ID. Operate on healthy SSDs. Disk I/O failure can stop the process. The journal rejects new writes when its logical pending-byte budget is exhausted.

* `-flush 20ms` controls the batching window. Increase it to trade archive lag for larger packs. Each drain takes up to 512 consecutive records or 8 MiB, with larger single records drained alone. Overwrites in that prefix are coalesced. The server compresses values when worthwhile.
* `-cache-mib 1024` bounds the clean SSD pack cache. Zero disables it. Concurrent misses share a GET. Reads check per-value SHA-256 and fetch a clean copy on cache corruption. A separate 32 MiB hot cache revalidates object versions before reuse.
* `-pending-mib 512` bounds logical staged record bytes. Reserve additional space for indexes, filesystem overhead, temporary files, database high-water marks, Raft logs and two snapshots. The maximum individual value, including each SQLite image, is 64 MiB.
* Send SIGUSR1 to log role, committed sequence, archived sequence and pending bytes. SIGTERM stops the app and attempts a final drain. Wait for the archive-drained log before retiring the SSD. A pending-write warning means the same SSD is needed to finish recovery.

Each immutable pack is addressed by its SHA-256. A single conditional PUT of `HEAD` publishes its offsets and checksums. The last confirmed manifest is cached with the eviction watermark. A warm batch normally needs one pack PUT and one HEAD PUT. The compact delta folds into an immutable index checkpoint after 64 groups or more than 2,048 changed keys. Cold recovery reads HEAD and at most one checkpoint, then fetches packs on demand. A lost publication response is reconciled against the previous ETag, journal identity and sequence before eviction. Replication includes pending bytes and the archive watermark.

The archive is a private format. Start with an empty prefix. Pointing it at an existing Bitbay R2 loose-object installation does not import it. For a backup, retain HEAD and all referenced indexes and packs, or snapshot the whole prefix after a drain. Superseded packs, unused checkpoints and failed publication attempts can accumulate. There is no online garbage collector. Avoid age-based expiry of live objects. Stop all writers before a cold restore. Preserve the prior SSD on a fencing error and investigate conflicting writers before recovery.

## Three voters

Provide each host the **same** bucket, prefix, origin, auth secret, integration settings and `BITBAY_RAFT_KEY`. Use a separate high-entropy random cluster secret of at least 32 bytes. Each voter has a private SSD. Use a private network and firewall peer ports to the voters. The transport uses mutual TLS 1.3 with a cluster key derived from that secret. Every holder is trusted as a full voter.

```sh
peers='a=10.0.0.11:7400,b=10.0.0.12:7400,c=10.0.0.13:7400'
# Set ID to a, b or c on the corresponding host.
./bitbay-server -bucket my-private-bucket -prefix engineering/bitbay \
  -data /var/lib/bitbay -origin https://code.example.org \
  -listen 0.0.0.0:3000 -node "$ID" -peers "$peers" -ack ssd -flush 100ms
```

Start the same binary on all three hosts. Use **GET /readyz** to route traffic only to the current leader. A follower or a minority returns 503. **GET /healthz** is process liveness. The leader verifies quorum before serving traffic, runs the work queue and owns the live rooms. On failover clients reconnect and the next leader restores pending jobs from workspace records. An election requires a majority and access to the archive for reconciliation. This is one replicated group with fixed membership. Keep voter IDs, addresses, peer list order and directories stable. Restart failed voters with their original disks. Empty-disk voter replacement and online membership changes are unsupported. For a full cold restore, stop every old voter, confirm the archive recovery point and use a new group of fresh directories.

## Workspace apps

An operator can mount an approved Bitbay release by passing a JSON object in `BITBAY_APPS`. Configure separate hostnames, preferably under a different registrable domain from the workspace, and route them to the same listener. Use the exact workspace ID, repository, published release ID and full Git head from the release. A branch push alone cannot change the pin. Restart with a new pin after approval to deploy or roll back. Remove the mapping and restart to take an app offline.

```json
{
  "notes.apps.example.net": {
    "workspace": "00000000-0000-4000-8000-000000000001",
    "repo": "notes",
    "release": "rel-example",
    "head": "0123456789abcdef0123456789abcdef01234567",
    "directory": "public",
    "worker": true,
    "sqlite": true,
    "objects": true
  }
}
```

The loader checks the publication record, excludes demos and uses Bitbay's existing 2 MiB public-file and module allowlist. Omit `worker` for a static site. Omit `directory` for an API-only Worker. Matching public assets take precedence. The mounted release stays cached until the runtime restarts. See the [Worker and Wasm example](../../README.md#use-sqlite-object-storage-and-webassembly-in-a-bitbay-app).

The supplied `./bitbay.js` exports `wasm`, `sqlite` and `objects`. The enabled storage bindings are also available as `env.DB` and `env.BUCKET`. The SQLite subset supports prepare, bind, first, all, run, raw and transactional batch for scalar parameters. The object subset supports put, get, delete and paginated list with prefix, cursor and limit. Object payloads are limited to 8 MiB. These are partial D1 and R2 interfaces. Each repository has a separate namespace. State survives pin changes. Disabling a capability leaves the stored data intact.

Use only trusted, operator-reviewed apps. Worker processes receive an empty environment, no general outbound network and a private per-app service socket. SQL operations use a restricted SQLite authorizer. Workerd alone is unsuitable as a hostile multi-tenant sandbox. Apps share the machine's resource budget and SQLite operations can consume server CPU. Protect private routes in the app. The standalone mount is operator-managed, separate from the UI's Cloudflare MCP target.

## Integrations and storage choices

* Bitbay uses its own authenticated Git protocol by default. Git objects share the same ordered publication as branch and approval state. The optional [ObjGit gateway](../objgit/README.md) accepts `BITBAY_OBJGIT_URL`, `OBJGIT_TOKEN` and optionally `BITBAY_OBJGIT_WORKSPACE`. Enabling it adds a service and a separate backup obligation. The upstream daemon accepts anonymous traffic by default.
* The SSD journal and manifest model follows [S3 Append Proxy](https://s1liconcow.github.io/s3-append-proxy/). The default storage engine uses embedded bbolt and HashiCorp Raft. [SlateDB](https://github.com/slatedb/slatedb) provides object-backed LSM storage and caching. Bitbay already performs per-object conditional updates and relies on SQLite FTS5 and transactions. This build preserves that contract and avoids adding a Rust bridge or a second compaction and durability path. SQL images are serialized on change. Benchmark large or write-heavy workspaces before sizing a deployment.
* Linked Bitbay providers work without a model service on this host. For hosted chat set `BITBAY_AI_URL` to a chat-completions endpoint, `BITBAY_AI_MODEL` and optionally `BITBAY_AI_KEY`. The existing UI can label a custom hosted model as Vertex AI. The optional Browser Run screenshot service is absent. The offline demo, authored workflows, local providers, release archives and streaming provider logs do not require Workers AI.
* Set `BITBAY_MAIL_URL`, `BITBAY_MAIL_KEY` and `BITBAY_EMAIL_FROM` for a Resend-compatible JSON API. The local outbox has no delivery or failover guarantees. Optional `BITBAY_MAIL_SENDER` and `BITBAY_MAILBOXES` configure outbound workspace mail. Inbound email routing requires a separate receiver. GitHub OAuth uses `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. Secrets stay out of the app Worker environment.

## Verify

After building, run from the repository root

```sh
npm test
npm run test:standalone
BITBAY_TEST_SERVER=dist/bitbay-server node --test test/collaboration.browser.mjs
(cd deploy/standalone && go test -race ./... && go vet ./...)
node deploy/standalone/bench.mjs
```

The test suite launches real processes on loopback. It covers concurrent CAS, archive outages, ambiguous publication, corrupted packs, snapshot restoration, WebSockets, CLI assets, Git clone, email verification, cold S3 recovery with Miniflare, workerd bindings and three-voter leader loss before drain. The benchmark runs a new isolated directory-backed installation with SSD acknowledgment. It reports warm reads at concurrency eight and sequential chat writes. Test a real bucket, instance size and network before making latency or availability commitments.
