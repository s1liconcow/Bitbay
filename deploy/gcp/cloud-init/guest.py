#!/usr/bin/python3
"""Fetch runtime credentials using the VM identity and run a digest-pinned container."""
import base64
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.request import Request, urlopen

cfg = json.loads(Path("/etc/bitbay/guest.json").read_text())
service = sys.argv[1]
if service not in ("append", "live"):
    raise SystemExit("Unknown service")
image = cfg["images"][service]

def read_json(url, headers):
    with urlopen(Request(url, headers=headers), timeout=20) as reply:
        return json.load(reply)

def access_token():
    return read_json("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
                     {"Metadata-Flavor": "Google"})["access_token"]

def secret(name, token):
    resource = f'{cfg["project"]}/secrets/{cfg["name"]}-{name}/versions/{cfg["secret_version"]}'
    encoded = read_json("https://secretmanager.googleapis.com/v1/projects/" + resource + ":access",
                        {"Authorization": "Bearer " + token})["payload"]["data"]
    value = base64.b64decode(encoded, validate=True).decode().rstrip("\r\n")
    if not value or any(c in value for c in ("\r", "\n", "\0")):
        raise ValueError("Invalid single-line secret: " + name)
    return value

token = access_token()
if subprocess.run(["docker", "image", "inspect", image], stdout=subprocess.DEVNULL,
                  stderr=subprocess.DEVNULL).returncode:
    with tempfile.TemporaryDirectory(dir="/run") as auth:
        docker = ["docker", "--config", auth]
        subprocess.run(docker + ["login", "-u", "oauth2accesstoken", "--password-stdin", image.split("/")[0]],
                       input=token.encode(), check=True, stdout=subprocess.DEVNULL)
        subprocess.run(docker + ["pull", image], check=True)

runtime = Path("/run/bitbay-" + service)
runtime.mkdir(mode=0o700, exist_ok=True)
args = ["docker", "run", "--rm", "--network=host", "--user=65532:65532", "--read-only",
        "--tmpfs=/tmp", "--cap-drop=ALL", "--security-opt=no-new-privileges",
        "--name=bitbay-" + service]
if service == "append":
    endpoint = "https://" + cfg["account"] + ".r2.cloudflarestorage.com"
    identity = json.dumps([endpoint, cfg["bucket"], cfg["prefix"]])
    marker = Path("/var/lib/bitbay/.append-archive")
    if marker.exists() and marker.read_text() != identity:
        raise SystemExit("The attached journal belongs to another archive. Restore the original configuration.")
    if not marker.exists():
        with marker.open("x") as f:
            f.write(identity)
            f.flush()
            os.fsync(f.fileno())
    env = {"AWS_ACCESS_KEY_ID": secret("trace-access-key", token),
           "AWS_SECRET_ACCESS_KEY": secret("trace-secret-key", token),
           "APPEND_BEARER_TOKEN": secret("trace-bearer", token),
           "APPEND_S3_ENDPOINT": endpoint, "APPEND_S3_BUCKET": cfg["bucket"],
           "APPEND_PREFIX": cfg["prefix"], "AWS_REGION": "auto"}
    if len(env["APPEND_BEARER_TOKEN"]) < 32:
        raise ValueError("Use at least 32 characters for the trace bearer")
    envfile = runtime / "proxy.env"
    with envfile.open("w", opener=lambda p, f: os.open(p, f, 0o600)) as f:
        f.writelines(k + "=" + v + "\n" for k, v in env.items())
    args += ["--env-file", str(envfile), "-v", "/var/lib/bitbay/journal:/journal", image,
             "--listen", "0.0.0.0:8080", "--ssd-dir", "/journal"]
else:
    args += ["-v", "/var/lib/bitbay/celld:/state", "-e", "CELLD_WATCH=/state/watch",
             "-e", "CELLD_BUCKET=gs://" + cfg["fleet_bucket"], "--entrypoint", "/bin/sh",
             image, "/app/deploy/gcp/runtime/start-live.sh"]
os.execvp(args[0], args)
