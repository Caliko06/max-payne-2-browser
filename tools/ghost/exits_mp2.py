#!/usr/bin/env python3
"""tools/ghost/exits.json from the MP2 level scripts: per level the real exit (the chain of level messages that ends in
MaxPayne_GameMode->GM_SendMessageBatch(<level>_end)) and the story milestones (each mocap cinematic start, in story
order), each step with the lines web/ffwd.js sends and every hop cited as @<byte offset in the decompressed .ldb>.

  python3 tools/ghost/exits_mp2.py            (dumps the 24 .ldb once into build/ghost/ldbtxt/, then writes exits.json)

How the .ldb keeps a script (read from the dumps, MP1 tools/ldb_dump.py layout): an object's name ("::room::obj", or
"FSMPlayer" for the player), then per FSM event its name ("t_activate", "ondeath", "140_begins", a timer name) followed by
the message lines it sends. A hop A -> B is a line in A's handler `B->FSM_Send(evt)`, `B->FSM_StartTimer(evt)` (a timer
event has the timer's name), `B->T_Activate()` or `B->FSM_Switch(state)`; `activator->` in a player trigger is the player.
A cinematic's `NNN_ends` follows its `NNN_begins|NNN_starts` (the mocap animation ends it, no message).
A step's `direct` (when `send` gets no answer): the chain's last line; an exit's `force`: its own <level>_end batch.
A step's `send`: the root is a trigger (t_activate): its whole handler, activator -> player (the trigger firing, whatever
its enable state). The root is a death counter (ondeath/add/killed): the line the last counter sends on (the counter full).
"""
import collections, json, os, re, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "tools"))
GAME = os.path.join(ROOT, "game", "mp2")
DUMP = os.path.join(ROOT, "build", "ghost", "ldbtxt")
OUT = os.path.join(ROOT, "tools", "ghost", "exits.json")
SCRIPT = re.compile(r"::|->|^(DO_|T_|C_|FSM_|CAM_)|^[A-Za-z0-9_]{3,}$")
HOP = re.compile(r"^!?\s*([^\s>-][^>]*?)->\s*(fsm_send|fsm_starttimer|t_activate|fsm_switch)\s*\(\s*([^)]*)\)", re.I)
GATE_EVT = {"ondeath", "add", "killed", "count", "dec", "inc"}


def dump_all():
    """One text per level: "offset<TAB>string" for each printable string that looks like script (as MP1 ldb_dump.py)."""
    import ras2
    os.makedirs(DUMP, exist_ok=True)
    for a in "ABC":
        f, _, _, files, _ = ras2.read(os.path.join(GAME, f"MP2_Levels_{a}.ras"))
        for x in files:
            if not x["name"].lower().endswith(".ldb"):
                continue
            out = os.path.join(DUMP, x["name"][:-4] + ".txt")
            if os.path.exists(out):
                continue
            b = ras2.extract(f, x)
            lines = []
            for m in re.finditer(rb"[\x20-\x7e]{3,}", b):
                s = re.sub(r"^[\x20-\x40](?=[A-Za-z!]|::)", "", m.group().decode())   # a printable one-byte length prefix
                if re.search(r"(?i)\.(jpg|pcx|tga|wav|kf2|skd|skn|dds)\b|x:\\", s) or not SCRIPT.search(s):
                    continue
                lines.append(f"{m.start()}\t{s}")
            open(out, "w").write("\n".join(lines) + "\n")
            print("dumped", x["name"], len(lines), file=sys.stderr)


def norm(o):
    return o.strip().lstrip(":").lower()


def parse(path):
    H, obj, evt, names = collections.defaultdict(list), None, None, {}
    for ln in open(path):
        off, s = ln.rstrip("\n").split("\t", 1)
        off, s = int(off), s.strip()
        if "->" in s:
            if obj:
                H[(obj, evt)].append((off, s))
        elif s == "FSMPlayer":
            obj, evt = "player", None
        elif s.startswith("::") and " " not in s:
            obj, evt = norm(s), None
            names.setdefault(obj, s)
        elif re.fullmatch(r"[A-Za-z0-9_]+", s):
            evt = s.lower()
    return H, names


def hops(H):
    idx = collections.defaultdict(list)
    for (o, e), msgs in H.items():
        for off, m in msgs:
            mm = HOP.match(m)
            if not mm:
                continue
            tgt, verb, arg = norm(mm.group(1)), mm.group(2).lower(), mm.group(3).strip().lower()
            tgt = "player" if tgt == "activator" else tgt
            idx[(tgt, "t_activate" if verb == "t_activate" else arg)].append((off, o, e, m))
    for (o, e) in list(H):                       # NNN_ends <- NNN_begins|NNN_starts (the mocap animation)
        if o == "player" and e and e.endswith("_ends"):
            for b in ("_begins", "_starts", "_start", "_begin"):
                if (o, e[:-5] + b) in H:
                    idx[(o, e)].append((0, o, e[:-5] + b, "(animation ends)"))
    return idx


def path_to_root(idx, target):
    """Shortest chain root -> target, preferring a trigger root (t_activate) over a death counter, over anything else."""
    best, seen, q = {}, {target}, collections.deque([(target, [])])
    while q:
        node, p = q.popleft()
        srcs = idx.get(node, [])
        if not srcs:
            rank = 0 if node[1] == "t_activate" else 1 if node[1] in GATE_EVT else 2
            if node[1] in (None, "initial") or (node[0].startswith("startroom") and node[1] in (None, "start")):
                rank = 9                          # the level's own start script: runs by itself on arrival
            best.setdefault(rank, (node, p))
            continue
        for off, o, e, m in srcs:
            if (o, e) not in seen:
                seen.add((o, e))
                q.append(((o, e), [(off, o, e, m)] + p))
    if not best:
        return None, [], 9
    r = min(best)
    return best[r] + (r,)


def step_send(H, names, root, path):
    """The lines that make the step happen the way the level does (see module doc)."""
    gate = max((i for i, (_, o, e, _) in enumerate(path) if e in GATE_EVT or "counter" in o), default=-1)
    if gate >= 0:
        return [fix(path[gate][3])], "counter full: the line it sends on"
    # A prefab door's push/opening handlers and FSM_Switch hops do not answer a replayed line (web sweep 2026-12-09:
    # 09_Upper_East_Side, 10_Police_Station, 17_Crackhouse got no reaction): send the first hop past them instead.
    door = lambda o: re.search(r"(^|::)door($|::)", o)
    skip, switched = 0, False
    for i, (_, o, e, m) in enumerate(path):
        tgt = path[i + 1][1] if i + 1 < len(path) else ""
        sw = bool(re.search(r"->\s*fsm_switch", m, re.I))
        if door(tgt) or (i and door(o)) or sw or switched:
            skip, switched = i + 1, sw
            continue
        break
    if 0 < skip < len(path) and path[skip][0]:              # @0 = an animation hop, no line to send
        return [fix(path[skip][3])], "first hop past door/switch hops"
    if root[1] == "t_activate":
        body = [fix(m) for _, m in H.get(root, [])]
        return body[:40], "trigger handler replayed"
    if path:
        return [fix(path[0][3])], "first hop"
    return [f"{names.get(root[0], '::' + root[0]) if root[0] != 'player' else 'player'}->FSM_Send({root[1]});"], "synthetic"


def direct(path, send):
    """Fallback when `send` gets no answer: the last line of the chain (the hop into the cinematic or into the handler
    that ends the level). State-gated FSMs drop earlier hops (09_Upper_East_Side pre_combat.start, 17_Crackhouse
    fsm_end.check counts two checks, 06_First_Dream touch switches 1 -> 2_dead first); the player FSM takes NNN_starts."""
    last = [fix(m) for off, _, _, m in path if off]
    return [last[-1]] if last else []         # also when `send` has it: re-sent alone it is the retry (03 C035 flake)


def fix(m):
    m = re.sub(r"^\s*activator->", "player->", m.strip(), flags=re.I)
    return m if m.endswith(";") else m + ";"


def cite(root, path, target):
    """root -[@offset of the line]-> next handler ... -> target; @0 = no line (a cinematic's animation ends it)."""
    nodes = [(o, e) for _, o, e, _ in path[1:]] + [target]
    return f"{root[0]}.{root[1]}" + "".join(f" -[@{off}]-> {o}.{e}" for (off, *_), (o, e) in zip(path, nodes))


def level_order():
    rows = [l.split("\t")[0] for l in open(os.path.join(ROOT, "census", "chain.tsv")).read().splitlines()[1:]]
    return [rows[0].split()[0]] + [r.split("->")[1] for r in rows[1:]]


def main():
    dump_all()
    order = level_order()
    out = {}
    for i, lv in enumerate(order):
        H, names = parse(os.path.join(DUMP, lv + ".txt"))
        idx = hops(H)
        nm = lambda o: "player" if o == "player" else names.get(o, "::" + o)
        ent = {"ldb": f"{lv}.ldb", "next": order[i + 1] if i + 1 < len(order) else None}
        # The exit: the handler that sends <level>_end (21_The_Manor_B: the end_message_machine, docs/chain.md).
        ends = [(k, off, m) for k, msgs in H.items() for off, m in msgs
                if re.search(r"sendmessagebatch\(\s*\w+_end\s*\)|end_message_machine->fsm_send\(start_end_sequence\)", m, re.I)]
        exit_nodes = set()
        if ends:
            (k, off, m), (root, path, _) = min(((e, path_to_root(idx, e[0])) for e in ends), key=lambda x: (x[1][2], not x[1][1]))
            exit_nodes = {k} | {(o, e) for _, o, e, _ in path}
            send, how = step_send(H, names, root, path)
            ent["end"] = {"line": m, "at": off, "in": f"{nm(k[0])}.{k[1]}"}
            ent["exit"] = [f"{nm(root[0])}.{root[1]}"]
            ent["send"] = send
            d = direct(path, send)
            if d:
                ent["direct"] = d
            ent["force"] = [fix(m)]                   # the level's own end batch (docs/chain.md): any state takes it
            ent["why"] = f"{how}; chain {cite(root, path, k)} sends {m} @{off}"
        # Milestones: every mocap cinematic start (the handler that sends mocap_cinematic_mode_on), by cinematic number.
        ff = []
        for k, msgs in H.items():
            txt = " ".join(m for _, m in msgs)
            if not re.search(r"mocap_cinematic_mode_on", txt, re.I):
                continue
            n = re.findall(r"AI_AddCommand\(\s*ANIMATE\w*,\s*NOTHING,\s*(\d+)_?max", txt, re.I) or re.findall(r"cinematic_(\d+)", txt, re.I)
            if not n:
                continue
            if k in exit_nodes:
                continue                          # this cinematic is the exit itself: the exit step plays it
            root, path, _ = path_to_root(idx, k)
            if root is None or (root[1] in (None, "initial", "start") and root[0].startswith("startroom")):
                continue                          # the opening cinematic plays by itself on arrival
            send, how = step_send(H, names, root, path)
            on = msgs[0][0]
            ff.append({"name": f"Cinematic {n[0]}", "n": int(n[0]), "t": f"{nm(root[0])}.{root[1]}", "send": send,
                       **({"direct": direct(path, send)} if direct(path, send) else {}),
                       "why": f"{how}; chain {cite(root, path, k)} sends mocap_cinematic_mode_on @{on}"})
        ff.sort(key=lambda s: s["n"])
        for s in ff:
            s.pop("n")
        if ff:
            ent["ff"] = ff
        out[lv] = ent
    json.dump(out, open(OUT, "w"), indent=1)
    n_ff = sum(len(v.get("ff", [])) for v in out.values())
    print(f"{OUT}: {len(out)} levels, {sum(1 for v in out.values() if v.get('send'))} exits, {n_ff} milestones")


if __name__ == "__main__":
    main()
