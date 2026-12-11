// Drives host/bink.c through its binkw32 thunks the way e2_d3d8_driver_mfc.dll 0x10024320 does (sequence, arguments,
// 256x256 texture tiles, BINKSURFACE32 | BINKCOPYALL), on a fake guest memory and a fake clock. Writes frames 1, middle and
// last as PPM plus the mixed soundtrack as WAV, for tools/bink2.py check.
//   clang -O2 -Ihost tools/bink_harness.c -o build/movies/bink_harness && build/movies/bink_harness startup previously credits
#include <stdarg.h>
#include "../host/bink.c"

static uint64_t fake_us;
uint64_t now_us(void) { return fake_us; }
void rn_log(const char *fmt, ...) { va_list a; va_start(a, fmt); vprintf(fmt, a); va_end(a); putchar('\n'); }
void rn_halt(Ctx *c, const char *fmt, ...) { (void)c; va_list a; va_start(a, fmt); vprintf(fmt, a); va_end(a); puts(" (halt)"); exit(1); }
static uint32_t brk_ = 0x14000000u;
uint32_t guest_alloc(uint32_t size) { uint32_t p = brk_; brk_ += (size + 15) & ~15u; return p; }
void guest_free(uint32_t p) { (void)p; }
void dsound_start(void) {}   // the harness mixes by hand (mix_to)

static Ctx C;
static uint32_t call(const char *name, int n, ...) {
    const Api *a = NULL;
    for (int k = 0; k < bink_api_count; k++) if (!strcmp(bink_apis[k].name, name)) a = &bink_apis[k];
    if (!a || a->nargs != n) { printf("no thunk %s/%d\n", name, n); exit(1); }
    uint32_t sp = 0x3f0000;
    va_list v; va_start(v, n);
    st(&C, sp, 0xdeadbeef, 4);
    for (int k = 0; k < n; k++) st(&C, sp + 4 + 4 * k, va_arg(v, uint32_t), 4);
    va_end(v);
    C.r[ESP] = sp;
    return a->fn(&C);
}

enum { TILE = 256 };
static uint32_t tiles[64], ntx, nty, W, H;
static void copy_tiles(uint32_t b) {         // 0x10024250: BinkDoFrame, then one BinkCopyToBufferRect per locked tile
    call("_BinkDoFrame@4", 1, b);
    for (uint32_t ty = 0; ty < nty; ty++)
        for (uint32_t tx = 0; tx < ntx; tx++) {
            uint32_t sx = tx * TILE, sy = ty * TILE, sw = W - sx < TILE ? W - sx : TILE, sh = H - sy < TILE ? H - sy : TILE;
            call("_BinkCopyToBufferRect@44", 11, b, tiles[ty * ntx + tx], TILE * 4, H, 0, 0, sx, sy, sw, sh, 3u | BINKCOPYALL);
        }
}
static void save(const char *name, uint32_t fn) {   // reassemble the tiles (B G R X) into an RGB PPM
    char p[256]; snprintf(p, sizeof p, "build/movies/harness/%s_%05u.ppm", name, fn);
    FILE *f = fopen(p, "wb"); fprintf(f, "P6\n%u %u\n255\n", W, H);
    for (uint32_t y = 0; y < H; y++)
        for (uint32_t x = 0; x < W; x++) {
            const uint8_t *s = C.mem + tiles[(y / TILE) * ntx + x / TILE] + (y % TILE) * TILE * 4 + (x % TILE) * 4;
            uint8_t rgb[3] = {s[2], s[1], s[0]}; fwrite(rgb, 1, 3, f);
        }
    fclose(f);
}
static FILE *wav; static uint32_t wav_frames;
static uint64_t mixed;
static void mix_to(uint64_t us) {            // the dsound mixer thread: 256-frame quanta up to the clock
    float out[512]; int16_t s[512];
    while (mixed < us * 44100 / 1000000) {
        memset(out, 0, sizeof out);
        bink_mix(out, 256);
        for (int k = 0; k < 512; k++) s[k] = (int16_t)lrintf(fmaxf(-1, fminf(1, out[k])) * 32767);
        fwrite(s, 4, 256, wav); wav_frames += 256; mixed += 256;
    }
}

int main(int argc, char **argv) {
    C.memsz = 0x20000000u;
    C.mem = calloc(1, C.memsz);
    system("mkdir -p build/movies/harness");
    for (int i = 1; i < argc; i++) {
        const char *name = argv[i];
        char p[256]; snprintf(p, sizeof p, "build/movies/harness/%s.wav", name);
        wav = fopen(p, "wb"); fwrite((char[44]){0}, 1, 44, wav); wav_frames = 0; mixed = 0; fake_us = 0;
        uint32_t gname = 0x12000, track = 0x3f8000;
        snprintf((char *)C.mem + gname, 64, "movies\\%s.bik", name);
        st(&C, track, 0, 4);
        call("_BinkSetSoundSystem@8", 2, 0xe0000100u, 0);   // the IAT value of BinkOpenDirectSound, param 0
        call("_BinkSetSoundTrack@8", 2, 1, track);          // the soundtrack branch (0x10024362)
        uint32_t b = call("_BinkOpen@8", 2, gname, 0x4000);
        if (!b) return 1;
        W = ld(&C, b + 0, 4); H = ld(&C, b + 4, 4);
        uint32_t frames = ld(&C, b + 8, 4), mid = (frames + 1) / 2, waits = 0, shown = 0;
        ntx = (W + TILE - 1) / TILE; nty = (H + TILE - 1) / TILE;
        for (uint32_t k = 0; k < ntx * nty; k++) tiles[k] = guest_alloc(TILE * TILE * 4);
        copy_tiles(b); shown++; save(name, 1);
        call("_BinkNextFrame@4", 1, b);
        while (ld(&C, b + 12, 4) != ld(&C, b + 8, 4)) {
            mix_to(fake_us);
            if (call("_BinkWait@4", 1, b)) { waits++; fake_us += 500; continue; }
            uint32_t fn = ld(&C, b + 12, 4);
            copy_tiles(b); shown++;
            if (fn == mid) save(name, fn);
            call("_BinkNextFrame@4", 1, b);
        }
        // The game stops here, FrameNum == Frames, with frame Frames never drawn. One more BinkDoFrame (outside the
        // game's sequence) checks the last picture too.
        copy_tiles(b); save(name, frames);
        Movie *m = movie_of(&C, b);
        uint32_t extra = 0;
        while (plm_video_decode(m->video)) extra++;
        mix_to(fake_us + 2000000);                          // 2 s past the end: the soundtrack must have run out
        printf("harness %s: Frames %u, drawn by the game sequence %u, decoded %u, pictures past Frames %u, waits %u, "
               "sound %u of %u samples = %.4f s, video %.4f s\n", name, frames, shown, m->decoded, extra, waits, m->played,
               m->samples, m->played / 44100.0, (double)frames * m->den / m->num);
        call("_BinkClose@4", 1, b);
        uint32_t data = wav_frames * 4, riff = 36 + data;
        uint8_t h[44] = "RIFF....WAVEfmt \x10\0\0\0\x01\0\x02\0\x44\xac\0\0\x10\xb1\x02\0\x04\0\x10\0data";
        memcpy(h + 4, &riff, 4); memcpy(h + 40, &data, 4);
        fseek(wav, 0, SEEK_SET); fwrite(h, 1, 44, wav); fclose(wav);
    }
    return 0;
}
