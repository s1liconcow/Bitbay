#!/bin/sh
# Keep the installation in a single block so a truncated curl response can't start it.
{
set -eu
version="${BITBAY_VERSION:-__BITBAY_VERSION__}"
if ! printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "Invalid BITBAY_VERSION" >&2
  exit 1
fi
case "$(uname -s)" in
  Darwin) os=darwin;;
  Linux) os=linux;;
  *) echo "Supported platforms are macOS, Linux and Windows PowerShell. See __BITBAY_ORIGIN__/cli" >&2; exit 1;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=amd64;;
  arm64|aarch64) arch=arm64;;
  *) echo "Bitbay requires an x86-64 or ARM64 processor." >&2; exit 1;;
esac
destination="${BITBAY_INSTALL_DIR:-${HOME}/.local/bin}"
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT HUP INT TERM
archive="bitbay_${version}_${os}_${arch}.tar.gz"
base="__BITBAY_DOWNLOAD_ORIGIN__/cli/v${version}"
printf 'Downloading Bitbay %s for %s/%s…\n' "$version" "$os" "$arch"
curl -fLsS "$base/$archive" -o "$temp/$archive"
curl -fLsS "$base/checksums.txt" -o "$temp/checksums.txt"
expected="$(awk -v name="$archive" '$2 == name {print $1}' "$temp/checksums.txt")"
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$temp/$archive" | awk '{print $1}')"
else
  actual="$(shasum -a 256 "$temp/$archive" | awk '{print $1}')"
fi
[ -n "$expected" ] && [ "$actual" = "$expected" ] || { echo "Checksum verification failed." >&2; exit 1; }
tar -xzf "$temp/$archive" -C "$temp" bitbay
mkdir -p "$destination"
install -m 755 "$temp/bitbay" "$destination/bitbay"
printf '\nBitbay %s installed in %s\n' "$version" "$destination"
case ":$PATH:" in
  *":$destination:"*) ;;
  *) printf 'Add Bitbay to this shell and your shell profile with\n  export PATH="%s:$PATH"\n' "$destination";;
esac
printf '\nCreate a token in Providers > Link provider, then run\n  bitbay auth login --url __BITBAY_ORIGIN__\n  bitbay status\n\nRun bitbay setup for the full guide.\n'
}
