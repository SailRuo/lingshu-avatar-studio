"""混合方案：原画身体（完整保真）+ 拆件图里单独画的两条手臂。

身体不做任何切割，只有手臂是可动的独立件 —— 这样脸、头发、衣服都是原画本身。
"""
from __future__ import annotations
import json, math
from pathlib import Path
import numpy as np, cv2
from PIL import Image
from .assemble import extract_pieces

def build(apose_png: str, sheet_png: str, out_dir: Path):
    apex = np.asarray(Image.open(apose_png).convert('RGB')); H, W = apex.shape[:2]
    hsv = cv2.cvtColor(apex, cv2.COLOR_RGB2HSV)
    Hh = hsv[...,0].astype(np.float32); S = hsv[...,1].astype(np.float32)/255
    hair = (Hh > 90) & (Hh < 145) & (S > 0.55)
    yy, xx = np.mgrid[0:H, 0:W]
    handzone = (np.hypot(xx-540, yy-1140) < 170) | (np.hypot(xx-1508, yy-1140) < 170)
    # 肩部残留的袖根也要擦掉（手臂件从肩上开始，否则会露出残端）
    handzone |= (np.hypot(xx-880, yy-620) < 46) | (np.hypot(xx-1168, yy-620) < 46)
    hair = hair & ~handzone   # 袖口也是蓝色，别被当成头发保留下来
    # 只擦肩部以下：袖根留在身体上，手臂件从它下面伸出来（纸片人做法）
    regL = (xx < 620) & (yy > 760) & (yy < 1330)
    regR = (xx > 1434) & (yy > 760) & (yy < 1330)
    base = apex.copy(); base[(regL | regR | handzone) & ~hair] = 255

    P = extract_pieces(np.asarray(Image.open(sheet_png).convert('RGB')))
    arms = sorted([p for p in P if 0.25 < p['bbox'][2]/p['bbox'][3] < 0.45 and p['bbox'][3] > 600 and p['area'] > 40000],
                  key=lambda p: p['bbox'][0])[:2]
    Ll = math.hypot(600-866, 1052-604)

    out_dir.mkdir(parents=True, exist_ok=True)
    Image.fromarray(base).save(out_dir/'body.png')

    def emit_arm(piece, scale, angle, anchor, name):
        r = cv2.resize(piece['rgb'], (int(piece['bbox'][2]*scale), int(piece['bbox'][3]*scale)), interpolation=cv2.INTER_LANCZOS4).astype(np.float32)
        mm = cv2.resize(piece['mask'].astype(np.float32), (r.shape[1], r.shape[0]), interpolation=cv2.INTER_LINEAR)
        hh, ww = r.shape[:2]
        pad = np.zeros((hh+600, ww+600, 3), np.float32); padm = np.zeros((hh+600, ww+600), np.float32)
        pad[300:300+hh, 300:300+ww] = r; padm[300:300+hh, 300:300+ww] = mm
        M = cv2.getRotationMatrix2D((300+ww/2, 300), angle, 1.0)
        M[0,2] += anchor[0]-(300+ww/2); M[1,2] += anchor[1]-300
        rgb2 = cv2.warpAffine(pad, M, (W, H), flags=cv2.INTER_LINEAR, borderValue=(0,0,0))
        m2 = cv2.warpAffine(padm, M, (W, H), flags=cv2.INTER_LINEAR, borderValue=0)
        # 肩关节补一块"袖口圆片"，抬臂时不会露出白缝
        cap = np.zeros((H, W), np.float32)
        cv2.circle(cap, (int(anchor[0]), int(anchor[1])), 58, 1.0, -1)
        cap = cv2.GaussianBlur(cap, (0, 0), 9)[..., None]
        sleeve = np.array([252, 252, 252], np.float32)
        rgb3 = np.clip(rgb2, 0, 255)
        rgb3 = rgb3*(1-cap) + sleeve*cap
        m3 = np.clip(np.maximum(np.clip(m2,0,1), cap[...,0]), 0, 1)
        rgba = np.dstack([rgb3.astype(np.uint8), (m3*255).astype(np.uint8)])
        Image.fromarray(rgba).save(out_dir/f'{name}.png')

    emit_arm(arms[0], Ll/arms[0]['bbox'][3], -35, (866, 604), 'armL')
    emit_arm(arms[1], Ll/arms[1]['bbox'][3], 35, (1182, 604), 'armR')
    rig = {'canvas': [W, H], 'parts': [
        {'name': 'body', 'pivot': [W/2, H/2]},
        {'name': 'armL', 'pivot': [866, 604]},
        {'name': 'armR', 'pivot': [1182, 604]},
    ], 'order': ['body', 'armL', 'armR']}
    (out_dir/'rig.json').write_text(json.dumps(rig, ensure_ascii=False, indent=2))
    return rig
