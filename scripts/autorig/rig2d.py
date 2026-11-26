"""从 A-pose 全身图自动切件、绑 2D 骨骼、渲染动作。

思路（不依赖任何 3D 模型）：
  1. 用骨骼线段给每个像素找"最近的骨头"，把角色切成 14 件（头/躯干/裙/上臂/前臂/手/大腿/小腿/脚）
  2. 头发按颜色单独归给头或躯干，避免长发被拉成手臂
  3. 每件绕自己的关节旋转，拼回去就是动画
"""
from __future__ import annotations
import json, math
from dataclasses import dataclass, field
from pathlib import Path
import numpy as np, cv2
from PIL import Image

@dataclass
class Bone:
    name: str
    head: tuple[float, float]
    tail: tuple[float, float]
    parent: str | None = None
    pivot: tuple[float, float] | None = None

BONES = [
    Bone('hips',    (1024, 1080), (1024, 980)),
    Bone('spine',   (1024, 1080), (1024, 560), 'hips'),
    Bone('head',    (1024, 560),  (1024, 90),  'spine'),
    Bone('armL_u',  (866, 604),   (752, 880),  'spine'),
    Bone('armL_f',  (752, 880),   (600, 1052), 'armL_u'),
    Bone('armL_h',  (600, 1052),  (520, 1150), 'armL_f'),
    Bone('armR_u',  (1182, 604),  (1296, 880), 'spine'),
    Bone('armR_f',  (1296, 880),  (1448, 1052),'armR_u'),
    Bone('armR_h',  (1448, 1052), (1528, 1150),'armR_f'),
    Bone('legL_t',  (946, 1090),  (934, 1500), 'hips'),
    Bone('legL_s',  (934, 1500),  (934, 1712), 'legL_t'),
    Bone('legL_f',  (934, 1712),  (934, 1862), 'legL_s'),
    Bone('legR_t',  (1102, 1090), (1114, 1500),'hips'),
    Bone('legR_s',  (1114, 1500), (1114, 1712),'legR_t'),
    Bone('legR_f',  (1114, 1712), (1114, 1862),'legR_s'),
]
# 每个骨骼对应输出部件（多个骨骼可以共用一个部件名，比如裙子和躯干）
PART_OF = {
    'hips': 'skirt', 'spine': 'torso', 'head': 'head',
    'armL_u': 'armL_u', 'armL_f': 'armL_f', 'armL_h': 'armL_h',
    'armR_u': 'armR_u', 'armR_f': 'armR_f', 'armR_h': 'armR_h',
    'legL_t': 'legL_t', 'legL_s': 'legL_s', 'legL_f': 'legL_f',
    'legR_t': 'legR_t', 'legR_s': 'legR_s', 'legR_f': 'legR_f',
}
DRAW_ORDER = ['legR_f','legR_s','legR_t','legL_f','legL_s','legL_t','skirt','torso',
              'armR_u','armR_f','armR_h','armL_u','armL_f','armL_h','head']

def seg_dist(px, py, a, b):
    ax, ay = a; bx, by = b
    vx, vy = bx-ax, by-ay
    t = ((px-ax)*vx + (py-ay)*vy) / max(vx*vx+vy*vy, 1e-9)
    t = np.clip(t, 0, 1)
    return np.hypot(px-(ax+t*vx), py-(ay+t*vy))

def build_parts(img: np.ndarray, mask: np.ndarray, out_dir: Path) -> dict:
    """给每个像素分配部件，导出 14 张 RGBA。"""
    H, W = mask.shape
    yy, xx = np.mgrid[0:H, 0:W]
    r,g,b = img[...,0].astype(np.int16), img[...,1].astype(np.int16), img[...,2].astype(np.int16)
    hair = mask & (b>140) & (b - r > 55) & (b - g > 25)

    dists = []
    for bone in BONES:
        dists.append(seg_dist(xx.astype(np.float32), yy.astype(np.float32), bone.head, bone.tail))
    dists = np.stack(dists)                      # (nbones, H, W)
    order = np.argsort(dists, axis=0)
    nearest = order[0]
    second = order[1]
    # 骨骼边界：距离差很小的像素做羽化权重（后面按软权重切）
    d0 = np.take_along_axis(dists, nearest[None], 0)[0]
    d1 = np.take_along_axis(dists, second[None], 0)[0]

    parts = {}
    names = [b.name for b in BONES]
    for i, name in enumerate(names):
        m = mask & (nearest == i)
        if name in ('spine', 'head'):
            continue
        parts.setdefault(PART_OF[name], np.zeros((H, W), bool))
        parts[PART_OF[name]] |= m
    # 躯干：spine 的那些 + 头发里在肩以下的
    spine_mask = mask & (nearest == names.index('spine'))
    head_mask = mask & (nearest == names.index('head'))
    # 脖子归给头：头转动时脖子跟着走，胸口不会露出白缝
    neck = mask & (yy > 520) & (yy < 660) & (np.abs(xx - 1024) < 90)
    torso = (spine_mask | (hair & (yy > 700))) & ~neck
    head = head_mask | (hair & (yy <= 700)) | neck
    # 头发在手臂区域时归回躯干，避免长发跟着手臂甩
    for k in ('armL_u','armL_f','armL_h','armR_u','armR_f','armR_h'):
        if k in parts:
            moved = parts[k] & hair
            parts[k] &= ~hair
            torso |= moved
    parts['torso'] = torso
    parts['head'] = head

    # 每件外扩几像素，关节处才有重叠、转起来不裂缝
    out = {}
    for name, m in parts.items():
        m = m.astype(np.uint8)
        m = cv2.dilate(m, np.ones((9,9), np.uint8))
        m = m & mask.astype(np.uint8)
        alpha = (m*255).astype(np.uint8)
        rgba = np.dstack([img, alpha])
        out[name] = rgba
        Image.fromarray(rgba).save(out_dir / f'{name}.png')
    return out

def transform_for(bone_name: str, angles: dict, bones_by_name: dict) -> np.ndarray:
    """沿父链累计旋转，返回 3x3 仿射。"""
    M = np.eye(3)
    chain = []
    cur = bone_name
    while cur:
        chain.append(cur)
        cur = bones_by_name[cur].parent
    for name in reversed(chain):
        b = bones_by_name[name]
        a = math.radians(angles.get(name, 0.0))
        px, py = b.head
        T1 = np.array([[1,0,-px],[0,1,-py],[0,0,1]], float)
        R = np.array([[math.cos(a),-math.sin(a),0],[math.sin(a),math.cos(a),0],[0,0,1]], float)
        T2 = np.array([[1,0,px],[0,1,py],[0,0,1]], float)
        M = M @ (T2 @ R @ T1)
    return M

def render(parts: dict, angles: dict, size=(2048,2048)) -> Image.Image:
    bones_by_name = {b.name: b for b in BONES}
    W, H = size
    canvas = np.zeros((H, W, 4), np.uint8)
    for part in DRAW_ORDER:
        if part not in parts: continue
        bone_name = next((b.name for b in BONES if PART_OF[b.name] == part), None)
        M = transform_for(bone_name, angles, bones_by_name)
        img = parts[part]
        warped = cv2.warpAffine(img, M[:2], (W, H), flags=cv2.INTER_LINEAR, borderValue=(0,0,0,0))
        a = warped[...,3:4].astype(np.float32)/255
        b = canvas[...,3:4].astype(np.float32)/255
        rgb = warped[...,:3].astype(np.float32)*a + canvas[...,:3].astype(np.float32)*b*(1-a)
        al = a + b*(1-a)
        canvas = np.dstack([rgb, al*255]).astype(np.uint8)
    # 白底
    out = np.ones((H, W, 3), np.uint8)*255
    a = canvas[...,3:4].astype(np.float32)/255
    out = (canvas[...,:3].astype(np.float32)*a + 255*(1-a)).astype(np.uint8)
    return Image.fromarray(out)
