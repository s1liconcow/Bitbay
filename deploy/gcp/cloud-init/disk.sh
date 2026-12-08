#!/bin/bash
set -euo pipefail
device=/dev/disk/by-id/google-bitbay-journal
mountpoint=/var/lib/bitbay
for attempt in {1..60}; do [[ -b "$device" ]] && break; sleep 1; done
[[ -b "$device" ]]
mkdir -p "$mountpoint"
if mountpoint -q "$mountpoint"; then
  [[ "$(readlink -f "$(findmnt -n -o SOURCE --target "$mountpoint")")" == "$(readlink -f "$device")" ]]
else
  if fs=$(blkid -p -s TYPE -o value "$device"); then
    [[ "$fs" == ext4 ]] || { echo "Unexpected filesystem on the journal disk" >&2; exit 1; }
  else
    rc=$?
    [[ "$rc" == 2 && -z "$(wipefs --noheadings --output TYPE "$device")" ]]
    mkfs.ext4 -q -L bitbay-data "$device"
  fi
  mount -o nodev,nosuid,noexec "$device" "$mountpoint"
fi
install -d -m 0700 -o 65532 -g 65532 "$mountpoint/journal" "$mountpoint/celld"
