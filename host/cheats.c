// Cheats, in-place chapter jumps, and script console bridge for Max Payne 2 v1.01.
// Sends script lines through the engine's own X_Message parser/queue (host/win32_mp2.c jump_send), using commands
// verified against MP2_Data.ras console.txt, menu.txt, MaxPayne2.exe, X_GameObjectsMFC.dll, and X_BasicModesMFC.dll.
// Polled from jump_poll on a guest thread. box.mask is the one truth for the persistent cheats: every time a level becomes live
// (a level or save load, rn_level_loads in host/d3d8.c, or Resume after the Cheats page) God and Infinite Ammo are sent in full,
// on AND off. The game keeps both in the player: X_Character +0x346 is carried by transferInventoryToMemoryFile 0x1200f7e0 /
// FromMemoryFile 0x120385b0 (Ghidra), and a save made with them on came back on after a page reload with box.mask 0. Off by
// default and after a page reload. Players reach them only through the game's menu (Cheats: a warning page, then the list);
// F3/F4/F6 and the page's F10 drawer are developer tools (RN_DEV, set by ?debug=1).
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "host.h"
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define CHEAT_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define CHEAT_EXPORT
#endif

uint32_t jump_send(Ctx *c, const char *line);
int input_key_down(uint8_t dik);   // host/input.c: DirectInput key state

enum {
    CH_GOD    = 1 << 0,
    CH_AMMO   = 1 << 1,
    CH_FPS    = 1 << 2,
    CH_NOCLIP = 1 << 3,
    CH_BTINF  = 1 << 4,
};

enum {
    CMD_GOD = 1,
    CMD_AMMO,
    CMD_WEAPONS,
    CMD_HEALTH,
    CMD_PAINKILLERS,
    CMD_BULLETTIME,
    CMD_FPS,
    CMD_LINE,
    CMD_NOCLIP,
    CMD_LEVEL,
    CMD_CODER,
    CMD_BTINF,
    CMD_CONSOLE,
};

#define RING 16

// Shared with the page: Module._rn_cheat_box(). The page writes cmd[head % RING] = code | (arg << 8)
// (plus line[] for CMD_LINE and CMD_LEVEL), then increments head; the host drains up to head and advances tail.
// ABI-compatible with t3 CheatBox layout (magic..auto_weapons, cmd[16], line[1024]).
typedef struct {
    uint32_t magic, head, tail, mask, sent, failed, reapplied, auto_weapons;
    uint32_t cmd[RING];
    char line[1024];
} CheatBox;

static CheatBox box = {.magic = 0x54454843u};   // "CHET"
CHEAT_EXPORT uint32_t rn_cheat_box(void) { return (uint32_t)(uintptr_t)&box; }

// Verified against MP2_Data.ras console.txt [Aliases] GetAllWeapons & Coder.
static const char *const WEAPONS[] = {
    "beretta", "berettadual", "deserteagle", "deserteagledual",
    "sawedshotgun", "pumpshotgun", "striker",
    "ingram", "ingramdual", "mp5", "kalashnikov", "coltcommando",
    "sniper", "dragunov", "grenade", "molotov", "painkiller",
};
static const char *const AMMO[] = {
    "beretta", "deserteagle", "sawedshotgun", "pumpshotgun", "striker",
    "ingram", "mp5", "kalashnikov", "coltcommando", "sniper", "dragunov",
    "grenade", "molotov",
};
#define N(a) (int)(sizeof(a) / sizeof(*(a)))

static void send(Ctx *c, const char *line) {
    if (c->halt || c->skipped || !line || !*line) return;
    if (jump_send(c, line)) box.sent++;
    else { box.failed++; rn_log("cheats: parse failed '%s'", line); }
}

static void sendf(Ctx *c, const char *fmt, const char *a, const char *b) {
    char l[160];
    snprintf(l, sizeof l, fmt, a, b);
    send(c, l);
}

// Verified: MP2_Data.ras console.txt God / Mortal / GetHealth + X_GameObjectsMFC.dll C_SetImmortal/C_SetInvulnerable.
static void god(Ctx *c, int on) {
    if (on) {
        send(c, "player->C_SetImmortal(false);");
        send(c, "player->C_SetHealth(1);");
        send(c, "player->C_SetImmortal(true);");
        send(c, "player->c_addhealth(1000);");
        // Immortal alone only stops death: hp still fell 250 -> ~1 under fire (tools/cheatfx.mjs, 01_Survival). Invulnerable takes no damage.
        send(c, "player->C_SetInvulnerable(true);");
    } else {
        send(c, "player->C_SetImmortal(false);");
        send(c, "player->C_SetInvulnerable(false);");
    }
}

// Verified: MP2_Data.ras console.txt Coder + X_GameObjectsMFC.dll C_SetInfiniteAmmo.
static void ammo(Ctx *c, int on) {
    for (int i = 0; i < N(AMMO); i++)
        sendf(c, "player->C_SetInfiniteAmmo(%s,%s);", AMMO[i], on ? "true" : "false");
}

// Verified: MP2_Data.ras console.txt GetAllWeapons + X_GameObjectsMFC.dll c_pickupweapon/c_pickupammo.
static void weapons(Ctx *c) {
    for (int i = 0; i < N(WEAPONS); i++) {
        sendf(c, "player->c_pickupweapon(%s);%s", WEAPONS[i], "");
        if (strcmp(WEAPONS[i], "berettadual") && strcmp(WEAPONS[i], "deserteagledual") && strcmp(WEAPONS[i], "ingramdual")) {
            const char *amt = (!strcmp(WEAPONS[i], "grenade") || !strcmp(WEAPONS[i], "molotov") || !strcmp(WEAPONS[i], "painkiller"))
                ? "20" : "1000";
            sendf(c, "player->c_pickupammo(%s,%s);", WEAPONS[i], amt);
        }
    }
}

static void health_full(Ctx *c) {
    send(c, "player->c_addhealth(1000);");
    send(c, "maxpayne_hudmode->mphm_flashtocolor(0xffffff70,0.01,0.02,0.1);");
}

static void painkillers(Ctx *c) {
    send(c, "player->c_pickupweapon(painkiller);");
    send(c, "player->c_pickupammo(painkiller,20);");
}

// Verified: MP2_Data.ras console.txt GetBulletTime + MaxPayne2.exe GM_SetPlayerControlledSlowMotion.
static void bullettime(Ctx *c) {
    send(c, "maxpayne_gamemode->GM_SetPlayerControlledSlowMotion(1);");
}

// Verified: MP2_Data.ras console.txt ShowFPS + X_BasicModesMFC.dll SM_EnableFPS.
static void fps(Ctx *c, int on) {
    send(c, on ? "X_StatisticsMode->SM_EnableFPS(true);" : "X_StatisticsMode->SM_EnableFPS(false);");
}

// Verified: X_GameObjectsMFC.dll C_EnableDOCollisions.
static void noclip(Ctx *c, int on) {
    send(c, on ? "player->C_EnableDOCollisions(false);" : "player->C_EnableDOCollisions(true);");
}

// Verified: MP2_Data.ras console.txt Coder (god + inf ammo + all weapons + painkillers + full bullet time).
static void coder(Ctx *c, int on) {
    if (on) {
        box.mask |= CH_GOD | CH_AMMO;
        box.auto_weapons = 1;
        god(c, 1);
        ammo(c, 1);
        weapons(c);
        bullettime(c);
    } else {
        box.mask &= ~(uint32_t)(CH_GOD | CH_AMMO);
        box.auto_weapons = 0;
        god(c, 0);
        ammo(c, 0);
    }
}

// Split a semicolon-separated script string into individual X_Message lines, and resolve common MP2 console.txt
// alias names when typed bare (e.g. "coder", "god", "mortal", "getallweapons", "hidehud", "showhud").
static void send_line_or_alias(Ctx *c, const char *raw) {
    char buf[sizeof box.line];
    strncpy(buf, raw, sizeof buf - 1);
    buf[sizeof buf - 1] = 0;
    char *s = buf;
    while (*s && isspace((unsigned char)*s)) s++;
    size_t len = strlen(s);
    while (len && isspace((unsigned char)s[len - 1])) s[--len] = 0;
    if (!len) return;

    // Bare console.txt alias shorthands (no "->" arrow):
    if (!strstr(s, "->")) {
        if (!strcasecmp(s, "god"))           { god(c, 1); box.mask |= CH_GOD; return; }
        if (!strcasecmp(s, "mortal"))        { god(c, 0); box.mask &= ~CH_GOD; return; }
        if (!strcasecmp(s, "coder"))         { coder(c, 1); return; }
        if (!strcasecmp(s, "getallweapons")) { weapons(c); return; }
        if (!strcasecmp(s, "gethealth"))     { health_full(c); return; }
        if (!strcasecmp(s, "getpainkillers")){ painkillers(c); return; }
        if (!strcasecmp(s, "getbullettime")) { bullettime(c); return; }
        if (!strcasecmp(s, "showfps"))       { fps(c, 1); box.mask |= CH_FPS; return; }
        if (!strcasecmp(s, "showextendedfps")) {
            send(c, "X_StatisticsMode->SM_EnableFPS(false);");
            send(c, "X_StatisticsMode->SM_EnableExtendedFPS(true);");
            return;
        }
        if (!strcasecmp(s, "noclip"))        { int on = !(box.mask & CH_NOCLIP); noclip(c, on); box.mask = on ? box.mask | CH_NOCLIP : box.mask & ~CH_NOCLIP; return; }
        if (!strcasecmp(s, "hidehud"))       { send(c, "maxpayne_hudmode->mphm_enablehud(false);"); return; }
        if (!strcasecmp(s, "showhud"))       { send(c, "maxpayne_hudmode->mphm_enablehud(true);"); return; }
        if (!strcasecmp(s, "clear") || !strcasecmp(s, "clr")) { send(c, "X_ConsoleMode->CM_Clear();"); return; }
        if (!strcasecmp(s, "help"))          { send(c, "X_ConsoleMode->CM_Help();"); return; }
        if (!strcasecmp(s, "jump10"))        { send(c, "player->C_SetImmortal(true);"); send(c, "player->C_Jump(10);"); return; }
        if (!strcasecmp(s, "jump20"))        { send(c, "player->C_SetImmortal(true);"); send(c, "player->C_Jump(20);"); return; }
        if (!strcasecmp(s, "jump30"))        { send(c, "player->C_SetImmortal(true);"); send(c, "player->C_Jump(30);"); return; }
        if (!strcasecmp(s, "resetscales")) {
            send(c, "maxpayne_gamemode->gm_changeglobalgamespeed(1.0,0);");
            send(c, "maxpayne_gamemode->gm_changegamespeed(1.0,0);");
            send(c, "maxpayne_gamemode->gm_changefov(1.0,0);");
            return;
        }
    }

    // Multiple semicolon-delimited statements -> dispatch one message each (X_Message::parseMessage parses one call).
    char *p = s;
    while (*p && !c->halt && !c->skipped) {
        while (*p && isspace((unsigned char)*p)) p++;
        if (!*p) break;
        char *semi = strchr(p, ';');
        char one[512];
        size_t n = semi ? (size_t)(semi - p) : strlen(p);
        while (n && isspace((unsigned char)p[n - 1])) n--;
        if (n > 0) {
            if (n > sizeof one - 2) n = sizeof one - 2;
            memcpy(one, p, n);
            one[n] = ';';
            one[n + 1] = 0;
            send(c, one);
        }
        p = semi ? semi + 1 : p + strlen(p);
    }
}

static uint64_t switch_at;

// The active mode of theApp 0x556738 [+0xa8] mode switch, [switch + 0x19] (host/d3d8.c level_loading).
static uint32_t active_mode(Ctx *c) {
    uint32_t sw = ld(c, 0x556738u + 0xa8u, 4);
    return (sw >= LOW && sw + 0x24u < c->memsz) ? ld(c, sw + 0x19u, 4) : 0;
}

// Game level in effect: MP_GameMode (vtable 0x4ed024) [+0xba] X_DifficultyLevelContainer /* exe 0x41de90 */,
// [+0x129] GameLevel /* X_GameObjectsMFC 0x120faaf0: 1 normal, 2 nightmare, 3 hell, 4 timedmode */. The MP_GameMode
// instance is created once and survives mode switches, so the last one seen active still holds the setting in the
// menu and the graphic novels. 0 = unknown.
enum { GAMELEVEL_TIMEDMODE = 4 };
static uint32_t game_mode_seen;
static int game_level(Ctx *c) {
    uint32_t m = active_mode(c);
    if (m >= LOW && m + 0x1368u < c->memsz && ld(c, m, 4) == 0x4ed024u) game_mode_seen = m;
    m = game_mode_seen;
    if (m < LOW || m + 0x1368u >= c->memsz || ld(c, m, 4) != 0x4ed024u) return 0;
    uint32_t dl = ld(c, m + 0xbau, 4);
    if (dl < LOW || dl + 0x12du >= c->memsz) return 0;
    return (int)ld(c, dl + 0x129u, 4);
}

static void run(Ctx *c, uint32_t v) {
    uint32_t code = v & 0xffu, arg = v >> 8;
    switch (code) {
    case CMD_GOD:
        god(c, (int)arg);
        box.mask = arg ? (box.mask | CH_GOD) : (box.mask & ~CH_GOD);
        break;
    case CMD_AMMO:
        ammo(c, (int)arg);
        box.mask = arg ? (box.mask | CH_AMMO) : (box.mask & ~CH_AMMO);
        break;
    case CMD_WEAPONS:
        weapons(c);
        break;
    case CMD_HEALTH:
        health_full(c);
        break;
    case CMD_PAINKILLERS:
        painkillers(c);
        break;
    case CMD_BULLETTIME:
        bullettime(c);
        break;
    case CMD_FPS:
        fps(c, (int)arg);
        box.mask = arg ? (box.mask | CH_FPS) : (box.mask & ~CH_FPS);
        break;
    case CMD_NOCLIP:
        noclip(c, (int)arg);
        box.mask = arg ? (box.mask | CH_NOCLIP) : (box.mask & ~CH_NOCLIP);
        break;
    case CMD_CODER:
        coder(c, (int)arg);
        break;
    case CMD_BTINF:
        box.mask = arg ? (box.mask | CH_BTINF) : (box.mask & ~CH_BTINF);
        if (arg) bullettime(c);
        break;
    case CMD_CONSOLE:
        // Verified: MaxPayne2.exe 0x41a660 MPS_ConsoleModeToggle, MP2_Data.ras console.txt.
        send(c, "MaxPayne_ModeSwitch->MPS_ConsoleModeToggle();");
        break;
    case CMD_LEVEL: {
        // line[] = a levels.txt section (24 story chapters or 01_Survival..05_Survival). The game's own rows:
        //   story New Game: gm_resetlevelitems + gm_setgamelevel(<difficulty>) + gm_init(03_First_Hospital) + mode switch
        //   Jump to Chapter (MP2_Data.ras menu.txt GCID_LEVELSELECTOR): gm_setgamelevel("normal") + switch + GM_InitSingleLevel
        //   New York Minute chapter / Dead Man Walking arena (menu.txt L270-274, [NYMItem]): gm_setgamelevel("timedmode")
        //   + gm_resetlevelitems + GM_InitSingleLevel.
        // The game level decides: in timedmode a story gm_init is refused by MaxPayne2.exe 0x4530e0 (that is the end of a
        // New York Minute attempt: it records the time and posts S_ModeSwitch("menu")); our delayed switch back to game then
        // updated a MP_GameMode with no player and stopped at 0x42af2c (B54). timedmode uses the game's single-level init.
        // arg = 1..4 sets the game level explicitly (web/cheats.js rnLevel(id, mode)); 0 = use the game's own.
        char l[160], name[64];
        size_t k = 0;
        for (const char *p = box.line; *p && k < sizeof name - 1; p++)
            if ((*p >= '0' && *p <= '9') || (*p >= 'A' && *p <= 'Z') || (*p >= 'a' && *p <= 'z') || *p == '_')
                name[k++] = *p;
        name[k] = 0;
        if (!k) break;
        int gl = (arg >= 1 && arg <= GAMELEVEL_TIMEDMODE) ? (int)arg : game_level(c);
        if (strstr(name, "_Survival")) {
            gl = GAMELEVEL_TIMEDMODE;
            send(c, "maxpayne_gamemode->gm_setgamelevel(\"timedmode\");");
        }
        if (gl == GAMELEVEL_TIMEDMODE) {
            send(c, "maxpayne_gamemode->gm_resetlevelitems();");
            snprintf(l, sizeof l, "maxpayne_gamemode->gm_initsinglelevel(%s);", name);
        } else {
            snprintf(l, sizeof l, "maxpayne_gamemode->gm_init(%s);", name);
        }
        send(c, l);
        rn_log("cheats: jump %s gamelevel %d (%s)", name, gl,
               gl == GAMELEVEL_TIMEDMODE ? "single level" : "gm_init");
        switch_at = now_us() + 500000;
        break;
    }
    case CMD_LINE: {
        char l[sizeof box.line];
        memcpy(l, box.line, sizeof l);
        l[sizeof l - 1] = 0;
        send_line_or_alias(c, l);
        break;
    }
    default:
        rn_log("cheats: unknown command %u", code);
        return;
    }
    rn_log("cheats: command %u arg %u, mask %x, %u lines sent, %u failed", code, arg, box.mask, box.sent, box.failed);
}

// Active mode is MaxPayne_GameMode (vtable 0x4ed024) with pending load (+0xe8) clear: a live player exists.
// Same pointer chain as host/d3d8.c level_loading: theApp 0x556738 [+0xa8] mode switch, [switch + 0x19] active mode.
static int in_level(Ctx *c, int *loading) {
    uint32_t m = active_mode(c);
    int game = (m >= LOW && m + 0xecu < c->memsz && ld(c, m, 4) == 0x4ed024u);
    if (game) game_mode_seen = m;
    *loading = game && ld(c, m + 0xe8u, 4) != 0;
    return game && !*loading;
}

// Gameplay-only hotkeys (F3 God, F4 All Weapons, F6 Noclip): non-conflicting with F1 help, F2 web log,
// F5 quicksave, F9 quickload, F10 web drawer, F11 devstats, ` / ~ native developer console.
void cheat_hotkey(Ctx *c, uint8_t dik) {
    int loading = 0;
    const char *dev = getenv("RN_DEV");
    if (!dev || strcmp(dev, "1") || !in_level(c, &loading)) return;
    switch (dik) {
    case 0x3du: { // DIK_F3: toggle God mode
        uint32_t on = !(box.mask & CH_GOD);
        run(c, CMD_GOD | (on << 8));
        break;
    }
    case 0x3eu:   // DIK_F4: grant All Weapons
        run(c, CMD_WEAPONS);
        break;
    case 0x40u: { // DIK_F6: toggle Noclip
        uint32_t on = !(box.mask & CH_NOCLIP);
        run(c, CMD_NOCLIP | (on << 8));
        break;
    }
    default:
        break;
    }
}

// In-game menu "Cheats": a warning page (host/files.c menu_cheats_page, id 600) whose one item opens the list (id 601, 6 items
// without messages). X_MenuModeBase [mode+0xa9] =
// current page (host/input.c), page +0xc = id, +0x2e = item count, +0x3a = focused item (diffed live with RN_MENULOG). A select (Enter, Space, left button down) on that page runs the item.
// Outside a level the toggles only set the persistent mask: the level-load reapply (and pause -> resume) applies it.
static uint32_t menu_pending;      // one-shot items chosen while no level is live (health, painkillers)
static void menu_select(Ctx *c, int item, int level) {
    uint32_t bit = 1u << item;
    switch (item) {
    case 0: if (level) run(c, CMD_GOD | ((!(box.mask & CH_GOD)) << 8)); else box.mask ^= CH_GOD; break;
    case 1: if (level) run(c, CMD_WEAPONS); else box.auto_weapons = 1; break;
    case 2: if (level) run(c, CMD_AMMO | ((!(box.mask & CH_AMMO)) << 8)); else box.mask ^= CH_AMMO; break;
    case 3: if (level) run(c, CMD_BTINF | ((!(box.mask & CH_BTINF)) << 8)); else box.mask ^= CH_BTINF; break;
    case 4: if (level) run(c, CMD_HEALTH); else menu_pending |= bit; break;
    case 5: if (level) run(c, CMD_PAINKILLERS); else menu_pending |= bit; break;
    // no NoClip item: C_EnableDOCollisions(false) wedges the player in the wall (census/cheats_menu.tsv); OWNER 2026-12-10: drop it
    default: return;
    }
    rn_log("cheats: menu item %d (%s), mask %x", item, level ? "applied" : "queued", box.mask);
}
static void menu_poll(Ctx *c, uint64_t now, uint64_t *reapply_at) {
    static uint8_t prev;
    uint32_t m = active_mode(c);
    if (m < LOW || m + 0xb0u > c->memsz || ld(c, m, 4) != 0x4e9c34u) { prev = 0; return; }   // MaxPayne_MenuMode
    uint32_t pg = ld(c, m + 0xa9u, 4);
    if (pg < LOW || pg + 0x40u > c->memsz) { prev = 0; return; }
    uint32_t id = ld(c, pg + 0xcu, 4);
    int sel = input_key_down(0x1c) || input_key_down(0x9c) || input_key_down(0x39) || dinput8_button_down(0);   // Enter, Num Enter, Space, LMB
    if (getenv("RN_MENULOG") && id == 601) {      // which page bytes follow the focus: log every change of the first 0x80 bytes
        static uint8_t last[0x80];
        for (int i = 0; i < 0x80; i++) if (last[i] != c->mem[pg + i]) { rn_log("cheats: page+%02x %02x -> %02x", i, last[i], c->mem[pg + i]); last[i] = c->mem[pg + i]; }
    }
    if (getenv("RN_MENULOG") && sel != prev) rn_log("cheats: menu page %x id %u count %u focus %u sel %d", pg, id, c->mem[pg + 0x2eu], c->mem[pg + 0x3au], sel);
    if (id == 601 && sel && !prev) {
        uint32_t item = c->mem[pg + 0x3au];
        menu_select(c, (int)item, 0);
        *reapply_at = now + 300000;    // applied the moment the level is live again (Resume), see cheat_poll
    }
    prev = (uint8_t)sel;
}

void cheat_poll(Ctx *c) {
    static int init;
    static uint64_t reapply_at, bt_next_at;
    static uint8_t hk_prev[3];
    static const uint8_t hk_dik[3] = {0x3du, 0x3eu, 0x40u};   // F3, F4, F6

    if (!init) {
        init = 1;
        const char *e = getenv("RN_CHEATS");
        if (e && *e) {
            if (strstr(e, "coder"))   { box.mask |= CH_GOD | CH_AMMO; box.auto_weapons = 1; }
            if (strstr(e, "god"))     box.mask |= CH_GOD;
            if (strstr(e, "ammo"))    box.mask |= CH_AMMO;
            if (strstr(e, "fps"))     box.mask |= CH_FPS;
            if (strstr(e, "noclip"))  box.mask |= CH_NOCLIP;
            if (strstr(e, "btinf"))   box.mask |= CH_BTINF;
            if (strstr(e, "weapons")) box.auto_weapons = 1;
            rn_log("cheats: RN_CHEATS=%s -> mask %x auto_weapons=%u", e, box.mask, box.auto_weapons);
        }
    }

    // Reapply player-scoped cheats once a new level finishes loading (host/d3d8.c increments rn_level_loads).
    extern unsigned rn_level_loads;
    static unsigned loads_seen;
    int loading = 0;
    int level = in_level(c, &loading);
    uint64_t now = now_us();

    unsigned loads = __atomic_load_n(&rn_level_loads, __ATOMIC_ACQUIRE);
    if (loads != loads_seen) {
        loads_seen = loads;
        reapply_at = now + 1500000;
    }
    if (reapply_at && level && now >= reapply_at) {
        reapply_at = 0;
        // God and Infinite Ammo in full, on and off: a toggle made in the pause menu, or a save loaded with them on, matches
        // box.mask once the level is live. The levels' own scripts only ever turn them off (1_06_First_Dream.ldb:
        // C_SetImmortal(false), C_SetInfiniteAmmo(Beretta, false)), so an off here never undoes the game.
        god(c, (box.mask & CH_GOD) != 0);
        ammo(c, (box.mask & CH_AMMO) != 0);
        if (box.mask & CH_FPS)    fps(c, 1);        // console-only cheats: the game has no state of its own to undo
        if (box.mask & CH_NOCLIP) noclip(c, 1);
        if (box.mask & CH_BTINF)  bullettime(c);
        if (box.auto_weapons)     weapons(c);
        box.reapplied++;
        rn_log("cheats: level ready, mask %x applied (%u lines sent, %u failed)", box.mask, box.sent, box.failed);
        // One-shot menu items (Full Health, Painkillers) chosen while the pause menu was up. They used to sit behind this
        // same reapply_at test after it had been cleared, so they never ran unless a persistent cheat was also on (tools/cheatfx.mjs).
        if (menu_pending & 0x10) health_full(c);
        if (menu_pending & 0x20) painkillers(c);
        menu_pending = 0;
    }

    menu_poll(c, now, &reapply_at);

    // Infinite Bullet Time top-up while in gameplay (400 ms cadence, zero spam).
    if ((box.mask & CH_BTINF) && level && now >= bt_next_at) {
        bt_next_at = now + 400000;
        bullettime(c);
    }

    // Rising-edge detection for F3 / F4 / F6 in gameplay (RN_DEV only, cheat_hotkey).
    for (int i = 0; i < 3; i++) {
        uint8_t cur = (uint8_t)(input_key_down(hk_dik[i]) != 0);
        if (cur && !hk_prev[i] && level) cheat_hotkey(c, hk_dik[i]);
        hk_prev[i] = cur;
    }

    if (switch_at && now >= switch_at) {
        switch_at = 0;
        send(c, "x_modeswitch->s_modeswitch(game);");
    }

    uint32_t head = __atomic_load_n(&box.head, __ATOMIC_ACQUIRE);
    while (box.tail != head && !c->halt && !c->skipped) {
        run(c, box.cmd[box.tail % RING]);
        __atomic_store_n(&box.tail, box.tail + 1, __ATOMIC_RELEASE);
    }
}
