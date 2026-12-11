// The AI movement network of an MP2 level as the ghost walks it. MP2 keeps every position in one world frame (rooms carry
// no transform, unlike MP1), so the graph is the game's own: node i links to the node indices in its neighbour list
// (MaxPayne2.exe AI system, vtable 0x4f0c04, built from the level's X_LevelWaypoints by 0x4aecc0; layout in ghost.mjs MEM).
// Routes are shortest by distance (Dijkstra); a link the player cannot take is blocked by the driver and the route redone.

export function buildGraph(nodes) {
  const byIdx = new Map(nodes.map(n => [n.i, n]));
  const adj = new Map(nodes.map(n => [n.i, new Set()]));
  // A neighbour entry is the node index in the low 16 bits; bits 16+ flag special links (0x20 on 52 of the 07B links, all
  // between 1st_floor_corridor01 and corridor02 / within corridor01: door links, by where they are).
  for (const n of nodes) for (const v of n.nb) { const j = v & 0xffff; if (byIdx.has(j) && j !== n.i) { adj.get(n.i).add(j); adj.get(j).add(n.i); } }
  return { nodes, byIdx, adj, blocked: new Set(), dead: new Set() };
}

const d3 = (a, b) => Math.hypot(a[0] - b[0], (a[1] - b[1]) * 2, a[2] - b[2]);   // height counts double: floors stack

// The node to start from: the nearest one in the player's room (any room when that room has none).
export function nearest(g, p, room, pred = () => true) {
  let best = null, bd = Infinity;
  for (const n of g.nodes) {
    if (!pred(n) || g.dead.has(n.i)) continue;
    const d = d3(n.pos, p) + (room && n.room !== room ? 6 : 0);
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}

// A long link that also changes floor is costly: walked as a straight line in xz it can climb the other flight of a
// switchback stair (07B 1st_floor_corridor01 94->125 led back up to the landing above 125); short links go flight by flight.
const cost = (a, b) => { const d = d3(a, b), dy = Math.abs(a[1] - b[1]), l = Math.hypot(a[0] - b[0], a[2] - b[2]); return dy > 0.8 && l > 3 ? d * 4 : d; };
const key = (a, b) => a + '>' + b;
export function route(g, from, to) {
  if (!from || !to) return null;
  const dist = new Map([[from.i, 0]]), prev = new Map(), done = new Set();
  const q = [[0, from.i]];
  while (q.length) {
    let k = 0;
    for (let j = 1; j < q.length; j++) if (q[j][0] < q[k][0]) k = j;
    const [d, u] = q.splice(k, 1)[0];
    if (done.has(u)) continue;
    done.add(u);
    if (u === to.i) break;
    for (const v of g.adj.get(u) || []) {
      if (g.blocked.has(key(u, v))) continue;
      const nd = d + cost(g.byIdx.get(u).pos, g.byIdx.get(v).pos);
      if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); prev.set(v, u); q.push([nd, v]); }
    }
  }
  if (!dist.has(to.i)) return null;
  const path = [];
  for (let u = to.i; u !== undefined; u = prev.get(u)) path.unshift(g.byIdx.get(u));
  path.len = dist.get(to.i);
  return path;
}

export function block(g, a, b) { g.blocked.add(key(a, b)); g.blocked.add(key(b, a)); }

// Path length from the player to every node (for "nearest reachable" choices).
export function reach(g, from) {
  const dist = new Map([[from.i, 0]]), q = [[0, from.i]], done = new Set();
  while (q.length) {
    let k = 0;
    for (let j = 1; j < q.length; j++) if (q[j][0] < q[k][0]) k = j;
    const [d, u] = q.splice(k, 1)[0];
    if (done.has(u)) continue;
    done.add(u);
    for (const v of g.adj.get(u) || []) {
      if (g.blocked.has(key(u, v))) continue;
      const nd = d + cost(g.byIdx.get(u).pos, g.byIdx.get(v).pos);
      if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); q.push([nd, v]); }
    }
  }
  return dist;
}
