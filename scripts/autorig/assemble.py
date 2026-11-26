"""把"拆件图"里的零件自动拼回一个完整角色。

零件是模型单独画的（互不相连），所以提取 = 连通域，不需要切任何布料。
拼装用 A-pose 图做"装配图"：每个零件在图里做多尺度模板匹配，找到它该在的位置。
"""
from __future__ import annotations
import numpy as np, cv2
from pathlib import Path
from PIL import Image

def extract_pieces(sheet: np.ndarray, min_area=4000):
    fg = ((sheet.astype(np.int16).max(2) - sheet.astype(np.int16).min(2) > 22) |
          (sheet.astype(np.int16).min(2) < 235)).astype(np.uint8)
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, np.ones((7,7), np.uint8))
    n, lab, stats, _ = cv2.connectedComponentsWithStats(fg, 8)
    out = []
    for i in range(1, n):
        if stats[i, 4] < min_area: continue
        x, y, w, h = stats[i,0], stats[i,1], stats[i,2], stats[i,3]
        mask = (lab[y:y+h, x:x+w] == i)
        rgb = sheet[y:y+h, x:x+w]
        out.append({'bbox': (x, y, w, h), 'mask': mask, 'rgb': rgb, 'area': int(stats[i,4])})
    return out

def match(piece, guide_gray, scales=np.arange(0.45, 1.35, 0.05)):
    """多尺度模板匹配：返回 (score, scale, (x, y))。"""
    src = piece['rgb'].astype(np.float32)
    m = piece['mask'].astype(np.float32)
    # 用"前景=1"的二值模板，配合 TM_CCORR_NORMED + mask
    tmpl = cv2.cvtColor(src.astype(np.uint8), cv2.COLOR_RGB2GRAY).astype(np.float32)
    tmpl = (tmpl/255.0) * m
    best = (-1, 1.0, (0, 0))
    H, W = guide_gray.shape
    for s in scales:
        tw, th = int(piece['bbox'][2]*s), int(piece['bbox'][3]*s)
        if tw < 20 or th < 20 or tw >= W or th >= H: continue
        t = cv2.resize(tmpl, (tw, th), interpolation=cv2.INTER_AREA)
        mm = cv2.resize(m, (tw, th), interpolation=cv2.INTER_NEAREST)
        if mm.sum() < 100: continue
        res = cv2.matchTemplate(guide_gray, t, cv2.TM_CCORR_NORMED, mask=mm)
        res = np.nan_to_num(res, nan=-1, posinf=-1, neginf=-1)
        _, score, _, loc = cv2.minMaxLoc(res)
        if score > best[0]:
            best = (float(score), float(s), loc)
    return best

def assemble(pieces, guide_rgb, placements, size):
    canvas = np.zeros((size[1], size[0], 3), np.float32)
    canvas[:] = 255
    for p, (scale, (x, y)) in zip(pieces, placements):
        w = int(p['bbox'][2]*scale); h = int(p['bbox'][3]*scale)
        rgb = cv2.resize(p['rgb'], (w, h), interpolation=cv2.INTER_LANCZOS4).astype(np.float32)
        m = cv2.resize(p['mask'].astype(np.float32), (w, h), interpolation=cv2.INTER_LINEAR)[..., None]
        x0, y0 = max(0, x), max(0, y)
        x1, y1 = min(size[0], x+w), min(size[1], y+h)
        if x1 <= x0 or y1 <= y0: continue
        sub = canvas[y0:y1, x0:x1]
        rgb_c = rgb[y0-y:y1-y, x0-x:x1-x]
        m_c = m[y0-y:y1-y, x0-x:x1-x]
        canvas[y0:y1, x0:x1] = sub*(1-m_c) + rgb_c*m_c
    return canvas.astype(np.uint8)
