#!/usr/bin/env python3
"""Generate or edit an image with the project's configured SenseNova provider.

The API key is read from Avatar Studio's local SQLite secrets table and is
never printed. Output is written as a PNG.
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import sqlite3
import sys
import time
from pathlib import Path

import requests
from PIL import Image

DB = Path.home() / "Library/Application Support/com.lingshu.avatarstudio/avatar-studio.db"
BASE = "https://token.sensenova.cn/v1"
MODEL = "sensenova-u1.5-lite"


def read_key() -> str:
    conn = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    try:
        row = conn.execute("SELECT value FROM secrets WHERE key='sensenova'").fetchone()
    finally:
        conn.close()
    if not row or not row[0].strip():
        raise SystemExit("SenseNova key is not configured in Avatar Studio")
    return row[0].strip()


def data_url(path: Path) -> str:
    mime = mimetypes.guess_type(path.name)[0] or "image/png"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def extract_image(payload: dict, out: Path) -> None:
    item = (payload.get("data") or [{}])[0]
    if item.get("b64_json"):
        out.write_bytes(base64.b64decode(item["b64_json"]))
    elif item.get("url"):
        r = requests.get(item["url"], timeout=180)
        r.raise_for_status()
        out.write_bytes(r.content)
    else:
        raise RuntimeError("no image in response: " + json.dumps(payload)[:1000])


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--prompt-file", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--size", default="2048x2048")
    ap.add_argument("--image", action="append", default=[], help="reference image path; repeatable")
    ap.add_argument("--model", default=MODEL)
    ap.add_argument("--prompt-extend", action="store_true")
    ap.add_argument("--seed", type=int)
    args = ap.parse_args()

    prompt = Path(args.prompt_file).read_text()
    out = Path(args.out)
    body = {
        "model": args.model,
        "prompt": prompt,
        "size": args.size,
        "response_format": "b64_json",
        "watermark": False,
        "prompt_extend": bool(args.prompt_extend),
    }
    if args.seed is not None:
        body["seed"] = args.seed
    endpoint = "/images/generations"
    if args.image:
        endpoint = "/images/edits"
        body["images"] = [{"image_url": data_url(Path(p))} for p in args.image]

    headers = {"Authorization": f"Bearer {read_key()}", "Content-Type": "application/json"}
    t0 = time.time()
    r = requests.post(BASE + endpoint, headers=headers, json=body, timeout=600)
    if r.status_code >= 400:
        print(f"HTTP {r.status_code}: {r.text[:2000]}", file=sys.stderr)
        sys.exit(2)
    payload = r.json()
    out.parent.mkdir(parents=True, exist_ok=True)
    extract_image(payload, out)
    with Image.open(out) as im:
        print(f"saved {out} {im.size} {im.mode} in {time.time()-t0:.1f}s")


if __name__ == "__main__":
    main()
