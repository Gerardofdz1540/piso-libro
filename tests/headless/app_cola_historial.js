// ⬆ Labs, estudios y signos de la cola contra lo que un compañero cambió mientras tanto (22 dic 2026): de la cola solo se pone lo
// que cambió ESTE equipo; lo que el compañero (o uno mismo) borró o corrigió después no regresa.
//   node tests/headless/app_cola_historial.js   (ver run_all.sh). Pacientes ficticios.
const { launch } = require('./_browser');
const PARTE = process.env.PL_PARTE || '1';   // 2 = la sección K (app_cola_historial_2.js), para que corran a la vez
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
const NUM = ['UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUNO', 'VEINTIDOS', 'VEINTITRES', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISEIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE', 'TREINTA', 'TREINTA Y UNO', 'TREINTA Y DOS', 'TREINTA Y TRES', 'TREINTA Y CUATRO', 'TREINTA Y CINCO', 'TREINTA Y SEIS', 'TREINTA Y SIETE', 'TREINTA Y OCHO', 'TREINTA Y NUEVE', 'CUARENTA', 'CUARENTA Y UNO', 'CUARENTA Y DOS', 'CUARENTA Y TRES', 'CUARENTA Y CUATRO', 'CUARENTA Y CINCO', 'CUARENTA Y SEIS', 'CUARENTA Y SIETE', 'CUARENTA Y OCHO', 'CUARENTA Y NUEVE', 'CINCUENTA', 'CINCUENTA Y UNO', 'CINCUENTA Y DOS', 'CINCUENTA Y TRES', 'CINCUENTA Y CUATRO', 'CINCUENTA Y CINCO', 'CINCUENTA Y SEIS', 'CINCUENTA Y SIETE', 'CINCUENTA Y OCHO', 'CINCUENTA Y NUEVE', 'SESENTA', 'SESENTA Y UNO', 'SESENTA Y DOS', 'SESENTA Y TRES', 'SESENTA Y CUATRO', 'SESENTA Y CINCO', 'SESENTA Y SEIS', 'SESENTA Y SIETE', 'SESENTA Y OCHO', 'SESENTA Y NUEVE', 'SETENTA', 'SETENTA Y UNO', 'SETENTA Y DOS', 'SETENTA Y TRES', 'SETENTA Y CUATRO', 'SETENTA Y CINCO', 'SETENTA Y SEIS', 'SETENTA Y SIETE', 'SETENTA Y OCHO', 'SETENTA Y NUEVE'];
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
let sinRed = false, falla500 = false, tarda = 0, pierde = false; const cuelga = new Set(), archivos = [];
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
    if (url.startsWith('/rest/v1/archive') && m === 'POST') archivos.push(body);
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

  const enNota = (n, js) => page.evaluate(`(() => { const k = pid(patients.find(p => p._supa_id === '${id(n)}')); return (${js}); })()`);
  const vivo = (n) => { cloud[id(n)].updated_at = ts(); return page.evaluate((row) => { _suppressRealtimeKeys.clear(); handleNoteChange({ eventType: 'UPDATE', new: row }); }, clon(cloud[id(n)])); };
  const est = (d) => ({ link: '', tipo: 'RX', file: '', file_name: '', file_type: '', descripcion: d });   // llaves en el orden de la base
  const imgs = (h) => (h || []).flatMap(e => (e.estudios || []).map(s => s.descripcion)).sort().join(' + ');
  const labs = (h) => (h || []).map(e => e.fecha + ' ' + JSON.stringify(e.labs)).sort().join(' + ');
  const nube = (n) => [imgs(cloud[id(n)].imagen_history), labs(cloud[id(n)].lab_history)];
  const aqui = (n) => page.evaluate((s) => { const x = noteData[pid(patients.find(p => p._supa_id === s))]; return [x.imagenHistory, x.labHistory]; }, id(n)).then(a => [imgs(a[0]), labs(a[1])]);
  const masImg = (n, d) => enNota(n, `(() => { const nd = getNote(k); let e = nd.imagenHistory.find(x => x.fecha === '${HOY}'); if (!e) nd.imagenHistory.push(e = { fecha: '${HOY}', estudios: [] }); e.estudios.push({ tipo: 'RX', descripcion: '${d}', file: '', file_type: '', file_name: '', link: '' }); saveNote(k, nd); })()`);
  const masLab = (n, f, l) => enNota(n, `(() => { const nd = getNote(k); let e = nd.labHistory.find(x => x.fecha === '${f}'); if (!e) nd.labHistory.push(e = { fecha: '${f}', source: 'manual', labs: {}, manual_keys: [] }); Object.assign(e.labs, ${JSON.stringify(l)}); e.client_updated_at = Date.now(); _saveNoteNow(k, nd, 'labHistory'); })()`);
  const son = async (n, img, lab) => { const a = nube(n), b = await aqui(n); return [a[0] === img && b[0] === img && a[1] === lab && b[1] === lab, { nube: a, aqui: b }]; };
  const HB = HOY + ' {"hb":"7.1"}', solo = (n) => cloud[id(n)].lab_history, online = () => page.evaluate(() => window.dispatchEvent(new Event('online')));
  const queda = async (n, l) => { const o = (x) => JSON.stringify(Object.entries(x || {}).filter(e => e[1] !== '').sort()), b = await page.evaluate((s) => noteData[pid(patients.find(p => p._supa_id === s))].labHistory.map(x => x.labs), id(n)); return [solo(n).length === 1 && o(solo(n)[0].labs) === o(l) && b.length === 1 && o(b[0]) === o(l), { nube: solo(n), aqui: b }]; };

  if (PARTE === '1') {
  // ── A · Un solo equipo: borra o corrige algo que estaba en la cola y toca otra casilla mientras esa subida viaja ──
  sinRed = true; await masImg(1, 'TORAX MAL'); await masImg(2, 'TORAX MAL'); await masLab(3, HOY, { hb: '7.1' }); const a0 = await encolado(1, 2, 3); await page.waitForTimeout(1500); sinRed = false; tarda = 2500;
  await enNota(1, `removeEstudio(k, '${HOY}', 0)`); await enNota(2, `updateEstudioDesc(k, '${HOY}', 0, 'TORAX CORREGIDO')`); await enNota(3, `deleteLabDate(k, '${HOY}')`);
  await page.waitForTimeout(1300); for (const n of [1, 2, 3]) await casilla(n, 'pm_peso', '70');
  await page.waitForTimeout(8000); tarda = 0; await vacia(1, 2, 3);
  { const x = await son(1, '', ''); check('A1 estudio borrado aquí: no regresa', a0 && x[0] && ck(1).pm_peso === '70', x[1]); }
  { const x = await son(2, 'TORAX CORREGIDO', ''); check('A2 estudio corregido aquí: queda uno, el corregido', x[0], x[1]); }
  { const x = await son(3, '', ''); check('A3 lab borrado aquí: no regresa', x[0], x[1]); }

  // ── B · Lo mío espera en la cola, la app se reabre y un compañero borra o corrige OTRA cosa. 4-8: luego toco una casilla; 9-12: sube la cola ──
  const lab = (f, l) => ({ fecha: f, source: 'winlab', labs: l, extra: [] });
  await page.close();
  for (const n of [4, 5, 9, 10]) cloud[id(n)].imagen_history = [{ fecha: AYER, estudios: [est('USG VIEJO')] }];
  for (const n of [6, 7, 11, 12]) cloud[id(n)].lab_history = [lab(HOY, { hb: '10', k: '4' }), lab(AYER, { hb: '11' }), lab(ANTIER, { hb: '6', k: '6.9' })];
  page = await abrir(); sinRed = true;
  for (const n of [4, 5, 9, 10]) await masImg(n, 'MIO'); for (const n of [6, 7, 11, 12]) await masLab(n, AYER, { na: '141' }); await masLab(8, HOY, { hb: '7.1' });
  const b0 = await encolado(4, 5, 6, 7, 8, 9, 10, 11, 12); await page.waitForTimeout(1500); await page.close();
  for (let n = 4; n <= 12; n++) puerta[id(n)] = 'pm_peso';
  sinRed = false; page = await abrir();
  for (const n of [4, 9]) cloud[id(n)].imagen_history = [];
  for (const n of [5, 10]) cloud[id(n)].imagen_history = [{ fecha: AYER, estudios: [est('USG CORREGIDO')] }];
  for (const n of [6, 11]) { cloud[id(n)].lab_history = cloud[id(n)].lab_history.filter(x => x.fecha !== ANTIER); cloud[id(n)].checklist.__lab_deleted = [ANTIER]; }
  for (const n of [7, 12]) cloud[id(n)].lab_history = [lab(HOY, { hb: '6.5', k: '6.8' })].concat(cloud[id(n)].lab_history.slice(1));
  for (let n = 4; n <= 12; n++) await vivo(n);
  await page.waitForTimeout(800); const visto = [(await aqui(4))[0], (await aqui(8))[1]];
  for (let n = 4; n <= 8; n++) await casilla(n, 'pm_peso', '70');
  for (let n = 9; n <= 12; n++) delete puerta[id(n)];
  await page.waitForTimeout(1500); await page.evaluate(() => flushOutbox()); await vacia(4, 5, 6, 7, 8, 9, 10, 11, 12); await page.waitForTimeout(3000);
  check('B0 lo que espera en la cola sigue en pantalla cuando llega un cambio del compañero', b0 && visto[0] === 'MIO' && visto[1] === HB, visto);
  const MIO = AYER + ' {"hb":"11","na":"141"}', L = (a) => a.sort().join(' + ');
  for (const [n, como] of [[4, 'casilla'], [9, 'cola']]) { const x = await son(n, 'MIO', ''); check(`B1 (${como}) el compañero borró un estudio: no regresa y el mío queda`, x[0], x[1]); }
  for (const [n, como] of [[5, 'casilla'], [10, 'cola']]) { const x = await son(n, 'MIO + USG CORREGIDO', ''); check(`B2 (${como}) el compañero corrigió un estudio: no se duplica`, x[0], x[1]); }
  for (const [n, como] of [[6, 'casilla'], [11, 'cola']]) { const x = await son(n, '', L([HOY + ' {"hb":"10","k":"4"}', MIO])); check(`B3 (${como}) el compañero borró un lab: no regresa y mi corrección queda`, x[0], x[1]); }
  for (const [n, como] of [[7, 'casilla'], [12, 'cola']]) { const x = await son(n, '', L([HOY + ' {"hb":"6.5","k":"6.8"}', MIO, ANTIER + ' {"hb":"6","k":"6.9"}'])); check(`B4 (${como}) llegó un control más nuevo de hoy: no lo tapa el viejo`, x[0], x[1]); }
  { const x = await son(8, '', HB); check('B5 mi lab de la cola llega', x[0], x[1]); }

  // ── C · Signos: un número que este equipo ya había mandado, escrito después por un compañero, es del compañero ──
  await signo(13, 'pm_fc', '80'); await espera(() => ck(13).pm_fc === '80'); await page.waitForTimeout(1200);
  ck(13).pm_fc = '88'; await vivo(13); await page.waitForTimeout(500); ck(13).pm_fc = '80'; cloud[id(13)].updated_at = ts();
  await signo(13, 'pm_fc', '90'); await signo(13, 'pm_fc', '88'); await page.waitForTimeout(3000);
  check('C1 mandé 80, el compañero 88 y luego 80: queda 80', ck(13).pm_fc === '80', ck(13));
  await signo(14, 'pm_ta', '120/80'); await espera(() => ck(14).pm_ta === '120/80'); await page.waitForTimeout(1500); await signo(14, 'pm_ta', '130/80'); await espera(() => ck(14).pm_ta === '130/80'); await page.waitForTimeout(1500);
  ck(14).pm_ta = '120/80'; cloud[id(14)].updated_at = ts(); for (let i = 0; i < 3; i++) await regresar(14); await page.waitForTimeout(3500);
  check('C2 el compañero regresó la TA a una que yo mandé antes: Regresar no la borra', ck(14).pm_fecha === HOY && ck(14).pm_ta === '120/80', ck(14));

  // ── F · La app NO se reabre: el iPad se queda abierto sin red y mientras un compañero cambia cosas ──
  const T0 = Date.now() - 36e5, lt = (f, l, x) => Object.assign(lab(f, l), { client_updated_at: T0 }, x || {});
  const tres = () => [lt(HOY, { hb: '10' }), lt(AYER, { hb: '11' }), lt(ANTIER, { hb: '6' })];
  await page.close();
  for (const n of [16, 17, 18, 27, 28, 29]) cloud[id(n)].lab_history = tres();
  cloud[id(18)].lab_history.pop(); ck(18).__lab_deleted = [ANTIER];
  for (const n of [19, 20, 21, 30]) cloud[id(n)].imagen_history = [{ fecha: HOY, estudios: [est('VIEJO')] }];
  cloud[id(26)].imagen_history = [{ fecha: HOY, estudios: [est('IGUAL'), est('IGUAL')] }];
  page = await abrir();
  // La nube guardó (22, 23) o no (24) y la respuesta se perdió: luego, sin red, se corrige, se quita o se deja.
  pierde = true; for (const n of [22, 23]) await masImg(n, 'PRIMERA'); const f0 = await encolado(22, 23); await page.waitForTimeout(500); pierde = false; sinRed = true;
  await enNota(22, `updateEstudioDesc(k, '${HOY}', 0, 'CORREGIDA')`); await enNota(23, `removeEstudio(k, '${HOY}', 0)`); await masImg(24, 'PRIMERA'); await masImg(25, 'UNA'); await masImg(25, 'DOS');
  for (const n of [16, 17, 18]) await masLab(n, AYER, { na: '141' });
  for (const n of [19, 20]) await masImg(n, 'MIO'); await enNota(21, `updateEstudioTipo(k, '${HOY}', 0, 'TAC')`); await masImg(30, 'MIO');
  await enNota(26, `removeEstudio(k, '${HOY}', 0)`); await enNota(27, `toggleLabIncidencia(k, '${HOY}', true)`); await masLab(28, HOY, { k: '5.9' }); await enNota(28, `(() => { const e = getNote(k).labHistory.find(x => x.fecha === '${HOY}'); e.manual_keys = ['k']; _saveNoteNow(k, getNote(k), 'labHistory'); })()`);
  await enNota(29, `deleteLabDate(k, '${ANTIER}')`);
  const f1 = await encolado(16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30); await page.waitForTimeout(1500);
  // El compañero, mientras tanto
  cloud[id(16)].lab_history = [lt(HOY, { hb: '6.5', k: '6.8' })].concat(cloud[id(16)].lab_history.slice(1));
  cloud[id(17)].lab_history.pop(); ck(17).__lab_deleted = [ANTIER];
  cloud[id(18)].lab_history.push(lt(ANTIER, { hb: '6', na: '150' }));
  cloud[id(19)].imagen_history = [{ fecha: HOY, estudios: [est('VIEJO'), est('SUYO')] }]; cloud[id(20)].imagen_history = []; cloud[id(30)].imagen_history = [{ fecha: HOY, estudios: [est('VIEJO CORREGIDO')] }];
  cloud[id(28)].lab_history = [lt(HOY, { hb: '10', na: '128' }, { client_updated_at: Date.now() + 2000, manual_keys: ['na'] })].concat(cloud[id(28)].lab_history.slice(1));
  for (const n of [16, 17, 18, 19, 20, 28, 30]) cloud[id(n)].updated_at = ts();
  const pend = [22, 23, 24, 25, 26, 27, 28, 29];
  sinRed = false; for (const n of pend) puerta[id(n)] = 'nunca';   // estas esperan a la recarga de abajo
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); await vacia(16, 17, 18, 19, 20, 21, 30); await page.waitForTimeout(3000);
  const ay = AYER + ' {"hb":"11","na":"141"}', an = ANTIER + ' {"hb":"6"}';
  { const x = await son(16, '', L([HOY + ' {"hb":"6.5","k":"6.8"}', ay, an])); check('F1 sin reabrir: el control nuevo de hoy del compañero no se tapa con el viejo', f1 && x[0], x[1]); }
  { const x = await son(17, '', L([HOY + ' {"hb":"10"}', ay])); check('F2 sin reabrir: la fecha que borró no regresa', x[0], x[1]); }
  { const x = await son(18, '', L([HOY + ' {"hb":"10"}', ay, ANTIER + ' {"hb":"6","na":"150"}'])); check('F3 una fecha borrada hace días y vuelta a llenar se queda', x[0], x[1]); }
  { const x = await son(19, 'MIO + SUYO + VIEJO', ''); check('F4 sin reabrir: su estudio y el mío quedan', x[0], x[1]); }
  { const x = await son(20, 'MIO', ''); check('F5 sin reabrir: el estudio que borró no regresa', x[0], x[1]); }
  { const x = await son(30, 'MIO + VIEJO CORREGIDO', ''); check('F6 sin reabrir: el estudio que corrigió no se duplica', x[0], x[1]); }
  check('F7 cambiar el tipo de un estudio sin red llega, sin duplicarlo', imgs(cloud[id(21)].imagen_history) === 'VIEJO' && cloud[id(21)].imagen_history[0].estudios[0].tipo === 'TAC', cloud[id(21)].imagen_history);
  await page.close(); for (const n of pend) delete puerta[id(n)];
  page = await abrir(); await vacia(...pend); await page.waitForTimeout(3000);
  { const x = await son(22, 'CORREGIDA', ''); check('F8 respuesta perdida y luego corregido: queda uno', f0 && x[0], x[1]); }
  { const x = await son(23, '', ''); check('F9 respuesta perdida y luego quitado: no regresa', x[0], x[1]); }
  { const x = await son(24, 'PRIMERA', ''); check('F10 estudio que nunca llegó a la nube: sí sube', x[0], x[1]); }
  { const x = await son(25, 'DOS + UNA', ''); check('F11 dos estudios sin red: suben los dos', x[0], x[1]); }
  { const x = await son(26, 'IGUAL', ''); check('F12 de dos estudios iguales se quita uno', x[0], x[1]); }
  check('F13 «Incidencia» marcada sin red se guarda', cloud[id(27)].lab_history.find(x => x.fecha === HOY).incidencia === true, cloud[id(27)].lab_history);
  { const x = await son(28, '', L([HOY + ' {"hb":"10","k":"5.9","na":"128"}', AYER + ' {"hb":"11"}', an])); check('F14 dos personas en el mismo control: quedan el K de aquí y el Na del compañero', x[0], x[1]); }
  { const x = await son(29, '', L([HOY + ' {"hb":"10"}', AYER + ' {"hb":"11"}'])); check('F15 lab borrado sin red: no regresa', x[0], x[1]); }

  // ── H · Dos equipos cambian el MISMO control: se decide analito por analito. 31-36 sin reabrir la app; 37 reabriendo ──
  const rob = (l, x) => [Object.assign(lab(HOY, l), { client_updated_at: 0, scraped_at: '2026-01-01T10:00:00Z' }, x || {})], K1 = { manual_keys: ['k'], manual_by: { k: { u: 'X', t: '2026-01-01T09:00:00.000Z', antes: '4' } } };
  const celda = (n, c, v) => enNota(n, `updateLabHistory(k, '${HOY}', '${c}', '${v}')`);
  await page.close();
  cloud[id(31)].lab_history = rob({ hb: '10', k: '6.9' }, K1); for (const n of [32, 33, 34, 35, 36, 37]) cloud[id(n)].lab_history = rob({ hb: '10', k: n === 35 ? '6.9' : '4.0' });
  page = await abrir();
  const editor = (n, c, v) => enNota(n, `(() => { openLabEditor(k, '${HOY}'); document.querySelector('#labedit-overlay .le-in[data-labkey="${c}"]').value = '${v}'; labEditorSave(); })()`);
  pierde = true; await editor(32, 'k', '6.9'); const h0 = await encolado(32); await page.waitForTimeout(500); pierde = false; sinRed = true;
  const llegoK = solo(32)[0].labs.k, dijo = await regresar(32); await celda(31, 'k', ''); for (const n of [33, 34, 37]) await celda(n, 'hb', '8.2');
  await enNota(35, `(() => { const nd = getNote(k), e = nd.labHistory[0]; delete e.labs.k; e.scraped_at = '2026-01-01T12:00:00Z'; _saveNoteNow(k, nd, 'labHistory'); })()`);   // el robot anuló el K
  await enNota(36, `(() => { const nd = getNote(k), e = nd.labHistory[0]; Object.assign(e.labs, { ph: '7.31', lac: '3.4' }); e.ia_keys = ['ph', 'lac']; e.source_storage_path = 'x/hoja.pdf'; e.source_storage_bucket = 'labs'; e.client_updated_at = Date.now(); _saveNoteNow(k, nd, 'labHistory'); })()`);   // foto
  const h1 = await encolado(31, 32, 33, 34, 35, 36, 37); await page.waitForTimeout(1200);
  const NA = (n, l) => { solo(n)[0] = Object.assign({}, solo(n)[0], { labs: Object.assign({}, solo(n)[0].labs, l), manual_keys: (solo(n)[0].manual_keys || []).concat('na'), client_updated_at: Date.now() + 3000 }); };
  for (const n of [31, 33, 35, 36, 37]) NA(n, { na: '128' });
  solo(34)[0] = Object.assign({}, solo(34)[0], { labs: { hb: '10', k: '6.8' }, scraped_at: '2026-01-01T13:00:00Z' });
  for (const n of [31, 33, 34, 35, 36, 37]) cloud[id(n)].updated_at = ts();
  sinRed = false; puerta[id(37)] = 'nunca'; await page.evaluate(() => window.dispatchEvent(new Event('online'))); await vacia(31, 32, 33, 34, 35, 36); await page.waitForTimeout(3000);
  await page.close(); delete puerta[id(37)]; page = await abrir(); await vacia(37); await page.waitForTimeout(3000);
  for (const [n, t, l] of [[31, 'H1 el K que se vació a propósito no regresa, y queda el Na del compañero', { hb: '10', na: '128' }], [32, 'H2 Regresar tras una subida sin respuesta sí deshace', { hb: '10', k: '4.0' }],
    [33, 'H3 mi Hb corregida y el Na del compañero', { hb: '8.2', k: '4.0', na: '128' }], [37, 'H3b igual al reabrir la app', { hb: '8.2', k: '4.0', na: '128' }], [34, 'H4 mi Hb corregida y el K nuevo del robot', { hb: '8.2', k: '6.8' }],
    [35, 'H5 el K que el robot anuló no regresa por el Na del compañero', { hb: '10', na: '128' }], [36, 'H6 lo leído de la foto y el Na del compañero', { hb: '10', k: '4.0', ph: '7.31', lac: '3.4', na: '128' }]]) { const x = await queda(n, l); check(t, h0 && h1 && x[0] && (n !== 32 || (llegoK === '6.9' && !!dijo)), [x[1], llegoK, dijo]); }
  check('H6b y el archivo de la foto', solo(36)[0].source_storage_path === 'x/hoja.pdf' && (solo(36)[0].ia_keys || []).length === 2 && solo(36)[0].manual_keys.join() === 'na', solo(36)[0]);

  // ── J · Red lenta, respuesta perdida o app abierta sin red: lo que se hace y se deshace mientras tanto ──
  const tresL = () => [lt(HOY, { hb: '10' }), lt(AYER, { hb: '9' })];
  await page.close(); for (const n of [38, 39, 42, 43, 44, 45, 46, 47, 48, 50, 51]) cloud[id(n)].imagen_history = [{ fecha: HOY, estudios: [est('VIEJO')] }]; for (const n of [40, 41, 49]) cloud[id(n)].lab_history = tresL();
  page = await abrir();
  // La nube guardó, la respuesta se perdió y luego, sin red, se deja como estaba
  pierde = true; await enNota(38, `updateEstudioDesc(k, '${HOY}', 0, 'OTRO')`); await enNota(39, `removeEstudio(k, '${HOY}', 0)`); await enNota(40, `deleteLabDate(k, '${HOY}')`); await masLab(41, HOY, { hb: '11' });
  const j0 = await encolado(38, 39, 40, 41); await page.waitForTimeout(500); sinRed = true; pierde = false; await page.waitForTimeout(5500);
  await enNota(38, `updateEstudioDesc(k, '${HOY}', 0, 'VIEJO')`); await regresar(39); await regresar(40); await masLab(41, HOY, { hb: '10' }); await page.waitForTimeout(2000);
  sinRed = false; await online(); await vacia(38, 39, 40, 41); await page.waitForTimeout(3000); const LJ = L([HOY + ' {"hb":"10"}', AYER + ' {"hb":"9"}']);
  for (const [n, t, i, l] of [[38, 'J1 corregir un estudio y dejarlo como estaba', 'VIEJO', ''], [39, 'J2 quitar un estudio y Regresar', 'VIEJO', ''], [40, 'J3 borrar un lab y Regresar', '', LJ], [41, 'J4 cambiar la Hb y volver a la de antes', '', LJ]]) { const x = await son(n, i, l); check(t + ' (respuesta perdida)', j0 && x[0], x[1]); }
  // Red lenta: se agrega o quita algo mientras viaja lo anterior
  tarda = 2500; await masImg(42, 'A'); await page.waitForTimeout(1300); await masImg(42, 'B'); sinRed = true; await encolado(42); await page.waitForTimeout(2500); tarda = 0; sinRed = false; await online(); await vacia(42); await page.waitForTimeout(3000);
  { const x = await son(42, 'A + B + VIEJO', ''); check('J5 estudio agregado mientras viajaba otro: no se pierde', x[0], x[1]); }
  sinRed = true; await masImg(43, 'ERROR'); await encolado(43); await page.waitForTimeout(1500); sinRed = false; tarda = 2500; page.evaluate(() => { flushOutbox(); }); await espera(() => /ERROR/.test(nube(43)[0])); await page.waitForTimeout(2050);
  await enNota(43, `removeEstudio(k, '${HOY}', 1)`); await page.waitForTimeout(1000); tarda = 0; await page.waitForTimeout(6000);
  { const x = await son(43, 'VIEJO', ''); check('J6 estudio quitado mientras la cola lo subía: no regresa', x[0], x[1]); }
  tarda = 2500; await masImg(44, 'ERROR'); await espera(() => /ERROR/.test(nube(44)[0])); await enNota(44, `removeEstudio(k, '${HOY}', 1)`); tarda = 0; await page.waitForTimeout(7000);
  { const x = await son(44, 'VIEJO', ''); check('J7 agregado y quitado enseguida: no regresa', x[0], x[1]); }
  // Se perdió el evento del compañero y la red vuelve sin que el equipo avise: la siguiente subida no tapa lo suyo
  cloud[id(45)].imagen_history[0].estudios.push(est('SUYO')); await masImg(45, 'MIO'); await page.waitForTimeout(4000);
  { const x = await son(45, 'MIO + SUYO + VIEJO', ''); check('J8 sin haber recibido el cambio del compañero: no se tapa', x[0], x[1]); }
  await enNota(49, `deleteLabDate(k, '${HOY}')`); await espera(() => !nube(49)[1].includes(HOY)); await page.waitForTimeout(6000);
  // App abierta SIN red
  sinRed = true; await masImg(46, 'MIO'); await encolado(46); await page.waitForTimeout(1500); await page.close(); cloud[id(46)].imagen_history[0].estudios.push(est('SUYO')); cloud[id(47)].imagen_history[0].estudios.push(est('SUYO')); cloud[id(47)].pendientes = 'TAC DEL COMPAÑERO'; cloud[id(47)].updated_at = ts();
  page = await abrir(); await masImg(47, 'MIO'); await regresar(49); await masImg(48, 'ERROR'); await page.waitForTimeout(1200); await enNota(48, `removeEstudio(k, '${HOY}', 1)`); const j1 = await encolado(46, 47, 48, 49); await page.waitForTimeout(1500);
  puerta[id(46)] = 'nunca'; sinRed = false; await online(); await vacia(47, 48, 49); await page.waitForTimeout(3000);
  { const x = await son(47, 'MIO + SUYO + VIEJO', ''), t = await enNota(47, 'noteData[k].pendientes'); check('J9 abierta sin red: quedan el estudio y el texto del compañero', j1 && x[0] && t === 'TAC DEL COMPAÑERO' && cloud[id(47)].pendientes === t, [x[1], t, cloud[id(47)].pendientes]); }
  { const x = await son(48, 'VIEJO', ''); check('J10 abierta sin red: agregado y quitado, no regresa', x[0], x[1]); }
  { const x = await son(49, '', LJ); check('J11 abierta sin red: Regresar un lab ya borrado en la nube lo devuelve', x[0], x[1]); }
  // Reabierta con algo en cola, se escribe en otra caja y se oculta; después el compañero quita lo suyo
  await enNota(46, `(() => { const nd = getNote(k); nd.app = 'X'; (_dirtyFields[k] = _dirtyFields[k] || new Set()).add('app'); noteData[k] = nd; persistBeforeExit(); })()`); sinRed = true; await page.close();
  cloud[id(46)].imagen_history = [{ fecha: HOY, estudios: [est('VIEJO')] }]; cloud[id(46)].updated_at = ts(); delete puerta[id(46)]; sinRed = false; page = await abrir(); await vacia(46); await page.waitForTimeout(3000);
  { const x = await son(46, 'MIO + VIEJO', ''); check('J12 ocultar la app con algo en cola: lo que el compañero quitó no regresa', x[0], x[1]); }
  // La app se cierra a media subida con una copia más vieja en la cola
  sinRed = true; await masImg(50, 'M1'); await encolado(50); await page.waitForTimeout(1500); sinRed = false; tarda = 4000; await enNota(50, `removeEstudio(k, '${HOY}', 1)`); await page.waitForTimeout(1500); await page.close(); tarda = 0; page = await abrir(); await vacia(50); await page.waitForTimeout(4000);
  { const x = await son(50, 'VIEJO', ''); check('J13 cerrada a media subida: la copia vieja de la cola no regresa lo quitado', x[0], x[1]); }

  } else {
  // ── K · Lo tecleado en la casilla, la foto, «es de otra persona» y los labs con nombre contra lo que cambió en la nube ──
  const TP = (h) => Date.parse(HOY + 'T' + h + ':00-06:00'), rk = (l, x) => [Object.assign({ fecha: HOY, labs: l, extra: [], source: 'winlab', scraped_at: '2026-01-01T12:00:00Z', wl_toma: TP('06:00'), wl_reps: ['r1'], client_updated_at: 0 }, x || {})];
  const manual = (l, x) => [Object.assign({ fecha: HOY, labs: l, extra: [], source: 'manual', client_updated_at: Date.now() - 36e5 }, x || {})];
  await page.close(); cloud[id(53)].lab_history = manual({ lac: '2.2' });
  cloud[id(57)].lab_history = rk({ hb: '6.00', k: '6.90', lac: '3.3' }, { manual_keys: ['lac'], wl_id: 'viejo' }); cloud[id(58)].lab_history = rk({ hb: '6.00', k: '6.90' }, { wl_id: 'viejo' });
  for (const n of [59, 69]) cloud[id(n)].lab_history = rk({ hb: '10.00', k: '4.0' }); for (const n of [60, 61]) cloud[id(n)].lab_history = rk({ hb: '10' }, { extra: [{ nombre: 'TSH', valor: '1' }] });
  for (const n of [62, 63, 66, 67]) cloud[id(n)].imagen_history = [{ fecha: HOY, estudios: [est('VIEJO')] }]; for (const n of [64, 65]) cloud[id(n)].lab_history = manual({ hb: '10' });
  const DV = 'data:image/png;base64,' + 'Z'.repeat(300), DR = 'data:image/png;base64,' + 'Y'.repeat(300); cloud[id(68)].checklist.__pl_note_meta = { entrega: 'G', body_diagram_ant: DV };
  page = await abrir(); sinRed = true;
  const teclea = (n, c, v) => enNota(n, `updateLabHistory(k, '${HOY}', '${c}', '${v}')`), foto = (n, l, h) => enNota(n, `(() => { const nd = getNote(k); nd.labHistory.push({ fecha: '${HOY}', labs: ${JSON.stringify(l)}, extra: [], source: 'manual', ia_keys: ${JSON.stringify(Object.keys(l))}, ia_ts: { hb: ${TP(h)} }, client_updated_at: Date.now() }); _saveNoteNow(k, nd, 'labHistory'); })()`);
  const cambia = (n, js) => enNota(n, `(() => { const nd = getNote(k); nd.labHistory = nd.labHistory.map(x => { ${js} }); _saveNoteNow(k, nd, 'labHistory'); })()`);
  await teclea(52, 'k', '4.1'); await teclea(52, 'lac', '2.5'); await teclea(53, 'k', '4.1'); await masLab(54, HOY, { k: '4.1' }); await cambia(54, `return Object.assign({}, x, { manual_keys: ['k'] });`); await teclea(54, 'lac', '2.5'); await foto(55, { hb: '7.9', ph: '7.31' }, '14:00'); await foto(56, { hb: '7.9', ph: '7.31' }, '05:00');
  await cambia(57, `const y = Object.assign({}, x, { labs: { lac: '3.3' }, client_updated_at: Date.now() }); ['wl_reps', 'wl_toma', 'wl_ts', 'wl_id', 'wl_keys'].forEach(f => delete y[f]); return y;`); await cambia(58, `return Object.assign({}, x, { wl_id: 'nuevo' });`);
  await cambia(59, `return Object.assign({}, x, { labs: Object.assign({}, x.labs, { k: '4.6' }), manual_keys: ['k'], manual_by: { k: { u: 'X', t: new Date().toISOString(), antes: '4.0' } }, client_updated_at: Date.now() });`);
  const otro = (n, nom, v) => enNota(n, `(() => { addExtraLab(k, '${HOY}'); const i = getNote(k).labHistory[0].extra.length - 1; updateExtraLab(k, '${HOY}', i, 'nombre', '${nom}'); updateExtraLab(k, '${HOY}', i, 'valor', '${v}'); })()`);
  await otro(60, 'PCT', '4.2'); await enNota(61, `removeExtraLab(k, '${HOY}', 0)`); await enNota(69, `toggleLabIncidencia(k, '${HOY}', true)`);
  const k0 = await encolado(52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 69); await page.waitForTimeout(1500);
  // Mientras tanto, en la nube: el robot (con K 6.90) y un compañero
  for (const n of [52, 54]) cloud[id(n)].lab_history = rk({ hb: '10.00', k: '6.90' }); cloud[id(53)].lab_history = manual({ lac: '2.2', hb: '10.00', k: '6.90' }, { wl_keys: { hb: '10.00', k: '6.90' }, scraped_at: '2026-01-01T12:00:00Z' });
  for (const n of [55, 56]) cloud[id(n)].lab_history = rk({ hb: '10.00' }); cloud[id(57)].lab_history = rk({ hb: '6.00', k: '7.40', na: '155', lac: '3.3' }, { manual_keys: ['lac'], wl_id: 'viejo', scraped_at: '2026-01-01T15:00:00Z' });
  cloud[id(58)].lab_history = rk({ hb: '6.00', k: '6.90', na: '141' }, { wl_id: 'viejo', manual_keys: ['na'], client_updated_at: Date.now() }); cloud[id(59)].lab_history = rk({ hb: '10.00', k: '5.4' }, { manual_keys: ['k'], client_updated_at: Date.now() });
  for (const n of [60, 61]) cloud[id(n)].lab_history = rk({ hb: '10' }, { extra: [{ nombre: 'TSH', valor: '1' }, { nombre: 'BNP', valor: '900' }], client_updated_at: Date.now() }); cloud[id(69)].lab_history = rk({ hb: '10.00', k: '7.10', na: '140' }, { scraped_at: '2026-01-01T15:00:00Z' });
  for (let n = 52; n <= 69; n++) cloud[id(n)].updated_at = ts();
  sinRed = false; await online(); await vacia(52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 69); await page.waitForTimeout(3000);
  for (const [n, t, l] of [[52, 'K1 tecleado en la casilla (fecha nueva) contra el robot', { hb: '10.00', k: '4.1', lac: '2.5' }], [53, 'K2 tecleado en un control a mano', { hb: '10.00', k: '4.1', lac: '2.2' }], [54, 'K3 corregido en el editor y otro en la casilla', { hb: '10.00', k: '4.1', lac: '2.5' }],
    [55, 'K4 la foto de las 14:00 no la tapa el robot de las 06:00', { hb: '7.9', ph: '7.31' }], [56, 'K5 la foto anterior al robot: Hb del robot y pH de la foto', { hb: '10.00', ph: '7.31' }], [57, 'K6 labs de otra persona ya quitados: no regresan', { lac: '3.3' }], [58, 'K7 «es el mismo paciente»: quedan', { hb: '6.00', k: '6.90', na: '141' }], [59, 'K8 la corrección más reciente, aunque sea en la casilla', { hb: '10.00', k: '5.4' }]]) { const x = await queda(n, l); check(t, k0 && x[0], x[1]); }
  check('K1b y quedan marcados: la siguiente corrida del robot no los quita', [52, 54].every(n => ['k', 'lac'].every(c => (solo(n)[0].manual_keys || []).includes(c))), [solo(52)[0], solo(54)[0]]);
  check('K7b con su nombre nuevo de WinLab', solo(58)[0].wl_id === 'nuevo', solo(58)[0]);
  const ext = (n) => (solo(n)[0].extra || []).map(e => e.nombre + ' ' + e.valor).sort().join();
  check('K9 dos personas agregan un lab con nombre: quedan los dos', ext(60) === 'BNP 900,PCT 4.2,TSH 1', ext(60)); check('K10 lo quitado aquí no regresa y queda el del compañero', ext(61) === 'BNP 900', ext(61));
  { const x = await enNota(69, `((_labNewsFor(k) || {}).items || []).map(x => x.key + '=' + x.valor).sort().join()`); check('K11 lo del robot que entró al mezclar se anuncia', x === 'k=7.10,na=140' && solo(69)[0].incidencia === true, x); }
  // Se leyó la nube pero la escritura falló; el compañero quita o corrige lo suyo antes del reintento
  falla500 = true; for (const n of [62, 63]) cloud[id(n)].imagen_history[0].estudios.push(est('SUYO')); for (const n of [64, 65]) cloud[id(n)].lab_history = manual({ hb: '10', k: '6.9' }, { manual_keys: ['k'], client_updated_at: Date.now() });
  for (const n of [62, 63]) await masImg(n, 'MIO'); for (const n of [64, 65]) await teclea(n, 'na', '141'); const k1 = await encolado(62, 63, 64, 65); await page.waitForTimeout(1500);
  cloud[id(62)].imagen_history = [{ fecha: HOY, estudios: [est('VIEJO')] }]; cloud[id(63)].imagen_history = [{ fecha: HOY, estudios: [est('VIEJO'), est('SUYO CORREGIDO')] }]; cloud[id(64)].lab_history = manual({ hb: '10', k: '' }, { manual_keys: ['k'], client_updated_at: Date.now() }); cloud[id(65)].lab_history = manual({ hb: '10' }, { client_updated_at: Date.now() });
  for (const n of [62, 63, 64, 65]) cloud[id(n)].updated_at = ts(); await page.waitForTimeout(2500); falla500 = false; await online(); await vacia(62, 63, 64, 65); await page.waitForTimeout(3000);
  for (const [n, t, i] of [[62, 'K12 escritura fallida: el estudio que el compañero quitó no regresa', 'MIO + VIEJO'], [63, 'K13 ni se duplica el que corrigió', 'MIO + SUYO CORREGIDO + VIEJO']]) { const x = await son(n, i, ''); check(t, k1 && x[0], x[1]); }
  for (const n of [64, 65]) { const x = await queda(n, { hb: '10', na: '141' }); check('K14 ni el K que borró (' + n + ')', k1 && x[0], x[1]); }
  // La lista de estudios cambia de orden con la tarjeta en pantalla y el cursor en una caja: cada botón sigue con SU estudio
  const enfoca = (n) => enNota(n, `(() => { focusGoTo(k); activeImagenDate[k] = '${HOY}'; _refreshImgSec(k); return !!document.getElementById('img-sec-' + k); })()`), cajas = `[...document.querySelectorAll('[id="img-sec-' + k + '"] .estudio-desc')]`;
  const k2 = await enfoca(66); cloud[id(66)].imagen_history[0].estudios.push(Object.assign(est('NEUMOTORAX SUYO'), { link: 'https://ris.invalid/1' }));
  await enNota(66, `addEstudio(k, '${HOY}')`); await enNota(66, `${cajas}.pop().focus()`); await page.keyboard.type('OCLUSION MIA', { delay: 90 }); await page.waitForTimeout(600); await page.evaluate(() => document.activeElement.blur()); await page.waitForTimeout(4000);
  { const x = await son(66, 'NEUMOTORAX SUYO + OCLUSION MIA + VIEJO', ''), l = cloud[id(66)].imagen_history[0].estudios.filter(e => e.link).map(e => e.descripcion).join(); check('K15 lo escrito queda en mi estudio y el enlace en el suyo', k2 && x[0] && l === 'NEUMOTORAX SUYO', [x[1], l]); }
  const k3 = await enfoca(67); await masImg(67, 'MIO'); await enNota(67, `_refreshImgSec(k)`); await enNota(67, `${cajas}[0].focus()`); cloud[id(67)].imagen_history = [{ fecha: HOY, estudios: [est('VIEJO'), est('SUYO')] }]; await page.waitForTimeout(2500);
  { const h = await page.evaluateHandle(() => ([...document.querySelectorAll('.estudio-card')].find(c => c.querySelector('.estudio-desc').value === 'MIO') || document).querySelector('.estudio-del')); await h.asElement().click(); await page.waitForTimeout(4000);
    const x = await son(67, 'SUYO + VIEJO', ''); check('K16 la X quita el estudio que se ve, no otro', k3 && x[0], x[1]); }
  // Se escribe la descripción de un estudio que el compañero ya quitó: el texto no se pierde
  await enNota(67, `updateEstudioDesc(k, '${HOY}', 0, 'LO QUE ESCRIBI', 'no-existe')`); await enNota(67, `removeEstudio(k, '${HOY}', 1, 'otro-que-no-existe')`); await page.waitForTimeout(3000);
  { const x = await son(67, 'LO QUE ESCRIBI + SUYO + VIEJO', ''); check('K17 lo escrito sobre un estudio que ya no está queda aparte; la X no quita otro', x[0], x[1]); }
  // App abierta sin red: «Restaurar versión» con otro diagrama
  sinRed = true; await page.close(); page = await abrir();
  await enNota(68, `(() => { localStorage.setItem('pl_snap_' + k, JSON.stringify([{ ts: Date.now(), data: Object.assign(JSON.parse(JSON.stringify(getNote(k))), { body_diagram_ant: '${DR}', app: 'VERSION' }) }])); restoreNoteSnapshot(k, 0); })()`);
  await encolado(68); await page.waitForTimeout(1000); sinRed = false; await page.close(); page = await abrir(); await vacia(68); await page.waitForTimeout(3000);
  { const m = (cloud[id(68)].checklist.__pl_note_meta || {}).body_diagram_ant, a = await enNota(68, 'noteData[k].body_diagram_ant'); check('K18 el diagrama de la versión restaurada llega a la nube', m === DR && a === DR && cloud[id(68)].app === 'VERSION', [(m || '').slice(22, 25), (a || '').slice(22, 25), cloud[id(68)].app]); }

  // Una versión anterior quitó wl_id al subir: no es «otra persona»; los labs del robot siguen, en todas las fechas
  await page.close(); const conId = (l, f) => Object.assign(rk(l, { wl_id: 'viejo' })[0], { fecha: f }), sinId = (x) => { const y = clon(x); delete y.wl_id; return y; };
  cloud[id(70)].lab_history = [conId({ hb: '6.90', k: '6.8', na: '140' }, HOY), conId({ hb: '11.2', cr: '0.9' }, ANTIER)]; cloud[id(71)].lab_history = [];
  cloud[id(72)].lab_history = rk({ hb: '6.90', k: '6.8', lac: '3.3' }, { manual_keys: ['lac'], wl_id: 'viejo' });
  for (const n of [73, 74, 75]) cloud[id(n)].imagen_history = [{ fecha: HOY, estudios: [est('NEUMONIA')] }];
  cloud[id(76)].checklist.__pl_note_meta = { entrega: 'G', body_diagram_ant: DV };
  page = await abrir(); sinRed = true; await teclea(70, 'lac', '4.4'); await foto(71, { k: '9.1', ph: '7.3' }, '14:00'); await teclea(71, 'k', '4.1'); const k4 = await encolado(70, 71); await page.waitForTimeout(1200);
  cloud[id(70)].lab_history = cloud[id(70)].lab_history.map(sinId); Object.assign(cloud[id(70)].lab_history[0].labs, { glu: '99' }); cloud[id(70)].lab_history[0].client_updated_at = Date.now();
  cloud[id(71)].lab_history = rk({ hb: '10', k: '6.9' }); for (const n of [70, 71]) cloud[id(n)].updated_at = ts();
  sinRed = false; await online(); await vacia(70, 71); await page.waitForTimeout(3000);
  { const x = await enNota(70, `noteData[k].labHistory.map(s => s.fecha + JSON.stringify(Object.entries(s.labs).filter(e => e[1] !== '').sort()))`), bien = (l) => JSON.stringify(l) === JSON.stringify([HOY + '[["glu","99"],["hb","6.90"],["k","6.8"],["lac","4.4"],["na","140"]]', ANTIER + '[["cr","0.9"],["hb","11.2"]]']);
    const y = cloud[id(70)].lab_history.map(s => s.fecha + JSON.stringify(Object.entries(s.labs).filter(e => e[1] !== '').sort())); check('K19 un equipo sin actualizar quitó wl_id: no se borran los labs del robot de ninguna fecha', k4 && bien(x) && bien(y), [x, y]); }
  { const x = await queda(71, { hb: '10', k: '4.1', ph: '7.3' }); check('K20 el valor de una foto corregido en la casilla ya es a mano', x[0] && (solo(71)[0].manual_keys || []).includes('k'), x[1]); }
  // «Son de otra persona» y enseguida Regresar, con la respuesta de la subida perdida
  pierde = true; await enNota(72, `(() => { const nd = getNote(k); _undoPush(k, 'nombre WinLab'); nd.labHistory = nd.labHistory.map(_labSinRobot).map(x => Object.assign(x, { client_updated_at: Date.now() })); _saveNoteNow(k, nd, 'labHistory'); })()`);
  await espera(() => !(cloud[id(72)].lab_history[0].labs || {}).hb); const k5 = !cloud[id(72)].lab_history[0].labs.hb; await regresar(72); await page.waitForTimeout(1500); pierde = false; await online(); await vacia(72); await page.waitForTimeout(3000);
  { const x = await queda(72, { hb: '6.90', k: '6.8', lac: '3.3' }); check('K21 Regresar devuelve los labs aunque la respuesta de la subida se perdiera', k5 && x[0], x[1]); }
  // Dos estudios en blanco, uno tras otro: el botón viejo del segundo no toca el primero, que se escribió aquí
  for (const [n, t, i] of [[73, 'K22 el compañero llenó el blanco donde se escribía', 'DERRAME + NEUMONIA + TAC SUYO'], [74, 'K23 el compañero quitó el blanco donde se escribía', 'DERRAME + NEUMONIA'], [75, 'K24 la X del blanco que el compañero acaba de llenar no quita otro', 'NEUMONIA + TAC SUYO']]) {
    cloud[id(n)].imagen_history = [{ fecha: HOY, estudios: [est('')] }]; await vivo(n); await enfoca(n); await enNota(n, `updateEstudioDesc(k, '${HOY}', 0, 'NEUMONIA', _firma(getNote(k).imagenHistory[0].estudios[0]) + (typeof _estN === 'undefined' ? '' : '~' + _estN))`);
    await enNota(n, `addEstudio(k, '${HOY}')`); await espera(() => cloud[id(n)].imagen_history[0].estudios.length === 2); await page.waitForTimeout(1500);
    const h = await page.evaluateHandle(() => [...document.querySelectorAll('.estudio-card')].find(c => c.offsetParent !== null && !c.querySelector('.estudio-desc').value)), caja = await h.$('.estudio-desc'), equis = await h.$('.estudio-del');
    if (n !== 75) { await caja.focus(); await page.keyboard.type('DERR'); }
    const eh = cloud[id(n)].imagen_history[0].estudios, bl = eh.findIndex(e => !e.descripcion); if (n === 74) eh.splice(bl, 1); else eh[bl].descripcion = 'TAC SUYO';
    await vivo(n); if (n === 75) await equis.evaluate(b => b.click()); else { await page.keyboard.type('AME'); await page.evaluate(() => document.activeElement.blur()); }
    await page.waitForTimeout(3500); const x = await son(n, i, ''); check(t, x[0], x[1]); }
  // El compañero limpia el diagrama y dibuja otro; aquí, sin red, solo se agregó un estudio
  const diag = (v) => { cloud[id(76)].checklist = Object.assign({}, cloud[id(76)].checklist, { __pl_note_meta: { entrega: 'G', body_diagram_ant: v } }); };
  diag(''); await vivo(76); sinRed = true; await masImg(76, 'MIO'); const k6 = await encolado(76); await page.waitForTimeout(1200); diag(DR); cloud[id(76)].updated_at = ts(); sinRed = false; await online(); await vacia(76); await page.waitForTimeout(3000);
  { const m = (cloud[id(76)].checklist.__pl_note_meta || {}).body_diagram_ant; check('K25 un estudio agregado sin red no sube el diagrama viejo', k6 && m === DR, (m || '').slice(22, 25)); }

  // Se adjunta una foto al primero de dos estudios en blanco y, mientras se prepara, se describen los dos
  cloud[id(77)].imagen_history = [{ fecha: HOY, estudios: [est(''), est('')] }]; await vivo(77); await enfoca(77);
  await page.evaluate(() => { window._fpOrig = _fotoPrepare; _fotoPrepare = async () => { await new Promise(r => setTimeout(r, 1500)); return { b64: 'QUJD' }; }; });
  await page.evaluate(() => { const c = [...document.querySelectorAll('.estudio-card')].filter(x => x.offsetParent !== null), dt = new DataTransfer(); dt.items.add(new File(['x'], 'uno.png', { type: 'image/png' }));
    const i = c[0].querySelector('input[type=file]'); i.files = dt.files; i.dispatchEvent(new Event('change')); [['TORAX', 0], ['ABDOMEN', 1]].forEach(([v, n]) => { const x = [...document.querySelectorAll('.estudio-card')].filter(y => y.offsetParent !== null)[n].querySelector('.estudio-desc'); x.value = v; x.dispatchEvent(new Event('change')); }); });
  await page.waitForTimeout(5000); await page.evaluate(() => { _fotoPrepare = window._fpOrig; });
  { const f = (h) => h[0].estudios.map(e => e.descripcion + ':' + e.file_name).sort().join(), a = f(cloud[id(77)].imagen_history), b = f(await enNota(77, 'getNote(k).imagenHistory')); check('K26 la foto queda en el estudio donde se adjuntó', a === 'ABDOMEN:,TORAX:uno.png' && a === b, [a, b]); }
  // Subida sin respuesta; el compañero contesta «es el mismo paciente»; el reintento no regresa el nombre viejo
  cloud[id(78)].lab_history = rk({ hb: '10.0', k: '6.9' }, { wl_id: 'viejo' }); await vivo(78); pierde = true; await teclea(78, 'k', '4.2'); await espera(() => solo(78)[0].labs.k === '4.2'); const k8 = solo(78)[0].labs.k === '4.2';
  solo(78)[0].wl_id = 'nuevo'; cloud[id(78)].updated_at = ts(); await page.waitForTimeout(500); pierde = false; await online(); await vacia(78); await page.waitForTimeout(3000);
  { const x = await queda(78, { hb: '10.0', k: '4.2' }); check('K27 el reintento conserva el nombre nuevo de WinLab', k8 && x[0] && solo(78)[0].wl_id === 'nuevo', [x[1], solo(78)[0].wl_id]); }
  { const x = await page.evaluate((HOY) => { const b = { fecha: HOY, labs: { lac: '3.3' }, extra: [], source: 'winlab', manual_keys: ['lac'], wl_id: 'w', scraped_at: '2026-01-01T12:00:00Z', client_updated_at: 1 };
      const B = { [HOY]: { s: [_labFirmas([b])[HOY]], w: 'w', d: [], v: _labValores([b])[HOY] } }, m = Object.assign({}, b, { labs: { lac: '3.3', hb: '6.9' }, scraped_at: '2026-01-01T15:00:00Z' }), c = Object.assign({}, b, { labs: { lac: '3.9' }, client_updated_at: 5 }); delete c.wl_id;
      const f = (x, y) => { const l = _labsUnir({ labHistory: [x], checklist: {} }, B, { labHistory: [y], checklist: {} })[0].labs; return l.hb + '/' + l.lac; }; return [f(m, c), f(c, m)].join(); }, HOY); check('K28 control solo con lo tecleado y sin wl_id: entra la Hb nueva del robot', x === '6.9/3.9,6.9/3.9', x); }
  // Robot, Labs Masivo, borrado de fechas y «eran de otra persona»
  await page.evaluate(([H, s]) => {
    const p = patients.find(x => x._supa_id === s); window.__p = p; window.__k = pid(p); window.__snap = () => getNote(__k).labHistory.find(s => s.fecha === H);
    const orig = buildWinlabLabSnapshots;
    window.__robot = async (h, labs) => { const s = H + 'T' + h + ':00:00Z'; winlabByExp[p.exp] = { exp: p.exp, paciente: p.nombre, fecha: H, scraped_at: s, data: { reportes: [{}] } };
      buildWinlabLabSnapshots = () => [{ fecha: H, labs: Object.assign({}, labs), extra: [], source: 'winlab', scraped_at: s, synced_at: s, wl_reps: ['r|' + h], _ts: {}, _tomaTs: Date.parse(s) }];
      await applyWinlabSyncToPatients({ only: [p] }); buildWinlabLabSnapshots = orig; delete winlabByExp[p.exp]; };
    window.__limpia = () => { const nd = getNote(__k); nd.labHistory = []; nd.checklist.__lab_deleted = []; };
    const t = [...document.scripts].map(s => s.textContent).join('\n'), i = t.indexOf('async function applyBulkEntryToPatient('), j = t.indexOf('return { isCultivo', i);
    window.__masivo = (0, eval)('(' + t.slice(i, t.indexOf('\n      }', j) + 8) + ')');
    window.__une = (m, b, c, dm, dn, dl) => { _histBase.zz = { lab: migrateNote({ labHistory: b, checklist: {} }).labHistory, img: [] }; const B = _histBaseDe('zz').lab; delete _histBase.zz;
      const n = (l, d) => ({ labHistory: migrateNote({ labHistory: l, checklist: {} }).labHistory, checklist: { __lab_deleted: d || [], __lab_deleted_labs: dl || {} } }); return JSON.parse(JSON.stringify(_labsUnir(n(m, dm), B, n(c, dn)))); };
  }, [HOY, id(79)]);

  { const x = await page.evaluate(async (H) => { __limpia(); await __robot('10', { k: '5.9', hb: '10' }); updateLabHistory(__k, H, 'k', ''); await __robot('12', { k: '4.1', hb: '9' }); await __robot('14', { k: '4.6', hb: '8' }); return __snap().labs; }, HOY);
    check('K30 vaciar una casilla no congela el valor siguiente del robot', x.k === '4.6' && x.hb === '8', x); }

  { const x = await page.evaluate(async (H) => { __limpia(); await __robot('10', { k: '5.9', hb: '10' }); await __masivo(__p, { paciente: 'FICTICIO', fecha_labs: H, k: '', hb: '', na: '139' }, null); await __robot('12', { k: '4.1', hb: '9' }); return __snap(); }, HOY);
    check('K31 Labs Masivo: lo que la hoja no trae sigue siendo del robot; lo que sí, se queda', x.labs.k === '4.1' && x.labs.hb === '9' && x.labs.na === '139', x); }

  { const x = await page.evaluate((H) => { const s = (l, t) => ({ fecha: H, labs: l, extra: [], source: 'manual', client_updated_at: t }), b = [s({ k: '5.9' }, 1)], c = [s({ k: '4.1', na: '138' }, 50)];
      return [__une([], b, c, [H], [H], { [H]: { k: '5.9' } }).map(q => q.labs), __une([], b, c, [H], [], { [H]: { k: '5.9' } }).length, __une([], b, b, [H], [H], { [H]: { k: '5.9' } }).length]; }, HOY);
    check('K32 reintentar un borrado que ya llegó no quita lo capturado después; el borrado nuevo sí vale', x[0].length === 1 && x[0][0].k === '4.1' && x[0][0].na === '138' && x[1] === 0 && x[2] === 0, x); }

  { const x = await page.evaluate((H) => { const T = Date.parse(H + 'T08:00:00Z'), w = (l, q) => Object.assign({ fecha: H, labs: l, extra: [], source: 'winlab', wl_id: 'w', scraped_at: H + 'T10:00:00Z', client_updated_at: 0 }, q);
      const foto = { ia_keys: ['k'], ia_ts: { k: T } }, b = [w({ k: '4.0', hb: '7.0' }, foto)], mia = w({ k: '4.0' }, Object.assign({ client_updated_at: 9 }, foto)); mia.wl_id = 'x';
      const nube = [w({ k: '6.8', hb: '7.5', cr: '4.2' }, { scraped_at: H + 'T12:00:00Z' })];
      return [__une([mia], b, nube)[0], __une(nube, b, [mia])[0]]; }, HOY);
    check('K33 «eran de otra persona»: no regresan y la foto propia se queda con su hora', x.every(s => s.labs.k === '4.0' && !s.labs.hb && !s.labs.cr && (s.ia_keys || []).includes('k') && s.ia_ts && s.ia_ts.k), x); }

  { const x = await page.evaluate((H) => { const w = (l, q) => Object.assign({ fecha: H, labs: l, extra: [], source: 'winlab', wl_id: 'x', manual_keys: ['lac'], client_updated_at: 1 }, q), b = [w({ lac: '2' })];
      return __une([w({ lac: '2', micro_tipo_cultivo: 'Hemocultivo', micro_organismo: 'E. coli' }, { client_updated_at: 9 })], b, b)[0].labs; }, HOY);
    check('K34 un cultivo de Labs Masivo en un control «de otra persona» se guarda', x.micro_organismo === 'E. coli', x); }
  { const x = await page.evaluate((H) => { const s = (q) => Object.assign({ fecha: H, labs: { k: '5.9', hb: '8' }, extra: [], source: 'manual', client_updated_at: 1 }, q);
      return __une([], [s({ ia_keys: ['hb'] })], [s()], [H], [H], { [H]: { k: '5.9', hb: '8' } }).length; }, HOY);
    check('K35 fecha borrada otra vez: si sus labs son los que se borraron, no regresa', x === 0, x); }
  }
  if (PARTE === '1') {
  // ── D · Egreso con la baja colgada: lo ya archivado no se vuelve a archivar al reabrir ──
  sinRed = true; cuelga.add(id(15));
  await page.evaluate((s) => { const p = patients.find(x => x._supa_id === s); patients.splice(patients.indexOf(p), 1); outboxEnqueue({ type: 'archive', key: 'arc1', patient: p, note: {}, by: 'T' }); outboxEnqueue({ type: 'delete_patient', key: s, supa_id: s, exp: p.exp, cama: p.cama, nombre: p.nombre }); }, id(15));
  sinRed = false; page.evaluate(() => flushOutbox()).catch(() => {}); await espera(() => archivos.length > 0); await page.waitForTimeout(1500);
  const d1 = await page.evaluate(() => outboxLoad().map(x => x.type).join());
  check('D1 el archivo sale de la cola sin esperar a la baja', archivos.length === 1 && d1 === 'delete_patient', [archivos.length, d1]);

  }
  check('E1 sin errores de página', errors.length === 0, errors);
  console.log(`\nRESULT APP-COLA-HISTORIAL-${PARTE}: ${pass} passed, ${fail} failed`);
  await browser.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
