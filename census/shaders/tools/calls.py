# usage: calls.py <regex> <pe>...: every call [IAT] whose import name matches regex, with the pushed string args (preceding 12 insns).
import sys, re, pefile
from capstone import Cs, CS_ARCH_X86, CS_MODE_32
rx=re.compile(sys.argv[1])
for path in sys.argv[2:]:
    pe=pefile.PE(path); img=pe.get_memory_mapped_image(); base=pe.OPTIONAL_HEADER.ImageBase
    imps={i.address:(i.name or b'?').decode() for d in getattr(pe,'DIRECTORY_ENTRY_IMPORT',[]) for i in d.imports}
    tgt={a:n for a,n in imps.items() if rx.search(n)}
    if not tgt: continue
    md=Cs(CS_ARCH_X86,CS_MODE_32); md.skipdata=True
    for sec in pe.sections:
        if not sec.Characteristics & 0x20000000: continue
        ins=list(md.disasm(img[sec.VirtualAddress:sec.VirtualAddress+sec.Misc_VirtualSize],base+sec.VirtualAddress))
        for k,i in enumerate(ins):
            m=re.fullmatch(r'dword ptr \[0x([0-9a-f]+)\]',i.op_str)
            if i.mnemonic in('call','mov') and m and int(m.group(1),16) in tgt:
                strs=[]
                for j in ins[max(0,k-14):k]:
                    for h in re.findall(r'0x([0-9a-f]{6,8})',j.op_str):
                        o=int(h,16)-base
                        if 0<=o<len(img)-4:
                            e=img.find(b'\0',o); t=img[o:e]
                            if 3<len(t)<80 and all(32<=c<127 or c in(9,10,13) for c in t): strs.append(t.decode().replace('\n','\\n'))
                print(f'{path.split("/")[-1]} {i.address:#x} {i.mnemonic} {tgt[int(m.group(1),16)][:60]} strs={strs}')
