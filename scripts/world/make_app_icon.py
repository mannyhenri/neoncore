#!/usr/bin/env python3
"""
The phone app's icon: the commander's portrait, designs/screens/icon.png, edge to edge. In the header,
where it is a small round mark, the same portrait stands in a neon ring.

Writes the iOS app icon set (every size its Contents.json names, no alpha), the launch-screen
image set (LaunchMark), the header mark (mobile/assets/brand/captain-mark*.png) and the legacy
mobile/assets icons.
Run from anywhere:  python3 scripts/world/make_app_icon.py
"""
import json, os, re
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
BG=(4,6,12); NEON=(90,174,255)
M='mobile'
ROOT=os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.chdir(ROOT)
portrait=Image.open('designs/screens/icon.png').convert('RGB')
W=portrait.size[0]
face=portrait.crop((int(W*.16),0,int(W*.88),int(W*.72)))   # head and collar only: what still reads when it is tiny
bust=face.convert('RGBA')

def lit(im, gain):
    """The light on his edge, stronger the smaller the icon: a one-pixel line fades when it is shrunk."""
    a=np.asarray(im.convert('RGB')).astype(np.float32); cyan=np.clip((a[...,2]-a[...,0]-50)/70,0,1)*np.clip((a[...,1]-70)/60,0,1)
    k=1+(gain-1)*cyan; a=a*np.stack([np.ones_like(k),k,k],2); return Image.fromarray(np.clip(a,0,255).astype(np.uint8))

def skin(im):
    """Warm skin that a resize pushes towards pink stays brown: the app has no pink or violet (night-glass.test.ts)."""
    a=np.asarray(im.convert('RGB')).copy(); p=(a[...,0]>150)&(a[...,1]<120)&(a[...,2]>90); a[...,2][p]=86; return Image.fromarray(a)

def mark(S, bg=True, ring_glow=True):
    """The captain in a neon ring. bg=False leaves the outside transparent (for the header)."""
    c=Image.new('RGBA',(S,S),(BG+(255,)) if bg else (0,0,0,0))
    cx=cy=S//2; R=int(S*(0.40 if bg else 0.46))
    if ring_glow:
        g=Image.new('RGBA',(S,S),(0,0,0,0))
        ImageDraw.Draw(g).ellipse((cx-R-6,cy-R-6,cx+R+6,cy+R+6),outline=NEON+(200,),width=max(2,int(S*0.04)))
        c.alpha_composite(g.filter(ImageFilter.GaussianBlur(max(1,S*0.025))))
    disc=Image.new('RGBA',(S,S),(0,0,0,0)); ImageDraw.Draw(disc).ellipse((cx-R,cy-R,cx+R,cy+R),fill=BG+(255,))
    k=int(R*2); b=bust.resize((k,k),Image.LANCZOS)
    disc.alpha_composite(b,(cx-k//2,cy-k//2))
    m=Image.new('L',(S,S),0); ImageDraw.Draw(m).ellipse((cx-R,cy-R,cx+R,cy+R),fill=255)
    disc.putalpha(Image.composite(disc.getchannel('A'),Image.new('L',(S,S),0),m))
    c.alpha_composite(disc)
    ImageDraw.Draw(c).ellipse((cx-R,cy-R,cx+R,cy+R),outline=NEON+(255,),width=max(1,int(S*0.022)))
    return c

big=skin(portrait.resize((1024,1024),Image.LANCZOS))
os.makedirs('designs/app-icon',exist_ok=True)
big.convert('RGB').save('designs/app-icon/captain-icon-1024.png')
for name in ['icon.png','adaptive-icon.png']: big.convert('RGB').save(f'{M}/assets/{name}')
sp=Image.new('RGB',(1284,1284),BG); sp.paste(mark(560).convert('RGB'),(362,362)); sp.save(f'{M}/assets/splash.png')

# Every iOS icon size the set names, rendered from the 1024 master (no alpha: Apple rejects it).
d=f'{M}/ios/NeonCore/Images.xcassets/AppIcon.appiconset'
for im in json.load(open(f'{d}/Contents.json'))['images']:
    fn=im.get('filename');
    if not fn: continue
    pt=float(im['size'].split('x')[0]); sc=int(im['scale'].rstrip('x')); px=round(pt*sc)
    small=skin(lit(portrait if px >= 100 else face, 1.25 if px >= 100 else 1.5 if px >= 40 else 2.2).resize((px,px),Image.LANCZOS))   # the small ones come closer to the face
    small.save(f'{d}/{fn}')
    print(fn,px)

# The header mark (transparent outside the ring) and the launch-screen mark.
os.makedirs(f'{M}/assets/brand',exist_ok=True)
for s,suf in [(32,''),(64,'@2x'),(96,'@3x')]:
    mark(s*4,bg=False).resize((s,s),Image.LANCZOS).save(f'{M}/assets/brand/captain-mark{suf}.png')
L=f'{M}/ios/NeonCore/Images.xcassets/LaunchMark.imageset'; os.makedirs(L,exist_ok=True)
imgs=[]
for s,sc in [(140,1),(280,2),(420,3)]:
    fn=f'launch-mark@{sc}x.png'; mark(s*3 if s<400 else s,bg=False).resize((s,s),Image.LANCZOS).save(f'{L}/{fn}')
    imgs.append({'idiom':'universal','filename':fn,'scale':f'{sc}x'})
json.dump({'images':imgs,'info':{'version':1,'author':'xcode'}},open(f'{L}/Contents.json','w'),indent=2)
px=big.convert('RGB').load(); n=1024*1024; dark=neon=pink=0
for y in range(1024):
    for x in range(1024):
        r,g,b=px[x,y]; dark+=r<24 and g<24 and b<32; neon+=b>200 and g>130 and r<150; pink+=r>150 and g<120 and b>90
print('dark %.3f neon %.3f pink %.4f'%(dark/n,neon/n,pink/n))
