// 📅 Fechas de la ficha (21 dic 2026): signos, ayuno/ATB/NPT, curación, fecha de cirugía y listas del alta por defunción.
// Datos de un día anterior se veían o se guardaban como de hoy; Regresar y Defunción no devolvían lo que había.
//   node tests/headless/app_ficha_fechas.js   (ver run_all.sh). Pacientes ficticios.
const { launch } = require('./_browser');
const BASE_URL = process.env.PL_BASE_URL || 'http://127.0.0.1:8771';
const MOCK = `(() => {
  try{ navigator.serviceWorker.register=function(){ return Promise.resolve({}); }; }catch(_){}
  const KEY='__mock_session';
  sessionStorage.setItem(KEY, JSON.stringify({ access_token:'mock-token-123', refresh_token:'r', user:{ email:'t@t.t' } }));
  localStorage.setItem('pl_user_name', 'Doctor Bravo');
  window.prompt=function(){ return null; }; window.alert=function(){}; window.confirm=function(){ return true; };
  const ses=()=>({ data:{ session: JSON.parse(sessionStorage.getItem(KEY)) }, error:null });
  const auth={ getSession: async()=>ses(), onAuthStateChange: ()=>({ data:{ subscription:{ unsubscribe(){} } } }), refreshSession: async()=>ses(), signOut: async()=>({}) };
  const chan={ on(){ return chan; }, subscribe(){ return chan; }, unsubscribe(){ return Promise.resolve('ok'); }, send(){ return Promise.resolve('ok'); } };
  window.supabase={ createClient:()=>({ auth, channel:()=>chan, removeChannel:()=>Promise.resolve('ok'), removeAllChannels:()=>Promise.resolve([]), getChannels:()=>[], realtime:{ setAuth(){} }, storage:{ from:()=>({}) } }) };
})();`;
const id = (n) => '7f000000-0000-4000-8000-0000000000' + String(n).padStart(2, '0');
const dia = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date(Date.now() - d * 864e5));
const HOY = dia(0), AYER = dia(1), punto = (f) => f.split('-').reverse().join('.'), barra = (f) => f.split('-').reverse().join('/');
const N = 18, L = 'ABCDEFGHIJKLMNOPQR';
const PTS = Array.from({ length: N }, (_, i) => ({ id: id(i + 1), cama: '3-4' + String(i + 1).padStart(2, '0'), exp: '26-91' + String(i + 1).padStart(3, '0'), nombre: 'FICTICIO ' + L[i] + ' PRUEBA', esp: 'CG', estado: 'ESTABLE', dx: 'COLECISTITIS', edad: '40', ingreso: '2026-12-01', seccion: 'PISO', adscrito: 'FICTICIO', residente: 'FICTICIO' }));
const clon = (x) => JSON.parse(JSON.stringify(x));
const cloud = {}; let seq = 0;
const ts = () => new Date(Date.now() + (seq++)).toISOString();
const poner = (n, ck) => { cloud[id(n)] = Object.assign(cloud[id(n)] || { patient_id: id(n), app: '', pendientes: '', lab_history: [], imagen_history: [] }, { checklist: clon(ck), updated_at: ts() }); };
const deAyer = (x) => Object.assign({ pm_fecha: AYER, pm_fc: '130', pm_ta: '80/40', pm_uresis: '400', pm_balance: '-900', pm_dxtx: '210', pm_hist: [], dispositivos: [], cirugias: [] }, x);
const viejoEp = () => { const o = { dispositivos: [], cirugias: [] }; ['npo', 'atb', 'npt'].forEach(x => { o[x] = false; o[x + '_inicio'] = '2026-12-01'; o[x + '_fin'] = dia(3); }); return Object.assign(o, { atb_dias: '7', npo_dias: '7', atb_nombre: 'FICTIMICINA', npt_fecha: '01/12/26 08:00', npt_pct: '50' }); };
for (let i = 1; i <= N; i++) poner(i, { dispositivos: [], cirugias: [] });
poner(1, viejoEp()); poner(2, viejoEp());
[3, 4, 5, 6].forEach(i => poner(i, deAyer()));
poner(7, { cur_necesita: true, cur_realizada: true, cur_realizada_fecha: AYER, cur_realizada_hora: '08:00', dispositivos: [], cirugias: [] });
poner(8, { cirugias: [{ id: 'c1', fecha: dia(4), procedimiento: 'LAPE' }, { id: 'c0', fecha: dia(9), procedimiento: 'APENDICECTOMIA' }], qx_fecha: dia(4), dispositivos: [] });
[15, 16].forEach(i => poner(i, deAyer()));
poner(17, { cirugias: [{ id: 'c1', fecha: dia(4), procedimiento: 'LAPE' }], qx_fecha: dia(4), dispositivos: [] });
poner(18, { npo: false, atb: false, npt: false, npo_inicio: dia(20), atb_inicio: dia(20), npt_inicio: dia(20), atb_nombre: 'FICTIMICINA', dispositivos: [], cirugias: [] });   // apagados con la versión anterior: sin _fin
poner(13, { pm_fecha: HOY, pm_fc: '88', pm_ta: '118/70', pm_hist: [], dispositivos: [], cirugias: [] });
const errors = [];
(async () => {
  const browser = await launch();
  const abrir = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, timezoneId: 'America/Mexico_City' }); const pg = await ctx.newPage();
    pg.on('pageerror', e => errors.push(String((e && e.stack) || e).slice(0, 300)));
    await pg.route('**/vendor/supabase*', r => r.abort());
    await pg.route('**/rest/v1/**', async (route) => {
      const req = route.request(), url = decodeURIComponent(req.url().replace(/^https?:\/\/[^/]+/, '')), m = req.method();
      let body = null; try { body = JSON.parse(req.postData() || 'null'); } catch (_) {}
      const json = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
      if (url.startsWith('/rest/v1/patients')) return json(m === 'GET' ? 200 : 201, m === 'GET' ? PTS : [{ id: PTS[0].id }]);
      if (url.startsWith('/rest/v1/notes')) {
        if (m === 'GET') { const mm = /patient_id=eq\.([^&]+)/.exec(url); return json(200, clon(mm ? [cloud[mm[1]]].filter(Boolean) : Object.values(cloud))); }
        const arr = [].concat(body).filter(r => r && r.patient_id); arr.forEach(r => { cloud[r.patient_id] = Object.assign(cloud[r.patient_id] || {}, clon(r), { updated_at: ts() }); });
        return json(201, arr.map(r => cloud[r.patient_id]));
      }
      return json(200, []);
    });
    await pg.addInitScript(MOCK);
    await pg.goto(BASE_URL + '/index.html', { waitUntil: 'load', timeout: 90000 });
    await pg.waitForFunction((n) => typeof patients !== 'undefined' && patients.length === n && Object.keys(noteData).length >= n, N, { timeout: 40000 }); await pg.waitForTimeout(1200); return pg;
  };
  let pass = 0, fail = 0; const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' :: ' + JSON.stringify(x).slice(0, 900) : '')); } };
  // Cada bloque por separado: si uno truena, los demás se revisan igual.
  const bloque = async (n, fn) => { try { await fn(); } catch (e) { check(n + ' (el bloque termina)', false, String((e && e.message) || e)); } };
  const ck = (n) => cloud[id(n)].checklist;
  const espera = async (fn) => { for (let i = 0; i < 60; i++) { try { if (fn()) return true; } catch (_) {} await page.waitForTimeout(200); } return false; };
  let page = await abrir();
  const K = {}; for (let i = 1; i <= N; i++) K[i] = await page.evaluate((s) => pid(patients.find(p => p._supa_id === s)), id(i));
  const mem = (n) => page.evaluate((k) => JSON.parse(JSON.stringify(noteData[k].checklist)), K[n]);
  const tarjeta = (n) => page.evaluate((k) => { window.__focusPid = k; renderView(); }, K[n]);
  const abreNota = (n) => page.evaluate((k) => openNotaEvo(k), K[n]);
  const cierraNota = () => page.evaluate(() => closeNotaEvo());
  const ventana = () => page.evaluate(() => { const v = (i) => { const e = document.getElementById(i); return e ? e.value : null; }, a = document.getElementById('plne-pmfecha'); return { fc: v('plne-fc'), fr: v('plne-fr'), ta: v('plne-ta'), ur: v('plne-uresis'), aviso: a && a.style.display !== 'none' ? a.textContent : '' }; });
  const enVivo = (n) => page.evaluate((row) => { _suppressRealtimeKeys.clear(); handleNoteChange({ eventType: 'UPDATE', new: row }); }, clon(cloud[id(n)]));
  const texto = (n) => page.evaluate((k) => _plneBuild(patients.find(p => pid(p) === k), getNote(k)), K[n]);
  const colega = () => ({ pm_fecha: HOY, pm_fc: '85', pm_ta: '120/80', pm_uresis: '1500', pm_balance: '', pm_dxtx: '', pm_hist: [{ fecha: AYER, fc: '130', ta: '80/40', uresis: '400', balance: '-900', dxtx: '210' }], dispositivos: [], cirugias: [] });

  // ── Ayuno, antibiótico y NPT que se vuelven a encender otro día ──
  await bloque('F1', async () => {
    const r = await page.evaluate((k) => ['npo', 'atb', 'npt'].map(x => { toggleChecklist(k, x); const a = Object.assign({}, noteData[k].checklist), da = _ckDia(a, x); undoLast(k); const b = Object.assign({}, noteData[k].checklist); return { x, on: a[x], da, off: b[x], ini: b[x + '_inicio'], fin: b[x + '_fin'], db: _ckDia(b, x) }; }), K[1]);
    check('F1 Regresar después de encender ayuno/ATB/NPT los deja apagados con sus fechas de antes', r.every(z => z.on === true && z.da === '' && z.off === false && z.ini === '2026-12-01' && z.fin === dia(3)), r);
    await page.waitForTimeout(2500); const c = ck(1);
    check('F1b en la nube quedan apagados y con el episodio anterior', !c.npo && !c.atb && !c.npt && c.npo_inicio === '2026-12-01' && c.atb_dias === '7', c);
    const h = await page.evaluate((k) => { redoLast(k); const c = noteData[k].checklist; const o = { on: c.npt, d: _ckDia(c, 'npt') }; undoLast(k); o.off = noteData[k].checklist.npt; return o; }, K[1]);
    check('F1c Rehacer lo enciende con los días en cero y Regresar lo vuelve a apagar', h.on === true && h.d === '' && h.off === false, h);
  });
  await bloque('F2', async () => {
    await tarjeta(2);
    await page.evaluate((k) => ['npo', 'atb', 'npt'].forEach(x => toggleChecklist(k, x)), K[2]);
    const t = await texto(2); const fila = await page.evaluate(() => document.querySelectorAll('.ck-dian').length);
    check('F2 encender otro día no sigue la cuenta del episodio anterior (tarjeta y nota)', /AYUNO/.test(t) && /FICTIMICINA/.test(t) && !/(AYUNO|FICTIMICINA|PARENTERAL[^.]*) \(DÍA/.test(t) && fila === 0, { t: t.slice(-700), fila });
    check('F2b NPT sin fecha de inicio: «DESDE EL [FECHA DE INICIO]», no la hora en que se cambió el porcentaje', /NUTRICIÓN PARENTERAL AL 50 % DESDE EL \[FECHA DE INICIO\]/.test(t), t.slice(-700));
    await espera(() => ck(2).npt === true && !ck(2).npt_inicio);
    { const c = ck(2); check('F2c la nube recibe los días y fechas en cero', c.npo === true && c.atb === true && c.npt === true && !c.npo_inicio && !c.atb_inicio && !c.npt_inicio && !c.npo_dias && !c.atb_dias && !c.npt_fecha, c); }
    const r = await page.evaluate(([k, f]) => ['npo', 'atb', 'npt'].map(x => { setInicioTx(k, x, f); toggleChecklist(k, x); const off = noteData[k].checklist[x]; toggleChecklist(k, x); const c = noteData[k].checklist; return { off, on: c[x], d: _ckDia(c, x) }; }), [K[2], dia(4)]);
    check('F2d apagar y encender el mismo día conserva la cuenta', r.every(z => z.off === false && z.on === true && z.d === '5'), r);
    const t3 = await page.evaluate((k) => { toggleChecklist(k, 'npt'); updateNptField(k, 'npt_pct', '70'); return { f: noteData[k].checklist.npt_fecha, t: _plneBuild(patients.find(p => pid(p) === k), getNote(k)) }; }, K[9]);
    check('F2f al cambiar el porcentaje la nota no toma esa hora como inicio de la NPT', !!t3.f && /PARENTERAL AL 70 % DESDE EL \[FECHA DE INICIO\]/.test(t3.t), { f: t3.f, t: t3.t.slice(-400) });
    const t2 = await texto(2); check('F2e con fecha de inicio la nota dice el día', /AYUNO \(DÍA 5\)/.test(t2) && /50 % \(DÍA 5\)/.test(t2) && !/FECHA DE INICIO/.test(t2), t2.slice(-600));
  });

  await bloque('F2g', async () => {
    await tarjeta(18); const e = K[18].replace(/[^a-zA-Z0-9]/g, '_'), r = [];
    for (const x of ['npo', 'atb', 'npt']) {
      const lee = () => page.evaluate(([k, x]) => { const c = noteData[k].checklist; return { on: c[x], ini: c[x + '_inicio'], d: _ckDia(c, x) }; }, [K[18], x]), toca = () => page.click('#ck-' + e + '-' + x);
      await toca(); const a = await lee(); await page.evaluate((k) => undoLast(k), K[18]); const u = await lee(); await toca();
      const f = page.locator('#card-' + K[18] + ' [data-testid="inicio-' + x + '"]').first(); await f.fill(dia(2)); await f.dispatchEvent('change'); await toca(); await toca(); r.push({ x, a, u, b: await lee() });
    }
    check('F2g apagado con la versión anterior (sin fecha de fin): al encender no sigue la cuenta vieja; Regresar la devuelve', r.every(z => z.a.on === true && z.a.d === '' && z.u.on === false && z.u.ini === dia(20)), r);
    check('F2h la fecha de inicio escrita ahí se queda aunque se apague y encienda el mismo día', r.every(z => z.b.on === true && z.b.ini === dia(2) && z.b.d === '3') && await espera(() => ['npo', 'atb', 'npt'].every(x => ck(18)[x] === true && ck(18)[x + '_inicio'] === dia(2))), { r, n: ck(18) });
  });

  // ── Signos de ayer: aviso con fecha, historial y lo que captura un compañero ──
  await bloque('F3', async () => {
    await abreNota(3); const w = await ventana(); const t = await texto(3);
    check('F3 la ventana de la nota avisa de qué día son los signos', w.fc === '130' && w.aviso.indexOf(barra(AYER)) >= 0, w);
    check('F3b la nota generada pone la fecha a signos, uresis y balance de otro día', t.indexOf('SIGNOS VITALES DEL ' + punto(AYER)) >= 0 && new RegExp('URESIS CUANTIFICADA DE 400 ML[^.]*\\(DEL ' + punto(AYER).replace(/\./g, '\\.')).test(t) && t.indexOf('BALANCE HÍDRICO -900 (DEL ' + punto(AYER)) >= 0, t.slice(0, 1500));
    const g = await page.evaluate((k) => { const p = patients.find(x => pid(x) === k); return { r: buildEntregaResumen(p, getNote(k)).gastos, d: fmtDateChip(getNote(k).checklist.pm_fecha) }; }, K[3]);
    check('F3c la Entrega dice de qué día son uresis y balance', g.r.filter(x => /Uresis|Balance/.test(x) && x.indexOf('(del ' + g.d + ')') >= 0).length === 2, g);
    await cierraNota(); await page.waitForTimeout(1500); const m = await mem(3);
    check('F3d abrir y cerrar sin tocar los signos no los mueve de día', m.pm_fecha === AYER && m.pm_fc === '130' && m.pm_hist.length === 0 && ck(3).pm_fecha === AYER, m);
    await abreNota(3); await page.fill('#plne-fr', '18'); await page.waitForTimeout(1500); const w2 = await ventana();
    check('F4 al escribir hoy, los de ayer salen de la ventana y se quita el aviso', w2.fr === '18' && w2.fc === '' && w2.ta === '' && w2.ur === '' && w2.aviso === '', w2);
    await cierraNota(); await espera(() => ck(3).pm_fecha === HOY);
    { const c = ck(3), h = (c.pm_hist || []).find(x => x.fecha === AYER) || {}; check('F4b la nube recibe FR de hoy y TODO lo de ayer en el historial de ayer', c.pm_fecha === HOY && c.pm_fr === '18' && !c.pm_fc && !c.pm_ta && !c.pm_dxtx && !c.pm_balance && h.fc === '130' && h.ta === '80/40' && h.uresis === '400' && h.dxtx === '210' && h.balance === '-900' && !h.fr, c); }
    const g2 = await page.evaluate((k) => buildEntregaResumen(patients.find(x => pid(x) === k), getNote(k)).gastos, K[3]);
    check('F4c la Entrega ya no da la uresis de ayer', !g2.some(x => /Uresis|Balance/.test(x)), g2);
    await page.evaluate((k) => undoLast(k), K[3]); const u = await mem(3);
    check('F4d Regresar devuelve los signos de ayer con su fecha', u.pm_fecha === AYER && u.pm_fc === '130' && u.pm_ta === '80/40' && !u.pm_fr && u.pm_hist.length === 0, u);
  });
  await bloque('F5', async () => {
    await abreNota(4); poner(4, colega()); await enVivo(4); const a = await ventana();
    check('F5 llega en vivo lo de un compañero con la ventana abierta: se ven los de hoy, sin aviso', a.fc === '85' && a.ta === '120/80' && a.ur === '1500' && a.aviso === '', a);
    await page.fill('#plne-fr', '18'); await page.waitForTimeout(1500); const b = await ventana();
    check('F5b al escribir solo FR la ventana no enseña los de ayer', b.fc === '85' && b.ta === '120/80' && b.fr === '18', b);
    await page.fill('#plne-ta', '118/76'); await cierraNota(); await espera(() => ck(4).pm_ta === '118/76');
    { const c = ck(4); check('F5c en la nube quedan los del compañero y lo escrito aquí', c.pm_fecha === HOY && c.pm_fc === '85' && c.pm_uresis === '1500' && c.pm_fr === '18' && c.pm_ta === '118/76' && c.pm_hist.filter(h => h.fecha === AYER).length === 1 && c.pm_hist[0].fc === '130', c); }
  });
  await bloque('F6', async () => {
    // Lo del compañero entra a media escritura: lo tecleado aquí no se pierde.
    await abreNota(5); await page.fill('#plne-fr', '22'); poner(5, colega()); await enVivo(5); const a = await ventana();
    await page.waitForTimeout(1500); await cierraNota(); await espera(() => ck(5).pm_fr === '22'); const c = ck(5);
    check('F6 cambio en vivo a media escritura: se queda lo tecleado y lo del compañero', a.fr === '22' && a.fc === '85' && c.pm_fecha === HOY && c.pm_fr === '22' && c.pm_fc === '85' && c.pm_ta === '120/80', { a, c });
  });
  await bloque('F7', async () => {
    // El compañero borró un dato de hoy: la ventana lo quita y no lo vuelve a subir.
    poner(6, colega()); await enVivo(6); await abreNota(6); const c2 = colega(); c2.pm_fc = ''; poner(6, c2); await enVivo(6);
    await page.fill('#plne-s', 'NIEGA DOLOR'); await cierraNota(); await espera(() => ck(6).nota_s === 'NIEGA DOLOR'); const c = ck(6);
    check('F7 escribir otra caja de la nota no regresa un signo que el compañero quitó', c.nota_s === 'NIEGA DOLOR' && c.pm_fc === '' && c.pm_ta === '120/80' && c.pm_fecha === HOY, c);
  });

  await bloque('F7b', async () => {
    // Vuelve la red con la ventana abierta: la recarga completa también pone al día las cajas de signos.
    await abreNota(15); await page.fill('#plne-s', 'TEXTO A MEDIAS'); await espera(() => ck(15).nota_s === 'TEXTO A MEDIAS'); await page.waitForTimeout(800); poner(15, Object.assign(colega(), { nota_s: 'TEXTO A MEDIAS' })); await page.evaluate(() => window.dispatchEvent(new Event('online')));
    for (let i = 0; i < 60 && (await ventana()).fc !== '85'; i++) await page.waitForTimeout(200);
    const a = await ventana(), s = await page.inputValue('#plne-s');
    check('F7b tras recargar con la ventana abierta se ven los signos de hoy del compañero, sin aviso, y lo escrito sigue', a.fc === '85' && a.ta === '120/80' && a.aviso === '' && s === 'TEXTO A MEDIAS', { a, s });
    await page.fill('#plne-fr', '20'); await cierraNota(); await espera(() => ck(15).pm_fr === '20'); const c = ck(15);
    check('F7c y al guardar no se pierden', c.pm_fecha === HOY && c.pm_fc === '85' && c.pm_ta === '120/80' && c.pm_fr === '20' && c.nota_s === 'TEXTO A MEDIAS', c);
  });
  await bloque('F7d', async () => {
    // La tarjeta de atrás se repinta al cerrar la ventana; lo que se acababa de escribir en ella no se pierde.
    await tarjeta(16); const T = '#card-' + K[16] + ' ', caja = (f) => page.evaluate(([k, f]) => { const c = document.getElementById('card-' + k), e = c.querySelector('.pm-input[data-field="' + f + '"]'); return e ? e.value : null; }, [K[16], f]);
    await page.locator(T + 'textarea[data-field="app"]').first().click(); await page.keyboard.type('APP RECIEN ESCRITO');
    await abreNota(16); await page.fill('#plne-fr', '18'); await page.click('.plne-x');
    const a = { fr: await caja('pm_fr'), fc: await caja('pm_fc'), ta: await caja('pm_ta'), chip: await page.locator(T + '.pm-date').first().textContent(), app: await page.locator(T + 'textarea[data-field="app"]').first().inputValue() };
    check('F7d al cerrar la nota la tarjeta enseña los signos de hoy, no los de ayer como de hoy', a.fr === '18' && a.fc === '' && a.ta === '' && /hoy/i.test(a.chip), a);
    await espera(() => cloud[id(16)].app === 'APP RECIEN ESCRITO' && ck(16).pm_fr === '18');
    check('F7e y el texto recién escrito en la tarjeta sigue ahí y sube', a.app === 'APP RECIEN ESCRITO' && cloud[id(16)].app === 'APP RECIEN ESCRITO', { a, n: cloud[id(16)].app });
  });

  // ── Curación ──
  await bloque('F8', async () => {
    await tarjeta(7);
    const lee = () => page.evaluate((k) => { const ek = k.replace(/[^a-zA-Z0-9]/g, '_'), e = document.getElementById('ck-' + ek + '-cur_realizada'); return { on: !!e && e.classList.contains('ck-on'), txt: e ? e.textContent.trim() : '' }; }, K[7]);
    const a = await lee(); await page.click('#ck-' + K[7].replace(/[^a-zA-Z0-9]/g, '_') + '-cur_realizada'); const b = await lee(), m = await mem(7);
    check('F8 «Curación realizada» de ayer no cuenta hoy', !a.on && !/08:00/.test(a.txt), a);
    check('F8b un toque la marca hoy con la hora nueva (no la apaga)', b.on && m.cur_realizada === true && m.cur_realizada_fecha === HOY && m.cur_realizada_hora !== '08:00', { b, m });
    await espera(() => ck(7).cur_realizada_fecha === HOY); check('F8c la fecha llega a la nube', ck(7).cur_realizada === true && ck(7).cur_realizada_fecha === HOY, ck(7));
    await page.click('#ck-' + K[7].replace(/[^a-zA-Z0-9]/g, '_') + '-cur_realizada'); const c = await lee(), m2 = await mem(7);
    check('F8d otro toque el mismo día la quita', !c.on && !m2.cur_realizada && !m2.cur_realizada_fecha && !m2.cur_realizada_hora, { c, m2 });
  });

  // ── Fecha de cirugía ──
  await bloque('F9', async () => {
    const qx = (n, v, si) => page.evaluate(([k, v, si]) => { const p0 = window.prompt, c0 = window.confirm; let preg = 0, sug = ''; window.prompt = (t, d) => { sug = d; return v; }; window.confirm = () => { preg++; return si; }; setQxFecha(k); window.prompt = p0; window.confirm = c0; const c = noteData[k].checklist; return { preg, sug, cx: JSON.parse(JSON.stringify(c.cirugias || [])), qx: c.qx_fecha || '', pop: popDays(noteData[k]) }; }, [K[n], v, si]);
    const a = await qx(8, dia(1), false);
    check('F9 corregir la fecha pregunta; si se cancela no cambia nada', a.preg === 1 && a.sug === dia(4) && a.cx.length === 2 && a.cx[0].fecha === dia(4) && a.qx === dia(4) && a.pop === 4, a);
    const b = await qx(8, dia(2), true); await espera(() => ck(8).qx_fecha === dia(2));
    check('F9b al aceptar se corrige solo la más reciente y sube', b.cx[0].fecha === dia(2) && b.cx[1].fecha === dia(9) && b.pop === 2 && ck(8).qx_fecha === dia(2) && ck(8).cirugias[0].fecha === dia(2), { b, n: ck(8) });
    await page.evaluate((k) => undoLast(k), K[8]); const u = await mem(8);
    check('F9c Regresar devuelve la fecha anterior', u.cirugias.length === 2 && u.cirugias[0].fecha === dia(4) && u.qx_fecha === dia(4), u);
    const c = await qx(9, dia(3), true); await espera(() => (ck(9).cirugias || []).length === 1);
    check('F9d sin cirugías se crea la entrada, sin preguntar', c.preg === 0 && c.cx.length === 1 && c.cx[0].fecha === dia(3) && c.qx === dia(3) && c.pop === 3 && ck(9).qx_fecha === dia(3), c);
    const d = await qx(9, '', true); check('F9e vacío quita la fecha y el día POP', d.preg === 1 && d.cx[0].fecha === '' && d.qx === '' && d.pop === null, d);
  });

  await bloque('F9f', async () => {
    const pide = (v) => page.evaluate(([k, v]) => { const p0 = window.prompt; window.prompt = () => v; setQxFecha(k); window.prompt = p0; }, [K[17], v]);
    await pide(dia(3)); await espera(() => ck(17).cirugias[0].fecha === dia(3)); await page.waitForTimeout(500);
    poner(17, Object.assign({}, ck(17), { cirugias: ck(17).cirugias.concat([{ id: 'c9', fecha: HOY, procedimiento: 'REINTERVENCION' }]), qx_fecha: HOY })); await enVivo(17);
    await page.evaluate((k) => undoLast(k), K[17]); await espera(() => (ck(17).cirugias.find(c => c.id === 'c1') || {}).fecha === dia(4)); await page.waitForTimeout(800);
    const c = ck(17).cirugias, m = (await mem(17)).cirugias, ok = (l) => l.length === 2 && l.some(x => x.id === 'c1' && x.fecha === dia(4)) && l.some(x => x.id === 'c9' && x.fecha === HOY);
    check('F9f Regresar la fecha de cirugía no quita la que un compañero agregó después (aquí y en la nube); el POP sale de esa', ok(c) && ok(m) && await page.evaluate((k) => popDays(noteData[k]), K[17]) === 0, { c, m });
  });

  // ── Nota de alta por defunción ──
  await bloque('F10', async () => {
    const listas = () => page.evaluate(() => { const v = (f) => document.getElementById('alta-f-' + f).value; const w = document.getElementById('alta-aviso-def'); return { p: v('pendientes'), m: v('meds'), r: v('recomendaciones'), mot: v('motivo'), ev: v('evolucion'), av: w ? w.textContent : '' }; });
    const abre = (n) => page.evaluate((k) => openAltaDoc(k), K[n]), cierra = () => page.evaluate(() => altaDocCerrar()), mot = (m) => page.selectOption('#alta-f-motivo', m);
    const llenas = (x) => !!(x.p && x.m && x.r), vacias = (x) => !x.p && !x.m && !x.r, igual = (x, y) => x.p === y.p && x.m === y.m && x.r === y.r;
    await abre(10); const a = await listas(); await mot('DEFUNCIÓN'); const b = await listas(); await mot('MEJORÍA'); const c = await listas();
    check('F10 Defunción vacía citas, medicinas y recomendaciones; si se corrige, vuelven', llenas(a) && vacias(b) && igual(a, c), { a, b, c });
    await mot('DEFUNCIÓN'); await cierra(); await espera(() => ck(10).alta_borrador && ck(10).alta_borrador.motivo === 'DEFUNCIÓN');
    { const x = ck(10).alta_borrador || {}; check('F10b el borrador de defunción sube con las listas vacías', x.motivo === 'DEFUNCIÓN' && !(x.meds || []).length && !(x.pendientes || []).length && !(x.recomendaciones || []).length, x); }
    // Reabre y guarda otra caja antes de corregir el motivo.
    await abre(10); const d = await listas(); await page.fill('#alta-f-pronostico', 'MALO'); await cierra(); await abre(10); await mot('MEJORÍA'); const e = await listas();
    check('F10c cerrar, reabrir y corregir el motivo: vuelven las tres listas', d.mot === 'DEFUNCIÓN' && vacias(d) && igual(a, e), { d, e });
    await cierra(); await abre(10); const f = await listas(); await cierra(); check('F10d y se quedan al reabrir otra vez', f.mot === 'MEJORÍA' && igual(a, f), f);
    await espera(() => ck(10).alta_borrador.motivo === 'MEJORÍA');
    // Lo escrito a mano no se vacía ni se tapa.
    await abre(11); await page.fill('#alta-f-meds', 'FICTIMICINA 1 TAB'); await mot('DEFUNCIÓN'); const g = await listas(); await cierra(); await abre(11); const h = await listas(); await mot('ALTA VOLUNTARIA'); const i = await listas(); await cierra();
    check('F11 lo editado a mano se queda (con aviso) y no se tapa al corregir', g.m === 'FICTIMICINA 1 TAB' && !g.p && !g.r && /Medicamentos/.test(g.av) && h.m === g.m && /Medicamentos/.test(h.av) && i.m === g.m && i.p === a.p && i.r === a.r && !i.av, { g, h, i });
    // Lista que la persona ya había dejado vacía: no la llena la app.
    await abre(12); await page.fill('#alta-f-meds', ''); await mot('DEFUNCIÓN'); await cierra(); await abre(12); await mot('MEJORÍA'); const j = await listas(); await cierra();
    check('F11b una lista que ya estaba vacía a mano no se rellena', j.m === '' && !!j.p && !!j.r, j);
    // Otro equipo abre el borrador de defunción y lo corrige.
    await abre(14); await mot('DEFUNCIÓN'); await cierra(); await espera(() => (ck(14).alta_borrador || {}).motivo === 'DEFUNCIÓN');
    const p1 = page; page = await abrir(); await abre(14); const q = await listas(); await mot('MEJORÍA'); const r = await listas(); await cierra(); await page.context().close(); page = p1;
    check('F12 otro equipo corrige la defunción: también vuelven las listas', q.mot === 'DEFUNCIÓN' && vacias(q) && llenas(r) && /MEJORÍA/.test(r.ev), { q, r });
  });

  // ── La ventana se queda abierta y cambia el día ── (al final: mueve el reloj de la página)
  await bloque('F13', async () => {
    await abreNota(13); const a = await ventana(); await page.clock.setSystemTime(new Date(Date.now() + 864e5));
    await page.fill('#plne-fr', '19'); await page.waitForTimeout(1200); const b = await ventana(), m = await mem(13), h = (m.pm_hist || []).find(x => x.fecha === HOY) || {};
    check('F13 ventana abierta desde ayer: al escribir, los signos pasan a su día y FR queda en el nuevo', a.aviso === '' && a.fc === '88' && b.fc === '' && b.ta === '' && m.pm_fecha === dia(-1) && m.pm_fr === '19' && !m.pm_fc && h.fc === '88' && h.ta === '118/70' && !h.fr, { a, b, m });
    await cierraNota();
  });

  check('F14 sin errores de página', errors.length === 0, errors);
  console.log(`\nRESULT APP-FICHA-FECHAS: ${pass} passed, ${fail} failed`);
  await browser.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
