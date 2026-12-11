import re,collections,json,pefile,capstone
t=open('build/gen/table.c').read()
m=re.search(r'rn_fn_addr\[\] = \{([^}]*)\}',t)
addrs={int(x.strip().rstrip('u'),16) for x in m.group(1).split(',') if x.strip()}
rows=[l.rstrip('\n').split('\t') for l in open('census/eh/catch_funclets.tsv') if l[0]!='#']
miss=collections.Counter(); tot=collections.Counter(); ex=[]
for r in rows:
    img,a,k=r[0],int(r[1],16),r[2]
    for kk in k.split(','):
        tot[kk]+=1
        if a not in addrs: miss[kk]+=1; ex.append((img,r[1],kk,r[-1]))
print('targets by kind',dict(tot)); print('not lifted entry',dict(miss)); print(ex[:12])
aux=[l.split('\t') for l in open('census/eh/aux_continuations.txt') if l.strip()]
print('aux_continuations',len(aux),'not in table',sum(1 for x in aux if int(x[0],16) not in addrs))
sn=[l.split() for l in open('census/eh/snap_continuations.txt') if l.strip()]
print('snap',len(sn),'not in table',sum(1 for x in sn if int(x[0],16) not in addrs))
# filters
man=json.load(open('census/images.json'))['images']
md=capstone.Cs(capstone.CS_ARCH_X86,capstone.CS_MODE_32)
av=collections.Counter(); kinds=collections.Counter(); avlist=[]
for r in rows:
    if 'seh_filter' not in r[2]: continue
    img=r[0]; a=int(r[1],16)
    mm=man[img]; pe=pefile.PE(mm['image']); base=int(mm['base'],16)
    data=pe.get_memory_mapped_image()[a-base:a-base+160]
    txt=[(i.mnemonic,i.op_str) for i in md.disasm(data,a)]
    s=' ; '.join(f'{x} {y}' for x,y in txt[:14])
    const1 = txt[:2]==[('mov','eax, 1'),('ret','')] or txt[:2]==[('xor','eax, eax'),('inc','eax')]
    if const1: kinds['catch-all (mov eax,1; ret)']+=1
    elif 'c0000005' in s or '0xc0000005' in s: kinds['mentions 0xc0000005']+=1; avlist.append((img,r[1]))
    else: kinds['other']+=1
print(dict(kinds)); print(avlist[:10])
print(collections.Counter(r[0] for r in rows if 'seh_filter' in r[2]).most_common(8))
