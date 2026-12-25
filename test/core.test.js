// node --test test/
const test = require('node:test'), assert = require('node:assert');
const O = require('../App/Resources/core.js');

// Комната по углам (м, план Y вверх), поворот deg, порядок и направление стен перемешаны.
function scan(Q, deg = 0, items = [], opt = {}) {
  const a = deg * Math.PI / 180, T = ([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  const n = Q.length, walls = Q.map((A, i) => {
    const B = Q[(i + 1) % n], f = i % 2, p = T(f ? B : A), q = T(f ? A : B), L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    return { id: 'w' + i, c: [(p[0] + q[0]) / 2, 0, -(p[1] + q[1]) / 2], a: [(q[0] - p[0]) / L, -(q[1] - p[1]) / L], w: L, h: 2.7 };
  });
  const its = items.map((o, k) => {
    const A = Q[o.wall], B = Q[(o.wall + 1) % n], L = Math.hypot(B[0] - A[0], B[1] - A[1]), u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L];
    const c = T([A[0] + u[0] * o.at, A[1] + u[1] * o.at]), d = T(u);
    return { id: 'o' + k, kind: o.kind, parent: o.parent === undefined ? 'w' + o.wall : o.parent, c: [c[0], o.y, -c[1]], a: [d[0], -d[1]], w: o.w, h: o.h };
  });
  const order = walls.map((w, i) => [((i * 7 + 3) % 11), w]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
  return { name: 'Т', walls: opt.drop === undefined ? order : order.filter(w => w.id !== 'w' + opt.drop), items: its };
}
const RECT = [[0, 0], [5, 0], [5, 3], [0, 3]], LSH = [[0, 0], [5, 0], [5, 2], [3, 2], [3, 4], [0, 4]];
const byLen = (m, l) => m.walls.find(w => Math.abs(w.scan - l) < 1);

test('прямоугольник: площадь, периметр, диагонали, любой поворот', () => {
  for (const d of [0, 17, 44, 46, 90, 133, -80]) {
    const r = O.compute(O.importScan(scan(RECT, d)));
    assert.equal(r.area, 15); assert.equal(r.perimeter, 16); assert.equal(r.height, 2700);
    assert.deepEqual(r.diagonals, [5831, 5831]); assert.deepEqual(r.warnings, []);
  }
});
test('план не зеркальный: порядок стен для стоящего внутри сохраняется', () => {
  // окно на стене y=0 в 1 м от x=0: лицом к этой стене (на юг) x=5 слева, до окна 5-1-0.5
  const m = O.importScan(scan(RECT, 30, [{ wall: 0, at: 1, kind: 'window', w: 1, h: 1.4, y: 0.2 }]));
  const r = O.compute(m), o = r.openings[0];
  assert.equal(o.off, 3500); assert.equal(o.w, 1000); assert.equal(o.sill, 850);
  assert.ok(r.walls[0].out[0] * 1e4 + r.walls[0].out[1] * 1e4 !== 0);
});
test('Г-образная: площадь и привязка проёма без parent', () => {
  const r = O.compute(O.importScan(scan(LSH, 25, [{ wall: 4, at: 1, kind: 'door', w: 0.9, h: 2.1, y: -0.3, parent: null }])));
  assert.equal(r.area, 16); assert.equal(r.walls.length, 6);
  assert.equal(r.openings[0].sill, 0); assert.equal(r.openings[0].off, 1550);
});
test('промер: заданная длина точная, противоположная подстроилась, контур замкнут', () => {
  const m = O.importScan(scan(RECT, 10)); byLen(m, 5000).meas = 5040;
  const r = O.compute(m);
  assert.deepEqual(r.walls.map(w => w.len).sort(), [3000, 3000, 5040, 5040]); assert.deepEqual(r.warnings, []);
});
test('Г-образная: два промера, третья стена получает разницу', () => {
  const m = O.importScan(scan(LSH, 10)); byLen(m, 5000).meas = 5060; m.walls.filter(w => Math.abs(w.scan - 3000) < 1)[0].meas = 3010;
  const L = O.compute(m).walls.map(w => w.len); assert.ok(L.includes(5060) && L.includes(3010) && L.includes(2050));
});
test('несходящиеся промеры дают предупреждение о невязке', () => {
  const m = O.importScan(scan(RECT)); const p = m.walls.filter(w => Math.abs(w.scan - 5000) < 1); p[0].meas = 5000; p[1].meas = 5030;
  const r = O.compute(m); assert.ok(r.warnings.some(s => /не сходятся на 15 мм/.test(s)));
});
test('опечатка в промере замечается', () => {
  const m = O.importScan(scan(RECT)); byLen(m, 5000).meas = 500; assert.ok(O.compute(m).warnings.some(s => /опечатки/.test(s)));
});
test('пропавшая стена восстанавливается', () => {
  const m = O.importScan(scan(RECT, 20, [], { drop: 1 })), r = O.compute(m);
  assert.equal(r.area, 15); assert.ok(r.warnings.some(s => /незамкнут|не увидел/.test(s)));
});
test('косая стена сохраняет угол', () => {
  const r = O.compute(O.importScan(scan([[0, 0], [5, 0], [5, 2], [4, 3], [0, 3]], 12)));
  assert.ok(Math.abs(r.area - 14.5) < 0.005); assert.ok(r.walls.some(w => w.len === 1414));
});
test('стена из двух кусков сливается; уступ без торца достраивается', () => {
  const a = O.importScan(scan([[0, 0], [2, 0], [5, 0], [5, 3], [0, 3]], 5)); assert.equal(a.walls.length, 4);
  const s = scan([[0, 0], [2, 0], [2, 0.12], [5, 0.12], [5, 3], [0, 3]], 5, [], { drop: 1 });
  const b = O.importScan(s); assert.equal(b.walls.length, 6); assert.ok(Math.abs(O.compute(b).area - 14.64) < 0.002);
});
test('проверенный проём не сдвигается, непроверенный масштабируется', () => {
  const m = O.importScan(scan(RECT, 0, [{ wall: 0, at: 2, kind: 'window', w: 1, h: 1.4, y: 0 }]));
  byLen(m, 5000).meas = 5100; const x = O.compute(m).openings[0].off;
  m.openings[0].checked = true; assert.equal(O.compute(m).openings[0].off, 2500); assert.equal(x, 2560);
});
test('меньше трёх стен — понятная ошибка', () => assert.throws(() => O.importScan({ walls: [] }), /трёх стен/));
test('DXF: структура, кириллица cp1251, крайние имена', () => {
  const m = O.importScan(O.demo()); m.name = 'Зал №1 ² 😀\nx'; const s = O.dxf(m);
  assert.ok(/^[\x00-\x7F\u0410-\u044F\u0401\u0451\u2116]*$/.test(s));
  const l = s.split('\r\n'); assert.equal(l.pop(), ''); assert.equal(l.length % 2, 0);
  for (let i = 0; i < l.length; i += 2) assert.ok(/^\s*\d+$/.test(l[i]), 'строка ' + i);
  assert.equal(l[l.length - 1], 'EOF'); assert.ok(!/NaN|undefined|null/.test(s));
});
test('JSON-обёртки', () => { const j = O.demoJSON(); assert.ok(JSON.parse(O.viewJSON(j)).prims.length > 50); assert.ok(O.dxfText(j).length > 1000); });

// Две комнаты с общей стеной, ниша, косой проём в углу, хвосты коридора.
function flat() {
  const deg = 17 * Math.PI / 180, T = ([x, y]) => [x * Math.cos(deg) - y * Math.sin(deg), x * Math.sin(deg) + y * Math.cos(deg)];
  const mk = (id, p, q, x = {}) => { const A = T(p), B = T(q), L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    return { id, c: [(A[0] + B[0]) / 2, 0, -(A[1] + B[1]) / 2], a: [(B[0] - A[0]) / L, -(B[1] - A[1]) / L], w: L, h: 2.4, ...x }; };
  const it = (id, kind, parent, p, q, h) => mk(id, p, q, { kind, parent, h, c: [T([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])[0], h / 2 - 1.2, -T([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])[1]] });
  return { name: 'К', walls: [
    mk('s', [0, 0], [5, 0]), mk('e', [5, 0], [5, 3.5]), mk('mid', [1.4, 3.5], [5, 3.5]), mk('mid2', [0.7, 3.51], [1.4, 3.51]),
    mk('w', [0, 0], [0, 2.85]), mk('diag', [0.7, 3.5], [-0.2, 2.6]), mk('tail', [-0.2, 2.6], [-0.6, 2.3]),
    mk('kw', [1.4, 3.5], [1.4, 6]), mk('kn', [0.4, 6], [5, 6]), mk('ke', [5, 6], [5, 5.2]),
    mk('n1', [5, 5.2], [5.3, 5.2]), mk('nb', [5.3, 5.2], [5.3, 3.8]), mk('n2', [5.3, 3.8], [5, 3.8]), mk('ke2', [5, 3.8], [5, 3.5]),
    mk('far', [-3, 3], [-3, 5])],
    items: [it('arch', 'opening', 'mid', [2.4, 3.5], [4.7, 3.5], 2.1), it('d', 'door', 'nb', [5.3, 3.9], [5.3, 4.6], 2.1), it('pass', 'opening', 'diag', [0.7, 3.5], [-0.2, 2.6], 2.1)],
    sections: [{ label: 'kitchen', c: [T([3, 4.5])[0], -T([3, 4.5])[1]] }, { label: 'bedroom', c: [T([3, 1.5])[0], -T([3, 1.5])[1]] }] };
}
test('скан двух комнат делится на спальню и кухню с нишей', () => {
  const m = O.importRooms(flat()), r = m.map(O.compute);
  assert.deepEqual(m.map(x => x.name), ['Спальня', 'Кухня']);
  assert.ok(Math.abs(r[0].area - 17.26) < 0.1, r[0].area); assert.ok(Math.abs(r[1].area - 9.42) < 0.1, r[1].area);
  assert.equal(r[1].walls.length, 8); assert.deepEqual(r[1].openings.map(o => o.kind).sort(), ['door', 'opening']);
  assert.ok(r[0].warnings.some(s => /косой проём/.test(s)));
});
test('ниша, отделённая проёмом, входит в комнату', () => {
  const s = scan(RECT), W = (id, a, b) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]); return { id, c: [(a[0] + b[0]) / 2, 0, -(a[1] + b[1]) / 2], a: [(b[0] - a[0]) / L, -(b[1] - a[1]) / L], w: L, h: 2.7 }; };
  s.walls.push(W('back', [1, -0.25], [3.5, -0.25]), W('j1', [1, 0], [1, -0.25]), W('j2', [3.5, -0.25], [3.5, 0]));
  s.items.push({ id: 'n', kind: 'opening', parent: 'w0', c: [2.25, -0.2, 0], a: [1, 0], w: 2.5, h: 2.3 });
  const r = O.compute(O.importScan(s)); assert.ok(Math.abs(r.area - 15.625) < 0.01, r.area); assert.equal(r.openings.length, 0);
  assert.equal(new Set(r.walls.map(w => w.id)).size, 8);
});

// Обход дома по углам; dir=-1 — по часовой. План Y вверх -> ARKit z = -y.
function walk(Q, dir, drift = [0, 0], items = []) {
  const P = dir < 0 ? [Q[0], ...Q.slice(1).reverse()] : Q, n = P.length;
  const len = P.map((p, i) => Math.hypot(P[(i + 1) % n][0] - p[0], P[(i + 1) % n][1] - p[1])), all = len.reduce((a, b) => a + b);
  let c = 0; const pts = P.map((p, i) => { const f = c / all; c += len[i]; return [p[0] + drift[0] * f, -1.4, -(p[1] + drift[1] * f)]; });
  return { name: 'Дом', points: pts, closing: [P[0][0] + drift[0], -1.4, -(P[0][1] + drift[1])], items, eave: 3, ridge: 5.5 };
}
const HOUSE = [[0, 0], [10, 0], [10, 8], [0, 8]];
test('снаружи: размеры не зависят от направления обхода, невязка разложена', () => {
  for (const d of [1, -1]) {
    const m = O.importOutside(walk(HOUSE, d, [0.12, -0.05])), r = O.compute(m);
    assert.ok(Math.abs(r.area - 80) < 0.3, r.area); assert.equal(r.height, 3000); assert.ok(r.warnings.some(s => /130 мм на 36,[01] м/.test(s)), r.warnings.join());
    assert.ok(r.walls.every(w => { const mid = [(w.a[0] + w.b[0]) / 2 + w.out[0] * 100, (w.a[1] + w.b[1]) / 2 + w.out[1] * 100]; const xs = r.corners.map(c => c[0]), ys = r.corners.map(c => c[1]);
      return mid[0] > Math.min(...xs) && mid[0] < Math.max(...xs) && mid[1] > Math.min(...ys) && mid[1] < Math.max(...ys); }), 'толщина должна идти внутрь дома');
  }
});
test('снаружи: окно на том же месте при любом обходе, отступ слева если смотреть с улицы', () => {
  // южная стена y=0, окно от x=1 до x=2.5; с улицы (с юга) левый угол x=0
  const a = O.compute(O.importOutside(walk(HOUSE, 1, [0, 0], [{ id: 'o', kind: 'window', wall: 0, off: 1, w: 1.5, h: 1.4, sill: 0.9 }]))).openings[0];
  const b = O.compute(O.importOutside(walk(HOUSE, -1, [0, 0], [{ id: 'o', kind: 'window', wall: 3, off: 7.5, w: 1.5, h: 1.4, sill: 0.9 }]))).openings[0];
  assert.equal(a.off, 1000); assert.equal(b.off, 1000); assert.equal(a.sill, 900);
});
test('снаружи: мало углов — понятная ошибка', () => assert.throws(() => O.importOutside({ points: [[0, 0, 0], [1, 0, 0]] }), /три угла/));
test('крыша: площади, уклон, длины', () => {
  const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) < e, a + ' != ' + b);
  const g = O.roofCompute({ kind: 'gable', L: 10000, W: 8000, rise: 3000, over: 500 });
  near(g.angle, 36.87); near(g.area, 2 * 11 * 4.5 / 0.8); assert.equal(g.rafter, 5625); assert.equal(g.ridge, 11000);
  const h = O.roofCompute({ kind: 'hip', L: 8000, W: 10000, rise: 3000, over: 0 });
  near(h.area, 80 / Math.cos(Math.atan(0.75))); assert.equal(h.ridge, 2000); near(h.hip, Math.sqrt(16 + 16 + 9) * 1000, 1); assert.equal(h.warnings.length, 1);
  near(O.roofCompute({ kind: 'shed', L: 6000, W: 4000, rise: 1000, over: 0 }).area, 6 * Math.sqrt(17));
  near(O.roofCompute({ kind: 'flat', L: 6000, W: 4000, over: 0 }).area, 24);
  assert.throws(() => O.roofCompute({ kind: 'gable', L: 1, W: 1, rise: 0 }), /конька/);
});
test('DXF снаружи, крыши и этажа без мусора', () => {
  const m = O.importRooms(flat()), files = [O.dxf(O.importOutside(walk(HOUSE, 1))), O.floorDxf({ name: '1 этаж', rooms: m }),
    ...['gable', 'hip', 'shed', 'flat'].map(kind => O.roofDxf({ kind, L: 10000, W: 8000, rise: 2500, over: 500, name: 'Дом' }))];
  for (const s of files) { assert.ok(!/NaN|undefined|null|Infinity/.test(s)); assert.ok(s.endsWith('EOF\r\n')); }
  assert.ok(files[1].includes('Итого'));
});

test('сборка этажа: комнаты раздвинуты на толщину общей стены, размеры в чистоте те же', () => {
  const g = O.assemble(O.importRooms(flat()));
  assert.equal(g.clusters, 1); assert.equal(g.walls.length, 5 + 8 - 1);
  const top = Math.max(...g.rooms[0].poly.map(p => p[1])), low = Math.min(...g.rooms[1].poly.map(p => p[1]));
  assert.ok(Math.abs(low - top - 200) <= 2, low - top);
  assert.equal(g.walls.flatMap(w => w.ops).filter(o => o.mark && o.kind === 'opening').length, 2);
});
test('IFC: ссылки целы, GUID уникальны и постоянны, число полей по схеме', () => {
  const f = { name: 'Дом «1»', floors: [{ name: '1 этаж', rooms: O.importRooms(flat()) }, { name: '2 этаж', rooms: [O.importScan(scan(RECT)), O.importScan(scan(LSH))] }] };
  const s = O.ifc(f), ids = new Set(), guids = []; assert.ok(/^[\x0a\x20-\x7e]*$/.test(s)); assert.ok(!/NaN|undefined|null|Infinity/.test(s));
  const N = { IFCWALLSTANDARDCASE: 8, IFCOPENINGELEMENT: 8, IFCDOOR: 10, IFCWINDOW: 10, IFCSPACE: 11, IFCBUILDINGSTOREY: 10, IFCBUILDING: 12, IFCSITE: 14, IFCPROJECT: 9, IFCOWNERHISTORY: 8, IFCRELAGGREGATES: 6,
    IFCRELVOIDSELEMENT: 6, IFCRELFILLSELEMENT: 6, IFCRELCONTAINEDINSPATIALSTRUCTURE: 6, IFCRELASSOCIATESMATERIAL: 6, IFCMATERIALLAYERSETUSAGE: 4, IFCMATERIALLAYERSET: 2, IFCMATERIALLAYER: 3, IFCGEOMETRICREPRESENTATIONCONTEXT: 6, IFCPERSON: 8, IFCORGANIZATION: 5, IFCEXTRUDEDAREASOLID: 4 };
  for (const l of s.split('DATA;')[1].split('\n').filter(x => x[0] === '#')) {
    const [, id, type, body] = l.match(/^(#\d+)=([A-Z0-9]+)\((.*)\);$/);
    const bare = body.replace(/'(?:[^']|'')*'/g, 'S'); (bare.match(/#\d+/g) || []).forEach(x => assert.ok(ids.has(x), type + ' -> ' + x)); ids.add(id);
    let d = 0, c = 1; for (const ch of bare) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && !d) c++; } if (N[type]) assert.equal(c, N[type], type);
    const g = body.match(/^'([0-3][0-9A-Za-z_$]{21})',#/); if (g) guids.push(g[1]); if (/^IFC(WALL|DOOR|WINDOW|SPACE|REL|SITE|BUILD|PROJ|OPEN)/.test(type)) assert.ok(g, type);
  }
  assert.equal(new Set(guids).size, guids.length); const g2 = O.ifc(f).match(/'[0-3][0-9A-Za-z_$]{21}'/g); assert.deepEqual(g2.map(x => x.slice(1, -1)), guids);
});

test('PDF: всё внутри рамки, штамп свободен, листы пронумерованы', () => {
  const house = O.importOutside(walk(HOUSE, 1, [0, 0], [{ id: 'o', kind: 'window', wall: 0, off: 1, w: 1.5, h: 1.4, sill: 0.9 }]));
  const pages = O.pdfPages({ name: 'Дом', date: '25.12.2026', floors: [{ name: '1 этаж', rooms: O.importRooms(flat()) }], outside: [house], roof: { kind: 'gable', L: 10000, W: 8000, rise: 2500, over: 500, scale: 100 } });
  assert.ok(pages.length >= 8, pages.length);
  for (const [i, p] of pages.entries()) for (const e of p.prims) {
    assert.ok(e.p.every(Number.isFinite)); if (e.lay === 'FRAME') continue;
    const [x, y] = e.p; assert.ok(x > 19 && x < p.w - 4 && y > 4 && y < p.h - 4, `лист ${i + 1}: ${e.k} ${x} ${y}`);
    assert.ok(!(x > p.w - 190 && y < 60), `лист ${i + 1}: на штампе ${e.s || e.k}`);
  }
  assert.throws(() => O.pdfPages({ floors: [] }), /нечего/);
});
test('3D: объём стен сходится, значки в пределах 0..1', () => {
  const f = { floors: [{ name: '1', rooms: [O.importScan(scan(RECT))] }], outside: [], mode: 'iso' }, s = O.scene(f);
  let vol = 0; for (const g of s.groups) if (g.c === 'wall' || g.c === 'cap') for (let i = 0; i < g.v.length; i += 9) {
    const [a, b, c, d, e, f2, g2, h, k] = g.v.slice(i, i + 9); vol += (a * (e * k - f2 * h) - b * (d * k - f2 * g2) + c * (d * h - e * g2)) / 6; }
  assert.ok(Math.abs(vol - (5.4 * 3.4 - 15) * 2.7) < 0.02, vol);
  const house = O.importOutside(walk(HOUSE, 1));
  for (const kind of ['gable', 'hip', 'shed', 'flat']) for (const mode of ['iso', 'top']) for (const x of [f, { floors: [], outside: [house], roof: { kind, L: 10000, W: 8000, rise: 2500, over: 500 } }]) {
    const ic = O.icon({ ...x, mode }); assert.ok(ic.length > 3); assert.ok(ic.every(q => q.p.every(v => v >= 0 && v <= 1)));
  }
});

// Есть ли точки, накрытые двумя стенами сразу (кроме линий стыка)
function clash(walls) {
  const inW = (w, p) => { const v = [p[0] - w.a[0], p[1] - w.a[1]], x = v[0] * w.u[0] + v[1] * w.u[1], y = v[0] * w.out[0] + v[1] * w.out[1]; return y > 12 && y < w.t - 12 && x > w.e0 * y / w.t + 15 && x < w.len + (w.e1 - w.len) * y / w.t - 15; };
  const xs = walls.flatMap(w => [w.a[0], w.a[0] + w.u[0] * w.len]), ys = walls.flatMap(w => [w.a[1], w.a[1] + w.u[1] * w.len]);
  let n = 0; for (let x = Math.min(...xs) - 300; x < Math.max(...xs) + 300; x += 23) for (let y = Math.min(...ys) - 300; y < Math.max(...ys) + 300; y += 23) if (walls.filter(w => inW(w, [x, y])).length > 1) n++;
  clash.area = n * 23 * 23 / 1e6;      // м2; у косых углов допустимы мелкие зацепы
  return n > 0;
}
test('стыковка сканов по двери: любой поворот, зазор равен толщине, дверь одна', () => {
  const door = (wall, at, id) => [{ wall, at, kind: 'door', w: 0.8, h: 2.1, y: -0.3 }];
  for (const [side, deg] of [[0, 10], [1, 100], [2, -35], [3, 200]]) {
    const A = O.importScan(scan(RECT, 5, door(1, 1.2))), B = O.importScan(scan([[0, 0], [4, 0], [4, 4], [0, 4]], deg, door(side, 1.5)));
    A.name = 'А'; B.name = 'Б'; A.rid = 'a'; B.rid = 'b';
    assert.equal(O.assemble([A, B]).clusters, 2);
    B.joins = [{ own: B.openings[0].id, to: 'a', other: A.openings[0].id }];
    const g = O.assemble([A, B]); assert.equal(g.clusters, 1); assert.deepEqual(g.warnings, []);
    assert.ok(g.walls.length <= 8); assert.ok(!clash(g.walls), 'стены накладываются'); assert.equal(g.walls.flatMap(w => w.ops).length, 1);
    const ax = g.rooms[0].poly.map(p => p[0]), bx = g.rooms[1].poly.map(p => p[0]); assert.ok(Math.abs(Math.min(...bx) - Math.max(...ax) - 200) <= 2, Math.min(...bx) - Math.max(...ax));
    B.joins[0].other = 'нет'; assert.ok(O.assemble([A, B]).warnings.some(x => /потеряна/.test(x)));
  }
});
test('PDF по запросу: сначала один лист этажа, остальное только выбранное', () => {
  const rooms = O.importRooms(flat()); rooms.forEach((m, i) => m.rid = 'r' + i);
  const n = pick => O.pdfPages({ name: 'Дом', floors: [{ name: '1 этаж', rooms }], pick }).length;
  assert.equal(n({ floor: true }), 1); assert.equal(n({ floor: true, rooms: ['r1'] }), 2); assert.ok(n({ floor: true, rooms: ['r1'], walls: ['r1'] }) >= 3);
  assert.throws(() => n({}), /не выбрано/);
});

// Квартира с коридором между комнатами; miss — какие стены сканер не увидел.
function hall(miss = [], deg = 7) {
  const a = deg * Math.PI / 180, T = ([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  const L = { k1: [[0, 0], [4, 0]], k2: [[4, 0], [4, 3]], k3: [[4, 3], [0, 3]], k4: [[0, 3], [0, 0]], r1: [[5.6, 0], [9, 0]], r2: [[9, 0], [9, 3]], r3: [[9, 3], [5.6, 3]], r4: [[5.6, 3], [5.6, 0]],
    h1: [[4, 3], [4, 4.5]], h2: [[4, 4.5], [5.6, 4.5]], h3: [[5.6, 4.5], [5.6, 3]], h4: [[4, 0], [5.6, 0]] };
  return { name: 'К', items: [], walls: Object.entries(L).filter(([k]) => !miss.includes(k)).map(([id, [p, q]]) => { const A = T(p), B = T(q), l = Math.hypot(B[0] - A[0], B[1] - A[1]);
    return { id, c: [(A[0] + B[0]) / 2, 0, -(A[1] + B[1]) / 2], a: [(B[0] - A[0]) / l, -(B[1] - A[1]) / l], w: l, h: 2.5 }; }) };
}
test('коридор с невидимой стеной не пропадает', () => {
  for (const miss of [[], ['h4'], ['h2'], ['h1'], ['h3'], ['h2', 'h4'], ['h2', 'h3']]) {
    const m = O.importRooms(hall(miss)), S = m.map(x => O.compute(x).area).sort((x, y) => x - y);
    assert.equal(m.length, 3, miss.join() + ': ' + S); assert.ok(Math.abs(S[0] - 7.2) < 0.05 || miss.length > 1, miss + ' ' + S); assert.ok(Math.abs(S[1] - 10.2) < 0.05 && Math.abs(S[2] - 12) < 0.05);
    const w = O.assemble(m).warnings; assert.equal(w.some(x => /не увидел/.test(x)), miss.length > 0, miss + JSON.stringify(w));
  }
});
test('пересборка из скана сохраняет промеры, имя и стыковки', () => {
  const s = hall(['h4']), old = O.importRooms(s).filter(m => O.compute(m).area > 9); old.forEach((m, i) => { m.rid = 'x' + i; });
  old[0].name = 'Детская'; old[0].walls[1].meas = Math.round(old[0].walls[1].scan) + 7; old[0].walls[1].t = 120; old[0].joins = [{ own: 'a', to: 'b', other: 'c' }];
  const f = O.carry(O.importRooms(s), old); assert.equal(f.length, 3);
  const d = f.find(m => m.rid === 'x0'); assert.equal(d.name, 'Детская'); assert.equal(d.walls[1].meas, old[0].walls[1].meas); assert.equal(d.walls[1].t, 120); assert.equal(d.joins.length, 1);
  assert.equal(f.filter(m => !m.rid).length, 1);
});

test('уступ фасада не становится комнатой, а с дверью становится', () => {
  const s = hall(['h1', 'h2', 'h3', 'h4']); s.walls.push(...hall().walls.filter(w => w.id === 'h2').map(w => ({ ...w, id: 'x' })));
  s.walls = s.walls.filter(w => w.id !== 'x'); const back = hall(['h1', 'h2', 'h3']).walls.find(w => w.id === 'h4');
  s.walls.push(back); assert.equal(O.importRooms(s).length, 2);          // двор-колодец между комнатами: только стена 1,6 м
  const k2 = s.walls.find(w => w.id === 'k2'); s.items.push({ id: 'd', kind: 'door', parent: 'k2', c: [k2.c[0], -0.2, k2.c[2]], a: k2.a, w: 0.8, h: 2.1 });
  assert.equal(O.importRooms(s).length, 3);
});

test('квартира с комнатой у балкона и коридором: одна невидимая стена ничего не теряет', () => {
const L={b1:[[0,0],[1.1,0]],b2:[[1.1,0],[1.1,6]],b3:[[1.1,6],[0,6]],b4:[[0,6],[0,0]],k1:[[1.1,0],[5.2,0]],k2:[[5.2,0],[5.2,2.4]],k3:[[5.2,2.4],[1.1,2.4]],
 c1:[[8.4,0],[12.6,0]],c2:[[12.6,0],[12.6,2.7]],c3:[[12.6,2.7],[9.3,2.7]],c4:[[9.3,2.7],[8.4,1.8]],c5:[[8.4,1.8],[8.4,0]],
 w1:[[6.4,3.6],[9.8,3.6]],w2:[[9.8,3.6],[9.8,5.4]],w3:[[9.8,5.4],[6.4,5.4]],w4:[[6.4,5.4],[6.4,3.6]],
 r1:[[1.1,6],[5.0,6]],r2:[[5.0,6],[5.0,2.4]],h0:[[5.2,0],[8.4,0]],h1:[[5.0,5.4],[6.4,5.4]],h2:[[9.3,3.6],[9.3,2.7]]};
const mk=(id,[A,B])=>{const l=Math.hypot(B[0]-A[0],B[1]-A[1]);return{id,c:[(A[0]+B[0])/2,0,-(A[1]+B[1])/2],a:[(B[0]-A[0])/l,-(B[1]-A[1])/l],w:l,h:2.4}};
const it=(id,kind,p,x,y,a)=>({id,kind,parent:p,c:[x,-.15,-y],a,w:.75,h:2.1});
const items=[it('bd','door','b2',1.1,3.6,[0,1]),it('k','opening','k2',5.2,1.8,[0,1]),it('s','door','w1',7.5,3.6,[1,0]),it('c','door','c4',8.85,2.25,[.707,-.707])];
  for (const miss of [[], ['h0'], ['h1'], ['h2'], ['r1']]) {
    const m = O.importRooms({ name: 'К', walls: Object.entries(L).filter(([k]) => !miss.includes(k)).map(([k, v]) => mk(k, v)), items }), S = m.map(x => O.compute(x).area);
    assert.equal(m.length, 6, miss + ' ' + S); assert.ok(Math.abs(S.reduce((p, q) => p + q) - 62.9) < 2.5, miss + ' ' + S);
  }
});

test('небольшой перекос стен выпрямляется, явно косая стена остаётся', () => {
  const r = O.compute(O.importScan(scan([[0, 0], [2.2, 0], [2.2, 2], [0.2, 2]], 12)));      // боковая стена завалена на 6°
  assert.ok(r.walls.every(w => Math.abs(w.u[0] * w.u[1]) < 1e-6)); assert.ok(Math.abs(r.area - 4.2) < 0.03, r.area); assert.ok(r.warnings.some(s => /принята прямой/.test(s)));
  const d = O.compute(O.importScan(scan([[0, 0], [4, 0], [4, 3], [1, 3], [0, 2]], 12))); assert.equal(d.walls.filter(w => Math.abs(w.u[0] * w.u[1]) > 0.1).length, 1);
});

// Комнаты вокруг коридора с двумя косыми дверями, как в настоящей квартире. Стены общие, без толщины.
function aroundHall() {
  const H = [[0, 0], [0, 1335], [3946, 1335], [3946, 2305], [6305, 2305], [6305, 1730], [7822, 213], [7822, -1898], [6768, -1898], [5812, -942], [4051, -942], [4051, 0]];
  const rooms = { 'Коридор': H, 'Кухня': [[3946, 2305], [3946, 5909], [6358, 5909], [6358, 2305]],
    'Большая': [[6305, 2305], [6305, 5909], [9560, 5909], [9560, 647], [7388, 647], [6305, 1730]],
    'Ванная': [[7388, 647], [9500, 647], [9500, -1140], [7822, -1140], [7822, 213]], 'Туалет': [[7822, -1140], [9500, -1140], [9500, -1898], [7822, -1898]],
    'Спальня': [[6768, -1898], [10022, -1898], [10022, -5080], [6768, -5080]], 'Детская': [[4051, -942], [5812, -942], [6768, -1898], [6768, -5080], [4051, -5080]] };
  const doors = { 'Коридор': [[5, 'A'], [6, 'B'], [8, 'C']], 'Большая': [[4, 'A']], 'Ванная': [[3, 'B']], 'Детская': [[1, 'C']] }, mid = { A: [6800, 1235], B: [7822, -500], C: [6290, -1420] };
  return Object.entries(rooms).map(([name, P]) => {
    const walls = P.map((a, i) => { const b = P[(i + 1) % P.length]; return { id: name + i, angle: Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI, scan: Math.hypot(b[0] - a[0], b[1] - a[1]), meas: null, t: null, added: false }; });
    const openings = (doors[name] || []).map(([i, k]) => ({ id: name + k, wall: name + i, kind: 'door', off: Math.hypot(mid[k][0] - P[i][0], mid[k][1] - P[i][1]) - 350, w: 700, h: 2050, sill: 0, checked: true, hinge: 'start', swing: 'in' }));
    return { v: 1, name, height: { scan: 2400, meas: null }, scale: 50, walls, openings, extra: [], notes: [], pos: { scan: 's', x: P[0][0], y: P[0][1] }, rid: name };
  });
}
test('квартира вокруг коридора: стены не двоятся, каждая дверь одна, размеры комнат те же', () => {
  const m = aroundHall(), g = O.assemble(m); assert.equal(g.clusters, 1);
  assert.equal(g.walls.flatMap(w => w.ops).length, 3); clash(g.walls); assert.ok(clash.area < 0.12, 'стены накладываются: ' + clash.area); assert.deepEqual(g.warnings, []);
  m.forEach((x, i) => assert.ok(Math.abs(g.rooms[i].area - O.compute(x).area) < 1e-9));
});
test('широкая мелкая ниша у окна входит в комнату, обрезки в углах убираются', () => {
  const s = scan([[0, 0], [5, 0], [5, 2.8], [4.8, 3], [0, 3]], 9), a = 9 * Math.PI / 180, T = (x, y) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  const W = (id, p, q) => { const A = T(...p), B = T(...q), L = Math.hypot(B[0] - A[0], B[1] - A[1]); return { id, c: [(A[0] + B[0]) / 2, 0, -(A[1] + B[1]) / 2], a: [(B[0] - A[0]) / L, -(B[1] - A[1]) / L], w: L, h: 2.7 }; };
  s.walls.push(W('back', [1, -0.55], [3.4, -0.55]), W('j1', [1, 0], [1, -0.55]), W('j2', [3.4, -0.55], [3.4, 0])); const c = T(2.2, 0), d = T(1, 0);
  s.items.push({ id: 'n', kind: 'opening', parent: 'w0', c: [c[0], -0.2, -c[1]], a: [d[0], -d[1]], w: 2.35, h: 2.2 });
  const m = O.importRooms(s); assert.equal(m.length, 1); const r = O.compute(m[0]); assert.ok(Math.abs(r.area - 16.32) < 0.03, r.area); assert.equal(r.walls.length, 8);
});

test('цвета со скана: у общей стены каждая сторона своего цвета, при любом направлении стен', () => {
  for (const deg of [3, 95, 200]) {
    const s = flat(); s.walls = s.walls.filter(w => w.id !== 'far');
    const inKitchen = p => p, T = 17 * Math.PI / 180;                     // спальня красная, кухня зелёная
    s.walls.forEach(w => { if (w.id !== 'mid') return; const u = [w.a[0], -w.a[1]], n = [-u[1], u[0]], k = [Math.cos(T + Math.PI / 2), Math.sin(T + Math.PI / 2)], left = n[0] * k[0] + n[1] * k[1] > 0;
      w.l = left ? [0, 200, 0] : [200, 0, 0]; w.r = left ? [200, 0, 0] : [0, 200, 0]; });
    s.floor = []; for (let i = 0; i < 12; i++) { const x = 1 + i * 0.2, y = 1; s.floor.push([x * Math.cos(T) - y * Math.sin(T), -(x * Math.sin(T) + y * Math.cos(T)), 120, 80, 40]); }
    const m = O.importRooms(s), mid = m.map(x => x.walls.find(w => w.id.startsWith('mid')).color); const ch = h => [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16)); assert.ok(ch(mid[0])[0] > 150 && ch(mid[0])[1] < 10 && ch(mid[1])[1] > 150 && ch(mid[1])[0] < 10, mid.join());
    assert.ok(m[0].floor3d && !m[1].floor3d);
    const f = { floors: [{ name: '', rooms: m }] }, c = O.scene(f).groups.map(g => g.c); for (const x of [mid[0], mid[1], m[0].floor3d, 'floor', 'cap']) assert.ok(c.includes(x), x + ' ' + c);
    assert.ok(O.scene({ ...f, plain: true }).groups.every(g => g.c[0] !== '#'));
  }
});

test('тёмная съёмка осветляется, порядок яркости сохраняется, невидимая стена как соседние', () => {
  const s = scan(RECT); s.walls.forEach((w, i) => { if (i < 3) { w.l = w.r = [[90, 80, 60], [85, 78, 62], [40, 30, 25]][i]; } });
  const m = O.importScan(s), v = m.walls.map(w => parseInt(w.color.substr(3, 2), 16)).sort((a, b) => a - b); assert.equal(v.length, 4);
  assert.ok(v[3] > 180 && v[0] < 110 && v[0] > 50, v.join()); assert.ok(O.importScan(scan(RECT)).walls.every(w => !w.color));
});
