# MP2 blockers learned from rv4102, codepdbh and MP1

Rows live in `census/blockers.tsv` (59 rows: 51 blockers, 8 rejected groups). Every address is ours
(`census/images.json` bases), converted from rv4102's base map (`ref/rv4102/mp2recomp/modules.py`) and
codepdbh's (`ref/codepdbh/config/pc/modules.json`), then disassembled on `build/img/*` (rebased copies of
`game/mp2`) with capstone 5.0.7. Gate: 39 of 39 rows with an address are `verified_on_our_bytes=yes`.

Labels: an address and its instruction are FACT (printed this session). A cause copied from a source is a
lead unless the row says how it was checked; B01's key spelling, B43, B46-B50 are INFERENCE.

## Top 10 on the critical chain, in the order boot hits them

| # | row | address | what to do before running |
|---|---|---|---|
| 1 | B05, B06 | msvcr71 `0x12e01949`, `0x12e018a0` | CRT looks up `FlsAlloc` and `InitializeCriticalSectionAndSpinCount` by name. `GetModuleHandleA("kernel32.dll")` non-NULL, `GetProcAddress("Fls*")` NULL, spin-count CS served. |
| 2 | B07, B08 | msvcr71 `0x12e021a2`, `0x12e0b01c` | Two CRT functions only a gap scan or the runtime `_initterm` table reaches. Seed both. |
| 3 | B10, B11, B12 | mfc71 `0x12c0a8dc`, IAT `0x12c016b4` | MFC initializer hidden by a false data seed; `CWnd::Create` needs the WH_CBT hook called from `CreateWindowExA`; difftest or/xor + jcc flags (CString::GetBuffer failure). |
| 4 | B32 | rlmfc `0x10003660`, const `0x1001e698` | `processorSpeedTest` spins until QPC advances 0.5 s. Same clock for QPC and rdtsc; patch the double 0.5 to 0.01 as MP1 did. |
| 5 | B33, B34, B17 | driver `0x1081663c`/`0x1082ca05`, rlmfc `0x100022c7`, msvcr71 `0x12e0539f` | CPUID policy: no SSE, no SSE2, no 3DNow!. Then the driver takes x87 T&L, `floor`/`pow` take x87 (flag `0x12e4b300` = 0), and the `orps` probe is moot. |
| 6 | B01, B02, B03 | exe `0x40aad0`, `0x53e8ab`, `0x401400` | Seed `HKCU\Software\Remedy Entertainment\Max Payne 2\Video Settings` (6 values) and pass `-nodialog`; otherwise the MFC startup dialog blocks. |
| 7 | B36 | driver `0x1085c984` | `d3d8.dll` is loaded by name; serve `Direct3DCreate8`, cdecl `ValidateVertexShader`/`ValidatePixelShader`, `DebugSetMute` through GetProcAddress. |
| 8 | B15 | driver `0x10829498` | Every D3D8 out-pointer method must write it (GetDevice then CopyRects at `0x108294b7`); a generic D3D_OK stub sends the driver through a float as code. |
| 9 | B38, B18, B37 | grphmfc `0x10206a60`, driver `0x108580e0`, physsim `0x116a114c` | C++ throw/catch in 23 of 27 images and `_setjmp3`/`longjmp` in 3: MP1 dead frames, continuation scan and setjmp return seeds over all images. |
| 10 | B23 | msvcr71 `0x12e03d62` | `fmod` and the other x87 math entries go through a classifying dispatcher; codepdbh's lifter returned fmod(0,40)=40 and broke the run cycle. Difftest them before the first level. |

Next after the top 10: B21/B22 input and audio (DirectInputCreateA v7; sndmfc drops GUID-less DirectSound
devices into "Null Audio Device", `0x10606266`), B40 bullet-time clocks (`0x10e017a0`), B30 saves (`0x41d15a`),
B44 quicksave stall, B47 file probing over HTTP, B48 ending.

## Rejected (8 groups, reasons in the TSV)

PS2 path of codepdbh (different binary), touch AIM design, WidescreenFix ASI spin, Android device issues,
NFS Carbon code inside codepdbh's runtime (the `foobar` CD switch: 0 hits in all 27 MP2 images),
rv4102's replay tool, MP1 build hygiene, codepdbh's real-registry incident (native Windows only).
B25 (ARM32 unaligned `fstp` at rlmfc `0x10003791`) is kept as a row but does not apply: wasm stores are unaligned-safe.

## UNKNOWN

- Which game `__try` bodies expect a hardware fault (B39); wasm raises none.
- Where the engine probes loose files before `.ras` (B47) and the `.ras` name builder (no ASCII `MP2_`/`.ras` string in exe, rlmfc, X_SharedDB).
- MP2 ending timing (B48) and peak level heap (B46): need a run.
- Which mfc71 ordinal is `CString::GetBuffer` (B12).

## Reproduce

Save the two scripts below as `v.py` and `h.py` in one directory, run from the repo root.
`python3 v.py <space> <addr> [n]` where space is `ours`, `rv` (rv4102 VA), `cp` (codepdbh VA), `rva:<module>`.
Example: `python3 v.py cp 0x603D62 3` prints
`[cp 0x603d62] -> msvcr71.dll 0x12e03d62 (img base 0x12e00000) | 0x12e03d62: mov edx, 0x12e4f990 ; 0x12e03d67: jmp 0x12e05d44 ; ...`.
`h.py` adds `exports(module, regex)`, `strs(module, text)`, `refs(module, va)`, `imp(module, name)` used in the evidence column.

```python
# usage: v.py SPACE ADDR [N]   SPACE in ours|rv|cp|pref:<module>  ; prints our module, our VA, N instructions from build/img (rebased) bytes
import sys,json,pefile,capstone,functools
R="$(git rev-parse --show-toplevel)/"
ours=json.load(open(R+'census/images.json'))['images']
rv={'msvcr71.dll':0x7C340000,'msvcp71.dll':0x7C3A0000,'mfc71.dll':0x5F400000,'oleacc.dll':0x7ACC0000,'rlmfc.dll':0x10000000,'grphmfc.dll':0x10400000,'e2mfc.dll':0x10800000,'sndmfc.dll':0x11000000,'eax.dll':0x18E00000,'binkw32.dll':0x19000000,'e2_d3d8_driver_mfc.dll':0x11400000,'x_shareddbmfc.dll':0x12000000,'x_helpersmfc.dll':0x12800000,'x_messagemfc.dll':0x12A00000,'x_levelmfc.dll':0x12E00000,'x_levelruntimemfc.dll':0x13200000,'x_physicalsimulationmfc.dll':0x13600000,'x_audiomfc.dll':0x14400000,'x_modesmfc.dll':0x14A00000,'x_basicmodesmfc.dll':0x15000000,'x_inputmfc.dll':0x15800000,'x_gameobjectsmfc.dll':0x15C00000,'kf2mfc.dll':0x18000000,'psyslibmfc.dll':0x18800000,'t_graphmfc.dll':0x18A00000,'sysinfo.dll':0x18C00000,'maxpayne2.exe':0x400000}
cpj=json.load(open(R+'ref/codepdbh/config/pc/modules.json'))['modules']
cp={m['file'].split('/')[-1].lower():(m['guest_base'],m['size_of_image']) for m in cpj}
def tomine(space,a):
    if space=='ours':
        for k,v in ours.items():
            b=int(v['base'],16)
            if b<=a<b+int(v['size'],16): return k,a
    elif space=='rv':
        best=None
        for k,b in rv.items():
            if b<=a and (best is None or b>rv[best]): best=k
        return best, a-rv[best]+int(ours[best]['base'],16)
    elif space=='cp':
        for k,(b,s) in cp.items():
            if b<=a<b+s: return k, a-b+int(ours[k]['base'],16)
    elif space.startswith('pref:'):
        k=space[5:]; pe=pefile.PE(R+'game/mp2/'+ours[k]['file'],fast_load=True)
        return k, a-pe.OPTIONAL_HEADER.ImageBase+int(ours[k]['base'],16)
    elif space.startswith('rva:'):
        k=space[4:]; return k, a+int(ours[k]['base'],16)
    raise SystemExit('unmapped')
@functools.lru_cache(None)
def pe(k): return pefile.PE(R+ours[k]['image'],fast_load=True)
def dis(k,va,n):
    p=pe(k); base=p.OPTIONAL_HEADER.ImageBase
    data=p.get_data(va-base, 16*n)
    md=capstone.Cs(capstone.CS_ARCH_X86,capstone.CS_MODE_32)
    out=[]
    for i in md.disasm(data,va):
        out.append(f'{i.address:#x}: {i.mnemonic} {i.op_str}')
        if len(out)>=n: break
    return out, base
if __name__=='__main__':
    sp,a=sys.argv[1],int(sys.argv[2],16); n=int(sys.argv[3]) if len(sys.argv)>3 else 3
    k,va=tomine(sp,a); out,base=dis(k,va,n)
    print(f'[{sp} {a:#x}] -> {k} {va:#x} (img base {base:#x}) | '+' ; '.join(out))
```

```python
import sys,re,struct; sys.path.insert(0,'.')
from v import *
def exports(k,pat):
    p=pefile.PE(R+ours[k]['image']); base=p.OPTIONAL_HEADER.ImageBase; out=[]
    if hasattr(p,'DIRECTORY_ENTRY_EXPORT'):
        for e in p.DIRECTORY_ENTRY_EXPORT.symbols:
            n=(e.name or b'').decode(errors='replace')
            if re.search(pat,n): out.append((base+e.address,n))
    return out
def strs(k,s):
    p=pe(k); base=p.OPTIONAL_HEADER.ImageBase; img=p.get_memory_mapped_image(); r=[]
    for m in re.finditer(re.escape(s.encode()),img): r.append(base+m.start())
    return r
def refs(k,va):
    p=pe(k); base=p.OPTIONAL_HEADER.ImageBase; img=p.get_memory_mapped_image(); b=struct.pack('<I',va)
    return [base+m.start() for m in re.finditer(re.escape(b),img)]
def imp(k,name):
    p=pefile.PE(R+ours[k]['image']); r=[]
    for d in getattr(p,'DIRECTORY_ENTRY_IMPORT',[]):
        for i in d.imports:
            if i.name and name.encode()==i.name: r.append((d.dll.decode(),hex(i.address)))
    return r
def D(k,va,n=3): return ' ; '.join(dis(k,va,n)[0])
```
