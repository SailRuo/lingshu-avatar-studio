"""按解剖区域约束做多尺度匹配，把拆件图的零件对到 A-pose 上。"""
from __future__ import annotations
import numpy as np, cv2

REGIONS = {
    'head':  (760,  20, 1290,  600),
    'torso': (760, 520, 1290, 1160),
    'armL':  (440, 360, 1000, 1290),
    'armR':  (1050, 360, 1610, 1290),
    'skirt': (700, 1040, 1350, 1460),
    'legL':  (760, 1120, 1030, 2010),
    'legR':  (1020, 1120, 1290, 2010),
}

def edges(img):
    g = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
    return cv2.Canny(g, 60, 160).astype(np.float32)/255.0

def fit_piece(piece, guide_edges, region, scales=np.arange(0.55, 1.75, 0.05)):
    x0, y0, x1, y1 = region
    roi = guide_edges[y0:y1, x0:x1]
    tmpl_full = edges(piece['rgb'])
    m = piece['mask'].astype(np.float32)
    ys, xs = np.nonzero(m)
    if len(xs) == 0: return None
    tmpl_full = tmpl_full[ys.min():ys.max()+1, xs.min():xs.max()+1]
    mask_full = m[ys.min():ys.max()+1, xs.min():xs.max()+1]
    best = (-1, 1.0, (0, 0))
    for s in scales:
        tw, th = int(tmpl_full.shape[1]*s), int(tmpl_full.shape[0]*s)
        if tw < 24 or th < 24 or tw >= roi.shape[1] or th >= roi.shape[0]: continue
        t = cv2.resize(tmpl_full, (tw, th), interpolation=cv2.INTER_AREA)
        mm = cv2.resize(mask_full, (tw, th), interpolation=cv2.INTER_NEAREST)
        if mm.sum() < 200: continue
        res = cv2.matchTemplate(roi, t, cv2.TM_CCORR_NORMED, mask=mm)
        res = np.nan_to_num(res, nan=-1, posinf=-1, neginf=-1)
        _, score, _, loc = cv2.minMaxLoc(res)
        if score > best[0]:
            best = (float(score), float(s), (loc[0]+x0, loc[1]+y0))
    return best
