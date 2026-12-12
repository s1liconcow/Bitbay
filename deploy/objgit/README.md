# ObjGit with Cloudflare R2

Bitbay can use [ObjGit](https://github.com/tigrisdata/objgit) for Git history. The Go daemon needs a host reachable from Bitbay. Its storage can stay entirely on R2. No Tigris account is required.

## Build and run

The stock daemon accepts anonymous traffic and sets a Tigris endpoint internally. The [build](build.sh) verifies the archive for [5bbce83](https://github.com/tigrisdata/objgit/tree/5bbce83c85aacbd07bbf28e95e863431cd9dbecf) and applies [a small patch](r2.patch) to share one path-style S3 client between the daemon and the Git store. The [HTTP handler](bitbay.go) requires a service bearer and restricts requests to Git smart HTTP. Keep the daemon private. Use a TLS terminator for connections from the Worker.

From the repository root, build the image and give it a dedicated private R2 bucket for this installation. Scope the R2 key to object read and write on that bucket. Keep the workspace bucket and its keys separate.

```sh
docker build -t bitbay-objgit deploy/objgit
docker run --rm -p 127.0.0.1:8096:8080 --env-file /secure/objgit.env bitbay-objgit
```

| Daemon environment variable | Value |
| --- | --- |
| `R2_ENDPOINT` | R2 S3 origin, e.g. `https://<account-id>.r2.cloudflarestorage.com` without the bucket name or trailing slash |
| `BUCKET` | Private R2 bucket for Git packs |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Bucket-scoped R2 S3 credentials |
| `OBJGIT_TOKEN` | Random shared bearer, e.g. the output of `openssl rand -hex 32` |

The image uses region `auto`, disables optional S3 checksums and runs without SSH, metrics, hooks, snapshots or LFS. Port 8080 must accept only requests from the trusted upstream. Preserve the Authorization header through the TLS terminator. An unauthenticated request to `/original/app.git/info/refs?service=git-receive-pack` should return HTTP 401.

## Switch one workspace

1. Back up the application bucket. Start with a test workspace in a separate installation or use the workspace selector. Make sure the service is reachable before enabling it.
2. **Cloudflare** — Set `BITBAY_OBJGIT_URL` to the HTTPS origin of this service and `BITBAY_OBJGIT_WORKSPACE` to the workspace ID from Bitbay's URL before the build and deploy. Add the matching `OBJGIT_TOKEN` to the Worker's private secrets file. Preserve the existing auth secret, mail settings and other bindings. Use the [normal deployment commands](../../README.md#host-bitbay). The Worker needs only the service token. R2 S3 credentials stay with the daemon.
3. **Local development** — The dev server reads the same three environment variables. Use `BITBAY_OBJGIT_URL=http://127.0.0.1:8096` with the container above. **Cloud Run** — See the [GCP settings](../gcp/README.md#2-supply-private-runtime-values). Configure both the web and job services together.
4. Compare branch SHAs before and after a clone from the existing Bitbay URL. Make a test edit, push a review branch and clone again. Check that the private bucket contains `<workspace>/<repo>/packed-refs` and pack indexes under `<workspace>/<repo>/packs/`. Omit the workspace selector to enable every workspace, including demos.

## Migration and recovery

Bitbay preserves public URLs, membership checks, provider leases, reserved branches, fast-forward rules and current transfer limits. It sends only authorized Git objects to the service. On first access to an older commit missing from ObjGit, Bitbay copies its reachable history from the existing R2 objects. Old objects are retained. Unvisited branches can still depend on them.

ObjGit stores each uploaded tip under `refs/heads/bitbay/<commit-sha>`. Bitbay reads the pack back and verifies the object IDs and complete history before publishing the branch change in the same conditional workspace write as its review state. A failed or competing update can leave an unpublished tip in the private bucket. Clients see only the logical Bitbay branches. Never let users push directly to the daemon.

Keep backups of both buckets. Before any new writes, removing the service configuration restores the original read path. After a new commit, its objects may exist only in ObjGit. Keep the service configured during a rollback and restore the same private bucket if needed. To return to loose storage, first stop writes and copy all referenced history back into the original layout. Verify each branch and pinned commit before disabling ObjGit. Disabling the service alone does not copy data back.

## Verify locally

Run `npm ci` and `npm run test:objgit` on Linux with Go 1.26.3 or later, Git, curl, tar and sha256sum. The integration test uses a real patched daemon and Miniflare's local R2 S3 API with disposable credentials. It checks migration, cold reads after restart, workspace isolation, competing edits, provider pushes, reviews, releases and GitHub sync. The ordinary `npm test` suite runs without Go or an external service.
