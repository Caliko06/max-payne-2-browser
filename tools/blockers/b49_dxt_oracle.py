import os,sys,struct,collections,re
D='dxt49'
def x5(v):return (v<<3)|(v>>2)
def x6(v):return (v<<2)|(v>>4)
def color(b,dxt1):
    c0,c1=b[0]|b[1]<<8,b[2]|b[3]<<8
    bits=int.from_bytes(b[4:8],'little')
    R=[x5(c0>>11),x5(c1>>11)];G=[x6(c0>>5&63),x6(c1>>5&63)];B=[x5(c0&31),x5(c1&31)]
    P=[(R[0],G[0],B[0],255),(R[1],G[1],B[1],255)]
    if c0>c1 or not dxt1:
        P.append(((2*R[0]+R[1]+1)//3,(2*G[0]+G[1]+1)//3,(2*B[0]+B[1]+1)//3,255))
        P.append(((R[0]+2*R[1]+1)//3,(G[0]+2*G[1]+1)//3,(B[0]+2*B[1]+1)//3,255))
    else:
        P.append(((R[0]+R[1])//2,(G[0]+G[1])//2,(B[0]+B[1])//2,255));P.append((0,0,0,0))
    return [P[bits>>(2*k)&3] for k in range(16)]
def alpha5(b):
    a=[b[0],b[1]]
    if a[0]>a[1]: a+=[((7-k)*a[0]+k*a[1]+3)//7 for k in range(1,7)]
    else: a+=[((5-k)*a[0]+k*a[1]+2)//5 for k in range(1,5)]+[0,255]
    bits=int.from_bytes(b[2:8],'little');return [a[bits>>(3*k)&7] for k in range(16)]
def decode(fmt,src,w,h,pitch):
    bs=8 if fmt==0x31545844 else 16
    out=[None]*(w*h)
    for by in range((h+3)//4):
        for bx in range((w+3)//4):
            b=src[by*pitch+bx*bs:by*pitch+bx*bs+bs]
            if fmt==0x31545844: px=color(b,True)
            elif fmt==0x33545844:
                px=color(b[8:],False)
                px=[(p[0],p[1],p[2],(b[k//2]>>(4*(k&1))&15)*17) for k,p in enumerate(px)]
            else:
                px=color(b[8:],False);al=alpha5(b);px=[(p[0],p[1],p[2],al[k]) for k,p in enumerate(px)]
            for k in range(16):
                x,y=bx*4+(k&3),by*4+(k>>2)
                if x<w and y<h: out[y*w+x]=px[k]
    return out
files=sorted(f for f in os.listdir(D) if f.endswith('.src'))
bad=0;n=0;lay=0;fm=collections.Counter()
dec={}
for f in files:
    m=re.match(r'(\d+)_([0-9a-f]{8})_(\w+)_(\d+)x(\d+)_p(\d+)\.src',f);seq,fmt,kind,w,h,p=m.groups();fmt=int(fmt,16);w,h,p=int(w),int(h),int(p)
    bs=8 if fmt==0x31545844 else 16
    if p!=((w+3)//4)*bs or os.path.getsize(f'{D}/{f}')!=p*((h+3)//4): lay+=1
    src=open(f'{D}/{f}','rb').read();out=open(f'{D}/{f[:-4]}.out','rb').read()
    ref=decode(fmt,src,w,h,p)
    got=[tuple(struct.unpack('<4B',out[4*i:4*i+4])) for i in range(w*h)]  # B G R A
    got=[(g[2],g[1],g[0],g[3]) for g in got]
    n+=1;fm[(hex(fmt),kind)]+=1
    if got!=ref: bad+=1; print('DIFF',f) if bad<5 else 0
    dec[int(seq)]=(w,h,ref,fmt,kind)
print('files',n,'layout violations',lay,'decoder diffs',bad,dict(fm))
# mip consistency: consecutive uploads with halving size
def box(ref,w,h):
    nw,nh=max(1,w//2),max(1,h//2);o=[]
    for y in range(nh):
        for x in range(nw):
            ps=[ref[min(h-1,2*y+j)*w+min(w-1,2*x+i)] for j in range(2) for i in range(2)]
            o.append(tuple(sum(p[c] for p in ps)/4 for c in range(4)))
    return o
import math
psn=[];pairs=0
ks=sorted(dec)
for a,b in zip(ks,ks[1:]):
    if b!=a+1:continue
    wa,ha,ra,fa,ka=dec[a];wb,hb,rb,fb,kb=dec[b]
    if fa!=fb or ka!=kb or wa<8 or ha<8 or (wb,hb)!=(wa//2,ha//2):continue
    e=box(ra,wa,ha);mse=sum(sum((e[i][c]-rb[i][c])**2 for c in range(3)) for i in range(len(e)))/(3*len(e))
    psn.append(99 if mse==0 else 10*math.log10(255*255/mse));pairs+=1
psn.sort()
print('mip pairs',pairs,'PSNR dB min %.1f p10 %.1f median %.1f'%(psn[0],psn[len(psn)//10],psn[len(psn)//2]) if psn else 'none')
print('below 15 dB:',sum(1 for x in psn if x<15))
