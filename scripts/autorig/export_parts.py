"""把拼好的角色导出成 three.js 用的零件包：parts/*.png + rig.json"""
from __future__ import annotations
import json, math
from pathlib import Path
import numpy as np, cv2
from PIL import Image
from .assemble import extract_pieces
from .assemble_v3 import paste, LAND

def build(sheet_png: str, out_dir: Path):
    P = extract_pieces(np.asarray(Image.open(sheet_png).convert('RGB')))
    head = sorted(P, key=lambda p:-p['area'])[0]
    torso = min(P, key=lambda p: abs(p['bbox'][2]/p['bbox'][3]-0.70))
    skirt = max(P, key=lambda p: p['bbox'][2]/p['bbox'][3])
    arms = sorted([p for p in P if 0.25<p['bbox'][2]/p['bbox'][3]<0.45 and p['bbox'][3]>600 and p['area']>40000], key=lambda p:p['bbox'][0])[:2]
    legs = sorted([p for p in P if p['bbox'][2]/p['bbox'][3]<0.3 and 500<p['bbox'][3]<700], key=lambda p:p['bbox'][0])[:2]
    rgb=head['rgb'].copy(); m=head['mask'].copy(); h,w=m.shape
    hsv=cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV); Hh=hsv[...,0].astype(np.float32); S=hsv[...,1].astype(np.float32)/255; V=hsv[...,2].astype(np.float32)/255
    # 头部整件保留（含脖子与胸口那一小块），否则躯干的领口是镂空的，会露出背景
    head['mask'] = m

    W=H=2048
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir/'parts').mkdir(exist_ok=True)
    rig = {'canvas': [W,H], 'parts': [], 'bones': {}}

    def emit(name, piece, scale, angle, anchor, pivot):
        r = cv2.resize(piece['rgb'],(int(piece['bbox'][2]*scale),int(piece['bbox'][3]*scale)),interpolation=cv2.INTER_LANCZOS4).astype(np.float32)
        mm = cv2.resize(piece['mask'].astype(np.float32),(r.shape[1],r.shape[0]),interpolation=cv2.INTER_LINEAR)
        hh,ww = r.shape[:2]
        pad=np.zeros((hh+800,ww+800,3),np.float32); padm=np.zeros((hh+800,ww+800),np.float32)
        pad[400:400+hh,400:400+ww]=r; padm[400:400+hh,400:400+ww]=mm
        piv=(400+ww/2,400)
        M=cv2.getRotationMatrix2D(piv,angle,1.0)
        M[0,2]+=anchor[0]-piv[0]; M[1,2]+=anchor[1]-piv[1]
        rgb2=cv2.warpAffine(pad,M,(W,H),flags=cv2.INTER_LINEAR,borderValue=(0,0,0))
        m2=cv2.warpAffine(padm,M,(W,H),flags=cv2.INTER_LINEAR,borderValue=0)
        rgba = np.dstack([np.clip(rgb2,0,255).astype(np.uint8), (np.clip(m2,0,1)*255).astype(np.uint8)])
        Image.fromarray(rgba).save(out_dir/'parts'/f'{name}.png')
        rig['parts'].append({'name': name, 'pivot': pivot})
        rig['bones'][name] = {'pivot': pivot}

    arm_len = math.hypot(600-866, 1052-604)
    emit('legL', legs[0], 1.45, 0, (1024-96, 1080), [1024-96, 1080])
    emit('legR', legs[1], 1.45, 0, (1024+96, 1080), [1024+96, 1080])
    emit('skirt', skirt, 560/skirt['bbox'][2], 0, (1024, 1045), [1024, 1045])
    t_scale = min((1080-604+90)/torso['bbox'][3], 490/torso['bbox'][2])
    emit('torso', torso, t_scale, 0, (1024, 580), [1024, 580])
    emit('armL', arms[0], arm_len/arms[0]['bbox'][3], -35, (866, 604), [866, 604])
    emit('armR', arms[1], arm_len/arms[1]['bbox'][3], 35, (1182, 604), [1182, 604])
    # 头发分成两件：下巴以上（脸/刘海，画在最前）与以下（长发，画在手臂后面）
    head_front = dict(head); head_back = dict(head)
    hh_, ww_ = head['mask'].shape
    ys_ = np.arange(hh_)[:, None]
    # 画布坐标 → 件内坐标：件顶贴在 y=51，缩放 446/bw
    sc_ = 446/head['bbox'][2]
    chin_local = int((560-51)/sc_)
    m_front = head['mask'] & (np.arange(hh_)[:, None] < chin_local)
    m_back = head['mask'] & (np.arange(hh_)[:, None] >= chin_local)
    head_front['mask'] = m_front
    head_back['mask'] = m_back
    emit('hairBack', head_back, sc_, 0, (1024, 51), [1024, 560])
    emit('head', head_front, sc_, 0, (1024, 51), [1024, 560])
    (out_dir/'rig.json').write_text(json.dumps(rig, ensure_ascii=False, indent=2))
    return rig
