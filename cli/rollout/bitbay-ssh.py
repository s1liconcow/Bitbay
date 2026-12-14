#!/usr/bin/env python3
"""Install outside the document root on a Unix host with a dedicated deploy user."""
import base64
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from urllib.request import urlopen
import zipfile

# Edit for this host. Serve only ROOT/current as static content, without CGI.
ROOT = Path.home() / "site"
LIVE = "http://127.0.0.1:3000/"
PREFIX = "source/public/"


def require(condition):
    if not condition:
        raise ValueError("Check the expected release and site state")


def stage(request, version, current):
    raw = base64.b64decode(request["archiveBase64"], validate=True)
    require(hashlib.sha256(raw).hexdigest() == request["sha256"])
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp, zipfile.ZipFile(io.BytesIO(raw)) as archive:
        site = Path(tmp) / "public"
        for entry in archive.infolist():
            if not entry.filename.startswith(PREFIX) or entry.is_dir():
                continue
            parts = entry.filename[len(PREFIX):].split("/")
            require(all(part and not part.startswith(".") and "\\" not in part for part in parts))
            require(entry.compress_type == zipfile.ZIP_STORED)
            path = site.joinpath(*parts)
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as out:
                out.write(archive.read(entry))
        require((site / "index.html").stat().st_size > 0)
        (site / "bitbay-version.txt").write_text(version)
        dest = ROOT / version
        if not dest.exists():
            (Path(tmp) / "previous").write_text(current)
            (Path(tmp) / "sha256").write_text(request["sha256"])
            # The web server needs search permission on this directory.
            Path(tmp).chmod(0o711)
            os.rename(tmp, dest)
        require((dest / "sha256").read_text() == request["sha256"])


def main():
    operation = sys.argv[1]
    request = json.load(sys.stdin)
    version = request["releaseId"] if operation == "stage" else request["deploymentId"]
    require(re.fullmatch(r"rel-[a-f0-9-]{12}", version))
    ROOT.mkdir(exist_ok=True)
    with (ROOT / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        link = ROOT / "current"
        current = os.readlink(link).split("/")[0] if link.is_symlink() else ""
        require(not current or re.fullmatch(r"rel-[a-f0-9-]{12}", current))
        site = ROOT / version / "public"
        if operation == "stage":
            stage(request, version, current)
        elif operation == "check":
            percent = 100 if current == version else 0
            healthy = (site / "index.html").is_file()
            if percent:
                try:
                    with urlopen(LIVE + "bitbay-version.txt", timeout=5) as res:
                        healthy = healthy and res.read(128).decode() == version
                    with urlopen(LIVE, timeout=5) as res:
                        healthy = healthy and res.status == 200 and bool(res.read(1))
                except OSError:
                    healthy = False
            return dict(deploymentId=version, percent=percent, healthy=healthy)
        elif operation in ("promote", "rollback"):
            previous = (site.parent / "previous").read_text()
            require(current in (previous, version) and request["percent"] == 100)
            if operation == "rollback":
                require(previous and (ROOT / previous / "public/index.html").is_file())
                version = previous
            if current != version:
                with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
                    swap = Path(tmp) / "new"
                    swap.symlink_to(version + "/public")
                    os.replace(swap, link)
        else:
            raise ValueError("Unknown operation")
        return dict(deploymentId=version)


if __name__ == "__main__":
    print(json.dumps(main()))
