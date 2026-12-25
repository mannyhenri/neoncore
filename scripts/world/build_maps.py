#!/usr/bin/env python3
"""The four maps: their terrain as served, and what moves on them all the time.

    python3 scripts/world/build_maps.py designs dashboard

Reads designs/maps/<name>.png and writes
    dashboard/public/world/<terrain>.jpg            the painted map, 2688 x 1504
    dashboard/public/world/ambient/<map>-<id>.webp  a loop laid over it: its water, or a light
    dashboard/src/world/mapAmbient.generated.ts     where each loop lies on its map
Every frame is made FROM THE DRAWN ART: water is the map's own pixels rippling, a light is its own
glowing pixels pulsing. Whatever does not move is left transparent.

WATER IS TRACED BY HAND, not found by colour (rock and water are the same blue-grey on two of the maps):
`still` is open water, `falls` what pours into it, both read off the art at 1344 x 752 like the positions in
sites.ts. No pixel moves further than its distance to the bank, and the build stops if anything outside moves.
"""
import math, os, sys
import numpy as np
import cv2
from PIL import Image, ImageDraw, ImageFilter

W, H, S = 1344, 752, 2
N, FPS = 36, 12            # water: three seconds
LIGHT_N, LIGHT_FPS = 24, 12
MAPS = {'base': ('pit', 'terrain'), 'city': ('city', 'terrain-city'), 'ruin': ('ruin', 'terrain-ruin'), 'ice': ('ice', 'terrain-ice')}
# map id -> the open water, what falls into it, and the current (plate pixels a loop)
WATER = {
 'base': dict(still=[[(242,734),(250,727),(258,723),(257,716),(290,710),(300,708),(342,698),(380,691.5),(430,684.5),(480,677.5),(520,672),(560,666.5),(569,665),(584,666),(600,663.5),(612,657),(616,651.5),(670,651.5),(670,681),(652,680),(645,673.5),(633,670),(624,676),(617,684),(600,684),(586,691),(570,694),(556,692),(545,690),(535,691),(529,697),(520,701),(508,704),(498,704),(478,711),(455,716),(425,717),(399,725),(380,729),(362,733),(350,736),(338,738),(327,734),(318,740),(306,751),(236,751)],
                         [(685,652),(698,652),(692,663),(685,669)]],
              falls=[[(301.5,682),(310.5,680.5),(316,692),(318,706),(305.5,707),(303,695)],[(323,681),(333,679.5),(339,694),(341,704),(329,705),(326,692)]], flow=(3.2,-.8)),
 'city': dict(still=[[(459,653),(530,633),(575,620),(600,633),(652,662),(630,669),(600,678.5),(577,685.5),(560,690.5),(536,697),(515,687),(490,673)]],
              falls=[[(523,611),(537,608),(540,639),(528,641)]], flow=(0,0)),
 'ruin': dict(still=[[(588,587),(612,577),(629,571),(651,560),(664,563),(680,567),(689,571),(704,575),(714,579),(722,581),(722,587),(716,592),(700,600),(668,614),(664,612),(661,605),(657,602),(651,606),(649,612.5),(640,610),(612,599.5),(591,589.5)]],
              falls=[[(672,551),(679.5,551),(677,568),(671,568)],[(699,558),(705.5,558),(703,577),(697,577)],[(727,568),(733,567),(729,576),(725.5,580)]], flow=(0,0)),
 'ice': dict(still=[[(592,668),(597,661),(610,658),(618,658),(634,659),(646,658),(652,663),(664,664),(668,669),(660,670),(654,676),(656,681),(649,684),(645,685.5),(640,683),(625,684.5),(617,685.5),(613,681),(608,679),(599,678),(596,673)]], falls=[], flow=(0,0)),
}
# map id -> [(strip id, box, which light)]
LIGHTS = {
    'base': [('light', (300, 108, 485, 214), 'warm')],
    'city': [('light', (868, 276, 932, 322), 'red')],
    'ruin': [('light', (1140, 20, 1225, 140), 'red')],
    'ice': [('light', (1196, 296, 1238, 440), 'warm')],
}


def soft(mask, blur):
    return np.asarray(Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(blur))).astype(np.float32) / 255


def entry(name, sid, box, n, fps):
    x0, y0, x1, y1 = box
    return f"{sid}: {{ src: '/world/ambient/{name}-{sid}.webp', frames: {n}, fps: {fps}, x: {x0 / W:.5f}, y: {y0 / H:.5f}, w: {(x1 - x0) / W:.5f}, h: {(y1 - y0) / H:.5f} }}"


def save(frames, path, fps):
    im = [Image.fromarray(np.clip(np.where(f[..., 3:] < 1, 0, f), 0, 255).astype(np.uint8), 'RGBA') for f in frames]
    im[0].save(path, save_all=True, append_images=im[1:], duration=round(1000 / fps), loop=0, quality=72, alpha_quality=90, method=4)


def mask(polys,box):
    k=4; m=Image.new('L',((box[2]-box[0])*S*k,(box[3]-box[1])*S*k)); d=ImageDraw.Draw(m)
    for p in polys: d.polygon([((x-box[0])*S*k,(y-box[1])*S*k) for x,y in p],fill=255)
    return np.asarray(m.resize((m.width//k,m.height//k),Image.BOX))
def noise(h,w,cell,rs):
    """Smooth noise that comes back to itself after the loop."""
    a=rs.rand(max(2,h//cell+2),max(2,w//cell+2)).astype(np.float32)*2*math.pi; return cv2.resize(a,(w,h),interpolation=cv2.INTER_CUBIC)
def water(im,name,out):
    c=WATER[name]; pts=[q for p in c['still']+c['falls'] for q in p]; xs=[p[0] for p in pts]; ys=[p[1] for p in pts]
    box=(max(0,int(min(xs))-2),max(0,int(min(ys))-2),min(W,int(max(xs))+3),min(H,int(max(ys))+3))
    rgb=np.asarray(im.crop([v*S for v in box])).astype(np.float32); h,w=rgb.shape[:2]; yy,xx=np.mgrid[0:h,0:w].astype(np.float32); lum=rgb.mean(2)
    m=mask(c['still'],box); f=mask(c['falls'],box) if c['falls'] else np.zeros_like(m)
    # The film never reaches past the water: a pixel moves less than its distance to the bank, and not at all at it.
    room=cv2.distanceTransform((np.pad(m,1)>127).astype(np.uint8),cv2.DIST_L2,5)[1:-1,1:-1]; k=np.clip(room/9,0,1); al=np.clip(room/2.5,0,1)
    rs=np.random.RandomState(7); p1,p2,p3=noise(h,w,46,rs),noise(h,w,30,rs),noise(h,w,17,rs); fx,fy=c['flow']; frames=[]
    lit=np.clip((lum-np.percentile(lum[m>127],45))/70,0,1)
    fr=cv2.distanceTransform((np.pad(f,1)>127).astype(np.uint8),cv2.DIST_L2,5)[1:-1,1:-1]; fal=np.clip(fr/2,0,1)
    n,lb=cv2.connectedComponents((f>127).astype(np.uint8))
    for i in range(N):
        t=2*math.pi*i/N
        dx=(1.9*np.sin(yy/5.2+p1+t)+1.1*np.sin(yy/11-xx/40+p2-t))*k; dy=(.9*np.sin(xx/13+p2+t)+.6*np.sin(xx/22+yy/9+p3-t))*k
        o=np.zeros_like(rgb)
        for j in(0,.5):      # the current: two copies drift, each fading while it jumps back
            ph=(i/N*2+j)%1; we=1-abs(2*ph-1); o+=we*cv2.remap(rgb,xx+dx-fx*S*(ph-.5)*k,yy+dy-fy*S*(ph-.5)*k,cv2.INTER_LINEAR,borderMode=cv2.BORDER_REPLICATE)
        g=.5+.5*np.sin(p3*2+xx/9+t)*np.sin(p1*2-yy/6+t); o=o*(1+.34*(lit*(g-.45))[...,None]*k[...,None])+10*((lit*g)**2*k)[...,None]
        a=al.copy()
        for q in range(1,n):  # falling water: its own streaks, going down, inside the stream only
            Y,X=np.where(lb==q); y0,y1=Y.min(),Y.max()+1; L=y1-y0; drop=min(26,L*.55); r=np.zeros_like(rgb)
            for j in(0,.5):
                ph=(i/N*6+j)%1; we=1-abs(2*ph-1); sy=np.clip(yy-(ph-.5)*drop,y0+1,y1-2).astype(np.float32)
                # follow the stream sideways as it bends
                mid=np.array([X[Y==v].mean() if (Y==v).any() else 0 for v in range(h)],np.float32); mid[:y0]=mid[y0]; mid[y1:]=mid[y1-1]
                sx=xx+mid[np.clip(sy,0,h-1).astype(int)]-mid[yy.astype(int)]; r+=we*cv2.remap(rgb,sx.astype(np.float32),sy,cv2.INTER_LINEAR,borderMode=cv2.BORDER_REPLICATE)
            s=(lb==q)*fal; o=o*(1-s[...,None])+r*s[...,None]; a=np.maximum(a,s)
        o=o.clip(0,255).astype(np.uint8); frames.append(np.dstack([o,(a*255).astype(np.uint8)]))
    allowed=(m>0)|(f>0)
    for z in frames: assert not (z[...,3]>0)[~allowed].any(), name+' moves something that is not water'
    save(frames, os.path.join(out, f'{name}-pond.webp'), FPS)
    print(f'{name}-pond: {w}x{h}, water covers {(al > 0).mean():.0%}')
    return entry(name, 'pond', box, N, FPS)


def light(im, name, sid, box, kind, out):
    rgb = np.asarray(im.crop([v * S for v in box])).astype(np.float32); r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lit = (r > 170) & (r > g + 70) & (r > b + 40) if kind == 'red' else (r > 150) & (r > b + 60) & (g > 70)
    halo = np.clip(soft(lit, 2) + 1.4 * soft(lit, 14), 0, 1)
    colour = np.array([255, 60, 50] if kind == 'red' else [255, 176, 84], np.float32)
    h, w = r.shape; yy, xx = np.mgrid[0:h, 0:w]
    edge = np.clip(np.minimum.reduce([xx, yy, w - 1 - xx, h - 1 - yy]) / 12, 0, 1)
    frames = []
    for k in range(LIGHT_N):
        glow = 0.5 - 0.5 * math.cos(2 * math.pi * k / LIGHT_N)
        if kind == 'warm':
            glow = 0.42 + 0.36 * glow + 0.12 * math.sin(6 * math.pi * k / LIGHT_N)   # a lamp in the dust: it breathes, it does not blink
        frames.append(np.dstack([np.broadcast_to(colour, rgb.shape), halo * edge * glow * (150 if kind == 'red' else 70)]))
    save(frames, os.path.join(out, f'{name}-{sid}.webp'), LIGHT_FPS)
    print(f'{name}-{sid}: {w}x{h}, {lit.mean():.1%} lit')
    return entry(name, sid, box, LIGHT_N, LIGHT_FPS)


def main():
    designs, dash = sys.argv[1], sys.argv[2]
    world = os.path.join(dash, 'public', 'world'); out = os.path.join(world, 'ambient'); lines = []
    for mid, (art, served) in MAPS.items():
        im = Image.open(os.path.join(designs, 'maps', f'{art}.png')).convert('RGB').resize((W * S, H * S), Image.LANCZOS)
        im.save(os.path.join(world, f'{served}.jpg'), quality=88)
        strips = [water(im, mid, out)] + [light(im, mid, s, b, k, out) for s, b, k in LIGHTS[mid]]
        lines.append(f"  {mid}: {{\n    " + ',\n    '.join(strips) + ',\n  },')
    with open(os.path.join(dash, 'src', 'world', 'mapAmbient.generated.ts'), 'w') as f:
        f.write("// GENERATED by scripts/world/build_maps.py — do not edit by hand.\nimport type { AmbientStrip } from './ambient.generated';\n"
                "/** What moves on each map all the time (water, lights), by plate id. `x`,`y`,`w`,`h` are fractions of the plate. */\n"
                "export const MAP_AMBIENT: Record<string, Record<string, AmbientStrip & { x: number; y: number; w: number; h: number }>> = {\n" + '\n'.join(lines) + '\n};\n')


if __name__ == '__main__':
    main()
