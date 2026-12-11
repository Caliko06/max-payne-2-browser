#!/usr/bin/env python3
# Randomized player sessions for web/player.mjs: menu noise, reloads, New Game, combat, quicksave/quickload, pause menus.
# Usage: python3 tools/chaos.py <seed> > s.txt; node web/player.mjs <url> s.txt chaos<seed>   (tools/chaos.sh runs several)
import random, sys
seed=int(sys.argv[1]); r=random.Random(seed)
MENU=[276,318,359,400,442,484,526,567]   # How to Play, Resume, New Game, Load, Save, Previously, Options, Credits (Quit 608 skipped)
out=[f"# chaos seed {seed}","wait 12000","shot menu"]
def menu_noise(n):
    for _ in range(n):
        k=r.random()
        if k<.45: out.append(f"click {r.randint(200,360)} {r.choice(MENU)+r.randint(-8,8)}")
        elif k<.6: out.append("key Escape")
        elif k<.7: out.append(f"key {r.choice(['Enter','ArrowDown','ArrowUp','Space','Backspace','Tab'])}")
        elif k<.8: out.append(f"click {r.randint(0,1023)} {r.randint(0,767)} {r.choice(['left','right'])}")
        else: out.append(f"wait {r.randint(100,2500)}")
    out.append("shot menunoise"); out.append("state")
menu_noise(r.randint(4,12))
if r.random()<.3: out += ["reload","wait 6000","shot afterreload"]
out += ["key Escape","wait 800","key Escape","wait 800", f"click 280 359", "wait 3000", "shot newgame", "control 90000", "shot control", "state"]
keys=['w','a','s','d']
for i in range(r.randint(60,110)):
    k=r.random()
    if k<.30: out.append(f"key {r.choice(keys)} {r.randint(80,1800)}")
    elif k<.42: out.append(f"mouse left {r.randint(30,900)}")
    elif k<.48: out.append(f"mouse right {r.randint(50,400)}")
    elif k<.58: out.append(f"look {r.randint(-400,400)} {r.randint(-150,150)}")
    elif k<.63: out.append(f"key {r.choice(['Shift','Space','Control','r','e','Tab','Enter','Backspace','q'])} {r.randint(60,500)}")
    elif k<.69: out.append(f"key {r.choice('1234567890')}")
    elif k<.74: out.append("key F5"); 
    elif k<.78: out += ["key F9","wait 2500","shot quickload","state"]
    elif k<.86:
        out += ["key Escape", f"wait {r.randint(200,1500)}", "shot pausemenu"]
        t=r.random()
        if t<.4: out.append("key Escape")
        else: out.append(f"click 280 {r.choice(MENU)}")
        out += [f"wait {r.randint(500,3000)}","shot afterpause","state"]
        if r.random()<.5: out += ["key Escape","wait 500","key Escape"]
    elif k<.90: out.append("reload"); out += ["wait 8000","shot reloadmid","state"]
    else: out.append(f"wait {r.randint(100,3000)}")
    if i%15==0: out.append(f"shot g{i}"); out.append("state")
out += ["wait 2000","shot end","state","opfs"]
print("\n".join(out))
