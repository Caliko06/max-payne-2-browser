# Capstone linear sweep of .text: every indirect call through [reg+disp] with disp in a set; prints address and preceding 6 insns.
import sys, pefile
from capstone import Cs, CS_ARCH_X86, CS_MODE_32, x86
pe=pefile.PE(sys.argv[1]); img=pe.get_memory_mapped_image(); base=pe.OPTIONAL_HEADER.ImageBase
md=Cs(CS_ARCH_X86,CS_MODE_32); md.detail=True; md.skipdata=True
t=next(s for s in pe.sections if s.Name.startswith(b'.text'))
ins=[i for i in md.disasm(img[t.VirtualAddress:t.VirtualAddress+t.Misc_VirtualSize],base+t.VirtualAddress)]
want={int(x,16) for x in sys.argv[2].split(',')}
for k,i in enumerate(ins):
    if i.mnemonic=='call' and i.operands and i.operands[0].type==x86.X86_OP_MEM and i.operands[0].mem.base!=0 and (i.operands[0].mem.disp&0xffffffff) in want:
        print(hex(i.address), i.op_str, ' | ', ' ; '.join(f'{j.mnemonic} {j.op_str}' for j in ins[max(0,k-6):k]))
