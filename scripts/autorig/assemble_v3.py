"""按解剖锚点把拆件图的零件装成角色（不依赖被擦除的原手臂，避免鬼影）。

锚点全部来自 A-pose 的实测比例：
  头顶 y=51, 下巴 y=560, 肩线 y=604 (x=866/1182), 腰 y=1080, 脚底 y=1996
  头宽 446, 裙摆宽 560
"""
from __future__ import annotations
import math
import numpy as np, cv2
from PIL import Image

LAND = dict(top=51, chin=560, shoulder_y=604, sh_x=158, waist=1080, hem=1360,
            sole=1996, head_w=446, hem_w=560, hip_dx=78)

def piece_scale(piece, target_w=None, target_h=None):
    bw, bh = piece['bbox'][2], piece['bbox'][3]
    sx = target_w / bw if target_w else None
    sy = target_h / bh if target_h else None
    if sx and sy: return min(sx, sy)
    return sx or sy

def paste(canvas, piece, scale, angle, anchor, pivot_at='top'):
    W, H = canvas.shape[1], canvas.shape[0]
    r = cv2.resize(piece['rgb'], (int(piece['bbox'][2]*scale), int(piece['bbox'][3]*scale)),
                   interpolation=cv2.INTER_LANCZOS4).astype(np.float32)
    m = cv2.resize(piece['mask'].astype(np.float32), (r.shape[1], r.shape[0]), interpolation=cv2.INTER_LINEAR)
    hh, ww = r.shape[:2]
    pad = np.full((hh+600, ww+600, 3), 255, np.float32)
    padm = np.zeros((hh+600, ww+600), np.float32)
    pad[300:300+hh, 300:300+ww] = r
    padm[300:300+hh, 300:300+ww] = m
    piv = (300+ww/2, 300) if pivot_at == 'top' else (300+ww/2, 300+hh)
    M = cv2.getRotationMatrix2D(piv, angle, 1.0)
    M[0, 2] += anchor[0]-piv[0]
    M[1, 2] += anchor[1]-piv[1]
    rgb2 = cv2.warpAffine(pad, M, (W, H), flags=cv2.INTER_LINEAR, borderValue=(255, 255, 255))
    m2 = cv2.warpAffine(padm, M, (W, H), flags=cv2.INTER_LINEAR, borderValue=0)[..., None]
    canvas *= (1-m2)
    canvas += rgb2*m2
    return canvas
