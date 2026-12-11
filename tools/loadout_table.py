#!/usr/bin/env python3
"""Per-chapter loadout for a chapter entered directly (chapter select, window.rnLevel, ?level=): the inventory a player who
played the chapters before it in story order and picked up every placed item would carry. Port of MP1's
maxpayne-re tools/loadout_table.py to MP2 data. Source of truth = the maintainer's archives only:
  - item types  : MP2_Data.ras \\data\\database\\level_items\\<type>.txt [OnFirstPickup]/[OnPickUp] messages; amounts are
                  level_items.h AMMOBOX_* / PICKUPAMMO_* macros (written "with multiplier 1.0 in difficulty")
  - weapon pools: MP2_Data.ras \\data\\database\\weapons\\<w>.txt InventoryID + Pocketsize, macros from weaponid.h (Data)
                  and shooting.h (MP2_Init.ras \\data\\database\\)
  - placed items: each .ldb holds `\\0::<object name>\\0<Type>\\0` records; Type (case-insensitive) = a level_items file
  - scripted    : player->C_* weapon lines and GM_Store/RestorePlayerInventory lines in the .ldb, at the offsets in PHASES
Engine facts used (MP2 v1.01 binaries, capstone this session):
  - X_GameObjectsMFC 0x10011b83..0x10011bc6: a pickup-ammo message adds n * X_DifficultyLevelContainer::getAmmoFoundMultiplier
    (0x100faea0), at least 1, through X_WeaponArsenal::addAmmo 0x1007a530 -> 0x1007b6e0, which skips infinite pools
    ([inv+0xc]), floors at 0 and clamps pocket to Pocketsize ([inv+8]) minus the rounds already in the guns.
    MP2_Init.ras difficulty.txt [normal][default] AmmoFoundMultiplier = 1.0, so the macro values are what a player gets.
  - MaxPayne2.exe keeps script inventory slots at [MP_GameMode + 0x150 + 4*slot] (store 0x432b24/0x432b35, restore
    0x429d00/0x429d21, a null slot restores nothing) and a level-to-level carry file at [MP_GameMode + 0x10b8]
    (X_Character::transferInventoryToMemoryFile at 0x467358, FromMemoryFile at 0x468379, the latter guarded by a
    character-type compare at 0x468364): inventory carries from one chapter to the next.
  - Every mocap cinematic stores slot 0 and strips (MP2_Init.ras skeletons\\male.txt / female.txt Frame 0:
    GM_StorePlayerInventory(0) + this->C_RemoveAllWeapons(x)) and messagebatches.txt [mocap_cinematic_mode_off] restores
    slot 0: a store(0) .. removeall .. restore(0) bracket leaves the inventory as it was (BRACKETED below).
Model: chapter K starts with what the chapters before it left. Inside a chapter: START ops (the chapter's own reset at its
start, which a direct entry already runs, so nothing is sent there), then every placed pickup (OnFirstPickup if the
matching weapon is not owned yet, else OnPickUp; full pools take nothing more), then LATE ops.
Not counted (UNKNOWN): weapons dropped by enemies (e.g. 18_Gognittis_Lot ::06_backyard02 commandos carry kalashnikovs)
and level items a script creates at runtime (LI_CreateLevelItem*).
Usage: python3 tools/loadout_table.py <game dir> [--out web/loadout.js] [--tsv census/loadout.tsv]"""
import json, os, re, sys
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ras2 as ras

# Story order = census/chain.tsv (messagebatches.txt *_end batches: gm_init(next)).
ORDER = ("03_First_Hospital 04_Warehouse 05_First_Vodka 06_First_Dream 07_Maxs_Apartment 07_Maxs_Apartment_B "
         "08_First_Address_Unknown 09_Upper_East_Side 10_Police_Station 11_Second_Address_Unknown 12_Condemned_Building "
         "12_Condemned_Building_B 13_Construction_Site 13_Construction_Site_B 13_Construction_Site_C 14_Second_Dream "
         "15_Second_Hospital 16_Second_Vodka 17_Crackhouse 18_Gognittis_Lot 19_Third_Address_Unknown 20_Third_Dream "
         "21_The_Manor 21_The_Manor_B").split()

# Scripted player inventory lines, by .ldb offset (decoded .ldb, tools/ras2.py). Each offset must hold the line (asserted).
# START: the chapter's own reset when it begins (FSM named in the comment); a direct entry runs it, so nothing is sent.
# LATE: in-level gives/strips that stay. SLOT: GM_StorePlayerInventory(n) / GM_RestorePlayerInventory(n) for n != 0.
PHASES = {
    '03_First_Hospital': {'START': [126767],                       # ::startroom::initialization start_level
                          'LATE': [16960, 16993],                  # surgery_area: the prologue gun (Beretta + 32)
                          'SLOT': [126667]},                       # end_level: store(1), never restored in the data
    '04_Warehouse': {'START': [25870, 25912, 25951]},              # 090_ends (opening cinematic): beretta, 40 rounds
    '05_First_Vodka': {'SLOT': [826873, 37815]},                   # cinematic 150, then ::17_endroom 170_ends: store(2)
    '06_First_Dream': {'START': [278795],                          # ::StartRoom::Start_FSM
                       'LATE': [277242, 278255]},                  # ::StartRoom::End_controller timer_0: Max wakes empty
    '07_Maxs_Apartment': {'SLOT': [30659]},                        # restore(2) after the opening cinematic (05's kit)
    '10_Police_Station': {'START': [481990, 19657, 19692]},        # ::startroom::Start_FSM + FSMPlayer: captured, empty
    '13_Construction_Site': {'START': [22591, 22634, 22671, 22710, 22746, 22783, 22820, 22859, 22893]},  # Mona FSMPlayer
    '14_Second_Dream': {'START': [219925]},                        # ::StartRoom::StartFSM
    '15_Second_Hospital': {'START': [75592]},                      # start_level: Max wakes in hospital
    '16_Second_Vodka': {'LATE': [721862, 721899]},                 # ::07_upper_storage2 kalashnikov_pickup_trigger pickup_gun
    '19_Third_Address_Unknown': {'START': [173418, 174373, 174410]},  # start_level + ::startroom init: Mona, Desert Eagle
    '20_Third_Dream': {'START': [17409]},                          # FSMPlayer 690_ends (opening cinematic)
    '21_The_Manor': {'START': [144281, 144328, 144369, 144398, 144430, 144463, 144499, 144531, 144565]},  # Start_FSM kit
    '21_The_Manor_B': {'START': [25850, 25891]},                   # 750_ends (opening cinematic): Desert Eagle only
}
# Lines inside a store(0) .. restore(0) cinematic bracket (or a dream/ending sequence after which the next chapter resets):
# no lasting effect. Listed so the coverage assert below proves every player inventory line in the data is accounted for.
BRACKETED = {
    '06_First_Dream': [16321, 17218],             # interrogation dream (06 ends empty at 277242 anyway)
    '07_Maxs_Apartment': [255552, 284858],        # phone cinematics: store(0) 255524 / 284830, restore(0) 257671 / 287175
    '07_Maxs_Apartment_B': [436010],              # store(0) 435982 .. 245_ends restore(0) 435446
    '08_First_Address_Unknown': [269338],         # store(0) 269310 .. restore(0) 270515
    '09_Upper_East_Side': [1569636],              # store(0) 1569608 .. restore(0) 1475316
    '13_Construction_Site_C': [26656],            # cinematic 550 (female.txt store(0)) .. 550_ends restore(0) 25959
    '16_Second_Vodka': [43267],                   # store(0) 43239 .. restore(0) 42359
    '19_Third_Address_Unknown': [487824, 489795], # ::monas_place ending (20 and 21 reset at start)
    '20_Third_Dream': [19275, 19312, 43982],      # dream (21_The_Manor resets at start)
    '21_The_Manor_B': [26126, 26167, 27107],      # 750_max_gets_gun repeat of START; store(0) 27079 .. restore(0) 27198
    '03_First_Hospital': [514293],                # ::shaft end of the prologue (04 resets at start)
}
OPRX = re.compile(rb'player->c_(removeallweaponsmelee|removeallweapons|pickupweapon|pickupammo|setinfiniteammo)\s*\(([^)]*)\)'
                  rb'|gm_(store|restore)playerinventory\s*\(\s*(\d+)\s*\)', re.I)


def macros(text):
    return {m.group(1).upper(): m.group(2).strip() for m in re.finditer(r'#define\s+(\w+)\s+([^\r\n/]+)', text)}


def expand(v, mac):
    v = v.strip().strip('"').strip()
    return int(v) if re.fullmatch(r'-?\d+', v) else int(mac[v.upper()])


def text_files(game):
    """{(archive, dir name lower): {file name lower: text}} for the Data and Init archives."""
    out = {}
    for a in ('MP2_Data', 'MP2_Init'):
        f, _, _, files, dt = ras.read(os.path.join(game, a + '.ras'))
        names = ras.dir_names(dt)
        for x in files:
            if x['name'].lower().endswith(('.txt', '.h')) and x['size'] < 4_000_000:
                out.setdefault(names[x['dir']].lower(), {})[x['name'].lower()] = ras.extract(f, x).decode('latin-1')
    return out


def ldbs(arg):
    game, a = arg
    f, _, _, files, _ = ras.read(os.path.join(game, a + '.ras'))
    return {x['name'][:-4].lower(): ras.extract(f, x) for x in files}


def parse_op(m):
    if m.group(3):
        return (m.group(3).decode().lower(), int(m.group(4)))
    kind, a = m.group(1).decode().lower(), [s.strip().strip('"').strip().lower() for s in m.group(2).decode().split(',')]
    if kind in ('removeallweapons', 'removeallweaponsmelee', 'pickupweapon'):
        return (kind, a[0])
    if kind == 'pickupammo':
        return (kind, a[0], int(a[1]))
    return (kind, a[0], a[1] in ('true', '1'))


def main():
    args = sys.argv[1:]
    game = args[0]
    opt = dict(zip(args[1::2], args[2::2]))
    out, tsv = opt.get('--out', 'web/loadout.js'), opt.get('--tsv', 'census/loadout.tsv')
    with ProcessPoolExecutor(3) as ex:
        lv = {}
        for d in ex.map(ldbs, [(game, 'MP2_Levels_' + k) for k in 'ABC']):
            lv.update(d)
    tx = text_files(game)
    db = tx['\\data\\database\\']
    mac = {}
    for n in ('weaponid.h', 'shooting.h', 'level_items.h'):
        mac.update(macros(db[n]))

    # weapons: name -> (pool InventoryID, Pocketsize); pool canonical name = lowest WEAPONID with that pool
    weap = {}
    for name, txt in tx['\\data\\database\\weapons\\'].items():
        inv = re.search(r'InventoryID\s*=\s*(\w+)', txt)
        pk = re.search(r'Pocketsize\s*=\s*(\w+)', txt)
        weap[name[:-4]] = (expand(inv.group(1), mac), expand(pk.group(1), mac))
    wid = {k[len('WEAPONID_'):].lower(): int(v) for k, v in mac.items() if k.startswith('WEAPONID_')}
    canon = {}
    for w, (p, _) in sorted(weap.items(), key=lambda kv: wid.get(kv[0], 99)):
        canon.setdefault(p, w)
    pool, cap = (lambda w: weap[w][0]), (lambda w: weap[w][1])

    # level item types: [OnFirstPickup] / [OnPickUp] -> ops (commented-out messages skipped)
    items = {}
    for name, txt in tx['\\data\\database\\level_items\\'].items():
        d = {'match': {v: k for k, v in wid.items()}[expand(re.search(r'MatchingWeaponID\s*=\s*(\w+)', txt).group(1), mac)]}
        for sec in ('OnFirstPickup', 'OnPickUp'):
            ops = []
            for line in re.search(r'\[%s\]\s*\{(.*?)\}' % sec, txt, re.S).group(1).splitlines():
                line = line.split('//')[0] if not line.strip().startswith('//') else ''
                m = re.search(r'c_pickupweapon\(\s*"?(\w+)"?\s*\)', line, re.I)
                if m:
                    ops.append(('pickupweapon', m.group(1).lower()))
                m = re.search(r'c_pickupammo\(\s*"?(\w+)"?\s*,\s*"?\s*(\w+)\s*"?\s*\)', line, re.I)
                if m:
                    ops.append(('pickupammo', m.group(1).lower(), expand(m.group(2), mac)))
            d[sec] = ops
        items[name[:-4]] = d

    st = {'owned': set(), 'ammo': {}, 'inf': set()}
    slots = {}

    def apply(op):
        k = op[0]
        if k in ('removeallweapons', 'removeallweaponsmelee'):
            keep = op[1]
            st['owned'] = set() if keep == 'empty' else {keep}
            # MP1 FACT (C_RemoveAllWeapons 0x6992f0): keep x with infinite ammo. The Melee variant: INFERENCE, no infinite
            # (every designer use follows it with c_pickupammo(x, n): 13 Mona kit, 21 Manor kit, levels.txt SingleLevelInit).
            st['ammo'], st['inf'] = {}, set() if keep == 'empty' or k == 'removeallweaponsmelee' else {keep}
        elif k == 'pickupweapon':
            st['owned'].add(op[1])
        elif k == 'pickupammo':
            p = pool(op[1])
            if op[1] not in st['inf']:
                st['ammo'][p] = min(cap(op[1]), st['ammo'].get(p, 0) + op[2])
        elif k == 'setinfiniteammo':
            (st['inf'].add if op[2] else st['inf'].discard)(op[1])
        elif k == 'store':
            slots[op[1]] = json.loads(json.dumps({k2: sorted(v) if isinstance(v, set) else v for k2, v in st.items()}))
        elif k == 'restore' and op[1] in slots:
            s = slots[op[1]]
            st.update(owned=set(s['owned']), ammo={int(p): n for p, n in s['ammo'].items()}, inf=set(s['inf']))

    snap = lambda: {'owned': sorted(st['owned']), 'ammo': {canon[p]: n for p, n in sorted(st['ammo'].items()) if n},
                    'infinite': sorted(st['inf'])}
    item_rx = re.compile(rb'\x00(::[\x20-\x7e]{1,200}?)\x00([A-Za-z_]{3,30})\x00')
    table, rows = {}, []
    for name in ORDER:
        b = lv[name.lower()]
        ph = PHASES.get(name, {})
        # coverage: every player inventory line and every slot 1/2 line in the .ldb is in PHASES or BRACKETED
        known = set(sum(ph.values(), [])) | set(BRACKETED.get(name, []))
        found = {m.start(): m for m in OPRX.finditer(b) if not (m.group(3) and m.group(4) == b'0')}
        assert set(found) == known, (name, 'unaccounted', sorted(set(found) - known), 'stale', sorted(known - set(found)))
        got = []

        def run(offs):
            for o in offs:
                op = parse_op(found[o])
                apply(op)
                got.append(f'{o}:{found[o].group(0).decode()}')
        run(ph.get('START', []))
        run([o for o in ph.get('SLOT', []) if found[o].group(3).lower() == b'restore'])
        entry = snap()
        start_reset = bool(ph.get('START'))
        table[name] = dict(entry, wiped_by_start=start_reset)
        placed = {}
        for m in item_rx.finditer(b):
            t = m.group(2).decode().lower()
            if t in items:
                placed.setdefault(m.group(1), t)
        cnt = {}
        for t in placed.values():
            cnt[t] = cnt.get(t, 0) + 1
            it = items[t]
            for op in it['OnPickUp' if it['match'] in st['owned'] else 'OnFirstPickup']:
                apply(op)
        run(ph.get('LATE', []))
        run([o for o in ph.get('SLOT', []) if found[o].group(3).lower() == b'store'])
        rows.append((name, entry, start_reset, got, dict(sorted(cnt.items())), snap()))

    # Chapters whose own start resets the kit get nothing (the reset wins); the rest get what came before.
    js = {n: {'own': e['owned'], 'ammo': e['ammo']} for n, e in table.items() if not e['wiped_by_start']}
    assert all(e['own'] for e in js.values()), 'a sent chapter must own at least one weapon (the reset keeps one)'
    with open(out, 'w') as o:
        o.write('// GENERATED by tools/loadout_table.py from the game data (census/loadout.tsv): do not edit.\n'
                '// Inventory a chapter entered directly starts with = what the chapters before it left (a player who\n'
                '// picked up every placed item). Chapters whose start script resets the kit are absent. web/cheats.js sends it.\n'
                'window.MP_LOADOUT = {\n' + ',\n'.join(f' {json.dumps(n)}: {json.dumps(js[n], sort_keys=True)}' for n in ORDER if n in js)
                + '\n};\n')
    with open(tsv, 'w') as t:
        t.write('chapter\tsent\towned_at_entry\tammo_at_entry(pool=n, clamped to Pocketsize)\tscripted(@ldb offset)'
                '\tplaced_items\towned_at_end\tammo_at_end\n')
        for name, e, reset, got, cnt, end in rows:
            t.write('\t'.join([name, 'no (start resets)' if reset else 'yes', ' '.join(e['owned']),
                               ' '.join(f'{k}={v}' for k, v in e['ammo'].items()), ' '.join(got),
                               ' '.join(f'{k}x{v}' for k, v in cnt.items()), ' '.join(end['owned']),
                               ' '.join(f'{k}={v}' for k, v in end['ammo'].items())]) + '\n')
    print(open(tsv).read())


if __name__ == '__main__':
    main()
