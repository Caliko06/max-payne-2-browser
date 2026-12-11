// binkw32.dll HLE (binkw32 is mapped, never lifted). e2_d3d8_driver_mfc.dll is the only image that imports it: 9
// exports (census/imports.tsv), all called from its movie player 0x10024320 (census/movies/driver_bink_disasm.txt):
//   BinkSetSoundSystem(BinkOpenDirectSound, 0)          0x10024350  (BinkOpenDirectSound: address taken, never called)
//   BinkSetSoundTrack(0, 0) or (1, &track)              0x10024371
//   BinkOpen(name, 0x4000 BINKSNDTRACK)                 0x10024381  reads Width +0, Height +4, Frames +8, FrameNum +0xc
//   BinkDoFrame + BinkCopyToBufferRect per texture tile 0x10024257, 0x100242d5 (destx = desty = 0, destheight = Height)
//   BinkNextFrame, then while FrameNum != Frames: PeekMessage (a key or click ends the movie), BinkWait, DoFrame, copy,
//   present, NextFrame                                  0x1002454f..0x1002462c
//   BinkClose                                           0x1002463a (0x10024508 when the texture cannot be made)
// The movies come from .bkm packs (tools/bink2.py): the .bik's own frame count, size and rate, an MPEG-1 video stream with
// one picture per Bink frame and an MP2 soundtrack, decoded here by pl_mpeg (MIT, host/pl_mpeg.h). docs/movies.md.
#include <ctype.h>
#include <pthread.h>
#include "bink.h"
#define PL_MPEG_IMPLEMENTATION
#include "pl_mpeg.h"

#define ONCE(...) do { static int once_; if (!once_++) rn_log(__VA_ARGS__); } while (0)

// BINK struct (RAD bink.h 1.x): the game reads the first four fields.
enum { B_WIDTH = 0x00, B_HEIGHT = 0x04, B_FRAMES = 0x08, B_FRAMENUM = 0x0c, B_LASTFRAMENUM = 0x10, B_FRAMERATE = 0x14,
       B_FRAMERATEDIV = 0x18, B_OPENFLAGS = 0x20, B_SIZE = 0x400 };
#define BINKSNDTRACK 0x4000u
#define BINKCOPYALL  0x80000000u

typedef struct {
    uint32_t guest;                         // the BINK struct the game holds; 0 = free slot
    char path[600];                         // the .bkm pack
    FILE *f;                                // native: the open pack
    uint32_t frames, w, h, num, den, rate, ch, samples;
    uint64_t v_off, v_len, v_pos;           // the video stream, pulled 256 KB at a time (video_feed)
    uint8_t *chunk;
    plm_video_t *video;
    uint32_t decoded;                       // frame number (1-based) whose picture is in bgra, 0 none
    uint8_t *bgra;
    uint8_t *sound;                         // the whole MP2 soundtrack: the mixer thread never waits on a read
    plm_audio_t *audio;                     // mixer thread only (under amx)
    const float *pcm;
    uint32_t pcm_n, pcm_at, played;
    uint32_t skipped;                       // late pictures BinkNextFrame skipped
    uint64_t t0;                            // now_us() at BinkOpen: frame k is due at t0 + (k - 1) / fps
    int skip;                               // RN_MOVIE_SKIP names it: the first picture, then the end (load time lane)
} Movie;

// RN_MOVIE_SKIP=startup,previously (or *): those movies show their first picture and end, so a dev page reaches the menu
// or a level without waiting out the pre-roll (startup.bik is 24 s, previously.bik 141 s). The guest sees a movie that
// played to its end, so its own flow is untouched; empty keeps every movie, as native does.
static int movie_skipped(const char *base) {
    static const char *list = NULL;
    static int init = 0;
    if (!init) { list = getenv("RN_MOVIE_SKIP"); init = 1; }
    if (!list || !*list) return 0;
    char nm[64];
    size_t k = 0;
    for (const char *p = base; *p && *p != '.' && k < sizeof nm - 1; p++) nm[k++] = (char)tolower((unsigned char)*p);
    nm[k] = 0;
    for (const char *p = list; *p; ) {
        while (*p == ',' || *p == ' ') p++;
        const char *e = p;
        while (*e && *e != ',' && *e != ' ') e++;
        if (*p == '*') return 1;
        if ((size_t)(e - p) == k) {
            size_t i = 0;
            while (i < k && tolower((unsigned char)p[i]) == (unsigned char)nm[i]) i++;
            if (i == k) return 1;
        }
        p = e;
    }
    return 0;
}

static Movie movies[4];
static pthread_mutex_t amx = PTHREAD_MUTEX_INITIALIZER;
static uint32_t snd_open, snd_tracks;       // BinkSetSoundSystem / BinkSetSoundTrack, for the next BinkOpen

void dsound_start(void);   // host/dsound.c: the mixer thread, which pulls bink_mix

static uint32_t u32(const uint8_t *p) { uint32_t v; memcpy(&v, p, 4); return v; }

static Movie *movie_of(Ctx *c, uint32_t bnk) {
    for (int k = 0; k < 4; k++)
        if (bnk && movies[k].guest == bnk) return &movies[k];
    rn_halt(c, "bink: %08x is not a Bink handle the host opened", bnk);
    return NULL;
}

#ifdef __EMSCRIPTEN__
int web_read(const char *real, double off, uint8_t *dst, int n);   // host/files.c: synchronous GET /<real>, Range off..off+n
#define MOVIES "movies"                                             // web/serve.py: /movies/ -> build/movies
#else
#define MOVIES "build/movies"
#endif

static int pack_read(Movie *m, uint64_t off, uint8_t *dst, uint32_t n) {
#ifdef __EMSCRIPTEN__
    return web_read(m->path, (double)off, dst, (int)n) == (int)n;
#else
    return !fseeko(m->f, (off_t)off, SEEK_SET) && fread(dst, 1, n, m->f) == n;
#endif
}

// pl_mpeg's load callback: the next 256 KB of the video stream, or the end once it is all in (has_ended then latches).
enum { CHUNK = 256 << 10 };
static void video_feed(plm_buffer_t *b, void *user) {
    Movie *m = user;
    uint32_t n = m->v_len - m->v_pos < CHUNK ? (uint32_t)(m->v_len - m->v_pos) : CHUNK;
    if (!n) { plm_buffer_signal_end(b); return; }
    if (!pack_read(m, m->v_off + m->v_pos, m->chunk, n)) {
        rn_log("bink: %s: read of %u bytes at %llu failed: the movie ends here", m->path, n, (unsigned long long)(m->v_off + m->v_pos));
        m->v_pos = m->v_len;
        plm_buffer_signal_end(b);
        return;
    }
    plm_buffer_write(b, m->chunk, n);
    m->v_pos += n;
}
static void video_start(Movie *m) {
    plm_buffer_t *b = plm_buffer_create_with_capacity(2 * CHUNK);
    plm_buffer_set_load_callback(b, video_feed, m);
    m->v_pos = 0;
    m->decoded = 0;
    m->video = plm_video_create_with_buffer(b, 1);
    plm_video_set_no_delay(m->video, 1);    // no B-frames (tools/bink2.py -bf 0): each picture comes out as it is decoded
}

static void movie_free(Movie *m) {
    if (m->video) plm_video_destroy(m->video);
    if (m->audio) plm_audio_destroy(m->audio);
#ifndef __EMSCRIPTEN__
    if (m->f) fclose(m->f);
#endif
    free(m->chunk); free(m->bgra); free(m->sound);
}

static uint32_t BinkOpen_(Ctx *c) {
    const char *name = G(ARG(0));
    uint32_t flags = ARG(1);
    Movie *m = NULL;
    for (int k = 0; k < 4 && !m; k++) if (!movies[k].guest) m = &movies[k];
    if (!m) { rn_log("bink: BinkOpen(%s) -> NULL: 4 movies already open", name); return 0; }
    Movie t = {0};
    // "movies\\startup.bik" -> $RN_MOVIES/startup.bkm (default MOVIES)
    const char *base = name;
    for (const char *p = name; *p; p++)
        if (*p == '\\' || *p == '/' || *p == ':') base = p + 1;
    int len = snprintf(t.path, sizeof t.path, "%s/", getenv("RN_MOVIES") ? getenv("RN_MOVIES") : MOVIES);
    for (const char *p = base; *p && *p != '.' && len < (int)sizeof t.path - 5; p++) t.path[len++] = (char)tolower((unsigned char)*p);
    snprintf(t.path + len, sizeof t.path - len, ".bkm");
    uint8_t h[64];
#ifndef __EMSCRIPTEN__
    t.f = fopen(t.path, "rb");
    if (t.f)
#endif
    if (pack_read(&t, 0, h, 64) && !memcmp(h, "BKM1", 4) && u32(h + 4) == 1) {
        t.frames = u32(h + 8); t.w = u32(h + 12); t.h = u32(h + 16); t.num = u32(h + 20); t.den = u32(h + 24);
        t.rate = u32(h + 28); t.ch = u32(h + 32); t.samples = u32(h + 36);
        t.v_off = u32(h + 40); t.v_len = u32(h + 44);
    }
    if (!t.frames || !t.num || !t.den) {
        rn_log("bink: BinkOpen(%s, %08x) -> NULL: no pack %s (tools/bink2.py)", name, flags, t.path);
        movie_free(&t);
        return 0;
    }
    // Sound plays when a sound system was set and BINKSNDTRACK did not select zero tracks (the game's no-sound case).
    int sound = t.rate == 44100 && snd_open && !((flags & BINKSNDTRACK) && !snd_tracks);
    uint32_t a_len = u32(h + 52);
    if (sound && (!(t.sound = malloc(a_len)) || !pack_read(&t, u32(h + 48), t.sound, a_len))) {
        rn_log("bink: %s: the soundtrack (%u bytes) could not be read: no sound", t.path, a_len);
        sound = 0;
    }
    if (sound) t.audio = plm_audio_create_with_buffer(plm_buffer_create_with_memory(t.sound, a_len, 0), 1);
    t.chunk = malloc(CHUNK);
    t.bgra = malloc((size_t)t.w * t.h * 4);
    t.skip = movie_skipped(base);
    uint32_t g = guest_alloc(B_SIZE);
    uint32_t f[] = {t.w, t.h, t.frames, 1, 0, t.num, t.den};
    memcpy(c->mem + g, f, sizeof f);
    memcpy(c->mem + g + B_OPENFLAGS, &flags, 4);
    t.guest = g;
    pthread_mutex_lock(&amx);
    *m = t;
    video_start(m);                         // its load callback holds the slot, not t
    m->t0 = now_us();
    pthread_mutex_unlock(&amx);
    // BinkOpenDirectSound(0) makes Bink create its own DirectSound: the movie at boot plays before the game's DirectSoundCreate.
    if (sound) dsound_start();
    rn_log("bink: BinkOpen(%s, %08x) -> %08x: %s, %u frames %ux%u at %u/%u fps, sound %s%s", name, flags, g, m->path, m->frames,
           m->w, m->h, m->num, m->den, sound ? "on" : "off", m->skip ? " (RN_MOVIE_SKIP: first picture, then the end)" : "");
    return g;
}

static uint32_t BinkClose_(Ctx *c) {
    Movie *m = movie_of(c, ARG(0));
    if (!m) return 0;
    rn_log("bink: BinkClose(%08x): frame %u of %u (%u late ones skipped), %u of %u sound samples played", m->guest,
           ld(c, m->guest + B_FRAMENUM, 4), m->frames, m->skipped, m->played, m->samples);
    pthread_mutex_lock(&amx);
    Movie t = *m;
    memset(m, 0, sizeof *m);
    pthread_mutex_unlock(&amx);
    movie_free(&t);
    guest_free(t.guest);
    return 0;
}

// Decodes frame FrameNum into the movie's picture.
static uint32_t BinkDoFrame_(Ctx *c) {
    Movie *m = movie_of(c, ARG(0));
    if (!m) return 0;
    uint32_t fn = ld(c, m->guest + B_FRAMENUM, 4);
    if (fn < m->decoded) { plm_video_destroy(m->video); video_start(m); }   // backwards: decode again from the start
    plm_frame_t *f = NULL;
    while (m->decoded < fn && (f = plm_video_decode(m->video))) m->decoded++;
    if (f) plm_frame_to_bgra(f, m->bgra, (int)m->w * 4);
    else if (m->decoded < fn) ONCE("bink: the video stream ended at frame %u of %u", m->decoded, m->frames);
    st(c, m->guest + B_LASTFRAMENUM, fn, 4);
    return 0;
}

static uint32_t BinkNextFrame_(Ctx *c) {
    Movie *m = movie_of(c, ARG(0));
    if (!m) return 0;
    uint32_t fn = ld(c, m->guest + B_FRAMENUM, 4) + 1;
    if (m->skip) { st(c, m->guest + B_FRAMENUM, m->frames, 4); return 0; }   // RN_MOVIE_SKIP: nothing left to wait for
    // With a soundtrack the sound is the clock: a picture that is already late is skipped (still decoded by the next
    // BinkDoFrame, never drawn), so a slow renderer keeps lip sync. The loop's end, FrameNum == Frames, stays reachable.
    uint64_t due = (now_us() - m->t0) * m->num / (1000000ull * m->den) + 1;
    if (m->audio && fn <= m->frames && due > fn) { m->skipped += (uint32_t)((due < m->frames ? due : m->frames) - fn); fn = due < m->frames ? (uint32_t)due : m->frames; }
    st(c, m->guest + B_FRAMENUM, fn > m->frames ? 1 : fn, 4);
    static int log = -1;
    if (log < 0) log = getenv("RN_BINKLOG") != NULL;
    if (log && fn % 100 == 0)
        rn_log("bink: frame %u of %u at %.2f s of the movie (due %.2f s)", fn, m->frames, (now_us() - m->t0) / 1e6,
               (fn - 1) * (double)m->den / m->num);
    return 0;
}

// 1 while frame FrameNum is not due yet.
static uint32_t BinkWait_(Ctx *c) {
    Movie *m = movie_of(c, ARG(0));
    if (!m) return 0;
    uint64_t fn = ld(c, m->guest + B_FRAMENUM, 4);
    if (m->skip) return 0;
    return now_us() < m->t0 + (fn - 1) * 1000000ull * m->den / m->num;
}

// BinkCopyToBufferRect(bnk, dest, destpitch, destheight, destx, desty, srcx, srcy, srcw, srch, flags): the source rect
// of the current picture to dest at (destx, desty), in the surface type of flags & 15 (RAD BINKSURFACE*).
static uint32_t BinkCopyToBufferRect_(Ctx *c) {
    Movie *m = movie_of(c, ARG(0));
    if (!m) return 0;
    uint32_t dest = ARG(1), pitch = ARG(2), dh = ARG(3), dx = ARG(4), dy = ARG(5), sx = ARG(6), sy = ARG(7), sw = ARG(8),
             sh = ARG(9), flags = ARG(10), type = flags & 15;
    static const int bpp[16] = {1, 3, 3, 4, 4, 4, 4, 2, 2, 2, 2, 2, 2};
    ONCE("bink: BinkCopyToBufferRect surface type %u, pitch %u (first call)", type, pitch);
    if (type == 0 || type > 12) { rn_halt(c, "bink: surface type %u (flags %08x) not handled", type, flags); return 0; }
    if (sx >= m->w || sy >= m->h) return 0;
    if (sw > m->w - sx) sw = m->w - sx;
    if (sh > m->h - sy) sh = m->h - sy;
    if (dh && sh > dh - dy) sh = dh > dy ? dh - dy : 0;
    for (uint32_t y = 0; y < sh; y++) {
        const uint8_t *s = m->bgra + ((size_t)(sy + y) * m->w + sx) * 4;
        uint8_t *d = c->mem + dest + (dy + y) * pitch + dx * bpp[type];
        for (uint32_t x = 0; x < sw; x++, s += 4) {
            uint32_t b = s[0], g = s[1], r = s[2];
            switch (type) {
            case 1: d[0] = b; d[1] = g; d[2] = r; d += 3; break;                       // 24: B G R
            case 2: d[0] = r; d[1] = g; d[2] = b; d += 3; break;                       // 24R
            case 3: case 5: d[0] = b; d[1] = g; d[2] = r; d[3] = 255; d += 4; break;  // 32 / 32A: B G R X|A
            case 4: case 6: d[0] = r; d[1] = g; d[2] = b; d[3] = 255; d += 4; break;  // 32R / 32RA
            default: {
                uint32_t v;
                if (type == 7) v = 0xf000 | (r >> 4) << 8 | (g >> 4) << 4 | b >> 4;          // 4444
                else if (type == 8) v = 0x8000 | (r >> 3) << 10 | (g >> 3) << 5 | b >> 3;    // 5551
                else if (type == 9) v = (r >> 3) << 10 | (g >> 3) << 5 | b >> 3;             // 555
                else if (type == 10) v = (r >> 3) << 11 | (g >> 2) << 5 | b >> 3;            // 565
                else if (type == 11) v = (r >> 2) << 10 | (g >> 3) << 5 | b >> 3;            // 655
                else v = (r >> 2) << 10 | (g >> 2) << 4 | b >> 4;                             // 664
                d[0] = (uint8_t)v; d[1] = (uint8_t)(v >> 8); d += 2;
            }
            }
        }
    }
    return 0;
}

static uint32_t BinkSetSoundSystem_(Ctx *c) { snd_open = ARG(0); (void)ARG(1); return 1; }
static uint32_t BinkSetSoundTrack_(Ctx *c) { snd_tracks = ARG(0); return 0; }
// Bink calls the open function it was handed; the game only passes its address (0x10024346).
static uint32_t BinkOpenDirectSound_(Ctx *c) { rn_halt(c, "bink: BinkOpenDirectSound called (the game only passes its address)"); return 0; }

void bink_mix(float *out, uint32_t n) {
    pthread_mutex_lock(&amx);
    for (int k = 0; k < 4; k++) {
        Movie *m = &movies[k];
        if (!m->guest || !m->audio) continue;
        for (uint32_t i = 0; i < n && m->played < m->samples; i++, m->played++) {
            if (m->pcm_at >= m->pcm_n) {
                plm_samples_t *s = plm_audio_decode(m->audio);
                if (!s) { m->played = m->samples; break; }
                m->pcm = s->interleaved; m->pcm_n = s->count; m->pcm_at = 0;
            }
            out[2 * i] += m->pcm[2 * m->pcm_at];
            out[2 * i + 1] += m->pcm[2 * m->pcm_at + 1];
            m->pcm_at++;
        }
    }
    pthread_mutex_unlock(&amx);
}

const Api bink_apis[] = {
    {"binkw32.dll", "_BinkOpen@8", 2, BinkOpen_},
    {"binkw32.dll", "_BinkClose@4", 1, BinkClose_},
    {"binkw32.dll", "_BinkDoFrame@4", 1, BinkDoFrame_},
    {"binkw32.dll", "_BinkNextFrame@4", 1, BinkNextFrame_},
    {"binkw32.dll", "_BinkWait@4", 1, BinkWait_},
    {"binkw32.dll", "_BinkCopyToBufferRect@44", 11, BinkCopyToBufferRect_},
    {"binkw32.dll", "_BinkSetSoundSystem@8", 2, BinkSetSoundSystem_},
    {"binkw32.dll", "_BinkSetSoundTrack@8", 2, BinkSetSoundTrack_},
    {"binkw32.dll", "_BinkOpenDirectSound@4", 1, BinkOpenDirectSound_},
};
const int bink_api_count = sizeof bink_apis / sizeof bink_apis[0];

int bink_snap_save(FILE *f) {
    for (int k = 0; k < 4; k++) if (movies[k].guest) { rn_log("snap: a movie is open"); return 0; }
    fwrite(&snd_open, sizeof snd_open, 1, f); fwrite(&snd_tracks, sizeof snd_tracks, 1, f);
    return 1;
}
int bink_snap_load(FILE *f) { return fread(&snd_open, sizeof snd_open, 1, f) == 1 && fread(&snd_tracks, sizeof snd_tracks, 1, f) == 1; }
