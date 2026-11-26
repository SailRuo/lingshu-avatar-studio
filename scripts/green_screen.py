#!/usr/bin/env python3
"""把白底立绘转成绿幕版：只替换"从画布边缘连通"的白背景，衣服上的白色保留。"""
from __future__ import annotations
import sys
from pathlib import Path
import numpy as np, cv2
from PIL import Image

def main():
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    img = np.asarray(Image.open(src).convert('RGB')).astype(np.int16)
    near_white = ((img.min(2) > 238) & ((img.max(2) - img.min(2)) < 10)).astype(np.uint8)
    h, w = near_white.shape
    # 从四边泛洪，只取和边缘连通的白
    ff = near_white.copy()
    mask = np.zeros((h+2, w+2), np.uint8)
    for x in range(0, w, 7):
        if ff[0, x]: cv2.floodFill(ff, mask, (x, 0), 2)
        if ff[h-1, x]: cv2.floodFill(ff, mask, (x, h-1), 2)
    for y in range(0, h, 7):
        if ff[y, 0]: cv2.floodFill(ff, mask, (0, y), 2)
        if ff[y, w-1]: cv2.floodFill(ff, mask, (w-1, y), 2)
    bg = (ff == 2).astype(np.float32)
    bg = cv2.GaussianBlur(bg, (0, 0), 1.2)[..., None]
    green = np.array([0, 177, 64], np.float32)
    res = img.astype(np.float32) * (1 - bg) + green * bg
    Image.fromarray(np.clip(res, 0, 255).astype(np.uint8)).save(out)
    print('saved', out, '绿底覆盖 %.1f%%' % (bg.mean()*100))

if __name__ == '__main__':
    main()
