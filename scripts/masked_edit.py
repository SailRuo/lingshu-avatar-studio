#!/usr/bin/env python3
"""带掩码的图像编辑（局部重绘）：只改掩码里的区域，其余像素保持原样。

为什么需要它：做多帧动作时，普通"图生图"会把脸、头发、领子一起重画，帧与帧对不齐，
翻页就抖。带掩码的接口只动白色区域，其它地方原样返回，帧才能对齐。

支持：
  dashscope  阿里云百炼 万相 wanx2.1-imageedit（function=description_edit_with_mask）
  openai     OpenAI gpt-image-1 /v1/images/edits（mask 参数）

Key 的读取顺序（不会打印、不会写进任何文件）：
  1. 环境变量 DASHSCOPE_API_KEY / OPENAI_API_KEY
  2. App 自己的数据库 secrets 表（key = dashscope / openai），和商汤那条一样

用法：
  python scripts/masked_edit.py --provider dashscope \
      --image 交付/dfy-job/work/大肥鱼/A0-base.png \
      --mask  /tmp/arm-mask.png \
      --prompt "把举起的手臂改成向左倾斜 12 度，其余不变" \
      --out /tmp/out.png
  # 只检查掩码和请求体、不真的调用：
  python scripts/masked_edit.py ... --dry-run
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
import sqlite3
import sys
import time
from pathlib import Path

import requests
from PIL import Image

DB = Path.home() / "Library/Application Support/com.lingshu.avatarstudio/avatar-studio.db"
DASHSCOPE_HOST = "https://dashscope.aliyuncs.com"


def key_from_db(*names: str) -> str:
    if not DB.is_file():
        return ""
    conn = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    try:
        for name in names:
            row = conn.execute("SELECT value FROM secrets WHERE key=?", (name,)).fetchone()
            if row and row[0].strip():
                return row[0].strip()
    finally:
        conn.close()
    return ""


def data_url(path: Path) -> str:
    mime = mimetypes.guess_type(path.name)[0] or "image/png"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def check_mask(mask_path: Path, image_path: Path) -> dict:
    """掩码必须是纯黑白，尺寸跟原图一致；返回统计。"""
    mask = Image.open(mask_path).convert("L")
    img = Image.open(image_path)
    if mask.size != img.size:
        raise SystemExit(f"掩码尺寸 {mask.size} 和原图 {img.size} 不一致（接口要求一致）")
    lo, hi = mask.getextrema()
    if lo > 8 or hi < 247:
        raise SystemExit(f"掩码不是纯黑白（min={lo}, max={hi}）：白色=要改，黑色=不动")
    import numpy as np
    a = np.asarray(mask)
    white = int((a > 127).sum())
    return {"size": mask.size, "white_px": white,
            "white_pct": round(white / a.size * 100, 2)}


def run_dashscope(image: Path, mask: Path, prompt: str, out: Path, model: str,
                  key: str, timeout: int) -> Path:
    url = f"{DASHSCOPE_HOST}/api/v1/services/aigc/image2image/image-synthesis"
    body = {
        "model": model,
        "input": {
            "function": "description_edit_with_mask",
            "prompt": prompt,
            "base_image_url": data_url(image),
            "mask_image_url": data_url(mask),
        },
        "parameters": {"n": 1},
    }
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json",
               "X-DashScope-Async": "enable"}
    resp = requests.post(url, headers=headers, json=body, timeout=120)
    try:
        payload = resp.json()
    except ValueError:
        payload = {"raw": resp.text[:400]}
    if resp.status_code >= 400 or "task_id" not in json.dumps(payload):
        raise SystemExit(f"创建任务失败（{resp.status_code}）：{json.dumps(payload, ensure_ascii=False)[:600]}")
    task_id = payload["output"]["task_id"]
    print(f"task_id={task_id}", flush=True)

    deadline = time.time() + timeout
    while time.time() < deadline:
        time.sleep(3)
        r = requests.get(f"{DASHSCOPE_HOST}/api/v1/tasks/{task_id}",
                         headers={"Authorization": f"Bearer {key}"}, timeout=60)
        data = r.json()
        status = data.get("output", {}).get("task_status")
        if status == "SUCCEEDED":
            results = data["output"].get("results") or []
            if not results or "url" not in results[0]:
                raise SystemExit(f"任务成功但没有图片：{json.dumps(data, ensure_ascii=False)[:400]}")
            img = requests.get(results[0]["url"], timeout=180)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(img.content)
            return out
        if status in ("FAILED", "CANCELED", "UNKNOWN"):
            raise SystemExit(f"任务失败：{json.dumps(data, ensure_ascii=False)[:600]}")
    raise SystemExit(f"等待超时（{timeout}s）")


def run_openai(image: Path, mask: Path, prompt: str, out: Path, model: str,
               key: str, timeout: int) -> Path:
    url = "https://api.openai.com/v1/images/edits"
    files = {
        "image": (image.name, image.read_bytes(), mimetypes.guess_type(image.name)[0] or "image/png"),
        "mask": (mask.name, mask.read_bytes(), mimetypes.guess_type(mask.name)[0] or "image/png"),
    }
    data = {"model": model, "prompt": prompt, "n": "1", "size": "1024x1024"}
    resp = requests.post(url, headers={"Authorization": f"Bearer {key}"},
                         files=files, data=data, timeout=timeout)
    if resp.status_code >= 400:
        raise SystemExit(f"OpenAI 返回 {resp.status_code}：{resp.text[:400]}")
    payload = resp.json()
    item = (payload.get("data") or [{}])[0]
    out.parent.mkdir(parents=True, exist_ok=True)
    if item.get("b64_json"):
        out.write_bytes(base64.b64decode(item["b64_json"]))
        return out
    if item.get("url"):
        out.write_bytes(requests.get(item["url"], timeout=180).content)
        return out
    raise SystemExit(f"没有返回图片：{json.dumps(payload, ensure_ascii=False)[:400]}")


def verify(base: Path, edited: Path, mask: Path) -> dict:
    """掩码外应几乎不变（说明只改了该改的地方），掩码内应有明显变化。"""
    import numpy as np
    size = Image.open(edited).size
    b = np.asarray(Image.open(base).convert("RGB").resize(size, Image.LANCZOS), np.int16)
    e = np.asarray(Image.open(edited).convert("RGB"), np.int16)
    m = np.asarray(Image.open(mask).convert("L").resize(size, Image.NEAREST)) > 127
    d = np.abs(e - b).max(2)
    return {"outside_mean": round(float(d[~m].mean()), 3) if (~m).any() else 0,
            "outside_p99": int(np.percentile(d[~m], 99)) if (~m).any() else 0,
            "outside_changed_pct": round(float((d[~m] > 8).mean() * 100), 2) if (~m).any() else 0,
            "inside_mean": round(float(d[m].mean()), 2) if m.any() else 0}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="带掩码的图像编辑")
    ap.add_argument("--provider", choices=["dashscope", "openai"], default="dashscope")
    ap.add_argument("--image", required=True, type=Path)
    ap.add_argument("--mask", required=True, type=Path)
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--model", default="")
    ap.add_argument("--timeout", type=int, default=300)
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)

    info = check_mask(a.mask, a.image)
    print(json.dumps({"mask": info}, ensure_ascii=False))
    if a.dry_run:
        print(json.dumps({"dryRun": True, "provider": a.provider, "prompt": a.prompt,
                          "image": str(a.image), "mask": str(a.mask),
                          "model": a.model or ("wanx2.1-imageedit" if a.provider == "dashscope" else "gpt-image-1")},
                         ensure_ascii=False))
        return 0

    if a.provider == "dashscope":
        key = os.environ.get("DASHSCOPE_API_KEY", "").strip() or key_from_db("dashscope")
    else:
        key = os.environ.get("OPENAI_API_KEY", "").strip() or key_from_db("openai")
    if not key:
        raise SystemExit("没有找到 API Key：设置环境变量，或在 App 的「服务商」里填一次（存在本机）")

    model = a.model or ("wanx2.1-imageedit" if a.provider == "dashscope" else "gpt-image-1")
    t0 = time.time()
    out = (run_dashscope if a.provider == "dashscope" else run_openai)(
        a.image, a.mask, a.prompt, a.out, model, key, a.timeout)
    print(f"saved {out} in {time.time()-t0:.0f}s")
    print(json.dumps(verify(a.image, out, a.mask), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
