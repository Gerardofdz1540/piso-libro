// ⬆ Lo que espera en la cola no se pierde cuando otra edición de la misma tarjeta sube antes (22 dic 2026), y ↩ Regresar el
// cambio de día o una copia atrasada no borran los signos que un compañero capturó o corrigió mientras tanto.
//   node tests/headless/app_cola_casillas.js   (ver run_all.sh). Pacientes ficticios.
const { launch } = require('./_browser');
const BASE_URL = process.env.PL_BASE_URL || 'http://127.0.0.1:8771';
const MOCK = `(() => {
  try{ navigator.serviceWorker.register=function(){ return Promise.resolve({}); }; }catch(_){}
  const KEY='__mock_session';
  sessionStorage.setItem(KEY, JSON.stringify({ access_token:'mock-token-123', refresh_token:'r', user:{ email:'t@t.t' } }));
  localStorage.setItem('pl_user_name', 'Doctor Bravo');
  window.prompt=function(){ return 'Tester'; }; window.alert=function(){}; window.confirm=function(){ return true; };
  const ses=()=>({ data:{ session: JSON.parse(sessionStorage.getItem(KEY)) }, error:null });
  const auth={ getSession: async()=>ses(), onAuthStateChange: ()=>({ data:{ subscription:{ unsubscribe(){} } } }), refreshSession: async()=>ses(), signOut: async()=>({}) };
  const chan={ on(){ return chan; }, subscribe(){ return chan; }, unsubscribe(){ return Promise.resolve('ok'); }, send(){ return Promise.resolve('ok'); } };
  window.supabase={ createClient:()=>({ auth, channel:()=>chan, removeChannel:()=>Promise.resolve('ok'), removeAllChannels:()=>Promise.resolve([]), getChannels:()=>[], realtime:{ setAuth(){} }, storage:{ from:()=>({}) } }) };
})();`;
const id = (n) => '7e100000-0000-4000-8000-0000000000' + String(n).padStart(2, '0');
const dia = (d) => { const x = new Date(Date.now() - d * 864e5); return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(x); };
const HOY = dia(0), AYER = dia(1), ANTIER = dia(2);
const NUM = ['UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUNO', 'VEINTIDOS', 'VEINTITRES', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISEIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE', 'TREINTA'];
const N = NUM.length;
const PTS = NUM.map((x, i) => ({ id: id(i + 1), cama: '3-4' + String(i + 1).padStart(2, '0'), exp: '26-9' + String(7100 + i + 1), nombre: 'FICTICIO ' + x, esp: 'CG', estado: 'ESTABLE', dx: 'DX', edad: '40', ingreso: '2026-12-01', seccion: 'PISO' }));
const clon = (x) => JSON.parse(JSON.stringify(x));
const deAyer = () => ({ pm_fecha: AYER, pm_fc: '111', pm_ta: '90/50', pm_temp: '38.5', pm_uresis: '400', pm_hist: [{ fecha: ANTIER, fc: '70', ta: '110/70' }],
  dispositivos: [{ id: 'd1', tipo: 'Saratoga', gasto: '200' }], cirugias: [{ id: 'c1', texto: 'LAPE' }] });
const deHoy = () => Object.assign(deAyer(), { pm_fecha: HOY, pm_fc: '80', pm_ta: '120/80', pm_temp: '36.5', pm_uresis: '900', pm_hist: [{ fecha: ANTIER, fc: '70', ta: '110/70' }, { fecha: AYER, fc: '111', ta: '90/50', temp: '38.5', uresis: '400' }] });
// Nube simulada: guarda lo que recibe. `puerta[id] = casilla`: solo deja pasar la subida que ya trae esa casilla (la edición
// nueva); así la cola, que se encoló antes, nunca llega primero. Repone las llaves que falten (pl_checklist_sin_perdidas). `subidas` = lo recibido y aceptado, en orden.
const cloud = {}, puerta = {}, subidas = [], bajaFalla = new Set(); let seq = 0, altas = 0;
const ts = () => new Date(Date.now() + (seq++)).toISOString();
const poner = (n, ck) => { cloud[id(n)] = Object.assign(cloud[id(n)] || { patient_id: id(n), app: '', pendientes: '', lab_history: [], imagen_history: [] }, { checklist: clon(ck), updated_at: ts() }); };
for (let i = 1; i <= N; i++) poner(i, deAyer());
let sinRed = false, falla500 = false, tarda = 0, pierde = false; const cuelga = new Set();
const errors = [];
const rutas = async (pg) => {
  await pg.route('**/vendor/supabase*', r => r.abort());
  await pg.route('**/rest/v1/**', async (route) => {
    if (sinRed) return route.abort('internetdisconnected');
    const req = route.request(), url = req.url().replace(/^https?:\/\/[^/]+/, ''), m = req.method();
    let body = null; try { body = JSON.parse(req.postData() || 'null'); } catch (_) {}
    const json = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
    if (url.startsWith('/rest/v1/patients')) {
      const q = (c) => { const x = new RegExp('[?&]' + c + '=eq\\.([^&]+)').exec(url); return x ? decodeURIComponent(x[1]) : null; };
      const sel = PTS.filter(p => ['id', 'exp', 'cama'].every(c => q(c) === null || q(c) === p[c]));
      if (m === 'GET') return json(200, clon(sel));
      if (m === 'DELETE') { if (sel.some(p => cuelga.has(p.id))) await new Promise(() => {}); if (sel.some(p => bajaFalla.has(p.id))) return json(500, { message: 'boom' }); await new Promise(r => setTimeout(r, 600)); sel.forEach(p => { if (PTS.includes(p)) PTS.splice(PTS.indexOf(p), 1); delete cloud[p.id]; }); return json(200, clon(sel)); }
      if (m === 'PATCH') { sel.forEach(p => Object.assign(p, body)); return json(200, clon(sel)); }
      return json(201, [].concat(body).map(b => { let f = PTS.find(p => p.exp === b.exp && p.cama === b.cama); if (f) Object.assign(f, b); else PTS.push(f = Object.assign({}, b, { id: id(80 + (altas++)) })); return clon(f); }));
    }
    if (url.startsWith('/rest/v1/notes')) {
      if (m === 'GET') { const mm = /patient_id=eq\.([^&]+)/.exec(url); return json(200, clon(mm ? [cloud[decodeURIComponent(mm[1])]].filter(Boolean) : Object.values(cloud))); }
      const arr = [].concat(body);
      if (falla500 || arr.some(r => puerta[r.patient_id] && !(r.checklist && r.checklist[puerta[r.patient_id]]))) return json(500, { message: 'boom' });
      arr.forEach(r => { delete puerta[r.patient_id]; subidas.push(clon(r)); if (r.checklist) r.checklist = Object.assign({}, (cloud[r.patient_id] || {}).checklist, r.checklist); cloud[r.patient_id] = Object.assign(cloud[r.patient_id] || {}, clon(r), { updated_at: ts() }); });
      const resp = arr.map(r => clon(cloud[r.patient_id]));   // la nube ya guardó: la respuesta puede tardar o perderse
      if (pierde) return route.abort('connectionreset'); if (tarda) await new Promise(r => setTimeout(r, tarda));
      return json(201, resp);
    }
    return json(200, []);
  });
  await pg.addInitScript(MOCK);
};
(async () => {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, timezoneId: 'America/Mexico_City' });
  const abrir = async () => { const pg = await ctx.newPage(); pg.on('pageerror', e => errors.push(String((e && e.stack) || e).slice(0, 300))); await rutas(pg);
    await pg.goto(BASE_URL + '/index.html', { waitUntil: 'load', timeout: 90000 });
    await pg.waitForFunction((n) => typeof patients !== 'undefined' && patients.length === n && Object.keys(noteData).length >= n, N, { timeout: 60000 }); await pg.waitForTimeout(1500); return pg; };
  let pass = 0, fail = 0; const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' :: ' + JSON.stringify(x).slice(0, 700) : '')); } };
  const ck = (n) => cloud[id(n)].checklist;
  const hist = (c, f) => (c.pm_hist || []).find(h => h.fecha === f) || {};
  let page = await abrir();
  const espera = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await page.waitForTimeout(150); } return false; };
  const casilla = (n, campo, val) => page.evaluate(([s, c, v]) => { const k = pid(patients.find(p => p._supa_id === s)), nd = getNote(k); nd.checklist[c] = v; _saveNoteNow(k, nd); }, [id(n), campo, val]);
  const signo = (n, campo, val) => page.evaluate(([s, c, v]) => updatePmField(pid(patients.find(p => p._supa_id === s)), c, v), [id(n), campo, val]);
  const regresar = (n) => page.evaluate((s) => undoLast(pid(patients.find(p => p._supa_id === s))), id(n));
  const rehacer = (n) => page.evaluate((s) => redoLast(pid(patients.find(p => p._supa_id === s))), id(n));
  const enCola = (n) => page.evaluate((s) => outboxLoad().filter(x => x.type === 'note' && x.key === pid(patients.find(p => p._supa_id === s))).length, id(n));
  const local = (n) => page.evaluate((s) => JSON.parse(JSON.stringify(noteData[pid(patients.find(p => p._supa_id === s))].checklist)), id(n));
  const encolado = (...ns) => espera(async () => { for (const n of ns) if (!(await enCola(n))) return false; return true; });
  const vacia = (...ns) => espera(async () => { for (const n of ns) if (await enCola(n)) return false; return true; });
  const conRed = async () => { sinRed = false; falla500 = false; await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.waitForTimeout(2500); await page.evaluate(() => flushOutbox()); };

  // ── A · En la cola + una edición directa que sube antes ──
  // Se encola sin red, se cierra la app y al reabrir la cola no logra subir (puerta) hasta que pasa la edición nueva.
  sinRed = true;
  await casilla(1, 'dieta', 'BLANDA'); await casilla(2, 'pm_dxtx', '155');
  await page.evaluate(([a, b]) => { const f = (s, c, r) => { const k = pid(patients.find(p => p._supa_id === s)), nd = getNote(k); nd.checklist[c] = nd.checklist[c].concat([r]); _saveNoteNow(k, nd); };
    f(a, 'dispositivos', { id: 'd2', tipo: 'Penrose', gasto: '15' }); f(b, 'cirugias', { id: 'c2', texto: 'REVISION' }); }, [id(3), id(4)]);
  const a0 = await encolado(1, 2, 3, 4);
  // Ítem de una versión anterior: sin la lista de casillas (ckB).
  await page.evaluate((s) => { const k = pid(patients.find(p => p._supa_id === s)), d = JSON.parse(JSON.stringify(noteData[k])); d.checklist.dieta = 'LIQUIDA';
    const q = outboxLoad(); q.push({ type: 'note', key: k, data: d, dirty: ['checklist'], who: _outboxNoteWho(k), ts: Date.now() }); outboxSave(q); }, id(5));
  await page.close();
  { const c = deAyer(); c.dispositivos[0].gasto = '30'; c.dispositivos.push({ id: 'd9', tipo: 'Jackson', gasto: '5' }); poner(3, c); }   // un compañero, mientras tanto
  { const c = deAyer(); c.cirugias.push({ id: 'c9', texto: 'LAVADO' }); poner(4, c); }
  for (let i = 1; i <= 5; i++) puerta[id(i)] = 'pm_peso';
  sinRed = false; page = await abrir();
  const a1 = []; for (let i = 1; i <= 5; i++) a1.push(await enCola(i));
  const n0 = subidas.length;
  for (let i = 1; i <= 5; i++) await casilla(i, 'pm_peso', '7' + i);
  await vacia(1, 2, 3, 4, 5); await espera(() => [1, 2, 3, 4, 5].every(i => ck(i).pm_peso === '7' + i)); await page.waitForTimeout(800);
  const primera = (n) => (subidas.slice(n0).find(r => r.patient_id === id(n)) || {}).checklist || {};
  check('A0 al reabrir, las cinco notas siguen en la cola sin subir', a0 && a1.every(x => x === 1), { a0, a1 });
  check('A1 dieta en la cola + peso directo: llegan las dos a la nube', ck(1).dieta === 'BLANDA' && ck(1).pm_peso === '71', ck(1));
  check('A1b la dieta viaja en la misma subida que el peso', primera(1).dieta === 'BLANDA' && primera(1).pm_peso === '71', primera(1));
  check('A2 un signo en la cola + peso directo: llegan los dos', ck(2).pm_dxtx === '155' && ck(2).pm_peso === '72' && ck(2).pm_fecha === AYER && ck(2).pm_fc === '111', ck(2));
  { const d = ck(3).dispositivos, g = (i) => (d.find(x => x.id === i) || {}).gasto; check('A3 drenaje en la cola + peso directo: el suyo y los del compañero', d.length === 3 && g('d1') === '30' && g('d2') === '15' && g('d9') === '5' && ck(3).pm_peso === '73', ck(3)); }
  check('A4 cirugía en la cola + peso directo: la suya y la del compañero', ['c1', 'c2', 'c9'].every(i => ck(4).cirugias.some(x => x.id === i)) && ck(4).cirugias.length === 3 && ck(4).pm_peso === '74', ck(4));
  check('A5 ítem de una versión anterior (sin lista) + peso directo: llegan las dos', ck(5).dieta === 'LIQUIDA' && ck(5).pm_peso === '75' && ck(5).pm_fc === '111' && ck(5).dispositivos.length === 1, ck(5));
  { const l = await local(1); check('A6 cola vacía y en pantalla quedan las dos', (await vacia(1, 2, 3, 4, 5)) && l.dieta === 'BLANDA' && l.pm_peso === '71', l); }

  // ── B · La edición directa toma lo de la cola y también falla ──
  sinRed = true; await casilla(6, 'dieta', 'PAPILLA'); await encolado(6); await page.close();
  puerta[id(6)] = 'nunca'; sinRed = false; page = await abrir();
  await casilla(6, 'pm_peso', '76'); await page.waitForTimeout(3000);
  const b0 = { cola: await enCola(6), nube: clon(ck(6)), l: await local(6) };
  await page.close(); page = await abrir();   // y todavía se cierra la app una vez más
  delete puerta[id(6)]; await conRed(); await vacia(6);
  check('B1 la subida falla: nada llega a medias y todo sigue en la cola y en pantalla', b0.cola === 1 && !b0.nube.dieta && !b0.nube.pm_peso && b0.l.dieta === 'PAPILLA' && b0.l.pm_peso === '76', b0);
  check('B2 al volver la red suben las dos', ck(6).dieta === 'PAPILLA' && ck(6).pm_peso === '76' && (await enCola(6)) === 0, ck(6));

  // ── C · ↩ Regresar el cambio de día ──
  // C1: con red, sin nadie más. C2: sin red, sin nadie más. C3: sin red y un compañero ya capturó el pase de hoy.
  await signo(7, 'pm_fc', '66'); await espera(() => ck(7).pm_fecha === HOY); await vacia(7); const c1a = clon(ck(7));
  await regresar(7); await espera(() => ck(7).pm_fecha === AYER); const c1b = clon(ck(7));
  await rehacer(7); await espera(() => ck(7).pm_fecha === HOY); const c1c = clon(ck(7));
  const ida = (c) => c.pm_fecha === HOY && c.pm_fc === '66' && !c.pm_ta && hist(c, AYER).fc === '111' && hist(c, ANTIER).fc === '70';
  const vuelta = (c) => c.pm_fecha === AYER && c.pm_fc === '111' && c.pm_ta === '90/50' && !hist(c, AYER).fecha && hist(c, ANTIER).fc === '70';
  check('C1 con red: Regresar vuelve a los signos de ayer y Rehacer repone los de hoy', ida(c1a) && vuelta(c1b) && ida(c1c), { c1a, c1b, c1c });
  await signo(8, 'pm_fc', '66'); await signo(9, 'pm_fc', '66'); await espera(() => ck(8).pm_fc === '66' && ck(9).pm_fc === '66'); await vacia(8, 9);
  sinRed = true; await regresar(8); await signo(10, 'pm_fc', '66'); await regresar(9); await page.waitForTimeout(700); await rehacer(9); await regresar(10); await encolado(8, 9, 10); await page.waitForTimeout(800);
  poner(10, deHoy());
  await conRed(); await vacia(8, 9, 10); await page.waitForTimeout(1500);
  check('C2 sin red y sin nadie más: al volver la red, Regresar sí llega a la nube', vuelta(ck(8)), ck(8));
  check('C2b sin red: Regresar y Rehacer dejan los de hoy', ida(ck(9)), ck(9));
  { const c = ck(10); check('C3 Regresar sin red no borra el pase de hoy que capturó un compañero', c.pm_fecha === HOY && c.pm_fc === '80' && c.pm_ta === '120/80' && c.pm_uresis === '900' && hist(c, AYER).fc === '111' && hist(c, ANTIER).fc === '70', c); }
  { const l = await local(10); check('C3b en pantalla queda el pase de hoy del compañero', l.pm_fecha === HOY && l.pm_fc === '80' && l.pm_ta === '120/80', l); }

  // ── D · Cambio de día sin red con la copia de ayer atrasada ──
  sinRed = true; await signo(11, 'pm_fc', '88');
  await casilla(12, 'pm_ta', '95/55'); await signo(12, 'pm_fc', '88');   // la TA de ayer sí se corrigió aquí antes del cambio de día
  await encolado(11, 12); await page.waitForTimeout(800);
  for (const n of [11, 12]) { const c = deAyer(); c.pm_fc = '99'; c.pm_dxtx = '300'; poner(n, c); }
  await conRed(); await vacia(11, 12); await page.waitForTimeout(800);
  { const c = ck(11), h = hist(c, AYER); check('D1 el historial de ayer guarda la FC corregida por el compañero, no la copia vieja', c.pm_fecha === HOY && c.pm_fc === '88' && h.fc === '99' && h.dxtx === '300' && h.ta === '90/50', c); }
  { const c = ck(12), h = hist(c, AYER); check('D2 lo que aquí sí se corrigió de ayer se conserva, junto con lo del compañero', c.pm_fecha === HOY && c.pm_fc === '88' && h.ta === '95/55' && h.fc === '99' && h.dxtx === '300', c); }

  // ── F · Lo que faltaba de A, C y D ──
  // F1/F2 textos y labs en la cola + casilla directa; F3 drenaje en la cola y dos cambios del compañero (el segundo no llegó aquí);
  // F4 sube '66', sin red se cambia a 67 y Regresar; F5 Rehacer sin red con el pase de hoy de un compañero; F6 teclear y Regresar
  // sin red con ayer corregido por el compañero; F7 ayer corregido aquí y los dos equipos ya en hoy; F8/F9 lo mismo con red, enseguida.
  await signo(16, 'pm_fc', '66'); await signo(17, 'pm_fc', '66'); await espera(() => ck(16).pm_fc === '66' && ck(17).pm_fc === '66'); await vacia(16, 17);
  await regresar(17); await espera(() => ck(17).pm_fecha === AYER); await page.waitForTimeout(500);
  sinRed = true;
  await page.evaluate(([a, b, c]) => { const kk = (s) => pid(patients.find(p => p._supa_id === s));
    updateField(kk(a), 'pendientes', 'PENDIENTE FICTICIO'); const nb = getNote(kk(b)); nb.labHistory = [{ fecha: todayStr(), source: 'manual', labs: { hb: '7.1' }, client_updated_at: Date.now() }]; _saveNoteNow(kk(b), nb, 'labHistory');
    const nc = getNote(kk(c)); nc.checklist.dispositivos = nc.checklist.dispositivos.concat([{ id: 'd2', tipo: 'Penrose', gasto: '15' }]); _saveNoteNow(kk(c), nc); }, [id(13), id(14), id(15)]);
  await signo(16, 'pm_fc', '67'); await regresar(16); await rehacer(17);
  await signo(18, 'pm_fc', '66'); await regresar(18);
  await casilla(19, 'pm_fc', '115'); await signo(19, 'pm_temp', '37');
  await encolado(13, 14, 15, 16, 17, 18, 19); await page.waitForTimeout(800); await page.close();
  poner(17, deHoy()); poner(19, deHoy());
  { const c = deAyer(); c.pm_fc = '99'; c.pm_dxtx = '300'; poner(18, c); }
  { const c = deAyer(); c.dispositivos[0].gasto = '30'; poner(15, c); }
  for (const n of [13, 14, 15]) puerta[id(n)] = 'pm_peso';
  sinRed = false; page = await abrir();
  { const c = clon(ck(15)); c.dispositivos[0].gasto = '50'; poner(15, c); }
  for (const n of [13, 14, 15]) await casilla(n, 'pm_peso', '70');
  await vacia(13, 14, 15, 16, 17, 18, 19); await page.waitForTimeout(1200);
  const hb = (l) => ((l || [])[0] || { labs: {} }).labs.hb;
  { const c = cloud[id(13)]; check('F1 texto en la cola + peso directo: llegan los dos', c.pendientes === 'PENDIENTE FICTICIO' && ck(13).pm_peso === '70', c); }
  { const c = cloud[id(14)]; check('F2 lab en la cola + peso directo: llegan los dos', hb(c.lab_history) === '7.1' && ck(14).pm_peso === '70', c); }
  { const d = ck(15).dispositivos, g = (i) => (d.find(x => x.id === i) || {}).gasto; check('F3 drenaje nuevo en la cola: no regresa el gasto que el compañero cambió después', d.length === 2 && g('d1') === '50' && g('d2') === '15', d); }
  check('F4 Regresar sin red tras cambiar un signo ya subido: vuelve a los de ayer', vuelta(ck(16)), ck(16));
  { const c = ck(17); check('F5 Rehacer sin red no borra el pase de hoy de un compañero', c.pm_fecha === HOY && c.pm_ta === '120/80' && c.pm_uresis === '900' && c.pm_temp === '36.5' && hist(c, AYER).fc === '111', c); }
  { const c = ck(18); check('F6 teclear y Regresar sin red no toca lo que el compañero corrigió de ayer', c.pm_fecha === AYER && c.pm_fc === '99' && c.pm_dxtx === '300' && c.pm_ta === '90/50', c); }
  { const c = ck(19); check('F7 lo corregido aquí de ayer queda en el historial aunque los dos equipos ya estén en hoy', c.pm_fecha === HOY && hist(c, AYER).fc === '115' && c.pm_fc === '80' && c.pm_ta === '120/80' && c.pm_temp === '37', c); }
  await signo(20, 'pm_fc', '6'); await espera(() => ck(20).pm_fc === '6'); await espera(() => page.evaluate(() => pendingSyncs === 0)); await page.waitForTimeout(300); await signo(20, 'pm_fc', '67'); await regresar(20);
  { const c = deAyer(); c.pm_fc = '99'; c.pm_dxtx = '300'; poner(21, c); }
  await signo(21, 'pm_fc', '66'); await regresar(21);
  await espera(() => ck(20).pm_fecha === AYER, 6000); await page.waitForTimeout(2500);
  check('F8 con red: Regresar enseguida de teclear vuelve a los signos de ayer', vuelta(ck(20)), ck(20));
  { const c = ck(21); check('F9 con red: teclear y Regresar enseguida no toca lo que el compañero corrigió de ayer', c.pm_fecha === AYER && c.pm_fc === '99' && c.pm_dxtx === '300', c); }
  await page.close(); page = await abrir();
  { const l = await page.evaluate(([a, b]) => [a, b].map(s => { const x = noteData[pid(patients.find(p => p._supa_id === s))]; return [x.pendientes, ((x.labHistory || [])[0] || { labs: {} }).labs.hb]; }), [id(13), id(14)]); check('F10 tras recargar siguen en pantalla el texto y el lab', l[0][0] === 'PENDIENTE FICTICIO' && l[1][1] === '7.1', l); }

  // ── H · La nube guardó pero la respuesta tarda o se pierde (un solo equipo) ──
  const mandado = async (n, campo, val) => { const n0 = subidas.length; await signo(n, campo, val); return espera(() => subidas.slice(n0).some(r => r.patient_id === id(n) && r.checklist && r.checklist[campo] === val)); };
  const quieta = async (n) => { await page.waitForTimeout(5000); await vacia(n); await page.waitForTimeout(1200); };
  for (const n of [24, 25, 27]) await signo(n, 'pm_fc', '66');
  await espera(() => [24, 25, 27].every(n => ck(n).pm_fc === '66')); await espera(() => page.evaluate(() => pendingSyncs === 0)); await page.waitForTimeout(500);
  const h0 = []; tarda = 1500;
  h0.push(await mandado(23, 'pm_fc', '6')); await signo(23, 'pm_fc', '67'); await regresar(23); await quieta(23);
  h0.push(await mandado(24, 'pm_fc', '86')); await signo(24, 'pm_fc', '66'); await quieta(24);
  h0.push(await mandado(27, 'pm_ta', '1')); await signo(27, 'pm_ta', '120/80'); await regresar(27); await quieta(27);
  tarda = 0; pierde = true;
  h0.push(await mandado(25, 'pm_fc', '86')); await page.waitForTimeout(1000); pierde = false; await signo(25, 'pm_fc', '66'); await quieta(25);
  pierde = true; h0.push(await mandado(26, 'pm_fc', '6')); await page.waitForTimeout(1000); pierde = false; await signo(26, 'pm_fc', '67'); await regresar(26); await quieta(26);
  check('H0 cada primer envío sí llegó a la nube', h0.every(Boolean), h0);
  check('H1 respuesta lenta: Regresar vuelve a los signos de ayer', vuelta(ck(23)), ck(23));
  check('H2 respuesta lenta: corregir al valor anterior llega a la nube', ck(24).pm_fc === '66', ck(24));
  check('H3 respuesta perdida: corregir al valor anterior llega a la nube', ck(25).pm_fc === '66', ck(25));
  check('H4 respuesta perdida: Regresar vuelve a los signos de ayer', vuelta(ck(26)), ck(26));
  check('H5 otro signo a medio subir: Regresar vuelve a los signos de ayer', vuelta(ck(27)), ck(27));

  // H6/H7: lab o estudio en la cola, la app se reabre, llega un cambio en vivo del compañero y luego se edita el peso.
  sinRed = true;
  await page.evaluate(([a, b]) => { const k = (s) => pid(patients.find(p => p._supa_id === s));
    const x = getNote(k(a)); x.labHistory = [{ fecha: todayStr(), source: 'manual', labs: { hb: '7.1' }, manual_keys: ['hb'], client_updated_at: Date.now() }]; _saveNoteNow(k(a), x, 'labHistory');
    const y = getNote(k(b)); y.imagenHistory = [{ fecha: todayStr(), estudios: [{ id: 'e1', tipo: 'TAC', descripcion: 'TAC FICTICIA' }] }]; _saveNoteNow(k(b), y, 'imagenHistory'); }, [id(28), id(29)]);
  await encolado(28, 29); await page.waitForTimeout(800); await page.close();
  for (const n of [28, 29]) puerta[id(n)] = 'pm_peso';
  sinRed = false; page = await abrir();
  cloud[id(29)].imagen_history = [{ fecha: HOY, estudios: [{ id: 'e2', tipo: 'USG', descripcion: 'USG DEL COMPAÑERO' }] }];
  for (const n of [28, 29]) { const c = clon(ck(n)); c.pm_talla = '170'; poner(n, c); await page.evaluate((row) => { _suppressRealtimeKeys.clear(); handleNoteChange({ eventType: 'UPDATE', new: row }); }, clon(cloud[id(n)])); }
  await page.waitForTimeout(1500);
  for (const n of [28, 29]) await casilla(n, 'pm_peso', '70');
  await vacia(28, 29); await page.waitForTimeout(1500);
  check('H6 lab en la cola + cambio en vivo del compañero + peso: el lab llega', hb(cloud[id(28)].lab_history) === '7.1' && ck(28).pm_peso === '70', cloud[id(28)]);
  { const t = JSON.stringify(cloud[id(29)].imagen_history); check('H7 igual con un estudio de imagen: quedan el mío y el del compañero', /TAC FICTICIA/.test(t) && /USG DEL COMPAÑERO/.test(t) && ck(29).pm_peso === '70', t); }

  // ── G · Bajas en la cola ── La 22 se egresa sin red y vuelve a entrar en la misma cama (mismo expediente, sin id). La baja de la
  // 21 falla siempre: no detiene a los demás.
  bajaFalla.add(id(21)); sinRed = true;
  await page.evaluate(([a, b]) => { [a, b].forEach(s => { const p = patients.find(x => x._supa_id === s); patients.splice(patients.indexOf(p), 1); _deletePatientRemote(p, 'prueba'); if (s !== a) return;
    const q = Object.assign({}, p); delete q._supa_id; delete q.id; patients.push(q); outboxEnqueue({ type: 'patient', patient: q, dirty: null }); }); }, [id(22), id(21)]);
  await casilla(1, 'pm_talla', '170'); await encolado(1);
  const g0 = await espera(() => page.evaluate(() => outboxLoad().filter(x => x.type === 'delete_patient').length === 2)); sinRed = false;
  const subida = page.evaluate(() => flushOutbox()); await espera(() => ck(1).pm_talla === '170' && PTS.some(p => p.exp === '26-97122' && p.id !== id(22))); await subida; await page.waitForTimeout(500);
  check('G1 egreso y reingreso sin red en la misma cama: el paciente queda en la nube', g0 && PTS.filter(p => p.exp === '26-97122').length === 1 && !PTS.some(p => p.id === id(22)), PTS.filter(p => p.exp === '26-97122'));
  check('G2 una baja que falla sigue en la cola y no detiene a los demás', ck(1).pm_talla === '170' && PTS.some(p => p.id === id(21)) && (await page.evaluate(() => outboxLoad().map(x => x.type).join())) === 'delete_patient', await page.evaluate(() => outboxLoad().map(x => x.type)));

  // G3: una baja que no contesta no detiene lo de los demás.
  cuelga.add(id(30)); await page.evaluate((s) => { const p = patients.find(x => x._supa_id === s); patients.splice(patients.indexOf(p), 1); outboxEnqueue({ type: 'delete_patient', key: s, supa_id: s, exp: p.exp, cama: p.cama, nombre: p.nombre }); }, id(30));
  sinRed = true; await casilla(2, 'pm_talla', '171'); await encolado(2); sinRed = false; page.evaluate(() => flushOutbox()).catch(() => {});
  check('G3 una baja que no contesta no detiene a los demás', await espera(() => ck(2).pm_talla === '171', 10000), ck(2));

  check('E1 sin errores de página', errors.length === 0, errors);
  console.log(`\nRESULT APP-COLA-CASILLAS: ${pass} passed, ${fail} failed`);
  await browser.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
