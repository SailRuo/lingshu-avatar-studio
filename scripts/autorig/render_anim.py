"""用导出的零件 + rig.json 渲染动作（idle / wave / jump），输出帧序列。"""
from __future__ import annotations
import json, math, subprocess
from pathlib import Path
import numpy as np, cv2
from PIL import Image

def load(root: Path):
    rig = json.loads((root/'rig.json').read_text())
    parts = {}
    for p in rig['parts']:
        parts[p['name']] = np.asarray(Image.open(root/'parts'/f"{p['name']}.png").convert('RGBA'), np.float32)/255
    return rig, parts

def rot(part, pivot, deg, dx=0, dy=0):
    M = cv2.getRotationMatrix2D(tuple(pivot), deg, 1.0)
    M[0,2] += dx; M[1,2] += dy
    return cv2.warpAffine(part, M[:2], (part.shape[1], part.shape[0]), flags=cv2.INTER_LINEAR, borderValue=(0,0,0,0))

def compose(parts, angles, offsets):
    out = np.zeros((2048,2048,4), np.float32)
    for name in ('legL','legR','skirt','torso','hairBack','armL','armR','head'):
        p = parts[name]
        piv = angles.get(name, {}).get('pivot')
        deg = angles.get(name, {}).get('deg', 0.0)
        dx, dy = offsets.get(name, (0,0))
        if piv and (deg or dx or dy):
            p = rot(p, piv, deg, dx, dy)
        a = p[...,3:4]; b = out[...,3:4]
        out = np.concatenate([p[...,:3]*a + out[...,:3]*b*(1-a), a+b*(1-a)], 2)
    rgb = out[...,:3]*out[...,3:4] + (1-out[...,3:4])
    return np.clip(rgb,0,1)

def main():
    root = Path('/tmp/char-export')
    rig, parts = load(root)
    piv = {p['name']: p['pivot'] for p in rig['parts']}
    out = Path('/tmp/anim-frames'); out.mkdir(exist_ok=True)
    for f in out.glob('*.png'): f.unlink()
    FPS = 12
    def ease(t): t=max(0,min(1,t)); return t*t*(3-2*t)
    for i in range(FPS*10):
        t = i/FPS
        ang, off = {}, {}
        # idle 0-3s
        if t < 3:
            b = math.sin(t*2*math.pi*0.3)
            ang['head'] = {'pivot': piv['head'], 'deg': 1.2*b}
            ang['torso'] = {'pivot': piv['torso'], 'deg': 0.4*b}
        # wave 3-6.5s
        elif t < 6.5:
            k = ease((t-3)/0.5) * (1-ease((t-6.0)/0.5))
            sw = math.sin((t-3.5)*2*math.pi*1.1)
            ang['armR'] = {'pivot': piv['armR'], 'deg': 55*k + 8*sw*k}
            ang['head'] = {'pivot': piv['head'], 'deg': 2.5*k}
            ang['torso'] = {'pivot': piv['torso'], 'deg': -1.5*k}
        # jump 6.5-10s
        else:
            u = (t-6.5)/3.5
            h = math.sin(min(1.0, u*1.6)*math.pi) * 120
            ang['armL'] = {'pivot': piv['armL'], 'deg': 12*math.sin(min(1.0,u*1.6)*math.pi)}
            ang['armR'] = {'pivot': piv['armR'], 'deg': 12*math.sin(min(1.0,u*1.6)*math.pi)}
        img = compose(parts, ang, off)
        if t >= 6.5:
            u = (t-6.5)/3.5
            h = int(math.sin(min(1.0, u*1.6)*math.pi) * 120)
            img = np.roll(img, -h, axis=0)
            img[:h, :, :] = 1.0
        Image.fromarray((img*255).astype(np.uint8)).resize((760,760), Image.LANCZOS).save(out/f'{i:04d}.png')
    subprocess.run(['ffmpeg','-y','-loglevel','error','-framerate',str(FPS),'-i',str(out/'%04d.png'),
                    '-c:v','libx264','-pix_fmt','yuv420p','-crf','18','/tmp/char-anim.mp4'],check=True)
    print('wrote /tmp/char-anim.mp4')

if __name__ == '__main__':
    main()
