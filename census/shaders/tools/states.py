# usage: states.py <driver>: immediates passed to the driver's SetRenderState / SetTextureStageState cache wrappers
# (functions that start by loading P_Statistics::sm_iNumSet{RenderState,TextureStageState}Requests).
import sys, re, json, pefile, collections
from capstone import Cs, CS_ARCH_X86, CS_MODE_32
pe=pefile.PE(sys.argv[1]); img=pe.get_memory_mapped_image(); base=pe.OPTIONAL_HEADER.ImageBase
imps={i.address:(i.name or b'?').decode() for d in pe.DIRECTORY_ENTRY_IMPORT for i in d.imports}
md=Cs(CS_ARCH_X86,CS_MODE_32); md.skipdata=True
t=next(s for s in pe.sections if s.Name.startswith(b'.text'))
ins=list(md.disasm(img[t.VirtualAddress:t.VirtualAddress+t.Misc_VirtualSize],base+t.VirtualAddress))
wr={}
for i in ins:
    m=re.search(r'\[0x([0-9a-f]+)\]',i.op_str)
    if m and int(m.group(1),16) in imps:
        n=imps[int(m.group(1),16)]
        for k in ('RenderState','TextureStageState'):
            if f'sm_iNumSet{k}Requests' in n: wr.setdefault(k,i.address)
out={}
for k,a in wr.items():
    ids=collections.Counter(); unk=0
    for j,i in enumerate(ins):
        if i.mnemonic=='call' and i.op_str==hex(a):
            pushes=[x for x in ins[max(0,j-12):j] if x.mnemonic=='push']
            idx=-1 if k=='RenderState' else -2      # RS: push value, push state ; TSS: push value, push type, push stage
            p=pushes[idx] if len(pushes)>=-idx else None
            if p and re.fullmatch(r'0x[0-9a-f]+|\d+',p.op_str): ids[int(p.op_str,0)]+=1
            else: unk+=1
    out[k]={'wrapper':hex(a),'ids':dict(sorted(ids.items())),'non_immediate_sites':unk}
print(json.dumps(out))
