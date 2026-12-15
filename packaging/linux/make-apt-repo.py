#!/usr/bin/env python3
"""Builds the signed APT repository for the .deb files given on the command line.

    packaging/linux/make-apt-repo.py <out-dir> <file.deb> [<file.deb> ...]

The layout is a flat single-component repository for Ubuntu 24.04 (noble),
which is what GitHub Pages can serve:

    <out-dir>/key.asc
    <out-dir>/pool/main/s/<package>/<file>.deb
    <out-dir>/dists/noble/main/binary-<arch>/Packages(.gz)
    <out-dir>/dists/noble/Release, InRelease

Signing is done with the GPG key named by APT_GPG_KEY (fingerprint or email).
Re-running the script rebuilds the indexes from scratch over whatever .debs
are passed, so the caller keeps each arch's .deb in a directory and passes
both.

Ubuntu reads `InRelease` first; `Release` is kept for signing-key inspection.
"""
import email.utils
import gzip
import hashlib
import os
import shutil
import subprocess
import sys
from pathlib import Path

SUITE = "noble"
COMPONENT = "main"
ORIGIN = "cYoren"
LABEL = "cYoren APT"
DESCRIPTION = "Debian packages for cYoren's open-source apps"


def field_data(path: Path) -> dict:
    out = subprocess.run(
        ["dpkg-deb", "-f", str(path), "Package", "Version", "Architecture",
         "Section", "Priority", "Maintainer", "Installed-Size", "Depends",
         "Recommends", "Homepage", "Description"],
        check=True, capture_output=True, text=True).stdout
    fields = {}
    key = None
    for line in out.splitlines():
        if line[:1] in (" ", "\t") and key == "Description":
            fields[key] += "\n" + line
            continue
        k, _, v = line.partition(": ")
        if k == "Description":
            key = k
            fields[k] = v
        elif k:
            fields[k] = v
    return fields


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    args = sys.argv[1:]
    if len(args) < 2:
        print(__doc__)
        return 2
    out = Path(args[0])
    debs = [Path(p) for p in args[1:]]

    key = os.environ.get("APT_GPG_KEY")
    if not key:
        print("APT_GPG_KEY not set: aborted before touching the repository", file=sys.stderr)
        return 1
    probe = subprocess.run(["gpg", "--batch", "--list-secret-keys", key],
                           capture_output=True, text=True)
    if probe.returncode != 0 or not probe.stdout.strip():
        print(f"APT_GPG_KEY {key!r} not found in the GPG keyring: aborted",
              file=sys.stderr)
        return 1

    out.mkdir(parents=True, exist_ok=True)
    dists_tmp = out / f"dists.tmp.{os.getpid()}"
    if dists_tmp.exists():
        shutil.rmtree(dists_tmp)
    dists = dists_tmp / SUITE
    (dists / COMPONENT).mkdir(parents=True, exist_ok=True)

    by_arch: dict[str, list[str]] = {}
    for deb in debs:
        f = field_data(deb)
        arch = f["Architecture"]
        pkg = f["Package"]
        pool = out / "pool" / COMPONENT / pkg[0] / pkg
        pool.mkdir(parents=True, exist_ok=True)
        target = pool / deb.name
        shutil.copy2(deb, target)
        entry = [f"{k}: {v}" for k, v in f.items()]
        entry.append(f"Filename: pool/{COMPONENT}/{pkg[0]}/{pkg}/{deb.name}")
        entry.append(f"Size: {target.stat().st_size}")
        entry.append(f"SHA256: {sha256(target)}")
        by_arch.setdefault(arch, []).append("\n".join(entry) + "\n")

    md5_lines = []
    sha_lines = []
    for arch, entries in sorted(by_arch.items()):
        binary = dists / COMPONENT / f"binary-{arch}"
        binary.mkdir(parents=True, exist_ok=True)
        packages = ("\n".join(entries)).encode()
        (binary / "Packages").write_bytes(packages)
        gz = gzip.compress(packages, mtime=0)
        (binary / "Packages.gz").write_bytes(gz)
        for name, data in (("Packages", packages), ("Packages.gz", gz)):
            rel = f"{COMPONENT}/binary-{arch}/{name}"
            md5_lines.append(f" {hashlib.md5(data).hexdigest()} {len(data):>8} {rel}\n")
            sha_lines.append(f" {hashlib.sha256(data).hexdigest()} {len(data):>8} {rel}\n")

    release = (
        f"Origin: {ORIGIN}\n"
        f"Label: {LABEL}\n"
        f"Suite: {SUITE}\n"
        f"Codename: {SUITE}\n"
        f"Date: {email.utils.formatdate(usegmt=True)}\n"
        f"Architectures: {' '.join(sorted(by_arch))}\n"
        f"Components: {COMPONENT}\n"
        f"Description: {DESCRIPTION}\n"
        "MD5Sum:\n" + "".join(md5_lines) +
        "SHA256:\n" + "".join(sha_lines)
    )
    (dists / "Release").write_text(release)

    subprocess.run(["gpg", "--batch", "--yes", "--local-user", key,
                    "--clearsign", "--output", str(dists / "InRelease"),
                    str(dists / "Release")], check=True)
    keyring = subprocess.run(["gpg", "--batch", "--armor", "--export", key],
                             check=True, capture_output=True)
    (out / "key.asc").write_bytes(keyring.stdout)

    final = out / "dists"
    old = out / f"dists.old.{os.getpid()}"
    if final.exists():
        final.rename(old)
    dists_tmp.rename(final)
    if old.exists():
        shutil.rmtree(old)
    print(f"wrote {out} with {len(debs)} package(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
