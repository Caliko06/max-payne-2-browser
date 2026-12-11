// Address -> code: lifted guest functions and host API functions.
#include <stdarg.h>
#include <strings.h>
#include <time.h>
#include "host.h"
#include "bink.h"

extern const uint32_t rn_fn_count;
extern const uint32_t rn_fn_addr[];
extern void (*const rn_fn_ptr[])(Ctx *);
#include "fast_mp2.h"

typedef struct { char dll[32], name[64]; int nargs; HostFn fn; uint32_t calls; } HostEntry;
static HostEntry hosts[4096];
const Api *find_api(const char *dll, const char *name);
static int nhosts;

uint32_t host_addr_of(const char *dll, const char *name) {
    for (int k = 0; k < nhosts; k++)
        if (!strcasecmp(hosts[k].dll, dll) && !strcmp(hosts[k].name, name)) return HOST_BASE + 16u * k;
    if (nhosts == 4096) { fprintf(stderr, "host table full\n"); exit(1); }
    HostEntry *h = &hosts[nhosts];
    snprintf(h->dll, sizeof h->dll, "%s", dll);
    snprintf(h->name, sizeof h->name, "%s", name);
    const Api *a = find_api(dll, name);
    if (a) { h->fn = a->fn; h->nargs = a->nargs; }
    return HOST_BASE + 16u * nhosts++;
}

const Api *find_api(const char *dll, const char *name) {
    static const Api *tables[] = {win32_apis, user32_apis, thread_apis, gdi32_apis, d3d8_apis, dinput8_apis, dsound_apis, mp2_apis, bink_apis};
    const int *counts[] = {&win32_api_count, &user32_api_count, &thread_api_count, &gdi32_api_count, &d3d8_api_count, &dinput8_api_count, &dsound_api_count, &mp2_api_count, &bink_api_count};
    for (int t = 0; t < (int)(sizeof tables / sizeof tables[0]); t++)
        for (int k = 0; k < *counts[t]; k++)
            if (!strcasecmp(tables[t][k].dll, dll) && !strcmp(tables[t][k].name, name)) return &tables[t][k];
    return NULL;
}

// Host -> guest call. A C++ catch continuation runs on top of the host stack, inside the handler that caught
// (msvcrt _JumpToContinuation 0x1080ac4f jumps to it). Its function's `ret` then falls through every host and lifted
// frame down to the call site it returns to: lifted call sites return on a foreign address once c->uw is set, and a
// host frame sets c->skipped and leaves registers and c->ret as they are. It answers for this call only: a handler can
// return normally after a skip deeper down (rethrow: msvcrt CallCatchBlock's __except at ret 0x1080a784 goes on searching).
static uint32_t guest_call(Ctx *c, uint32_t fn, int n, const uint32_t *args, int callee_pops) {
    if (c->skipped) return 0;       // this API call was abandoned by a catch: its loop must not run the next callback
    uint32_t saved[8];
    memcpy(saved, c->r, sizeof saved);
    for (int k = n - 1; k >= 0; k--) { c->r[ESP] -= 4; st(c, c->r[ESP], args[k], 4); }
    static uint32_t back;                  // the host table only appends (a snapshot load checks its order)
    if (!back) back = host_addr_of("rn", "callback_return");
    c->r[ESP] -= 4;
    st(c, c->r[ESP], back, 4);
    rn_call(c, fn);
    uint32_t v = c->r[EAX];
    if (c->halt) return v;
    c->skipped = c->uw && (c->ret != back || c->r[ESP] != saved[ESP] - (callee_pops ? 0 : 4u * n));
    if (c->skipped) return v;
    if (c->ret != back) { c->halt_at = fn; rn_halt(c, "callback %08x returned to %08x", fn, c->ret); return v; }
    if (callee_pops && c->r[ESP] != saved[ESP]) { c->halt_at = fn; rn_halt(c, "callback %08x is not stdcall/%d", fn, n); return v; }
    memcpy(c->r, saved, sizeof saved);
    return v;
}
// Window procedures, callbacks: stdcall, the callee pops the arguments.
uint32_t call_guest(Ctx *c, uint32_t fn, int n, const uint32_t *args) { return guest_call(c, fn, n, args, 1); }
// SEH handlers: cdecl.
uint32_t call_guest_cdecl(Ctx *c, uint32_t fn, int n, const uint32_t *args) { return guest_call(c, fn, n, args, 0); }

// Last host calls, for the stop report. Power of two so call_host uses a mask instead of % 48.
#define RING 64
static int ring[RING];
static uint32_t ring_ret[RING];
static unsigned ring_n;

// RN_API=Draw,Present: the trace shows only API names that contain one of these words.
static int traced(const char *name) {
    static const char *f;
    if (!f) f = getenv("RN_API") ? getenv("RN_API") : "";
    if (!*f) return 1;
    for (const char *p = f; *p;) {
        size_t n = strcspn(p, ",");
        for (const char *q = name; *q; q++) if (!strncmp(q, p, n)) return 1;
        p += n + (p[n] == ',');
    }
    return 0;
}
// What each guest thread is doing (telemetry): inside an API, or running guest code after it. No clock here: this runs
// at every API call (thousands per frame in a race).
static inline int guest_ok(Ctx *c, uint64_t p, uint64_t n) { return p >= LOW && p + n <= c->memsz; }
static struct { uint32_t tid, api, ra, in; uint64_t seq; } busy[64];
static int nbusy;
static uint64_t busy_seq;
static __thread int slot = -1;
void dispatch_threads_report(void) {
    for (int k = 0; k < nbusy && k < 64; k++) {
        if (!busy[k].tid) continue;
        int newer = 0;      // a thread id that came back (short-lived threads): only its newest slot
        for (int j = 0; j < nbusy && j < 64; j++) newer |= j != k && busy[j].tid == busy[k].tid && busy[j].seq > busy[k].seq;
        if (!newer) rn_log("  thread %x: %s %s!%s (ret %08x)", busy[k].tid, busy[k].in ? "in" : "guest code after",
               hosts[busy[k].api].dll, hosts[busy[k].api].name, busy[k].ra);
    }
}
static void call_host(Ctx *c, uint32_t target) {
    uint32_t k = (target - HOST_BASE) >> 4;
    if (__builtin_expect(k >= (uint32_t)nhosts || (target & 15), 0)) { rn_halt(c, "jump into host space %08x", target); return; }
    HostEntry *h = &hosts[k];
    if (__builtin_expect(!guest_ok(c, c->r[ESP], 4), 0)) { rn_halt(c, "bad esp %08x at host call %s!%s", c->r[ESP], h->dll, h->name); return; }
    uint32_t ra = ld(c, c->r[ESP], 4);
    unsigned ri = ring_n++ & (RING - 1);
    ring[ri] = (int)k; ring_ret[ri] = ra;
    h->calls++;
    if (__builtin_expect(!h->fn, 0)) { c->halt_at = ra; rn_halt(c, "missing API %s!%s", h->dll, h->name); return; }
    static int trace_on = -1;
    if (__builtin_expect(trace_on < 0, 0)) trace_on = rn_trace();
    if (__builtin_expect(trace_on && traced(h->name), 0)) rn_log("api %s (ret %08x)", h->name, ra);
    if (__builtin_expect(slot < 0, 0)) {
        uint32_t tid = guest_ok(c, (uint64_t)c->fs + 0x24, 4) ? ld(c, c->fs + 0x24, 4) : 0;
        for (int s = 0; s < nbusy && s < 64; s++) if (busy[s].tid == tid || !busy[s].tid) { slot = s; break; }
        if (slot < 0 && nbusy < 64) slot = nbusy++;
        if (slot < 0) {
            int oldest = 0;
            for (int s = 1; s < 64; s++)
                if (!busy[s].in && (busy[oldest].in || busy[s].seq < busy[oldest].seq)) oldest = s;
            if (!busy[oldest].in) slot = oldest;
        }
        if (slot >= 0 && slot < 64) busy[slot].tid = tid;
    }
    if (__builtin_expect(slot >= 0, 1)) { busy[slot].api = k; busy[slot].ra = ra; busy[slot].in = 1; busy[slot].seq = ++busy_seq; }
    gil_slice();    // snapshot: a thread queued here for its turn is 'in' the API it is about to run
    c->skipped = 0;
    uint32_t v = h->fn(c);
    if (__builtin_expect(slot >= 0, 1)) busy[slot].in = 0;
    if (__builtin_expect(c->halt, 0)) { if (!c->halt_at) c->halt_at = ra; return; }
    if (__builtin_expect(c->skipped, 0)) return;                 // a catch continuation returned through this call
    c->ret = ra;
    c->r[ESP] += 4 + (h->nargs > 0 ? 4u * h->nargs : 0);
    c->r[EAX] = v;
}

// RN_DUMPCALL=<hex addr>:<ptr arg>:<len arg>: on each call through rn_call (calls between images, indirect calls)
// to that address, write the guest bytes [arg ptr, arg ptr + arg len) to /tmp/rn_dump_<n>.bin (stack args from 0).
static int dump_on = -1;    // tested in rn_call before the call: this path runs on every indirect call
static void dump_call(Ctx *c, uint32_t target) {
    static int n;
    static uint32_t at, pa, la;
    if (dump_on < 0) { const char *e = getenv("RN_DUMPCALL"); dump_on = e && sscanf(e, "%x:%u:%u", &at, &pa, &la) == 3; }
    if (!dump_on || target != at) return;
    if (!guest_ok(c, (uint64_t)c->r[ESP] + 4 + 4ull * pa, 4) || !guest_ok(c, (uint64_t)c->r[ESP] + 4 + 4ull * la, 4)) return;
    uint32_t p = ld(c, c->r[ESP] + 4 + 4 * pa, 4), len = ld(c, c->r[ESP] + 4 + 4 * la, 4);
    if (!guest_ok(c, p, len) || (uint64_t)p + len > c->memsz || len >= (64u << 20)) return;
    char path[64];
    int id = n++;
    snprintf(path, sizeof path, "/tmp/rn_dump_%d.bin", id);
    FILE *f = fopen(path, "wb");
    if (!f) return;
    fwrite(G(p), 1, len, f);
    fclose(f);
    rn_log("dumpcall %08x #%d: %u bytes at %08x -> %s", target, id, len, p, path);
}
// A host API call outside the lifted code (host/difftrace.c: the reference CPU reached a host address).
void rn_host_call(Ctx *c, uint32_t target) { call_host(c, target); }
// RN_PROBE_LOG=1: each probed entry logs its first 10 stack args and 14 words at the first two (debug; first 20000).
static void probe_log(Ctx *c, uint32_t entry) {
    static int on = -1, n;
    if (on < 0) on = getenv("RN_PROBE_LOG") != NULL;
    if (!on || n++ >= 20000) return;
    char line[640];
    int k = snprintf(line, sizeof line, "probe %08x t %llu ecx %08x args", entry, (unsigned long long)now_us(), c->r[ECX]);
    for (int a = 1; a <= 10; a++) k += snprintf(line + k, sizeof line - k, " %x", ld(c, c->r[ESP] + 4 * a, 4));
    for (int a = 1; a <= 2; a++) {
        uint32_t p = ld(c, c->r[ESP] + 4 * a, 4);
        k += snprintf(line + k, sizeof line - k, " |");
        for (int i = 0; i < 14 && p > 0x10000 && p + 64 < c->memsz; i++) k += snprintf(line + k, sizeof line - k, " %x", ld(c, p + 4 * i, 4));
    }
    rn_log("%s", line);
}
// Landmarks: every RN_LIFT_PROBES entry logs its 1st, 10th, 100th, 1000th and every 10000th call (boot ladder R4/R5:
// build/run.sh probes the exe entry 0x4d34f0, AfxWinMain 0x12c32f6f, CMaxPayneApp::Run 0x403f70, frame 0x4028a0).
static uint32_t lm_addr[16], lm_n[16];
static void landmark(uint32_t entry) {
    int k = 0;
    while (k < 16 && lm_addr[k] && lm_addr[k] != entry) k++;
    if (k == 16) return;
    lm_addr[k] = entry;
    uint32_t m = ++lm_n[k];
    if (m == 1 || m == 10 || m == 100 || m == 1000 || m % 10000 == 0) rn_log("landmark %08x call %u", entry, m);
}
void landmark_report(void) { for (int k = 0; k < 16 && lm_addr[k]; k++) rn_log("landmark %08x: %u calls", lm_addr[k], lm_n[k]); }
#ifdef RN_DIFFTRACE
void rn_difftrace(Ctx *c, uint32_t entry);
void rn_probe(Ctx *c, uint32_t entry) { landmark(entry); dump_call(c, entry); probe_log(c, entry); rn_difftrace(c, entry); }
#else
void snap_frame(Ctx *c);
void rn_probe(Ctx *c, uint32_t entry) { if (entry == 0x4028a0u) snap_frame(c); landmark(entry); dump_call(c, entry); probe_log(c, entry); }
void rn_trace_step(Ctx *c, uint32_t addr) { (void)c; (void)addr; }     // images lifted with RN_LIFT_TRACE
#endif

// RN_WATCH=<hex,...>: calls through rn_call to these targets go into a ring of the last 64 (ecx, return address, 4 stack
// args); rn_watch_dump prints it (RN_EH prints it at the first C++ throws). Debug: which virtual a loader took.
static int watch_on = -1, nwatch;
static uint32_t watch_at[16], watch_n[16];
static struct { uint32_t target, ecx, ra, a[4]; } wring[64];
static unsigned wn;
static void watch_hit(Ctx *c, uint32_t target) {
    for (int k = 0; k < nwatch; k++) if (watch_at[k] == target) {
        watch_n[k]++;
        if (wn < 300) rn_log("watch %08x ecx %08x ra %08x arg %x (#%u)", target, c->r[ECX], ld(c, c->r[ESP], 4), ld(c, c->r[ESP] + 4, 4), watch_n[k]);
        unsigned i = wn++ % 64;
        wring[i].target = target; wring[i].ecx = c->r[ECX]; wring[i].ra = ld(c, c->r[ESP], 4);
        for (int a = 0; a < 4; a++) wring[i].a[a] = ld(c, c->r[ESP] + 4 + 4 * a, 4);
        return;
    }
}
void rn_watch_dump(void) {
    if (watch_on <= 0) return;
    unsigned n = wn < 64 ? wn : 64;
    rn_log("watch: last %u of %u calls", n, wn);
    for (int k = 0; k < nwatch; k++) rn_log("  watch total %08x: %u calls", watch_at[k], watch_n[k]);
    for (unsigned k = wn - n; k < wn; k++) {
        unsigned i = k % 64;
        rn_log("  watch %08x ecx %08x ra %08x args %x %x %x %x", wring[i].target, wring[i].ecx, wring[i].ra, wring[i].a[0], wring[i].a[1], wring[i].a[2], wring[i].a[3]);
    }
}
// Shared 64K direct-mapped dispatch cache with Fibonacci hashing (used inline by lifted code via host/rt.h
// and out-of-line by rn_call). All 26 DLLs sit on 2 MB slots and MSVC functions are 16-byte aligned, so the old
// 16K xor-shift cache left 15/16 slots empty; profile: rn_call was 7.55% self CPU in 03_First_Hospital.
RnCallSlot rn_call_cache[1 << 16];
int rn_call_dbg = 1;            // 1 until first call checks RN_WATCH/RN_DUMPCALL, then 0 unless debug active

void rn_call_slow(Ctx *c, uint32_t target) {
    if (target >= HOST_BASE) { call_host(c, target); return; }
    static int dbg_init;
    if (__builtin_expect(!dbg_init, 0)) {
        dbg_init = 1;
        const char *e = getenv("RN_WATCH");
        watch_on = 0;
        while (e && *e && nwatch < 16) { char *end; watch_at[nwatch++] = (uint32_t)strtoul(e, &end, 16); e = *end ? end + 1 : end; }
        watch_on = nwatch > 0;
        const char *de = getenv("RN_DUMPCALL");
        dump_on = de != NULL && *de != 0;
        rn_call_dbg = watch_on | dump_on;
    }
    if (__builtin_expect(rn_call_dbg, 0)) {
        if (watch_on) watch_hit(c, target);
        if (dump_on) dump_call(c, target);
    }
    uint32_t slot = (target * 2654435761u) >> 16;
    if (__builtin_expect(rn_call_cache[slot].addr == target && target, 1)) { rn_call_cache[slot].fn(c); return; }
    void (*fast)(Ctx *) = rn_fast_lookup(target);
    if (fast) {
        rn_call_cache[slot].addr = target; rn_call_cache[slot].fn = fast;
        fast(c);
        return;
    }
    uint32_t lo = 0, hi = rn_fn_count;
    while (lo < hi) {
        uint32_t mid = (lo + hi) >> 1;
        if (rn_fn_addr[mid] < target) lo = mid + 1; else hi = mid;
    }
    if (__builtin_expect(lo < rn_fn_count && rn_fn_addr[lo] == target, 1)) {
        void (*fn)(Ctx *) = rn_fn_ptr[lo];
        rn_call_cache[slot].addr = target; rn_call_cache[slot].fn = fn;
        fn(c);
        return;
    }
    c->halt_at = target;
    // Evidence for the stop: what is at the target and who called it (the return address on the stack).
    char hex[2 * 32 + 1] = "";
    for (uint32_t k = 0; k < 32 && (uint64_t)target + k < c->memsz; k++) snprintf(hex + 2 * k, 3, "%02x", c->mem[target + k]);
    uint32_t ra = guest_ok(c, c->r[ESP], 4) ? ld(c, c->r[ESP], 4) : 0;
    rn_halt(c, "no lifted function at %08x (bytes %s, return address %08x)", target, hex, ra);
}
void rn_call(Ctx *c, uint32_t target) {
    if (__builtin_expect(!rn_call_dbg, 1)) {
        RnCallSlot *s = &rn_call_cache[(target * 2654435761u) >> 16];
        if (__builtin_expect(s->addr == target && target, 1)) { s->fn(c); return; }
    }
    rn_call_slow(c, target);
}

void dispatch_report(void) {
    unsigned end = ring_n, n = end < RING ? end : RING;   // a snapshot: the game thread keeps calling while the watchdog reports
    rn_log("last %u API calls (oldest first):", n);
    for (unsigned k = end - n; k < end; k++)
        rn_log("  %s!%s  <- %08x", hosts[ring[k % RING]].dll, hosts[ring[k % RING]].name, ring_ret[k % RING]);
    int used = 0;
    for (int k = 0; k < nhosts; k++) used += hosts[k].calls != 0;
    rn_log("distinct APIs called: %d of %d imported", used, nhosts);
}

uint64_t rn_rdtsc(Ctx *c) {
    (void)c;
    uint64_t now_ns(void);
    return now_ns() * 16 / 5;   // 3.2 GHz (host/cpu.c); from the host clock origin, which a snapshot restore carries over
}

static char halt_msg[256];
extern const char *files_last_open(void);
extern void rn_heap_usage(uint32_t *used, uint32_t *peak);

void rn_stop_context(Ctx *c) {
    uint32_t used, peak;
    char path[224];
    char *out = path;
    for (const unsigned char *p = (const unsigned char *)files_last_open(); *p && out + 6 < path + sizeof path; p++) {
        if (*p == '\\' || *p == '"') { *out++ = '\\'; *out++ = (char)*p; }
        else if (*p < 32 || *p > 126) out += sprintf(out, "\\u%04x", (unsigned)*p);
        else *out++ = (char)*p;
    }
    *out = 0;
    rn_heap_usage(&used, &peak);
    rn_log("STOP %s (at %08x tid %x) context {\"guest_mb\":%u,\"heap_used_mb\":%.2f,\"heap_peak_mb\":%.2f,\"last_file\":\"%s\"}",
           c->why ? c->why : "(no reason)", c->halt_at, ld(c, c->fs + 0x24, 4),
           c->memsz >> 20, used / 1048576.0, peak / 1048576.0, path);
}

void rn_halt(Ctx *c, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(halt_msg, sizeof halt_msg, fmt, ap);
    va_end(ap);
    c->halt = 1;
    c->why = halt_msg;
}

void rn_log(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vfprintf(stdout, fmt, ap);
    va_end(ap);
    fputc('\n', stdout);
    fflush(stdout);
}

int rn_trace(void) {
    static int t = -1;
    if (t < 0) t = getenv("RN_TRACE") != NULL;
    return t;
}

// ---- snapshot (host/snap.c) ----
// The host function a thread is inside (HOST_BASE address), 0 if it runs guest code.
uint32_t dispatch_api_of(uint32_t tid) {
    for (int k = 0; k < nbusy && k < 64; k++) if (busy[k].tid == tid && busy[k].in) return HOST_BASE + 16u * busy[k].api;
    return 0;
}
// Guest memory holds HOST_BASE + 16*k addresses: the table must come back in the same order.
void dispatch_snap_save(FILE *f) {
    fwrite(&nhosts, 4, 1, f);
    for (int k = 0; k < nhosts; k++) { fwrite(hosts[k].dll, 32, 1, f); fwrite(hosts[k].name, 64, 1, f); }
}
int dispatch_snap_load(FILE *f) {
    int n; char dll[32], name[64];
    if (fread(&n, 4, 1, f) != 1) return 0;
    for (int k = 0; k < n; k++) {
        if (fread(dll, 32, 1, f) != 1 || fread(name, 64, 1, f) != 1) return 0;
        if (k < nhosts) { if (strcasecmp(hosts[k].dll, dll) || strcmp(hosts[k].name, name)) { rn_log("snap: host %d is %s!%s, snapshot %s!%s", k, hosts[k].dll, hosts[k].name, dll, name); return 0; } }
        else if (host_addr_of(dll, name) != HOST_BASE + 16u * k) return 0;
    }
    rn_log("snap: host table %d entries (%d at boot)", n, n);
    return 1;
}
