"""The filmed loops: every cycle of every figure, from designs/motion/<clip>.mp4 to dashboard/public/world/**/<sheet>.motion/<cycle>.webp,
and their widths to dashboard/src/world/loops.generated.ts. `python3 build_motion.py` for all, or name the clips: `build_motion.py c07 c16`.
Each clip starts and ends on the drawn still (designs/motion/<clip>.jpg), which is what makes it loop. Needs ffmpeg, numpy, scipy, pillow."""
import sys,os,json,numpy as np
from motion import clips,motion
from PIL import Image
from scipy import ndimage as nd
OUT=clips.ROOT+'/dashboard/public'; SRC=clips.ROOT+'/designs/motion/'; TS=clips.ROOT+'/dashboard/src/world/loops.generated.ts'
HEAD="// Written by scripts/world/build_motion.py. Sheet -> cycle -> width of the loop's picture, in the sheet's cell pixels.\nexport const LOOPS: Record<string, Record<string, number>> = "
WALK_MS=740   # one turn, two steps: WorldScene.tsx WALK_CELLS_PER_SECOND is this pace
CREW=('mechanic','pilot','scout')
def tagfind(A,ref):
    best=None; h,w=ref.shape[:2]
    for y in range(135,200):
        for x in range(150,225):
            p=A[y:y+h,x:x+w]
            if p.shape!=ref.shape: continue
            d=np.abs(p-ref).mean()
            if best is None or d<best[0]: best=(d,x,y)
    return best
def tag(fr,A,ref):
    """His name tag is lettering a film smears: the drawn one is laid back, moved with the cloth under it."""
    d,x,y=tagfind(A,ref); m=9; h,w=ref.shape[:2]
    if d>14: return fr,('no tag',round(float(d),1))
    src=A[y:y+h,x:x+w]; ring=np.ones((h+2*m,w+2*m),bool); ring[m:m+h,m:m+w]=False; base=nd.gaussian_filter(A[y-m:y+h+m,x-m:x+w+m,:3],(1,1,0)); n=0; last=(0,0)
    f=np.ones((h,w)); f=np.pad(f,1)[1:-1,1:-1]; soft=np.minimum(1,np.minimum.outer(np.minimum(np.arange(1,h+1),np.arange(h,0,-1)),np.minimum(np.arange(1,w+1),np.arange(w,0,-1)))/2.5)[...,None]
    for z in fr:
        g=nd.gaussian_filter(z[y-m-12:y+h+m+12,x-m-12:x+w+m+12,:3],(1,1,0)); best=None
        for dy in range(-12,13):
            for dx in range(-12,13):
                p=g[12+dy:12+dy+h+2*m,12+dx:12+dx+w+2*m]; e=np.abs(p-base).mean(2)[ring].mean()+.12*np.hypot(dx-last[0],dy-last[1])
                if best is None or e<best[0]: best=(e,dx,dy)
        e,dx,dy=best
        if e<13: last=(dx,dy); q=z[y+dy:y+dy+h,x+dx:x+dx+w,:3]; q[:]=q*(1-soft)+src[...,:3]*soft; n+=1
    return fr,(n,len(fr))
def edge(a):
    fig=a[...,3]>110; ring=nd.binary_dilation(fig,iterations=2)&~fig; o=np.zeros_like(a); o[ring]=(226,236,248,235); al=a[...,3:].astype(float)/255; o=o.astype(float); r=np.empty_like(o); r[...,3]=a[...,3]+o[...,3]*(1-al[...,0]); r[...,:3]=a[...,:3]*al+o[...,:3]*(1-al); return r.clip(0,255).astype(np.uint8)
def lift(a):
    a=a.astype(np.float32).copy(); c=(a[...,:3]/255)**.72*1.08; g=c.mean(2,keepdims=True); a[...,:3]=np.clip((g+(c-g)*1.35)*255,0,255); return a.astype(np.uint8)
def whites(z,lo,hi):
    """A gap between an arm and the body that the drawn sheet left white."""
    s=slice(int(z.shape[0]*lo),int(z.shape[0]*hi)); p=z[s]; w=(p[...,:3].min(2)>186)&(np.ptp(p[...,:3],axis=2)<22)&(p[...,3]>60); lb,n=nd.label(w); size=nd.sum(w,lb,range(n+1)); w=(size>14)[lb]&w; w=nd.binary_dilation(w,iterations=2)&(p[...,:3].min(2)>105); p[...,3][w]=0
ref=np.asarray(Image.open(clips.B+'captain.png').convert('RGBA').crop((2*400,2*720,3*400,3*720))).astype(np.float32)[158:180,150:192]
SKIP={('c08','hunter')}
WINDOW={'walk':(4,93,20,40)}
def one(clip,j,i,F,still):
    rows=clips.CLIPS[clip][0]; name,cyc,_=rows[j][i]
    if (clip,name) in SKIP: return
    fr,info=motion.figure(F,still,rows,j,i,step=1 if cyc=='walk' else 2,window=(0,50,24,48) if (clip,name)==('c17','scout') else WINDOW.get(cyc))
    fr=[np.asarray(x).copy() for x in fr]; note=''
    if name=='captain':
        cw=fr[0].shape[1]; o=(cw-400)//2; A=np.zeros((720,cw,4),np.float32); f,w,h,c,r=rows[j][i][2]; A[:,o:o+400]=np.asarray(Image.open(f).convert('RGBA').crop((c*w,r*h,(c+1)*w,(r+1)*h))); fr=[z.astype(np.float32) for z in fr]; fr,note=tag(fr,A,ref); fr=[z.clip(0,255).astype(np.uint8) for z in fr]
    if name=='quartermaster': [whites(z,.45,.9) for z in fr]
    if name=='mechanic' and cyc in('idle','repair','kneel','rest','call','alert','sit','walk'): [whites(z,.3,.9) for z in fr]
    W=info['cw']
    if name in CREW:
        W=W//2; fr=[edge(lift(np.asarray(Image.fromarray(z).resize((W,256),Image.LANCZOS)))) for z in fr]; sheet=f'/world/crew/{name}.png'
    else: sheet=f"/world/bridge/{name if name in('captain','engineer','operator','inspector','hunter','quartermaster','core') else 'captain-'+name}.png"
    p=OUT+sheet.replace('.png','.motion'); os.makedirs(p,exist_ok=True); im=[Image.fromarray(z,'RGBA') for z in fr]
    im[0].save(f'{p}/{cyc}.webp',save_all=True,append_images=im[1:],duration=round(WALK_MS/len(fr)) if cyc=='walk' else round(1000/12),loop=0,quality=50,alpha_quality=70,method=4)
    print(clip,name,cyc,info['loop'],'still',info['still'],len(fr),note,os.path.getsize(f'{p}/{cyc}.webp')//1024,'KB',flush=True); return sheet,cyc,W
def table():
    """loops.generated.ts keeps what it had for clips that were not rebuilt."""
    try: return json.loads(open(TS).read().split('= ',1)[1].rstrip().rstrip(';'))
    except (OSError,IndexError): return {}
if __name__=='__main__':
    all_=table()
    for clip in sys.argv[1:] or list(clips.CLIPS):
        F=motion.clip(SRC+clip+'.mp4'); still=Image.open(SRC+clip+'.jpg'); rows=clips.CLIPS[clip][0]
        for j,r in enumerate(rows):
            for i in range(len(r)):
                x=one(clip,j,i,F,still)
                if x: all_.setdefault(x[0],{})[x[1]]=x[2]
    open(TS,'w').write(HEAD+json.dumps({k:dict(sorted(all_[k].items())) for k in sorted(all_)},indent=2)+';\n')
