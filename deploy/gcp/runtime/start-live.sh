#!/bin/sh
set -eu
celld deploy /app/room --bucket "$CELLD_BUCKET"
exec celld --bucket "$CELLD_BUCKET" --listen 0.0.0.0:8090 \
  --internal-listen 127.0.0.1:8091 --advertise 127.0.0.1:8091
