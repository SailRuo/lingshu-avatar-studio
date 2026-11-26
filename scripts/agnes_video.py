#!/usr/bin/env python3
"""用 Agnes Video（图生视频）把一张立绘"演"成一段绿幕视频。

用法：
  python scripts/agnes_video.py --image 绿幕立绘.png --prompt "..." --seconds 5 --out out.mp4
Key 读取顺序：环境变量 AGNES_API_KEY → App 数据库 secrets 表（agnes）
"""
from __future__ import annotations
import base64, json, mimetypes, os, sqlite3, sys, time
from pathlib import Path
import requests

BASE = "https://apihub.agnes-ai.com/v1"
MODEL = "agnes-video-2.5-flash"
DB = Path.home()/"Library/Application Support/com.lingshu.avatarstudio/avatar-studio.db"

def key() -> str:
    k = os.environ.get("AGNES_API_KEY", "").strip()
    if k: return k
    cache = Path.home()/".agnes_key"     # 本机保存，chmod 600，不进仓库
    if cache.is_file():
        k = cache.read_text().strip()
        if k: return k
    if DB.is_file():
        conn = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
        row = conn.execute("SELECT value FROM secrets WHERE key='agnes'").fetchone()
        conn.close()
        if row and row[0].strip(): return row[0].strip()
    raise SystemExit("没有 AGNES_API_KEY：先 export AGNES_API_KEY=... 或在 App 里配置 Agnes")

def data_uri(p: Path) -> str:
    mime = mimetypes.guess_type(p.name)[0] or "image/png"
    return f"data:{mime};base64," + base64.b64encode(p.read_bytes()).decode()

def main() -> int:
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=True, type=Path, help="首帧")
    ap.add_argument("--last", type=Path, default=None, help="尾帧（给同一张图就首尾一致，便于切换）")
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--seconds", default="5")
    ap.add_argument("--ratio", default="3:4")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--timeout", type=int, default=900)
    a = ap.parse_args()
    k = key()
    body = {
        "model": MODEL, "prompt": a.prompt, "seconds": a.seconds,
        "mode": "keyframe", "size": "720P", "aspect_ratio": a.ratio,
        "first_frame": data_uri(a.image),
    }
    if a.last is not None:
        body["last_frame"] = data_uri(a.last)
    r = None
    for attempt in range(12):          # 队列满时等一等再试
        r = requests.post(f"{BASE}/videos", headers={"Authorization": f"Bearer {k}",
                          "Content-Type": "application/json"}, json=body, timeout=120)
        if r.status_code < 400:
            break
        if "queue" in r.text.lower() or r.status_code == 503:
            wait = 20 + attempt*10
            print(f"  队列满，{wait}s 后重试（{attempt+1}/12）", flush=True)
            time.sleep(wait)
            continue
        break
    if r.status_code >= 400:
        raise SystemExit(f"创建失败 {r.status_code}: {r.text[:500]}")
    j = r.json()
    vid = j.get("video_id") or j.get("id")
    print("video_id:", vid, flush=True)
    t0 = time.time()
    while time.time() - t0 < a.timeout:
        time.sleep(3)
        q = requests.get("https://apihub.agnes-ai.com/agnesapi",
                         params={"video_id": vid, "model_name": MODEL},
                         headers={"Authorization": f"Bearer {k}"}, timeout=60).json()
        st = q.get("status")
        print("  status:", st, q.get("progress"), flush=True)
        if st == "completed":
            url = q.get("url")
            a.out.parent.mkdir(parents=True, exist_ok=True)
            a.out.write_bytes(requests.get(url, timeout=300).content)
            print("saved", a.out, a.out.stat().st_size, "bytes")
            return 0
        if st == "failed":
            raise SystemExit(f"任务失败: {json.dumps(q, ensure_ascii=False)[:500]}")
    raise SystemExit("超时")

if __name__ == "__main__":
    raise SystemExit(main())
