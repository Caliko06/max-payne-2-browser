// Read-only access to the game folder (C:\MaxPayne = the game dir given on the command line) and the save folder
// (save/ next to it = My Documents, SAVE_DIR). Names match without case, like NTFS.
// Relative names resolve against the current directory (SetCurrentDirectoryA), which starts at C:\MaxPayne.
// Native: the folder on disk. Web: tools/serve.py; the game thread reads byte ranges with synchronous
// XHR (allowed in its worker), through a read-ahead buffer, so only what the game opens is fetched.
#include <ctype.h>
#include <strings.h>
#include <unistd.h>
#include <sys/stat.h>
#include "host.h"
// MP2: the MP1 extras (silent music archive, virtual menu.txt) are off; one byte stands in for the archive, never served.
static const uint8_t silent_music[1];
#ifdef __EMSCRIPTEN__
#include <pthread.h>
static void level_prefetch_start(void);
#endif

#ifdef __EMSCRIPTEN__
void d3d_load_checkpoint(void);
#endif

#define MAXF 256
// Web reads come in aligned blocks of BLOCK bytes kept in one cache shared by every handle (the game reopens the same archive
// many times and alternates between its index and its data); reads of BLOCK or more skip the cache.
#define BLOCK (256u << 10)
#define NBLOCKS 640                // 160 MB; RN_FILECACHE_MB lowers it on a phone profile (web/index.html)
#define SILENT_MUSIC_NAME "MP2_Music.ras"
#define SILENT_MUSIC_PATH "@MP2_Music.ras"
#define VIRTUAL_MENU_REL  "data/menu/menu.txt"
#define VIRTUAL_MENU_PATH "@data/menu/menu.txt"
static uint8_t *virtual_menu;
static uint64_t virtual_menu_size;
static int virtual_menu_state; // 0 = untried, 1 = ready, -1 = unavailable

// Decrypt in-place using R_File::decryptWithSeed (rlmfc.dll 0x100134a0; matches tools/ras.py decrypt()).
static void ras_decrypt(uint8_t *buf, size_t n, int32_t seed) {
    int32_t s = seed ? seed : 1;
    for (size_t i = 0; i < n; i++) {
        int32_t q = s / 0xb1;
        s = (int32_t)((uint32_t)s * 0xabu + (uint32_t)q * (uint32_t)(-0x763d));
        uint8_t r = (uint8_t)(i % 5u);
        uint8_t k = (uint8_t)(((i + 3u) * 6u) & 0xffu);
        uint8_t a = (uint8_t)((uint32_t)s & 0xffu);
        uint8_t b = buf[i];
        b = (uint8_t)((b << r) | (b >> (8u - r)));
        buf[i] = (uint8_t)((k ^ b) + a);
    }
}

static uint32_t u32le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static int read_exact(int fd, uint64_t off, uint8_t *buf, size_t n) {
    size_t got = 0;
    while (got < n) {
        int64_t r = gf_read(fd, off + got, buf + got, n - got);
        if (r <= 0) return -1;
        got += (size_t)r;
    }
    return 0;
}

// Synthesize loose data/menu/menu.txt in memory from the user's own x_data.ras + menu_patch.inc.
// R_File::load (0x10011e20) tries loose fopen before *.RAS, so this overrides x_data's menu.txt with zero
// CDN/edge-cache mismatch (versioned by maxpayne.wasm / RN_V) and works identically on web, OPFS, and native.
// MP2: MP2_Data.ras menu.txt (stored, dir "\data\menu\") + a Cheats page before Credits: id 600 is a warning (its headline),
// whose one item opens the list, id 601, nested the way menu.txt nests its own pages ([Menu] in [Menu], menu.txt L101/L123).
// The game's own menu, so it works the same with a mouse, a touch screen and a gamepad, and keeps the pointer lock. The items
// carry no [Message]: the menu parses messages when its page is built, before any level exists, so "player->..." throws
// UnknownReceiverName there. host/cheats.c menu_poll watches page 601's focus and the select input and runs the cheat (item
// order = menu_select there).
static const char menu_cheats_page[] =
    "\t[Menu]\r\n\t{\r\n\t\t[Properties]\r\n\t\tName = \"Cheats\";\r\n\t\tToolTip = \"Cheats change the game. Read the warning first\";\r\n"
    "\t\tHeadline = \"Warning: cheats change the game\";\r\n\t\tid = 600;\r\n\r\n"
    "\t\t[Menu]\r\n\t\t{\r\n\t\t\t[Properties]\r\n\t\t\tName = \"I understand, show cheats\";\r\n"
    "\t\t\tToolTip = \"They change the game as it was made. All are off after a page reload\";\r\n"
    "\t\t\tHeadline = \"Cheats\";\r\n\t\t\tid = 601;\r\n\r\n"
#define CI(n, t) "\t\t\t[Item]\r\n\t\t\t{\r\n\t\t\t\t[General]\r\n\t\t\t\tName = \"" n "\";\r\n\t\t\t\tToolTip = \"" t "\";\r\n\t\t\t\tID = MENUID_ITEM;\r\n\t\t\t}\r\n\r\n"
    CI("God Mode", "Invincible, on or off")
    CI("All Weapons", "Every weapon with ammo")
    CI("Infinite Ammo", "Unlimited ammo, on or off")
    CI("Infinite Bullet Time", "Bullet time never runs out, on or off")
    CI("Full Health", "Refill health")
    CI("Painkillers", "Add 20 painkillers")
#undef CI
    "\t\t\t[Back]\r\n\t\t\tName = GCID_BACK;\r\n\t\t\tToolTip = GCID_BACK_TIP;\r\n\t\t\tID = 0;\r\n\t\t}\r\n\r\n"
    "\t\t[Back]\r\n\t\tName = GCID_BACK;\r\n\t\tToolTip = GCID_BACK_TIP;\r\n\t\tID = 0;\r\n\t}\r\n\r\n";
static int virtual_menu_ensure(void) {
    if (virtual_menu_state != 0) return virtual_menu_state > 0 ? 0 : -1;
    virtual_menu_state = -1;
    int fd = gf_open("C:/MaxPayne/MP2_Data.ras");
    if (fd < 0) { rn_log("files: virtual menu skipped (MP2_Data.ras open=%d)", fd); virtual_menu_state = 0; return -1; }
    uint8_t hdr[0x2c];
    if (read_exact(fd, 0, hdr, sizeof hdr) < 0 || memcmp(hdr, "RAS\0", 4) != 0) { gf_close(fd); return -1; }
    int32_t seed = (int32_t)u32le(hdr + 4);
    ras_decrypt(hdr + 8, 0x24, seed);
    uint32_t nfiles = u32le(hdr + 8), ndirs = u32le(hdr + 12), ftsize = u32le(hdr + 16), dtsize = u32le(hdr + 20);
    if (!nfiles || !ftsize || ftsize > (16u << 20) || dtsize > (16u << 20)) { gf_close(fd); return -1; }
    uint8_t *ft = malloc(ftsize), *dt = dtsize ? malloc(dtsize) : NULL;
    if (!ft || (dtsize && !dt)) { free(ft); free(dt); gf_close(fd); return -1; }
    if (read_exact(fd, 0x2c, ft, ftsize) < 0 || (dtsize && read_exact(fd, (uint64_t)0x2c + ftsize, dt, dtsize) < 0)) {
        free(ft); free(dt); gf_close(fd); return -1;
    }
    ras_decrypt(ft, ftsize, seed);
    if (dt) ras_decrypt(dt, dtsize, seed);
    int32_t menu_dir = 297;      // tools/ras2.py list: menu.txt is in d297
    if (dt) {
        size_t dp = 0;
        for (uint32_t d = 0; d < ndirs && dp < dtsize; d++) {
            uint8_t *nul = memchr(dt + dp, 0, dtsize - dp);
            if (!nul) break;
            if (!strcasecmp((const char *)(dt + dp), "\\data\\menu\\")) { menu_dir = (int32_t)d; break; }
            dp = (size_t)(nul - dt) + 17;
        }
        free(dt);
    }
    uint64_t base = (uint64_t)0x2c + ftsize + dtsize, rel = 0, menu_off = 0;
    uint32_t menu_sz = 0, menu_method = 0;
    size_t pp = 0;
    for (uint32_t i = 0; i < nfiles && pp < ftsize; i++) {
        uint8_t *nul = memchr(ft + pp, 0, ftsize - pp);
        if (!nul) break;
        size_t e = (size_t)(nul - ft);
        if (e + 0x29 > ftsize) break;
        uint32_t orig = u32le(ft + e + 1), stored = u32le(ft + e + 5), dir = u32le(ft + e + 13), method = u32le(ft + e + 21);
        if (!strcasecmp((const char *)(ft + pp), "menu.txt") && (int32_t)dir == menu_dir) {
            menu_off = base + rel; menu_sz = orig; menu_method = method;
            break;
        }
        rel += stored;
        pp = e + 0x29;
    }
    free(ft);
    if (!menu_sz || menu_method != 3 || menu_sz > (1u << 20)) {
        rn_log("files: virtual menu skipped (menu.txt dir=%d sz=%u method=%u)", menu_dir, menu_sz, menu_method);
        gf_close(fd);
        return -1;
    }
    char *orig = malloc(menu_sz + 1);
    if (!orig) { gf_close(fd); return -1; }
    if (read_exact(fd, menu_off, (uint8_t *)orig, menu_sz) < 0) { free(orig); gf_close(fd); return -1; }
    gf_close(fd);
    orig[menu_sz] = 0;
    // Anchor: the root's Credits item, so Cheats sits right before it.
    const char *anchor = strstr(orig, "\t[Item]\r\n\t{\r\n\t\t[General]\r\n\t\tName = GCID_CREDITS;");
    const char *page = menu_cheats_page;
    if (!anchor) { rn_log("files: virtual menu skipped (Credits anchor not found)"); free(orig); return -1; }
    size_t head = (size_t)(anchor - orig), pl = sizeof menu_cheats_page - 1, total = menu_sz + pl;
    uint8_t *out = malloc(total + 1);
    if (!out) { free(orig); return -1; }
    memcpy(out, orig, head);
    memcpy(out + head, page, pl);
    memcpy(out + head + pl, anchor, menu_sz - head);
    out[total] = 0;
    free(orig);
    virtual_menu = out;
    virtual_menu_size = total;
    virtual_menu_state = 1;
    rn_log("files: virtual %s ready (%llu B from MP2_Data.ras)", VIRTUAL_MENU_REL, (unsigned long long)virtual_menu_size);
    return 0;
}
// Save files live whole in memory (data): changed there, written back whole by gf_flush and gf_close.
typedef struct {
    int used, refs, save, dirty, snap;      // snap: a read-only handle whose bytes were all read at open (a save)
    uint64_t size, cap;
    char real[512];
    FILE *f;
    uint8_t *data;
    const uint8_t *literal;
} GFile;
static GFile files[MAXF];
static char root[1024], save_root[1024];
static char last_open[512];
static int no_movies, no_hd, no_music;

static int flag_on(const char *name) {
    const char *s = getenv(name);
    return s && !strcmp(s, "1");
}

void files_set_root(const char *dir) {
    no_movies = flag_on("RN_NOMOVIES");
    no_hd = flag_on("RN_NOHD");
    no_music = 0;   // MP1 only (RN_NOMUSIC silent archive)
    snprintf(root, sizeof root, "%s", dir);
    // MP2: RN_SAVE_DIR, default build/save (the game folder stays read-only; build/run.sh starts each run from an empty one).
    snprintf(save_root, sizeof save_root, "%s", getenv("RN_SAVE_DIR") ? getenv("RN_SAVE_DIR") : "build/save");
#ifdef __EMSCRIPTEN__
    level_prefetch_start();
#endif
#ifndef __EMSCRIPTEN__
    mkdir(save_root, 0755);
#endif
}

const char *files_last_open(void) { return last_open; }

// The caller supplies a game-relative path with slash separators.
static int omitted(const char *rel) {
    if (no_hd && !strncasecmp(rel, "data/database", 13) && (!rel[13] || rel[13] == '/')) return 1;
    if (!no_movies) return 0;
    if (!strncasecmp(rel, "movies", 6) && (!rel[6] || rel[6] == '/')) return 1;
    const char *ext = strrchr(rel, '.');
    return ext && (!strcasecmp(ext, ".mpg") || !strcasecmp(ext, ".bik") || !strcasecmp(ext, ".avi"));
}

static int omitted_entry(const char *dir, const char *name) {
    if (!no_movies && !no_hd && !no_music) return 0;
    char rel[1100];
    snprintf(rel, sizeof rel, "%s%s%s", dir, *dir ? "/" : "", name);
    return omitted(rel);
}
// The save folder is the user's My Documents: Max Payne keeps "Max Payne Savegames" there (exe 0x40f9e0,
// SHGetSpecialFolderPathA CSIDL_PERSONAL); host state (registry.tsv) sits next to it.
#define SAVE_DIR "C:/Documents and Settings/Player/My Documents"

static char cwd[512] = "C:/MaxPayne";
// An absolute name with '/' separators: relative names join the current directory, "\x" is on drive C:,
// and "." and ".." components are resolved.
static void absolute(const char *gpath, char *out, size_t n) {
    char p[1100];
    if (gpath[0] && gpath[1] == ':') snprintf(p, sizeof p, "%s", gpath);
    else if (gpath[0] == '\\' || gpath[0] == '/') snprintf(p, sizeof p, "C:%s", gpath);
    else snprintf(p, sizeof p, "%s/%s", cwd, gpath);
    for (char *q = p; *q; q++) if (*q == '\\') *q = '/';
    char *part[64];
    int np = 0;
    char *save;
    for (char *t = strtok_r(p + 2, "/", &save); t && np < 64; t = strtok_r(NULL, "/", &save)) {
        if (!strcmp(t, ".")) continue;
        if (!strcmp(t, "..")) { if (np) np--; continue; }
        part[np++] = t;
    }
    snprintf(out, n, "%c:", p[0]);
    for (int k = 0; k < np; k++) { strncat(out, "/", n - strlen(out) - 1); strncat(out, part[k], n - strlen(out) - 1); }
    if (np == 0) strncat(out, "/", n - strlen(out) - 1);
}
// C:\MaxPayne\a\b, or a\b relative to the current directory -> "a/b": 0 in the game folder, 1 in the save
// folder, -1 outside both. D:\ is the CD-ROM drive with the game disc in it; the OWNER's folder holds those files too.
static int game_rel(const char *gpath, char *rel, size_t n) {
    char p[512];
    absolute(gpath, p, sizeof p);
    const char *r = p;
    int save = 0, k = (int)strlen(SAVE_DIR);
    if (!strncasecmp(p, SAVE_DIR, k) && (p[k] == '/' || !p[k])) r = p + k + (p[k] == '/'), save = 1;
    else if (!strncasecmp(p, "C:/MaxPayne", 11) && (p[11] == '/' || !p[11])) r = p + 11 + (p[11] == '/');
    else if ((p[0] == 'D' || p[0] == 'd') && p[1] == ':' && (p[2] == '/' || !p[2])) r = p + 2 + (p[2] == '/');
    else if (p[0] && p[1] == ':') return -1;
    char *o = rel;
    for (; *r && (size_t)(o - rel) < n - 1; r++)
        if (!(*r == '/' && (o == rel || o[-1] == '/'))) *o++ = *r;     // drop empty components
    *o = 0;
    return save;
}

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
// Where the files come from: RN_FILES (web/opfs.js) is a blob: URL of {game, save}, each [[path, size, blob URL]] (size -1 =
// a directory), for the game folder and saves the page keeps in OPFS; without it, tools/serve.py's /game-files.json and
// /save-files.json, read by path. Module.rnUrls maps "game/<path>" / "save/<path>" to the URL web_read asks.
// Every request of a guest thread goes through Module.rnGet (one helper, installed by web_files, the first call of each worker).
// A sync XMLHttpRequest in a worker that never returns to its event loop keeps Blink's response buffers alive: 141 MB per
// reload of 03_First_Hospital (tab 1230 -> 2000 MB over 5 reloads, build/lane3/base.log), the level pack (64 MB) each time.
// In a pthread the page's own thread fetches it (web/index.html rnFetchRelay), copies the body into the caller's buffer (wasm
// memory, or a SharedArrayBuffer), detaches it and wakes this worker through Atomics (Max Payne 1 34abd05). A blob: URL (a save
// the page holds) stays on this thread's XHR: fetched again from the page, an OPFS file that changed answers
// ERR_UPLOAD_FILE_CHANGED (Max Payne 1 7f46527).
// rnGet(url, range, off, into, exact): into = a Uint8Array the body is copied to, null = fetched and dropped (warms the HTTP
// cache), 'text' = the body as a string. range 'bytes=off-..': a 206 may be short, a 200 is cut at off and must hold all of
// into. exact: a 200 that fits into. Returns the bytes copied (text: the string, or null), -1 a network error, -2 a wrong
// status or size; Module.rnGetSt is the HTTP status.
EM_JS(void, web_files, (const char *opfs, int zcap), {
    if (!Module.rnGet) Module.rnGet = (url, range, off, into, exact) => {
        var text = into === 'text', n = -1, st = 0;
        var fit = (len, from) => st === 200 && text ? len : st !== 200 && st !== 206 ? -2 : exact && (st !== 200 || len > into.length) ? -2
            : range && st === 200 && len - from < into.length ? -2 : !range && into && len > into.length ? -2 : into ? Math.min(len - from, into.length) : 0;
        if (ENVIRONMENT_IS_PTHREAD && !url.startsWith('blob:')) {
            var sig = Module.rnSig || (Module.rnSig = new Int32Array(new SharedArrayBuffer(12)));
            for (;;) {
                var buf = text ? (Module.rnTxt || (Module.rnTxt = new Uint8Array(new SharedArrayBuffer(1 << 20)))) : into;
                Atomics.store(sig, 0, 0);
                postMessage({ mpFetch: 1, u: url, range: range, off: off || 0, exact: !!exact, text: text, buf: buf ? buf.buffer : null,
                              at: buf ? buf.byteOffset : 0, cap: buf ? buf.length : 0, sig: sig });
                Atomics.wait(sig, 0, 0);
                n = Atomics.load(sig, 1); Module.rnGetSt = Atomics.load(sig, 2);
                if (text && n > buf.length) { Module.rnTxt = new Uint8Array(new SharedArrayBuffer(n)); continue; }
                return text ? (n >= 0 && Module.rnGetSt === 200 ? new TextDecoder().decode(buf.slice(0, n)) : null) : n;
            }
        }
        try {
            var x = new XMLHttpRequest();
            x.open('GET', url, false);
            if (!text) x.responseType = 'arraybuffer';
            else try { x.timeout = 15000; } catch (e) {}   // a sync request in a worker honours it; a document's throws (then none)
            if (range) x.setRequestHeader('Range', range);
            x.send();
            st = Module.rnGetSt = x.status;
            if (text) return st === 200 ? x.responseText : null;
            var b = x.response, from = st === 200 && range ? off : 0;
            n = fit(b.byteLength, from);
            if (n > 0) into.set(new Uint8Array(b, from, n));
            try { if (b.transfer) b.transfer(0); } catch (e) {}
            return n;
        } catch (e) { Module.rnGetSt = 0; return text ? null : -1; }
    };
    if (Module.rnFiles) return;
    Module.rnZcap = zcap;
    opfs >>>= 0;
    var get = u => JSON.parse(Module.rnGet(u, null, 0, 'text', 0));
    var u = opfs ? UTF8ToString(opfs) : '';
    Module.rnUrls = new Map();
    if (u) {
        Module.rnFiles = get(u);
        for (const [p, n, b] of Module.rnFiles.game) Module.rnUrls.set('game/' + p, b);
        for (const [p, n, b] of Module.rnFiles.save) if (b) Module.rnUrls.set('save/' + p, b);
    } else Module.rnFiles = { game: get('/game-files.json'), save: null };
    // Compressible files also exist as 1 MB gzip pieces (tools/build_public.py gzip_pieces); a host without them answers 404.
    var zt = Module.rnGet('/game-z.json', null, 0, 'text', 0), z = zt ? JSON.parse(zt) : { piece: 1, files: {} };
    Module.rnZ = z;
    Module.rnZc = new Map();
    Module.rnZw = new Set((z.boot || []).map(x => x[1]));   // the page fetched the boot pieces already (web/index.html)
    var files = new Map(), dirs = new Set();
    for (const [p, n] of Module.rnFiles.game) {
        var low = p.toLowerCase();
        files.set(low, [p, n]);
        var parts = low.split('/');
        for (var k = 1; k < parts.length; k++) dirs.add(parts.slice(0, k).join('/'));
    }
    Module.rnIndex = { files: files, dirs: dirs };
});
// Every guest thread runs in its own worker with its own Module: each loads the index on its first use.
// zcap: gzip pieces each worker keeps (web_read): interleaved x_data.ras / .ldb reads thrashed a cache of 4.
static void files_load(void) { web_files(getenv("RN_FILES"), (flag_on("RN_LOWMEM") || flag_on("RN_COMPACT")) ? 8 : 24); }
// A level hint's bytes of a piece-backed file (web_read): its gzip pieces are fetched and dropped, so they wait in the browser's
// HTTP cache (immutable, on disk) instead of the phone's 32 MB block cache, which held 16 MB of a 117 MB hint and let the guest
// wait ~200 ms per miss for 20 s of part1_level1 (out/loadz1120/phone_log). 1 if it did that, 0 if the file has no pieces.
EM_JS(int, rn_zwarm, (const char *real), {
    var r = UTF8ToString(real >>> 0);
    return !Module.rnUrls.get(r) && Module.rnZ.files[r] ? 1 : 0;
});
EM_JS(double, rn_zpiece, (void), { return Module.rnZ.piece; });
// One gzip piece k of a file into the browser's cache (pre_main dedups (file, k) across workers in C; boot pieces are skipped).
EM_JS(int, web_warm_piece, (const char *real, double k), {
    var r = UTF8ToString(real >>> 0), names = Module.rnUrls.get(r) ? null : Module.rnZ.files[r];
    if (!names || k >= names.length || Module.rnZw.has(names[k])) return 0;
    Module.rnGet('/game-z/' + names[k] + '.gz', null, 0, null, 0);
    return 1;
});
// A small text file of the site: fetch its UTF-8 byte length (or -1), then copy into a caller-sized buffer.
EM_JS(int, web_text_fetch, (const char *url), {
    var u = UTF8ToString(url >>> 0), t = Module.rnGet(u, null, 0, 'text', 0);
    if (t == null) { err('files: ' + u + ': HTTP ' + Module.rnGetSt); return -1; }
    Module.rnLastText = t;
    return lengthBytesUTF8(t);
});
EM_JS(int, web_text_copy, (char *out, int cap), {
    var s = Module.rnLastText || '';
    Module.rnLastText = null;
    out >>>= 0;
    if (!out || cap <= 0) return 0;
    return stringToUTF8(s, out, cap);
});
// Index of game/: lower-case path -> [real path, size]; directories too.
EM_JS(double, web_lookup, (const char *rel, char *real, int realsz), {
    rel >>>= 0; real >>>= 0;
    var key = UTF8ToString(rel).toLowerCase();
    var e = Module.rnIndex.files.get(key);
    if (!e) return Module.rnIndex.dirs.has(key) || key === '' ? -2 : -1;
    stringToUTF8(e[0], real, realsz);
    return e[1];
});
// The save folder's index, "path\tsize\n" per entry (size -1 = a directory): its length.
EM_JS(int, web_save_index, (char *out, int outsz), {
    out >>>= 0;
    var list = Module.rnFiles.save;
    if (!list) list = JSON.parse(Module.rnGet('/save-files.json', null, 0, 'text', 0));
    var s = '';
    for (const [p, n] of list) s += p + '\t' + n + '\n';
    if (lengthBytesUTF8(s) >= outsz) return -1;
    return stringToUTF8(s, out, outsz);
});
// Names in a game directory, "name\tsize\n" (size -1 = a directory), into out; the count.
EM_JS(int, web_list, (const char *rel, char *out, int outsz), {
    rel >>>= 0; out >>>= 0;
    var dir = UTF8ToString(rel).toLowerCase(), seen = new Map();
    var add = (p, n) => {
        var low = p.toLowerCase();
        if (dir && !low.startsWith(dir + '/')) return;
        var rest = p.slice(dir ? dir.length + 1 : 0), k = rest.indexOf('/');
        if (k < 0) seen.set(rest, n); else if (!seen.has(rest.slice(0, k))) seen.set(rest.slice(0, k), -1);
    };
    for (const [low, e] of Module.rnIndex.files) add(e[0], e[1]);
    var s = '';
    for (const [name, n] of seen) s += name + '\t' + n + '\n';
    stringToUTF8(s, out, outsz);
    return seen.size;
});
// real is "game/<path>" or "save/<path>". A server that ignores Range sends the whole file (200): the part is cut from it.
EM_JS(int, web_read, (const char *real, double off, uint8_t *dst, int n), {
    real >>>= 0; dst >>>= 0;
    // The game has no answer to a failed read (it hangs on its loading screen), and a play over the internet makes hundreds
    // of requests: a dropped one (a phone changing cell, a 5xx at the edge) is asked again after 0.3, 1, 2, 4 s.
    var r = UTF8ToString(real), waits = [300, 1000, 2000, 4000];
    var get = (url, range, into) => {       // the bytes copied into into, or -1 after the last try
        for (var t = 0; ; t++) {
            var got = Module.rnGet(url, range, off, into, 0);
            if (got >= 0) return got;
            err('files: ' + r + ' ' + url + ' ' + range + ': HTTP ' + Module.rnGetSt + ', try ' + (t + 1));
            if (t === waits.length) return -1;
            try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waits[t]); }
            catch (e) { var end = Date.now() + waits[t]; while (Date.now() < end) {} }
        }
    };
    var names = Module.rnUrls.get(r) ? null : Module.rnZ.files[r];     // a blob: of the page wins
    if (names) {
        // Gzip pieces: the browser decodes them (Content-Encoding). This worker keeps its last rnZcap (24, 8 on a phone) in
        // SharedArrayBuffer slots of one piece each, reused on eviction, so the guest's 256 KB blocks of one piece cost one request.
        var P = Module.rnZ.piece, done = 0;
        while (done < n) {
            var at = off + done, k = Math.floor(at / P), name = names[k], piece = Module.rnZc.get(name);
            if (!name) break;
            if (piece) Module.rnZc.delete(name);
            else {
                var slot = null;
                if (Module.rnZc.size >= (Module.rnZcap || 4)) { var old = Module.rnZc.keys().next().value; slot = Module.rnZc.get(old); Module.rnZc.delete(old); }
                slot = slot ? new Uint8Array(slot.buffer) : new Uint8Array(new SharedArrayBuffer(P));
                var got = get('/game-z/' + name + '.gz', null, slot);
                if (got < 0) return -1;
                piece = slot.subarray(0, got);
            }
            Module.rnZc.set(name, piece);
            var a = piece.subarray(at - k * P, Math.min(piece.length, at - k * P + n - done));
            if (!a.length) break;
            HEAPU8.set(a, dst + done);
            done += a.length;
        }
        return done;
    }
    var url = Module.rnUrls.get(r) || '/' + r.split('/').map(encodeURIComponent).join('/');
    return get(url, 'bytes=' + off + '-' + (off + n - 1), HEAPU8.subarray(dst, dst + n));
});
#endif

// RN_FILELOG: every guest read (file, offset, size) and, on the web, every request to the server; default runs print only errors.
static int filelog(void) { static int v = -1; if (v < 0) v = getenv("RN_FILELOG") != NULL; return v; }
#ifdef __EMSCRIPTEN__
// A synchronous request holds the GIL while the page answers: with RN_FILELOG, the ones that take 5 ms or more are logged.
static void slow_log(const char *what, const char *rel, uint64_t t0) {
    if (filelog() && now_us() - t0 >= 5000) rn_log("slow request %s %s: %.1f ms (GIL held)", what, rel, (double)(now_us() - t0) / 1000);
}
#endif
#ifdef __EMSCRIPTEN__
// The save folder lives in this table after one GET of its index: lookups, listings and reads of what this page wrote
// never wait for the server, and writes go out behind the game, in order, from the page's main thread (save_send). Each
// synchronous request cost 2-3 ms with the GIL held: a save (~20 of them) took 40-70 ms in one frame of play (#5).
// The page is the folder's only writer (each port has its own save folder, tools/serve.py).
typedef struct { char rel[256]; int dir; uint64_t size; uint8_t *data; } SaveEnt;   // data NULL: on the server, not read yet
static SaveEnt *saves;
static int nsaves, capsaves;
static SaveEnt *save_get(const char *rel) {
    for (int k = 0; k < nsaves; k++) if (!strcasecmp(saves[k].rel, rel)) return &saves[k];
    return NULL;
}
static SaveEnt *save_add(const char *rel, int dir) {
    SaveEnt *e = save_get(rel);
    if (e) return e;
    if (nsaves == capsaves) {
        int cap = capsaves ? capsaves * 2 : 64;
        SaveEnt *n = realloc(saves, sizeof *saves * cap);
        if (!n) { rn_log("files: out of memory, save entry %s dropped", rel); return NULL; }
        saves = n; capsaves = cap;
    }
    e = &saves[nsaves++];
    memset(e, 0, sizeof *e);
    snprintf(e->rel, sizeof e->rel, "%s", rel);
    e->dir = dir;
    return e;
}
// Co-op join: the host's savegame (web/coop.js K_SNAP) is staged from the page into slot <n> of this table, in memory only:
// never save_send (OPFS), so a reload forgets it. The page thread stages, the game thread applies it at its next save lookup.
static pthread_mutex_t snap_mu = PTHREAD_MUTEX_INITIALIZER;
static uint8_t *snap_buf, *snap_pend_data;
static uint32_t snap_buf_cap, snap_pend_len;
static int snap_pend_slot = -1;
EMSCRIPTEN_KEEPALIVE uint8_t *rn_snap_buf(uint32_t n) {
    if (n == 0 || n > (8u << 20)) return NULL;
    pthread_mutex_lock(&snap_mu);
    if (n > snap_buf_cap) {
        uint8_t *b = realloc(snap_buf, n);
        if (b) { snap_buf = b; snap_buf_cap = n; }
    }
    uint8_t *r = n <= snap_buf_cap ? snap_buf : NULL;
    pthread_mutex_unlock(&snap_mu);
    return r;
}
EMSCRIPTEN_KEEPALIVE int rn_snap_stage(int slot, uint32_t n) {
    if (slot < 0 || slot > 99 || n == 0 || n > (8u << 20)) return -1;
    pthread_mutex_lock(&snap_mu);
    if (!snap_buf || n > snap_buf_cap) { pthread_mutex_unlock(&snap_mu); return -1; }
    free(snap_pend_data);           // the page's buffer becomes the staged save (up to 8 MB: no second copy, never kept)
    snap_pend_data = snap_buf; snap_pend_len = n;
    snap_buf = NULL; snap_buf_cap = 0;
    __atomic_store_n(&snap_pend_slot, slot, __ATOMIC_RELEASE);
    pthread_mutex_unlock(&snap_mu);
    return 0;
}
static void snap_apply_pending(void) {     // game thread, after save_index
    if (__atomic_load_n(&snap_pend_slot, __ATOMIC_ACQUIRE) < 0) return;
    pthread_mutex_lock(&snap_mu);
    uint8_t *data = snap_pend_data; uint32_t len = snap_pend_len; int slot = snap_pend_slot;
    snap_pend_data = NULL; snap_pend_len = 0;
    __atomic_store_n(&snap_pend_slot, -1, __ATOMIC_RELEASE);
    pthread_mutex_unlock(&snap_mu);
    if (slot < 0 || !data) { free(data); return; }
    save_add("Max Payne Savegames", 1);
    char rel[64];
    snprintf(rel, sizeof rel, "Max Payne Savegames/savegame%03d.mps", slot);   /* 0x868318 "%s\\savegame%03i.mps" */
    SaveEnt *e = save_add(rel, 0);
    if (!e) { free(data); return; }
    free(e->data);
    e->data = data; e->size = len; e->dir = 0;     // gf_open -> save_bytes serves e->data as is
    rn_log("files: co-op savegame staged in slot %d (%u bytes, memory only)", slot, len);
}
static void save_index(void) {
    static int loaded;
    if (loaded) return;
    loaded = 1;
    static char list[1 << 18];
    files_load();
    if (web_save_index(list, sizeof list) < 0) { rn_log("save folder index too big"); return; }
    for (char *l = list, *next; *l; l = next) {
        char *e = strchr(l, '\n');
        if (e) { *e = 0; next = e + 1; } else next = l + strlen(l);     // the last line may lack its '\n'
        char *t = strchr(l, '\t');
        if (!t) continue;                                                // a malformed line: skip it
        *t = 0;
        double v = atof(t + 1);
        for (char *c = strchr(l, '/'); c; c = strchr(c + 1, '/')) { *c = 0; save_add(l, 1); *c = '/'; }   // its parents
        SaveEnt *se = save_add(l, v < 0);
        if (se) se->size = v < 0 ? 0 : (uint64_t)v;
    }
}
// The bytes of a save file: read from the server once, then kept. 0 = e->data holds e->size bytes.
static int save_bytes(SaveEnt *e) {
    if (e->data) return 0;
    char real[300];
    snprintf(real, sizeof real, "save/%s", e->rel);
    e->data = malloc(e->size ? e->size : 1);
    files_load();
    if (e->data && (!e->size || web_read(real, 0, e->data, (int)e->size) == (int)e->size)) return 0;
    free(e->data);
    e->data = NULL;
    return -1;
}
// PUT a file (p, n), PUT a directory (dir), or DELETE (del), queued on the page's main thread (FIFO, then one promise
// chain): the game thread does not wait. A failed request is a console error in the page log.
static void save_send(const char *rel, const uint8_t *p, uint64_t n, int dir, int del) {
    char *r = strdup(rel);
    uint8_t *b = p ? malloc(n ? n : 1) : NULL;
    if (!r || (p && !b)) {      // out of memory: an empty PUT would truncate the player's save to 0 bytes, so send nothing
        free(r);
        free(b);
        rn_log("save: out of memory, %s not written", rel);
        MAIN_THREAD_ASYNC_EM_ASM({ if (Module.rnSaveFailed) Module.rnSaveFailed('out of memory'); });
        return;
    }
    if (n) memcpy(b, p, n);
    MAIN_THREAD_ASYNC_EM_ASM({
        var r = $0 >>> 0;      // one var per statement: a top-level comma would split the macro argument
        var b = $1 >>> 0;
        var rel = UTF8ToString(r);
        var url = '/save/' + rel.split('/').map(encodeURIComponent).join('/') + ($3 ? '/' : '');
        var body = b ? HEAPU8.slice(b, b + $2) : null;
        var method = $4 ? 'DELETE' : 'PUT';
        _free(r);
        if (b) _free(b);
        var bad = why => Module.rnSaveFailed(method + ' ' + rel + ': ' + why);    // web/index.html: the player sees it
        if (Module.rnSave) { Module.rnSave(method, rel, $3, body).catch(e => bad(e.message)); return; }   // web/opfs.js: in order, in its worker
        Module.rnSaveQ = (Module.rnSaveQ || Promise.resolve()).then(() => fetch(url, { method: method, body: body }))
            .then(x => { if (!x.ok && !($4 && x.status === 404)) bad('HTTP ' + x.status); }, e => bad(e));   // deleting what is gone: done
    }, r, b, (int)n, dir, del);
}
#endif
// 0 = found (size set), 1 = a directory, -1 = missing, -2 = outside the game and save folders.
static int lookup(const char *gpath, char *real, size_t n, uint64_t *size) {
    char rel[512];
    int save = game_rel(gpath, rel, sizeof rel);
    if (save < 0) return -2;
    // BRIDGE: the guest requires music definitions even when the soundtrack archive is omitted (0x528dc0).
    if (!save && no_music && !strcasecmp(rel, SILENT_MUSIC_NAME)) {
        snprintf(real, n, "%s", SILENT_MUSIC_PATH);
        *size = sizeof silent_music;
        return 0;
    }
    // Virtual loose menu.txt (Co-op + Cheats + unlocked difficulties), spliced from the user's x_data.ras.
    if (!save && !strcasecmp(rel, VIRTUAL_MENU_REL) && virtual_menu_ensure() == 0) {
        snprintf(real, n, "%s", VIRTUAL_MENU_PATH);
        *size = virtual_menu_size;
        return 0;
    }
    if (!save && omitted(rel)) {
        if (filelog()) rn_log("files: omitted %s", rel);
        return -1;
    }
#ifdef __EMSCRIPTEN__
    files_load();
    if (save) {
        save_index();
        snap_apply_pending();
        SaveEnt *e = *rel ? save_get(rel) : NULL;
        if (!*rel || (e && e->dir)) return 1;
        if (!e) return -1;
        snprintf(real, n, "save/%s", e->rel);
        *size = e->size;
        return 0;
    }
    char g[512];
    uint64_t t0 = now_us();
    double r = web_lookup(rel, g, sizeof g);
    slow_log("lookup", rel, t0);
    if (r == -2) return 1;
    if (r < 0) return -1;
    snprintf(real, n, "game/%s", g);
    *size = (uint64_t)r;
    return 0;
#else
    // Each component, matched without case against the directory on disk.
    snprintf(real, n, "%s", save ? save_root : root);
    for (char *c = rel; *c;) {
        char *e = strchr(c, '/');
        if (e) *e = 0;
        size_t len = strlen(real);
        snprintf(real + len, n - len, "/%s", c);
        struct stat sb;
        if (stat(real, &sb)) {
            real[len] = 0;
            DIR *d = opendir(real);
            int found = 0;
            struct dirent *de;
            while (d && (de = readdir(d)))
                if (!strcasecmp(de->d_name, c)) { snprintf(real + len, n - len, "/%s", de->d_name); found = 1; break; }
            if (d) closedir(d);
            if (!found) return -1;
        }
        if (!e) break;
        c = e + 1;
    }
    struct stat sb;
    if (stat(real, &sb)) return -1;
    if (S_ISDIR(sb.st_mode)) return 1;
    *size = (uint64_t)sb.st_size;
    return 0;
#endif
}

// 0 = a file, 1 = a directory, -1 = missing, -2 = outside the game folder.
int gf_stat(const char *gpath) {
    char real[512];
    uint64_t size;
    return lookup(gpath, real, sizeof real, &size);
}

static int save_rel(const char *gpath, char *rel, size_t n);
// Opens a game file: id >= 0, or -1 missing, -2 outside the folder, -3 a directory.
int gf_open(const char *gpath) {
    char real[512];
    uint64_t size = 0;
    int r = lookup(gpath, real, sizeof real, &size);
    if (r) return r == 1 ? -3 : r;
    for (int k = 0; k < MAXF; k++) {
        GFile *g = &files[k];
        if (g->used) continue;
        memset(g, 0, sizeof *g);
        if (!strcmp(real, SILENT_MUSIC_PATH)) g->literal = silent_music;
        else if (!strcmp(real, VIRTUAL_MENU_PATH)) g->literal = virtual_menu;
#ifndef __EMSCRIPTEN__
        if (!g->literal) {
            g->f = fopen(real, "rb");
            if (!g->f) return -1;
        }
#endif
        g->used = 1;
        g->refs = 1;
        g->size = size;
        snprintf(g->real, sizeof g->real, "%s", real);
#ifdef __EMSCRIPTEN__
        // A save is read whole at open, from the save folder's table (save_bytes): a later write never tears a load.
        char rel[512];
        if (save_rel(gpath, rel, sizeof rel) == 1) {
            SaveEnt *e = save_get(real + 5);
            g->cap = size;
            g->data = malloc(size ? size : 1);
            if (!e || save_bytes(e) || !g->data) { free(g->data); g->data = NULL; g->used = g->refs = 0; return -1; }
            memcpy(g->data, e->data, size);
            g->snap = 1;                                      // gf_read serves it from memory; the handle stays read-only
        }
#endif
        snprintf(last_open, sizeof last_open, "%s", gpath);
        return k;
    }
    return -1;
}
uint64_t gf_size(int id) { return files[id].size; }
void gf_retain(int id) {
    if (id >= 0 && id < MAXF && files[id].used) files[id].refs++;
}
void gf_close(int id) {
    if (id < 0 || id >= MAXF || !files[id].used) return;
    if (--files[id].refs > 0) return;
    gf_flush(id);
    if (files[id].f) { fclose(files[id].f); files[id].f = NULL; }
    free(files[id].data);
    files[id].data = NULL;
    files[id].used = 0;
}
// Reads up to n bytes at off; returns the count (short at the end of the file), -1 on an I/O error.
#ifdef __EMSCRIPTEN__
// One request to the server, counted for the telemetry (callers hold the GIL and no mutex). guest_reading: the prefetch
// helpers yield the network while it is above 0.
static int guest_reading;
static int timed_read(const char *real, uint64_t at, uint8_t *dst, uint32_t n) {
    files_load();
    uint64_t t0 = now_us();
    gil_release();
    __atomic_add_fetch(&guest_reading, 1, __ATOMIC_RELAXED);
    int r = web_read(real, (double)at, dst, (int)n);
    __atomic_sub_fetch(&guest_reading, 1, __ATOMIC_RELAXED);
    uint64_t dt = now_us() - t0;
    gil_acquire();
    if (filelog()) { static int k; if (k++ < 40000) rn_log("fetch %s off %llu n %u -> %d %.1f ms", real, (unsigned long long)at, n, r, (double)dt / 1000); }
    rn_telem.read_ms += (double)dt / 1000;
    rn_telem.reads++;
    rn_telem.read_kb += (r > 0 ? (uint32_t)r : 0) >> 10;
    return r;
}
#endif
#ifdef __EMSCRIPTEN__
enum BlkState { BLK_FREE, BLK_PREFETCHED, BLK_USED };
typedef struct { uint64_t key, blk, used; uint8_t *p; uint32_t len; enum BlkState state; } Block;
// Guest and helper threads (level_prefetch below) share blocks[]; a read of the cache, a copy out of a block and an insert run under
// blk_mu, a request to the server never does (pattern of RE-NFSU host/files.c blk_mu, Blk pieces).
static pthread_mutex_t blk_mu = PTHREAD_MUTEX_INITIALIZER;
static int pre_count;                                  // BLK_PREFETCHED blocks (under blk_mu)
#define NINFLIGHT 12
static struct { uint64_t key, b0, b1; int on; } inflight[NINFLIGHT];   // requests on their way (under blk_mu): 0-3 the helpers, 4+ guests
static int in_flight(uint64_t key, uint64_t b) {
    for (int i = 0; i < NINFLIGHT; i++) if (inflight[i].on && inflight[i].key == key && b >= inflight[i].b0 && b <= inflight[i].b1) return 1;
    return 0;
}
static Block blocks[NBLOCKS];
static uint64_t block_clock;
static uint64_t path_key(const char *s) { uint64_t h = 1469598103934665603ull; for (; *s; s++) h = (h ^ (uint8_t)*s) * 1099511628211ull; return h; }
// Open addressing under blk_mu; zero is empty, other entries are block indexes + 1.
#define BLK_HASH_SIZE 1024u
static uint16_t block_hash[BLK_HASH_SIZE];
_Static_assert(NBLOCKS < BLK_HASH_SIZE, "block hash needs an empty slot");
static unsigned block_bucket(uint64_t key, uint64_t b) {
    uint64_t h = key ^ (b * 0x9e3779b97f4a7c15ull);
    h = (h ^ (h >> 30)) * 0xbf58476d1ce4e5b9ull;
    h = (h ^ (h >> 27)) * 0x94d049bb133111ebull;
    return (unsigned)(h ^ (h >> 31)) & (BLK_HASH_SIZE - 1);
}
static Block *block_find(uint64_t key, uint64_t b) {
    unsigned h = block_bucket(key, b);
    while (block_hash[h]) {
        Block *c = &blocks[block_hash[h] - 1];
        if (c->key == key && c->blk == b) return c;
        h = (h + 1) & (BLK_HASH_SIZE - 1);
    }
    return NULL;
}
// The sole lifecycle writer. Free slots may retain their allocation for reuse.
static void block_state(Block *c, enum BlkState state) {
    if (c->state == state) return;
    if (c->state == BLK_PREFETCHED) pre_count--;
    switch (state) {
    case BLK_FREE: {
        unsigned hole = block_bucket(c->key, c->blk);
        while (block_hash[hole] != (unsigned)(c - blocks + 1)) hole = (hole + 1) & (BLK_HASH_SIZE - 1);
        // Shift entries whose probe path crosses the hole, including across the table's end.
        unsigned h = (hole + 1) & (BLK_HASH_SIZE - 1);
        while (block_hash[h]) {
            Block *v = &blocks[block_hash[h] - 1];
            unsigned home = block_bucket(v->key, v->blk);
            if (((h - home) & (BLK_HASH_SIZE - 1)) >= ((h - hole) & (BLK_HASH_SIZE - 1))) {
                block_hash[hole] = block_hash[h]; hole = h;
            }
            h = (h + 1) & (BLK_HASH_SIZE - 1);
        }
        block_hash[hole] = 0;
        break;
    }
    case BLK_PREFETCHED: pre_count++; break;
    case BLK_USED: break;
    }
    if (c->state == BLK_FREE) {
        unsigned h = block_bucket(c->key, c->blk);
        while (block_hash[h]) h = (h + 1) & (BLK_HASH_SIZE - 1);
        block_hash[h] = (uint16_t)(c - blocks + 1);
    }
    c->state = state;
}
// One free or least recently used slot of the cache (limit: RN_FILECACHE_MB).
static int cache_limit(void) {
    static int limit;               // pk_pump and pk_read call it without blk_mu: every thread computes the same value
    int l = __atomic_load_n(&limit, __ATOMIC_RELAXED);
    if (!l) {
        const char *s = getenv("RN_FILECACHE_MB");
        long mb = s ? strtol(s, NULL, 10) : 0;
        l = mb <= 0 || mb > NBLOCKS / 4 ? NBLOCKS : (mb < 8 ? 8 : (int)mb) * 4;
        __atomic_store_n(&limit, l, __ATOMIC_RELAXED);
    }
    return l;
}
// Eviction order: a free slot, else the least recently used block the guest has read; a prefetched block nobody has read goes
// last (its request is paid for and its reader is coming: evicting it by age fetched 93 MB of part1_level1 twice on the phone,
// 291 blocks, RN_FILELOG "refetch evict-unread"). keep_pre: a helper never evicts one at all (under blk_mu); NULL when every slot is one.
static Block *block_slot(int keep_pre) {
    Block *v = NULL, *pv = NULL;
    for (int i = 0; i < cache_limit(); i++) {
        Block *c = &blocks[i];
        if (c->state == BLK_FREE) return c;
        if (c->state == BLK_PREFETCHED) { if (!keep_pre && (!pv || c->used < pv->used)) pv = c; continue; }
        if (!v || c->used < v->used) v = c;
    }
    if (!v) v = pv;
    if (v && v->state == BLK_PREFETCHED && filelog()) rn_log("refetch evict-unread blk %llu", (unsigned long long)v->blk);
    if (v) block_state(v, BLK_FREE);
    return v;
}
// Blocks the guest has already read from the server (hashed on file and block, under blk_mu; 2^20 bits = 128 KB). The level hint is
// in file order, the guest reads in its own: a helper that brought a block the guest already read and lost to the LRU paid the
// request twice. A hash collision only makes a helper skip a block the guest then fetches itself.
#define SEEN_BITS (1u << 20)
static uint32_t seen_bits[SEEN_BITS / 32];
static unsigned seen_h(uint64_t key, uint64_t blk) { return (unsigned)(((key ^ (blk * 0x9E3779B97F4A7C15ull)) * 0xD6E8FEB86659FD93ull) >> 44); }
static void seen_set(uint64_t key, uint64_t blk) { unsigned h = seen_h(key, blk); seen_bits[h >> 5] |= 1u << (h & 31); }
static int seen_get(uint64_t key, uint64_t blk) { unsigned h = seen_h(key, blk); return seen_bits[h >> 5] >> (h & 31) & 1; }
// The block b of the file (BLOCK bytes, fewer at its end): from the cache, else one request; the least recently used one makes room.
// Read-ahead: a miss on the block after the file's last miss doubles the run fetched in that one request (1, 2, 4 .. RA_MAX
// blocks), as a disk read-ahead does. Over the internet a load is request count x round trip (rea/map/load.md), and a level
// streams its archives mostly in order (2026-11-19: 72 of 175 archive reads to the menu started where the last one ended).
#define RA_MAX 16                  // 4 MB per request at most (1 MB when cache_limit() <= 128 blocks / 32 MB)
static void pre_ahead(const char *real, uint64_t b0, uint64_t size);   // blk_mu held
static Block *block_get(GFile *g, uint64_t b) {
    uint64_t key = path_key(g->real);
    Block *c;
    for (;;) {      // a helper or concurrent guest reader has this block on its way: wait for it without holding the GIL
        c = block_find(key, b);
        if (c) {
            if (c->state == BLK_PREFETCHED) pre_ahead(g->real, b + 1, g->size);   // a stream reached what a helper brought: keep ahead of it
            c->used = ++block_clock; block_state(c, BLK_USED); seen_set(key, b); return c;
        }
        if (!in_flight(key, b)) break;
        pthread_mutex_unlock(&blk_mu);
        gil_release();
        usleep(1000);
        gil_acquire();
        pthread_mutex_lock(&blk_mu);
    }
    int ra_max = cache_limit() <= 32 * 4 ? 4 : RA_MAX;
    static uint64_t last_key, last_blk, run = 1;
    run = key == last_key && b == last_blk + 1 ? (run * 2 > (uint64_t)ra_max ? (uint64_t)ra_max : run * 2) : 1;
    uint64_t at = b * BLOCK, nb = 1;
    while (nb < run && (b + nb) * BLOCK < g->size && !block_find(key, b + nb) && !in_flight(key, b + nb)) nb++;   // a helper's blocks are not asked twice
    uint64_t want = g->size - at < nb * BLOCK ? g->size - at : nb * BLOCK;
    int slot = -1;
    for (int i = 4; i < NINFLIGHT; i++) if (!inflight[i].on) { slot = i; break; }
    static uint8_t *slot4_buf;
    static int slot4_cap;
    uint8_t *buf;
    int own_buf = 0;
    if (slot == 4) {
        if (!slot4_buf || slot4_cap < ra_max) {
            uint8_t *nbuf = realloc(slot4_buf, (size_t)ra_max * BLOCK);
            if (!nbuf) return NULL;
            slot4_buf = nbuf;
            slot4_cap = ra_max;
        }
        buf = slot4_buf;
    } else {
        buf = malloc((size_t)want);
        if (!buf) return NULL;
        own_buf = 1;
    }
    if (slot >= 0) {
        inflight[slot].key = key; inflight[slot].b0 = b; inflight[slot].b1 = b + nb - 1; inflight[slot].on = 1;   // the helpers skip it (desk_after: 233 MB vs 137 MB unique by 70 s)
    }
    char real[512];
    snprintf(real, sizeof real, "%s", g->real);
    pthread_mutex_unlock(&blk_mu);
    int r = timed_read(real, at, buf, (uint32_t)want);
    pthread_mutex_lock(&blk_mu);
    if (slot >= 0) inflight[slot].on = 0;
    if (r <= 0) { if (own_buf) free(buf); return NULL; }
    last_key = key; last_blk = b + nb - 1;
    Block *first = NULL;
    for (uint64_t k = 0; k < nb && k * BLOCK < (uint64_t)r; k++) {
        Block *v = block_find(key, b + k);
        if (!v) {
            v = block_slot(0);
            if (!v->p && !(v->p = malloc(BLOCK))) { if (own_buf) free(buf); return NULL; }
            uint32_t len = (uint64_t)r - k * BLOCK < BLOCK ? (uint32_t)((uint64_t)r - k * BLOCK) : BLOCK;
            memcpy(v->p, buf + k * BLOCK, len);
            v->key = key; v->blk = b + k; v->len = len; v->used = ++block_clock;
            block_state(v, BLK_USED);
        } else {
            v->used = ++block_clock;
            block_state(v, BLK_USED);
        }
        seen_set(key, b + k);
        if (!first) first = v;
    }
    if (own_buf) free(buf);
    if (first) first->used = ++block_clock;     // the block asked for is the newest
    if (first) pre_ahead(real, b + nb, g->size);
    return first;
}

// ---- web: the chosen level's files come ahead of the game (RN_LEVELHINT=<level id>, web/index.html) ----------------------------
// Port of RE-NFSU host/files.c pre_main/pre_spawn (NPRE helper threads on a request queue). /level_hint.tsv has lines
// "level \t path \t offset \t length [\t phone|desktop]". Helpers fetch them in order into blocks[]; the guest's reads then hit.
// Budget: the helpers stop while unread prefetched blocks fill a quarter of the cache (the rest is the guest's working set: at half,
// part1_level1 on the phone re-read 26 MB of blocks it had read and lost), and never evict one (block_slot keep_pre), so
// the guest's use frees room and nothing is evicted before it is read (RE-NFSU 0ab0b2d: the hint must fit the cache).
#define NPRE 4
#define PCHUNK 8                   // blocks per request (2 MB)
#define NPQ 4096
static struct { char real[256]; uint64_t b0, b1; } pq[NPQ];
static unsigned pq_head, pq_tail;  // under blk_mu

static void *pre_main(void *first);
static void pk_pump(int id);
static int pk_start(int slot, const char *level, int armed, int how, int guest);
void rn_threads_live(int d, const char *who);     // host/threads.c (RN_THREADLOG)
// Workers are spawned once per session (at most pre_workers(), so the page's rnPool is never exceeded) and park on pre_cv while
// the queue is empty. A new level (pre_level_ex: boot hint, GM_Init, a save, the page) resets the queue and one worker parses
// its rows from /level_hint.tsv, fetched once and kept in RAM (hint_cache). All under blk_mu but the fetch.
// pre_spec: the page's guess (the menu, a hovered chapter): one worker, yields to the guest, stops at warm_cap; a real
// request for the same level upgrades it in place. pre_done_lv: the last level whose queue emptied (or whose pack runs).
static char pre_lv[64], pre_done_lv[64];
static uint32_t pre_gen;
static int pre_spawned, pre_need_parse, pre_ready, pre_spec, warm_active;
static unsigned pk_kick;           // a level pack started (pk_start1): workers 0 and 1 bring its segments (pk_pump)
static uint64_t pre_warm_bytes;
static pthread_cond_t pre_cv = PTHREAD_COND_INITIALIZER;
static pthread_mutex_t hint_mu = PTHREAD_MUTEX_INITIALIZER;
static char *hint_cache;
static int hint_loaded;
static int pre_start(void *id) {     // blk_mu not held
    pthread_t t;
    pthread_attr_t a;
    pthread_attr_init(&a);
    pthread_attr_setdetachstate(&a, PTHREAD_CREATE_DETACHED);
    pthread_attr_setstacksize(&a, 256 << 10);
    rn_threads_live(1, "prefetch");
    int bad = pthread_create(&t, &a, pre_main, id);
    if (bad) { rn_threads_live(-1, "prefetch"); rn_log("files: could not start a prefetch worker"); }
    pthread_attr_destroy(&a);
    return bad ? -1 : 0;
}
static long pre_workers(void) {
    const char *s = getenv("RN_NPRE");
    long workers = s && *s ? strtol(s, NULL, 10) :
        (flag_on("RN_COMPACT") || (flag_on("RN_LOWMEM") && cache_limit() <= 16 * 4) ? 1 : NPRE);
    if (workers < 1) workers = 1;
    if (workers > NPRE) workers = NPRE;
    return workers;
}
static void pre_spawn_upto(long want) {     // blk_mu not held; ids 0.. in spawn order, never respawned
    pthread_mutex_lock(&blk_mu);
    int base = pre_spawned;
    long add = want - pre_spawned;
    if (add < 0) add = 0;
    pre_spawned += (int)add;
    pthread_mutex_unlock(&blk_mu);
    for (long k = 0; k < add; k++)
        if (pre_start((void *)(intptr_t)(base + k))) { pthread_mutex_lock(&blk_mu); pre_spawned--; pthread_mutex_unlock(&blk_mu); break; }
}
// Streams in play (MP2_Music.ras, MP2_Sounds.ras: 256-512 KB reads every few seconds, mostly in order) missed the cache and each
// miss was a synchronous request on the game thread: 2-17 per minute of fight, 3-12 ms each on the Air's loopback, 36 ms under load
// (lane B 2026-12-09, build/perf/fl/web_play_fl01.log; every such frame ran over 16.7 ms by the read). Source: 12 alternated
// A/B pairs x 60 s on the Air (docs/lessons.md "Stream read-ahead"): frames with a sync read 91 -> 11 on 01_Survival. After a miss, and when a
// stream reaches a block a helper brought, the next PRE_AHEAD blocks go to an idle helper, so the next read hits the cache.
// Only while the helpers have nothing else queued (a level's hint or pack comes first) and unread prefetched blocks stay under
// half the helpers' budget, so read-ahead never crowds out the guest's working set.
#define PRE_AHEAD 2
static void pre_ahead(const char *real, uint64_t b0, uint64_t size) {     // blk_mu held
    uint32_t cap = cache_limit() / 4;
    if (!pre_spawned || pre_spec || pq_head != pq_tail || b0 * BLOCK >= size || strlen(real) >= 256
        || (uint32_t)pre_count + PRE_AHEAD > cap / 2) return;
    uint64_t last = (size - 1) / BLOCK, b1 = b0 + PRE_AHEAD - 1 < last ? b0 + PRE_AHEAD - 1 : last;
    uint64_t key = path_key(real);
    while (b0 <= b1 && (block_find(key, b0) || in_flight(key, b0))) b0++;
    if (b0 > b1) return;
    unsigned k = pq_tail++ % NPQ;
    snprintf(pq[k].real, sizeof pq[k].real, "%s", real);
    pq[k].b0 = b0; pq[k].b1 = b1;
    if (filelog()) rn_log("files: read-ahead %s blk %llu-%llu", real, (unsigned long long)b0, (unsigned long long)b1);
    pthread_cond_broadcast(&pre_cv);
}
static void pre_level_ex(const char *lv, int spec) {
    if (!lv || !*lv) return;
    long workers = pre_workers();
    pthread_mutex_lock(&blk_mu);
    int active = pre_lv[0] && (!pre_ready || pq_head < pq_tail);
    if (active && !strcasecmp(pre_lv, lv)) {     // same level: never reset its queue
        long want = 0;
        if (pre_spec && !spec) { pre_spec = 0; want = workers; pthread_cond_broadcast(&pre_cv); }
        pthread_mutex_unlock(&blk_mu);
        if (want) pre_spawn_upto(want);
        return;
    }
    if (!strcasecmp(pre_done_lv, lv) || (spec && active && !pre_spec)) {   // warmed already; a guess never preempts a real load
        pthread_mutex_unlock(&blk_mu);
        return;
    }
    snprintf(pre_lv, sizeof pre_lv, "%s", lv);
    pre_done_lv[0] = 0;
    pre_spec = spec;
    pre_gen++;
    pq_head = pq_tail = 0;
    pre_warm_bytes = 0;
    pre_ready = 0;
    pre_need_parse = 1;
    pthread_cond_broadcast(&pre_cv);
    pthread_mutex_unlock(&blk_mu);
    pre_spawn_upto(1);              // pre_parse adds the rest for a real level
}
// The page names a level ahead of the game (rn_prefetch_buf, then rn_prefetch_go): "stop", "spec:<level>" (a guess) or
// "<level>". The browser's main thread only stores a flag; the game thread acts on it (files_prefetch_poll, host/coop.c).
// A seqlock: the page writes between rn_prefetch_buf (seq odd) and rn_prefetch_go (seq even, past the last); the game thread
// takes a request once, and only a copy the page did not write over (a go during the copy is taken at the next poll, not lost).
static char pre_req_buf[64];
static unsigned pre_req_seq, pre_req_done;     // seq: written by the page's thread only; done: the game thread's
EMSCRIPTEN_KEEPALIVE char *rn_prefetch_buf(void) {
    unsigned s = __atomic_load_n(&pre_req_seq, __ATOMIC_RELAXED);
    if (!(s & 1)) __atomic_store_n(&pre_req_seq, s + 1, __ATOMIC_RELAXED);
    __atomic_thread_fence(__ATOMIC_RELEASE);
    return pre_req_buf;
}
EMSCRIPTEN_KEEPALIVE void rn_prefetch_go(void) {
    pre_req_buf[sizeof pre_req_buf - 1] = 0;
    unsigned s = __atomic_load_n(&pre_req_seq, __ATOMIC_RELAXED);
    __atomic_store_n(&pre_req_seq, (s | 1) + 1, __ATOMIC_RELEASE);
}
void files_prefetch_poll(void) {
    unsigned s = __atomic_load_n(&pre_req_seq, __ATOMIC_ACQUIRE);
    if ((s & 1) || s == pre_req_done) return;
    char lv[64];
    memcpy(lv, pre_req_buf, sizeof lv);
    __atomic_thread_fence(__ATOMIC_ACQUIRE);
    if (__atomic_load_n(&pre_req_seq, __ATOMIC_RELAXED) != s) return;
    pre_req_done = s;
    lv[sizeof lv - 1] = 0;
    if (!strcmp(lv, "stop")) {
        pthread_mutex_lock(&blk_mu);
        pre_gen++;
        pq_head = pq_tail = 0;
        pre_need_parse = 0;
        pre_lv[0] = 0;
        pthread_mutex_unlock(&blk_mu);
        return;
    }
    // A level with a pack comes as its pack, a guess too: the 1 MB pieces of the hint are other URLs, so what the menu warmed was
    // fetched again by the pack at the join (online, 20 Mbit: JOIN after 12 s in the menu 55 MB, the pack 45).
    int spec = !strncmp(lv, "spec:", 5);
    const char *l = lv + 5 * spec;
    if (spec) {                     // a guess never preempts a real load (pre_level_ex keeps the same rule for the hint)
        pthread_mutex_lock(&blk_mu);
        int busy = pre_lv[0] && !pre_spec && (!pre_ready || pq_head < pq_tail) && strcasecmp(pre_lv, l);
        pthread_mutex_unlock(&blk_mu);
        if (busy) return;
    }
    if (!pk_start(1, l, 0, spec ? 2 : 1, 1)) pre_level_ex(l, spec);   // game thread (coop_poll): it holds the GIL
}
// Warmed gzip pieces (file key, piece index), so each 1 MB piece is asked once across all workers and rows (under blk_mu;
// 0 is empty; cleared when 3/4 full).
static uint64_t warm_tab[2048];
static int warm_n;
static int warm_mark(uint64_t key, uint32_t k) {     // 1: new, this caller fetches it
    uint64_t v = (key ^ ((uint64_t)(k + 1) * 0x9E3779B97F4A7C15ull)) | 1;
    if (warm_n >= 1536) { memset(warm_tab, 0, sizeof warm_tab); warm_n = 0; }
    for (unsigned i = (unsigned)(v ^ (v >> 31)) & 2047;; i = (i + 1) & 2047) {
        if (warm_tab[i] == v) return 0;
        if (!warm_tab[i]) { warm_tab[i] = v; warm_n++; return 1; }
    }
}
static void pre_parse(void) {     // the caller claimed pre_need_parse; blk_mu not held
    pthread_mutex_lock(&blk_mu);
    char lv[64]; snprintf(lv, sizeof lv, "%s", pre_lv);
    uint32_t gen = pre_gen;
    pthread_mutex_unlock(&blk_mu);
    pthread_mutex_lock(&hint_mu);
    if (!hint_loaded) {
        files_load();              // installs Module.rnGet in this worker
        int sz = web_text_fetch("/level_hint.tsv");
        char *t = sz >= 0 ? malloc((size_t)sz + 1) : NULL;
        int n = t ? web_text_copy(t, sz + 1) : -1;
        if (sz >= 0 && !t) web_text_copy(NULL, 0);
        if (n <= 0) { free(t); t = NULL; }
        hint_cache = t; hint_loaded = 1;
    }
    pthread_mutex_unlock(&hint_mu);
    const char *ph = getenv("RN_LOWMEM") ? "phone" : "desktop";
    long workers = pre_workers();
    pthread_mutex_lock(&blk_mu);
    if (gen != pre_gen) { pthread_mutex_unlock(&blk_mu); return; }   // a newer level: it set pre_need_parse again
    uint64_t kb = 0;
    for (char *l = hint_cache; l && *l; ) {
        char id[64], path[256], dev[16] = "", real[300]; double off, len;
        int f = sscanf(l, "%63[^\t]\t%255[^\t]\t%lf\t%lf\t%15[^\t\n]", id, path, &off, &len, dev);
        if (f >= 4 && !strcmp(id, lv) && (f < 5 || !strcmp(dev, ph)) && len > 0) {
            for (char *p = path; *p; p++) if (*p == '\\') *p = '/';
            const char *rel = path + (path[0] == '/');   // tools/level_hint.py writes /game/<path>; cache keys are game/<path>
            if (!strncasecmp(rel, "game/", 5)) rel += 5;
            snprintf(real, sizeof real, "game/%s", rel);
            if (strlen(real) < 256 && !omitted(rel)) {
                uint64_t b0 = (uint64_t)off / BLOCK, b1 = ((uint64_t)off + (uint64_t)len - 1) / BLOCK;
                for (uint64_t b = b0; b <= b1 && pq_tail - pq_head < NPQ; b += PCHUNK) {
                    unsigned k = pq_tail++ % NPQ;
                    snprintf(pq[k].real, 256, "%s", real);
                    pq[k].b0 = b; pq[k].b1 = b + PCHUNK - 1 < b1 ? b + PCHUNK - 1 : b1;
                    kb += (pq[k].b1 - pq[k].b0 + 1) * (BLOCK >> 10);
                }
            }
        }
        l = strchr(l, '\n'); if (l) l++;
    }
    pre_ready = 1;
    long want = pq_tail > pq_head ? (pre_spec ? 1 : workers) : 0;
    rn_log("files: level prefetch %s%s: %u requests, %u KB, budget %u KB, %ld workers",
           lv, pre_spec ? " (ahead)" : "", pq_tail - pq_head, (unsigned)kb, cache_limit() / 4 * (BLOCK >> 10), want);
    pthread_cond_broadcast(&pre_cv);
    pthread_mutex_unlock(&blk_mu);
    pre_spawn_upto(want);
}

static void *pre_main(void *arg) {
    int id = (int)(intptr_t)arg;
    uint8_t *buf = malloc(PCHUNK * BLOCK);
    if (!buf) {
        pthread_mutex_lock(&blk_mu); pre_spawned--; pthread_mutex_unlock(&blk_mu);
        rn_threads_live(-1, "prefetch");
        return NULL;
    }
    files_load();                  // each worker has its own Module.rnUrls
    const uint64_t warm_cap = (flag_on("RN_LOWMEM") || flag_on("RN_COMPACT")) ? (32u << 20) : (96u << 20);
    unsigned kick = 0;
    pthread_mutex_lock(&blk_mu);
    for (;;) {
        if (id < 2 && kick != pk_kick) {   // a level pack replaced the queue: its segments, then back here
            kick = pk_kick;
            pthread_mutex_unlock(&blk_mu);
            pk_pump(id);
            pthread_mutex_lock(&blk_mu);
            continue;
        }
        if (pre_need_parse) {          // a new level: this worker parses it, the old queue is gone
            pre_need_parse = 0;
            pthread_mutex_unlock(&blk_mu);
            pre_parse();
            pthread_mutex_lock(&blk_mu);
            continue;
        }
        if (pq_head == pq_tail && pre_ready && pre_lv[0] && !pre_done_lv[0])
            snprintf(pre_done_lv, sizeof pre_done_lv, "%s", pre_lv);
        if (pq_head == pq_tail || (pre_spec && id > 0)) { pthread_cond_wait(&pre_cv, &blk_mu); continue; }
        if (pre_spec && __atomic_load_n(&guest_reading, __ATOMIC_RELAXED) > 0) {   // a guess yields to the guest's reads
            pthread_mutex_unlock(&blk_mu); usleep(40000); pthread_mutex_lock(&blk_mu); continue;
        }
        unsigned q = pq_head % NPQ;
        if (rn_zwarm(pq[q].real)) {     // no budget: the browser's cache holds it
            if (pre_spec && pre_warm_bytes >= warm_cap) { pthread_cond_wait(&pre_cv, &blk_mu); continue; }   // until a real request
            if (!pre_spec && warm_active >= 1 && __atomic_load_n(&guest_reading, __ATOMIC_RELAXED) > 0) {
                pthread_mutex_unlock(&blk_mu); usleep(10000); pthread_mutex_lock(&blk_mu); continue;   // one warmer while the guest reads
            }
            char real[256]; snprintf(real, sizeof real, "%s", pq[q].real);
            uint64_t b0 = pq[q].b0, b1 = pq[q].b1, key = path_key(real);
            uint32_t gen = pre_gen;
            int spec = pre_spec;
            pq_head++;
            warm_active++;
            pthread_mutex_unlock(&blk_mu);
            uint64_t P = (uint64_t)rn_zpiece();
            if (P < 1) P = 1;
            for (uint64_t k = b0 * BLOCK / P; k <= ((b1 + 1) * BLOCK - 1) / P; k++) {
                pthread_mutex_lock(&blk_mu);
                int mine = gen == pre_gen && warm_mark(key, (uint32_t)k);
                int stale = gen != pre_gen;
                pthread_mutex_unlock(&blk_mu);
                if (stale) break;
                if (!mine) continue;
                int fetched = web_warm_piece(real, (double)k);
                if (fetched) {
                    pthread_mutex_lock(&blk_mu);
                    if (gen == pre_gen) pre_warm_bytes += P;
                    pthread_mutex_unlock(&blk_mu);
                    if (spec) usleep(10000);
                }
            }
            pthread_mutex_lock(&blk_mu);
            warm_active--;
            continue;
        }
        uint32_t cap = cache_limit() / 4;
        if (cap < PCHUNK) cap = PCHUNK;     // a tiny cache: still one chunk at a time, never a wait that cannot end
        if ((uint32_t)pre_count + PCHUNK > cap) {
            if (pre_spec) { pq_head++; continue; }   // menu guess: skip non-z block-cache overflow so later .ldb zwarm entries still warm
            pthread_mutex_unlock(&blk_mu); usleep(20000); pthread_mutex_lock(&blk_mu); continue;
        }
        uint64_t key = path_key(pq[q].real), b0 = pq[q].b0, b1 = pq[q].b1;
#define PRE_HAVE(x) (block_find(key, x) || in_flight(key, x) || seen_get(key, x))   // the guest or another helper got there first
        while (b0 <= b1 && PRE_HAVE(b0)) b0++;
        uint64_t e = b0;
        while (e < b1 && !PRE_HAVE(e + 1)) e++;      // one request covers a run of missing blocks, never blocks it already has
        if (e < b1) pq[q].b0 = e + 1; else pq_head++;    // the rest of the chunk stays queued
        b1 = b0 <= b1 ? e : b1;
        int slot = -1;
        for (int i = 0; i < 4 && b0 <= b1; i++) if (!inflight[i].on) { slot = i; break; }
        if (b0 > b1 || slot < 0) continue;      // nothing to bring, or all four lanes busy (cannot happen with NPRE 4 threads)
        inflight[slot].key = key; inflight[slot].b0 = b0; inflight[slot].b1 = b1; inflight[slot].on = 1;
        char real[256]; snprintf(real, sizeof real, "%s", pq[q].real);
        pthread_mutex_unlock(&blk_mu);
        if (filelog()) rn_log("refetch helper %s blk %llu-%llu", real, (unsigned long long)b0, (unsigned long long)b1);
        int r = web_read(real, (double)(b0 * BLOCK), buf, (int)((b1 - b0 + 1) * BLOCK));   // not timed_read: rn_telem is the guest's
        pthread_mutex_lock(&blk_mu);
        for (uint64_t k = 0; r > 0 && k <= b1 - b0 && k * BLOCK < (uint64_t)r; k++) {
            if (block_find(key, b0 + k)) continue;
            Block *v = block_slot(1);
            if (!v) break;
            if (!v->p && !(v->p = malloc(BLOCK))) break;
            uint32_t len = (uint64_t)r - k * BLOCK < BLOCK ? (uint32_t)((uint64_t)r - k * BLOCK) : BLOCK;
            memcpy(v->p, buf + k * BLOCK, len);
            v->key = key; v->blk = b0 + k; v->len = len; v->used = ++block_clock;
            block_state(v, BLK_PREFETCHED);
        }
        inflight[slot].on = 0;
    }
}

// ---- web: level packs (tools/level_pack.py) ---------------------------------------------------------------------------------
// Entering part1_level1 the engine reads 102 MB (HD) / 58 MB (light) of sparse extents of a few archives; as 256 KB blocks plus
// the hint above that cost 164 / 217 MB in ~520 / 560 requests. A pack is exactly those extents, recorded once per level and
// profile in first-read order, concatenated and cut into segments; each segment is one brotli object the browser decodes
// (Content-Encoding: br, Chrome and Safari; no DecompressionStream). /packs.tsv: "level \t hd|light \t id";
// /packs/<id>/index.tsv: "seg <count> <size>", "file <path>", "e <file> <off> <len>" in stream order; /packs/<id>/<k>.br.
// gf_read serves a byte inside an extent from its segment and every other byte from the block cache. Two prefetch workers (one
// with RN_COMPACT) fetch the segments in order while the unread ones hold at most half the block cache's budget (16 MB on a
// phone); a segment is freed once every extent in it was read and the guest reads PK_LAG segments past it (or the whole pack
// was read); over that budget, as soon as every extent in it was read or the guest reads PK_LAG segments past it (a phone keeps
// its prefetch room: the desktop budget, 80 MB, holds a whole pack). The engine's buffered reads re-read a few KB
// up to 3 segments back (a 4 KB read, then a large one starting inside it); freeing a segment the moment its extents were
// read sent each such re-read out as a 1 MB piece: 18 pieces (7.5 MB) at boot and 22 (13 MB) entering part1_level1,
// online 20 Mbit (tools/level_pack.py logs replayed against the packs predict all 40 of the invite link's pieces).
#define PK_LAG 4
typedef struct { uint64_t key, off, pos; uint32_t len; uint8_t done; } PkExt;
enum PkState { PK_NONE, PK_FLIGHT, PK_HERE, PK_GONE };
typedef struct { uint8_t *p; uint32_t len; int refs; enum PkState state; } PkSeg;
static pthread_mutex_t pk_mu = PTHREAD_MUTEX_INITIALIZER;
// One pack generation's arrays. refs: 1 while it is the pack's, +1 per thread that dropped pk_mu with them in hand (pk_get's
// request, a pk_read): a lobby hover, another hover, then the JOIN start three packs while a worker is still inside pk_fetch.
typedef struct { int refs; PkExt *e; int *by; PkSeg *s; } PkData;
static void pk_unref(PkData *d) {     // under pk_mu
    if (d && --d->refs == 0) { free(d->e); free(d->by); free(d->s); free(d); }
}
typedef struct {
    volatile int on;
    int slot;                      // 0 the boot pack (engine start to the first GM_Init), 1 the level pack
    unsigned gen;
    char id[80], level[64];
    PkData *d;                     // e, by and s belong to it (NULL between packs)
    PkExt *e; int ne; int *by;     // by: extent indexes sorted by (key, off)
    PkSeg *s; int ns; uint32_t seg; int next, top;
    int armed;                     // the engine named the level (GM_Init, a save); before, a boot read never takes from it
    int handed;                    // the page fetched every segment before the engine started (web/opfs.js): no request of ours
    int page, spec;                // the page asked for it past the boot (the menu, a JOIN, a WELCOME, a follow); spec: as a guess
    uint64_t held, peak, hit_b, miss_b, gone_b; unsigned hit, miss, gone;   // gone: in the pack, but its segment was let go
} Pack;
static Pack packs[2] = { { .slot = 0 }, { .slot = 1 } };
// web/opfs.js fetched the boot pack while the engine downloaded and hands its segments over as blob: URLs (manifest "packs").
EM_JS(int, pk_handed, (const char *url), {
    var p = Module.rnFiles && Module.rnFiles.packs;
    return p && p[UTF8ToString(url >>> 0)] ? 1 : 0;
});
EM_JS(int, pk_fetch, (const char *url, uint8_t *dst, int cap), {
    var u = UTF8ToString(url >>> 0), p = Module.rnFiles && Module.rnFiles.packs;
    if (p && p[u]) u = p[u];
    dst >>>= 0;
    for (var t = 0; t < 4; t++) {
        var got = Module.rnGet(u, null, 0, HEAPU8.subarray(dst, dst + cap), 1);
        if (got >= 0) return got;
        err('files: ' + u + ': HTTP ' + Module.rnGetSt + ', ' + got + ', try ' + (t + 1));
        try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300 << t); } catch (e) {}
    }
    return -1;
});
// guest: the caller holds the GIL (the game thread): a sync request of up to 15 s must not stop audio and the timers.
static char *pk_text(const char *url, int guest) {
    if (guest) gil_release();
    int sz = web_text_fetch(url);
    char *t = sz >= 0 ? malloc((size_t)sz + 1) : NULL;
    if (t) web_text_copy(t, sz + 1);
    else if (sz >= 0) web_text_copy(NULL, 0);
    if (guest) gil_acquire();
    return t;
}
static PkExt *pk_cmp_e;
static int pk_cmp(const void *a, const void *b) {
    const PkExt *x = &pk_cmp_e[*(const int *)a], *y = &pk_cmp_e[*(const int *)b];
    return x->key != y->key ? (x->key < y->key ? -1 : 1) : x->off < y->off ? -1 : x->off > y->off;
}
static void pk_report(Pack *P, const char *why) {     // under pk_mu
    if (P->id[0]) rn_log("files: pack %s %s: %u reads %.1f MB from the pack, %u reads %.1f MB not in it, %u reads %.1f MB let go, peak %.1f MB held",
                         P->level, why, P->hit, P->hit_b / 1048576.0, P->miss, P->miss_b / 1048576.0, P->gone, P->gone_b / 1048576.0, P->peak / 1048576.0);
}
static void pk_free_seg(Pack *P, PkSeg *s) {           // under pk_mu
    if (s->state == PK_HERE) { free(s->p); s->p = NULL; P->held -= s->len; }
    s->state = PK_GONE;
}
static int pk_unread(Pack *P) {     // under pk_mu: an extent of it is still to be read
    for (int k = 0; k < P->ns; k++) if (P->s[k].state != PK_GONE && P->s[k].refs > 0) return 1;
    return 0;
}
// The level about to load has a pack: start it (1), else 0; -1: a guess (how 2) that left a real load's pack alone. how: 0 the
// engine, 1 the page, 2 the page's guess. Runs on the thread that names the level; two small requests (guest: it holds the GIL).
static void pk_drop(Pack *P, const char *why) {     // under pk_mu: the pack lets its generation go
    pk_report(P, why);
    for (int k = 0; k < P->ns; k++) pk_free_seg(P, &P->s[k]);
    pk_unref(P->d);
    P->d = NULL; P->e = NULL; P->by = NULL; P->s = NULL; P->ne = P->ns = 0;
    P->on = 0; P->gen++; P->id[0] = 0;
}
static int pk_start1(int slot, const char *level, int armed, int how, int guest) {
    Pack *P = &packs[slot];
    files_load();                  // pk_fetch asks Module.rnFiles for the page's copy of a segment
    const char *prof = getenv("RN_NOHD") ? "light" : "hd";
    static char *map;
    static int map_done;
    if (!map_done) { map_done = 1; map = pk_text("/packs.tsv", guest); }
    char id[80] = "";
    for (char *l = map; l && *l; ) {
        char lv[64], pf[16], x[80];
        if (sscanf(l, "%63[^\t]\t%15[^\t]\t%79[^\t\n]", lv, pf, x) == 3 && !strcasecmp(lv, level) && !strcmp(pf, prof)) { snprintf(id, sizeof id, "%s", x); break; }
        l = strchr(l, '\n'); if (l) l++;
    }
    pthread_mutex_lock(&pk_mu);
    int whole = 1;                  // asked again (boot hint, then GM_Init): keep it unless a segment was already let go
    for (int k = 0; k < P->ns && whole; k++) whole = P->s[k].state != PK_GONE;
    if (id[0] && !strcmp(id, P->id) && P->on && (whole || !P->armed)) {   // a real request upgrades a guess in place
        if (armed) P->armed = 1;
        if (how != 2) P->spec = 0;
        pthread_mutex_unlock(&pk_mu);
        return 1;
    }
    if (how == 2 && P->on && !P->spec && pk_unread(P)) { pthread_mutex_unlock(&pk_mu); return -1; }   // a guess never preempts a real load
    pk_drop(P, "replaced");
    pthread_mutex_unlock(&pk_mu);
    if (!id[0]) return 0;
    char url[160];
    snprintf(url, sizeof url, "/packs/%s/index.tsv", id);
    int handed = pk_handed(url);
    char *t = pk_text(url, guest);
    if (!t) return 0;
    int ns = 0, ne = 0, nf = 0, cap = 0, fcap = 0, bad = 0;
    uint32_t seg = 0;
    uint64_t *keys = NULL, pos = 0;
    PkExt *e = NULL;
    for (char *l = t; *l; ) {
        char path[300]; unsigned long long a, b; int f;
        if (sscanf(l, "seg %d %u", &ns, &seg) == 2) {}
        else if (sscanf(l, "file %299[^\n]", path) == 1) {
            if (nf == fcap) {
                uint64_t *n = realloc(keys, sizeof *keys * (fcap ? fcap * 2 : 64));
                if (!n) { bad++; break; }
                keys = n; fcap = fcap ? fcap * 2 : 64;
            }
            keys[nf++] = path_key(path);
        } else if (sscanf(l, "e %d %llu %llu", &f, &a, &b) != 3 || f < 0 || f >= nf || b == 0) bad++;   // every extent counts, or the stream positions shift
        else {
            if (ne == cap) {
                PkExt *n = realloc(e, sizeof *e * (cap ? cap * 2 : 4096));
                if (!n) { bad++; break; }
                e = n; cap = cap ? cap * 2 : 4096;
            }
            e[ne++] = (PkExt){ keys[f], a, pos, (uint32_t)b, 0 };
            pos += b;
        }
        l = strchr(l, '\n'); if (!l) break; l++;
    }
    free(t); free(keys);
    if (bad || !ne || !ns || !seg || (uint64_t)ns * seg < pos || (uint64_t)(ns - 1) * seg >= pos) { free(e); rn_log("files: pack %s: bad index (%d lines)", id, bad); return 0; }
    int *by = malloc(sizeof *by * ne);
    PkSeg *s = calloc((size_t)ns, sizeof *s);
    PkData *d = malloc(sizeof *d);
    if (!by || !s || !d) { free(e); free(by); free(s); free(d); rn_log("files: pack %s: out of memory", id); return 0; }
    *d = (PkData){ 1, e, by, s };
    for (int k = 0; k < ne; k++) by[k] = k;
    pk_cmp_e = e; qsort(by, ne, sizeof *by, pk_cmp);
    for (int k = 0; k < ns; k++) s[k].len = (uint32_t)((uint64_t)(k + 1) * seg <= pos ? seg : pos - (uint64_t)k * seg);
    for (int k = 0; k < ne; k++) for (uint64_t j = e[k].pos / seg; j <= (e[k].pos + e[k].len - 1) / seg; j++) s[j].refs++;
    pthread_mutex_lock(&pk_mu);
    if (P->d) pk_drop(P, "replaced");   // another thread's start installed its pack meanwhile: the later one wins
    else P->gen++;                      // a reader that saw no pack keeps nothing of this one
    P->d = d;
    snprintf(P->id, sizeof P->id, "%s", id); snprintf(P->level, sizeof P->level, "%s", level);
    P->e = e; P->ne = ne; P->by = by; P->s = s; P->ns = ns; P->seg = seg; P->next = 0; P->top = 0; P->armed = armed; P->handed = handed;
    P->page = how > 0; P->spec = how == 2;
    P->held = P->peak = P->hit_b = P->miss_b = P->gone_b = 0; P->hit = P->miss = P->gone = 0;
    P->on = 1;
    pthread_mutex_unlock(&pk_mu);
    rn_log("files: pack %s %s: %d extents, %.1f MB in %d segments%s", level, prof, ne, pos / 1048576.0, ns, handed ? ", from the page" : "");
    // The boot pack's segments come when the guest reads them (from the page's copy). The level pack's come on the prefetch
    // workers (its queue is dropped, pk_start): two threads of its own went past the page's rnPool once workers were up
    // (co-op in-place join after the menu's guess, "threads: pool exceeded, worker 9 past rnPool 8", 2026-12-08).
    if (slot) {
        long w = pre_workers();
        pre_spawn_upto(w < 2 ? w : 2);
        pthread_mutex_lock(&blk_mu);
        pk_kick++;
        pthread_cond_broadcast(&pre_cv);
        pthread_mutex_unlock(&blk_mu);
    }
    return 1;
}
// Segment k into memory (under pk_mu, which it may drop): the caller's thread brings it when no helper is on it. NULL: gone.
static PkSeg *pk_get(Pack *P, int k, unsigned gen, int guest) {
    for (;;) {
        if (P->gen != gen) return NULL;
        PkSeg *s = &P->s[k];
        if (s->state == PK_HERE) return s;
        if (s->state == PK_GONE) return NULL;
        PkData *d = P->d;
        if (s->state == PK_FLIGHT) {
            d->refs++;
            pthread_mutex_unlock(&pk_mu);
            if (guest) gil_release();
            usleep(1000);
            if (guest) gil_acquire();
            pthread_mutex_lock(&pk_mu);
            pk_unref(d);
            continue;
        }
        s->state = PK_FLIGHT;
        P->held += s->len; if (P->held > P->peak) P->peak = P->held;
        uint32_t len = s->len;
        uint8_t *p = malloc(len);
        char url[160]; snprintf(url, sizeof url, "/packs/%s/%d.br", P->id, k);
        d->refs++;
        pthread_mutex_unlock(&pk_mu);
        if (guest) gil_release();
        int r = p ? pk_fetch(url, p, (int)len) : -1;
        if (guest) gil_acquire();
        pthread_mutex_lock(&pk_mu);
        pk_unref(d);
        if (P->gen != gen) { free(p); return NULL; }
        if (r != (int)len) { free(p); P->held -= len; s->state = PK_GONE; rn_log("files: pack segment %s: %d of %u B", url, r, len); return NULL; }
        s->p = p; s->state = PK_HERE;
    }
}
static void pk_pump(int id) {       // on prefetch worker id (pre_main), until the level pack is fetched or replaced
    Pack *P = &packs[1];
    uint64_t budget = (uint64_t)cache_limit() / 2 * BLOCK;
    pthread_mutex_lock(&pk_mu);
    unsigned gen = P->gen;
    while (P->on && P->gen == gen) {
        while (P->next < P->ns && P->s[P->next].state != PK_NONE) P->next++;
        if (P->next >= P->ns) break;
        // Before the engine names the level (the boot hint), only while the boot pack comes from the page's memory, never ahead
        // of it on the line: on the 20 Mbit line the level pack's 45 MB queued ahead of the boot's own reads (level start
        // 49.6 s vs 27.0 s, public package, part1_level1 desktop).
        // And at most 16 MB ahead of its level: on desktop the whole 45 MB queued ahead of the boot's last reads (menu 33.3 s vs 24.8).
        // The page asks past the boot (in the menu, at a JOIN): nothing of the boot's left to race, the whole pack may come.
        uint64_t cap = P->armed || P->page ? budget : budget < (16u << 20) ? budget : (16u << 20);
        // A guess on one worker, as the hint's guess: a wrong one (the live lobby list named another room's level) is replaced at
        // the JOIN with one segment in flight, not two (sync requests run to the end: 8 MB ahead of the right pack's index, F1 31.6 s).
        int wait = (!P->armed && !P->page && packs[0].on && !packs[0].handed) || (id > 0 && P->spec);
        if (wait || (P->held && P->held + P->s[P->next].len > cap)) { pthread_mutex_unlock(&pk_mu); usleep(20000); pthread_mutex_lock(&pk_mu); continue; }
        pk_get(P, P->next, gen, 0);
    }
    pthread_mutex_unlock(&pk_mu);
}
// The read at of the file key: bytes copied out of the pack (0 = not in it; *end = where the pack's next extent of the file starts).
static uint32_t pk_read(Pack *P, uint64_t key, uint64_t at, uint8_t *dst, uint32_t want, uint64_t *end) {
    pthread_mutex_lock(&pk_mu);
    PkData *d = P->d;
    PkExt *e = P->e;
    unsigned gen = P->gen;
    if (!P->armed || !d) { pthread_mutex_unlock(&pk_mu); return 0; }
    d->refs++;                              // x stays valid memory while pk_get drops pk_mu
    int lo = 0, hi = P->ne - 1, i = -1;
    while (lo <= hi) {                      // last extent at or before (key, at)
        int m = (lo + hi) / 2; PkExt *x = &e[P->by[m]];
        if (x->key < key || (x->key == key && x->off <= at)) { i = m; lo = m + 1; } else hi = m - 1;
    }
    PkExt *x = i >= 0 && e[P->by[i]].key == key ? &e[P->by[i]] : NULL;
    if (!x || at >= x->off + x->len) {
        int j = i + 1;
        if (j < P->ne && e[P->by[j]].key == key && e[P->by[j]].off < *end) *end = e[P->by[j]].off;
        uint64_t n = *end - at < want ? *end - at : want;
        if (P->on && P->gen == gen) { P->miss++; P->miss_b += n; }
        pk_unref(d);
        pthread_mutex_unlock(&pk_mu);
        return 0;
    }
    uint32_t n = x->off + x->len - at < want ? (uint32_t)(x->off + x->len - at) : want, got = 0;
    uint64_t p = x->pos + (at - x->off);
    while (got < n) {
        int k = (int)((p + got) / P->seg);
        PkSeg *s = pk_get(P, k, gen, 1);
        if (!s) { if (P->gen == gen) { P->gone++; P->gone_b += n - got; } break; }
        uint32_t o = (uint32_t)(p + got - (uint64_t)k * P->seg), m = s->len - o < n - got ? s->len - o : n - got;
        memcpy(dst + got, s->p + o, m);
        got += m;
        if (k > P->top) {
            P->top = k;
            // Only over the budget: the read order differs from the recording's (a chapter pick through web/ffwd.js read
            // segment 19 early), and freeing everything PK_LAG behind sent 17.6 MB of the pack back to the server as pieces.
            int over = P->held > (uint64_t)cache_limit() / 2 * BLOCK;
            for (int j = 0; j < k - PK_LAG; j++) if (P->s[j].state == PK_HERE && (over || P->s[j].refs <= 0)) pk_free_seg(P, &P->s[j]);
        }
    }
    if (P->gen == gen && got) {
        P->hit++; P->hit_b += got;
        if (at + got == x->off + x->len && !x->done) {
            x->done = 1;
            for (uint64_t j = x->pos / P->seg; j <= (x->pos + x->len - 1) / P->seg; j++)
                if (--P->s[j].refs <= 0 && P->s[j].state == PK_HERE && ((int)j < P->top - PK_LAG || P->held > (uint64_t)cache_limit() / 2 * BLOCK))
                    pk_free_seg(P, &P->s[j]);
            int left = 0;
            for (int j = 0; j < P->ns && !left; j++) left = P->s[j].state != PK_GONE && P->s[j].refs > 0;
            if (!left) {
                pk_report(P, "read");
                for (int j = 0; j < P->ns; j++) if (P->s[j].state == PK_HERE) pk_free_seg(P, &P->s[j]);
            }
        }
        if (filelog() && P->hit % 200 == 0) pk_report(P, "so far");
    }
    pk_unref(d);
    pthread_mutex_unlock(&pk_mu);
    return got;
}
// A level's pack replaces its hint: the prefetch workers drop the queue and never race the pack for the same bytes.
static int pk_start(int slot, const char *level, int armed, int how, int guest) {
    int r = pk_start1(slot, level, armed, how, guest);
    if (r != 1) return r;
    if (slot == 1) {
        pthread_mutex_lock(&blk_mu);
        pq_head = pq_tail = 0;
        pre_need_parse = 0;
        pre_gen++;
        pre_lv[0] = 0;
        snprintf(pre_done_lv, sizeof pre_done_lv, "%s", level);
        pthread_mutex_unlock(&blk_mu);
    }
    return 1;
}
static void level_prefetch_start(void) {
    pk_start(0, "boot", 1, 0, 0);     // the boot pack, then the level's (before threads_init: no GIL yet)
    const char *e = getenv("RN_LEVELHINT");
    if (!e || !*e) return;
    if (pk_start(1, e, 0, 0, 0)) return;   // a pack replaces the hint
    pre_level_ex(e, 0);
}
#else
void files_prefetch_poll(void) {}
#endif
// GM_Init names the next level (host/gamestate.c: [GM+0xb4] == 1, name at [GM+0xe0], handlers 0x4555f0 / 0x455890): its pack
// starts now, for every way into a level that goes through GM_Init (New Game, a chapter, the next level, the co-op follow).
void files_level_next(const char *level) {
#ifdef __EMSCRIPTEN__
    if (!pk_start(1, level, 1, 0, 1)) pre_level_ex(level, 0);   // Present (gamestate_frame): GIL held
#else
    (void)level;
#endif
}
// A save is about to load ([GM+0xb4] == 2: slot [GM+0xb8], or slot -1 and the path at [GM+0xbc], executor 0x451960 -> 0x40fff0):
// the level is the name in its chunk 0x10 (rea/map/files.md), "part<n>_level<n>[b]", the first such string in the file (chunk 1
// before it holds the description and a TGA thumbnail). The page's own copy of the save answers (save_bytes), so this is one
// scan of ~300 KB on the game thread, then the pack's two small requests.
void files_level_from_save(int slot, const char *path) {
#ifdef __EMSCRIPTEN__
    char name[64];
    const char *b = path && *path ? strrchr(path, '\\') : NULL;
    if (path && *path) snprintf(name, sizeof name, "%s", b ? b + 1 : path);
    else snprintf(name, sizeof name, "savegame%03d.mps", slot);           /* 0x868318 "%s\\savegame%03i.mps" */
    save_index();
    snap_apply_pending();
    size_t nl = strlen(name);
    for (int k = 0; k < nsaves; k++) {
        size_t rl = strlen(saves[k].rel);
        if (saves[k].dir || rl < nl || strcasecmp(saves[k].rel + rl - nl, name) || (rl > nl && saves[k].rel[rl - nl - 1] != '/')) continue;
        if (save_bytes(&saves[k])) return;
        const uint8_t *d = saves[k].data;
        for (uint64_t i = 0; i + 12 < saves[k].size; i++) {
            if (memcmp(d + i, "part", 4) || !isdigit(d[i + 4]) || memcmp(d + i + 5, "_level", 6) || !isdigit(d[i + 11])) continue;
            char lv[32]; int n = 0;
            while (n < 31 && i + n < saves[k].size && (isalnum(d[i + n]) || d[i + n] == '_')) { lv[n] = (char)d[i + n]; n++; }
            lv[n] = 0;
            rn_log("files: save %s holds %s", name, lv);
            if (!pk_start(1, lv, 1, 0, 1)) pre_level_ex(lv, 0);
            return;
        }
        return;
    }
#else
    (void)slot; (void)path;
#endif
}
uint64_t rn_level_read_us;     // the last read of a level archive (host/input.c anchors L+ keys to the end of a load)
int64_t gf_read(int id, uint64_t off, uint8_t *dst, uint32_t n) {
#ifdef __EMSCRIPTEN__
    // Cached archive reads also separate long stretches of level initialization.
    d3d_load_checkpoint();
#endif
    GFile *g = &files[id];
    if (filelog()) { static int k; if (k++ < 40000) rn_log("fread %s off %llu n %u", g->real, (unsigned long long)off, n); }
    // Level archives: always log the first reads past the header (where a level database entry is opened).
    if (off >= 0x2c && strstr(g->real, "Levels_")) rn_level_read_us = now_us();
    if (off >= 0x2c && strstr(g->real, "Levels_")) { static int lv; if (lv++ < 400) rn_log("files: level read %s off %llu n %u at %.1f s", g->real, (unsigned long long)off, n, (double)now_us() / 1e6); }
    if (off >= g->size) return 0;
    if (n > g->size - off) n = (uint32_t)(g->size - off);
    if (g->literal) { memcpy(dst, g->literal + off, n); return n; }
    if (g->save || g->snap) { memcpy(dst, g->data + off, n); return n; }
#ifdef __EMSCRIPTEN__
    char real[512];
    snprintf(real, sizeof real, "%s", g->real);
    uint32_t done = 0;
    while (done < n) {
        uint64_t at = off + done;
        uint32_t want = n - done;
        if (packs[0].on || packs[1].on) {   // the packs first; a byte they lack comes below, up to their next extent
            uint64_t end = UINT64_MAX, key = path_key(real);
            uint32_t got = 0;
            for (int k = 0; k < 2 && !got; k++) if (packs[k].on) got = pk_read(&packs[k], key, at, dst + done, want, &end);
            if (got) { done += got; continue; }
            if (end - at < want) want = (uint32_t)(end - at);
        }
        if (want >= BLOCK) {        // large reads go straight to the destination, up to the first block a helper brought or is bringing
            uint64_t key = path_key(real), b = at / BLOCK, e = (at + want - 1) / BLOCK, k = b;
            pthread_mutex_lock(&blk_mu);
            while (k <= e && !block_find(key, k) && !in_flight(key, k)) k++;
            pthread_mutex_unlock(&blk_mu);
            if (k == b) goto cached;    // without this the prefetched level came twice (desk_after2: Part1_Level1.ldb 101 MB for 51)
            if (k <= e) want = (uint32_t)(k * BLOCK - at);
            if (filelog()) rn_log("refetch direct %s at %llu want %u", real, (unsigned long long)at, want);
            pthread_mutex_lock(&blk_mu);
            for (uint64_t x = b; x <= (at + want - 1) / BLOCK; x++) seen_set(key, x);
            pthread_mutex_unlock(&blk_mu);
            int r = timed_read(real, at, dst + done, want);
            if (r <= 0) return -1;
            done += (uint32_t)r;
            continue;
        }
    cached:
        pthread_mutex_lock(&blk_mu);      // the copy out of the block is under the lock too: a helper may evict it
        Block *b = block_get(g, at / BLOCK);
        if (!b) { pthread_mutex_unlock(&blk_mu); return -1; }
        uint32_t o = (uint32_t)(at - b->blk * BLOCK);
        if (o >= b->len) { pthread_mutex_unlock(&blk_mu); return done ? (int64_t)done : -1; }     // the server gave less than the file's size
        uint32_t k = b->len - o;
        if (k > want) k = want;
        memcpy(dst + done, b->p + o, k);
        pthread_mutex_unlock(&blk_mu);
        done += k;
    }
    return done;
#else
    if (fseeko(g->f, (off_t)off, SEEK_SET)) return -1;
    int64_t got = (int64_t)fread(dst, 1, n, g->f);
    // The OWNER's archives have 64 KB-aligned all-zero blocks (census/ras/zero_runs.json): flag every read that
    // returns only zeros from a .ras, so a later trap can be told apart from a port bug (blocked-by-data).
    if (got >= 64 && strlen(g->real) > 4 && !strcasecmp(g->real + strlen(g->real) - 4, ".ras")) {
        int64_t k = 0;
        while (k < got && !dst[k]) k++;
        if (k == got) { static int z; if (z++ < 200) rn_log("files: ZERO READ %s off %llu n %lld (damaged archive data)", g->real, (unsigned long long)off, (long long)got); }
    }
    return got;
#endif
}

// ---- writes: only inside the save folder; the game folder is read-only ------------------------

static int save_rel(const char *gpath, char *rel, size_t n) { return game_rel(gpath, rel, n); }

static int put_whole(const char *rel, const char *real, const uint8_t *p, uint64_t n) {
#ifdef __EMSCRIPTEN__
    (void)real;
    SaveEnt *e = save_add(rel, 0);
    uint8_t *d = e ? malloc(n ? n : 1) : NULL;
    if (!d || e->dir) { free(d); return -1; }
    if (n) memcpy(d, p, n);
    free(e->data);
    e->data = d;
    e->size = n;
    save_send(e->rel, p, n, 0, 0);
    return 0;
#else
    (void)rel;
    FILE *f = fopen(real, "wb");
    if (!f) return -1;
    size_t w = n ? fwrite(p, 1, n, f) : 0;
    return fclose(f) || w != n ? -1 : 0;
#endif
}

// The real path (native) of a save path that may not exist yet: its parent must be a directory.
static int save_target(const char *gpath, char *rel, char *real, size_t n) {
    if (save_rel(gpath, rel, 512) != 1) return -2;
    char parent[600];
    snprintf(parent, sizeof parent, "%s", gpath);
    char *s = strrchr(parent, '\\');
    if (!s) s = strrchr(parent, '/');
    if (!s) return -2;
    *s = 0;
    char preal[512];
    uint64_t sz;
    if (lookup(parent, preal, sizeof preal, &sz) != 1) return -3;
#ifdef __EMSCRIPTEN__
    snprintf(real, n, "save/%s", rel);
#else
    snprintf(real, n, "%s/%s", preal, s + 1);
#endif
    return 0;
}

int gf_create(const char *gpath, int disp, int *existed) {
    char rel[512], real[512];
    uint64_t size = 0;
    int r = lookup(gpath, real, sizeof real, &size), save = save_rel(gpath, rel, sizeof rel);
    if (r == -2 || save != 1) return r == -2 ? -2 : -5;     // outside, or the read-only game folder
    if (r == 1) return -3;
    *existed = r == 0;
    if (r == 0 && disp == 1) return -4;                       // CREATE_NEW
    if (r != 0 && (disp == 3 || disp == 5)) return -1;        // OPEN_EXISTING, TRUNCATE_EXISTING
    if (r != 0) {
        int t = save_target(gpath, rel, real, sizeof real);
        if (t) return t == -3 ? -6 : t;                       // -6: the folder does not exist
    }
    int k = 0;
    while (k < MAXF && files[k].used) k++;
    if (k == MAXF) return -1;
    GFile *g = &files[k];
    memset(g, 0, sizeof *g);
    g->used = g->refs = g->save = 1;
    snprintf(g->real, sizeof g->real, "%s", real);
    g->cap = size > 4096 ? size : 4096;
    if (!(g->data = calloc(1, g->cap))) { g->used = g->refs = g->save = g->cap = 0; return -1; }
    if (r == 0 && disp != 2 && disp != 5) {                   // keep the contents
#ifdef __EMSCRIPTEN__
        SaveEnt *e = save_get(real + 5);
        if (!e || save_bytes(e)) { gf_close(k); return -1; }
        memcpy(g->data, e->data, size);
#else
        FILE *f = fopen(real, "rb");
        if (!f || fread(g->data, 1, size, f) != size) { if (f) fclose(f); free(g->data); g->data = NULL; g->used = g->refs = 0; return -1; }
        fclose(f);
#endif
        g->size = size;
    } else g->dirty = 1;                                      // created or truncated: exists from now on
    // A file that existed keeps its old bytes on the server until the game closes the new one: a save is never half-empty.
    if (g->dirty && r != 0) gf_flush(k);
    snprintf(last_open, sizeof last_open, "%s", gpath);
    return k;
}

int gf_is_save(int id) { return files[id].save; }

int64_t gf_write(int id, uint64_t off, const uint8_t *src, uint32_t n) {
    GFile *g = &files[id];
    if (!g->save) return -1;
    // A save is small; guard off and n separately so off+n cannot wrap uint64_t around g->cap or loop cap*=2 to 0.
    if (off > (1ull << 31) || n > (1ull << 31) - off) return -1;
    if (off + n > g->cap) {
        uint64_t cap = g->cap ? g->cap : 4096;
        while (off + n > cap) cap *= 2;
        uint8_t *d = realloc(g->data, cap);
        if (!d) return -1;                                    // the old buffer stays valid and owned by g
        g->data = d;
        memset(g->data + g->cap, 0, cap - g->cap);
        g->cap = cap;
    }
    memcpy(g->data + off, src, n);
    if (off + n > g->size) g->size = off + n;
    g->dirty = 1;
    return n;
}

int gf_truncate(int id, uint64_t size) {
    GFile *g = &files[id];
    if (!g->save) return -1;
    if (size > g->size) { uint8_t z = 0; if (gf_write(id, size - 1, &z, 1) < 0) return -1; }
    else if (g->data && size < g->size) memset(g->data + size, 0, g->size - size);
    g->size = size;
    g->dirty = 1;
    return 0;
}

int gf_flush(int id) {
    GFile *g = &files[id];
    if (!g->save || !g->dirty) return 0;
    char rel[512];
    snprintf(rel, sizeof rel, "%s", g->real + (strncmp(g->real, "save/", 5) ? 0 : 5));
    uint64_t t0 = now_us();
    if (put_whole(rel, g->real, g->data, g->size)) return -1;
    rn_telem.save_ms += (double)(now_us() - t0) / 1000;     // web/telemetry.js: save windows
    rn_telem.saves++;
    rn_telem.save_kb += (uint32_t)(g->size >> 10);
    g->dirty = 0;
    return 0;
}

// 0 made, 1 already there, -1 the parent is missing, -2 outside the save folder.
// CopyFileA / MoveFileA (the quicksave backup copies slot 1 to slot 2: exe 0x410486). dst must be in the save folder.
// 0 done, -1 source missing or unreadable, -2 dst outside the save folder or an I/O error; fail_if_exists = 1 gives -3.
int gf_copy(const char *src, const char *dst, int fail_if_exists, int move) {
    int in = gf_open(src);
    if (in < 0) return -1;
    uint64_t n = gf_size(in);
    uint8_t *buf = malloc(n ? n : 1);
    if (!buf) { gf_close(in); return -2; }
    int64_t got = n ? gf_read(in, 0, buf, (uint32_t)n) : 0;
    gf_close(in);
    int existed = 0, out = got == (int64_t)n ? gf_create(dst, fail_if_exists ? 1 : 2, &existed) : -1, r = 0;
    if (out < 0) r = out == -4 ? -3 : -2;
    else {
        if (n && gf_write(out, 0, buf, (uint32_t)n) != (int64_t)n) r = -2;
        gf_close(out);
    }
    free(buf);
    if (!r && move) gf_delete(src);
    return r;
}
int gf_mkdir(const char *gpath) {
    char rel[512], real[512];
    int r = gf_stat(gpath);
    if (r == 1) return 1;
    if (r == 0) return 1;
    int t = save_target(gpath, rel, real, sizeof real);
    if (t) return t == -3 ? -1 : -2;
#ifdef __EMSCRIPTEN__
    SaveEnt *se = save_add(rel, 1);
    if (!se) return -2;
    save_send(se->rel, NULL, 0, 1, 0);
    return 0;
#else
    return mkdir(real, 0755) ? -1 : 0;
#endif
}

// 0 deleted, -1 missing, -2 outside the save folder.
int gf_delete(const char *gpath) {
    char rel[512], real[512];
    uint64_t size;
    if (save_rel(gpath, rel, sizeof rel) != 1) return -2;
    if (lookup(gpath, real, sizeof real, &size) != 0) return -1;
#ifdef __EMSCRIPTEN__
    SaveEnt *e = save_get(real + 5);
    if (!e) return -1;
    save_send(e->rel, NULL, 0, 0, 1);
    free(e->data);
    *e = saves[--nsaves];
    return 0;
#else
    return unlink(real) ? -1 : 0;
#endif
}

static int wild(const char *p, const char *s) {
    for (; *p; p++, s++) {
        if (*p == '*') { for (; ; s++) { if (wild(p + 1, s)) return 1; if (!*s) return 0; } }
        if (!*s || (*p != '?' && tolower((unsigned char)*p) != tolower((unsigned char)*s))) return 0;
    }
    return !*s;
}

// SetCurrentDirectoryA: 0, -1 not a directory, -2 outside both folders.
int gf_set_cwd(const char *gpath) {
    char real[512], abs[512];
    uint64_t sz;
    int r = lookup(gpath, real, sizeof real, &sz);
    if (r == -2) return -2;
    if (r != 1) return -1;
    absolute(gpath, abs, sizeof abs);
    snprintf(cwd, sizeof cwd, "%s", abs);
    return 0;
}
// GetCurrentDirectoryA: the current directory with '\' separators.
void gf_get_cwd(char *out, size_t n) {
    snprintf(out, n, "%s", cwd);
    for (char *q = out; *q; q++) if (*q == '/') *q = '\\';
}

// Entry k (0 = first) of dir\pattern: 0 found (name, is_dir, size), -1 none, -2 outside both folders.
int gf_find(const char *gpath, int k, char *name, size_t n, int *is_dir, uint64_t *size) {
    char dir[600];
    snprintf(dir, sizeof dir, "%s", gpath);
    char *s = strrchr(dir, '\\');
    char *slash = strrchr(dir, '/');
    if (slash && (!s || slash > s)) s = slash;
    const char *pat = s ? s + 1 : dir;
    char patc[256];
    snprintf(patc, sizeof patc, "%s", pat);
    if (s) *s = 0; else snprintf(dir, sizeof dir, ".");
    if (!strcmp(patc, "*.*")) snprintf(patc, sizeof patc, "*");
    char rel[512], real[512];
    uint64_t sz;
    int save = game_rel(dir, rel, sizeof rel);
    if (save < 0) return -2;
    int r = lookup(dir, real, sizeof real, &sz);
    if (r == -2) return -2;
    if (r != 1 && !(save && !*rel)) return -1;
    if (!save && !*rel && no_music && wild(patc, SILENT_MUSIC_NAME) && !k--) {
        snprintf(name, n, "%s", SILENT_MUSIC_NAME);
        *is_dir = 0;
        *size = sizeof silent_music;
        return 0;
    }
#ifdef __EMSCRIPTEN__
    static char list[65536];
    if (save) {     // the save folder's table: the names one level under rel
        size_t rl = strlen(rel);
        for (int i = 0; i < nsaves; i++) {
            const char *p = saves[i].rel;
            if (rl && (strncasecmp(p, rel, rl) || p[rl] != '/')) continue;
            if (rl) p += rl + 1;
            if (strchr(p, '/') || !*p) continue;
            if (wild(patc, p) && !k--) { snprintf(name, n, "%s", p); *is_dir = saves[i].dir; *size = saves[i].size; return 0; }
        }
        return -1;
    }
    files_load();
    uint64_t t0 = now_us();
    web_list(rel, list, sizeof list);
    slow_log("list", rel, t0);
    for (char *l = list, *next; *l; l = next) {
        char *e = strchr(l, '\n');
        if (e) { *e = 0; next = e + 1; } else next = l + strlen(l);     // a truncated list: its last line has no '\n'
        char *t = strchr(l, '\t');
        if (!t) continue;
        *t = 0;
        double v = atof(t + 1);
        if (!omitted_entry(rel, l) && wild(patc, l) && !k--) { snprintf(name, n, "%s", l); *is_dir = v < 0; *size = v < 0 ? 0 : (uint64_t)v; return 0; }
    }
    return -1;
#else
    DIR *d = opendir(real);
    if (!d) return -1;
    struct dirent *de;
    while ((de = readdir(d)))
        if (strcmp(de->d_name, ".") && strcmp(de->d_name, "..") &&
            (save || !omitted_entry(rel, de->d_name)) && wild(patc, de->d_name) && !k--) {
            char p[1100];
            struct stat sb;
            snprintf(p, sizeof p, "%s/%s", real, de->d_name);
            stat(p, &sb);
            snprintf(name, n, "%s", de->d_name);
            *is_dir = S_ISDIR(sb.st_mode);
            *size = (uint64_t)sb.st_size;
            closedir(d);
            return 0;
        }
    closedir(d);
    return -1;
#endif
}

// State the layer keeps for the PC, not the game: save/<name> (DirectInput user maps). The whole file in
// dst (at most n bytes): its length, -1 missing. layer_store replaces it.
int layer_load(const char *name, uint8_t *dst, int n) {
    char p[600];
    snprintf(p, sizeof p, SAVE_DIR "/%s", name);
    int id = gf_open(p);
    if (id < 0) return -1;
    int64_t r = gf_read(id, 0, dst, gf_size(id) < (uint64_t)n ? (uint32_t)gf_size(id) : (uint32_t)n);
    gf_close(id);
    return (int)r;
}
int layer_store(const char *name, const uint8_t *src, int n) {
    char p[600];
    int existed;
    snprintf(p, sizeof p, SAVE_DIR "/%s", name);
    int id = gf_create(p, 2, &existed);                          // CREATE_ALWAYS
    if (id < 0) return -1;
    int r = gf_write(id, 0, src, (uint32_t)n) == n ? 0 : -1;
    gf_close(id);
    return r;
}

// ---- snapshot (host/snap.c) ----
#define W(x) fwrite(&(x), sizeof (x), 1, f)
#define R(x) (fread(&(x), sizeof (x), 1, f) == 1)
// Open files come back by name (a file under the game folder moves with root); saves keep their bytes.
int files_snap_save(FILE *f) {
    W(root); W(cwd); W(rn_level_read_us);
    int n = 0;
    for (int k = 0; k < MAXF; k++) n += files[k].used;
    W(n);
    for (int k = 0; k < MAXF; k++) {
        GFile g = files[k];
        if (!g.used) continue;
        int lit = g.literal == silent_music ? 1 : g.literal ? 2 : 0, hadf = g.f != NULL;
        g.f = NULL; g.literal = NULL;
        W(k); W(g); W(lit); W(hadf);
        uint64_t nd = g.data ? g.cap : 0;
        W(nd); if (nd) fwrite(g.data, 1, nd, f);
    }
    return 1;
}
int files_snap_load(FILE *f, Ctx *c) {
    (void)c;
    char oroot[sizeof root];
    int n;
    if (!R(oroot) || !R(cwd) || !R(rn_level_read_us) || !R(n)) return 0;
    size_t rl = strlen(oroot);
    for (int i = 0; i < n; i++) {
        int k, lit, hadf; uint64_t nd;
        GFile g;
        if (!R(k) || !R(g) || !R(lit) || !R(hadf) || !R(nd)) return 0;
        if (nd) { g.data = malloc(nd); if (fread(g.data, 1, nd, f) != nd) return 0; } else g.data = NULL;
        g.literal = lit == 1 ? silent_music : lit == 2 ? virtual_menu : NULL;
        if (rl && !strncmp(g.real, oroot, rl)) { char t[512]; snprintf(t, sizeof t, "%s%s", root, g.real + rl); snprintf(g.real, sizeof g.real, "%s", t); }
        g.f = NULL;
#ifndef __EMSCRIPTEN__
        if (hadf && !(g.f = fopen(g.real, "rb"))) { rn_log("snap: cannot reopen %s", g.real); return 0; }
#endif
        files[k] = g;
    }
    rn_log("snap: %d open files back", n);
    return 1;
}
