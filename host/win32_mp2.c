// Max Payne 2 deltas over the Max Payne 1 host layer. Every entry here either does the documented work or fails the
// way Windows fails, and logs its first call (ledger: docs/boot.md).
#include <string.h>
#include "host.h"

// RN_JUMP (test only; MP1 host/jump.c, MP2 addresses): game script lines sent the way the developer console sends a typed
// line, so a run starts in any level of levels.txt without playing the ones before it. Lines split on '|':
//   RN_JUMP="@t:14|maxpayne_gamemode->gm_init(04_Warehouse);|@w:500|x_modeswitch->s_modeswitch(game);"
//   @t:<s> wait until <s> seconds of run time; @w:<ms> wait <ms> after the previous line; @m:<text> a log mark;
//   @menu wait until the main menu is the active mode (theApp 0x556738 [+0xa8] mode switch, [switch+0x19] active mode,
//   vtable 0x4e9c34 = MaxPayne_MenuMode, the chain host/win32.c settings_frame reads), so the jump follows the boot
//   instead of a fixed clock (@t:14 waited 2.4 s past the menu in build/logs/web_play_r8_l03f.log).
//   @game wait until the game mode (vtable 0x4ed024) is active with no level load pending ([mode+0xe8] = 0, the field
//   host/d3d8.c level_loading reads): the level's player exists, so lines such as player->C_SetImmortal(true); land.
// X_MessageMFC exports (fastcall, ecx = first argument): X_Message::parseMessage(const char *) 0x11001da0 (-> the
// error-logging parse 0x11004d80, receivers NULL), X_MessageQueue::send(X_Message &, const X_ObjectID &sender, 0, 0)
// 0x1100b270 (ret 8), X_Message::freeParsedMessage 0x11001d80. The sender is a default X_ObjectID (ctor 0x1100c210
// stores 0xffff, 0xffff). Polled from IDirectInputDevice8A_GetDeviceState (host/dinput8.c), a guest thread.
uint32_t jump_send(Ctx *c, const char *line) {
    size_t n = strlen(line);
    if (n > 0xe00) n = 0xe00;
    memcpy(G(JUMP_ADDR), line, n);
    c->mem[JUMP_ADDR + n] = 0;
    const uint32_t id = JUMP_ADDR + 0xf00;
    st(c, id, 0xffffffffu, 4);
    uint32_t ecx = c->r[ECX], edx = c->r[EDX];
    c->r[ECX] = JUMP_ADDR;
    uint32_t msg = call_guest(c, 0x11001da0u, 0, NULL);
    if (msg && !c->halt && !c->skipped) {
        const uint32_t a[2] = {0, 0};
        c->r[ECX] = msg; c->r[EDX] = id;
        call_guest(c, 0x1100b270u, 2, a);
        c->r[ECX] = msg;
        call_guest(c, 0x11001d80u, 0, NULL);
    }
    c->r[ECX] = ecx; c->r[EDX] = edx;
    return msg;
}
static int menu_active(Ctx *c) {
    uint32_t sw = ld(c, 0x556738 + 0xa8, 4), m = sw >= LOW && sw + 0x24 < c->memsz ? ld(c, sw + 0x19, 4) : 0;
    return m >= LOW && m + 0x20 < c->memsz && ld(c, m, 4) == 0x4e9c34u;
}
static int game_live(Ctx *c) {
    uint32_t sw = ld(c, 0x556738 + 0xa8, 4), m = sw >= LOW && sw + 0x24 < c->memsz ? ld(c, sw + 0x19, 4) : 0;
    return m >= LOW && m + 0xec < c->memsz && ld(c, m, 4) == 0x4ed024u && ld(c, m + 0xe8, 4) == 0;
}
void cheat_poll(Ctx *c);
void jump_poll(Ctx *c) {
    cheat_poll(c);
    static char *list, *next;
    static uint64_t due;
    static int menu_wait;
    if (!list) { const char *e = getenv("RN_JUMP"); list = strdup(e ? e : ""); next = list; }
    while (*next || menu_wait) {
        uint64_t now = now_us();
        if (now < due) return;
        if (menu_wait) {
            if (!(menu_wait == 2 ? game_live(c) : menu_active(c))) return;
            rn_log("RN_JUMP: %s active at %.2f s", menu_wait == 2 ? "game" : "menu", now / 1e6);
            menu_wait = 0;
            continue;
        }
        char *end = strchr(next, '|'), line[0x400];
        size_t n = end ? (size_t)(end - next) : strlen(next);
        if (n >= sizeof line) n = sizeof line - 1;
        memcpy(line, next, n); line[n] = 0;
        next += n + (end ? 1 : 0);
        double v;
        if (sscanf(line, "@t:%lf", &v) == 1) due = (uint64_t)(v * 1e6);
        else if (sscanf(line, "@w:%lf", &v) == 1) due = now + (uint64_t)(v * 1e3);
        else if (!strncmp(line, "@m:", 3)) rn_log("RN_JUMP: MARK %s", line + 3);
        else if (!strcmp(line, "@menu")) menu_wait = 1;
        else if (!strcmp(line, "@game")) menu_wait = 2;
        else if (*line) {
            uint32_t msg = jump_send(c, line);
            rn_log("RN_JUMP: %s '%s' at %.2f s", msg ? "sent" : "parse failed", line, now / 1e6);
        }
    }
}

#define ONCE(...) do { static int once_; if (!once_++) rn_log(__VA_ARGS__); } while (0)


// ---- shlwapi.dll path helpers (documented semantics; mfc71 calls them from its module-name setup).
static uint32_t PathFindExtensionA_(Ctx *c) {
    uint32_t p = ARG(0), dot = 0;
    if (!p) return 0;
    for (; c->mem[p]; p++) {
        char ch = (char)c->mem[p];
        if (ch == '\\' || ch == ' ') dot = 0;
        else if (ch == '.') dot = p;
    }
    return dot ? dot : p;
}
static uint32_t PathFindFileNameA_(Ctx *c) {
    uint32_t p = ARG(0), name = p;
    if (!p) return 0;
    for (; c->mem[p]; p++) {
        char ch = (char)c->mem[p];
        if ((ch == '\\' || ch == ':' || ch == '/') && c->mem[p + 1] && c->mem[p + 1] != '\\' && c->mem[p + 1] != '/') name = p + 1;
    }
    return name;
}
static uint32_t PathIsUNCA_(Ctx *c) { uint32_t p = ARG(0); return p && c->mem[p] == '\\' && c->mem[p + 1] == '\\'; }
static uint32_t PathRemoveExtensionA_(Ctx *c) {
    uint32_t p = ARG(0);
    if (!p) return 0;
    uint32_t e = PathFindExtensionA_(c);
    c->mem[e] = 0;
    return 0;
}
// PathStripToRootA: "C:\dir\f" -> "C:\", "\\server\share\x" -> "\\server\share"; FALSE when there is no root.
static uint32_t PathStripToRootA_(Ctx *c) {
    uint32_t p = ARG(0);
    if (!p) return 0;
    char *s = G(p);
    if (s[0] && s[1] == ':') { if (s[2] == '\\') s[3] = 0; else s[2] = 0; return 1; }
    if (s[0] == '\\' && s[1] == '\\') {
        char *a = strchr(s + 2, '\\'), *b = a ? strchr(a + 1, '\\') : NULL;
        if (b) *b = 0;
        return 1;
    }
    if (s[0] == '\\') { s[1] = 0; return 1; }
    s[0] = 0;
    return 0;
}
// UrlUnescapeA(url, out, pcch, flags): %XX -> byte. URL_UNESCAPE_INPLACE (0x00100000) writes back into url.
static uint32_t UrlUnescapeA_(Ctx *c) {
    uint32_t url = ARG(0), out = ARG(1), pcch = ARG(2), flags = ARG(3);
    char buf[4096]; size_t n = 0;
    for (const char *s = G(url); *s && n < sizeof buf - 1; s++) {
        unsigned v;
        if (s[0] == '%' && s[1] && s[2] && sscanf(s + 1, "%2x", &v) == 1) { buf[n++] = (char)v; s += 2; }
        else buf[n++] = *s;
    }
    buf[n] = 0;
    if (flags & 0x00100000u) { memcpy(G(url), buf, n + 1); return 0; }
    uint32_t cap = pcch ? ld(c, pcch, 4) : 0;
    if (cap <= n) { if (pcch) st(c, pcch, (uint32_t)n + 1, 4); return 0x80004003u; }   // E_POINTER
    memcpy(G(out), buf, n + 1);
    st(c, pcch, (uint32_t)n, 4);
    return 0;
}

// CreateDialogIndirectParamA(hinst, template, parent, proc, lparam): the host has no dialog manager. NULL is the
// Windows failure (MFC CDialog::DoModal then returns -1). Logged with the template's title (DLGTEMPLATE or DLGTEMPLATEEX).
static uint32_t wstr_skip(Ctx *c, uint32_t p) {             // sz_Or_Ord: 0 | 0xffff + ord | UTF-16 string
    uint16_t w = (uint16_t)ld(c, p, 2);
    if (w == 0xffff) return p + 4;
    while (ld(c, p, 2)) p += 2;
    return p + 2;
}
static uint32_t CreateDialogIndirectParamA_(Ctx *c) {
    uint32_t t = ARG(1), ex = (ld(c, t, 4) >> 16) == 0xffff, p = t + (ex ? 26 : 18);
    p = wstr_skip(c, wstr_skip(c, p));                    // menu, class
    char title[128]; int n = 0;
    for (uint16_t w; n < 127 && (w = (uint16_t)ld(c, p, 2)); p += 2) title[n++] = w < 128 ? (char)w : '?';
    title[n] = 0;
    rn_log("CreateDialogIndirectParamA \"%s\" (parent %08x) -> NULL (no dialog manager in the host)", title, ARG(2));
    return 0;
}

const Api mp2_apis[] = {
    {"user32.dll", "CreateDialogIndirectParamA", 5, CreateDialogIndirectParamA_},
    {"shlwapi.dll", "PathFindExtensionA", 1, PathFindExtensionA_}, {"shlwapi.dll", "PathFindFileNameA", 1, PathFindFileNameA_},
    {"shlwapi.dll", "PathIsUNCA", 1, PathIsUNCA_}, {"shlwapi.dll", "PathRemoveExtensionA", 1, PathRemoveExtensionA_},
    {"shlwapi.dll", "PathStripToRootA", 1, PathStripToRootA_}, {"shlwapi.dll", "UrlUnescapeA", 4, UrlUnescapeA_},
};
const int mp2_api_count = sizeof mp2_apis / sizeof mp2_apis[0];
