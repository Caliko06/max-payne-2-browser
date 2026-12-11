# Gameplay, proved from guest state

What a player does must be true in the running guest, not inferred from a screenshot. `tools/gameplay/probe.mjs` drives
one level with the player's own inputs (keys, mouse counts, buttons into `web/input.js`'s ring), reads the game from
guest RAM, and writes `states.tsv` (one row per sample), `foes.tsv` (one row per character per sample), `report.json`,
`run.log` and screenshots. `web/player.mjs`'s warm session is the same idea with a boot once: a probe costs seconds.

## Offsets read (with their proof)

| Field | Address | Proof |
|---|---|---|
| active mode, time update | `[theApp 0x556738 +0xa8] +0x19`, mode `+0x72` | `X_ModeBase::accessTimeUpdate` 0x11a0d640 returns `this+0x72` |
| time scaler, scaled dt/abs, real dt/abs, frame | update `+0xc`, `+4`, `+8`, `+0x10`, `+0x14`, `+0x18` | `X_TimeUpdate` getters 0x10e01480/450/460/490/4a0/4b0; `update` 0x10e01420 |
| player, character list | `[GM+0x10a8]+4`, node `[GM+0x10c4]`, char `[node+0xc]` | ghost.mjs (0x451a1b, 0x4518f1..) |
| character position, rotation, name, room | `+0x5c`, `+0x38` (row 2 = forward), `+0x94`, `+0x34` | ghost.mjs (0x11401aa0, 0x11401420, 0x11401440) |
| health, dead, hidden, drawn | `+0x28a`, `+0x15c`, `+0x15d`, `+0x90` | ghost.mjs (0x1200de10, 0x1200e230, 0x1200d7a0, 0x114014b0) |
| weapon id | `+0x1e2+0x92` | `X_CharacterProperties::getCurrentWeapon` 0x12055a00 |
| secondary id, in use, melee id | `+0x1e2+0x9a`, `+0x9e`, `+0xa2` | getters 0x12055a40/0x12055a60/0x12055a80 |
| clip ammo | `[C+0x2dc]` arsenal, `[arsenal+8]` inventory, `+0x13c` and `+0x1fc+0x13c` | `X_WeaponArsenal::getAmmoInClips` 0x120799d0, `FUN_1207cb20` |

## What was proved (release b2a3980, server 5395)

| System | State evidence | Where |
|---|---|---|
| Enemies see, move, shoot | 13 foes at control; the nearest advanced 29.5 m and held at 13 m; 96 shots (enemy clip 5→4→…), 59 hits on the player (250→1.6 hp under god) | `build/gameplay/fight_s01b/`, `ai_s01/` |
| Enemies die, ragdoll | 2 kills: hp 60→0; the corpse then slid 3.0 m and fell 0.76 m (y 5.97→5.21) over ~3 s before settling | `build/gameplay/fight_s01b/foes.tsv` |
| Every primary weapon fires | 14/14 ids 1..14: clip before/after every shot (e.g. sawed 2→1, sniper 5→4) | `build/gameplay/arms_s01/` |
| Reload | without cheats: mp5 28→30 in 1.5 s, M4 28→30 in 1.8 s, beretta 15→16 | `build/gameplay/reload_raw/` |
| Switch | slot keys 2..6 + confirm: dual eagle (4), striker (7), mp5 (10), M4 (12), dragunov (14); weapon bar screenshots | `build/gameplay/switch_s01/` |
| Melee | a foe at 1.69 m: F, hp 60→35→0 | `build/gameplay/melee2_s01/run.log` |
| Grenade, molotov | slot 1 + confirm equips secondary 22 (HUD "Grenade"), again 21 ("Molotov Cocktail"); a throw puts a grenade in the air, a molotov explodes; player hp 250→132.8→10.8 | `build/gameplay/throw3_s01/` |
| Bullet time | scaler 1.00→0.60; world dt 0.0100 vs real 0.0167; off → 1.00 | `build/gameplay/bt_s01/` |
| Shoot-dodge | scaler 0.20, world dt 0.0033; player dives 1.9 m laterally and lifts 0.65 m | `build/gameplay/bt_s01/` |
| Physics props | explosive ammo box shot 8 times: (-126.71,-15.70,124.21) → (-126.80,-15.38,125.04) | `build/gameplay/prop_s05/` |
| Scripted event | teleport to `::yard::wp_max` in 07_B: the van parent moved z 8.63→17.63 and its 11 door/tire/trigger children moved 9 m, matrices unchanged | `build/gameplay/van_07b.json` |
| Hearing | `AI_EnableSeeing(false)` on all foes; quiet 4 s = 1.19 m drift; one shot with `AI_EnableHearing(true)` = 5.43 m movement; the deaf arm lost the foe to respawn, so this is an A/B, not a full isolation | `build/gameplay/hearing_s01.json` |

Door prefab planes were crossed by the ghost's own path (07_B: `::1st_floor_corridor01` z -5.40 at y -9.03, the door at
z -5.5; `::3` → `::3rd_floor_corridor` at the door at z 26.1), and the 04 lift cutscene started at 446.7 s in
`build/ghost/sweep/04_Warehouse/report.json`; no door that failed to open was found.

## Reproduce

```
python3 build/release/current/web/serve.py game/mp2 5395
node tools/gameplay/probe.mjs --plan fight   --url 'http://127.0.0.1:5395/?level=01_Survival' --secs 90 --out build/gameplay/fight
node tools/gameplay/probe.mjs --plan arms    --url 'http://127.0.0.1:5395/?level=01_Survival' --out build/gameplay/arms
node tools/gameplay/probe.mjs --plan reloadRaw --url 'http://127.0.0.1:5395/?level=01_Survival' --out build/gameplay/reload
node tools/gameplay/probe.mjs --plan bt      --url 'http://127.0.0.1:5395/?level=01_Survival' --out build/gameplay/bt
node tools/gameplay/probe.mjs --plan prop    --url 'http://127.0.0.1:5395/?level=05_Survival' --out build/gameplay/prop
OBJ_RE='elevator|door|panel' node tools/gameplay/probe.mjs --plan objs --url 'http://127.0.0.1:5395/?level=07_Maxs_Apartment_B'
```

Warm session: `node web/player.mjs '<url>' serve:<port> tag &`, then `curl 127.0.0.1:<port> --data-binary $'control 200000'`
and an `eval` step. Script lines go through `window.rnScript`; an **unknown script method closes the game** (the engine's
own `X_Message` exception), so only methods the level scripts use are safe. `AI_EnableSeeing/Hearing/Perceiving` are
valid; `AI_StopScripting` is a console command, not a script method.

## Limits

- The hearing A/B is not a full isolation: survival foes respawn (new character pointer) and active ones keep their last
  order with senses off. A story enemy that does not respawn, in an open room, would settle it.
- Enemy "takes cover" was not read from AI state. The level sets `AI_SetTactic(CoverCombat)` (survival scripts); proving
  the tactic needs the per-character AI object offset, not yet located.
- B53 (ghost reaches the next chapter mostly by rescue) is still open; the failures seen are bot navigation/aim, not a
  gameplay fault found here.

## Oracle FAILs at chapter start, diagnosed (snapshot sweep, 2026-12-10; traces build/qa/snapsweep/*/oracle.json, reruns build/qa/rerun/*)
| Chapter / check | Verdict | Evidence |
|---|---|---|
| 21_The_Manor fire | probe | camPath `cp`=1 from 11.6 to 19.2 s (75 samples); the 0.8 s fire probe ran at 12.9 s inside it. Rerun with the probe waiting for cp=0: probe pressed at cp 0, M4 clip 29 -> 26 (3 rounds). `fire()` now ignores bursts that would begin under a camera path or pending load. |
| 15_Second_Hospital ai, dmg | probe | player unarmed (weapon 0) and never moved; `::startroom::cleaner` (16 rounds, 5.4 m) stays silent for 35 s. Walking up: silent at 1.5 m for 30 s, then at about 1.0 m it fires 4 rounds in 1 s (hp 250 -> 182) (`--plan ai --walk 1`). Scripted stealth foe, not a dead AI. Oracle now walks an unarmed player to 0.9 m of a drawn armed foe: ai PASS (acted at 6.7 s, fired 37), dmg PASS (11 hits, 195 hp). |
| 07_Maxs_Apartment dmg | UNKNOWN (not the immortal flag) | `sniper` (weapon 13, 27 m, 5 m up, vis false in 326/326 samples, yaw matches bearing to the player within 0.003 rad) drops its clip 22 times; player hp 250 throughout. Player flag +0x346 = 0 in every sample, and the 15 shots with +0x229 = 0 also did no damage, so immortality does not explain it. Reproduced in a second run: 22 shots, 0 hits. Player stands at a blinded window. Open: does the original sniper hit a still Max here (script?), or do bullets not reach the player (REA of the sniper bullet path). Probe left as FAIL. |

## Oracle on all 24 chapters, release engine r_180151f (snapshot start, 2026-12-10)
Three full sweeps (run3 = final code live, 2026-12-10 17:40; `oracle_sweep.mjs --snap --ckpt start`, K=4, 4.5 min each, release wasm md5 c85cee8b, snapshots from tools/qa/checkpoints.sh), then every
trace re-judged with the final `oracle_checks.mjs` (`node tools/gameplay/oracle_checks.mjs <oracle.json>`). Cells are run1/run2/run3: P PASS, F FAIL, - N/A.
Before (previous lane, one run): gate 24/0, sanity 23/0, fire 16/1, hit 4/0, kill 5/0, ai 4/1, dmg 3/2 (PASS/FAIL).
Live verdicts of the same runs, before the two judge fixes below: run1 ai 6/1 dmg 5/1, run2 ai 2/1 dmg 4/2.

| chapter | fire | hit | kill | ai | dmg | sanity | gate |
|---|---|---|---|---|---|---|---|
| 03_First_Hospital | -/-/- | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 04_Warehouse | P/P/P | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 05_First_Vodka | P/P/P | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 06_First_Dream | -/-/- | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 07_Maxs_Apartment | P/P/P | -/-/- | -/-/- | -/-/- | P/P/- | P/P/P | P/P/P |
| 07_Maxs_Apartment_B | P/P/P | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 08_First_Address_Unknown | P/P/P | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 09_Upper_East_Side | P/P/P | P/P/P | P/P/P | P/-/- | P/-/- | P/P/P | P/P/P |
| 10_Police_Station | -/-/- | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 11_Second_Address_Unknown | P/P/P | P/P/P | P/P/P | -/-/- | P/P/P | P/P/P | P/P/P |
| 12_Condemned_Building | P/P/P | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 12_Condemned_Building_B | P/P/P | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 13_Construction_Site | P/P/P | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 13_Construction_Site_B | P/P/P | -/-/- | -/-/- | P/P/P | P/P/P | P/P/P | P/P/P |
| 13_Construction_Site_C | P/-/- | -/-/- | P/-/- | -/-/- | -/-/- | P/-/- | P/P/P |
| 14_Second_Dream | -/-/- | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 15_Second_Hospital | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P | P/P/P | P/P/P |
| 16_Second_Vodka | P/-/P | P/-/P | -/-/- | P/-/P | -/-/- | P/-/P | P/P/P |
| 17_Crackhouse | P/P/P | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 18_Gognittis_Lot | P/-/- | P/-/- | P/-/- | P/-/- | -/-/- | P/-/- | P/P/P |
| 19_Third_Address_Unknown | P/P/P | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 20_Third_Dream | -/-/- | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |
| 21_The_Manor | P/P/P | P/-/- | P/P/P | P/-/P | F/F/P | P/P/P | P/P/P |
| 21_The_Manor_B | P/P/P | -/-/- | -/-/- | -/-/- | -/-/- | P/P/P | P/P/P |

| check | run1 P/F/N | run2 | run3 |
|---|---|---|---|
| fire | 18/0/6 | 15/0/9 | 16/0/8 |
| hit | 5/0/19 | 2/0/22 | 3/0/21 |
| kill | 5/0/19 | 3/0/21 | 3/0/21 |
| ai | 6/0/18 | 2/0/22 | 4/0/20 |
| dmg | 5/1/18 | 4/1/19 | 4/0/20 |
| sanity | 24/0/0 | 21/0/3 | 22/0/2 |
| gate | 24/0/0 | 24/0/0 | 24/0/0 |

| FAIL seen | Verdict | Evidence |
|---|---|---|
| 11_Second_Address_Unknown ai (run1) | probe | `::backdrops::e1` (pistol, 9.5 m, visible) was shot dead by the probe 3.2 s after the player stood still, clip 16 unchanged. Same state, player walking (`probe.mjs --plan ai --walk 1`, build/qa/walk11): e1 fires from 4.1 s (clip 16 -> 2 in 3.3 s) and Max loses 250 -> 105 hp. The shots that hurt Max in the oracle run came from `::backdrops::e2` (invisible, 22 m, 5 m up). `ai` now counts only undisturbed time (stops at the first hit by the probe) and needs `aiWithin` (10 s) of it before it can say "did not act" (11: N/A; a never-hurt still foe still FAILs, mutation on the trace below). |
| 09_Upper_East_Side ai, dmg (run2) | probe | the approaching `cleaner1` (weapon 6) was shot dead at 13 m, 8 s in, at the distance where it fires in run1 (fired from 15 m, 10 rounds). Same fix; mutation: trace with that foe never hurt -> ai FAIL, dmg FAIL ("armed foes in range, none fired"); real trace -> N/A. |
| 21_The_Manor dmg (run1, run2 FAIL; run3 PASS) | probe (ally-aimed rounds, fixed) + game fires fine, long-range misses are luck | Run3 live: player hit once from a long-range burst, 114.5 hp lost, 26 shots, PASS. Walk-up test (`probe.mjs --plan ai --walk 1`, build/qa/walk21 on the Air): Max is hit at 13 m and closer, hp 250 -> 154 -> 73 -> 15 -> 0 in 1.5 s. So the game damages the player in 21; the two FAILs were 24-round bursts from 22-26 m all missing a still player. The per-shot ratio is noisy at long range: not a game bug. |
| 07_Maxs_Apartment dmg | open (other lane) | run1 and run2 both PASS: sniper hit twice, 142 hp lost (6.2 per shot); the earlier run had 22 shots and 0 hits. Nondeterministic, recorded only. |
| 13_Construction_Site_C, 16_Second_Vodka, 18_Gognittis_Lot (run2) | NOT a restore bug: Max died, cp 1 is the death cam (QA snapshot taken mid-fight) | Restored 18 five times with no inputs (Mini, snapshot + wasm from the same QA build): hp 250 -> 135/158 -> 66/0 at 7-10 s, then `camPath` 1, `camState` 3, hp 0 until a key; shot at 21 s shows the overhead death cam, and after Space the on-screen text is "Press the quickload key (F9)... No game to load" (camPath back to 0). 13_C: control hp 250/118/184 across three probe restores at the same frame, once down to 26 (god rescue). So the "cp 1 + hp 0 for 46 s" window is a dead player waiting for a key, which the probe never presses; run1 survived because foes are nondeterministic. Not reachable by a player through reload (the boot snapshot is the menu); a player who dies sees the same screen as the original. Probe comment at probe.mjs:831 ("not a death") is wrong; the oracle should call hp 0 + cp 1 a death (N/A: player died), not wait it out. |

### 07_Maxs_Apartment sniper, script and one run (2026-12-10, no verdict yet)
- Level script (MP2_Levels_A.ras 07_Maxs_Apartment.ldb, strings): `FSM::sniper::sniper` alive sets target `::StartRoom::fsm_fire01` (a fire effect) and hides on `::yard` ledge; at `210_ends` the script does `AI_SetTarget(player); C_Teleport(::sniper::wp05); AI_StopScripting; AI_EnablePerceiving(false); AI_AddCommand(STAND, SHOOT)`. So a scripted shooter at the player is by design; hits are not excluded by the script. `::StartRoom::window_shield01::shield01..11` are the blinds, opened by `camera_spy` `open_shaders` (`pressed`). Sniper weapon spread 10, damage 71 (MP2_Init shooting.h); skin C04_BlackOps_A inaccuracy is in the shared DB, not read.
- `--plan sniper` (probe.mjs): still mortal Max, 25 s as-is then 25 s with shield01..11 hidden. One run: the sniper fired 0 rounds in both windows (clip 5, vis 0, 28.1 m), hp 250. Coordinator reports the sweep saw 2 hits (142 hp) and earlier runs 22 shots 0 hits: nondeterministic, so port bug vs original is UNKNOWN; ray-cast difftest not done.

## Kill cam (2026-12-10, box 18:47-19:00, branch mp2-killcam)
Question: does MP2 have a kill cam (slow-motion camera on a kill, e.g. the last foe of a fight) and does the port play it?

FACT (game data, MP2_Data.ras extracted with `tools/ras2.py`):
- The only data-driven "kill" camera is the sniper bullet cam. `55_BulletSniper_Player.txt` (projectile of weapon `268_Sniper.txt`, `P_CreateProjectile( BulletSniper_Player )` at frame 36) has two active `[Sniper]` messages: `MaxPayne_GameMode->GM_ChangeGlobalGameSpeed(0.01, 0.0 )` and `this->cam_animateparented( bullet_behind )`.
- The same two lines are commented out (`//`) in `55_BulletSniper_Enemy.txt`, `55_BulletDragunov_Player.txt` and `55_BulletDragunov_Enemy.txt`. No other projectile file has a `[Sniper]` block. So: player sniper rifle only, not the Dragunov, not enemies.
- `8_camerapaths.txt` `[bullet_behind]` (files\Bullet_Behind.kf2, 116 bytes) and `[bullet_Front]` (Bullet_Front.kf2, 2054 bytes, `BTPeakOnly`, not referenced by any projectile file): frame 0 hides the HUD, `gm_setplayercontrols(false)`, FOV 1.0, game speed 0.01; bullet_behind frame 20 speed 0.4 over 1.0 s, frame 23 FOV 1.4 over 0.4 s; exit restores controls, HUD, speed 1.0, FOV 1.0. (bullet_Front: speed back at frame 36, FOV at 32.)
- The death cam is separate: `8_camerapaths.txt` lines 444 and 709 use `files\player_death_cam.kf2` (12356 bytes, Player_Death_Cam.kf2); skins `maxpayne_nodeathcam` and `MaxPayne_*_NoDeathCam` (47_levels.txt) switch it off for scripted deaths. This is the cam seen at 18_Gognittis_Lot (camPath 1, camState 3).
- Code: the projectile constructors `X_GameObjectsMFC.dll` 0x12092250 (line 195) and 0x120929f0 (line 115, copy) loop `X_SharedDBProjectile::getSniperMessageCount/getSniperMessage` and queue each message into a per-projectile vector at `this+0x220` (the regular messages go to `this+0x20c`). `X_Character::cameraTargetUsesSniper` 0x1200dac0 and `setSniperZoomOn` 0x1200d6b0 are the zoom side.
- No string `killcam`, `lastenemy` or `last_enemy` in the exe, the 26 DLLs, MP2_Data.ras or the extracted level archives (strings and grep, Levels_A/B/C extracted to a scratch dir; the level .ldb files are compiled, so a script that calls `cam_animateparented( bullet_*)` by name would show as a string and none does: grep for `bullet_front|bullet_behind` in all level files found nothing).

INFERENCE: MP2 v1.01 has no "last enemy" or generic kill cam; the sniper-rifle bullet cam is the only one (the one in MP2 marketing, the bullet follows the shot). Which event consumes the `this+0x220` queue (on fire, on hit of a character, only while zoomed) was not read: UNKNOWN.

Port run (Air, release r_bc6c9ba, `tools/gameplay/probe.mjs --plan killcam`, 01_Survival, Chrome headless, port 5630, server pid killed after):
- Plan `killcam` = `fight` (aim at the nearest visible foe, hold fire) with `KC_WEAPON=<name>`; it logs every (camPath, camState, timescale<0.9, weapon) tuple.
- Beretta, 70 s (build/gameplay/kc_default on the Air): 1 foe hurt, 0 kills (foes 37 m away); not a test.
- Sniper (weapon id 13), god on, 75 s (kc_sniper2): clip 5 -> 0 (5 shots at 29-33 s), camPath 0 and camState 0 in all 1103 samples, game speed 1.0 in all samples (never < 0.9; the earlier non-sniper run shows min 0.31 only after Max died). The 5 shots did NOT hit First_enemy (hp 60 until 78 s; later hurts came from other fire), so the trigger condition (hit or fire) was not met: **the port shows no bullet cam on firing, hit not proven. Verdict: UNKNOWN, not yet "missing".**
- Death cam works (see the 18_Gognittis_Lot row above): proves camera paths and `cam_animateparented` machinery run in the port.

Next (one run, a patch only if it fails): sniper at a foe in range that is certain to be hit (`Enemy_xx->C_GetPosition` + teleport Max 8 m away, or `coder` wallhack-free spawn at the 07_Maxs_Apartment sniper level), read camPath 1 + scale 0.01 on the hit. If scale stays 1.0 on a confirmed sniper hit, look at who drains `this+0x220` (xrefs of 0x12092250 field +0x220) and at GM_ChangeGlobalGameSpeed in X_ModesMFC.

### 07_Maxs_Apartment sniper, 9 runs (2026-12-10, Air, release engine of the sweep, census/sniper07.tsv)
Verdict: not a ray-cast bug on this evidence. The sniper only fires once Max leaves his start spot (z 0.8) and stands at the window (z -0.9; first shot at 15.7-16.4 s, when the oracle plan starts walking): 3 of 4 runs there hit (2 hits each, 71-142 hp), 1 had 23 shots and 0 hits; at z -2.5 (2 runs) 1 shot, 0 hits. The sniper plan keeps Max still at z 0.8 and the sniper stays silent (0 shots in 3 runs, blinds as-is and hidden), so "0 shots" was the player's position, not a dead AI. Blinds are the slatted ones in every run (screenshot snap2/02_end.png: closed with gaps), never opened, so misses with closed blinds are design-compatible; hits with slats closed mean shots pass the gaps or the blinds do not block bullets (UNKNOWN which). A clear-LOS miss is NOT shown. Ray-cast difftest still not done.

## Bullet hit path difftest (2026-12-10, mp2-raydiff)

Question: do enemy shots at a still player all miss (07 sniper 22/0, 21 long range 24/0) because of a lifting bug?
Method: `tools/recomp/difftest.py` (lifted C vs Unicorn, 16 random cases per function, `RN_WARM_UC=1`), Ghidra corpus
`build/re/rea/{map,c}` of the main checkout. No browser.

Path found from evidence (Ghidra map tsv, callers and strings):
- Ray cast engine: `X_LineSegmentTest` / `X_FatLineSegmentTest` in X_PhysicalSimulationMFC (0x1162xxxx).
- Projectile mover: `FUN_1208fb40` (X_GameObjectsMFC) holds the string "X_Projectile::moveFromValidPositionToStartPosition():
  Out of room's bounding box" and calls `getCollisionDistance/getCollidingRigidBody`; `FUN_1208f4c0` calls
  `X_LevelRuntimeDynamicObject::bulletCollided`; `FUN_1208f6a0` calls `X_Character::causeDamage`.
- The exe's `FUN_004aa480` / `FUN_004a8220` also call the ray cast but are AI movement-network code (string "Building AI
  movement network"), not bullets: not tested.
- NOT identified: the single function that decides an AI shot's aim error / hit chance (no string names it). UNKNOWN.

Functions queued for difftest (image, address, role, evidence): X_PhysicalSimulationMFC 0x11623aa0 LineSegmentTest::findClosestPointOfCollision,
0x11623820 extractHitDetails, 0x116235c0 hasLineOfSight, 0x116246b0 findAllCollisions, 0x116231c0 LineSegment::getDistance,
0x11622850 minLineLine (x87 heavy), 0x11624f60 Fat::intersectTriangle (2725 B), 0x11625a10, 0x11625d00, 0x116260d0, 0x11626ac0,
0x11624b70 Fat::hasFatLineOfSight; X_GameObjectsMFC 0x12039040 causeDamage, 0x12038d40 getShootingStartPosition, 0x1206af80 Crosshair::update
(roles by Ghidra map names). Extra still to add: 0x1208fb40, 0x1208f4c0, 0x1208f6a0, 0x12095430.

Difftest result (19 functions, 16 random cases each, Unicorn oracle; stop kinds mem/import/ret/jump):
- Run 1 (the 15 queued above): 236 match, 4 skip_timeout, 0 mismatch, 15/15 functions compared.
- Run 2 (0x1208fb40, 0x1208f4c0, 0x1208f6a0, 0x12095430): 64 match, 0 mismatch.
- Limits: random inputs mostly stop early at a mem fault (171+52 of 304 stops) or a host import (49), only 27 reach `ret`, so deep
  triangle/ray math is only partly exercised; 205 x87 sites are ones the reference cannot judge (inexact flags); Unicorn shares
  QEMU's x87, so it is not real silicon. 4 cases timed out (not attributed to a function).

Verdict: no lifting bug found in these 19 functions (ruled out for them, within the limits above). Whether AI shots miss because of a
lifting bug elsewhere (the aim-error/hit-chance code was not found) is UNKNOWN.
