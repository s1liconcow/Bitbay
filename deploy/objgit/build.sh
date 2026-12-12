#!/bin/sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
dest=${1:-"$here/../../dist/objgit"}
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)
src=$(mktemp -d)
trap 'rm -rf "$src"' EXIT
cd "$src"
rev=5bbce83c85aacbd07bbf28e95e863431cd9dbecf
curl -fsSL "https://codeload.github.com/tigrisdata/objgit/tar.gz/$rev" -o objgit.tar.gz
echo 'f35293588e728c4b40422a95ad37958c020b679ec9c48a002dccca29669a200e  objgit.tar.gz' | sha256sum -c -
tar -xzf objgit.tar.gz --strip-components=1
git apply --unidiff-zero "$here/r2.patch"
cp "$here/bitbay.go" cmd/objgitd/
cp LICENSE "$dest/LICENSE"
CGO_ENABLED=0 go build -buildvcs=false -mod=readonly -trimpath -ldflags="-s -w" -o "$dest/objgitd" ./cmd/objgitd
