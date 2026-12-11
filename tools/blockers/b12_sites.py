# sites: or/xor then (flags untouched) signed jcc ; writes jcc addr, fallthrough, target, mnemonic, function start
import json,bisect,collections,pefile,capstone
from capstone import x86
import os
S='build/blockers'; os.makedirs(S, exist_ok=True)
man=json.load(open('census/images.json'))['images']
starts=collections.defaultdict(list)
for l in open('census/difftest_full/list.tsv'):
    if l[0]=='#':continue
    m,a,s=l.split();starts[m].append(int(a,16))
md=capstone.Cs(capstone.CS_ARCH_X86,capstone.CS_MODE_32);md.detail=True
MODB=0
for k in dir(x86):
    if k.startswith('X86_EFLAGS_MODIFY_') or k.startswith('X86_EFLAGS_RESET_') or k.startswith('X86_EFLAGS_UNDEFINED_') or k.startswith('X86_EFLAGS_SET_'): MODB|=getattr(x86,k)
SJ={'jl','jge','jle','jg','js','jns','jo','jno','jnl','jng'}
sites=[]
for n,m in man.items():
    if n in('binkw32.dll','oleacc.dll'):continue
    pe=pefile.PE(m['image']);base=int(m['base'],16);img=pe.get_memory_mapped_image()
    st=sorted(set(starts[n]))
    for j,s0 in enumerate(st):
        end=min(st[j+1] if j+1<len(st) else s0+0x4000,s0+0x4000)
        a=s0;last=None
        while a<end:
            b=img[a-base:a-base+16]
            ins=list(md.disasm(b,a,1))
            if not ins:a+=1;last=None;continue
            i=ins[0];a+=i.size
            if i.mnemonic in SJ:
                if last is not None and last.mnemonic in('or','xor'):
                    sites.append(dict(img=n,func=s0,jcc=i.address,next=i.address+i.size,mn=i.mnemonic,setter=last.address,op=last.mnemonic))
                continue
            if i.mnemonic.startswith('j') or i.mnemonic in('call','ret'): last=None;continue
            if i.eflags & MODB: last=i
json.dump(sites,open(f'{S}/b12_sites.json','w'))
print(len(sites),'sites',len({s['func'] for s in sites}),'funcs')
