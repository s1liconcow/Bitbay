#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test "$(uname -sm)" = 'Linux x86_64' || { echo 'Build on Linux x86-64' >&2; exit 1; }
node -e "if (!require('node:sqlite').DatabaseSync.prototype.serialize) throw Error('Use Node 24.22.3+ with SQLite serialize and deserialize')"
if [[ ${1:-} != "--reuse-cli" ]]; then npm run build:cli; fi
npm run build
test -s dist/assets/cli/latest.json
cd deploy/standalone
mkdir -p payload
node build.mjs
tar --sort=name --mtime=@0 --owner=0 --group=0 -C payload -cf - app.cjs node workerd br.json NOTICES.txt -C "$(pwd)/../../dist" assets | gzip -n -3 > payload/server.tar.gz
CGO_ENABLED=0 go build -mod=readonly -tags bundled -trimpath -ldflags "-s -w -X main.version=$(git rev-parse --short=12 HEAD 2>/dev/null || echo source)$(git diff --quiet HEAD 2>/dev/null || echo +local)" -o ../../dist/bitbay-server .
../../dist/bitbay-server -version
sha256sum ../../dist/bitbay-server
