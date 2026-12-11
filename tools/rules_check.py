#!/usr/bin/env python3
"""Repo rules as a pre-commit check (.git/hooks/pre-commit runs it), ported from RE-NFSU. Checks only what the commit adds.
1. MaxPayne2.exe in game/mp2 is the v1.01 exe (sha256). 2. Nothing staged under game/, ref/ or build/.
3. A new entry in tools/recomp/patches.py says why: inline comment or comment lines right above it.
4. Public text never carries the private words in .git/info/private-words (one per line; the file is not tracked).
Usage: python3 tools/rules_check.py  (exit 1 and one line per problem)."""
import hashlib, os, re, subprocess, sys

EXE = "game/mp2/MaxPayne2.exe"
EXE_SHA = "1e25cafc37174a607b58a38dfac796056f0f38f35d253b0b2d7677f9bd7bd010"


def git(*a):
    return subprocess.run(["git", *a], capture_output=True, text=True).stdout


def staged():
    files = [f for f in git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n") if f]
    added, cur, n = {}, None, 0
    for l in git("diff", "--cached", "-U0", "--diff-filter=ACMR").split("\n"):
        if l.startswith("+++ "):
            cur = l[6:] if l.startswith("+++ b/") else None
        elif l.startswith("@@"):
            n = int(re.search(r"\+(\d+)", l).group(1))
        elif l.startswith("+") and cur:
            added.setdefault(cur, []).append((n, l[1:]))
            n += 1
    return files, added


def main():
    os.chdir(git("rev-parse", "--show-toplevel").strip())
    files, added = staged()
    bad = []
    if os.path.exists(EXE) and hashlib.sha256(open(EXE, "rb").read()).hexdigest() != EXE_SHA:
        bad.append(f"{EXE} is not the v1.01 exe the lift is tied to")
    bad += [f"{f}: game/, ref/ and build/ stay out of git" for f in files if f.startswith(("game/", "ref/", "build/"))]
    src = git("show", ":tools/recomp/patches.py").split("\n") if "tools/recomp/patches.py" in added else []
    for n, t in added.get("tools/recomp/patches.py", []):
        if re.search(r"[{(]\s*[\"']addr[\"']\s*:", t) and "#" not in t:
            j = n - 2
            while j >= 0 and re.search(r"[\"']addr[\"']\s*:", src[j]) and "#" not in src[j]:
                j -= 1
            if j < 0 or not src[j].strip().startswith("#"):
                bad.append(f"tools/recomp/patches.py:{n}: patch without a why (inline comment or comment above)")
    pw = os.path.join(git("rev-parse", "--git-dir").strip(), "info/private-words")
    private = [w.strip() for w in open(pw)] if os.path.exists(pw) else []
    for f, lines in added.items():
        for n, t in lines:
            for w in private:
                if w and w.lower() in t.lower():
                    bad.append(f"{f}:{n}: private word in public text (use $HOME or a relative path)")
    for b in bad:
        print("rules_check:", b)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
