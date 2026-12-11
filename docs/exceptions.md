# Exceptions: every C++ EH and SEH target, as lifter entries

Tool: `python3 tools/recomp/eh2.py` (repo root, ~15 s, one core). Reads build/img (rebased), census/images.json,
census/fn. Writes census/eh/.

## Representation (MP1's, already in host/)

A `throw`, `__except` or `longjmp` lands on an address the runtime reaches by pointer: msvcr71 `_CallSettingFrame`
calls funclets, `_JumpToContinuation` jumps to the continuation, `_except_handler3` calls filters and jumps to
`__except` bodies, `longjmp` resumes after `_setjmp3`. host/win32.c `RaiseException_`/`RtlUnwind_` walk the guest
SEH chain and set `c->uw`; once set, a lifted call site that sees a foreign return address returns instead of
trapping (lift.py emits `if (c->uw) return;`), so the abandoned host frames unwind themselves ("dead frames" in
rv4102's words). The only missing piece is that **every such address is a lifted entry in the dispatch table**.
No new runtime mechanism.

Kind `eh` (census/eh/aux_continuations.txt): an entry that is lifted and in table.c but is not a call boundary
(lift.py `is_func` is false), so the parent function keeps its local jumps to a continuation, and build.py never drops
it as a false data seed.

## Two independent FuncInfo methods, per image

- A, table walk: every 4-aligned dword equal to 0x19930520/21/22 in any section, full record validated (unwind
  map toState/action, try map ranges, handler arrays, code pointers in .text).
- B, thunk scan: capstone on every `B8 imm32` in .text followed by a jmp that resolves to `__CxxFrameHandler` (IAT
  slot, import thunk, own export, or a static copy matching msvcr71's first 34 bytes: eax.dll).

A finds more records than B in 20 images. Every extra record has **0 absolute references in the whole mapped
image** (`abs_refs` column of funcinfo.tsv), so `__CxxFrameHandler` can never receive it. "Live" (refs > 0) A
equals B as a set in all 25 images. Only live records feed targets.

## Findings

- mfc71 has no .rdata: its FuncInfo, unwind maps and handler arrays sit inside .text. frontend.py's data closure only
  follows pointers into data sections, so the `mov eax, FuncInfo` in each seeded stub is never followed: 1,742 mfc71
  targets whose stub is seeded are missing from census/fn (1,293 unwind, 257 catch, 192 continuations). 68 more are
  owned by unseeded stubs or SEH sites. All are in aux_continuations.txt.
- setjmp returns are never in census: 6 (grphmfc 1, e2_d3d8_driver_mfc 3, x_physicalsimulationmfc 2).
- exe: 1,438 live FuncInfo, 304 catch funclets, 2,476 unwind actions, 11 continuations; all 4,243 exe targets are
  already census entries (kind `data`). rv4102's own scanner (ref/rv4102/tools/continuations.py on its own
  inventory) gives the same 1,438 / 304 / 2,476 / 11 and names the 19 catch funclets its inventory lacked:
  0040b1ef 0040b453 00420c1a 00432d0a 00432f83 0043320c 00468894 0046d41a 0047daca 00483899 0048c35a 004a2107
  004a4f86 004abb7a 004b355a 004b611a 004b65e6 004bbb1a 004be55a. All 19 are in our census.
- Most catch funclets rethrow (`push 0; push 0; call _CxxThrowException`): in the exe, 279 handler entries find no
  continuation (rv4102 prints the same 279) and 278 paths end in a no-return call.
- Paths that reach a `ret` with eax unknown (summary.json `funclet_ends.ret_eax_unknown`): exe 1, rlmfc 9,
  x_gameobjectsmfc 1. Exe catch funclet 0x4ba421 runs into the parent's epilogue (`ret 0x10` at 0x4ba4a3). UNKNOWN
  whether these paths run.

## Consuming it (lane BOOT)

`git apply census/eh/lift_hook.diff`: build.py `functions()` merges aux_continuations.txt (`addr eh image`) per
image. Lifter acceptance on a scratch copy: 1,816 of 1,816 aux entries lift, 0 Unsupported. The 69 trap sites are in
8 mfc71 entries that contain a `_CxxThrowException` call; the lifter does not treat mfc71's local thunk 0x12c839ec as
no-return, so it decodes the FuncInfo bytes that follow as code (seen at 0x12c52a63). Never executed.
