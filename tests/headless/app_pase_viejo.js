// 🫀 Un equipo con la copia vieja no regresa los signos ni los gastos del pase a otro día (21 dic 2026).
// Del 15 al 21 de diciembre 66 guardados regresaron pm_fecha a un día anterior: al recargar con algo en la cola, la copia
// vieja ENTERA del checklist se comparaba contra la nube recién bajada y todas las diferencias se subían como propias.
//   node tests/headless/app_pase_viejo.js   (ver run_all.sh). Pacientes ficticios.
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
const id = (n) => '7e000000-0000-4000-8000-0000000000' + String(n).padStart(2, '0');
const dia = (d) => { const x = new Date(Date.now() - d * 864e5); return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(x); };
const HOY = dia(0), AYER = dia(1), ANTIER = dia(2);
const N = 11;
const PTS = Array.from({ length: N }, (_, i) => ({ id: id(i + 1), cama: '3-4' + String(i + 1).padStart(2, '0'), exp: '26-73' + String(i + 1).padStart(3, '0'), nombre: 'FICTICIO ' + 'ABCDEFGHIJK'[i] + ' PRUEBA', esp: 'CG', estado: 'ESTABLE', dx: 'DX', edad: '40', ingreso: '2026-12-01', seccion: 'PISO' }));
const clon = (x) => JSON.parse(JSON.stringify(x));
const viejo = () => ({ pm_fecha: AYER, pm_fc: '111', pm_ta: '90/50', pm_temp: '38.5', pm_uresis: '400', pm_hist: [{ fecha: ANTIER, fc: '70', ta: '110/70' }],
  dispositivos: [{ id: 'd1', tipo: 'Saratoga', gasto: '200' }], cultivos: 'CULTIVO VIEJO', cirugias: [] });
const nuevo = () => ({ pm_fecha: HOY, pm_fc: '80', pm_ta: '120/80', pm_temp: '36.5', pm_uresis: '900', pm_hist: [{ fecha: ANTIER, fc: '70', ta: '110/70' }, { fecha: AYER, fc: '111', ta: '90/50', temp: '38.5', uresis: '400' }],
  dispositivos: [{ id: 'd1', tipo: 'Saratoga', gasto: '30' }], cultivos: 'CULTIVO NUEVO', cirugias: [{ id: 'c1', texto: 'LAPE' }] });
const cloud = {}; let seq = 0;
const ts = () => new Date(Date.now() + (seq++)).toISOString();
const poner = (n, ck) => { cloud[id(n)] = Object.assign(cloud[id(n)] || { patient_id: id(n), app: '', pendientes: '', lab_history: [], imagen_history: [] }, { checklist: clon(ck), updated_at: ts() }); };
for (let i = 1; i <= N; i++) poner(i, viejo());
let sinRed = false, falla500 = false, leerFalla = false;
const errors = [];
const rutas = async (pg) => {
  await pg.route('**/vendor/supabase*', r => r.abort());
  await pg.route('**/rest/v1/**', async (route) => {
    if (sinRed) return route.abort('internetdisconnected');
    const req = route.request(), url = req.url().replace(/^https?:\/\/[^/]+/, ''), m = req.method();
    let body = null; try { body = JSON.parse(req.postData() || 'null'); } catch (_) {}
    const json = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
    if (url.startsWith('/rest/v1/patients')) return json(m === 'GET' ? 200 : 201, m === 'GET' ? PTS : [{ id: PTS[0].id }]);
    if (url.startsWith('/rest/v1/notes')) {
      if (m === 'GET') { if (leerFalla && /select=checklist/.test(url)) return json(503, { message: 'x' });
        const mm = /patient_id=eq\.([^&]+)/.exec(url); return json(200, clon(mm ? [cloud[decodeURIComponent(mm[1])]].filter(Boolean) : Object.values(cloud))); }
      if (falla500) return json(500, { message: 'boom' });
      const arr = [].concat(body); arr.forEach(r => { cloud[r.patient_id] = Object.assign(cloud[r.patient_id] || {}, clon(r), { updated_at: ts() }); });
      return json(201, arr.map(r => cloud[r.patient_id]));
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
    await pg.waitForFunction((n) => typeof patients !== 'undefined' && patients.length === n && Object.keys(noteData).length >= n, N, { timeout: 30000 }); await pg.waitForTimeout(1500); return pg; };
  let pass = 0, fail = 0; const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' :: ' + JSON.stringify(x).slice(0, 700) : '')); } };
  const ck = (n) => cloud[id(n)].checklist;
  const esNuevo = (c) => c.pm_fecha === HOY && c.pm_fc === '80' && c.pm_ta === '120/80' && c.pm_uresis === '900' && c.dispositivos[0].gasto === '30' && c.cultivos === 'CULTIVO NUEVO' && c.cirugias.length === 1 && c.pm_hist.some(h => h.fecha === AYER) && c.pm_hist.some(h => h.fecha === ANTIER);
  const K = (n) => 'x';
  let page = await abrir();
  const key = async (n) => page.evaluate((s) => pid(patients.find(p => p._supa_id === s)), id(n));
  const casilla = (n, campo, val) => page.evaluate(([s, c, v]) => { const k = pid(patients.find(p => p._supa_id === s)); updatePmFieldOCasilla(k, c, v); function updatePmFieldOCasilla(k, c, v) { const nd = getNote(k); if (!nd.checklist) nd.checklist = {}; nd.checklist[c] = v; _saveNoteNow(k, nd); } }, [id(n), campo, val]);

  // V1 · sin red se marca UNA casilla en 2 camas y se cierra la app; un colega captura el pase; al abrir, solo sube la casilla.
  sinRed = true;
  await casilla(1, 'pm_peso', '70'); await casilla(2, 'dieta', 'BLANDA');
  await page.waitForTimeout(3500); await page.evaluate(() => persistBeforeExit()); 
  const enCola = await page.evaluate(() => outboxLoad().filter(x => x.type === 'note').length);
  await page.close(); poner(1, nuevo()); poner(2, nuevo()); sinRed = false;
  page = await abrir(); await page.waitForTimeout(2500); await page.evaluate(() => flushOutbox()); await page.waitForTimeout(2500);
  check('V1 app cerrada con algo en la cola: el pase, drenajes, cultivos y cirugías del colega se quedan, y sube la casilla propia', enCola === 2 && esNuevo(ck(1)) && ck(1).pm_peso === '70' && esNuevo(ck(2)) && ck(2).dieta === 'BLANDA', { enCola, a: ck(1), b: ck(2) });
  const v1b = await page.evaluate((s) => { const c = noteData[pid(patients.find(p => p._supa_id === s))].checklist; return { f: c.pm_fecha, fc: c.pm_fc, p: c.pm_peso, q: outboxLoad().length }; }, id(1));
  check('V1b en pantalla quedan los signos del colega y lo propio; cola vacía', v1b.f === HOY && v1b.fc === '80' && v1b.p === '70' && v1b.q === 0, v1b);

  // V2 · la app sigue abierta: corte de red, el colega captura, vuelve la red (carga y luego sube).
  sinRed = true; await casilla(3, 'pm_peso', '71'); await page.waitForTimeout(3500);
  poner(3, nuevo()); sinRed = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.waitForTimeout(5000);
  check('V2 vuelve la red con la app abierta', esNuevo(ck(3)) && ck(3).pm_peso === '71', ck(3));

  // V3 · la subida falla (500), llega en vivo lo del colega, se oculta la app y luego sube.
  falla500 = true; await casilla(4, 'pm_peso', '72'); await page.waitForTimeout(1500);
  poner(4, nuevo());
  await page.evaluate((row) => { _suppressRealtimeKeys.clear(); handleNoteChange({ eventType: 'UPDATE', new: row }); }, clon(cloud[id(4)]));
  const v3p = await page.evaluate((s) => { const c = noteData[pid(patients.find(p => p._supa_id === s))].checklist; return { fc: c.pm_fc, p: c.pm_peso }; }, id(4));
  await page.evaluate(() => persistBeforeExit()); falla500 = false;
  await page.evaluate(() => flushOutbox()); await page.waitForTimeout(2500);
  check('V3 subida fallida + cambio en vivo + ocultar la app', esNuevo(ck(4)) && ck(4).pm_peso === '72', ck(4));
  check('V3b en pantalla se ve lo del colega y lo propio sin subir', v3p.fc === '80' && v3p.p === '72', v3p);
  // V3c · ya subido, la nota no queda marcada como «editada aquí»: otra ronda del colega y ocultar la app no regresa nada.
  const otra = Object.assign(nuevo(), { pm_peso: '72', pm_fc: '95' }); poner(4, otra);
  await page.evaluate((row) => { _suppressRealtimeKeys.clear(); handleNoteChange({ eventType: 'UPDATE', new: row }); persistBeforeExit(); }, clon(cloud[id(4)]));
  await page.evaluate(() => flushOutbox()); await page.waitForTimeout(1500);
  const suc = await page.evaluate((s) => Array.from(_dirtyUnion(pid(patients.find(p => p._supa_id === s)))), id(4));
  check('V3c tras subir no queda marca de «editada aquí» que vuelva a subir la copia', ck(4).pm_fc === '95' && suc.length === 0, { fc: ck(4).pm_fc, suc });

  // V4 · los dos capturan signos el mismo día: aquí FC sin red, allá TA y uresis. Se quedan los tres.
  sinRed = true; await page.evaluate((s) => { updatePmField(pid(patients.find(p => p._supa_id === s)), 'pm_fc', '77'); }, id(5)); await page.waitForTimeout(3500);
  { const c = nuevo(); c.pm_fc = ''; poner(5, c); } sinRed = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.waitForTimeout(5000);
  { const c = ck(5); check('V4 los dos capturan el pase de hoy: se une', c.pm_fecha === HOY && c.pm_fc === '77' && c.pm_ta === '120/80' && c.pm_uresis === '900' && c.pm_hist.filter(h => h.fecha === AYER).length === 1 && c.dispositivos[0].gasto === '30', c); }

  // V5 · ítem de la cola de una versión ANTERIOR (sin la lista de casillas): no regresa el pase.
  await page.evaluate(([s, v]) => { const k = pid(patients.find(p => p._supa_id === s)); const d = JSON.parse(JSON.stringify(noteData[k])); d.checklist = Object.assign({}, d.checklist, v, { pm_peso: '73' });
    const q = outboxLoad(); q.push({ type: 'note', key: k, data: d, dirty: ['checklist'], who: _outboxNoteWho(k), ts: Date.now() }); outboxSave(q); }, [id(6), viejo()]);
  poner(6, nuevo()); await page.close(); page = await abrir(); await page.waitForTimeout(2500); await page.evaluate(() => flushOutbox()); await page.waitForTimeout(2500);
  { const c = ck(6); check('V5 cola de una versión anterior: signos e historial de hoy a salvo y sube lo suyo', c.pm_fecha === HOY && c.pm_fc === '80' && c.pm_uresis === '900' && c.pm_hist.some(h => h.fecha === AYER) && c.pm_peso === '73', c); }

  // V6 · ↩ Regresar el cambio de día es deliberado: sí vuelve a los de ayer; ↪ Rehacer los repone.
  await page.evaluate((s) => { updatePmField(pid(patients.find(p => p._supa_id === s)), 'pm_fc', '66'); }, id(7)); await page.waitForTimeout(1800);
  const a6 = clon(ck(7)); await page.evaluate((s) => { const k = pid(patients.find(p => p._supa_id === s)); undoLast(k); }, id(7)); await page.waitForTimeout(1800);
  const b6 = clon(ck(7)); await page.evaluate((s) => { redoLast(pid(patients.find(p => p._supa_id === s))); }, id(7)); await page.waitForTimeout(1800);
  check('V6 ↩ Regresar y ↪ Rehacer el cambio de día siguen funcionando', a6.pm_fecha === HOY && a6.pm_fc === '66' && a6.pm_hist.some(h => h.fecha === AYER) && b6.pm_fecha === AYER && b6.pm_fc === '111' && !b6.pm_hist.some(h => h.fecha === AYER) && ck(7).pm_fecha === HOY && ck(7).pm_fc === '66', { a6, b6, c6: ck(7) });

  // V7 · si no se puede leer la nube antes de subir, no se manda la copia entera: espera en la cola.
  poner(8, nuevo()); leerFalla = true; await casilla(8, 'pm_peso', '74'); await page.waitForTimeout(2500);
  const m7 = clon(ck(8)); leerFalla = false; await page.evaluate(() => flushOutbox()); await page.waitForTimeout(3000);
  check('V7 sin poder leer la nube no se sube la copia entera; al poder, sube solo lo propio', esNuevo(m7) && esNuevo(ck(8)) && ck(8).pm_peso === '74', { m7, f: ck(8) });

  // V8 · aquí se capturó ayer sin red y no subió; el colega ya va en hoy: lo de ayer entra al historial, no a hoy.
  sinRed = true; await page.evaluate((s) => { const k = pid(patients.find(p => p._supa_id === s)); const nd = getNote(k); nd.checklist.pm_dxtx = '155'; _saveNoteNow(k, nd); }, id(9)); await page.waitForTimeout(3500);
  poner(9, nuevo()); sinRed = false; await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.waitForTimeout(5000);
  { const c = ck(9), h = c.pm_hist.find(x => x.fecha === AYER) || {}; check('V8 lo capturado ayer sin red va al historial de ayer', esNuevo(c) && !c.pm_dxtx && h.dxtx === '155' && h.fc === '111', c); }

  // V10 · estancia larga (30 dic 2026): el historial guardaba solo 14 días y cada día nuevo borraba el más viejo.
  const largo = Array.from({ length: 42 }, (_, i) => ({ fecha: dia(43 - i), fc: String(60 + i), ta: '110/70' }));
  poner(10, Object.assign(viejo(), { pm_hist: largo })); poner(11, Object.assign(viejo(), { pm_hist: largo }));
  await page.close(); page = await abrir();
  await page.evaluate((s) => { updatePmField(pid(patients.find(p => p._supa_id === s)), 'pm_fc', '77'); }, id(10)); await page.waitForTimeout(2500);
  { const c = ck(10); check('V10 al empezar un día nuevo no se borra ningún día viejo', c.pm_fecha === HOY && c.pm_fc === '77' && c.pm_hist.length === 43 && c.pm_hist[0].fecha === dia(43) && c.pm_hist[0].fc === '60' && c.pm_hist[42].fecha === AYER, { n: c.pm_hist.length, primero: c.pm_hist[0] }); }
  // Lo mismo cuando el día nuevo se une con lo que un compañero ya subió.
  poner(11, Object.assign(nuevo(), { pm_hist: largo.concat([{ fecha: AYER, fc: '111' }]) }));
  await page.evaluate((s) => { updatePmField(pid(patients.find(p => p._supa_id === s)), 'pm_dxtx', '140'); }, id(11)); await page.waitForTimeout(3000);
  { const c = ck(11); check('V11 al unir con el pase de un compañero tampoco', c.pm_fc === '80' && c.pm_dxtx === '140' && c.pm_hist.length === 43 && c.pm_hist[0].fc === '60', { n: c.pm_hist.length, c }); }

  check('V9 sin errores de página', errors.length === 0, errors);
  console.log(`\nRESULT APP-PASE-VIEJO: ${pass} passed, ${fail} failed`);
  await browser.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
