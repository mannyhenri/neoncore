"""One filmed figure -> its loop: keyed off the green, matched to the drawn still, the drawing itself wherever nothing moves."""
import subprocess,sys,numpy as np
from PIL import Image
from scipy import ndimage as nd
W,H=1280,720
def clip(mp4): return np.frombuffer(subprocess.run(['ffmpeg','-v','error','-i',mp4,'-f','rawvideo','-pix_fmt','rgb24','-'],capture_output=True).stdout,np.uint8).reshape(-1,H,W,3)
def place(rows,j,i,w,h):
    n=len(rows[j]); HH=H//len(rows); one=len(rows)==1; k=(.95 if one else .985)*HH/h; aw,ah=round(w*k),round(h*k)
    return k,1280/n*(i+.5),HH*(j+1)-ah-(8 if one else 3),ah,min(1280/n,640 if n==2 else 427)
def loop(seg,lo,hi,least,most):
    """The two moments most alike: (start, end) with least..most frames between them."""
    s=seg[:, ::6, ::6].astype(np.int16); best=None
    for a in range(lo,hi-least):
        for b in range(a+least,min(hi,a+most)+1):
            if b>=len(s): break
            d=np.abs(s[a]-s[b]).mean()+(np.abs((s[min(a+1,len(s)-1)]-s[a])-(s[b]-s[b-1])).mean())*.5
            if best is None or d<best[0]-.02: best=(d,a,b)
    return best
def figure(F,still,rows,j,i,step=2,window=None):
    name,cyc,(f,w,h,c,r)=rows[j][i]; k,cx,y0,ah,col=place(rows,j,i,w,h)
    x0=int(round(cx-col/2)); x1=int(round(cx+col/2)); y1=y0+ah; seg=F[:,y0:y1,x0:x1]
    S=np.asarray(still.convert('RGB')).astype(np.float32)[y0:y1,x0:x1]
    if window: d,a,b=loop(seg,*window)
    else: d,a,b=0,0,len(F)-1
    solid=nd.binary_erosion((S[...,1]-np.maximum(S[...,0],S[...,2]))<20,iterations=4); q=np.linspace(0,100,41); lut=[]
    f0=seg[0].astype(np.float32)
    for ch in range(3): lut.append((np.maximum.accumulate(np.percentile(f0[...,ch][solid],q)+np.arange(41)*1e-3),np.percentile(S[...,ch][solid],q)))
    cw=int(round((x1-x0)/k)); art=Image.new('RGBA',(cw,h)); cell=Image.open(f).convert('RGBA').crop((c*w,r*h,(c+1)*w,(r+1)*h)); art.paste(cell,((cw-w)//2,0)) if cw>=w else art.paste(cell.crop(((w-cw)//2,0,(w-cw)//2+cw,h)),(0,0))
    A=np.asarray(art).astype(np.float32); fr=[]
    for t in range(a,b,step):
        x=np.asarray(Image.fromarray(seg[t]).resize((cw,h),Image.LANCZOS)).astype(np.float32); key=x[...,1]-np.maximum(x[...,0],x[...,2])
        al=np.clip(1-(key-10)/36,0,1); inner=nd.uniform_filter(nd.binary_erosion(al>.5).astype(np.float32),3); al=np.minimum(al,np.clip(inner*1.35,0,1))
        lb,m=nd.label(al>.3)
        if m>1: size=nd.sum(al>.3,lb,range(m+1)); al=np.where((size<40)[lb]&(lb>0),0,al)
        o=[np.interp(x[...,ch],*lut[ch]) for ch in range(3)]; o[1]=np.minimum(o[1],np.maximum(o[0],o[2])+(22 if name in('core','engineer') else 5)); fr.append(np.dstack(o+[al*255]))
    fr=np.stack(fr); g=lambda z: nd.gaussian_filter(z,(1.6,1.6,0))
    pre=g(A*(A[...,3:]/255)); move=np.zeros((h,cw),np.float32)
    for z in fr: move=np.maximum(move,np.abs(g(z*(z[...,3:]/255))-pre).max(2))
    stay=(move<20)&(A[...,3]>250); stay=nd.binary_opening(stay,iterations=2); m=nd.gaussian_filter(nd.binary_erosion(stay,iterations=2).astype(np.float32),2.2)[...,None]; m=np.where(stay[...,None],m,0)
    out=[Image.fromarray((z*(1-m)+A*m).clip(0,255).astype(np.uint8),'RGBA') for z in fr]
    return out,dict(name=name,cycle=cyc,loop=(a,b,round(float(d),2)),still=round(float(stay.sum()/max(1,(A[...,3]>250).sum())),2),w=w,h=h,cw=cw)
