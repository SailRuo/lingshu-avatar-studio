"""把拆件图的零件按骨骼摆成角色，并支持骨骼旋转动画。

零件是模型单独画的（袖管、手都在同一件里），所以不存在"把布料切开"的问题；
拼装 = 每件按它对应的骨头做 缩放+旋转+平移。
"""
from __future__ import annotations
import math
import numpy as np, cv2
from PIL import Image

PIECE_OF = {
    'head': 'head', 'torso': 'torso', 'skirt': 'hips',
    'armL_u': 'armL', 'armL_f': 'armL', 'armL_h': 'armL',
    'armR_u': 'armR', 'armR_f': 'armR', 'armR_h': 'armR',
    'legL_t': 'legL', 'legL_s': 'legL', 'legL_f': 'legL',
    'legR_t': 'legR', 'legR_s': 'legR', 'legR_f': 'legR',
}

def _mat(scale, deg, tx, ty):
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    M = np.array([[scale*c, -scale*s, tx], [scale*s, scale*c, ty], [0, 0, 1]], float)
    return M

def place(piece, bone, length_ref, angle=0.0):
    """把一件按骨头的长度/方向摆好：件顶对准 bone.head，件底对准 bone.tail。"""
    hx, hy = bone.head; tx, ty = bone.tail
    dx, dy = tx-hx, ty-hy
    L = math.hypot(dx, dy)
    pw, ph = piece['bbox'][2], piece['bbox'][3]
    s = L / max(ph, 1)
    base = _mat(s, math.degrees(math.atan2(dy, dx)) - 90, 0, 0)  # 件竖直向下 -> 骨头方向
    # 件本地坐标：以顶部中心为原点
    T = np.array([[1,0,-pw/2],[0,1,0],[0,0,1]], float)
    M = _mat(1, 0, hx, hy) @ base @ T
    return M, s

def render(pieces, bones, angles, size=(2048, 2048), order=None):
    W, H = size
    canvas = np.full((H, W, 3), 255, np.float32)
    order = order or ['legL','legR','skirt','torso','armL','armR','head']
    for part in order:
        if part not in pieces: continue
        piece = pieces[part]
        bone_name = {'skirt':'hips'}.get(part, part if part in bones else None)
        # 找到该部件的第一根骨头
        bone = bones.get(bone_name) or bones.get({'armL':'armL_u','armR':'armR_u','legL':'legL_t','legR':'legR_t'}.get(part, part))
        if bone is None: continue
        M, _ = place(piece, bone, None)
        a = math.radians(angles.get(bone.name, 0.0))
        px, py = bone.head
        R = np.array([[1,0,-px],[0,1,-py],[0,0,1]], float)
        R2 = _mat(1, 0, px, py) @ _mat(1, math.degrees(a), 0, 0)
        M = (R2 @ R) @ M  # 绕关节旋转
        nw, nh = piece['bbox'][2], piece['bbox'][3]
        out_w = int(abs(M[0,0])*nw + abs(M[0,1])*nh + 4)
        out_h = int(abs(M[1,0])*nw + abs(M[1,1])*nh + 4)
        # 直接用 warpAffine 到整张画布
        warped = cv2.warpAffine(piece['rgb'].astype(np.float32), M[:2], (W, H), flags=cv2.INTER_LINEAR, borderValue=(255,255,255))
        mask = cv2.warpAffine(piece['mask'].astype(np.float32), M[:2], (W, H), flags=cv2.INTER_LINEAR, borderValue=0)[..., None]
        canvas = canvas*(1-mask) + warped*mask
    return Image.fromarray(np.clip(canvas,0,255).astype(np.uint8))
