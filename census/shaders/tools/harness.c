// Decode, disassemble and translate each token file with MP1's host/sm1.c (unchanged), report what it refuses.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "sm1.h"
static void out(const char *l) { printf("    %s\n", l); }
int main(int argc, char **argv) {
    for (int a = 1; a < argc; a++) {
        FILE *f = fopen(argv[a], "rb"); uint32_t t[4096]; size_t n = fread(t, 4, 4096, f); fclose(f);
        Sm1 s = {0}; char err[256] = "";
        int r = sm1_decode(&s, t, (uint32_t)n, err, sizeof err);
        printf("%s: %s %s\n", argv[a], r ? "REFUSED" : "decoded", err);
        if (!r) { sm1_disasm(&s, out); char *w = sm1_wgsl(&s); printf("    wgsl bytes %zu\n", w ? strlen(w) : 0); free(w); }
    }
}
