# usage: dis.py <pe> <start> <end>: disassemble with import names annotated
import sys, re, pefile
from capstone import Cs, CS_ARCH_X86, CS_MODE_32
pe=pefile.PE(sys.argv[1]); img=pe.get_memory_mapped_image(); base=pe.OPTIONAL_HEADER.ImageBase
imps={i.address:(i.name or b'?').decode()[:80] for d in getattr(pe,'DIRECTORY_ENTRY_IMPORT',[]) for i in d.imports}
a,b=int(sys.argv[2],0),int(sys.argv[3],0)
for i in Cs(CS_ARCH_X86,CS_MODE_32).disasm(img[a-base:b-base],a):
    c=''
    for h in re.findall(r'0x([0-9a-f]{6,8})',i.op_str):
        v=int(h,16)
        if v in imps: c+='  ; '+imps[v]
        elif 0<=v-base<len(img):
            o=v-base; e=img.find(b'\0',o); t=img[o:e]
            if 3<len(t)<90 and all(32<=x<127 or x in(9,10) for x in t): c+='  ; "'+t.decode().replace('\n','\\n')+'"'
    print(f'{i.address:x}  {i.mnemonic} {i.op_str}{c}')
