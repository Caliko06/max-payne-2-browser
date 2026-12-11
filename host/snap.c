// Boot snapshot (docs/snapshot.md): the whole state at the entry of the frame function 0x4028a0 once the main menu is the
// active mode, saved once (RN_SNAP_SAVE=<file>, after RN_SNAP_FRAME menu frames, default 30) and restored instead of the
// boot (RN_SNAP_LOAD=<file>). The file is tied to this build (host structs, images, lift) and to RN_GUEST_MB.
// Main thread: Run 0x403f70 calls frame 0x4028a0 in `while (frame())`; every register is in the Ctx at that call and the
// return address 0x403faa is on the guest stack. Restore calls the frame function, then the lifted continuation at each
// return address the guest stack hands back (tools/snap/liftcont.py lifts them; a missing one halts loudly).
// Needs the frame probe: the web build has it (RN_WEB_PROBES), a native one with RN_LIFT_PROBES=...,4028a0.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "host.h"
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

extern struct timespec rn_proc_t0;
static double real_s(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (t.tv_sec - rn_proc_t0.tv_sec) + (t.tv_nsec - rn_proc_t0.tv_nsec) / 1e9;
}

void dispatch_snap_save(FILE *f);
int dispatch_snap_load(FILE *f);
int threads_snap_save(FILE *f);
int threads_snap_load(FILE *f, Ctx *c);
void threads_snap_start(void);

// Subsystem sections, in this order on save and load.
typedef struct { const char *name; int (*save)(FILE *); int (*load)(FILE *, Ctx *); } Section;
int win32_snap_save(FILE *f); int win32_snap_load(FILE *f, Ctx *c);
int user32_snap_save(FILE *f); int user32_snap_load(FILE *f, Ctx *c);
int files_snap_save(FILE *f); int files_snap_load(FILE *f, Ctx *c);
int d3d8_snap_save(FILE *f); int d3d8_snap_load(FILE *f, Ctx *c);
int dsound_snap_save(FILE *f); int dsound_snap_load(FILE *f, Ctx *c);
int dinput8_snap_save(FILE *f); int dinput8_snap_load(FILE *f, Ctx *c);
int gdi32_snap_save(FILE *f); int gdi32_snap_load(FILE *f);
int images_snap_save(FILE *f); int images_snap_load(FILE *f);
int bink_snap_save(FILE *f); int bink_snap_load(FILE *f);
static int misc_snap_save(FILE *f) { return gdi32_snap_save(f) && images_snap_save(f) && bink_snap_save(f); }
static int misc_snap_load(FILE *f, Ctx *c) { (void)c; return gdi32_snap_load(f) && images_snap_load(f) && bink_snap_load(f); }

enum { D3D8_SEC = 3 };
static const Section sections[] = {
    {"win32", win32_snap_save, win32_snap_load},
    {"user32", user32_snap_save, user32_snap_load},
    {"files", files_snap_save, files_snap_load},
    {"d3d8", d3d8_snap_save, d3d8_snap_load},
    {"dsound", dsound_snap_save, dsound_snap_load},
    {"dinput8", dinput8_snap_save, dinput8_snap_load},
    {"misc", misc_snap_save, misc_snap_load},
};
#define NSEC (int)(sizeof sections / sizeof sections[0])

extern const uint32_t rn_fn_count;     // in the header: a snapshot from another lift is refused before anything is read
#define BUILD_TAG ((uint32_t)NSEC | rn_fn_count << 8)
#define MAGIC 0x50414e53u              // "SNAP"
#define FORMAT 2u
#define RA_FRAME 0x403faau
#define SNAP_CHUNK (512u << 10)        // 512 KB streaming slice across main-thread JS bridge

typedef struct {
    uint32_t magic, format, memsz, ctxsz, build_tag;
    uint32_t nruns, npages, host_len;
} SnapHdr;

typedef struct {
    uint32_t addr, count;
} SnapRun;

static int page_nonzero(const uint8_t *p) {
    for (size_t i = 0; i < 4096; i += 32) {
        uint64_t a, b, c, d;
        memcpy(&a, p + i, 8);
        memcpy(&b, p + i + 8, 8);
        memcpy(&c, p + i + 16, 8);
        memcpy(&d, p + i + 24, 8);
        if (a | b | c | d) return 1;
    }
    return 0;
}

typedef struct {
    FILE *f;
    int use_js;
    int ok;
} SnapSink;

static int sink_write(SnapSink *s, const void *buf, size_t len) {
    if (!s->ok || !len) return s->ok;
    const uint8_t *p = (const uint8_t *)buf;
    if (s->use_js) {
#ifdef __EMSCRIPTEN__
        while (len) {
            size_t n = len > SNAP_CHUNK ? SNAP_CHUNK : len;
            if (!MAIN_THREAD_EM_ASM_INT({ return Module.rnSnapChunk($0 >>> 0, $1) ? 1 : 0; }, (uintptr_t)p, (int)n)) {
                s->ok = 0;
                return 0;
            }
            p += n;
            len -= n;
        }
        return 1;
#else
        s->ok = 0;
        return 0;
#endif
    }
    if (fwrite(p, 1, len, s->f) != len) {
        s->ok = 0;
        return 0;
    }
    return 1;
}

typedef struct {
    FILE *f;
    int use_js;
    uint64_t off;
} SnapSrc;

static int src_read(SnapSrc *s, void *dst, size_t len) {
    if (!len) return 1;
    uint8_t *p = (uint8_t *)dst;
    if (s->use_js) {
#ifdef __EMSCRIPTEN__
        while (len) {
            size_t want = len > (64u << 20) ? (64u << 20) : len;
            int got = MAIN_THREAD_EM_ASM_INT({ return Module.rnSnapRead($0 >>> 0, $1, $2); },
                                             (uintptr_t)p, (double)s->off, (int)want);
            if (got <= 0 || (size_t)got > want) return 0;
            p += (size_t)got;
            s->off += (uint64_t)got;
            len -= (size_t)got;
        }
        return 1;
#else
        return 0;
#endif
    }
    if (fread(p, 1, len, s->f) != len) return 0;
    s->off += len;
    return 1;
}

static void src_close(SnapSrc *s) {
    if (s->f) { fclose(s->f); s->f = NULL; }
#ifdef __EMSCRIPTEN__
    if (s->use_js) {
        MAIN_THREAD_EM_ASM({ if (Module.rnSnapDone) Module.rnSnapDone(); });
        s->use_js = 0;
    }
#endif
}

// RN_SNAP_GAME=1 (QA checkpoints, not the page's boot snapshot): save in a level instead, once MP_GameMode (vtable 0x4ed024)
// is active with no pending load ([mode+0xe8], 0x4688cf), the controls on ([mode+0x124c]) and no camera path or cutscene skip
// running (web/ffwd.js inControl, web/cheats.js playerFree).
static int menu_active(Ctx *c) {
    uint32_t sw = ld(c, 0x556738 + 0xa8, 4), m = sw >= LOW && sw + 0x24 < c->memsz ? ld(c, sw + 0x19, 4) : 0;
    static int game = -1;
    if (game < 0) game = getenv("RN_SNAP_GAME") && *getenv("RN_SNAP_GAME") == '1';
    if (game) return m >= LOW && m + 0x1348 < c->memsz && ld(c, m, 4) == 0x4ed024u && !ld(c, m + 0xe8, 4) && ld(c, m + 0x124c, 1)
                   && !ld(c, 0x121a7aa0, 1) && !ld(c, m + 0x1344, 1);   // no camera path (X_Crosshair::s_bCameraPathRunning), no cutscene skip
    return m >= LOW && m + 0x20 < c->memsz && ld(c, m, 4) == 0x4e9c34u;
}

// Returns 1 on success, 0 on transient refusal (retry next frame), -1 on hard write/stream failure (abort cleanly).
static int save(Ctx *c, const char *path) {
    uint64_t t0 = now_us();

    // 1. Save d3d8 first: evicted-texture readbacks may yield the GIL before host/guest state is frozen.
    char *dbuf = NULL;
    size_t dlen = 0;
    FILE *df = open_memstream(&dbuf, &dlen);
    if (!df) return 0;
    if (!d3d8_snap_save(df) || fflush(df) != 0 || ferror(df)) {
        rn_log("snap: section %s refused", sections[D3D8_SEC].name);
        fclose(df);
        free(dbuf);
        return 0;
    }
    if (fclose(df) != 0) {
        rn_log("snap: section %s write failed", sections[D3D8_SEC].name);
        free(dbuf);
        return 0;
    }

    // 2. Serialize host tables and subsystem sections into a small buffer (~1.6 MB), splicing d3d8 in place.
    char *hbuf = NULL;
    size_t hlen = 0;
    FILE *hf = open_memstream(&hbuf, &hlen);
    if (!hf) { free(dbuf); return 0; }
    dispatch_snap_save(hf);
    if (ferror(hf) || !threads_snap_save(hf) || ferror(hf)) {
        fclose(hf);
        free(hbuf);
        free(dbuf);
        return 0;
    }
    for (int k = 0; k < NSEC; k++) {
        long at = ftell(hf);
        if (k == D3D8_SEC) {
            int ok = (!dlen || fwrite(dbuf, 1, dlen, hf) == dlen) && !ferror(hf);
            free(dbuf);
            dbuf = NULL;
            if (!ok) {
                rn_log("snap: section %s write failed", sections[k].name);
                fclose(hf);
                free(hbuf);
                return 0;
            }
            rn_log("snap: section %s %zu bytes", sections[k].name, dlen);
        } else {
            if (!sections[k].save(hf) || ferror(hf)) {
                rn_log("snap: section %s refused", sections[k].name);
                fclose(hf);
                free(hbuf);
                free(dbuf);
                return 0;
            }
            rn_log("snap: section %s %ld bytes", sections[k].name, ftell(hf) - at);
        }
    }
    if (fflush(hf) != 0 || ferror(hf) || fclose(hf) != 0) {
        free(hbuf);
        free(dbuf);
        return 0;
    }
    if (hlen > (64u << 20)) {
        rn_log("snap: host state too large (%zu bytes)", hlen);
        free(hbuf);
        return -1;
    }

    // 3. Scan guest memory once to build contiguous non-zero page runs.
    SnapRun *runs = NULL;
    uint32_t nruns = 0, cap_runs = 0, npages = 0;
    for (uint32_t a = 0; a + 4096u <= c->memsz; a += 4096u) {
        if (!page_nonzero(c->mem + a)) continue;
        npages++;
        if (nruns && runs[nruns - 1].addr + runs[nruns - 1].count * 4096u == a) {
            runs[nruns - 1].count++;
        } else {
            if (nruns == cap_runs) {
                uint32_t ncap = cap_runs ? cap_runs * 2u : 256u;
                SnapRun *nr = realloc(runs, (size_t)ncap * sizeof *runs);
                if (!nr) { free(runs); free(hbuf); return 0; }
                runs = nr;
                cap_runs = ncap;
            }
            runs[nruns++] = (SnapRun){a, 1u};
        }
    }

    SnapHdr hdr = {
        MAGIC, FORMAT, c->memsz, (uint32_t)sizeof(Ctx), BUILD_TAG,
        nruns, npages, (uint32_t)hlen
    };
    size_t runs_bytes = (size_t)nruns * sizeof(SnapRun);
    size_t pages_bytes = (size_t)npages * 4096u;
    size_t total = sizeof(SnapHdr) + sizeof(Ctx) + runs_bytes + pages_bytes + hlen;

    // 4. Stream directly to JS chunks (zero MEMFS) or to file on disk.
#ifdef __EMSCRIPTEN__
    int use_js = MAIN_THREAD_EM_ASM_INT({ return typeof Module.rnSnapBegin === 'function' ? 1 : 0; });
#else
    int use_js = 0;
#endif
    SnapSink sink = {NULL, use_js, 1};
    if (use_js) {
#ifdef __EMSCRIPTEN__
        if (!MAIN_THREAD_EM_ASM_INT({ return Module.rnSnapBegin($0) ? 1 : 0; }, (double)total)) {
            rn_log("snap: stream begin refused");
            free(runs);
            free(hbuf);
            return -1;
        }
#endif
    } else {
        sink.f = fopen(path, "wb");
        if (!sink.f) {
            rn_log("snap: cannot write %s", path);
            free(runs);
            free(hbuf);
            return -1;
        }
    }

    sink_write(&sink, &hdr, sizeof hdr);
    sink_write(&sink, c, sizeof *c);
    if (runs_bytes) sink_write(&sink, runs, runs_bytes);
    for (uint32_t r = 0; r < nruns && sink.ok; r++)
        sink_write(&sink, c->mem + runs[r].addr, (size_t)runs[r].count * 4096u);
    if (hlen) sink_write(&sink, hbuf, hlen);

    if (!use_js) {
        if (fclose(sink.f) != 0) sink.ok = 0;
    }
#ifdef __EMSCRIPTEN__
    if (use_js)
        MAIN_THREAD_EM_ASM({ Module.rnSnapEnd($0, $1); }, sink.ok ? 1 : 0, (double)total);
#endif
    free(runs);
    free(hbuf);
    if (!sink.ok) { rn_log("snap: cannot write %s", path); return -1; }
    rn_log("snap: saved %s %zu bytes", path, total);
    rn_log("snap: saved %s: %u guest pages (%.1f MB, %u runs) in %.2f s",
           path, npages, npages / 256.0, nruns, (now_us() - t0) / 1e6);
    return 1;
}

static uint64_t restored_at;
void snap_frame(Ctx *c) {
    static uint32_t frames, menu_frames, done;
    static const char *path;
    if (done) return;
    frames++;
    if (restored_at) {
        if (frames == 1) rn_log("snap: first restored frame at real %.3f s since main", real_s());
        if (frames == 2) { rn_log("snap: second restored frame at real %.3f s since main", real_s()); done = 1; }
        return;
    }
    if (frames == 1) path = getenv("RN_SNAP_SAVE");
    if (!path || !*path) { done = 1; return; }
    if (!menu_active(c)) return;
    if (++menu_frames == 1) rn_log("snap: menu active at frame %u, real %.3f s since main", frames, real_s());
    const char *at = getenv("RN_SNAP_FRAME");
    if (menu_frames < (uint32_t)(at && atoi(at) > 0 ? atoi(at) : 30)) return;
    if (ld(c, c->r[ESP], 4) != RA_FRAME) { rn_log("snap: frame called from %08x", ld(c, c->r[ESP], 4)); return; }
    rn_log("snap: saving at frame %u, real %.3f s since main; main thread return addresses:", frames, real_s());
    rn_backtrace(c);
    if (save(c, path) != 0) done = 1;
}

void snap_load(Ctx *c, const char *path) {
    rn_log("snap: load starts at real %.3f s since main", real_s());
#ifdef __EMSCRIPTEN__
    int use_js = MAIN_THREAD_EM_ASM_INT({ return typeof Module.rnSnapRead === 'function' ? 1 : 0; });
#else
    int use_js = 0;
#endif
    SnapSrc src = {NULL, use_js, 0};
    if (!use_js) {
        src.f = fopen(path, "rb");
        if (!src.f) { rn_halt(c, "snap: cannot open %s", path); rn_stop(c); return; }
    }

    SnapHdr hdr;
    memset(&hdr, 0, sizeof hdr);
    if (!src_read(&src, &hdr, sizeof hdr)
        || hdr.magic != MAGIC
        || hdr.format != FORMAT
        || hdr.memsz != c->memsz
        || hdr.ctxsz != sizeof(Ctx)
        || hdr.build_tag != BUILD_TAG
        || hdr.nruns > (c->memsz >> 12)
        || hdr.npages > (c->memsz >> 12)
        || hdr.host_len > (64u << 20)) {
        src_close(&src);
        rn_halt(c, "snap: %s does not match this build (format %u, guest MB %u)", path, hdr.format, hdr.memsz >> 20);
        rn_stop(c);
        return;
    }

    Ctx saved;
    if (!src_read(&src, &saved, sizeof saved)) {
        src_close(&src);
        rn_halt(c, "snap: %s truncated at ctx", path);
        rn_stop(c);
        return;
    }
    saved.mem = c->mem;
    saved.memsz = c->memsz;
    *c = saved;

    SnapRun *runs = hdr.nruns ? malloc((size_t)hdr.nruns * sizeof(SnapRun)) : NULL;
    if (hdr.nruns && (!runs || !src_read(&src, runs, (size_t)hdr.nruns * sizeof(SnapRun)))) {
        free(runs);
        src_close(&src);
        rn_halt(c, "snap: %s truncated at runs", path);
        rn_stop(c);
        return;
    }
    uint32_t total_pages = 0;
    for (uint32_t r = 0; r < hdr.nruns; r++) {
        uint32_t addr = runs[r].addr, cnt = runs[r].count;
        if ((addr & 0xfffu) || !cnt || addr >= c->memsz || cnt > ((c->memsz - addr) >> 12)) {
            free(runs);
            src_close(&src);
            rn_halt(c, "snap: %s bad run %u (%08x +%u)", path, r, addr, cnt);
            rn_stop(c);
            return;
        }
        total_pages += cnt;
        if (total_pages > (c->memsz >> 12)) {
            free(runs);
            src_close(&src);
            rn_halt(c, "snap: %s run page count overflow", path);
            rn_stop(c);
            return;
        }
    }
    if (total_pages != hdr.npages) {
        free(runs);
        src_close(&src);
        rn_halt(c, "snap: %s page count mismatch (%u vs %u)", path, total_pages, hdr.npages);
        rn_stop(c);
        return;
    }

    // Guest memory: main() skips mapping /build/img/* on RN_SNAP_LOAD, so c->mem is already zero outside the
    // 16 KB low metadata pages (TEB/PEB/STR/SCREEN at 0x10000..0x13fff) written by win32_init/threads_init.
    // Clearing only that low range avoids faulting in 448 MB of untouched zero pages on phones.
    memset(c->mem + 0x10000u, 0, 0x10000u);

    // Stream guest pages directly into guest RAM: one single cross-thread bulk blit on web, fread per run on native.
    int bulk_done = 0;
#ifdef __EMSCRIPTEN__
    if (src.use_js && hdr.nruns) {
        size_t total_bytes = (size_t)hdr.npages * 4096u;
        int ok = MAIN_THREAD_EM_ASM_INT({
            return Module.rnSnapReadRuns ? Module.rnSnapReadRuns($0 >>> 0, $1 >>> 0, $2, $3) : -1;
        }, (uintptr_t)c->mem, (uintptr_t)runs, (int)hdr.nruns, (double)src.off);
        if (ok == 1) {
            src.off += (uint64_t)total_bytes;
            bulk_done = 1;
        } else if (ok == 0) {
            free(runs);
            src_close(&src);
            rn_halt(c, "snap: %s truncated during bulk guest restore", path);
            rn_stop(c);
            return;
        }
    }
#endif
    if (!bulk_done) {
        for (uint32_t r = 0; r < hdr.nruns; r++) {
            if (!src_read(&src, c->mem + runs[r].addr, (size_t)runs[r].count * 4096u)) {
                free(runs);
                src_close(&src);
                rn_halt(c, "snap: %s truncated at guest run %u", path, r);
                rn_stop(c);
                return;
            }
        }
    }
    free(runs);

    char *hbuf = malloc(hdr.host_len ? hdr.host_len : 1);
    if (!hbuf || (hdr.host_len && !src_read(&src, hbuf, hdr.host_len))) {
        free(hbuf);
        src_close(&src);
        rn_halt(c, "snap: %s truncated at host state", path);
        rn_stop(c);
        return;
    }
    // Release the JS snapshot buffer immediately before host sections upload GPU resources.
    src_close(&src);
    rn_log("snap: %llu bytes read at real %.3f s since main", (unsigned long long)src.off, real_s());

    FILE *f = fmemopen(hbuf, hdr.host_len, "rb");
    if (!f) { free(hbuf); rn_halt(c, "snap: fmemopen failed"); rn_stop(c); return; }
    if (!dispatch_snap_load(f) || !threads_snap_load(f, c)) {
        fclose(f);
        free(hbuf);
        rn_halt(c, "snap: host table or threads");
        rn_stop(c);
        return;
    }
    for (int k = 0; k < NSEC; k++)
        if (!sections[k].load(f, c)) {
            fclose(f);
            free(hbuf);
            rn_halt(c, "snap: section %s", sections[k].name);
            rn_stop(c);
            return;
        }
    threads_snap_start();
    fclose(f);
    free(hbuf);
    restored_at = now_us();
    rn_log("snap: restored %s: %u guest pages, real %.3f s since main", path, hdr.npages, real_s());

    // Main thread: the frame call, then each return address's continuation (0x403faa holds Run's loop).
    rn_call(c, 0x4028a0u);
    uint32_t base = host_addr_of("rn", "entry_returned");
    while (!c->halt && c->ret != base) rn_call(c, c->ret);
    if (!c->halt) rn_halt(c, "entry point returned eax=%08x", c->r[EAX]);
    rn_stop(c);
}
