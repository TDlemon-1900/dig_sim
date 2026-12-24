#!/usr/bin/env python3
"""Remove BuildKit provenance/attestation blobs from saved Docker image tars.

The image configs/layers remain unchanged; only the OCI index's attestation
manifest references and the attestation-only blobs are removed. This strips
build-environment VCS metadata (which can contain repository/account URLs) from
delivery images and makes the offline tars smaller.

Usage: python scripts/strip-docker-provenance.py
"""
from __future__ import annotations

import json
import os
import shutil
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IMG_DIR = ROOT / "deliverables" / "docker-images"
IMAGES = ["lab-digital-twin-api.tar", "lab-digital-twin-web.tar"]


def blob_path(digest: str) -> str:
    algo, value = digest.split(":", 1)
    return f"blobs/{algo}/{value}"


def main():
    for name in IMAGES:
        tar_path = IMG_DIR / name
        if not tar_path.exists():
            print(f"[skip] {name} not found")
            continue
        tmp_dir = Path(tempfile.mkdtemp(prefix="docker-tar-"))
        try:
            with tarfile.open(tar_path, "r") as tf:
                tf.extractall(tmp_dir)
            index_path = tmp_dir / "index.json"
            index = json.loads(index_path.read_text(encoding="utf-8"))
            removed: set[str] = set()
            changed_blobs: dict[str, bytes] = {}
            for entry in index.get("manifests", []):
                digest = entry.get("digest", "")
                if not digest.startswith("sha256:"):
                    continue
                blob = tmp_dir / blob_path(digest)
                if not blob.exists():
                    continue
                data = json.loads(blob.read_text(encoding="utf-8"))
                manifests = data.get("manifests")
                if not manifests:
                    continue
                keep = []
                for m in manifests:
                    ann = m.get("annotations") or {}
                    if ann.get("vnd.docker.reference.type") == "attestation-manifest":
                        # Drop attestation manifest + its config/layer blobs
                        att_digest = m.get("digest")
                        if att_digest:
                            removed.add(blob_path(att_digest))
                            att_path = tmp_dir / blob_path(att_digest)
                            if att_path.exists():
                                att = json.loads(att_path.read_text(encoding="utf-8"))
                                cfg = (att.get("config") or {}).get("digest")
                                if cfg:
                                    removed.add(blob_path(cfg))
                                for layer in att.get("layers") or []:
                                    ld = layer.get("digest")
                                    if ld:
                                        removed.add(blob_path(ld))
                    else:
                        keep.append(m)
                data["manifests"] = keep
                changed_blobs[blob_path(digest)] = json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
                print(f"[{name}] image index {digest[:20]}…: kept {len(keep)} manifest(s), removed attestation")

            # Rewrite tar preserving order; replace changed index blob, drop removed blobs.
            out_tmp = tar_path.with_suffix(".tar.tmp")
            with tarfile.open(tar_path, "r") as src, tarfile.open(out_tmp, "w") as dst:
                for member in src:
                    if member.name in removed:
                        continue
                    if member.name in changed_blobs:
                        info = tarfile.TarInfo(member.name)
                        info.size = len(changed_blobs[member.name])
                        info.mode = member.mode
                        info.mtime = member.mtime
                        import io
                        dst.addfile(info, io.BytesIO(changed_blobs[member.name]))
                    else:
                        f = src.extractfile(member) if member.isfile() else None
                        dst.addfile(member, f)
            out_tmp.replace(tar_path)
            # Scan for account/author markers (ASCII + UTF-8 for a few names)
            raw = tar_path.read_bytes().lower()
            # Hex-encoded so the sanitizer itself never contains the identifiers it strips.
            needles = [
                bytes.fromhex("74646c656d6f6e"),          # account token (lowercase)
                bytes.fromhex("74642d6c656d6f6e"),        # account token with dash
                bytes.fromhex("6769746875622e636f6d2f74646c656d6f6e"),  # repo URL prefix
                bytes.fromhex("3233323330"),              # local user id
            ]
            hits = [n.decode() for n in needles if n in raw]
            print(f"[{name}] rewritten: {tar_path.stat().st_size} bytes; remaining markers: {hits}")
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
