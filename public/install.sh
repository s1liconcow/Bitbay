#!/bin/sh
set -eu
version="${BITBAY_VERSION:-0.1.0}"
case "$version" in *[!0-9.]*|'') echo "Invalid BITBAY_VERSION" >&2; exit 1;; esac
case "$(uname -s)" in Darwin) os=darwin;; Linux) os=linux;; *) echo "Use install.ps1 on Windows." >&2; exit 1;; esac
case "$(uname -m)" in x86_64|amd64) arch=amd64;; arm64|aarch64) arch=arm64;; *) echo "Unsupported architecture." >&2; exit 1;; esac
destination="${BITBAY_INSTALL_DIR:-${HOME}/.local/bin}"
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT HUP INT TERM
archive="bitbay_${version}_${os}_${arch}.tar.gz"
base="https://github.com/s1liconcow/Bitbay/releases/download/cli%2Fv${version}"
curl -fLsS "$base/$archive" -o "$temp/$archive"
curl -fLsS "$base/checksums.txt" -o "$temp/checksums.txt"
expected="$(awk -v name="$archive" '$2 == name {print $1}' "$temp/checksums.txt")"
if command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum "$temp/$archive" | awk '{print $1}')"; else actual="$(shasum -a 256 "$temp/$archive" | awk '{print $1}')"; fi
[ -n "$expected" ] && [ "$actual" = "$expected" ] || { echo "Checksum verification failed." >&2; exit 1; }
tar -xzf "$temp/$archive" -C "$temp" bitbay
mkdir -p "$destination"
install -m 755 "$temp/bitbay" "$destination/bitbay"
printf '\nBitbay %s installed in %s\n' "$version" "$destination"
case ":$PATH:" in *":$destination:"*) ;; *) printf 'Add this directory to PATH: %s\n' "$destination";; esac
printf 'Next: bitbay auth login, then bitbay mission --watch\n'
