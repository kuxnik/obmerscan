// Ядро обмера: скан -> контур комнаты -> уравнивание по промерам -> план -> DXF.
// Без зависимостей. На iPhone выполняется в JavaScriptCore, в тестах — в Node.
// Единицы: мм. План: X вправо, Y вверх (вид сверху).
// Контур комнаты идёт по часовой стрелке: если стоять внутри лицом к стене,
// начало стены слева, конец справа.
var Obmer = (function () {
  'use strict';
  var RAD = Math.PI / 180;
  var DEFAULT_T = 200;          // условная толщина стены на чертеже, если не задана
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

    var nodes = [];
    function node(p) {
      for (var i = 0; i < nodes.length; i++) if (hyp(sub(nodes[i], p)) < NODE) return i;
      return nodes.push(p) - 1;
    }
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
        var ar = areaOf(f.map(function (e) { return nodes[e[0]]; }));
        if (ar > 0) faces.push({ e: f, area: ar });
      });
    });
    var big = faces.filter(function (f) { return f.area >= 1e6; }), drop = {};
    // ниша: малый контур, открытый в комнату широким проёмом, присоединяется к ней
    faces.filter(function (f) { return f.area < 1e6; }).forEach(function (f) {
      for (var i = 0; i < f.e.length; i++) {
        var p = f.e[i][0], q = f.e[i][1], w = wallOf(p, q), l = hyp(sub(nodes[p], nodes[q]));
        if (w < 0) continue;
        var op = items.filter(function (it) { return it.kind === 'opening' && it.parent === W[w].id && it.w * 1000 > 0.6 * l; })[0];
        if (!op) continue;
        for (var r = 0; r < big.length; r++) for (var k = 0; k < big[r].e.length; k++)
          if (big[r].e[k][0] === q && big[r].e[k][1] === p) {
            var rest = f.e.slice(i + 1).concat(f.e.slice(0, i));
            Array.prototype.splice.apply(big[r].e, [k, 1].concat(rest));
            (big[r].drop = big[r].drop || {})[op.id] = 1;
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
        return { id: w.id, ids: [w.id], c: add(w.c, u, dot(sub(mid, w.c), u)), ang: fw ? w.ang : norm180(w.ang + 180), len: Math.abs(dot(u, v)) };
      }) };
    }).filter(function (x) { return x.chain.length >= 3; });
    var loose = 0;
    W.forEach(function (w, i) { if (!used[i]) loose += w.len; });
    return { rooms: rooms, loose: loose };
  }

  // Скан делится на комнаты: каждый замкнутый контур стен — отдельная модель.
  function importRooms(raw) {
    var notes = [], ortho = raw.ortho !== false;
    var W = (raw.walls || []).filter(function (w) { return w.w > 0.03; }).map(function (w) {
      var u = [w.a[0], -w.a[1]], l = hyp(u) || 1;
      return { id: w.id, ids: [w.id], c: [w.c[0] * 1000, -w.c[2] * 1000],
               ang: Math.atan2(u[1] / l, u[0] / l) / RAD, len: w.w * 1000,
               h: w.h * 1000, y: w.c[1] * 1000, curved: !!w.curved };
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

    var known = {};
    W.forEach(function (w) { known[w.id] = 1; });
    var LABEL = { bedroom: 'Спальня', kitchen: 'Кухня', livingRoom: 'Гостиная', bathroom: 'Санузел', diningRoom: 'Столовая' };
    function labelOf(P) {
      var hit = (raw.sections || []).filter(function (x) { return LABEL[x.label] && inside(P, turn([x.c[0] * 1000, -x.c[1] * 1000])); });
      return hit.length === 1 ? LABEL[hit[0].label] : null;
    }

    var faces = findRooms(W, ends, raw.items || []), rooms, seen = {};
    if (faces.rooms.length) {
      if (faces.loose > 3000) notes.push('Часть стен не замкнулась в комнаты и на план не попала. Если комнаты не хватает, снимите её отдельно.');
      rooms = faces.rooms.map(function (f) { return build(f.chain, [], f.drop, []); });
    } else {
      var one = chainWalls();
      rooms = [build(one.chain, one.extra, {}, one.extra.length ?
        ['Стен вне контура: ' + one.extra.length + ' (на плане — тонкие линии, промерами не правятся).'] : [])];
    }
    var lost = (raw.items || []).filter(function (it) { return !seen[it.id]; }).length;
    if (lost && !faces.rooms.length) notes.push('Проёмов не привязано к контуру: ' + lost + '. Добавьте их вручную.');
    rooms.sort(function (x, y) { return y.area - x.area; });
    var names = {};
    return rooms.map(function (x, i) {
      var nm = x.label || (rooms.length > 1 ? (raw.name || 'Помещение') + '-' + (i + 1) : raw.name || 'Помещение');
      names[nm] = (names[nm] || 0) + 1;
      x.model.name = names[nm] > 1 ? nm + ' ' + names[nm] : nm;
      if (i === 0) x.model.notes = x.model.notes.concat(notes);
      return x.model;
    });

    function build(chain, extra, drop, own) {
      // слить соседние куски одной плоскости, вставить уступы
      var changed = true, i, j;
      while (changed && chain.length > 3) {
        changed = false;
        for (i = 0; i < chain.length; i++) {
          var A = chain[i]; j = (i + 1) % chain.length; var B = chain[j];
          if (Math.abs(norm180(A.ang - B.ang)) > 5) continue;
          var u = dirOf(A.ang), off = cross(u, sub(B.c, A.c));
          if (Math.abs(off) >= 30) continue;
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
      var ids = {}, walls = loop.map(function (w, q) {
        var id = String(w.id);
        if (ids[id]) id += '_' + q;       // стена, разрезанная нишей, входит в контур дважды
        ids[id] = 1;
        var L = dot(sub(P[(q + 1) % N], P[q]), dirOf(w.ang));
        return { id: id, angle: w.ang, scan: L, meas: null, t: null, added: !!w.added };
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
        ops.push({ id: String(it.id), wall: walls[at].id, kind: it.kind, off: off, w: w, h: h, sill: Math.max(0, sill),
                   checked: false, hinge: 'start', swing: 'in' });
        if (it.kind === 'opening' && w > 0.8 * len && Math.abs(norm180(walls[at].angle * 4)) > 20)
          notes.push('Стена ' + (at + 1) + ' — косой проём во всю длину: так сканер замыкает открытый проход. Проверьте по месту.');
      });
      return { area: Math.abs(areaOf(P)), label: labelOf(P), model: { v: 1, name: '', height: { scan: height, meas: null }, scale: 50,
               walls: walls, openings: ops,
               extra: extra.map(function (w) { var e = ends(w); return sub(e[0], o).concat(sub(e[1], o)); }),
               notes: notes } };
    }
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
      return { id: w.id, n: q + 1, a: A, b: B, u: u, out: [-u[1], u[0]], len: Math.round(len),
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
        if (x.off < 0 || x.off + o.w > w.len) warn.push(mark + ' выходит за край стены ' + w.n + '.');
        else if (x.off < prev) warn.push(mark + ' накладывается на соседний проём.');
        prev = Math.max(prev, x.off + o.w);
        holes += o.w * o.h;
        ops.push({ id: o.id, mark: mark, name: KIND_NAME[o.kind], kind: o.kind, wall: w.id, wallN: w.n, off: x.off,
                   w: o.w, h: o.h, sill: o.sill, checked: !!o.checked, hinge: o.hinge, swing: o.swing });
      });
    });
    var H = num(m.height.meas) ? m.height.meas : m.height.scan;
    ops.forEach(function (o) { if (o.sill + o.h > H + 20) warn.push(o.mark + ' выше потолка.'); });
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
        if (o.kind === 'window') {
          [0, w.t, w.t * 0.45, w.t * 0.6].forEach(function (d) { line(at(a, d), at(b, d), 'OBMER-OPEN'); });
        } else if (o.kind === 'door') {
          var out1 = o.swing === 'out', y = out1 ? w.t : 0, sg = out1 ? 1 : -1;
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
        if (!(o.kind === 'door' && o.swing === 'out'))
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

  function sheetExtras(m, r, prims) {         // заголовок, таблицы, примечания под планом
    var S = m.scale || 50, b = bounds(prims), out = [], x = b[0], y = b[1] - 12 * S;
    function text(X, Y, s, h, al) { out.push({ k: 't', lay: 'OBMER-TEXT', w: 0, p: [X, Y, h * S, 0], s: s, al: al || 0 }); }
    function line(x1, y1, x2, y2, w) { out.push({ k: 'l', lay: 'OBMER-TABLE', w: w || 0, p: [x1, y1, x2, y2] }); }
    text((b[0] + b[2]) / 2, b[3] + 8 * S, 'Обмерный план. ' + m.name, 5, 1);
    function table(title, cols, rows) {
      var RH = 6 * S, W = cols.reduce(function (s, c) { return s + c[1] * S; }, 0), top = y;
      text(x, y + 2 * S, title, 3.5);
      var all = [cols.map(function (c) { return c[0]; })].concat(rows);
      all.forEach(function (row, i) {
        var X = x;
        row.forEach(function (v, j) { text(X + cols[j][1] * S / 2, top - RH * (i + 1) + 1.8 * S, String(v), 2.5, 1); X += cols[j][1] * S; });
        line(x, top - RH * (i + 1), x + W, top - RH * (i + 1), i === 0 || i === all.length - 1 ? 0.5 * S : 0);
      });
      var X = x, bot = top - RH * all.length;
      line(x, top, x + W, top, 0.5 * S);
      line(X, top, X, bot, 0.5 * S);
      cols.forEach(function (c, j) { X += c[1] * S; line(X, top, X, bot, 0.5 * S); });
      y = bot - 12 * S;
    }
    table('Показатели помещения', [['Площадь, кв.м', 28], ['Периметр, м', 25], ['Высота, мм', 25], ['Объём, куб.м', 28], ['Стены без проёмов, кв.м', 45]],
      [[fmt(r.area, 2), fmt(r.perimeter, 2), r.height + (r.heightMeasured ? '' : '*'), fmt(r.volume, 1), fmt(r.wallArea, 1)]]);
    if (r.openings.length)
      table('Проёмы', [['Марка', 15], ['Стена', 15], ['Тип', 20], ['Ширина', 20], ['Высота', 20], ['Низ от пола', 26], ['Проверен', 22]],
        r.openings.map(function (o) { return [o.mark, o.wallN, o.name, o.w, o.h, o.sill, o.checked ? 'да' : 'нет']; }));
    y += 6 * S;
    var nt = ['Размеры в мм, в чистоте по внутренним граням стен.',
              '* По скану iPhone, рулеткой не проверено.'];
    var unk = r.walls.filter(function (w) { return !w.tKnown; }).map(function (w) { return w.n; });
    if (unk.length) nt.push('Толщина стен ' + unk.join(', ') + ' показана условно (' + DEFAULT_T + ' мм).');
    if (r.openings.some(function (o) { return o.kind === 'door'; })) nt.push('Сторону открывания дверей проверить по месту.');
    r.warnings.forEach(function (s) { nt.push('Внимание: ' + s); });
    nt.forEach(function (s) { text(x, y, s, 2.5); y -= 4.5 * S; });
    return out;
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

  function view(m) { var r = compute(m), p = draw(m, r); r.prims = p; r.bounds = bounds(p); return r; }
  function dxf(m) { var r = compute(m), p = draw(m, r); return toDxf(p.concat(sheetExtras(m, r, p)), m.scale || 50); }

  return {
    importRooms: importRooms, importScan: function (raw) { return importRooms(raw)[0]; }, compute: compute, view: view, dxf: dxf, demo: demo,
    // строковые обёртки для Swift
    importJSON: function (s) { return JSON.stringify(importRooms(JSON.parse(s))); },
    viewJSON: function (s) { return JSON.stringify(view(JSON.parse(s))); },
    dxfText: function (s) { return dxf(JSON.parse(s)); },
    demoJSON: function () { return JSON.stringify(importRooms(demo())[0]); }
  };
})();
if (typeof module !== 'undefined') module.exports = Obmer;
