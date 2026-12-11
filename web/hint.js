// Stuck hint (MP1 web/hint.js, maintainer 2026-12-08): after STUCK_S seconds in control without a story beat, one caption names the area
// of the level's next milestone (web/route.json = tools/ghost/exits.json, via MPFF.route) and a marker points at it. The marker needs no
// wasm change: MPFF.world reads the player (position, facing) and the level's named objects (triggers, with positions) from guest RAM;
// the route's trigger name "::room::t_x.t_activate" is the object "::room::t_x". The marker is a bearing in the player's facing (the
// camera follows it), an edge arrow when the target is off screen; no projection matrix. When the object is not found it is text only.
// There is no trigger state in MP2 (MP1's host/gamestate.c), so the progress signal is a proxy (INFERENCE):
// each stretch where the game takes the controls or runs a camera path (a cinematic, MPFF.read ctrl/camPath) counts as one milestone
// passed, the same order as the route's `ff` list; the caption names the target's place (NAMES below; unlisted -> the prettified room token).
// Nothing shows in menus, comics, cinematics, while the autopilot (MPFF.run) drives, or in a level without a route.
'use strict';
(() => {
  const STUCK_S = 45, TICK_MS = 250, SHOW_MS = 8000, BEAT_S = 1.5, MARK_MS = 15000, HFOV = 100 * Math.PI / 180;   // HFOV: assumed, only places the arrow
  const h = { state: 'off', level: '', passed: 0, idle: 0, away: 0, el: null, hideTimer: 0, text: '', mk: null, mkTimer: 0, target: null, mark: '' };
  window.MPHint = h;   // tests read state, idle, passed, text

  function el() {
    if (h.el) return h.el;
    const s = document.createElement('style');
    s.textContent = `#hint{position:fixed;left:50%;bottom:calc(14% + env(safe-area-inset-bottom));transform:translate(-50%,8px);z-index:20;
      max-width:80vw;padding:8px 16px;background:rgba(0,0,0,.72);border:1px solid var(--red,#c33);color:#fff;font:600 15px/1.3 system-ui,sans-serif;
      letter-spacing:.06em;text-align:center;pointer-events:none;opacity:0;transition:opacity .25s,transform .25s}
      #hint.on{opacity:1;transform:translate(-50%,0)}
      html[data-device="phone"] #hint{bottom:calc(22% + env(safe-area-inset-bottom));font-size:13px;padding:6px 12px}
      #hintmk{position:fixed;left:50%;top:38%;z-index:19;transform:translate(-50%,-50%);pointer-events:none;opacity:0;transition:opacity .25s;
        color:#fff;font:700 13px/1 system-ui,sans-serif;text-align:center;text-shadow:0 0 4px #000,0 0 2px #000}
      #hintmk.on{opacity:1}
      #hintmk i{display:block;font-style:normal;font-size:34px;line-height:1;color:var(--red,#e33);transform:rotate(var(--a,0deg))}
      html[data-device="phone"] #hintmk i{font-size:44px}
      @media (prefers-reduced-motion:reduce){#hint{transition:none}}`;
    document.head.appendChild(s);
    h.el = Object.assign(document.createElement('div'), { id: 'hint' });
    h.el.setAttribute('role', 'status');
    document.body.appendChild(h.el);
    return h.el;
  }

  // Plain-English place names for the route's targets (maintainer 2026-12-10). Key: the trigger without its event ("::room::t_x"), else
  // the room ("::room"). Sources: the level's own room/object names + build/guide walkthroughs (step order); "=" = a full sentence
  // (the target is an enemy or object that must die, not a place). Anything unlisted falls back to a prettified room token.
  const NAMES = {
    '03_First_Hospital': { '::intensive': 'the intensive care ward', '::surgery_area': 'the surgery area', '::lobby': 'the lobby', '::morgue': 'the morgue' },
    '04_Warehouse': { '::hall01': 'the main hall', '::workshop': 'the workshop', '::backside': 'the back of the warehouse' },
    '05_First_Vodka': { '::15_lobbybar': 'the lobby bar', '::17_endroom': 'the last room' },
    '06_First_Dream': { '::10_Interrogation::Interrogation_Master': '=Kill everyone in the interrogation room.', '::10_Interrogation': 'the interrogation room' },
    '07_Maxs_Apartment': { '::basement': 'the basement', '::End_Room01': 'the end room' },
    '07_Maxs_Apartment_B': { '::hall': 'the hallway', '::yard::t_enemies02': '=Clear the enemies in the yard.', '::yard': 'the yard' },
    '08_First_Address_Unknown': { '::monas_place': "a door inside Mona's place" },
    '09_Upper_East_Side': { '::floor23': 'floor 23', '::shaft2': 'the elevator in the shaft' },
    '10_Police_Station': { '::startroom::t_max_write_report': 'the report desk in the first room', '::startroom': 'the door out of the first room',
      '::entrance_to_cells': 'the entrance to the cells', '::cells': 'the cells', '::garage': 'the garage' },
    '11_Second_Address_Unknown': { '::noir_street_1': 'the street', '::reception_area': 'the reception area' },
    '12_Condemned_Building': { '::7_b_corridor03': 'the far corridor' },
    '12_Condemned_Building_B': { '::7_corridor_entrance': 'the corridor entrance' },
    '13_Construction_Site': { '::endroom': 'the last room' },
    '13_Construction_Site_B': { '::yard10': 'the yard', '::room12': 'the last room' },
    '13_Construction_Site_C': { '::second_yard': 'the red elevator in the second yard' },
    '14_Second_Dream': { '::15_endroom': 'the last room' },
    '15_Second_Hospital': { '::garage': 'the parking garage' },
    '16_Second_Vodka': { '::15_back': 'the back hallway' },
    '17_Crackhouse': { '::StartRoom_cine': 'the starting room', '::alley_last05': 'the end of the alley' },
    '18_Gognittis_Lot': { '::Backstreet': 'the back street' },
    '19_Third_Address_Unknown': { '::backdrops_vortex': 'the burning area' },
    '20_Third_Dream': { '::10_end_corridor': 'the end of the corridor' },
    '21_The_Manor': { '::entrance': 'the detonator at the manor entrance', '::backyard': 'the backyard' },
    '21_The_Manor_B': { '::end_combat': '=Finish the final fight.' },
  };
  const pretty = r => { const w = r.replace(/^\d+_/, '').replace(/_/g, ' ').replace(/\s*\d+$/, '').toLowerCase().trim(); return /[a-z]{3}/.test(w) ? 'the ' + w : ''; };
  const place = (level, t) => {
    const k = String(t || '').replace(/\.[^.:]*$/, ''), room = (k.match(/^(::[^:]+)/) || [])[1] || '', m = NAMES[level] || {};
    return m[k] || Object.keys(m).filter(x => k.startsWith(x + '::')).sort((a, b) => b.length - a.length).map(x => m[x])[0] || m[room] || pretty(room.slice(2));
  };
  // The caption for a route step: a place -> "Lost? Head for the surgery area." / "Lost? This chapter ends at the morgue."
  const caption = (level, t, exit) => {
    const p = place(level, t);
    if (p[0] === '=') return 'Lost? ' + p.slice(1);
    return exit ? 'Lost? This chapter ends at ' + (p || 'the exit') + '.' : 'Lost? Head for ' + (p || 'the next area') + '.';
  };
  h.caption = caption;
  function nextOf(level) {
    const r = window.MPFF?.route?.(level);
    if (!r) return null;
    const ff = r.ff || [];
    const st = h.passed < ff.length ? ff[h.passed] : r.send?.length ? { t: (r.exit || [])[0], exit: true } : null;
    return st ? { exit: !!st.exit, t: st.t } : null;
  }
  function hide() {
    clearTimeout(h.hideTimer);
    h.hideTimer = 0;
    if (h.el) h.el.classList.remove('on');
    clearInterval(h.mkTimer); h.mkTimer = 0;
    if (h.mk) h.mk.classList.remove('on');
  }
  // ---- the marker ------------------------------------------------------------------------------------------------------------------
  // The trigger object of a route step: "::room::t_x.t_activate" -> "::room::t_x"; an exit "::room::camera4.start" -> the camera object.
  function findTarget(level, t) {
    const w = window.MPFF?.world?.(true);
    if (!w || w.level !== level || !t) return null;
    const want = String(t).replace(/\.[^.:]*$/, '');
    const o = w.objs.find(x => x.name === want) || w.objs.find(x => x.name.startsWith(want + '::'));
    return o ? { name: o.name, pos: o.pos } : null;
  }
  function mkEl() {
    if (h.mk) return h.mk;
    h.mk = Object.assign(document.createElement('div'), { id: 'hintmk' });
    h.mk.innerHTML = '<i>\u25B2</i><b></b>';
    document.body.appendChild(h.mk);
    return h.mk;
  }
  // Bearing of the target in the player's facing: yaw error (+ = to the right) -> arrow rotation and screen x (clamped to the edges).
  function bearing(w, p) {
    const dx = p[0] - w.pos[0], dz = p[2] - w.pos[2], d = Math.hypot(dx, dz);
    const f = w.fwd, r = w.right;
    const yaw = Math.atan2(dx * r[0] + dz * r[2], dx * f[0] + dz * f[2]);     // 0 = straight ahead, +90 deg = right
    const x = 0.5 + 0.5 * Math.max(-1, Math.min(1, Math.tan(Math.max(-1.45, Math.min(1.45, yaw))) / Math.tan(HFOV / 2)));
    const ahead = Math.abs(yaw) < HFOV / 2;
    return { d, dy: p[1] - w.pos[1], yaw, x: ahead ? x : yaw > 0 ? 0.94 : 0.06, ahead };
  }
  function markTick() {
    const w = window.MPFF?.world?.(false);
    if (!w || !h.target || w.level !== h.level) return;
    const b = bearing(w, h.target.pos), m = mkEl();
    // ahead: a pointer down onto the spot (screen x from the bearing); off screen: an arrow on that edge, turned toward the target
    const deg = b.ahead ? 180 : b.yaw > 0 ? (Math.abs(b.yaw) > Math.PI * 0.75 ? 135 : 90) : (Math.abs(b.yaw) > Math.PI * 0.75 ? -135 : -90);
    m.style.left = (b.x * 100).toFixed(1) + '%';
    m.firstChild.style.setProperty('--a', deg + 'deg');
    const lab = Math.abs(b.dy) > 2.5 ? (b.dy > 0 ? ' UP' : ' DOWN') : '';
    m.lastChild.textContent = b.d < 3 ? 'HERE' : Math.round(b.d) + ' M' + lab;
    h.mark = `${b.d.toFixed(1)}m yaw ${(b.yaw * 57.2958).toFixed(0)} x ${b.x.toFixed(2)} ${deg}`;
    m.classList.add('on');
  }
  function setState(next) {
    if (h.state === next) return;
    if (h.state === 'shown') hide();
    h.state = next;
  }
  let last = 0;
  function tick() {
    const now = performance.now(), dt = last ? Math.min((now - last) / 1000, 1) : 0;
    last = now;
    const F = window.MPFF;
    let s = null;
    try { s = F?.read?.(); } catch {}
    if (!s || s.mode !== 'game' || !s.level) { setState('off'); if (s && s.mode !== 'game') h.idle = 0; return; }
    if (s.level !== h.level) { setState('off'); Object.assign(h, { level: s.level, passed: 0, idle: 0, away: 0 }); }
    if (F.state?.state === 'running') { h.idle = 0; setState('off'); return; }
    const free = !s.pend && !s.next && s.ctrl && !s.camPath;
    if (!free) {                                   // a cinematic or a load: a beat of the story, the clock restarts
      h.away += dt; h.idle = 0; setState('off');
      return;
    }
    if (h.away >= BEAT_S) h.passed++;
    h.away = 0;
    h.idle += dt;
    const n = h.idle >= STUCK_S ? nextOf(s.level) : null;
    if (!n) { setState(h.idle >= STUCK_S ? 'off' : 'counting'); return; }
    if (h.state !== 'shown') {
      h.text = caption(s.level, n.t, n.exit);
      el().textContent = h.text;
      el().classList.add('on');
      h.state = 'shown';
      h.target = findTarget(s.level, n.t);
      if (h.target) { markTick(); h.mkTimer = setInterval(markTick, 100); }
      h.hideTimer = setTimeout(() => { hide(); h.idle = STUCK_S - 15; h.state = 'counting'; }, h.target ? MARK_MS : SHOW_MS);   // again in 15 s if still stuck
    }
  }
  setInterval(tick, TICK_MS);
})();
