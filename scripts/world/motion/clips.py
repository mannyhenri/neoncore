"""What each clip shows: the still it was filmed from (its first and last picture) and what was asked of the camera."""
from PIL import Image
import os
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),'../../..')); B=ROOT+'/dashboard/public/world/bridge/'; I=ROOT+'/designs/motion/'   # the drawn sheets; the crew at 512 px, before their outline
G=(0,177,64); CAP=(400,720); POST=(400,640); QM=(320,560); CORE=(512,560); CREW=(512,512)
def cap(n,r,c): return (B+('captain' if n=='captain' else 'captain-'+n)+'.png',*CAP,c,r)
def post(n,r,c): return (B+n+'.png',*(QM if n=='quartermaster' else POST),c,r)
def core(r): return (B+'core.png',*CORE,0,r)
def crew(r,c): return [(I+f'crew-{n}.webp',*CREW,c,r) for n in ('mechanic','pilot','scout')]
R=dict(idle=0,brief=1,call=2,log=3,celebrate=4,worry=5); P=dict(idle=0,work=1,call=2)
CR={n:i for i,n in enumerate(['idle','walk','work','kneel','repair','tend','alert','rest','call','jump','sit'])}
A=('captain','general','commander')
S="Locked static camera, flat plain green background that never changes, no shadows, no new objects. "
E=" The drawn pixel-art style, faces, clothes, colours and sizes stay exactly the same as in the picture. Everyone keeps facing the same way, feet planted and never sliding. Smooth, natural, human movement with weight. The last moment matches the first exactly. No talking, no text."
three="Three separate pixel-art figures stand side by side. "
# name -> (rows of [(figure, cycle, cell)], prompt)
def row3(c,k,col): return [(n,k,cap(n,R[k],col)) for n in c]
def cr(k,col): return [(n,k,x) for n,x in zip(('mechanic','pilot','scout'),crew(CR[k],col))]
idle="stands at ease reading the tablet he holds: calm visible breathing in the chest and shoulders, one slow blink, a small shift of weight, the head tilts slightly while the eyes follow the page"
tap="works on the tablet he holds: his pointing finger taps the screen twice, then swipes slowly across it, the fingertip staying on or just above the screen the whole time, eyes on the screen"
worry="thinks hard about bad news on the glowing tablet: hand at the chin, he slowly strokes his beard, gives a slight worried shake of the head and exhales, the hand staying at the chin"
wave="waves to call someone over: the raised open hand swings in a wide clear arc from side to side from a steady elbow like a windscreen wiper, four full relaxed swings"
CLIPS={
 'c01':([row3(A,'idle',0)],three+"Each man "+idle+"."),
 'c02':([row3(('admiral','president'),'idle',0)+[('quartermaster','idle',post('quartermaster',0,0))]],three+"The two men on the left each: "+idle+". The woman on the right stands at ease holding a closed case at her side: calm breathing, one slow blink, she glances slightly to the side and back."),
 'c03':([row3(A,'brief',0)],three+"Each man "+tap+"."),
 'c04':([row3(('admiral','president'),'brief',0)+[('hunter','idle',post('hunter',0,0))]],three+"The two men on the left each: "+tap+". The man on the right stands guard with his long prod resting on the floor: calm breathing, he slowly turns his eyes to look around and back, his grip on the prod shifts slightly."),
 'c05':([row3(('admiral','president'),'call',2)+[('quartermaster','call',post('quartermaster',2,2))]],three+"Each of the three "+wave+". The other arm stays down."),
 'c06':([row3(('admiral','president'),'log',2)+[('quartermaster','work',post('quartermaster',1,1))]],three+"Each of the three is writing notes on the tablet or clipboard they hold: the writing hand stays on the page the whole time and makes small continuous natural handwriting strokes, moving slowly along a line and back, eyes down on the page."),
 'c07':([row3(A,'celebrate',1)],three+"Each man stands tall, then smoothly raises his right hand to his brow in a crisp respectful greeting, holds it for a moment with a proud small nod, and smoothly lowers the arm back to his side."),
 'c08':([row3(('admiral','president'),'celebrate',1)+[('hunter','call',post('hunter',2,0))]],three+"The two men on the left each stand tall, then smoothly raise the right hand to the brow in a crisp respectful greeting, hold it for a moment with a proud small nod, and smoothly lower the arm back to the side. The man on the right "+wave+"."),
 'c09':([row3(A,'worry',2)],three+"Each man "+worry+"."),
 'c10':([row3(('admiral','president'),'worry',2)+[('hunter','work',post('hunter',1,1))]],three+"The two men on the left each: "+worry+". The man on the right studies the small mechanical beetle in the glass jar he holds up: he slowly tilts the jar a little one way and back, leaning in slightly, eyes on it."),
 'c11':([[(n,'idle',post(n,0,0)) for n in ('engineer','operator','inspector')]],three+"Left: the woman in yellow stands relaxed, breathing calmly, she shifts her weight slightly and looks to the side and back. Middle: the man listens to his headphone held at the ear, nodding very slightly, eyes moving. Right: the woman in the long coat stands straight, breathing calmly, her fingers slowly turning the brass calliper."),
 'c12':([[(n,'work',post(n,1,1)) for n in ('engineer','operator','inspector')]],three+"Left: the woman in yellow holds the plasma cutter steady with both hands, its small blue flame flickers and hisses, her arms make tiny steady corrections. Middle: the man reads the long paper strip as it slides steadily through his hands, eyes following the lines. Right: the woman in the long coat holds a small metal gear up to her eye and measures it with the calliper, turning the gear slowly between her fingers."),
 'c13':([[(n,'call',post(n,2,0)) for n in ('engineer','operator','inspector')]],three+"Each of the three "+wave+". The other arm stays where it is."),
 'c14':([[('core',k,core(i)) for i,k in ((0,'low'),(1,'normal'))]],"Two separate industrial reactor machines stand side by side, completely still metal. Left: almost powered down, faint thin blue sparks flicker slowly inside the dim glass tube. Right: running normally, blue lightning crawls and branches smoothly and continuously inside the glass tube, its glow gently pulsing. Only the light inside the glass and the small lamps change; the machines never move."),
 'c15':([[('core',k,core(i)) for i,k in ((2,'high'),(3,'warn'))]],"Two separate industrial reactor machines stand side by side, completely still metal. Left: running at full power, bright blue lightning churns fast and continuously inside the glass tube. Right: overheating, orange lightning churns violently inside the glass tube, the red warning lamps at the top pulse on and off, and thin steam drifts up from the pipes at both sides. Only light, lamps and steam change; the machines never move."),
 'c16':([cr('idle',0),cr('walk',0)],"Six separate small pixel-art figures in two rows of three. TOP ROW: the three stand at ease, calm visible breathing, a small shift of weight, a glance to the side and back. BOTTOM ROW: the three walk on the spot as if on a treadmill, facing right, a natural steady walking cycle with legs passing each other and arms swinging, staying exactly in place in the picture."),
 'c17':([cr('work',1),cr('kneel',2)],"Six separate small pixel-art figures in two rows of three. TOP ROW, standing: the left one turns the big wrench with both hands in short steady strokes; the middle one taps and scrolls on the tablet; the right one reads the glowing scanner and moves it slowly left and right. BOTTOM ROW, kneeling on one knee: each taps and scrolls on the tablet they hold with a small nod, the hand staying at the screen."),
 'c18':([cr('repair',2),cr('tend',2)],"Six separate small pixel-art figures in two rows of three. TOP ROW, kneeling: each welds something at their feet with one hand, bright small sparks flicker continuously, the hand making small steady movements. BOTTOM ROW, crouching: each adjusts the small glowing device on the ground, the fingers turning its top gently one way and back, the hand staying on the device."),
 'c19':([cr('alert',2),cr('rest',0)],"Six separate small pixel-art figures in two rows of three. TOP ROW, standing: each waves to call someone over, the raised hand swinging in a wide clear arc from side to side above the head, four full relaxed swings, the other arm down. BOTTOM ROW, kneeling: each slowly raises one hand to wipe the sweat from the brow, breathes out, and lowers the hand back to the knee."),
 'c20':([cr('call',1),cr('sit',0)],"Six separate small pixel-art figures in two rows of three. TOP ROW, standing: each speaks urgently into the radio held at the ear with one hand while the other open hand gestures forward and back, asking for help. BOTTOM ROW, sitting upright on nothing with hands on the knees: each sits resting, calm breathing, a slow blink, the head turning slightly to look around and back."),
}
def still(name):
    rows,_=CLIPS[name]; S_=Image.new('RGB',(1280,720),G); H=720//len(rows)
    for j,cells in enumerate(rows):
        n=len(cells)
        for i,(_,_,(f,w,h,c,r)) in enumerate(cells):
            a=Image.open(f).convert('RGBA').crop((c*w,r*h,(c+1)*w,(r+1)*h)); k=(.95 if len(rows)==1 else .985)*H/h; a=a.resize((round(w*k),round(h*k)),Image.LANCZOS)
            S_.paste(a,(round(1280/n*(i+.5)-a.width/2),H*(j+1)-a.height-(8 if len(rows)==1 else 3)),a)
    return S_
CLIPS['c21']=([[('hunter','call',post('hunter',2,0))]],'')
CLIPS['wave2']=([row3(A,'call',2)],''); CLIPS['write']=([row3(A,'log',2)],'')
