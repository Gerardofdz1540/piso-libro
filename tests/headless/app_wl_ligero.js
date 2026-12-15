// Labs del robot que llegan con la app YA ABIERTA y el canal en vivo caído (14 dic 2026, cama 155: la BH validada a
// las 13:31 nunca apareció en los equipos abiertos y se capturó a mano). La tarjeta lee labHistory; antes solo el aviso
// en vivo (o abrir la app de cero) pasaba las filas nuevas de winlab_labs ahí. Ahora:
//   W1  la recarga completa (_recargaCompleta: al volver a la app, cada 30 min, al reconectar) aplica el sync del robot;
//   W2  el refresco ligero (cada 5 min con la app en pantalla) baja solo lo que cambió y lo aplica a esos pacientes;
//   W3  sin cambios no se toca nada (no se sube ninguna nota);
//   W4  una fila de OTRA fecha que cambia (cultivo en la fila de ayer) también se detecta;
//   W5  el reloj de 5 min dispara el refresco ligero solo (sin canal en vivo, sin llamarlo a mano).
// Datos inventados.
const { launch } = require('./_browser');
const BASE_URL = process.env.PL_BASE_URL || 'http://127.0.0.1:8771';
const fs = require('fs'); const path = require('path');
const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture_ego_bh.json'), 'utf8'));
const MOCK = `(() => {
  try{ navigator.serviceWorker.register=function(){ return Promise.resolve({}); }; }catch(_){}
  const KEY='__mock_session'; const listeners=[];
  sessionStorage.setItem(KEY, JSON.stringify({ access_token:'mock-token-123', refresh_token:'r', user:{ email:'t@t.t' } }));
  window.prompt=function(){ return 'Tester'; }; window.alert=function(){}; window.confirm=function(){ return true; };
  const auth={
    getSession: async()=>({ data:{ session: JSON.parse(sessionStorage.getItem(KEY)) }, error:null }),
    onAuthStateChange: (cb)=>{ listeners.push(cb); return { data:{ subscription:{ unsubscribe(){} } } }; },
    refreshSession: async()=>({ data:{ session:null }, error:{ message:'no' } }),
    signInWithPassword: async()=>({ data:{}, error:{ message:'n/a' } }),
    signOut: async()=>({ error:null }),
  };
  // Canal en vivo que NUNCA entrega nada (como en el iPad con el canal caído).
  const chan={ on(){ return chan; }, subscribe(){ return chan; }, unsubscribe(){ return Promise.resolve('ok'); }, send(){ return Promise.resolve('ok'); } };
  window.supabase={ createClient:()=>({ auth, channel:()=>chan, removeChannel:()=>Promise.resolve('ok'), removeAllChannels:()=>Promise.resolve([]), getChannels:()=>[], storage:{ from:()=>({}) } }) };
})();`;
const DAY = 86400e3;
const pad = (n) => String(n).padStart(2, '0');
const dmy = (t) => { const d = new Date(t); return `${pad(d.getDate())}/${pad(d.getMonth()+1)}/${d.getFullYear()}`; };
const iso = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; };
const NOW = Date.now();
const TODAY = iso(NOW), AYER = iso(NOW - DAY);
const NAME = 'RUIZ SOTO MATEO ANDRES', EXP = '24-99901';
const NAME2 = 'LOPEZ VEGA ANA SOFIA', EXP2 = '24-99902';
// Reporte de BH del fixture con la Hb indicada; sin la Hb (solo PCT) para la validación temprana.
const repBH = (t, hb, hora) => ({ __cells: ['', '', '', `${dmy(t)} 06:10`, `${dmy(t)} ${hora}`, '', ''], __hasLink: true,
  valores: FIX.valores.map(v => v.estudio === 'HEMOGLOBINA' ? { ...v, valor: hb } : v) });
const repNa = (t, na, hora, toma) => ({ __cells: ['', '', '', `${dmy(t)} ${toma || '06:10'}`, `${dmy(t)} ${hora}`, '', ''], __hasLink: true,
  valores: [{ estudio: 'SODIO', valor: na, unidades: 'mmol/L', referencia: '135 - 145' }] });
let idSeq = 1;
const mkRow = (exp, nombre, fecha, reportes, scrapedAt) => ({ id: idSeq++, exp, paciente: nombre, fecha, scraped_at: scrapedAt, updated_at: scrapedAt, data: { headers: [], reportes } });

(async()=>{
  const browser=await launch(); const page=await browser.newPage();
  const errors=[]; page.on('pageerror',e=>errors.push(String((e&&e.stack)||e).slice(0,300)));
  const calls=[];
  const notes = {
    a1: { patient_id:'a1', app:'', pa:'', drenajes:'', qx:'', manejo:'', sangrado:'', sv:'', balance:'', pendientes:'', checklist:{}, imagen_history:[], lab_history: [] },
    a2: { patient_id:'a2', app:'', pa:'', drenajes:'', qx:'', manejo:'', sangrado:'', sv:'', balance:'', pendientes:'', checklist:{}, imagen_history:[], lab_history: [] },
  };
  const corrida1 = new Date(NOW - 5 * 3600e3).toISOString();   // la corrida de la mañana: solo el sodio de hoy
  const wl = {
    [EXP + TODAY]: mkRow(EXP, NAME, TODAY, [repNa(NOW, '139', '09:49')], corrida1),
    [EXP2 + AYER]: mkRow(EXP2, NAME2, AYER, [repNa(NOW - DAY, '141', '10:00')], new Date(NOW - 20 * 3600e3).toISOString()),
    [EXP2 + TODAY]: mkRow(EXP2, NAME2, TODAY, [repNa(NOW, '140', '09:00')], corrida1),
  };
  // upsert del robot: misma fila (exp+fecha, mismo id), otra corrida → otro scraped_at/updated_at
  const upsert = (exp, nombre, fecha, reportes, when) => { const k = exp + fecha; const old = wl[k]; const r = mkRow(exp, nombre, fecha, reportes, when); if (old) r.id = old.id; r.updated_at = new Date().toISOString(); wl[k] = r; };   // updated_at: el disparador de la base pone now()
  await page.route('**/vendor/supabase*', r=>r.abort());
  await page.route('**/rest/v1/**', async (route) => {
    const req=route.request(); const url=decodeURIComponent(req.url().replace(/^https?:\/\/[^/]+/,'')); const m=req.method();
    let body=null; try { body=JSON.parse(req.postData()||'null'); } catch(_) {}
    calls.push({ m, url, body, t: Date.now() });
    const json=(status, obj)=>route.fulfill({ status, contentType:'application/json', body: JSON.stringify(obj) });
    if (url.startsWith('/rest/v1/patients')) {
      if (m==='GET') return json(200, [
        { id:'a1', cama:'3-155', exp:EXP, nombre:NAME, esp:'CG', edad:'60', ingreso: iso(NOW - 3 * DAY) },
        { id:'a2', cama:'3-161', exp:EXP2, nombre:NAME2, esp:'CG', edad:'45', ingreso: iso(NOW - 3 * DAY) } ]);
      return json(200, [{ id:'a1' }]);
    }
    if (url.startsWith('/rest/v1/winlab_labs')) {
      const sel = (url.match(/select=([^&]+)/) || [])[1] || '';
      const ids = (url.match(/id=in\.\(([^)]*)\)/) || [])[1];
      let out = Object.values(wl);
      if (ids) { const set = ids.split(',').map(String); out = out.filter(r => set.includes(String(r.id))); }
      const gte = (url.match(/scraped_at=gte\.([^&]+)/) || [])[1];
      if (gte) out = out.filter(r => r.scraped_at >= gte);
      const cols = sel ? sel.split(',') : null;
      return json(200, out.map(r => { if (!cols) return r; const o = {}; cols.forEach(c => { if (c in r) o[c] = JSON.parse(JSON.stringify(r[c])); }); return o; }));
    }
    if (url.startsWith('/rest/v1/notes')) {
      if (m==='GET') return json(200, Object.values(notes).map(n => JSON.parse(JSON.stringify(n))));
      if (m==='POST') { const rows = Array.isArray(body) ? body : [body]; rows.forEach(r => { if (r && notes[r.patient_id]) Object.assign(notes[r.patient_id], r); }); return json(201, rows); }
    }
    return json(200, []);
  });
  await page.addInitScript(MOCK);
  let pass=0, fail=0; const check=(n,c,x)=>{ if(c){pass++;console.log('PASS '+n);} else {fail++;console.log('FAIL '+n+(x?' :: '+x:''));} };
  await page.goto(BASE_URL + '/index.html',{waitUntil:'load',timeout:90000});
  await page.waitForFunction(() => typeof patients !== 'undefined' && patients.length === 2 && typeof _winlabLoadedOnce !== 'undefined' && _winlabLoadedOnce, null, { timeout: 60000 });
  await page.waitForTimeout(5000);
  check('init: sin errores no capturados', errors.length===0, errors.join(' | '));
  const labsHoy = (idx) => page.evaluate(([i, T]) => { const k = pid(patients[i]); const s = (noteData[k].labHistory || []).find(x => x.fecha === T); return s ? Object.assign({}, s.labs) : null; }, [idx, TODAY]);
  const cardTxt = (idx) => page.evaluate((i) => { const k = pid(patients[i]); const c = document.getElementById('card-' + k); return c ? c.textContent : ''; }, idx);
  const w0 = await labsHoy(0);
  check('W0 arranque: la tarjeta tiene el sodio de la mañana y aún no la Hb', w0 && w0.na === '139' && !w0.hb, JSON.stringify(w0));
  const toasts = [];
  await page.exposeFunction('__toast', (t) => toasts.push(t));
  await page.evaluate(() => { const o = _showRTToast; window._showRTToast = _showRTToast = function (m) { try { window.__toast(String(m)); } catch (_) {} return o.apply(this, arguments); }; });

  // ── W2: la corrida de las 15:00 trae la BH (validada 13:31) a la MISMA fila de hoy. El canal en vivo no avisa.
  upsert(EXP, NAME, TODAY, [repNa(NOW, '139', '09:49'), repBH(NOW, '8.20', '13:31')], new Date(NOW - 3600e3).toISOString());
  const posts0 = calls.filter(c => c.m === 'POST' && c.url.startsWith('/rest/v1/notes')).length;
  const w2 = await page.evaluate(() => _winlabRefrescoLigero('test'));
  await page.waitForTimeout(800);
  const w2l = await labsHoy(0), w2b = await labsHoy(1);
  check('W2 refresco ligero: la Hb 8.20 de la validación posterior entra a la tarjeta del paciente (sin canal en vivo)', w2l && w2l.hb === '8.20' && w2l.na === '139', JSON.stringify({ w2, w2l }));
  check('W2b solo el paciente que cambió (el otro sigue igual) y la lista se pidió por id+versión', w2 && w2.cambio === 1 && w2.pacientes === 1 && w2b && w2b.na === '140'
    && calls.some(c => c.url.startsWith('/rest/v1/winlab_labs') && /select=id,updated_at/.test(c.url)), JSON.stringify(w2));
  check('W2c la tarjeta en pantalla muestra la Hb nueva y sale el aviso «Labs WinLab actualizados»', /8\.20|8\.2\b/.test(await cardTxt(0)) && toasts.some(t => /Labs WinLab actualizados/.test(t) && t.includes(NAME)), JSON.stringify(toasts));
  await page.waitForTimeout(2500);
  check('W2d la Hb nueva se sube a la nube (nota del paciente)', ((notes.a1.lab_history || []).find(s => s.fecha === TODAY) || { labs: {} }).labs.hb === '8.20', JSON.stringify(notes.a1.lab_history));

  // ── W3: sin cambios en el robot → no se toca nada.
  const posts1 = calls.filter(c => c.m === 'POST' && c.url.startsWith('/rest/v1/notes')).length;
  const nToasts = toasts.length;
  const w3 = await page.evaluate(() => _winlabRefrescoLigero('test'));
  await page.waitForTimeout(2500);
  check('W3 sin nada nuevo del robot: no cambia nada, no sube notas, sin aviso', w3 && w3.cambio === 0 && calls.filter(c => c.m === 'POST' && c.url.startsWith('/rest/v1/notes')).length === posts1 && toasts.length === nToasts, JSON.stringify({ w3, posts: calls.filter(c => c.m === 'POST' && c.url.startsWith('/rest/v1/notes')).length - posts1 }));

  // ── W4: cambia la fila de AYER del otro paciente (la de hoy no): también se detecta.
  upsert(EXP2, NAME2, AYER, [repNa(NOW - DAY, '141', '10:00'), repBH(NOW - DAY, '9.90', '18:00')], new Date(NOW - 30 * 60e3).toISOString());
  const w4 = await page.evaluate(() => _winlabRefrescoLigero('test'));
  await page.waitForTimeout(500);
  const w4l = await page.evaluate((A) => { const k = pid(patients[1]); const s = (noteData[k].labHistory || []).find(x => x.fecha === A); return s ? s.labs : null; }, AYER);
  check('W4 una fila de otra fecha (ayer) que trae otra corrida también entra', w4 && w4.cambio === 1 && w4l && w4l.hb === '9.90', JSON.stringify({ w4, w4l }));

  // ── W3b: sin escrituras nuevas del robot ni siquiera se pide la lista id+versión (solo la sonda diminuta).
  const nLista = calls.filter(c => /winlab_labs\?select=id,updated_at/.test(c.url)).length;
  const w3b = await page.evaluate(() => _winlabRefrescoLigero('test'));
  check('W3b sin escrituras nuevas: solo la sonda (sin lista id+versión)', w3b && w3b.sonda === true && calls.filter(c => /winlab_labs\?select=id,updated_at/.test(c.url)).length === nLista, JSON.stringify(w3b));

  // ── W3c: sin escrituras del robot, pero el censo trae un expediente nuevo (paciente agregado en este equipo) → sí pide la lista.
  const w3c = await page.evaluate(() => { patients[1].exp = patients[1].exp + ' '; const r = _winlabRefrescoLigero('test'); return r; });
  const w3d = await page.evaluate(() => { patients[1].exp = patients[1].exp.trim(); return _winlabRefrescoLigero('test'); });
  const w3e = await page.evaluate(() => { const keep = winlabRowsByExp; winlabRowsByExp = {}; const pr = _winlabRefrescoLigero('test'); return pr.then(r => ({ r, n: Object.keys(winlabRowsByExp).length })); });
  check('W3c la sonda no tapa un censo distinto ni la memoria vaciada (filas repuestas)', w3e && w3e.r && !w3e.r.sonda && w3e.n >= 2, JSON.stringify({ w3c, w3d, w3e }));

  // ── W1: la recarga completa (volver a la app) aplica el sync del robot.
  upsert(EXP, NAME, TODAY, [repNa(NOW, '139', '09:49'), repBH(NOW, '8.20', '13:31'), repNa(NOW, '133', '16:40', '16:00')], new Date(NOW - 10 * 60e3).toISOString());
  await page.evaluate(() => { _wlLigeroUlt = Date.now(); _lastVisibleRefreshTs = 0; });   // que el reloj de 5 min no se adelante; sin el tope de 3 min
  await page.evaluate(() => _recargaCompleta('test'));
  await page.waitForTimeout(800);
  const w1 = await labsHoy(0);
  check('W1 recarga completa (al volver a la app): aplica a la tarjeta lo nuevo del robot (Na 133 de las 16:40)', w1 && w1.na === '133' && w1.hb === '8.20', JSON.stringify(w1));

  // ── W6: la recarga pidió la lista ANTES de que el robot escribiera (fila vieja), y el canal en vivo ya había traído la
  // corrida nueva: la recarga NO regresa a la fila vieja ni quita de la tarjeta lo recién llegado.
  const filaVieja = JSON.parse(JSON.stringify(wl[EXP + TODAY]));
  const filaNueva = mkRow(EXP, NAME, TODAY, [repNa(NOW, '139', '09:49'), repBH(NOW, '8.20', '13:31'), repNa(NOW, '133', '16:40', '16:00'), repNa(NOW, '131', '17:50', '17:30')], new Date(NOW - 2 * 60e3).toISOString());
  filaNueva.id = filaVieja.id; filaNueva.updated_at = new Date().toISOString();
  await page.evaluate((row) => { handleWinlabChange({ eventType: 'UPDATE', new: row }); }, filaNueva);
  await page.waitForTimeout(3000);
  const w6a = await labsHoy(0);
  await page.evaluate(() => { _wlLigeroUlt = Date.now(); _lastVisibleRefreshTs = 0; });
  await page.evaluate(() => _recargaCompleta('test'));   // la base aún sirve la fila vieja (Na 133)
  await page.waitForTimeout(800);
  const w6 = await labsHoy(0);
  check('W6 una recarga con la fila vieja del robot no quita lo que ya trajo el canal en vivo (Na 131 de las 17:50 se queda)', w6a && w6a.na === '131' && w6 && w6.na === '131', JSON.stringify({ antes: w6a && w6a.na, despues: w6 && w6.na }));
  wl[EXP + TODAY] = filaNueva;

  // ── W9: una fila de fecha NUEVA llegó en vivo mientras corría la recarga (la lista de la recarga no la vio): se queda.
  const w9 = await page.evaluate(async (args) => {
    const [EXP2, row] = args;
    _lastVisibleRefreshTs = 0;
    const pr = _recargaCompleta('test');
    (winlabRowsByExp[EXP2] = winlabRowsByExp[EXP2] || []).push(row); winlabByExp[EXP2] = row;   // como handleWinlabChange
    await pr;
    return { tiene: (winlabRowsByExp[EXP2] || []).some(r => r.fecha === row.fecha), ult: winlabByExp[EXP2] && winlabByExp[EXP2].fecha };
  }, [EXP2, Object.assign(mkRow(EXP2, NAME2, '2099-01-01', [repNa(NOW, '138', '20:00')], new Date().toISOString()), { updated_at: new Date(Date.now() + 1000).toISOString() })]);
  check('W9 fila que llegó en vivo durante la recarga (fecha nueva) no se pierde', w9.tiene && w9.ult === '2099-01-01', JSON.stringify(w9));
  await page.evaluate((E) => { winlabRowsByExp[E] = winlabRowsByExp[E].filter(r => r.fecha !== '2099-01-01'); winlabByExp[E] = winlabRowsByExp[E][winlabRowsByExp[E].length - 1]; }, EXP2);

  // ── W7: la MISMA corrida reescribe la fila (mismo scraped_at, otra versión updated_at) con un reporte más → entra.
  const w7row = JSON.parse(JSON.stringify(wl[EXP + TODAY]));
  w7row.data.reportes.push(repNa(NOW, '129', '18:20', '18:00'));
  w7row.updated_at = new Date().toISOString();
  wl[EXP + TODAY] = w7row;
  await page.evaluate(() => { _wlLigeroUlt = Date.now(); });
  const w7 = await page.evaluate(() => _winlabRefrescoLigero('test'));
  await page.waitForTimeout(500);
  const w7l = await labsHoy(0);
  check('W7 reescritura de la misma corrida (mismo scraped_at, otra versión): el refresco la detecta (Na 129)', w7 && w7.cambio === 1 && w7l && w7l.na === '129', JSON.stringify({ w7, na: w7l && w7l.na }));

  // ── W8: otro equipo ya subió lo del robot a la nota (la de este equipo es vieja): al releerla, aquí también sale el aviso.
  await page.waitForTimeout(2500);
  const w8row = JSON.parse(JSON.stringify(wl[EXP + TODAY]));
  w8row.data.reportes.push(repNa(NOW, '127', '19:10', '19:00'));
  w8row.scraped_at = w8row.updated_at = new Date().toISOString();
  wl[EXP + TODAY] = w8row;
  // la nota de la nube ya trae el Na 127 (la subió el otro equipo), con versión más nueva
  const n8 = JSON.parse(JSON.stringify(notes.a1)); const s8 = n8.lab_history.find(x => x.fecha === TODAY); s8.labs.na = '127'; s8.scraped_at = w8row.scraped_at;
  n8.updated_at = new Date(Date.now() + 1000).toISOString(); Object.assign(notes.a1, n8);
  const tAntes = toasts.length;
  const w8 = await page.evaluate(() => _winlabRefrescoLigero('test'));
  await page.waitForTimeout(800);
  const w8n = await page.evaluate((T) => { const k = pid(patients[0]); const n = _labNewsFor(k); return { na: ((noteData[k].labHistory || []).find(x => x.fecha === T) || { labs: {} }).labs.na, news: !!(n && n.items.some(i => i.key === 'na' && i.valor === '127')) }; }, TODAY);
  check('W8 nota ya actualizada por otro equipo: Na 127 en la tarjeta, con aviso «labs nuevos» y toast aquí también', w8n.na === '127' && w8n.news && toasts.slice(tAntes).some(t => /Labs WinLab actualizados/.test(t)), JSON.stringify({ w8, w8n, toasts: toasts.slice(tAntes) }));

  // ── W5: el reloj (cada 60 s, al pasar 5 min del último) lo dispara solo.
  upsert(EXP2, NAME2, TODAY, [repNa(NOW, '140', '09:00'), repBH(NOW, '11.30', '17:10')], new Date(NOW - 5 * 60e3).toISOString());
  await page.evaluate(() => { _wlLigeroUlt = Date.now() - 6 * 60 * 1000; });
  await page.waitForFunction((T) => { const k = pid(patients[1]); const s = (noteData[k].labHistory || []).find(x => x.fecha === T); return !!(s && s.labs.hb === '11.30'); }, TODAY, { timeout: 75000 }).catch(() => {});
  const w5 = await labsHoy(1);
  check('W5 sin tocar nada, el reloj de 5 min trae la BH nueva del otro paciente', w5 && w5.hb === '11.30', JSON.stringify(w5));
  // y con la pestaña oculta no consulta
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); _wlLigeroUlt = Date.now() - 6 * 60 * 1000; });
  // (la consulta diminuta «¿cuándo corrió el robot?» — select=scraped_at&limit=1 — es otra cosa y no cuenta)
  const wlCalls = () => calls.filter(c => c.url.startsWith('/rest/v1/winlab_labs') && !/select=scraped_at&/.test(c.url));
  const nWl = wlCalls().length;
  await page.waitForTimeout(65000);
  check('W5b con la app oculta el reloj no consulta al robot', wlCalls().length === nWl, JSON.stringify(wlCalls().slice(nWl).map(c => c.url.slice(0, 160))));

  check('final: sin errores no capturados', errors.length===0, errors.join(' | '));

  // ── V: equipo olvidado ABIERTO con versión vieja (14 dic: iPhone/iPad/Mac seguían en 2026.12.10-2 y 2026.11.26-1).
  // Con la app en pantalla y nadie tocándola 10 min, al revisar la versión se actualiza sola (si es seguro).
  const ctxV = await browser.newContext(); const pv = await ctxV.newPage();
  const errV = []; pv.on('pageerror', e => errV.push(String(e).slice(0, 200)));
  let verRemota = '2099.01.01-1';
  await pv.route('**/version.json*', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ v: verRemota }) }));
  await pv.route('**/vendor/supabase*', r => r.abort());
  await pv.route('**/rest/v1/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: r.request().url().includes('/patients') ? JSON.stringify([{ id:'a1', cama:'3-155', exp:EXP, nombre:NAME, esp:'CG', edad:'60' }]) : '[]' }));
  await pv.addInitScript(MOCK); await pv.addInitScript('window.__PL_BUILD_TEST__=true;');
  await pv.goto(BASE_URL + '/index.html', { waitUntil: 'load', timeout: 90000 });
  await pv.waitForFunction(() => typeof patients !== 'undefined' && patients.length === 1, null, { timeout: 60000 });
  await pv.waitForTimeout(1500);
  // V9: la actualización sola ya empezó y alguien toca la pantalla mientras sube/espera al SW → no recarga.
  const navsV = []; pv.on('framenavigated', f => { if (f === pv.mainFrame()) navsV.push(Date.now()); });
  const v9 = await pv.evaluate(async () => {
    _plVerNueva = '2099.01.01-1';
    const pr = plVersionActualizar(true);
    document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));   // ya empezó (sube lo pendiente)
    await pr; return { act: _plVerActualizando };
  });
  await pv.waitForTimeout(1500);
  check('V9 si la tocan mientras se está actualizando sola, no recarga', navsV.length === 0 && v9.act === false, JSON.stringify({ navs: navsV.length, v9 }));
  await pv.evaluate(() => { window.__auto = 0; plVersionActualizar = function () { window.__auto++; return Promise.resolve(); }; });
  // escenario: m = minutos sin tocar, vis = minutos en pantalla de corrido; prep = preparación extra
  const caso = (m, vis, prep) => pv.evaluate(async ([m, vis, prep]) => {
    window.__auto = 0;
    if (prep === 'modal') openEditModal(pid(patients[0]));
    if (prep === 'cola') outboxEnqueue({ type: 'note', key: pid(patients[0]), data: migrateNote({}), dirty: ['pendientes'] });
    _plVerToque = Date.now() - m * 60000; _plVerVisibleDesde = Date.now() - vis * 60000;
    if (prep === 'toque') document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await _plVersionRevisar();
    const r = window.__auto;
    if (prep === 'modal') { try { closeModal(); } catch (_) {} }
    if (prep === 'cola') { outboxSave([]); }
    return r;
  }, [m, vis, prep || '']);
  const v1 = await caso(11, 11), v2 = await caso(3, 60), v3 = await caso(40, 2), v4 = await caso(11, 11, 'modal'), v5 = await caso(11, 11, 'cola'), v6 = await caso(11, 11, 'toque');
  verRemota = await pv.evaluate(() => PL_BUILD);
  const v7 = await caso(11, 11);
  check('V1 en pantalla 11 min sin que nadie la toque y con versión nueva → se actualiza sola', v1 === 1, String(v1));
  check('V2 tocada hace 3 min → no; V3 recién vuelta a la app (2 min en pantalla) → no (eso lo decide la regla de 30 min oculta)', v2 === 0 && v3 === 0, JSON.stringify({ v2, v3 }));
  check('V4 con una ventana abierta → no; V5 con algo sin subir → no; V6 la tocan justo ahora → no; V7 misma versión → no', v4 === 0 && v5 === 0 && v6 === 0 && v7 === 0, JSON.stringify({ v4, v5, v6, v7 }));
  const vlis = await pv.evaluate(() => { const t0 = _plVerToque; document.dispatchEvent(new Event('wheel', { bubbles: true })); const a = _plVerToque > t0; _plVerToque = 0; document.dispatchEvent(new Event('touchstart', { bubbles: true })); return a && _plVerToque > 0; }).catch(e => 'ERR ' + e);
  check('V8 la rueda y el toque en pantalla cuentan como uso', vlis === true, String(vlis));
  check('V final: sin errores no capturados', errV.length === 0, errV.join(' | '));
  await ctxV.close();
  console.log('RESULT APP-WL-LIGERO: '+pass+' passed, '+fail+' failed');
  await browser.close();
})().catch(e=>{ console.error('CRASH', e); process.exit(2); });
