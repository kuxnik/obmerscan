// Ядро обмера: скан -> контур комнаты -> уравнивание по промерам -> план -> DXF.
// Без зависимостей. На iPhone выполняется в JavaScriptCore, в тестах — в Node.
// Единицы: мм. План: X вправо, Y вверх (вид сверху).
// Контур комнаты идёт по часовой стрелке: если стоять внутри лицом к стене,
// начало стены слева, конец справа.
var Obmer = (function () {
  'use strict';
  var RAD = Math.PI / 180;
  var DEFAULT_T = 200;          // условная толщина стены на чертеже, если не задана
  var WIDE = 1600;              // дверь шире — раздвижная или остекление, створка не рисуется
  var KIND = { door: 'Д', window: 'О', opening: 'П' };
  var KIND_NAME = { door: 'Дверь', window: 'Окно', opening: 'Проём' };

  function sub(a, b) { return [a[0] - b[0], a[1] - b[1]]; }
  function add(a, b, k) { k = k === undefined ? 1 : k; return [a[0] + b[0] * k, a[1] + b[1] * k]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1]; }
  function cross(a, b) { return a[0] * b[1] - a[1] * b[0]; }
  function hyp(a) { return Math.sqrt(dot(a, a)); }
  function dirOf(deg) {
    var c = Math.cos(deg * RAD), s = Math.sin(deg * RAD);
    if (Math.abs(c) < 1e-12) c = 0;
    if (Math.abs(s) < 1e-12) s = 0;
    return [c, s];
  }
  function norm180(a) { a = a % 360; if (a > 180) a -= 360; if (a <= -180) a += 360; return a; }
  function num(v) { return typeof v === 'number' && isFinite(v); }
  function fmt(v, n) { return v.toFixed(n).replace('.', ','); }
  // пересечение прямых p+t*u и q+s*v
  function meet(p, u, q, v) {
    var d = cross(u, v);
    if (Math.abs(d) < 1e-6) return null;
    return add(p, u, cross(sub(q, p), v) / d);
  }
  function hex(c) { return '#' + c.map(function (v) { return ('0' + Math.max(0, Math.min(255, Math.round(v))).toString(16)).slice(-2); }).join(''); }
  // Камера снимает комнату темнее или желтее, чем видит глаз: самая светлая стена берётся за почти белую.
  function tone(m) {
    function rgb(h) { return [1, 3, 5].map(function (i) { return parseInt(h.substr(i, 2), 16); }); }
    function lum(c) { return 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]; }
    var W = m.walls.filter(function (w) { return w.color; });
    if (!W.length) return;
    var L = W.map(function (w) { return rgb(w.color); }).sort(function (a, b) { return lum(b) - lum(a); }), top = L[Math.min(1, L.length - 1)], y = Math.max(lum(top), 1);
    var g = Math.max(1, Math.min(2.6, 215 / y)), k = top.map(function (v) { return g * (1 + 0.5 * (Math.max(0.7, Math.min(1.4, y / Math.max(v, 1))) - 1)); });
    function fix(h) { var c = rgb(h).map(function (v, i) { return v * k[i]; }), z = Math.max(c[0], c[1], c[2]); return hex(z > 250 ? c.map(function (v) { return v * 250 / z; }) : c); }
    var mid = hex(L[L.length >> 1]);
    m.walls.forEach(function (w) { w.color = fix(w.color || mid); });      // не увиденная стена — как соседние
    m.openings.forEach(function (o) { if (o.color) o.color = fix(o.color); });
    if (m.floor3d) m.floor3d = fix(m.floor3d);
  }
  function hash(s) {            // 64 бита двумя FNV, достаточно для ключей и GUID
    var a = 2166136261, b = 5381;
    for (var i = 0; i < s.length; i++) { a = Math.imul(a ^ s.charCodeAt(i), 16777619); b = Math.imul(b, 33) ^ s.charCodeAt(i); }
    return ('0000000' + (a >>> 0).toString(16)).slice(-8) + ('0000000' + (b >>> 0).toString(16)).slice(-8);
  }
  function areaOf(P) {
    var s = 0;
    for (var i = 0; i < P.length; i++) s += cross(P[i], P[(i + 1) % P.length]);
    return s / 2;
  }

  // ---------------------------------------------------------------- импорт скана
  // raw: {name, ortho, walls:[{id,c:[x,y,z],a:[ax,az],w,h,curved}],
  //       items:[{id,kind,parent,c,a,w,h}]} — метры, оси ARKit (Y вверх)
  // Стены -> граф -> замкнутые контуры. W в мм, уже повёрнуты.
  function findRooms(W, ends, items) {
    var TOL = 300, NODE = 60, segs = W.map(function (w, i) { var e = ends(w); return { w: i, a: e[0], b: e[1] }; });
    var base = segs.map(function (g) { return { a: g.a, b: g.b, u: dirOf(W[g.w].ang), len: W[g.w].len }; });
    var links = [];
    base.forEach(function (g, i) {            // дотянуть концы до соседних стен
      ['a', 'b'].forEach(function (k) {
        var E = g[k], sg = k === 'b' ? 1 : -1, best = null, near = null;
        base.forEach(function (h, j) {
          if (i === j) return;
          var X = Math.abs(cross(g.u, h.u)) > 0.17 ? meet(E, g.u, h.a, h.u) : null;
          if (X) {
            var d = dot(sub(X, E), g.u) * sg, t = dot(sub(X, h.a), h.u);
            if (Math.abs(d) <= TOL && d > -g.len / 2 && t > -TOL && t < h.len + TOL && (!best || Math.abs(d) < best.d))
              best = { d: Math.abs(d), X: X };
          } else [h.a, h.b].forEach(function (q) {
            var d2 = hyp(sub(q, E));
            if (d2 <= TOL && (!near || d2 < near.d)) near = { d: d2, X: q };
          });
        });
        if (near && (!best || near.d < best.d)) { if (near.d > 1) links.push([E, near.X]); }
        else if (best) segs[i][k] = best.X;
      });
    });
    links.forEach(function (l) { segs.push({ w: -1, a: l[0], b: l[1] }); });

    var ADD = [];
    function graph(segs) {
    var nodes = [];
    function node(p) {
      for (var i = 0; i < nodes.length; i++) if (hyp(sub(nodes[i], p)) < NODE) return i;
      return nodes.push(p) - 1;
    }
    segs = segs.map(function (g) { return { w: g.w, a: g.a, b: g.b }; });
    segs.forEach(function (g) { g.na = node(g.a); g.nb = node(g.b); });
    // разрезать стены в местах примыкания и пересечения
    segs.slice().forEach(function (g, i) {
      for (var j = i + 1; j < segs.length; j++) {
        var h = segs[j], u = sub(g.b, g.a), v = sub(h.b, h.a), d = cross(u, v);
        if (Math.abs(d) < 0.17 * hyp(u) * hyp(v) || !d) continue;
        var t = cross(sub(h.a, g.a), v) / d, s = cross(sub(h.a, g.a), u) / d;
        if (t > 0 && t < 1 && s > 0 && s < 1) node(add(g.a, u, t));
      }
    });
    var E = {}, out = nodes.map(function () { return []; });
    segs.forEach(function (g) {
      var u = sub(nodes[g.nb], nodes[g.na]), l = hyp(u);
      if (l < 1) return;
      var on = [];
      nodes.forEach(function (p, n) {
        var t = dot(sub(p, nodes[g.na]), u) / l, d = Math.abs(cross(u, sub(p, nodes[g.na]))) / l;
        if (n === g.na || n === g.nb || (d < NODE && t > 0 && t < l)) on.push([n === g.na ? 0 : n === g.nb ? l : t, n]);
      });
      on.sort(function (x, y) { return x[0] - y[0]; });
      for (var i = 0; i + 1 < on.length; i++) {
        var p = on[i][1], q = on[i + 1][1], key = Math.min(p, q) + '-' + Math.max(p, q);
        if (p === q || (E[key] !== undefined && (g.w < 0 || E[key] >= 0))) continue;
        if (E[key] === undefined) { out[p].push(q); out[q].push(p); }
        E[key] = g.w;
      }
    });
    function wallOf(p, q) { return E[Math.min(p, q) + '-' + Math.max(p, q)]; }
    var dang = [];                            // свободные концы стен
    out.forEach(function (l, n) { if (l.length === 1) { var v = sub(nodes[n], nodes[l[0]]), z = hyp(v); if (z > 50) dang.push({ p: nodes[n], u: [v[0] / z, v[1] / z] }); } });
    out.forEach(function (l, n) {             // углы: стену можно продолжить за угол
      if (l.length < 2) return;
      l.forEach(function (m) {
        var v = sub(nodes[n], nodes[m]), z = hyp(v);
        if (z < 200) return;
        v = [v[0] / z, v[1] / z];
        if (l.some(function (q) { var y = sub(nodes[q], nodes[n]), t = hyp(y); return t > 1 && dot(v, y) / t > 0.95; })) return;
        dang.push({ p: nodes[n], u: v, soft: true });
      });
    });
    for (var again = true; again;) {          // отбросить висячие куски
      again = false;
      out.forEach(function (l, n) {
        if (l.length !== 1) return;
        out[l[0]] = out[l[0]].filter(function (x) { return x !== n; });
        out[n] = []; again = true;
      });
    }
    function angle(p, q) { var v = sub(nodes[q], nodes[p]); return Math.atan2(v[1], v[0]); }
    out.forEach(function (l, n) { l.sort(function (x, y) { return angle(n, x) - angle(n, y); }); });
    var done = {}, faces = [];
    out.forEach(function (l, p0) {
      l.forEach(function (q0) {
        if (done[p0 + '>' + q0]) return;
        var f = [], p = p0, q = q0;
        while (!done[p + '>' + q]) {
          done[p + '>' + q] = 1; f.push([p, q]);
          var o = out[q], nx = o[(o.indexOf(p) + o.length - 1) % o.length];
          p = q; q = nx;
        }
        var pts = f.map(function (e) { return nodes[e[0]]; }), ar = areaOf(pts), cx = 0, cy = 0;
        pts.forEach(function (q, n) { var z = pts[(n + 1) % pts.length], k = cross(q, z); cx += (q[0] + z[0]) * k; cy += (q[1] + z[1]) * k; });
        if (ar > 0) faces.push({ e: f, area: ar, cx: cx / 6 / ar, cy: cy / 6 / ar });
      });
    });
    return { nodes: nodes, faces: faces, dang: dang, wallOf: wallOf, big: faces.filter(function (f) { return f.area >= 1e6; }) };
    }

    var G = graph(segs);
    // Комната, у которой сканер не увидел кусок стены (часто коридор): соединить свободные концы
    // самой короткой достройкой, которая даёт новый контур и не трогает уже найденные.
    for (var round = 0; round < 4; round++) {
      var better = close(G, segs, false) || close(G, segs, true);     // сначала по свободным концам, потом через углы
      if (!better) break;
      better.add.forEach(function (e) {
        var v = sub(e[1], e[0]), l = hyp(v), h = W[0];
        ADD.push(l);
        W.push({ id: 'add' + W.length, ids: [], c: add(e[0], v, 0.5), ang: Math.atan2(v[1], v[0]) / RAD, len: l, h: h.h, y: h.y, added: true });
        segs.push({ w: W.length - 1, a: e[0], b: e[1] });
      });
      G = graph(segs);
    }
    function close(G, segs, soft) {
      var D = G.dang.filter(function (d) { return !d.soft; }).slice(0, 14).concat(soft ? G.dang.filter(function (d) { return d.soft; }).slice(0, 60) : []), c = [], FAR = 5000, busy = {};
      G.big.forEach(function (f) { f.e.forEach(function (e) { busy[G.wallOf(e[0], e[1])] = 1; }); });
      D.forEach(function (d, i) {
        var hit = null;
        segs.forEach(function (g) {           // продолжить стену до ближайшей преграды
          var v = sub(g.b, g.a), l = hyp(v), X = l > 1 ? meet(d.p, d.u, g.a, v) : null;
          if (!X) return;
          var t = dot(sub(X, d.p), d.u), k = dot(sub(X, g.a), v) / l;
          if (t > 80 && t < FAR && k > -NODE && k < l + NODE && (!hit || t < hit.t)) hit = { t: t, X: X };
        });
        if (hit) c.push({ e: [[d.p, hit.X]], l: hit.t });
        D.forEach(function (q, j) {
          if (j <= i || (d.soft && q.soft)) return;
          var gap = hyp(sub(q.p, d.p));
          if (gap > 80 && gap < FAR) {
            var dx = Math.abs(q.p[0] - d.p[0]), dy = Math.abs(q.p[1] - d.p[1]), flat = Math.min(dx, dy) < 0.18 * Math.max(dx, dy);
            c.push({ e: [[d.p, q.p]], l: flat ? gap : gap + 4000 });       // косая — только если иначе никак
            if (!flat) [[d.p[0], q.p[1]], [q.p[0], d.p[1]]].forEach(function (X) { c.push({ e: [[d.p, X], [X, q.p]], l: dx + dy }); });
          }
          var X = Math.abs(cross(d.u, q.u)) > 0.3 ? meet(d.p, d.u, q.p, q.u) : null;      // недостающий угол
          if (X) {
            var a = dot(sub(X, d.p), d.u), b = dot(sub(X, q.p), q.u);
            if (a > 80 && b > 80 && a < FAR && b < FAR) c.push({ e: [[d.p, X], [q.p, X]], l: a + b });
          }
        });
      });
      var best = null;
      c.sort(function (x, y) { return x.l - y.l; });
      c = c.slice(0, 60);
      var tries = c.map(function (x) { return { e: x.e, l: x.l }; });
      c.forEach(function (x, i) { c.forEach(function (y, j) { if (j > i && x.l + y.l < 8000) tries.push({ e: x.e.concat(y.e), l: x.l + y.l }); }); });
      tries.sort(function (x, y) { return x.l - y.l; });
      for (var i = 0; i < tries.length && i < 1200; i++) {
        var T = graph(segs.concat(tries[i].e.map(function (e) { return { w: 1e6, a: e[0], b: e[1] }; })));
        if (T.big.length <= G.big.length) continue;
        var kept = G.big.every(function (f) { return T.big.some(function (q) { return Math.abs(q.area - f.area) < 0.02 * f.area && Math.abs(q.cx - f.cx) + Math.abs(q.cy - f.cy) < 100; }); });
        if (!kept) continue;
        var fresh = T.big.filter(function (f) { return f.e.some(function (e) { return T.wallOf(e[0], e[1]) === 1e6; }); });
        var ok = fresh.length && fresh.every(function (f) {
          var per = 0, mine = 0, own = 0, door = false;
          f.e.forEach(function (e) {
            var a = T.nodes[e[0]], v = sub(T.nodes[e[1]], a), l = hyp(v), w = T.wallOf(e[0], e[1]);
            per += l;
            if (w === 1e6) { mine += l; return; }
            if (w >= 0 && !busy[w]) own += l;
            door = door || items.some(function (it) {      // в комнату должна вести дверь
              if (it.kind === 'window' || w < 0 || it.parent !== W[w].id || !it.at) return false;
              var t = dot(sub(it.at, a), v) / l;
              return t > 0 && t < l;
            });
          });
          return f.area < 60e6 && mine < 0.3 * per && (door || own > 2000);   // иначе это уступ фасада, а не комната
        });
        if (!ok) continue;
        // лучше та достройка, что пускает в дело больше увиденных, но не замкнутых стен
        var use = 0, had = {};
        T.big.forEach(function (f) { f.e.forEach(function (e) {
          var w = T.wallOf(e[0], e[1]), id = Math.min(e[0], e[1]) + '-' + Math.max(e[0], e[1]);
          if (w >= 0 && w < 1e6 && !busy[w] && !had[id]) { had[id] = 1; use += hyp(sub(T.nodes[e[0]], T.nodes[e[1]])); }
        }); });
        if (!best || tries[i].l - use < best.score) best = { score: tries[i].l - use, add: tries[i].e };
      }
      return best;
    }
    var nodes = G.nodes, faces = G.faces, wallOf = G.wallOf, big = G.big, drop = {};
    // ниша: малый контур, открытый в комнату широким проёмом, присоединяется к ней
    faces.filter(function (f) { return f.area < 3e6; }).sort(function (x, y) { return x.area - y.area; }).forEach(function (f) {
      for (var i = 0; i < f.e.length; i++) {
        var p = f.e[i][0], q = f.e[i][1], w = wallOf(p, q), l = hyp(sub(nodes[p], nodes[q]));
        if (w < 0) continue;
        var op = items.filter(function (it) { return it.kind === 'opening' && it.parent === W[w].id && it.w * 1000 > 0.6 * l; })[0];
        if (!op || (f.area >= 1e6 && f.area / l > 800)) continue;
        for (var r = 0; r < big.length; r++) if (big[r] !== f && big[r].area > f.area) for (var k = 0; k < big[r].e.length; k++)
          if (big[r].e[k][0] === q && big[r].e[k][1] === p) {
            var rest = f.e.slice(i + 1).concat(f.e.slice(0, i));
            Array.prototype.splice.apply(big[r].e, [k, 1].concat(rest));
            (big[r].drop = big[r].drop || {})[op.id] = 1;
            if (big.indexOf(f) >= 0) big.splice(big.indexOf(f), 1);
            return;
          }
      }
    });
    var used = {}, rooms = big.map(function (f) {
      var ch = [], e = f.e, st = 0, i;
      // начать со смены стены, чтобы куски одной стены шли подряд
      for (i = 0; i < e.length; i++) if (wallOf(e[i][0], e[i][1]) !== wallOf(e[(i + e.length - 1) % e.length][0], e[(i + e.length - 1) % e.length][1])) { st = i; break; }
      e = e.slice(st).concat(e.slice(0, st));
      e.forEach(function (x) {
        var w = wallOf(x[0], x[1]);
        if (w < 0) return;                    // зазор между параллельными кусками закроет уступ
        used[w] = 1;
        var L = ch[ch.length - 1];
        if (L && L.w === w) L.b = nodes[x[1]]; else ch.push({ w: w, a: nodes[x[0]], b: nodes[x[1]] });
      });
      return { drop: f.drop || {}, chain: ch.map(function (x) {
        var w = W[x.w], u = dirOf(w.ang), v = sub(x.b, x.a), fw = dot(u, v) >= 0;
        var mid = [(x.a[0] + x.b[0]) / 2, (x.a[1] + x.b[1]) / 2];
        return { id: w.id, ids: [w.id], added: w.added, c: add(w.c, u, dot(sub(mid, w.c), u)), ang: fw ? w.ang : norm180(w.ang + 180), len: Math.abs(dot(u, v)) };
      }) };
    }).filter(function (x) { return x.chain.length >= 3; });
    var loose = 0;
    W.forEach(function (w, i) { if (!used[i] && !w.added) loose += w.len; });
    return { rooms: rooms, loose: loose };
  }

  // Скан делится на комнаты: каждый замкнутый контур стен — отдельная модель.
  function importRooms(raw) {
    var notes = [], ortho = raw.ortho !== false;
    var W = (raw.walls || []).filter(function (w) { return w.w > 0.03; }).map(function (w) {
      var u = [w.a[0], -w.a[1]], l = hyp(u) || 1;
      return { id: w.id, ids: [w.id], c: [w.c[0] * 1000, -w.c[2] * 1000],
               ang: Math.atan2(u[1] / l, u[0] / l) / RAD, len: w.w * 1000,
               h: w.h * 1000, y: w.c[1] * 1000, curved: !!w.curved, u0: [u[0] / l, u[1] / l], l: w.l, r: w.r };
    });
    if (W.length < 3) throw new Error('Найдено меньше трёх стен. Повторите сканирование.');
    if (W.some(function (w) { return w.curved; }))
      notes.push('Есть криволинейная стена: на плане она показана прямой.');

    // общий поворот: главное направление стен по горизонтали
    var sx = 0, sy = 0;
    W.forEach(function (w) { sx += w.len * Math.cos(4 * w.ang * RAD); sy += w.len * Math.sin(4 * w.ang * RAD); });
    var rot = -Math.atan2(sy, sx) / RAD / 4;
    var ru = dirOf(rot);
    function turn(p) { return [p[0] * ru[0] - p[1] * ru[1], p[0] * ru[1] + p[1] * ru[0]]; }
    W.forEach(function (w) {
      w.c = turn(w.c);
      w.ang = norm180(w.ang + rot);
      if (ortho) {
        var q = Math.round(w.ang / 90) * 90;
        if (Math.abs(w.ang - q) <= 3) w.ang = norm180(q);
      }
    });
    function ends(w) { var u = dirOf(w.ang); return [add(w.c, u, -w.len / 2), add(w.c, u, w.len / 2)]; }

    // пол и потолок
    var floor = Math.min.apply(null, W.map(function (w) { return w.y - w.h / 2; }));
    var hs = 0, hl = 0;
    W.forEach(function (w) { hs += w.h * w.len; hl += w.len; });
    var height = Math.round(hs / hl);

    // запасной путь, когда замкнутых контуров нет: стены по цепочке
    function chainWalls() {
      var used = {}, chain = [], TOL = 600, i, k;
      var first = W.reduce(function (m, w, n) { return w.len > W[m].len ? n : m; }, 0);
      used[first] = 1; chain.push(W[first]);
      var e0 = ends(W[first]), start = e0[0], cur = e0[1];
      // наращиваем цепочку с одного конца, а если контур не замкнулся — и с другого
      function grow() {
        for (;;) {
          var best = null;
          for (i = 0; i < W.length; i++) if (!used[i]) {
            var e = ends(W[i]);
            for (k = 0; k < 2; k++) {
              var d = hyp(sub(e[k], cur));
              if (!best || d < best.d) best = { d: d, i: i, k: k, far: e[1 - k] };
            }
          }
          var home = hyp(sub(start, cur));
          if (!best || best.d > TOL || (chain.length > 2 && home < best.d)) break;
          used[best.i] = 1;
          if (best.k === 1) W[best.i].ang = norm180(W[best.i].ang + 180);
          chain.push(W[best.i]); cur = best.far;
        }
      }
      grow();
      if (hyp(sub(start, cur)) > TOL) {
        chain.reverse();
        chain.forEach(function (w) { w.ang = norm180(w.ang + 180); });
        var sw = start; start = cur; cur = sw;
        grow();
      }
      if (chain.length < 2) throw new Error('Контур не собрался: стены не стыкуются. Повторите сканирование, проходя углы медленнее.');
      var gap = sub(start, cur);
      if (hyp(gap) > TOL) {
        var ga = Math.atan2(gap[1], gap[0]) / RAD, gq = Math.round(ga / 90) * 90;
        if (ortho && Math.abs(ga - gq) <= 10) ga = gq;
        chain.push({ id: 'add0', ids: [], c: add(cur, gap, 0.5), ang: norm180(ga), len: hyp(gap), added: true });
        notes.push('Контур был незамкнут: добавлена недостающая стена ' + Math.round(hyp(gap)) + ' мм. Проверьте её.');
      }
      return { chain: chain, extra: W.filter(function (w, n) { return !used[n]; }) };
    }

    // общий ключ скана: комнаты с одним ключом стоят в общих координатах
    var scanKey = hash((raw.walls || []).map(function (w) { return w.id + w.c.join() + w.w; }).join('|'));
    // цвет стены со стороны комнаты: l и r — слева и справа от направления стены в скане
    var paint = {};
    W.forEach(function (w) { if (w.l || w.r) paint[w.id] = { u: turn(w.u0), l: w.l, r: w.r }; });
    function sideColor(w) {
      for (var i = 0; i < (w.ids || []).length; i++) {
        var p = paint[w.ids[i]], c = p && (dot(p.u, dirOf(w.ang)) > 0 ? p.r : p.l);     // контур по часовой: комната справа
        if (c) return hex(c);
      }
      return undefined;
    }
    function floorColor(P) {
      var c = [[], [], []];
      (raw.floor || []).forEach(function (f) { if (inside(P, turn([f[0] * 1000, -f[1] * 1000]))) for (var i = 0; i < 3; i++) c[i].push(f[2 + i]); });
      return c[0].length < 5 ? undefined : hex(c.map(function (a) { return a.sort(function (x, y) { return x - y; })[a.length >> 1]; }));
    }
    var known = {};
    W.forEach(function (w) { known[w.id] = 1; });
    var LABEL = { bedroom: 'Спальня', kitchen: 'Кухня', livingRoom: 'Гостиная', bathroom: 'Санузел', diningRoom: 'Столовая' };
    function labelOf(P) {
      var hit = (raw.sections || []).filter(function (x) { return LABEL[x.label] && inside(P, turn([x.c[0] * 1000, -x.c[1] * 1000])); });
      return hit.length === 1 ? LABEL[hit[0].label] : null;
    }

    var faces = findRooms(W, ends, (raw.items || []).map(function (it) { return { id: it.id, kind: it.kind, parent: it.parent, w: it.w, at: turn([it.c[0] * 1000, -it.c[2] * 1000]) }; })), rooms, seen = {};
    if (faces.rooms.length) {
      if (faces.loose > 3000) notes.push('Стены на ' + fmt(faces.loose / 1000, 1) + ' м не замкнулись в комнату и на план не попали. Если комнаты не хватает, снимите её отдельно и пристыкуйте по двери.');
      rooms = faces.rooms.map(function (f) {
        var got = f.chain.filter(function (w) { return w.added; }).reduce(function (t, w) { return t + w.len; }, 0);
        return build(f.chain, [], f.drop, got ? ['Сканер не увидел ' + fmt(got / 1000, 2) + ' м стен этой комнаты, участок достроен. Проверьте его по месту.'] : []);
      });
    } else {
      var one = chainWalls();
      rooms = [build(one.chain, one.extra, {}, one.extra.length ?
        ['Стен вне контура: ' + one.extra.length + ' (на плане — тонкие линии, промерами не правятся).'] : [])];
    }
    var lost = (raw.items || []).filter(function (it) { return !seen[it.id]; }).length;
    if (lost && !faces.rooms.length) notes.push('Проёмов не привязано к контуру: ' + lost + '. Добавьте их вручную.');
    rooms.sort(function (x, y) { return y.area - x.area; });
    rooms.forEach(function (x) { tone(x.model); });
    var names = {};
    return rooms.map(function (x, i) {
      if (!x.label && x.model.openings.filter(function (o) { return o.kind !== 'window'; }).length >= 4) x.label = 'Коридор';
      var nm = x.label || (rooms.length > 1 ? (raw.name || 'Помещение') + '-' + (i + 1) : raw.name || 'Помещение');
      names[nm] = (names[nm] || 0) + 1;
      x.model.name = names[nm] > 1 ? nm + ' ' + names[nm] : nm;
      if (i === 0) x.model.notes = x.model.notes.concat(notes);
      return x.model;
    });

    function build(chain, extra, drop, own) {
      // Стены обычно ровные: небольшой перекос — ошибка скана, а не форма комнаты.
      if (ortho) chain.forEach(function (w) {
        var q = Math.round(w.ang / 90) * 90, d = Math.abs(w.ang - q);
        if (d > 0 && d <= 10) { w.bent = d; w.ang = norm180(q); }
      });
      // короткий косой обрезок без двери и окна — огрех в углу
      if (ortho) for (var z = chain.length - 1; z >= 0 && chain.length > 4; z--) {
        var c0 = chain[z], q0 = Math.abs(c0.ang - Math.round(c0.ang / 90) * 90);
        if (c0.len < 450 && q0 > 10 && !(raw.items || []).some(function (it) { return it.parent && c0.ids.indexOf(it.parent) >= 0; })) chain.splice(z, 1);
      }
      // слить соседние куски одной плоскости, вставить уступы
      var changed = true, i, j;
      while (changed && chain.length > 3) {
        changed = false;
        for (i = 0; i < chain.length; i++) {
          var A = chain[i]; j = (i + 1) % chain.length; var B = chain[j];
          if (Math.abs(norm180(A.ang - B.ang)) > 5) continue;
          var u = dirOf(A.ang), off = cross(u, sub(B.c, A.c));
          if (Math.abs(off) >= 60) continue;
          var t = A.len + B.len;
          chain[i] = { id: A.id, ids: A.ids.concat(B.ids), ang: A.ang, len: t, added: A.added && B.added,
                       c: [(A.c[0] * A.len + B.c[0] * B.len) / t, (A.c[1] * A.len + B.c[1] * B.len) / t] };
          chain.splice(j, 1); changed = true; break;
        }
      }
      var loop = [], n = 0, i, notes = own;
      for (i = 0; i < chain.length; i++) {
        var a = chain[i], b = chain[(i + 1) % chain.length];
        loop.push(a);
        if (Math.abs(cross(dirOf(a.ang), dirOf(b.ang))) < Math.sin(10 * RAD)) {
          var ua = dirOf(a.ang), m = [0, 0];
          var ea = add(a.c, ua, a.len / 2), eb = add(b.c, dirOf(b.ang), -b.len / 2);
          m = [(ea[0] + eb[0]) / 2, (ea[1] + eb[1]) / 2];
          var side = cross(ua, sub(b.c, a.c)) >= 0 ? 90 : -90;
          loop.push({ id: 'step' + (n++), ids: [], c: m, ang: norm180(a.ang + side), len: 0, added: true });
        }
      }

      // углы — пересечения плоскостей
      function corners(L) {
        return L.map(function (w, q) {
          var p = L[(q + L.length - 1) % L.length];
          var x = meet(p.c, dirOf(p.ang), w.c, dirOf(w.ang));
          if (!x) throw new Error('Контур не собрался: параллельные стены в углу.');
          return x;
        });
      }
      var P = corners(loop);
      if (areaOf(P) > 0) {        // нужен обход по часовой стрелке
        loop.reverse();
        loop.forEach(function (w) { w.ang = norm180(w.ang + 180); });
        P = corners(loop);
      }
      var N = loop.length, o = P[0];
      loop.forEach(function (w, q) { if (w.bent > 3) notes.push('Стена ' + (q + 1) + ' в скане отклонена на ' + fmt(w.bent, 0) + '\u00B0, принята прямой.'); });
        var ids = {}, walls = loop.map(function (w, q) {
        var id = String(w.id);
        if (ids[id]) id += '_' + q;       // стена, разрезанная нишей, входит в контур дважды
        ids[id] = 1;
        var L = dot(sub(P[(q + 1) % N], P[q]), dirOf(w.ang));
        return { id: id, color: sideColor(w), angle: w.ang, scan: L, meas: null, t: null, added: !!w.added };
      });
      if (walls.some(function (w) { return w.scan < 10; }))
        notes.push('Есть очень короткий или вывернутый участок контура. Проверьте план по месту.');

      // проёмы
      var ops = [];
      (raw.items || []).forEach(function (it) {
        if (drop[it.id]) { seen[it.id] = 1; return; }
        var c = turn([it.c[0] * 1000, -it.c[2] * 1000]), iu = turn([it.a[0], -it.a[1]]), at = -1, bd = 400, q;
        for (q = 0; q < N; q++) {
          var u = dirOf(loop[q].ang), v = sub(c, P[q]), t = dot(v, u);
          if (Math.abs(cross(u, iu)) > 0.26) continue;
          var over = Math.max(0, -t, t - walls[q].scan), mine = it.parent && loop[q].ids.indexOf(it.parent) >= 0;
          if (it.parent && known[it.parent] && !mine) continue;
          if (mine && over > 0) continue;          // проём на другом куске той же стены
          var ds = Math.abs(cross(u, v)) + over;
          if (mine) ds /= 1000;
          if (ds < bd) { bd = ds; at = q; }
        }
        if (at < 0) return;
        seen[it.id] = 1;
        var w = it.w * 1000, h = Math.round(it.h * 1000), len = walls[at].scan;
        var off = dot(sub(c, P[at]), dirOf(loop[at].ang)) - w / 2;
        var o0 = off < 5 ? 0 : off, o1 = off + w > len - 5 ? Math.round(len) : off + w;
        w = Math.round(o1 - o0); off = Math.round(o0);
        if (w < 100) return;
        var sill = Math.round(it.c[1] * 1000 - h / 2 - floor);
        if (it.kind !== 'window' && sill < 100) { h += sill; sill = 0; }
        ops.push({ id: String(it.id), wall: walls[at].id, kind: it.kind, off: off, w: w, h: h, sill: Math.max(0, sill), color: it.l || it.r ? hex(it.l || it.r) : undefined,
                   checked: false, hinge: 'start', swing: 'in' });
        if (it.kind === 'opening' && w > 0.8 * len && Math.abs(norm180(walls[at].angle * 4)) > 20)
          notes.push('Стена ' + (at + 1) + ' — косой проём во всю длину: так сканер замыкает открытый проход. Проверьте по месту.');
      });
      return { area: Math.abs(areaOf(P)), label: labelOf(P), model: { v: 1, name: '', floor3d: floorColor(P), height: { scan: height, meas: null }, scale: 50,
               walls: walls, openings: ops,
               extra: extra.map(function (w) { var e = ends(w); return sub(e[0], o).concat(sub(e[1], o)); }),
               notes: notes, pos: { scan: scanKey, x: o[0], y: o[1] } } };
    }
  }

  // Новые комнаты из того же скана наследуют имена, промеры, толщины и стыковки старых (стены узнаются по id).
  function carry(fresh, old) {
    function ids(m) { var o = {}; m.walls.forEach(function (w) { o[w.id] = w; }); return o; }
    var free = old.slice();
    return fresh.map(function (m) {
      var mine = ids(m), best = null;
      free.forEach(function (q) { var n = q.walls.filter(function (w) { return mine[w.id]; }).length; if (n >= 2 && (!best || n > best.n)) best = { n: n, q: q }; });
      if (!best) return m;
      var q = best.q, was = ids(q);
      free.splice(free.indexOf(q), 1);
      m.rid = q.rid; m.object = q.object; m.floor = q.floor; m.scale = q.scale; m.joins = q.joins;
      if (!/^Комната \d+(-\d+)?$/.test(q.name)) m.name = q.name;
      m.height.meas = q.height.meas;
      m.walls.forEach(function (w) {
        var o = was[w.id];
        if (!o) return;
        w.t = o.t;
        if (num(o.meas) && Math.abs(o.scan - w.scan) < 50) w.meas = o.meas;
      });
      var here = {};
      m.openings = m.openings.map(function (o) { here[o.id] = 1; var z = q.openings.filter(function (x) { return x.id === o.id && x.wall === o.wall; })[0]; return z || o; });
      q.openings.forEach(function (o) { if (!here[o.id] && mine[o.wall] && /^[0-9A-F-]{36}$/.test(o.id) && o.checked) m.openings.push(o); });
      return m;
    });
  }

  // ---------------------------------------------------------------- уравнивание
  // Направления стен заданы, длины подбираются: контур замкнут, поправка идёт в
  // непромеренные стены пропорционально длине. Промеренные почти жёсткие, поэтому
  // если промеры не сходятся между собой, остаток виден как невязка.
  function solve(walls) {
    var L = walls.map(function (w) { return num(w.meas) ? w.meas : w.scan; });
    var wt = walls.map(function (w) { return Math.max(Math.abs(w.scan), 50) * (num(w.meas) ? 1e-7 : 1); });
    var U = walls.map(function (w) { return dirOf(w.angle); });
    var a = 0, b = 0, c = 0, r = [0, 0];
    U.forEach(function (u, i) {
      a += wt[i] * u[0] * u[0]; b += wt[i] * u[0] * u[1]; c += wt[i] * u[1] * u[1];
      r = add(r, u, L[i]);
    });
    var det = a * c - b * b;
    if (!(Math.abs(det) > 0)) throw new Error('Контур вырожден');
    var lx = -(c * r[0] - b * r[1]) / det, ly = -(a * r[1] - b * r[0]) / det;
    return L.map(function (l, i) { return l + wt[i] * (lx * U[i][0] + ly * U[i][1]); });
  }

  function compute(m) {
    var warn = [], N = m.walls.length, L = solve(m.walls), P = [], p = [0, 0], i;
    for (i = 0; i < N; i++) {
      P.push([Math.round(p[0]), Math.round(p[1])]);
      p = add(p, dirOf(m.walls[i].angle), L[i]);
    }
    var walls = m.walls.map(function (w, q) {
      var A = P[q], B = P[(q + 1) % N], v = sub(B, A), len = hyp(v);
      var u = len > 0.5 ? [v[0] / len, v[1] / len] : dirOf(w.angle);
      if (dot(u, dirOf(w.angle)) < 0 || L[q] < 1) warn.push('Стена ' + (q + 1) + ': после правки длина стала нулевой или отрицательной. Проверьте промеры.');
      var res = num(w.meas) ? Math.round(len - w.meas) : 0;
      if (Math.abs(res) >= 3) warn.push('Стена ' + (q + 1) + ': промеры не сходятся на ' + Math.abs(res) + ' мм.');
      if (num(w.meas) && Math.abs(w.meas - w.scan) > Math.max(100, 0.05 * w.scan))
        warn.push('Стена ' + (q + 1) + ': промер отличается от скана на ' + Math.round(Math.abs(w.meas - w.scan)) + ' мм. Нет ли опечатки?');
      return { id: w.id, color: w.color, n: q + 1, a: A, b: B, u: u, out: [-u[1], u[0]], len: Math.round(len),
               t: num(w.t) ? w.t : DEFAULT_T, tKnown: num(w.t), measured: num(w.meas), residual: res };
    });
    // внешний контур
    var O = walls.map(function (w, q) {
      var v = walls[(q + N - 1) % N];
      var x = meet(add(v.a, v.out, v.t), v.u, add(w.a, w.out, w.t), w.u) || add(w.a, w.out, w.t);
      var d = sub(x, w.a), lim = 2 * Math.max(v.t, w.t);      // без шипов на острых углах
      return hyp(d) > lim ? add(w.a, d, lim / hyp(d)) : x;
    });
    // проёмы
    var cnt = { door: 0, window: 0, opening: 0 }, ops = [], holes = 0;
    walls.forEach(function (w, q) {
      var src = m.walls[q];
      var list = m.openings.filter(function (o) { return o.wall === w.id; }).map(function (o) {
        var off = o.off;
        if (!o.checked && src.scan > 0) off = (o.off + o.w / 2) * w.len / src.scan - o.w / 2;
        return { o: o, off: Math.round(off) };
      }).sort(function (x, y) { return x.off - y.off; });
      var prev = 0;
      list.forEach(function (x) {
        var o = x.o, mark = KIND[o.kind] + (++cnt[o.kind]);
        if (!o.checked && o.w <= w.len) x.off = Math.max(0, Math.min(x.off, w.len - o.w));
        var tail = w.len - x.off - o.w, ow = o.w + (!o.checked && tail > 0 && tail < 4 ? tail : 0);
        if (x.off < 0 || x.off + o.w > w.len) warn.push(mark + ' выходит за край стены ' + w.n + '.');
        else if (x.off < prev) warn.push(mark + ' накладывается на соседний проём.');
        prev = Math.max(prev, x.off + ow);
        holes += ow * o.h;
        ops.push({ id: o.id, mark: mark, name: KIND_NAME[o.kind], kind: o.kind, wall: w.id, wallN: w.n, color: o.color, off: x.off,
                   w: ow, h: o.h, sill: o.sill, checked: !!o.checked, hinge: o.hinge, swing: o.swing });
      });
    });
    var H = num(m.height.meas) ? m.height.meas : m.height.scan;
    ops.forEach(function (o) { if (o.sill + o.h > H + 20) warn.push(o.mark + (m.outside ? ' выше карниза.' : ' выше потолка.')); });
    var per = walls.reduce(function (s, w) { return s + w.len; }, 0);
    var S = Math.abs(areaOf(P));
    var diag = [];
    if (N === 4) diag = [Math.round(hyp(sub(P[2], P[0]))), Math.round(hyp(sub(P[3], P[1])))];
    return { corners: P, outer: O, walls: walls, openings: ops, height: Math.round(H), heightMeasured: num(m.height.meas),
             area: S / 1e6, perimeter: per / 1000, volume: S * H / 1e9, wallArea: (per * H - holes) / 1e6,
             diagonals: diag, warnings: (m.notes || []).concat(warn) };
  }

  // ---------------------------------------------------------------- чертёж
  function inside(P, p) {
    var c = false;
    for (var i = 0, j = P.length - 1; i < P.length; j = i++)
      if ((P[i][1] > p[1]) !== (P[j][1] > p[1]) &&
          p[0] < (P[j][0] - P[i][0]) * (p[1] - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) c = !c;
    return c;
  }
  function segDist(p, a, b) {
    var v = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), v) / (dot(v, v) || 1)));
    return hyp(sub(p, add(a, v, t)));
  }
  function labelPoint(P) {     // самая свободная точка комнаты
    var xs = P.map(function (p) { return p[0]; }), ys = P.map(function (p) { return p[1]; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var best = null;
    for (var i = 1; i < 40; i++) for (var j = 1; j < 40; j++) {
      var p = [x0 + (x1 - x0) * i / 40, y0 + (y1 - y0) * j / 40];
      if (!inside(P, p)) continue;
      var d = 1e18;
      for (var k = 0; k < P.length; k++) d = Math.min(d, segDist(p, P[k], P[(k + 1) % P.length]));
      if (!best || d > best.d + 1) best = { d: d, p: p };
    }
    return best ? best.p : [(x0 + x1) / 2, (y0 + y1) / 2];
  }
  // угол текста, чтобы читался снизу или справа
  function readable(u) {
    var a = Math.atan2(u[1], u[0]) / RAD;
    a = Math.round(a * 1000) / 1000;
    if (a > 90.01) a -= 180;
    if (a <= -89.99) a += 180;
    return a;
  }

  function draw(m, r) {
    var S = m.scale || 50, out = [];
    function line(a, b, lay, w) { out.push({ k: 'l', lay: lay, w: w || 0, p: [a[0], a[1], b[0], b[1]] }); }
    function arc(c, rad, a1, a2, lay) { out.push({ k: 'a', lay: lay, w: 0, p: [c[0], c[1], rad, a1, a2] }); }
    function text(p, s, h, rot, lay, al) { out.push({ k: 't', lay: lay, w: 0, p: [p[0], p[1], h * S, rot || 0], s: s, al: al === undefined ? 1 : al }); }
    var N = r.walls.length, HEAVY = 0.5 * S;

    // у внутреннего угла снаружи тесно: цепочки соседних стен пересеклись бы
    var reflex = r.walls.map(function (w, q) { return cross(r.walls[(q + N - 1) % N].u, w.u) > 0.17; });
    function chain(w, stops, labels, row) {         // размерная цепочка, row = 0 или 1
      var into = (reflex[w.n - 1] || reflex[w.n % N]) && w.len > 600;   // торцы ниш — снаружи
      if (m.outside) into = !(cross(r.walls[(w.n - 2 + N) % N].u, w.u) < -0.17 || cross(w.u, r.walls[w.n % N].u) < -0.17);
      var base = into ? -(12 + 8 * row) * S : w.t + (10 + 8 * row) * S;
      var e0 = into ? -2 * S : w.t + 2 * S, e1 = into ? base - 2 * S : base + 2 * S;
      function at(s, o) { return add(add(w.a, w.u, s), w.out, o); }
      var rot = readable(w.u), up = dirOf(rot + 90);
      line(at(stops[0] - 2 * S, base), at(stops[stops.length - 1] + 2 * S, base), 'OBMER-DIM');
      var tick = dirOf(rot + 45), alt = 0;
      stops.forEach(function (s) {
        var c = at(s, base);
        line(add(c, tick, -1.4 * S), add(c, tick, 1.4 * S), 'OBMER-DIM', 0.35 * S);
        line(at(s, e0), at(s, e1), 'OBMER-DIM');
      });
      for (var i = 0; i + 1 < stops.length; i++) {
        var L = stops[i + 1] - stops[i], need = labels[i].length * 1.55 * S, lift = 1 * S;
        if (need > L - 1 * S) { lift = (alt++ % 2 ? -3.7 : 1) * S; }
        var c = add(at((stops[i] + stops[i + 1]) / 2, base), up, lift);
        text(c, labels[i], 2.5, rot, 'OBMER-DIM');
      }
    }

    r.walls.forEach(function (w, q) {
      var nx = (q + 1) % N, ops = r.openings.filter(function (o) { return o.wall === w.id; });
      function at(s, o) { return add(add(w.a, w.u, s), w.out, o); }
      function outerS(p) { return dot(sub(p, w.a), w.u); }
      // контуры с разрывами на проёмах
      var s = 0, so = outerS(r.outer[q]), pieces = [];
      ops.forEach(function (o) {
        if (o.off > s) { line(at(s, 0), at(o.off, 0), 'OBMER-WALL', HEAVY); pieces.push([s, o.off]); }
        line(at(so, w.t), at(o.off, w.t), 'OBMER-WALL', HEAVY);
        line(at(o.off, 0), at(o.off, w.t), 'OBMER-WALL', HEAVY);
        s = so = o.off + o.w;
        line(at(s, 0), at(s, w.t), 'OBMER-WALL', HEAVY);
      });
      if (w.len > s) { line(at(s, 0), at(w.len, 0), 'OBMER-WALL', HEAVY); pieces.push([s, w.len]); }
      line(at(so, w.t), at(outerS(r.outer[nx]), w.t), 'OBMER-WALL', HEAVY);
      // заполнение проёмов
      ops.forEach(function (o) {
        var a = o.off, b = o.off + o.w;
        if (o.kind === 'window' || (o.kind === 'door' && o.w > WIDE)) {
          [0, w.t, w.t * 0.45, w.t * 0.6].forEach(function (d) { line(at(a, d), at(b, d), 'OBMER-OPEN'); });
        } else if (o.kind === 'door') {
          var out1 = (o.swing === 'out') !== !!m.outside, y = out1 ? w.t : 0, sg = out1 ? 1 : -1;
          var h = o.hinge === 'end' ? b : a, f = o.hinge === 'end' ? a : b;
          line(at(h, y), at(h, y + sg * o.w), 'OBMER-OPEN', 0.35 * S);
          var c = at(h, y), v1 = sub(at(f, y), c), v2 = sub(at(h, y + sg * o.w), c);
          var a1 = Math.atan2(v1[1], v1[0]) / RAD, a2 = Math.atan2(v2[1], v2[0]) / RAD;
          if (cross(v1, v2) < 0) { var z = a1; a1 = a2; a2 = z; }
          arc(c, o.w, (a1 + 360) % 360, (a2 + 360) % 360, 'OBMER-OPEN');
          line(at(a, 0), at(b, 0), 'OBMER-HID'); line(at(a, w.t), at(b, w.t), 'OBMER-HID');
        } else {
          line(at(a, 0), at(b, 0), 'OBMER-HID'); line(at(a, w.t), at(b, w.t), 'OBMER-HID');
        }
        if (m.outside || !(o.kind === 'door' && o.swing === 'out'))
          text(add(at((a + b) / 2, w.t + 4 * S), dirOf(readable(w.u) + 90), -1.25 * S), o.mark, 2.5, readable(w.u), 'OBMER-TEXT');
        else text(add(at((a + b) / 2, -4 * S), dirOf(readable(w.u) + 90), -1.25 * S), o.mark, 2.5, readable(w.u), 'OBMER-TEXT');
      });
      // номер стены
      var big = pieces.reduce(function (m1, x) { return !m1 || x[1] - x[0] > m1[1] - m1[0] ? x : m1; }, null) || [0, w.len];
      var c0 = at((big[0] + big[1]) / 2, -4.5 * S);
      arc(c0, 2.5 * S, 0, 360, 'OBMER-NUM');
      text(add(c0, [0, -1.25 * S]), String(w.n), 2.5, 0, 'OBMER-NUM');
      // размеры
      var total = w.len + (w.measured ? '' : '*');
      if (ops.length) {
        var st = [0];
        ops.forEach(function (o) { [o.off, o.off + o.w].forEach(function (v) { if (v > st[st.length - 1]) st.push(v); }); });
        if (w.len > st[st.length - 1]) st.push(w.len);
        chain(w, st, st.slice(1).map(function (v, i) { return String(v - st[i]); }), 0);
        chain(w, [0, w.len], [total], 1);
      } else chain(w, [0, w.len], [total], 0);
    });

    (m.extra || []).forEach(function (e) { line([e[0], e[1]], [e[2], e[3]], 'OBMER-EXTRA'); });

    // подпись комнаты
    var c = labelPoint(r.corners);
    text(add(c, [0, 2 * S]), m.name, 3.5, 0, 'OBMER-TEXT');
    var at1 = fmt(r.area, 2);
    text(add(c, [0, -3 * S]), at1, 3.5, 0, 'OBMER-TEXT');
    line(add(c, [-at1.length * 1.2 * S, -4 * S]), add(c, [at1.length * 1.2 * S, -4 * S]), 'OBMER-TEXT');
    text(add(c, [0, -8.5 * S]), 'h=' + r.height + (r.heightMeasured ? '' : '*'), 2.5, 0, 'OBMER-TEXT');
    return out;
  }

  function bounds(prims) {
    var b = [1e18, 1e18, -1e18, -1e18];
    function g(x, y) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    prims.forEach(function (e) {
      var p = e.p;
      if (e.k === 'l') { g(p[0], p[1]); g(p[2], p[3]); }
      else if (e.k === 'a') {          // только концы и четверти, попавшие в дугу
        var sweep = (p[4] - p[3] + 360) % 360 || 360;
        [0, sweep, 90 - p[3], 180 - p[3], 270 - p[3], 360 - p[3]].forEach(function (d, i) {
          var t = i < 2 ? d : (d + 360) % 360;
          if (t <= sweep + 1e-9) { var u = dirOf(p[3] + t); g(p[0] + u[0] * p[2], p[1] + u[1] * p[2]); }
        });
      } else {
        var w = e.s.length * p[2] * 0.62, ox = e.al === 1 ? -w / 2 : 0;
        var u1 = dirOf(p[3]), v = dirOf(p[3] + 90);
        [[ox, 0], [ox + w, 0], [ox, p[2]], [ox + w, p[2]]].forEach(function (q) {
          g(p[0] + u1[0] * q[0] + v[0] * q[1], p[1] + u1[1] * q[0] + v[1] * q[1]);
        });
      }
    });
    return b;
  }

  // кисть: примитивы в мм натуры, размеры знаков в мм бумаги
  function pen(S) {
    var out = [];
    var P = {
      out: out,
      line: function (x1, y1, x2, y2, lay, w) { out.push({ k: 'l', lay: lay, w: (w || 0) * S, p: [x1, y1, x2, y2] }); },
      poly: function (pts, lay, w) { pts.forEach(function (a, i) { var b = pts[(i + 1) % pts.length]; P.line(a[0], a[1], b[0], b[1], lay, w); }); },
      text: function (x, y, s, h, al, lay, rot, mw) { out.push({ mw: mw ? mw * S : undefined, k: 't', lay: lay || 'OBMER-TEXT', w: 0, p: [x, y, h * S, rot || 0], s: String(s), al: al || 0 }); },
      // размерная цепочка: горизонтальная (vert=false) на высоте at или вертикальная на x=at
      dims: function (stops, at, from, vert, labels) {
        var L = 'OBMER-DIM', sg = at < from ? -1 : 1;
        function ln(a, b, c, d, w) { if (vert) P.line(b, a, d, c, L, w); else P.line(a, b, c, d, L, w); }
        ln(stops[0] - 2 * S, at, stops[stops.length - 1] + 2 * S, at);
        stops.forEach(function (v, i) {
          P.line((vert ? at : v) - S, (vert ? v : at) - S, (vert ? at : v) + S, (vert ? v : at) + S, L, 0.35);
          ln(v, from + sg * 2 * S, v, at + sg * 2 * S);
          if (!i) return;
          var c = (v + stops[i - 1]) / 2, t = labels ? labels[i - 1] : String(Math.round(v - stops[i - 1]));
          if (vert) P.text(at - S, c, t, 2.5, 1, L, 90); else P.text(c, at + S, t, 2.5, 1, L);
        });
      },
      table: function (x, y, title, cols, rows) {       // возвращает низ таблицы
        var RH = 6 * S, W = cols.reduce(function (s, c) { return s + c[1] * S; }, 0);
        P.text(x, y + 2 * S, title, 3.5);
        var all = [cols.map(function (c) { return c[0]; })].concat(rows), X;
        all.forEach(function (row, i) {
          X = x;
          row.forEach(function (v, j) { P.text(X + cols[j][1] * S / 2, y - RH * (i + 1) + 1.8 * S, v, 2.5, 1, 'OBMER-TEXT', 0, cols[j][1] - 1.5); X += cols[j][1] * S; });
          P.line(x, y - RH * (i + 1), x + W, y - RH * (i + 1), 'OBMER-TABLE', i === 0 || i === all.length - 1 ? 0.5 : 0);
        });
        var bot = y - RH * all.length;
        P.line(x, y, x + W, y, 'OBMER-TABLE', 0.5);
        P.line(x, y, x, bot, 'OBMER-TABLE', 0.5);
        X = x;
        cols.forEach(function (c) { X += c[1] * S; P.line(X, y, X, bot, 'OBMER-TABLE', 0.5); });
        return bot;
      }
    };
    return P;
  }
  function shift(prims, dx, dy) {
    return prims.map(function (e) {
      var p = e.p.slice(); p[0] += dx; p[1] += dy;
      if (e.k === 'l') { p[2] += dx; p[3] += dy; }
      return { k: e.k, lay: e.lay, w: e.w, p: p, s: e.s, al: e.al, mw: e.mw };
    });
  }

  // Развёртки стен (внутри) или фасады (снаружи): смотрим на стену, начало слева.
  function facadeBlocks(m, r) {
    var S = m.scale || 50, x = 0, H = r.height, blocks = [];
    r.walls.forEach(function (w) {
      if (w.len < 300) return;
      var P = pen(S);
      var ops = r.openings.filter(function (o) { return o.wall === w.id; }), st = [0];
      P.poly([[x, 0], [x + w.len, 0], [x + w.len, H], [x, H]], 'OBMER-WALL', 0.5);
      if (m.outside) P.line(x - 6 * S, 0, x + w.len + 6 * S, 0, 'OBMER-WALL', 0.8);
      ops.forEach(function (o) {
        var a = x + o.off, b = a + o.w, c = (a + b) / 2, y0 = o.sill, y1 = o.sill + o.h, mid = (y0 + y1) / 2;
        P.poly([[a, y0], [b, y0], [b, y1], [a, y1]], 'OBMER-OPEN', 0.35);
        P.text(c, mid + 0.8 * S, o.mark, 2.5, 1);
        P.text(c, mid - 3.2 * S, o.w + 'x' + o.h, 1.8, 1);
        if (o.sill > 0) P.text(c, y0 + S, 'низ ' + o.sill, 1.8, 1);
        [o.off, o.off + o.w].forEach(function (v) { if (v > st[st.length - 1]) st.push(v); });
      });
      if (w.len > st[st.length - 1]) st.push(w.len);
      if (st.length > 2) P.dims(st.map(function (v) { return v + x; }), -8 * S, 0, false);
      P.dims([x, x + w.len], (st.length > 2 ? -16 : -8) * S, 0, false, [w.len + (w.measured ? '' : '*')]);
      P.dims([0, H], x - 8 * S, x, true, [H + (r.heightMeasured ? '' : '*')]);
      P.text(x + w.len / 2, H + 5 * S, (m.outside ? 'Фасад, стена ' : 'Стена ') + w.n, 3.5, 1);
      blocks.push(P.out);
    });
    return blocks;
  }
  function facades(m, r) {
    var x = 0, S = m.scale || 50, out = [];
    facadeBlocks(m, r).forEach(function (b) { var q = bounds(b); out = out.concat(shift(b, x - q[0], 0)); x += q[2] - q[0] + 10 * S; });
    return out;
  }

  function sheetTitle(m) { return (m.outside ? 'Обмер снаружи. ' : 'Обмерный план. ') + m.name; }
  function infoBlock(m, r) {                  // таблицы и примечания, вниз от (0, 0)
    var S = m.scale || 50, P = pen(S), x = 0, y = 0, st = r.heightMeasured ? '' : '*';
    if (m.outside)
      y = P.table(x, y, 'Показатели по наружному контуру', [['Площадь, кв.м', 28], ['Периметр, м', 25], ['Высота стен, мм', 30], ['Стены без проёмов, кв.м', 45]],
        [[fmt(r.area, 2), fmt(r.perimeter, 2), r.height + st, fmt(r.wallArea, 1)]]) - 12 * S;
    else
      y = P.table(x, y, 'Показатели помещения', [['Площадь, кв.м', 28], ['Периметр, м', 25], ['Высота, мм', 25], ['Объём, куб.м', 28], ['Стены без проёмов, кв.м', 45]],
        [[fmt(r.area, 2), fmt(r.perimeter, 2), r.height + st, fmt(r.volume, 1), fmt(r.wallArea, 1)]]) - 12 * S;
    if (r.openings.length)
      y = P.table(x, y, 'Проёмы', [['Марка', 15], ['Стена', 15], ['Тип', 20], ['Ширина', 20], ['Высота', 20], [m.outside ? 'Низ от нуля' : 'Низ от пола', 26], ['Проверен', 22]],
        r.openings.map(function (o) { return [o.mark, o.wallN, o.name, o.w, o.h, o.sill, o.checked ? 'да' : 'нет']; })) - 12 * S;
    y += 6 * S;
    var nt = [m.outside ? 'Размеры в мм по наружным граням стен. Ноль высот — земля у первого снятого угла.' : 'Размеры в мм, в чистоте по внутренним граням стен.',
              '* По скану iPhone, рулеткой не проверено.'];
    var unk = r.walls.filter(function (w) { return !w.tKnown; }).map(function (w) { return w.n; });
    if (unk.length) nt.push('Толщина стен ' + unk.join(', ') + ' показана условно (' + DEFAULT_T + ' мм).');
    if (r.openings.some(function (o) { return o.kind === 'door'; })) nt.push('Сторону открывания дверей проверить по месту.');
    r.warnings.forEach(function (s) { nt.push('Внимание: ' + s); });
    nt.forEach(function (s) { wrap(s, 108).forEach(function (l) { P.text(x, y, l, 2.5); y -= 4.5 * S; }); });
    return P.out;
  }
  function wrap(s, n) {
    var out = [''];
    s.split(' ').forEach(function (w) { var l = out[out.length - 1]; if (l && l.length + w.length >= n) out.push(w); else out[out.length - 1] = l ? l + ' ' + w : w; });
    return out;
  }
  function sheetExtras(m, r, prims) {         // DXF: заголовок, таблицы, примечания, развёртки под планом
    var S = m.scale || 50, b = bounds(prims), P = pen(S);
    P.text((b[0] + b[2]) / 2, b[3] + 8 * S, sheetTitle(m), 5, 1);
    var info = shift(infoBlock(m, r), b[0], b[1] - 12 * S), out = P.out.concat(info), f = facades(m, r);
    if (f.length) { var fb = bounds(f); out = out.concat(shift(f, b[0] - fb[0], bounds(info)[1] - 8 * S - fb[3])); }
    return out;
  }

  // ---------------------------------------------------------------- обмер снаружи
  // raw: {name, ortho, points:[[x,y,z]], closing:[x,y,z]|null, eave, ridge,
  //       items:[{id,kind,wall,off,w,h,sill}]} — метры; wall — номер стены от точки i к i+1
  function importOutside(raw) {
    var Q = raw.points.map(function (p) { return [p[0] * 1000, -p[2] * 1000]; }), N = Q.length, notes = [], ortho = raw.ortho !== false;
    if (N < 3) throw new Error('Нужно отметить хотя бы три угла дома.');
    var cum = [0], i;
    for (i = 1; i <= N; i++) cum.push(cum[i - 1] + hyp(sub(Q[i % N], Q[i - 1])));
    if (raw.closing) {          // невязку хода разложить по длине
      var e = sub([raw.closing[0] * 1000, -raw.closing[2] * 1000], Q[0]), k = hyp(e);
      Q = Q.map(function (p, n) { return add(p, e, -cum[n] / cum[N]); });
      notes.push('Обход дома сошёлся с ошибкой ' + Math.round(k) + ' мм на ' + fmt(cum[N] / 1000, 1) + ' м, она разложена по стенам.' + (k > cum[N] * 0.01 ? ' Это много: лучше переснять или ввести размеры с рулетки.' : ''));
    } else notes.push('Контур замкнут без возврата к первому углу: точность обхода не проверена.');
    var sx = 0, sy = 0, V = Q.map(function (p, n) {
      var v = sub(Q[(n + 1) % N], p), l = hyp(v), a = Math.atan2(v[1], v[0]);
      if (l < 50) throw new Error('Углы ' + (n + 1) + ' и ' + ((n + 1) % N + 1) + ' почти совпадают. Удалите лишнюю точку.');
      sx += l * Math.cos(4 * a); sy += l * Math.sin(4 * a);
      return { a: a / RAD, l: l };
    });
    var rot = -Math.atan2(sy, sx) / RAD / 4;
    var walls = V.map(function (v, n) {
      var a = norm180(v.a + rot), q = Math.round(a / 90) * 90;
      if (ortho && Math.abs(a - q) <= 6) a = norm180(q);
      return { id: 'f' + n, angle: a, scan: v.l, meas: null, t: null, added: false };
    });
    var ops = (raw.items || []).filter(function (o) { return walls[o.wall]; }).map(function (o, n) {
      return { id: String(o.id || n), wall: 'f' + o.wall, kind: o.kind, off: o.off * 1000, w: Math.round(o.w * 1000), h: Math.round(o.h * 1000),
               sill: Math.round(o.sill * 1000), checked: false, hinge: 'start', swing: 'in' };
    });
    if (areaOf(Q) < 0) {        // обход против часовой: снаружи начало стены слева
      walls.reverse().forEach(function (w) { w.angle = norm180(w.angle + 180); });
      ops.forEach(function (o) { var w = walls.filter(function (x) { return x.id === o.wall; })[0]; o.off = w.scan - o.off - o.w; });
    }
    solve(walls).forEach(function (l, n) { walls[n].scan = l; });
    ops.forEach(function (o) { o.off = Math.round(o.off); if (o.kind !== 'window' && Math.abs(o.sill) < 50) { o.h += o.sill; o.sill = 0; } });
    var H = num(raw.eave) && raw.eave > 0.3 ? Math.round(raw.eave * 1000) : 0;
    if (!H) { H = Math.max.apply(null, [2700].concat(ops.map(function (o) { return o.sill + o.h + 300; }))); notes.push('Высота стен не снята, принято ' + H + ' мм. Введите её вручную.'); }
    return { v: 1, name: raw.name || 'Дом снаружи', height: { scan: H, meas: null }, scale: 100, walls: walls, openings: ops, extra: [], notes: notes,
             outside: true, ridge: num(raw.ridge) ? Math.round(raw.ridge * 1000) : null };
  }

  // ---------------------------------------------------------------- крыша
  // f: {kind: gable|hip|shed|flat, L, W, rise, over, scale}; конёк вдоль L, rise — от верха стен до конька
  function roofCompute(f) {
    var L = f.L, W = f.W, o = f.over || 0, h = f.kind === 'flat' ? 0 : f.rise, warn = [];
    if (!(L > 0 && W > 0)) throw new Error('Введите длину и ширину дома.');
    if (f.kind !== 'flat' && !(h > 0)) throw new Error('Введите высоту конька над верхом стен.');
    if (f.kind === 'hip' && L < W) { var z = L; L = W; W = z; warn.push('У вальмовой крыши конёк идёт вдоль длинной стороны.'); }
    var run = f.kind === 'shed' ? W : W / 2, a = Math.atan(h / run), c = Math.cos(a);
    var plan = (L + 2 * o) * (W + 2 * o), raf = f.kind === 'shed' ? (W + 2 * o) / c : f.kind === 'flat' ? 0 : (W / 2 + o) / c;
    var ridge = f.kind === 'gable' ? L + 2 * o : f.kind === 'hip' ? L - W : 0;
    var e = W / 2 + o, hip = f.kind === 'hip' ? Math.sqrt(2 * e * e + Math.pow(e * Math.tan(a), 2)) : 0;
    return { L: L, W: W, over: o, rise: h, kind: f.kind, angle: a / RAD, percent: h / run * 100, area: plan / c / 1e6, planArea: plan / 1e6,
             rafter: Math.round(raf), ridge: Math.round(ridge), hip: Math.round(hip), warnings: warn };
  }
  var ROOF = { gable: 'двускатная', hip: 'вальмовая', shed: 'односкатная', flat: 'плоская' };
  function roofDraw(f) {
    var r = roofCompute(f), S = f.scale || 100, P = pen(S), o = r.over, L = r.L, W = r.W, y = W / 2;
    P.poly([[-o, -o], [L + o, -o], [L + o, W + o], [-o, W + o]], 'OBMER-WALL', 0.5);
    P.poly([[0, 0], [L, 0], [L, W], [0, W]], 'OBMER-HID');
    if (r.kind === 'gable') P.line(-o, y, L + o, y, 'OBMER-WALL', 0.5);
    if (r.kind === 'hip') {
      P.line(y, y, L - y, y, 'OBMER-WALL', 0.5);
      [[-o, -o, y], [-o, W + o, y], [L + o, -o, L - y], [L + o, W + o, L - y]].forEach(function (c) { P.line(c[0], c[1], c[2], y, 'OBMER-WALL', 0.5); });
    }
    function arrow(x, y1, y2, t) {        // стрелка по скату вниз
      var d = y2 > y1 ? 1 : -1;
      P.line(x, y1, x, y2, 'OBMER-OPEN'); P.line(x, y2, x - S, y2 - 3 * S * d, 'OBMER-OPEN'); P.line(x, y2, x + S, y2 - 3 * S * d, 'OBMER-OPEN');
      P.text(x + 2 * S, (y1 + y2) / 2 - S, t, 2.5);
    }
    var t = fmt(r.angle, 1) + '\u00B0';
    if (r.kind === 'gable' || r.kind === 'hip') { arrow(L / 2, y * 0.8, y * 0.2, t); arrow(L / 2, W - y * 0.8, W - y * 0.2, t); }
    if (r.kind === 'shed') arrow(L / 2, W * 0.8, W * 0.2, t);
    P.dims(o ? [-o, 0, L, L + o] : [0, L], -o - 10 * S, -o, false);
    P.dims(o ? [-o, 0, W, W + o] : [0, W], -o - 10 * S, -o, true);
    if (r.kind !== 'flat') {              // поперечный разрез справа
      var x = L + o + 30 * S + o, k = r.rise / (r.kind === 'shed' ? W : y), q = -o * k;
      P.line(x, 0, x + W, 0, 'OBMER-HID');
      if (r.kind === 'shed') P.line(x - o, q, x + W + o, r.rise + o * k, 'OBMER-WALL', 0.5);
      else { P.line(x - o, q, x + y, r.rise, 'OBMER-WALL', 0.5); P.line(x + y, r.rise, x + W + o, q, 'OBMER-WALL', 0.5); }
      P.dims([0, r.rise], x + W + o + 10 * S, x + W + o, true);
      P.dims([x, x + W], Math.min(q, 0) - 8 * S, Math.min(q, 0), false);
      P.text(x + y, Math.max(r.rise, 0) + (r.kind === 'shed' ? 12 : 6) * S, 'Поперечный профиль', 3.5, 1);
    }
    return { r: r, prims: P.out };
  }
  function roofView(f) { var d = roofDraw(f), r = d.r; r.prims = d.prims; r.bounds = bounds(d.prims); return r; }
  function roofInfo(f, r) {
    var S = f.scale || 100, P = pen(S), y;
    var rows = [['Тип', ROOF[r.kind]], ['Площадь кровли, кв.м', fmt(r.area, 1)], ['Площадь в плане, кв.м', fmt(r.planArea, 1)], ['Свес, мм', r.over]];
    if (r.kind !== 'flat') rows.push(['Уклон', fmt(r.angle, 1) + '\u00B0 (' + fmt(r.percent, 0) + '%)'], ['Высота конька над стенами, мм', r.rise], ['Длина ската со свесом, мм', r.rafter]);
    if (r.kind === 'gable' || r.kind === 'hip') rows.push(['Длина конька, мм', r.ridge]);
    if (r.kind === 'hip') rows.push(['Длина диагонального ребра, мм', r.hip]);
    y = P.table(0, 0, 'Показатели', [['Показатель', 65], ['Значение', 35]], rows) - 6 * S;
    wrap('Геометрия по скатам без толщины кровли и стропил. Свес одинаковый со всех сторон, скаты вальмы одного уклона.', 108).forEach(function (l) { P.text(0, y, l, 2.5); y -= 4.5 * S; });
    r.warnings.forEach(function (s) { P.text(0, y, s, 2.5); y -= 4.5 * S; });
    return P.out;
  }
  function roofDxf(f) {
    var d = roofDraw(f), S = f.scale || 100, b = bounds(d.prims), P = pen(S);
    P.text((b[0] + b[2]) / 2, b[3] + 8 * S, 'План крыши. ' + (f.name || ''), 5, 1);
    return toDxf(d.prims.concat(P.out, shift(roofInfo(f, d.r), b[0], b[1] - 14 * S)), S);
  }

  // ---------------------------------------------------------------- этаж одним чертежом
  function floorDxf(f) {
    var S = 50, g = assemble(f.rooms), m = floorMain(g, S), b = bounds(m), P = pen(S);
    P.text((b[0] + b[2]) / 2, b[3] + 8 * S, 'Обмерный план. ' + f.name, 5, 1);
    return toDxf(m.concat(P.out, shift(floorInfo(g, S), b[2] + 20 * S, b[3] - 8 * S)), S);
  }

  // ---------------------------------------------------------------- DXF R12
  var LAYERS = [['OBMER-WALL', 7, 'CONTINUOUS'], ['OBMER-OPEN', 4, 'CONTINUOUS'], ['OBMER-HID', 8, 'DASHED'],
                ['OBMER-DIM', 3, 'CONTINUOUS'], ['OBMER-TEXT', 7, 'CONTINUOUS'], ['OBMER-NUM', 1, 'CONTINUOUS'],
                ['OBMER-TABLE', 7, 'CONTINUOUS'], ['OBMER-EXTRA', 6, 'CONTINUOUS']];
  var CP = /[^\u0000-\u007F\u0410-\u044F\u0401\u0451\u00AB\u00BB\u2116\u2013\u2014\u00B0\u00B1]/g;
  function clean(s) {
    return String(s).replace(/[\r\n\t]+/g, ' ').replace(/%%/g, '% %')
      .replace(CP, function (c) { return '\\U+' + ('0000' + c.charCodeAt(0).toString(16).toUpperCase()).slice(-4); });
  }
  function toDxf(prims, S) {
    var g = [], b = bounds(prims);
    function p(c, v) { g.push(('  ' + c).slice(-3) + '\n' + v); }
    function f(v) { var s = (Math.round(v * 1e4) / 1e4).toString(); return s === '-0' ? '0' : s; }
    function xy(n, x, y) { p(10 + n, f(x)); p(20 + n, f(y)); p(30 + n, '0'); }
    p(0, 'SECTION'); p(2, 'HEADER');
    p(9, '$ACADVER'); p(1, 'AC1009'); p(9, '$DWGCODEPAGE'); p(3, 'ANSI_1251');
    p(9, '$INSBASE'); xy(0, 0, 0);
    p(9, '$EXTMIN'); xy(0, b[0], b[1]); p(9, '$EXTMAX'); xy(0, b[2], b[3]);
    p(9, '$LTSCALE'); p(40, S); p(9, '$TEXTSTYLE'); p(7, 'SPDS'); p(9, '$CLAYER'); p(8, '0'); p(9, '$MEASUREMENT'); p(70, 1);
    p(0, 'ENDSEC');
    p(0, 'SECTION'); p(2, 'TABLES');
    p(0, 'TABLE'); p(2, 'LTYPE'); p(70, 2);
    p(0, 'LTYPE'); p(2, 'CONTINUOUS'); p(70, 0); p(3, 'Solid line'); p(72, 65); p(73, 0); p(40, 0);
    p(0, 'LTYPE'); p(2, 'DASHED'); p(70, 0); p(3, '__ __ __'); p(72, 65); p(73, 2); p(40, 3); p(49, 2); p(49, -1);
    p(0, 'ENDTAB');
    p(0, 'TABLE'); p(2, 'LAYER'); p(70, LAYERS.length + 1);
    [['0', 7, 'CONTINUOUS']].concat(LAYERS).forEach(function (l) { p(0, 'LAYER'); p(2, l[0]); p(70, 0); p(62, l[1]); p(6, l[2]); });
    p(0, 'ENDTAB');
    p(0, 'TABLE'); p(2, 'STYLE'); p(70, 2);
    [['STANDARD', 'txt'], ['SPDS', 'isocpeur.ttf']].forEach(function (s) {
      p(0, 'STYLE'); p(2, s[0]); p(70, 0); p(40, 0); p(41, 1); p(50, 0); p(71, 0); p(42, 2.5); p(3, s[1]); p(4, '');
    });
    p(0, 'ENDTAB'); p(0, 'ENDSEC');
    p(0, 'SECTION'); p(2, 'BLOCKS'); p(0, 'ENDSEC');
    p(0, 'SECTION'); p(2, 'ENTITIES');
    prims.forEach(function (e) {
      var q = e.p;
      if (e.k === 'l' && e.w) {
        p(0, 'POLYLINE'); p(8, e.lay); p(66, 1); xy(0, 0, 0); p(70, 0); p(40, f(e.w)); p(41, f(e.w));
        p(0, 'VERTEX'); p(8, e.lay); xy(0, q[0], q[1]);
        p(0, 'VERTEX'); p(8, e.lay); xy(0, q[2], q[3]);
        p(0, 'SEQEND'); p(8, e.lay);
      } else if (e.k === 'l') { p(0, 'LINE'); p(8, e.lay); xy(0, q[0], q[1]); xy(1, q[2], q[3]); }
      else if (e.k === 'a' && q[4] - q[3] === 360) { p(0, 'CIRCLE'); p(8, e.lay); xy(0, q[0], q[1]); p(40, f(q[2])); }
      else if (e.k === 'a') { p(0, 'ARC'); p(8, e.lay); xy(0, q[0], q[1]); p(40, f(q[2])); p(50, f(q[3])); p(51, f(q[4])); }
      else {
        p(0, 'TEXT'); p(8, e.lay); xy(0, q[0], q[1]); p(40, f(q[2])); p(1, clean(e.s)); p(50, f(q[3])); p(7, 'SPDS');
        if (e.al) { p(72, e.al); xy(1, q[0], q[1]); }
      }
    });
    p(0, 'ENDSEC'); p(0, 'EOF');
    return g.join('\n').replace(/\n/g, '\r\n') + '\r\n';
  }

  // ---------------------------------------------------------------- PDF: листы с рамкой и штампом
  var SHEETS = [['A4', 210, 297], ['A3', 420, 297], ['A2', 594, 420], ['A1', 841, 594]];
  var SCALES = [20, 25, 50, 100, 200, 500];
  function toPaper(prims, S, x, y) {
    return prims.map(function (e) {
      var p = e.p.map(function (v) { return v / S; });
      if (e.k === 'a') { p[3] = e.p[3]; p[4] = e.p[4]; }
      if (e.k === 't') p[3] = e.p[3];
      p[0] += x; p[1] += y;
      if (e.k === 'l') { p[2] += x; p[3] += y; }
      return { k: e.k, lay: e.lay, w: e.w / S, p: p, s: e.s, al: e.al, mw: e.mw && e.mw / S };
    });
  }
  function frame(W, H, t) {     // рамка и основная надпись формы 3 (ГОСТ Р 21.101)
    var P = pen(1), F = 'FRAME', x0 = W - 190, y0 = 5, i, x;
    P.poly([[20, 5], [W - 5, 5], [W - 5, H - 5], [20, H - 5]], F, 0.5);
    P.poly([[x0, y0], [W - 5, y0], [W - 5, y0 + 55], [x0, y0 + 55]], F, 0.5);
    for (i = 1; i < 11; i++) P.line(x0, y0 + 5 * i, x0 + 65, y0 + 5 * i, F, i === 6 || i === 7 ? 0.5 : 0);
    [10, 20, 30, 40, 55, 65].forEach(function (d, k) { P.line(x0 + d, k === 0 || k === 2 ? y0 + 30 : y0, x0 + d, y0 + 55, F, 0.5); });
    function cell(a, b, y, s, h) { P.text((a + b) / 2, y - h / 2, s, h, 1, F, 0, b - a - 1.5); }
    ['Изм.', 'Кол.уч.', 'Лист', '№ док.', 'Подп.', 'Дата'].forEach(function (s, k) { var e = [0, 10, 20, 30, 40, 55, 65]; cell(x0 + e[k], x0 + e[k + 1], y0 + 32.5, s, 2.5); });
    P.text(x0 + 1, y0 + 26.3, 'Обмерил', 2.5, 0, F); P.text(x0 + 1, y0 + 21.3, 'Проверил', 2.5, 0, F);
    x = x0 + 65;
    P.line(x, y0 + 45, W - 5, y0 + 45, F, 0.5); P.line(x, y0 + 30, W - 5, y0 + 30, F, 0.5); P.line(x, y0 + 15, W - 5, y0 + 15, F, 0.5);
    P.line(x + 70, y0, x + 70, y0 + 30, F, 0.5); P.line(x + 70, y0 + 25, W - 5, y0 + 25, F, 0.5);
    P.line(x + 85, y0 + 15, x + 85, y0 + 30, F, 0.5); P.line(x + 100, y0 + 15, x + 100, y0 + 30, F, 0.5);
    cell(x, W - 5, y0 + 37.5, t.object, 5);
    cell(x, x + 70, y0 + 22.5, t.part, 3.5); 
    var name = wrap(t.title, 34).slice(0, 3);
    name.forEach(function (l, k) { cell(x, x + 70, y0 + 7.5 + (name.length - 1) * 2.4 - 4.8 * k, l, 3); });
    [['Стадия', 'ОИ', 70, 85], ['Лист', t.n, 85, 100], ['Листов', t.of, 100, 120]].forEach(function (c) {
      cell(x + c[2], x + c[3], y0 + 27.5, c[0], 2.5); cell(x + c[2], x + c[3], y0 + 20, c[1], 3.5);
    });
    cell(x + 70, x + 120, y0 + 10, t.scale ? 'Масштаб 1:' + t.scale : '', 3); cell(x + 70, x + 120, y0 + 5, t.date, 2.5);
    return P.out;
  }
  // Главный вид и таблицы: рядом или друг под другом, на наименьшем подходящем формате.
  function compose(make, scale) {
    var list = [scale].concat(SCALES.filter(function (x) { return x > scale; }));
    for (var i = 0; i < list.length; i++) {
      var S = list[i], c = make(S), a = bounds(c.main), b = c.info.length ? bounds(c.info) : [0, 0, 0, 0];
      var aw = (a[2] - a[0]) / S, ah = (a[3] - a[1]) / S, bw = (b[2] - b[0]) / S, bh = (b[3] - b[1]) / S;
      for (var k = 0; k < SHEETS.length; k++) {
        var W = SHEETS[k][1], H = SHEETS[k][2], X = 24, top = H - 21, free = top - 64, iw = W - 33;
        function title() { var P = pen(1); P.text((X + W - 9) / 2, H - 14, c.title, 5, 1, 'OBMER-TEXT', 0, iw); return P.out; }
        if (Math.max(aw, bw) <= iw && ah + 10 + bh <= free)
          return { W: W, H: H, S: S, prims: title().concat(toPaper(c.main, S, X + (iw - aw) / 2 - a[0] / S, top - a[3] / S), toPaper(c.info, S, X - b[0] / S, top - ah - 10 - b[3] / S)) };
        if (aw + 12 + bw <= iw && bh <= free && (ah <= free || (ah <= H - 30 && aw + 12 <= W - 190 - X)))
          return { W: W, H: H, S: S, prims: title().concat(toPaper(c.main, S, X - a[0] / S, top - a[3] / S), toPaper(c.info, S, W - 9 - bw - b[0] / S, top - b[3] / S)) };
      }
    }
    throw new Error('Чертёж не помещается на лист А1 даже в масштабе 1:500.');
  }
  function packSheets(make, scale, title) {    // развёртки рядами, сколько нужно листов
    var list = [scale].concat(SCALES.filter(function (x) { return x > scale; }));
    for (var i = 0; i < list.length; i++) {
      var S = list[i], bl = make(S).map(function (b) { var q = bounds(b); return { p: b, q: q, w: (q[2] - q[0]) / S, h: (q[3] - q[1]) / S }; });
      if (!bl.length) return [];
      for (var k = 0; k < SHEETS.length; k++) {
        var W = SHEETS[k][1], H = SHEETS[k][2], top = H - 21, iw = W - 33;
        if (bl.some(function (b) { return b.w > iw || b.h > top - 64; })) continue;
        var pages = [], cur = null, x, y, row;
        bl.forEach(function (b) {
          if (cur && x + b.w > W - 9) { x = 24; y -= row + 8; row = 0; }
          if (!cur || y - b.h < 64) { cur = { W: W, H: H, S: S, prims: [] }; pages.push(cur); x = 24; y = top; row = 0;
            var P = pen(1); P.text((24 + W - 9) / 2, H - 14, title, 5, 1, 'OBMER-TEXT', 0, iw); cur.prims = P.out; }
          cur.prims = cur.prims.concat(toPaper(b.p, S, x - b.q[0] / S, y - b.q[3] / S));
          x += b.w + 10; row = Math.max(row, b.h);
        });
        return pages;
      }
    }
    return [];
  }
  function withScale(m, S) { var c = JSON.parse(JSON.stringify(m)); c.scale = S; return c; }

  // план этажа в сборе
  function floorMain(g, S) {
    var P = pen(S);
    g.walls.forEach(function (w) {
      function at(x, y) { return [w.a[0] + w.u[0] * x + w.out[0] * y, w.a[1] + w.u[1] * x + w.out[1] * y]; }
      function ln(a, b, lay, th) { P.line(a[0], a[1], b[0], b[1], lay, th); }
      strips(w).forEach(function (q) {
        if (q.open && q.first && w.e0 < 0) { ln(at(w.e0, w.t), at(0, w.t), 'OBMER-WALL', 0.5); ln(at(0, 0), at(0, w.t), 'OBMER-WALL', 0.5); }
        if (q.open && q.last && w.e1 > w.len) { ln(at(w.len, w.t), at(w.e1, w.t), 'OBMER-WALL', 0.5); ln(at(w.len, 0), at(w.len, w.t), 'OBMER-WALL', 0.5); }
        if (!q.open) {
          ln(at(q.a0, 0), at(q.a1, 0), 'OBMER-WALL', 0.5); ln(at(q.b0, w.t), at(q.b1, w.t), 'OBMER-WALL', 0.5);
          if (q.first === false) ln(at(q.a0, 0), at(q.a0, w.t), 'OBMER-WALL', 0.5);
          if (q.last === false) ln(at(q.a1, 0), at(q.a1, w.t), 'OBMER-WALL', 0.5);
        } else if (q.kind === 'window' || (q.kind === 'door' && q.a1 - q.a0 > WIDE)) [0, 0.42, 0.58, 1].forEach(function (d) { ln(at(q.a0, w.t * d), at(q.a1, w.t * d), 'OBMER-OPEN'); });
        else {
          ln(at(q.a0, 0), at(q.a1, 0), 'OBMER-HID'); ln(at(q.a0, w.t), at(q.a1, w.t), 'OBMER-HID');
        }
      });
    });
    g.walls.forEach(function (w) {            // полотна и марки
      function at(x, y) { return [w.a[0] + w.u[0] * x + w.out[0] * y, w.a[1] + w.u[1] * x + w.out[1] * y]; }
      var rot = readable(w.u), up = dirOf(rot + 90);
      w.ops.forEach(function (o) {
        var c = add(at(o.off + o.w / 2, w.t / 2), up, -0.9 * S);
        if (o.kind === 'door' && o.w <= WIDE) {
          var ex = o.swing === 'out', y = ex ? w.t : 0, sg = ex ? 1 : -1, h = o.hinge === 'end' ? o.off + o.w : o.off, f = o.hinge === 'end' ? o.off : o.off + o.w;
          var C = at(h, y), v1 = sub(at(f, y), C), v2 = sub(at(h, y + sg * o.w), C), a1 = Math.atan2(v1[1], v1[0]) / RAD, a2 = Math.atan2(v2[1], v2[0]) / RAD, z;
          if (cross(v1, v2) < 0) { z = a1; a1 = a2; a2 = z; }
          P.line(C[0], C[1], C[0] + v2[0], C[1] + v2[1], 'OBMER-OPEN', 0.35);
          P.out.push({ k: 'a', lay: 'OBMER-OPEN', w: 0, p: [C[0], C[1], o.w, (a1 + 360) % 360, (a2 + 360) % 360] });
        }
        P.text(c[0], c[1], o.mark, 1.8, 1, 'OBMER-TEXT', rot);
      });
    });
    g.rooms.forEach(function (r) {
      var c = labelPoint(r.poly), t = fmt(r.area, 2), done = [];
      var xs = r.poly.map(function (p) { return p[0]; }), ys = r.poly.map(function (p) { return p[1]; });
      var bw = Math.max.apply(null, xs) - Math.min.apply(null, xs), bh = Math.max.apply(null, ys) - Math.min.apply(null, ys);
      var side = 1e18;
      r.poly.forEach(function (p, n) { side = Math.min(side, segDist(c, p, r.poly[(n + 1) % r.poly.length])); });
      var tall = bh > 1.3 * bw && side * 2 / S < r.name.length * 2.1, k = side * 2 / S < 24 ? 0.7 : 1, rot = tall ? 90 : 0;
      function put(dy, s, h) { P.text(c[0] - (tall ? dy * k * S : 0), c[1] + (tall ? 0 : dy * k * S), s, h * k, 1, 'OBMER-TEXT', rot, tall ? bh / S - 4 : Math.max(side * 2 / S, 10)); }
      put(2.5, r.name, 3.5); put(-2.5, t, 3); put(-6.8, 'h=' + r.h + (r.hKnown ? '' : '*'), 2);
      var lw = t.length * k * S, ly = -3.3 * k * S;
      if (tall) P.line(c[0] - ly, c[1] - lw, c[0] - ly, c[1] + lw, 'OBMER-TEXT'); else P.line(c[0] - lw, c[1] + ly, c[0] + lw, c[1] + ly, 'OBMER-TEXT');
      // размеры внутри комнаты: цепочка проёмов ближе к стене, полная длина дальше; равные стены не повторяются
      r.walls.slice().sort(function (x, y) { return y.ops.length - x.ops.length; }).forEach(function (w) {
        if (w.len < 250) return;
        var st = [0];
        w.ops.forEach(function (o) { [o.off, o.off + o.w].forEach(function (v) { if (v > st[st.length - 1]) st.push(v); }); });
        if (w.len > st[st.length - 1]) st.push(w.len);
        var row = 4;
        if (st.length > 2) { run(w, st, null, row); row += 4.5; }
        if (done.some(function (d) { return Math.abs(dot(d.u, w.u)) > 0.99 && Math.abs(d.len - w.len) <= (w.len < 600 ? 40 : 3); })) return;
        done.push(w);
        run(w, [0, w.len], [w.len + (w.measured ? '' : '*')], row);
      });
    });
    function run(w, st, labels, dist) {
      var rot = readable(w.u), up = dirOf(rot + 90), tick = dirOf(rot + 45), alt = 0;
      function at(x, y) { return [w.a[0] + w.u[0] * x - w.out[0] * y, w.a[1] + w.u[1] * x - w.out[1] * y]; }
      function ln(p, q, th) { P.line(p[0], p[1], q[0], q[1], 'OBMER-DIM', th); }
      ln(at(st[0], dist * S), at(st[st.length - 1], dist * S));
      st.forEach(function (x, i) {
        var c = at(x, dist * S);
        ln(add(c, tick, -S), add(c, tick, S), 0.3);
        if (i && i < st.length - 1) ln(at(x, S), at(x, (dist + 1) * S));
        if (!i) return;
        var L = x - st[i - 1], t = labels ? labels[i - 1] : String(Math.round(L)), low = t.length * 1.25 * S > L && alt++ % 2;
        var m = add(at((x + st[i - 1]) / 2, dist * S), up, (low ? -2.8 : 0.8) * S);
        P.text(m[0], m[1], t, 2, 1, 'OBMER-DIM', rot);
      });
    }
    var b = bounds(P.out);
    P.dims([b[0], b[2]], b[1] - 9 * S, b[1], false); P.dims([b[1], b[3]], b[0] - 9 * S, b[0], true);
    return P.out;
  }
  function floorInfo(g, S) {
    var P = pen(S), y, sum = 0, ops = [];
    y = P.table(0, 0, 'Экспликация помещений', [['№', 10], ['Наименование', 60], ['Площадь, кв.м', 30], ['Высота, мм', 25]],
      g.rooms.map(function (r, i) { sum += r.area; return [i + 1, r.name, fmt(r.area, 2), r.h + (r.hKnown ? '' : '*')]; }).concat([['', 'Итого', fmt(sum, 2), '']])) - 12 * S;
    g.walls.forEach(function (w) { ops = ops.concat(w.ops); });
    ops.sort(function (a, b) { return a.mark[0] === b.mark[0] ? parseInt(a.mark.slice(1), 10) - parseInt(b.mark.slice(1), 10) : a.mark < b.mark ? -1 : 1; });
    if (ops.length) y = P.table(0, y, 'Проёмы', [['Марка', 15], ['Тип', 25], ['Ширина', 25], ['Высота', 25], ['Низ от пола', 35]],
      ops.map(function (o) { return [o.mark, KIND_NAME[o.kind], Math.round(o.w), o.h, o.sill]; })) - 12 * S;
    y += 6 * S;
    ['Размеры в мм, в чистоте по внутренним граням стен.', '* По скану iPhone, рулеткой не проверено.', 'Марки проёмов сквозные по этажу, на листах комнат своя нумерация.',
      'Толщина стен без промера условно ' + DEFAULT_T + ' мм.'].concat(g.clusters > 1 ? ['Внимание: этаж не собран, несостыкованные части показаны рядом.'] : [], g.warnings.map(function (x) { return 'Внимание: ' + x; }))
      .forEach(function (t) { wrap(t, 80).forEach(function (l) { P.text(0, y, l, 2.5); y -= 4.5 * S; }); });
    return P.out;
  }
  function floorView(f) {       // экран сборки этажа
    var g = assemble(f.rooms), p = floorMain(g, 50);
    return { prims: p, bounds: bounds(p), pieces: g.pieces, warnings: g.warnings };
  }
  // куски стены между краями проёмов: внутренняя грань a0..a1, наружная b0..b1
  function strips(w, more) {
    var bp = [0, w.len], out = [];
    (more || []).forEach(function (b) { bp.push(Math.max(0, Math.min(w.len, b.lo)), Math.max(0, Math.min(w.len, b.hi))); });
    w.ops.forEach(function (o) { [o.off, o.off + o.w].forEach(function (v) { bp.push(Math.max(0, Math.min(w.len, v))); }); });
    bp.sort(function (a, b) { return a - b; });
    for (var i = 0; i + 1 < bp.length; i++) {
      var a = bp[i], b = bp[i + 1];
      if (b - a < 1) continue;
      var o = w.ops.filter(function (q) { return q.off < (a + b) / 2 && q.off + q.w > (a + b) / 2; });
      out.push({ a0: a, a1: b, b0: a < 1 && !o.length ? w.e0 : a, b1: b > w.len - 1 && !o.length ? w.e1 : b, ops: o, open: o.length > 0, kind: o.length ? o[0].kind : null, first: a < 1, last: b > w.len - 1 });
    }
    return out;
  }

  // f: {name, date, floors:[{name, rooms}], outside:[модели], roof, pick}
  // pick: {floor, rooms:[rid], walls:[rid], outside, facades, roof}; без pick — всё.
  function pdfPages(f) {
    var pages = [], k = f.pick;
    function push(list, part, title) { [].concat(list).forEach(function (p) { p.part = part; p.title = title; pages.push(p); }); }
    function plan(m, part) {
      push(compose(function (S) { var c = withScale(m, S), r = compute(c); return { main: draw(c, r), info: infoBlock(c, r), title: sheetTitle(c) }; }, m.scale || 50), part, sheetTitle(m));
    }
    function sides(m, part) {
      var t = (m.outside ? 'Фасады. ' : 'Развёртки стен. ') + m.name;
      push(packSheets(function (S) { var c = withScale(m, S); return facadeBlocks(c, compute(c)); }, m.scale || 50, t), part, t);
    }
    (f.floors || []).forEach(function (fl) {
      if (!k || k.floor) {
        var g = assemble(fl.rooms), t = 'Обмерный план. ' + fl.name;
        push(compose(function (S) { return { main: floorMain(g, S), info: floorInfo(g, S), title: t }; }, 50), fl.name, t);
      }
    });
    (f.floors || []).forEach(function (fl) {
      fl.rooms.forEach(function (m) {
        if (!k || (k.rooms || []).indexOf(m.rid) >= 0) plan(m, fl.name);
        if (!k || (k.walls || []).indexOf(m.rid) >= 0) sides(m, fl.name);
      });
    });
    (f.outside || []).forEach(function (m) {
      if (!k || k.outside) plan(m, 'Обмер снаружи');
      if (!k || k.facades) sides(m, 'Обмер снаружи');
    });
    if (f.roof && (!k || k.roof)) push(compose(function (S) { var c = withScale(f.roof, S), d = roofDraw(c); return { main: d.prims, info: roofInfo(c, d.r), title: 'План крыши' }; }, f.roof.scale || 100), 'Крыша', 'План крыши');
    if (!pages.length) throw new Error('Печатать нечего: не выбрано ни одного листа.');
    return pages.map(function (p, i) {
      return { w: p.W, h: p.H, prims: frame(p.W, p.H, { object: f.name || 'Объект', part: p.part, title: p.title, n: i + 1, of: pages.length, scale: p.S, date: f.date || '' }).concat(p.prims) };
    });
  }

  // ---------------------------------------------------------------- 3D: просмотр и значки
  // Призмы {poly (против часовой), z, h, c}. f — как у pdfPages.
  function solids(f) {
    var out = [], z = 0;
    function wall(w, z0) {
      function at(x, y) { return [w.a[0] + w.u[0] * x + w.out[0] * y, w.a[1] + w.u[1] * x + w.out[1] * y]; }
      strips(w, w.back).forEach(function (q) {
        var mid = (q.a0 + q.a1) / 2, bk = (w.back || []).filter(function (x) { return x.lo < mid && x.hi > mid; })[0];
        var holes = q.ops.map(function (o) { return [Math.max(0, o.sill), Math.min(w.h, o.sill + o.h)]; }).sort(function (a, b) { return a[0] - b[0]; }), y = 0;
        var poly = [at(q.a0, 0), at(q.a1, 0), at(q.b1, w.t), at(q.b0, w.t)];
        if (q.open && q.first && w.e0 < 0) out.push({ poly: [at(0, 0), at(0, w.t), at(w.e0, w.t)], z: z0, h: w.h, c: 'wall', cap: true });
        if (q.open && q.last && w.e1 > w.len) out.push({ poly: [at(w.len, 0), at(w.e1, w.t), at(w.len, w.t)], z: z0, h: w.h, c: 'wall', cap: true });
        holes.concat([[w.h, w.h]]).forEach(function (h) {
          if (h[0] - y > 5) out.push({ poly: poly, z: z0 + y, h: h[0] - y, c: 'wall', cap: h[0] >= w.h - 5, sides: [w.color, w.color, bk && bk.color, w.color] });
          y = Math.max(y, h[1]);
        });
        q.ops.forEach(function (o) {
          if (o.kind === 'opening') return;
          out.push({ poly: [at(q.a0, w.t / 2 - 25), at(q.a1, w.t / 2 - 25), at(q.a1, w.t / 2 + 25), at(q.a0, w.t / 2 + 25)], z: z0 + o.sill, h: Math.min(o.h, w.h - o.sill), c: o.kind, color: o.color });
        });
      });
    }
    (f.floors || []).forEach(function (fl) {
      if (!fl.rooms.length) return;
      var g = assemble(fl.rooms);
      g.walls.forEach(function (w) { wall(w, z); });
      g.rooms.forEach(function (r) { out.push({ poly: r.poly.slice().reverse(), z: z - 30, h: 30, c: 'floor', color: r.floor3d }); });
      z += Math.max.apply(null, g.rooms.map(function (r) { return r.h; })) + 300;
    });
    var gap = 0, faces = [];
    (f.outside || []).forEach(function (m, i) {
      var r = compute(m), xs = r.corners.map(function (p) { return p[0]; }), ys = r.corners.map(function (p) { return p[1]; });
      var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys), N = r.walls.length;
      function mv(p) { return [p[0] - x0 + gap, p[1] - y0]; }
      r.walls.forEach(function (w, q) {
        wall({ a: mv(w.a), u: w.u, out: w.out, len: w.len, t: w.t, h: r.height, e0: dot(sub(r.outer[q], w.a), w.u), e1: dot(sub(r.outer[(q + 1) % N], w.a), w.u),
               ops: r.openings.filter(function (o) { return o.wall === w.id; }) }, 0);
      });
      out.push({ poly: r.corners.map(mv), z: -30, h: 30, c: 'floor' });
      if (i === 0 && f.roof && N === 4) faces = roofFaces(f.roof, x1 - x0, y1 - y0, r.height);
      gap += x1 - x0 + 3000;
    });
    return { solids: out, faces: faces };
  }
  function roofFaces(f, X, Y, H) {        // скаты над прямоугольным домом X×Y
    var r = roofCompute(f), alongX = (r.L >= r.W) === (X >= Y), L = alongX ? X : Y, W = alongX ? Y : X, o = r.over;
    var k = r.kind === 'flat' ? 0 : r.rise / (r.kind === 'shed' ? W : W / 2), e = H - o * k, top = H + r.rise, m = W / 2;
    function P(x, y, z) { return alongX ? [x, y, z] : [y, x, z]; }
    var q;
    if (r.kind === 'flat') q = [[P(-o, -o, H), P(L + o, -o, H), P(L + o, W + o, H), P(-o, W + o, H)]];
    else if (r.kind === 'shed') q = [[P(-o, -o, e), P(L + o, -o, e), P(L + o, W + o, top + o * k), P(-o, W + o, top + o * k)]];
    else if (r.kind === 'gable') q = [[P(-o, -o, e), P(L + o, -o, e), P(L + o, m, top), P(-o, m, top)], [P(L + o, W + o, e), P(-o, W + o, e), P(-o, m, top), P(L + o, m, top)],
      [P(0, 0, H), P(0, m, top), P(0, W, H)], [P(L, 0, H), P(L, W, H), P(L, m, top)]];
    else { var a = Math.min(m, L / 2), b = L - a;
      q = [[P(-o, -o, e), P(L + o, -o, e), P(b, m, top), P(a, m, top)], [P(L + o, W + o, e), P(-o, W + o, e), P(a, m, top), P(b, m, top)],
        [P(-o, W + o, e), P(-o, -o, e), P(a, m, top)], [P(L + o, -o, e), P(L + o, W + o, e), P(b, m, top)]]; }
    return q.map(function (p, i) { return { p: p, c: r.kind === 'gable' && i > 1 ? 'wall' : 'roof' }; });
  }
  function earcut(P) {                    // треугольники простого многоугольника (против часовой)
    var ix = P.map(function (_, i) { return i; }), out = [], guard = 0;
    while (ix.length > 3 && guard++ < 1000) {
      for (var i = 0, cut = false; i < ix.length && !cut; i++) {
        var a = P[ix[(i + ix.length - 1) % ix.length]], b = P[ix[i]], c = P[ix[(i + 1) % ix.length]];
        if (cross(sub(b, a), sub(c, b)) <= 0) continue;
        var hit = ix.some(function (k) {
          var p = P[k];
          return p !== a && p !== b && p !== c && cross(sub(b, a), sub(p, a)) >= 0 && cross(sub(c, b), sub(p, b)) >= 0 && cross(sub(a, c), sub(p, c)) >= 0;
        });
        if (hit) continue;
        out.push([ix[(i + ix.length - 1) % ix.length], ix[i], ix[(i + 1) % ix.length]]); ix.splice(i, 1); cut = true;
      }
      if (!cut) ix.splice(0, 1);          // вырожденная вершина
    }
    if (ix.length === 3) out.push(ix);
    return out;
  }
  function scene(f) {                     // метры, Y вверх, центр в нуле
    var g = solids(f), groups = {}, lo = [1e18, 1e18, 1e18], hi = [-1e18, -1e18, -1e18];
    function tri(c, a, b, d) { var v = groups[c] = groups[c] || []; [a, b, d].forEach(function (p) { for (var i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]); } v.push(p); }); }
    g.solids.forEach(function (s) {
      var P = s.poly, a = s.z, b = s.z + s.h, own = f.plain || !s.color ? s.c : (s.c === 'window' ? 'window' : '') + s.color;
      earcut(P).forEach(function (t) {
        tri(s.cap ? 'cap' : own, P[t[0]].concat(b), P[t[1]].concat(b), P[t[2]].concat(b));
        tri(own, P[t[2]].concat(a), P[t[1]].concat(a), P[t[0]].concat(a));
      });
      P.forEach(function (p, i) { var q = P[(i + 1) % P.length], c = !f.plain && s.sides && s.sides[i] || own; tri(c, p.concat(a), q.concat(a), q.concat(b)); tri(c, p.concat(a), q.concat(b), p.concat(b)); });
    });
    g.faces.forEach(function (x) { for (var i = 1; i + 1 < x.p.length; i++) tri(x.c, x.p[0], x.p[i], x.p[i + 1]); });
    var c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, 0];
    if (!Object.keys(groups).length) throw new Error('Показывать пока нечего: нет ни одного обмера.');
    return { size: [(hi[0] - lo[0]) / 1000, (hi[2] - lo[2]) / 1000, (hi[1] - lo[1]) / 1000],
             groups: Object.keys(groups).map(function (k) { var v = []; groups[k].forEach(function (p) { v.push((p[0] - c[0]) / 1000, p[2] / 1000, -(p[1] - c[1]) / 1000); }); return { c: k, v: v }; }) };
  }
  // Значок: iso — объёмный макет со срезанными стенами, иначе вид сверху. Координаты 0..1, Y вниз.
  function icon(f) {
    var g = solids(f), iso = f.mode === 'iso', CUT = f.floors && f.floors.length ? 1500 : 1e9, polys = [];
    var az = 0.5, el = 0.9, ca = Math.cos(az), sa = Math.sin(az), se = Math.sin(el), ce = Math.cos(el);
    function pr(p) { var x = p[0] * ca - p[1] * sa, y = p[0] * sa + p[1] * ca; return [x, -(y * se + p[2] * ce), y * ce - p[2] * se]; }
    function face(pts, c, s, layer) {
      var q = pts.map(iso ? pr : function (p) { return [p[0], -p[1], -p[2]]; }), d = 0;
      q.forEach(function (p) { d += p[2] / q.length; });
      polys.push({ c: c, s: s, d: d, l: layer, q: q });
    }
    g.solids.forEach(function (s) {
      if (s.c !== 'floor' && s.z >= CUT) return;
      var P = s.poly, b = Math.min(s.z + s.h, s.c === 'floor' ? 1e9 : CUT), L = s.c === 'floor' ? 0 : 1;
      if (iso && L) P.forEach(function (p, i) {
        var q = P[(i + 1) % P.length], n = [q[1] - p[1], p[0] - q[0]], k = hyp(n) || 1;
        if ((n[0] * sa + n[1] * ca) >= 0) return;       // грань смотрит от нас
        face([p.concat(s.z), q.concat(s.z), q.concat(b), p.concat(b)], s.c, 0.55 + 0.3 * Math.max(0, n[0] * -0.8 / k + 0.2), L);
      });
      face(P.map(function (p) { return p.concat(b); }), s.c === 'wall' ? 'cap' : s.c, 1, L);
    });
    g.faces.forEach(function (x, i) { if (iso || x.c === 'roof') face(x.p, x.c, 0.75 + 0.1 * (i % 3), x.c === 'roof' ? 2 : 1.5); });
    polys.sort(function (a, b) { return a.l - b.l || b.d - a.d; });
    var x0 = 1e18, y0 = 1e18, x1 = -1e18, y1 = -1e18;
    polys.forEach(function (p) { p.q.forEach(function (v) { x0 = Math.min(x0, v[0]); x1 = Math.max(x1, v[0]); y0 = Math.min(y0, v[1]); y1 = Math.max(y1, v[1]); }); });
    var k = 1 / Math.max(x1 - x0, y1 - y0, 1), ox = (1 - (x1 - x0) * k) / 2, oy = (1 - (y1 - y0) * k) / 2;
    return polys.map(function (p) { var v = []; p.q.forEach(function (a) { v.push(Math.round(((a[0] - x0) * k + ox) * 1e4) / 1e4, Math.round(((a[1] - y0) * k + oy) * 1e4) / 1e4); }); return { c: p.c, s: Math.round(p.s * 100) / 100, p: v }; });
  }

  // ---------------------------------------------------------------- IFC 2x3 для ArchiCAD
  // Собрать комнаты этажа в общих координатах. RoomPlan даёт соседним комнатам одну плоскость
  // стены, поэтому комнаты раздвигаются на толщину перегородки: размеры в чистоте не меняются.
  // Разные сканы стыкуются по общей двери: m.joins = [{own: проём, to: rid комнаты, other: её проём}].
  function assemble(models) {
    var warn = [], rooms = models.filter(function (m) { return !m.outside; }).map(function (m, i) {
      var r = compute(m), p = m.pos || { scan: 'solo' + i, x: 0, y: 0 };
      return { m: m, r: r, key: p.scan, rid: m.rid || String(i), at: [p.x, p.y] };
    });
    function world(R, p) { return add(p, R.at); }
    function shared(A, B, lo, hi) {           // стены друг против друга с зазором lo..hi
      var out = [];
      A.r.walls.forEach(function (a) { B.r.walls.forEach(function (b) {
        if (dot(a.u, b.u) > -0.99) return;
        var v = sub(world(B, b.b), world(A, a.a)), s0 = dot(v, a.u), s1 = s0 + b.len, g = dot(v, a.out);
        var over = Math.min(a.len, s1) - Math.max(0, s0);
        if (g > lo && g < hi && over > 300) out.push({ a: a, b: b, over: over, g: g });
      }); });
      return out.sort(function (x, y) { return y.over - x.over; });
    }
    var pairs = [], i, j;
    for (i = 0; i < rooms.length; i++) for (j = i + 1; j < rooms.length; j++) if (rooms[i].key === rooms[j].key)
      shared(rooms[i], rooms[j], -80, 80).forEach(function (x) { pairs.push({ A: rooms[i], B: rooms[j], a: x.a, b: x.b, over: x.over, t: x.a.tKnown ? x.a.t : x.b.t }); });
    // Неизвестные — сдвиги комнат; каждая общая стена просит зазор t. Косые и прямые стены учитываются вместе.
    (function () {
      var n = rooms.length * 2, M = [], i, j, k;
      for (i = 0; i < n; i++) { M.push([]); for (j = 0; j <= n; j++) M[i].push(i === j ? 1e-6 : 0); }
      function eq(A, B, d, v, w) {            // (сдвиг B − сдвиг A)·d = v
        var c = [[A * 2, -d[0]], [A * 2 + 1, -d[1]], [B * 2, d[0]], [B * 2 + 1, d[1]]];
        c.forEach(function (p) { c.forEach(function (q) { M[p[0]][q[0]] += w * p[1] * q[1]; }); M[p[0]][n] += w * p[1] * v; });
      }
      pairs.forEach(function (x) {
        var A = rooms.indexOf(x.A), B = rooms.indexOf(x.B), g = dot(sub(world(x.B, x.b.b), world(x.A, x.a.a)), x.a.out), w = x.over / 1000 * (x.a.tKnown || x.b.tKnown ? 10 : 1);
        eq(A, B, x.a.out, x.t - g, w); eq(A, B, x.a.u, 0, 0.001 * w);
      });
      for (i = 0; i < n; i++) {
        var p = i;
        for (j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
        var z = M[i]; M[i] = M[p]; M[p] = z;
        for (j = 0; j < n; j++) if (j !== i) { var f = M[j][i] / M[i][i]; if (f) for (k = i; k <= n; k++) M[j][k] -= f * M[i][k]; }
      }
      rooms.forEach(function (R, q) { R.at = add(R.at, [M[2 * q][n] / M[2 * q][2 * q], M[2 * q + 1][n] / M[2 * q + 1][2 * q + 1]]); });
      pairs.forEach(function (x) { x.t = Math.max(50, Math.round(dot(sub(world(x.B, x.b.b), world(x.A, x.a.a)), x.a.out))); });
    })();
    // стыковка сканов
    var seen = {}, clusters = [];
    rooms.forEach(function (R) { (seen[R.key] = seen[R.key] || (clusters.push([]), clusters[clusters.length - 1])).push(R); });
    function comp(R) { return clusters.filter(function (c) { return c.indexOf(R) >= 0; })[0]; }
    function turnRoom(R, deg) {
      var k = dirOf(deg);
      function f(p) { return [p[0] * k[0] - p[1] * k[1], p[0] * k[1] + p[1] * k[0]]; }
      R.at = f(R.at); R.r.corners = R.r.corners.map(f); R.r.outer = R.r.outer.map(f);
      R.r.walls.forEach(function (w) { w.a = f(w.a); w.b = f(w.b); w.u = f(w.u); w.out = f(w.out); });
    }
    function doorAt(R, id) {
      var o = R.r.openings.filter(function (x) { return x.id === id; })[0], w = o && R.r.walls.filter(function (x) { return x.id === o.wall; })[0];
      return w ? { w: w, off: o.off + o.w / 2 } : null;
    }
    rooms.forEach(function (R) { (R.m.joins || []).forEach(function (J) {
      var T = rooms.filter(function (x) { return x.rid === J.to; })[0], own = doorAt(R, J.own), other = T && doorAt(T, J.other);
      if (!own || !other) { warn.push(R.m.name + ': стыковка потеряна, дверь или комната удалена.'); return; }
      var cR = comp(R), cT = comp(T);
      if (cR === cT) return;
      var deg = norm180((Math.atan2(other.w.u[1], other.w.u[0]) - Math.atan2(own.w.u[1], own.w.u[0])) / RAD + 180), q = Math.round(deg / 90) * 90;
      if (Math.abs(deg - q) < 6) deg = q;
      cR.forEach(function (x) { turnRoom(x, deg); });
      var t = other.w.tKnown ? other.w.t : own.w.t;
      var goal = add(add(world(T, other.w.a), other.w.u, other.off), other.w.out, t), d = sub(goal, add(world(R, own.w.a), own.w.u, own.off));
      cR.forEach(function (x) { x.at = add(x.at, d); });
      clusters.splice(clusters.indexOf(cR), 1);
      cR.forEach(function (x) { cT.push(x); });
    }); });
    // стены соседних сканов: зазор между ними и есть толщина
    for (i = 0; i < rooms.length; i++) for (j = i + 1; j < rooms.length; j++) {
      var A = rooms[i], B = rooms[j];
      if (comp(A) !== comp(B)) continue;
      if (A.key !== B.key) shared(A, B, 30, 600).forEach(function (x) { pairs.push({ A: A, B: B, a: x.a, b: x.b, t: Math.round(x.g) }); });
      var PA = A.r.corners.map(function (p) { return world(A, p); }), PB = B.r.corners.map(function (p) { return world(B, p); });
      if (deep(PA, PB) || deep(PB, PA)) warn.push(A.m.name + ' и ' + B.m.name + ' накладываются друг на друга. Проверьте, те ли двери состыкованы, и размеры комнат.');
    }
    function deep(P, Q) {
      return P.concat([labelPoint(P)]).some(function (p) {
        return inside(Q, p) && Q.every(function (q, n) { return segDist(p, q, Q[(n + 1) % Q.length]) > 100; });
      });
    }
    rooms.forEach(function (R) { (R.m.notes || []).forEach(function (x) { if (/не замкнулись|не увидел/.test(x)) warn.push(R.m.name + ': ' + x); }); });
    var gap = 0;                              // несостыкованное — в ряд, через 2 м
    clusters.forEach(function (c) {
      var x0 = 1e18, x1 = -1e18, y0 = 1e18;
      c.forEach(function (R) { R.r.corners.forEach(function (p) { var w = world(R, p); x0 = Math.min(x0, w[0]); x1 = Math.max(x1, w[0]); y0 = Math.min(y0, w[1]); }); });
      c.forEach(function (R) { R.at = [R.at[0] - x0 + gap, R.at[1] - y0]; });
      gap += x1 - x0 + 2000;
    });

    // общая стена строится один раз, у более длинной стороны; у короткой остаётся только то, что выходит за неё
    var cuts = {}, thick = {};
    function k(R, w) { return rooms.indexOf(R) + ':' + w.id; }
    pairs.forEach(function (x) {
      var keepA = x.a.len >= x.b.len;
      if (cuts[k(keepA ? x.A : x.B, keepA ? x.a : x.b)]) keepA = !keepA;
      var K = keepA ? x.A : x.B, kw = keepA ? x.a : x.b, D = keepA ? x.B : x.A, dw = keepA ? x.b : x.a;
      if (cuts[k(K, kw)] || thick[k(D, dw)]) return;
      var s0 = dot(sub(world(K, kw.b), world(D, dw.a)), dw.u);
      (cuts[k(D, dw)] = cuts[k(D, dw)] || []).push({ R: K, w: kw, lo: s0 - x.t, hi: s0 + kw.len + x.t });
      thick[k(K, kw)] = x.t;
    });
    function cutAt(R, w, x) { return (cuts[k(R, w)] || []).filter(function (c) { return x >= c.lo && x <= c.hi; })[0]; }
    var walls = [], byKey = {};
    rooms.forEach(function (R) {
      var N = R.r.walls.length;
      R.r.walls.forEach(function (w, q) {
        var prev = R.r.walls[(q + N - 1) % N], next = R.r.walls[(q + 1) % N], t = thick[k(R, w)] || w.t, id = k(R, w);
        var kt = t / w.t, e0 = dot(sub(R.r.outer[q], w.a), w.u) * kt, e1 = w.len + (dot(sub(R.r.outer[(q + 1) % N], w.a), w.u) - w.len) * kt;
        if (cutAt(R, prev, prev.len) || !num(e0)) e0 = 0;          // примыкание к общей стене — торцом
        if (cutAt(R, next, 0) || !num(e1)) e1 = w.len;
        var free = [[0, w.len]];
        (cuts[id] || []).forEach(function (c) {
          var out = [];
          free.forEach(function (f) { if (c.lo > f[0]) out.push([f[0], Math.min(f[1], c.lo)]); if (c.hi < f[1]) out.push([Math.max(f[0], c.hi), f[1]]); });
          free = out;
        });
        free.forEach(function (f, n) {
          if (f[1] - f[0] < 50 && cuts[id]) return;
          var x0 = f[0], len = f[1] - x0, a0 = x0 > 0 ? 0 : e0, a1 = f[1] < w.len ? len : e1 - x0;
          if (a1 - a0 < 10) return;
          var W = { id: id + (n ? '~' + n : ''), name: R.m.name + ', стена ' + w.n, a: add(world(R, w.a), w.u, x0), u: w.u, out: w.out, len: len, t: t, tKnown: w.tKnown || !!thick[id] && t !== w.t, e0: a0, e1: a1, h: R.r.height, color: w.color, back: [], ops: [] };
          R.r.openings.forEach(function (o) {
            if (o.wall !== w.id || o.off + o.w / 2 < f[0] || o.off + o.w / 2 > f[1]) return;
            var y0 = Math.max(0, o.off - x0), y1 = Math.min(len, o.off + o.w - x0);
            W.ops.push({ mark: o.mark, kind: o.kind, off: y0, w: y1 - y0, h: o.h, sill: o.sill, color: o.color, hinge: o.hinge, swing: o.swing });
          });
          walls.push(W); byKey[W.id] = W;
        });
      });
    });
    rooms.forEach(function (R) {              // проёмы с убранной стороны переносятся на общую стену
      R.r.walls.forEach(function (w) {
        (cuts[k(R, w)] || []).forEach(function (c) {
          var W = w.color && byKey[k(c.R, c.w)];
          if (!W) return;
          var x = dot(sub(world(R, w.b), W.a), W.u);
          W.back.push({ lo: x, hi: x + w.len, color: w.color });
        });
        R.r.openings.forEach(function (o) {
          var z = o.wall === w.id && cutAt(R, w, o.off + o.w / 2), W = z && byKey[k(z.R, z.w)];
          if (!W) return;
          W.h = Math.max(W.h, R.r.height);
          var c = dot(sub(add(world(R, w.a), w.u, o.off + o.w / 2), W.a), W.u), off = Math.max(0, c - o.w / 2), wd = Math.min(o.w, W.len - off);
          if (wd < 100 || W.ops.some(function (x) { return Math.min(x.off + x.w, off + wd) - Math.max(x.off, off) > 0.5 * Math.min(x.w, wd); })) return;
          W.ops.push({ mark: o.mark, kind: o.kind, off: Math.round(off), w: wd, h: o.h, sill: o.sill, color: o.color,
                       hinge: o.hinge === 'end' ? 'start' : 'end', swing: o.swing === 'out' ? 'in' : 'out' });
        });
      });
    });
    var cnt = { door: 0, window: 0, opening: 0 };        // сквозная нумерация проёмов этажа
    walls.forEach(function (w) { w.ops.sort(function (x, y) { return x.off - y.off; }).forEach(function (o) { o.mark = KIND[o.kind] + (++cnt[o.kind]); }); });
    return { walls: walls, clusters: clusters.length, warnings: warn.filter(function (x, i) { return warn.indexOf(x) === i; }),
             pieces: clusters.map(function (c) { return c.map(function (R) { return R.rid; }); }),
             rooms: rooms.map(function (R) {
               return { rid: R.rid, floor3d: R.m.floor3d, name: R.m.name, area: R.r.area, h: R.r.height, hKnown: R.r.heightMeasured, poly: R.r.corners.map(function (p) { return world(R, p); }),
                        walls: R.r.walls.map(function (w) { return { a: world(R, w.a), u: w.u, out: w.out, len: w.len, measured: w.measured, ops: R.r.openings.filter(function (o) { return o.wall === w.id; }) }; }) };
             }) };
  }

  // f: {name, floors:[{name, rooms:[модели]}]}
  function ifc(f) {
    var lines = [], n = 0, ALPHA = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$', key = f.name || 'Объект', used = {};
    function put(t) { lines.push('#' + (++n) + '=' + t + ';'); return '#' + n; }
    function R(v) { var s = String(Math.round(v * 1e4) / 1e4); if (s === '-0') s = '0'; return /[.e]/.test(s) ? s : s + '.'; }
    function str(s) {
      return "'" + String(s).replace(/[\r\n\t]+/g, ' ').replace(/\\/g, '\\\\').replace(/'/g, "''")
        .replace(/[^\x20-\x7e]+/g, function (x) { var h = ''; for (var i = 0; i < x.length; i++) h += ('000' + x.charCodeAt(i).toString(16).toUpperCase()).slice(-4); return '\\X2\\' + h + '\\X0\\'; }) + "'";
    }
    function guid(id) {         // постоянный: повторный экспорт обновляет те же элементы
      while (used[id]) id += '+';
      used[id] = 1;
      var h = hash(key + '/' + id) + hash(id + '\\' + key), g = '', bits = '';
      for (var i = 0; i < 32; i++) bits += ('000' + parseInt(h[i], 16).toString(2)).slice(-4);
      bits = '0000' + bits;
      for (i = 0; i < 132; i += 6) g += ALPHA[parseInt(bits.substr(i, 6), 2)];
      return "'" + g + "'";
    }
    function pt(a) { return put('IFCCARTESIANPOINT((' + a.map(R).join(',') + '))'); }
    function dir(a) { return put('IFCDIRECTION((' + a.map(R).join(',') + '))'); }
    var Z = dir([0, 0, 1]), X = dir([1, 0, 0]), O = pt([0, 0, 0]), A0 = put('IFCAXIS2PLACEMENT3D(' + O + ',' + Z + ',' + X + ')');
    var person = put("IFCPERSON($,'','',$,$,$,$,$)"), org = put("IFCORGANIZATION($,'Obmer',$,$,$)"), po = put('IFCPERSONANDORGANIZATION(' + person + ',' + org + ',$)');
    var app = put('IFCAPPLICATION(' + org + ",'0.4','Obmer','Obmer')"), oh = put('IFCOWNERHISTORY(' + po + ',' + app + ',$,.ADDED.,$,$,$,' + Math.floor(Date.now() / 1000) + ')');
    var units = put('IFCUNITASSIGNMENT((' + [put('IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)'), put('IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)'), put('IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)'), put('IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)')].join(',') + '))');
    var ctx = put("IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05," + A0 + ',$)');
    function rel(type, name, a, b) { return put(type + '(' + guid(type + name) + ',' + oh + ',$,$,' + a + ',' + b + ')'); }
    function place(parent, o, x) { return put('IFCLOCALPLACEMENT(' + (parent || '$') + ',' + (o ? put('IFCAXIS2PLACEMENT3D(' + pt(o) + ',' + Z + ',' + (x ? dir(x) : X) + ')') : A0) + ')'); }
    function solid(poly, z, h) {
      var ps = poly.map(function (p) { return pt(p); });
      var c = put('IFCPOLYLINE((' + ps.concat(ps[0]).join(',') + '))'), a = put("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$," + c + ')');
      return put('IFCEXTRUDEDAREASOLID(' + a + ',' + (z ? put('IFCAXIS2PLACEMENT3D(' + pt([0, 0, z]) + ',' + Z + ',' + X + ')') : A0) + ',' + Z + ',' + R(h) + ')');
    }
    function shape(body, axis) {
      var reps = axis ? [put('IFCSHAPEREPRESENTATION(' + ctx + ",'Axis','Curve2D',(" + axis + '))')] : [];
      reps.push(put('IFCSHAPEREPRESENTATION(' + ctx + ",'Body','SweptSolid',(" + body + '))'));
      return put('IFCPRODUCTDEFINITIONSHAPE($,$,(' + reps.join(',') + '))');
    }
    function box(x0, x1, y0, y1) { return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; }
    function ent(type, id, name, plc, rep, tail) { return put(type + '(' + guid(id) + ',' + oh + ',' + str(name) + ',$,$,' + plc + ',' + rep + (tail ? ',' + tail : '') + ')'); }

    var project = put('IFCPROJECT(' + guid('project') + ',' + oh + ',' + str(key) + ',$,$,$,$,(' + ctx + '),' + units + ')');
    var ps = place(null), site = ent('IFCSITE', 'site', 'Участок', ps, '$', '$,.ELEMENT.,$,$,$,$,$');
    var pb = place(ps), bld = ent('IFCBUILDING', 'building', key, pb, '$', '$,.ELEMENT.,$,$,$');
    rel('IFCRELAGGREGATES', 'p', project, '(' + site + ')'); rel('IFCRELAGGREGATES', 's', site, '(' + bld + ')');
    var mat = put('IFCMATERIAL(' + str('Стена по обмеру') + ')'), sets = {}, storeys = [], z = 0;
    f.floors.forEach(function (fl, fi) {
      var g = assemble(fl.rooms), F = 'f' + fi + '/', top = Math.max.apply(null, [0].concat(g.rooms.map(function (r) { return r.h; })));
      var pf = place(pb, [0, 0, z]), st = ent('IFCBUILDINGSTOREY', F, fl.name, pf, '$', '$,.ELEMENT.,' + R(z)), items = [], spaces = [];
      storeys.push(st);
      g.walls.forEach(function (w) {
        var pw = place(pf, [w.a[0], w.a[1], 0], [w.u[0], w.u[1], 0]);
        var ax = put('IFCPOLYLINE((' + pt([0, 0]) + ',' + pt([w.len, 0]) + '))');
        var el = ent('IFCWALLSTANDARDCASE', F + w.id, w.name, pw, shape(solid([[0, 0], [w.len, 0], [w.e1, w.t], [w.e0, w.t]], 0, w.h), ax), str(w.tKnown ? 'толщина с промера' : 'толщина условная'));
        items.push(el);
        var set = sets[w.t] = sets[w.t] || { s: put('IFCMATERIALLAYERSET((' + put('IFCMATERIALLAYER(' + mat + ',' + R(w.t) + ',$)') + '),$)'), w: [] };
        set.w.push(el);
        w.ops.forEach(function (o, i) {
          var id = F + w.id + '/' + i, h = Math.min(o.h, w.h - o.sill);
          if (o.w < 50 || h < 50) return;
          var hole = ent('IFCOPENINGELEMENT', id, o.mark, place(pw, [o.off, 0, o.sill]), shape(solid(box(0, o.w, -50, w.t + 50), 0, h)), '$');
          rel('IFCRELVOIDSELEMENT', id, el, hole);
          if (o.kind === 'opening') return;
          var y = w.t / 2, T = o.kind === 'door' ? 'IFCDOOR' : 'IFCWINDOW';
          var fill = ent(T, id + 'f', o.mark, place(pw, [o.off, 0, o.sill]), shape(solid(box(0, o.w, y - 25, y + 25), 0, h)), '$,' + R(h) + ',' + R(o.w));
          rel('IFCRELFILLSELEMENT', id, hole, fill); items.push(fill);
        });
      });
      g.rooms.forEach(function (r, i) {
        spaces.push(ent('IFCSPACE', F + 'r' + i, String(i + 1), place(pf), shape(solid(r.poly.slice().reverse(), 0, r.h)), str(r.name) + ',.ELEMENT.,.INTERNAL.,$'));
      });
      if (items.length) rel('IFCRELCONTAINEDINSPATIALSTRUCTURE', F, '(' + items.join(',') + ')', st);
      if (spaces.length) rel('IFCRELAGGREGATES', F, st, '(' + spaces.join(',') + ')');
      z += top + 300;           // перекрытие условно 300 мм
    });
    rel('IFCRELAGGREGATES', 'b', bld, '(' + storeys.join(',') + ')');
    Object.keys(sets).forEach(function (t) { rel('IFCRELASSOCIATESMATERIAL', t, '(' + sets[t].w.join(',') + ')', put('IFCMATERIALLAYERSETUSAGE(' + sets[t].s + ',.AXIS2.,.POSITIVE.,0.)')); });
    return "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [CoordinationView_V2.0]'),'2;1');\nFILE_NAME(" + str(key + '.ifc') + ",'" + new Date().toISOString().slice(0, 19) +
      "',(''),(''),'Obmer','Obmer','');\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n" + lines.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;\n';
  }

  function demo() {     // пример без лидара: Г-образная комната, повёрнута на 17°, с шумом
    var Q = [[0, 0], [5.2, 0], [5.2, 2.4], [3.1, 2.4], [3.1, 4.3], [0, 4.3]], a = 17 * RAD, H = 2.72;
    function T(x, y) { return [x * Math.cos(a) - y * Math.sin(a) + 1.3, x * Math.sin(a) + y * Math.cos(a) - 0.4]; }
    var ns = [0.02, -0.03, 0.015, -0.02, 0.025, -0.01], walls = [], items = [];
    function surf(i, s, w, y, h, id, kind) {
      var A = Q[i], B = Q[(i + 1) % 6], L = Math.sqrt(Math.pow(B[0] - A[0], 2) + Math.pow(B[1] - A[1], 2));
      var u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L], c = T(A[0] + u[0] * s, A[1] + u[1] * s), d = sub(T(A[0] + u[0], A[1] + u[1]), T(A[0], A[1]));
      return { id: id, kind: kind, parent: kind ? 'w' + i : null, c: [c[0], y, -c[1]], a: [d[0], -d[1]], w: w, h: h, L: L };
    }
    Q.forEach(function (_, i) {
      var B = Q[(i + 1) % 6], L = Math.abs(B[0] - Q[i][0]) + Math.abs(B[1] - Q[i][1]);
      walls.push(surf(i, L / 2, L + ns[i], H / 2 - 1.4, H, 'w' + i));
    });
    items.push(surf(0, 1.6, 1.46, 0.9 + 0.71 - 1.4, 1.42, 'o1', 'window'));
    items.push(surf(0, 3.9, 0.86, 0.9 + 0.71 - 1.4, 1.42, 'o2', 'window'));
    items.push(surf(4, 1.0, 0.88, 1.03 - 1.4, 2.06, 'd1', 'door'));
    items.push(surf(2, 1.0, 1.2, 1.1 - 1.4, 2.2, 'p1', 'opening'));
    return { name: 'Пример', walls: walls, items: items };
  }

  function view(m) { var r = compute(m), p = draw(m, r); r.prims = p; r.bounds = bounds(p); r.facade = facades(m, r); r.facadeBounds = r.facade.length ? bounds(r.facade) : [0, 0, 1, 1]; return r; }
  function dxf(m) { var r = compute(m), p = draw(m, r); return toDxf(p.concat(sheetExtras(m, r, p)), m.scale || 50); }

  return {
    importRooms: importRooms, importScan: function (raw) { return importRooms(raw)[0]; }, compute: compute, view: view, dxf: dxf, demo: demo,
    importOutside: importOutside, roofCompute: roofCompute, roofDxf: roofDxf, floorDxf: floorDxf, assemble: assemble, floorView: floorView, ifc: ifc,
    floorJSON: function (s) { return JSON.stringify(floorView(JSON.parse(s))); }, pdfPages: pdfPages, scene: scene, icon: icon,
    pdfJSON: function (s) { return JSON.stringify(pdfPages(JSON.parse(s))); },
    sceneJSON: function (s) { return JSON.stringify(scene(JSON.parse(s))); },
    iconJSON: function (s) { return JSON.stringify(icon(JSON.parse(s))); },
    carry: carry, carryJSON: function (s) { var x = JSON.parse(s); return JSON.stringify(carry(importRooms(x.scan), x.old)); },
    ifcText: function (s) { return ifc(JSON.parse(s)); },
    // строковые обёртки для Swift
    outsideJSON: function (s) { return JSON.stringify(importOutside(JSON.parse(s))); },
    roofJSON: function (s) { return JSON.stringify(roofView(JSON.parse(s))); },
    roofDxfText: function (s) { return roofDxf(JSON.parse(s)); },
    floorDxfText: function (s) { return floorDxf(JSON.parse(s)); },
    importJSON: function (s) { return JSON.stringify(importRooms(JSON.parse(s))); },
    viewJSON: function (s) { return JSON.stringify(view(JSON.parse(s))); },
    dxfText: function (s) { return dxf(JSON.parse(s)); },
    demoJSON: function () { return JSON.stringify(importRooms(demo())[0]); }
  };
})();
if (typeof module !== 'undefined') module.exports = Obmer;
