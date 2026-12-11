# usage: xref.py <pe> <string> [before] [after]: find push/mov imm refs to the string VA and disassemble around them.
import sys, re, pefile
from capstone import Cs, CS_ARCH_X86, CS_MODE_32
pe=pefile.PE(sys.argv[1]); img=pe.get_memory_mapped_image(); base=pe.OPTIONAL_HEADER.ImageBase
s=sys.argv[2].encode(); bef=int(sys.argv[3],0) if len(sys.argv)>3 else 0x60; aft=int(sys.argv[4],0) if len(sys.argv)>4 else 0x20
imps={}
for d in pe.DIRECTORY_ENTRY_IMPORT:
    for i in d.imports: imps[i.address]=(i.name or b'?').decode()[:70]
md=Cs(CS_ARCH_X86,CS_MODE_32)
o=img.find(s); va=base+o; print('string',hex(va))
for m in re.finditer(re.escape(va.to_bytes(4,'little')),img):
    r=base+m.start(); print('== ref at',hex(r))
    a=r-bef
    for i in md.disasm(img[a-base:r+aft-base],a):
        c=''
        mm=re.search(r'0x([0-9a-f]{8})',i.op_str)
        if mm and int(mm.group(1),16) in imps: c='  ; '+imps[int(mm.group(1),16)]
        print(f'{i.address:x}  {i.mnemonic} {i.op_str}{c}')
