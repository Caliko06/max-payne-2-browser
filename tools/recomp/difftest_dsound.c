#include <assert.h>
#ifndef RN_DSOUND_IMPL
#define RN_DSOUND_IMPL "dsound.c"
#endif
#include RN_DSOUND_IMPL

Ctx *g_ctx;
Telem rn_telem;
uint64_t now_us(void) { return 1000000; }
void rn_halt(Ctx *c, const char *fmt, ...) { (void)c; (void)fmt; abort(); }
void rn_log(const char *fmt, ...) { (void)fmt; }
void dispatch_threads_report(void) {}

int main(int argc, char **argv) {
    if (argc != 4) {
        fprintf(stderr, "usage: %s default_hit_01.wav metal_hit_01.wav shell_ricochet_01.wav\n", argv[0]);
        return 2;
    }
    int failed = 0;
    static uint8_t mem[0x30000];
    Ctx c = {.mem = mem, .memsz = sizeof mem};
    g_ctx = &c;
    c.r[ESP] = 0x10000;
    st(&c, 0x10004, 0x10100, 4);
    st(&c, 0x10008, 0x10200, 4);
    st(&c, 0x10104, 1, 4);
    nobjs = 1;
    // Start each voice while the device queue is full but the new voice has yet to mix.
    for (int arg = 1; arg < argc; arg++) {
        uint8_t src[32768] = {0};
        FILE *f = fopen(argv[arg], "rb");
        assert(f);
        size_t len = fread(src, 1, sizeof src, f);
        fclose(f);
        uint32_t rate = 0, bytes = 0;
        const uint8_t *pcm = NULL;
        for (size_t p = 12; p + 8 <= len;) {
            uint32_t n;
            memcpy(&n, src + p + 4, 4);
            assert(p + 8 + n <= len);
            if (!memcmp(src + p, "fmt ", 4)) {
                assert(n >= 16 && src[p + 8] == 1 && src[p + 9] == 0);
                memcpy(&rate, src + p + 12, 4);
                assert(src[p + 10] == 1 && src[p + 11] == 0);
                assert(src[p + 22] == 8 && src[p + 23] == 0);
            }
            if (!memcmp(src + p, "data", 4)) { bytes = n; pcm = src + p + 8; }
            p += 8 + n + (n & 1);
        }
        assert(rate >= 2 && rate / 2 <= sizeof mem - 0x11000 && pcm);
        Obj *o = &objs[0];
        *o = (Obj){.iface=I_BUF, .guest=0x10100, .playing=1, .looping=1, .data=0x11000,
            .size=rate/2, .align=1, .channels=1, .bits=8, .rate=rate, .avail=rate/2, .unlocks=1};
        uint8_t *dst = mem + o->data;
        memset(dst, 128, o->size);
        uint32_t primed = bytes < o->size ? bytes : o->size;
        memcpy(dst, pcm, primed);
        mixed = clock_frames() + LEAD;
        assert(IDirectSoundBuffer_GetCurrentPosition(&c) == DS_OK);
        uint32_t play = ld(&c, 0x10200, 4);
        // sndmfc 0x10302e78 fills the distance from its tracker (zero) to play.
        uint32_t tail = bytes - primed < play ? bytes - primed : play;
        memcpy(dst, pcm + primed, tail);
        memset(dst + tail, 128, play - tail);
        for (int i = 0; i < 24; i++) mix(256);
        printf("%s ring=%u initial_play=%u first_6144_peak=%.6f\n", argv[arg], o->size, play, o->pout);
        if (play != 0 || o->pout <= 0) failed = 1;
    }
    return failed;
}
