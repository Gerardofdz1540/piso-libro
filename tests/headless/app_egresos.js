// Egresos: corte automático de las 06:00 (4 dic 2026, pedido de Gera). Pacientes ficticios.
// · Ya NO hay aviso «🚪 Egreso sin motivo» ni chip 🚪 en la barra: la base clasifica sola los egresos a las 06:00
//   (pl_egresos_corte, scripts/supabase_egresos_corte.sql; pruebas en scripts/supabase_egresos_corte_pruebas.sql).
// · La app ni siquiera consulta los egresos pendientes al abrir.
// · La Papelera trae de la nube el motivo que puso el corte (marcado «(automático)»), y lo que elige una persona lo
//   reemplaza y quita la marca. 🚪 Alta y la Papelera siguen con los mismos motivos.
// node tests/headless/app_egresos.js   (ver run_all.sh)
const { launch } = require('./_browser');
const BASE_URL = process.env.PL_BASE_URL || 'http://127.0.0.1:8771';
const MOCK = `(() => {
  try{ navigator.serviceWorker.register=function(){ return Promise.resolve({}); }; }catch(_){}
  const KEY='__mock_session'; const listeners=[];
  sessionStorage.setItem(KEY, JSON.stringify({ access_token:'mock-token-123', refresh_token:'r', user:{ email:'t@t.t' } }));
  localStorage.setItem('pl_user_name', 'Tester');
  window.__confirms = [];
  window.prompt=function(){ return null; }; window.alert=function(){}; window.confirm=function(m){ window.__confirms.push(String(m)); return true; };
  const auth={ getSession: async()=>({ data:{ session: JSON.parse(sessionStorage.getItem(KEY)) }, error:null }), onAuthStateChange: (cb)=>{ listeners.push(cb); return { data:{ subscription:{ unsubscribe(){} } } }; }, refreshSession: async()=>({ data:{ session:null }, error:{ message:'no' } }), signInWithPassword: async()=>({ data:{}, error:{ message:'n/a' } }), signOut: async()=>({ error:null }) };
  const chan={ on(){ return chan; }, subscribe(){ return chan; }, unsubscribe(){ return Promise.resolve('ok'); }, send(){ return Promise.resolve('ok'); } };
  window.supabase={ createClient:()=>({ auth, channel:()=>chan, removeChannel:()=>Promise.resolve('ok'), removeAllChannels:()=>Promise.resolve([]), getChannels:()=>[], storage:{ from:()=>({}) } }) };
})();`;
const DAY = 86400e3; const NOW = Date.now();
const PTS = [
  { id: 'g1', cama: '3-150', exp: '26-90001', nombre: 'ANA DIAZ RIOS', esp: 'CG', edad: '40', seccion: 'PISO' },
  { id: 'g2', cama: '3-151', exp: '26-90002', nombre: 'TERESA VEGA MAR', esp: 'CG', edad: '61', seccion: 'PISO' },
];
const ARCH = [
  { id: 'a1', archived_at: new Date(NOW - 1 * DAY).toISOString(), nombre: 'LUIS MORA PENA', cama: '3-160', exp: '26-90010', estado: 'ESTABLE', tipo: null, etiqueta: 'RETIRADO DEL CENSO (hoja)' },
  { id: 'a2', archived_at: new Date(NOW - 1 * DAY - 3600e3).toISOString(), nombre: 'LUIS MORA PENA', cama: '3-160', exp: '26-90010', estado: 'ESTABLE', tipo: null, etiqueta: 'CAMBIOS DE ESTE iPad SIN SUBIR (alta en otro dispositivo)' },
  { id: 'a3', archived_at: new Date(NOW - 2 * DAY).toISOString(), nombre: 'EVA SOLIS CANO', cama: '3-161', exp: '26-90011', estado: 'ESTABLE', tipo: 'alta', etiqueta: 'EGRESO' },
  { id: 'a4', archived_at: new Date(NOW - 2 * DAY).toISOString(), nombre: 'ROSA PEREZ LUNA', cama: '3-162', exp: '26-90012', estado: '', tipo: null, etiqueta: 'DUPLICADO (misma persona en dos camas)' },
  { id: 'a5', archived_at: new Date(NOW - 3 * DAY).toISOString(), nombre: 'ANA DIAZ RIOS', cama: '3-150', exp: '26-90001', estado: '', tipo: null, etiqueta: 'RETIRADO DEL CENSO (hoja)' },
  { id: 'a6', archived_at: new Date(NOW - 3 * DAY).toISOString(), nombre: 'IVAN ROJO LARA', cama: '2-061', exp: '26-90013', estado: 'DELICADO', tipo: null, etiqueta: 'RETIRADO DEL CENSO (hoja)' },
];
(async () => {
  const browser = await launch(); const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
  const errors = []; page.on('pageerror', e => errors.push(String((e && e.stack) || e).slice(0, 300)));
  const archQ = [], rpc = [];
  const UID = '11111111-2222-4333-8444-555555555555', UID2 = '11111111-2222-4333-8444-666666666666';
  await page.route('**/vendor/supabase*', r => r.abort());
  await page.route('**/rest/v1/**', async (route) => {
    const req = route.request(); const url = decodeURIComponent(req.url().replace(/^https?:\/\/[^/]+/, '')); const m = req.method();
    const json = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
    if (url.startsWith('/rest/v1/patients')) return m === 'GET' ? json(200, PTS) : json(200, [{}]);
    if (url.startsWith('/rest/v1/rpc/archive_set_egreso')) { rpc.push(JSON.parse(req.postData() || '{}')); return json(200, 'ok'); }
    if (url.startsWith('/rest/v1/archive') && m === 'GET') {
      archQ.push(url);
      if (/id=in\./.test(url)) return json(200, [
        { id: UID, tipo: null, por: null, ts: null, auto: 'alta', automot: 'sin dato, presunta' },
        { id: UID2, tipo: null, por: null, ts: null, auto: null, automot: null }]);
      if (/nombre:patient_data->>nombre/.test(url)) return json(200, ARCH.map(a => Object.assign({}, a)));
      return json(200, []);
    }
    if (url.startsWith('/rest/v1/notes') && m === 'POST') return json(201, [{}]);
    return json(200, []);
  });
  await page.addInitScript(MOCK);
  let pass = 0, fail = 0; const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' :: ' + String(x).slice(0, 700) : '')); } };
  await page.goto(BASE_URL + '/index.html', { waitUntil: 'load', timeout: 90000 });
  await page.waitForFunction(() => typeof patients !== 'undefined' && patients.length === 2, null, { timeout: 30000 });
  // Antes la tarjeta salía a los 6 s del arranque: se espera de más.
  await page.waitForTimeout(9000);
  const e1 = await page.evaluate(() => ({ card: !!document.getElementById('egreso-card'), chip: !!document.querySelector('[data-testid="egreso-chip"], .bn-egreso'),
    funcs: ['_egresosRevisar', '_egresosIniciar', '_egresosRender', '_egresoChipHtml'].filter(f => typeof window[f] === 'function') }));
  check('E1 al abrir ya NO aparece el aviso «Egreso sin motivo» ni el chip 🚪 (aunque haya egresos sin motivo en la nube)',
    !e1.card && !e1.chip && e1.funcs.length === 0, JSON.stringify(e1));
  check('E2 la app no consulta los egresos pendientes al abrir (lo decide el corte de las 06:00 en la base)',
    !archQ.some(u => /nombre:patient_data->>nombre/.test(u)), archQ.join(' | '));
  // Papelera: el motivo que puso el corte llega de la nube y se marca «(automático)».
  await page.evaluate((ids) => {
    archivados = [
      { nombre: 'LUIS MORA PENA', cama: '3-160', exp: '26-90010', estado: 'ESTABLE', _supaArchiveId: ids[0], _archivedAt: new Date().toISOString(), _archiveKey: 'k1', _note: { _egreso: 'RETIRADO DEL CENSO (hoja)' } },
      { nombre: 'IVAN ROJO LARA', cama: '2-061', exp: '26-90013', estado: 'DELICADO', _supaArchiveId: ids[1], _archivedAt: new Date().toISOString(), _archiveKey: 'k2', _note: { _egreso: 'RETIRADO DEL CENSO (hoja)' } }];
    currentView = 'papelera'; renderPapelera();
  }, [UID, UID2]);
  const antes = await page.evaluate(() => (document.querySelector('[data-testid="egresos-sin-motivo"]') || {}).textContent || '');
  await page.waitForFunction(() => !!document.querySelector('[data-testid="egreso-auto-0"]'), null, { timeout: 10000 }).catch(() => {});
  const e3 = await page.evaluate(() => ({ sel0: (document.querySelector('[data-testid="egreso-tipo-0"]') || {}).value, auto0: !!document.querySelector('[data-testid="egreso-auto-0"]'),
    sel1: (document.querySelector('[data-testid="egreso-tipo-1"]') || {}).value, auto1: !!document.querySelector('[data-testid="egreso-auto-1"]'),
    banner: (document.querySelector('[data-testid="egresos-sin-motivo"]') || {}).textContent || '' }));
  const qIn = archQ.find(u => /id=in\./.test(u)) || '';
  check('E3 Papelera: el texto dice que se clasifican solos a las 06:00 (sin alarma)', /se clasifica.*solo.*06:00/.test(antes.replace(/\s+/g, ' ')), antes);
  check('E4 Papelera trae de la nube el motivo del corte (campo aparte _egreso_auto_tipo; solo id/motivo de los que no tienen motivo registrado) y lo marca «(automático)»; el que sigue sin motivo queda igual',
    e3.sel0 === 'alta' && e3.auto0 && e3.sel1 === '' && /_egreso_auto_tipo/.test(qIn) && !e3.auto1 && /id=in\.\(/.test(qIn) && qIn.indexOf(UID) > 0 && !/select=\*/.test(qIn) && /1 egreso sin motivo/.test(e3.banner), JSON.stringify({ e3, qIn }));
  // ✓ Confirmar: el automático queda como motivo REGISTRADO (archive_set_egreso), sin pasar por otro valor.
  // (la vista Papelera no está a la vista en esta prueba: se pulsa por código, como el onclick)
  await page.evaluate(() => document.querySelector('[data-testid="egreso-confirmar-0"]').click()); await page.waitForTimeout(400);
  const e4b = await page.evaluate(() => ({ t: archivados[0]._note._egreso_tipo, marca: !!document.querySelector('[data-testid="egreso-auto-0"]'), boton: !!document.querySelector('[data-testid="egreso-confirmar-0"]') }));
  check('E4b «✓ Confirmar» registra el motivo automático (una sola llamada, con quién) y deja de decir «(automático)»',
    e4b.t === 'alta' && !e4b.marca && !e4b.boton && rpc.length === 1 && rpc[0].p_id === UID && rpc[0].p_tipo === 'alta' && rpc[0].p_por === 'Tester', JSON.stringify({ e4b, rpc }));
  // Borrarlo a propósito (—): no vuelve a mostrarse el automático y el aviso ya no promete el corte para ese.
  await page.evaluate(async () => { const s = document.querySelector('[data-testid="egreso-tipo-0"]'); s.value = ''; await setEgresoTipo(0, s); });
  const e4c = await page.evaluate(() => ({ sel: document.querySelector('[data-testid="egreso-tipo-0"]').value, marca: !!document.querySelector('[data-testid="egreso-auto-0"]'),
    banner: ((document.querySelector('[data-testid="egresos-sin-motivo"]') || {}).textContent || '').replace(/\s+/g, ' ') }));
  check('E4c al borrar el motivo a propósito no reaparece el automático, y el aviso no promete clasificarlo a las 06:00',
    e4c.sel === '' && !e4c.marca && /que el corte no clasifica/.test(e4c.banner) && rpc.length === 2 && rpc[1].p_tipo === '', JSON.stringify({ e4c, rpc }));
  // «—» directamente sobre un automático (sin confirmarlo antes): se guarda como borrado a propósito
  await page.evaluate((id) => { archivados.push({ nombre: 'EVA SOLIS CANO', cama: '3-161', exp: '26-90011', _supaArchiveId: id, _archivedAt: new Date().toISOString(), _archiveKey: 'k3', _note: { _egreso: 'RETIRADO DEL CENSO (hoja)', _egreso_auto_tipo: 'defuncion', _egreso_auto_motivo: 'estado del censo' } }); renderPapelera(); }, '11111111-2222-4333-8444-777777777777');
  const n4 = rpc.length;
  await page.evaluate(async () => { const s = document.querySelector('[data-testid="egreso-tipo-2"]'); s.value = ''; await setEgresoTipo(2, s); });
  const e4d = await page.evaluate(() => ({ sel: document.querySelector('[data-testid="egreso-tipo-2"]').value, marca: !!document.querySelector('[data-testid="egreso-auto-2"]'), ts: !!archivados[2]._note._egreso_tipo_ts }));
  check('E4d «—» sobre un automático sin confirmar: se guarda (archive_set_egreso con \'\') y el automático no reaparece', rpc.length === n4 + 1 && rpc[rpc.length - 1].p_tipo === '' && e4d.sel === '' && !e4d.marca && e4d.ts, JSON.stringify({ e4d, rpc }));
  // ✓ Confirmar una DEFUNCIÓN automática y cancelar: el botón vuelve a servir
  await page.evaluate(() => { archivados[2]._note = { _egreso: 'RETIRADO DEL CENSO (hoja)', _egreso_auto_tipo: 'defuncion', _egreso_auto_motivo: 'estado del censo' }; renderPapelera(); window.__confirmNo = true; window.confirm = function (m) { window.__confirms.push(String(m)); return !window.__confirmNo; }; });
  const n5 = rpc.length;
  await page.evaluate(async () => { const b = document.querySelector('[data-testid="egreso-confirmar-2"]'); await _egresoConfirmarAuto(2, b); });
  const e4e = await page.evaluate(() => ({ dis: (document.querySelector('[data-testid="egreso-confirmar-2"]') || {}).disabled, pidio: /DEFUNCIÓN/.test(window.__confirms.slice(-1)[0] || '') }));
  await page.evaluate(() => { window.__confirmNo = false; });
  check('E4e «✓ Confirmar» de una DEFUNCIÓN pide confirmar; si se cancela no guarda y el botón sigue sirviendo', e4e.pidio && e4e.dis === false && rpc.length === n5, JSON.stringify({ e4e, rpc: rpc.length - n5 }));
  rpc.length = 0;
  // Una persona lo corrige: se guarda el suyo y se quita la marca automática.
  await page.evaluate(async () => { const s = document.querySelector('[data-testid="egreso-tipo-0"]'); s.value = 'contrarreferencia'; s.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 400)); });
  const e5 = await page.evaluate(() => ({ t: archivados[0]._note._egreso_tipo, sel: document.querySelector('[data-testid="egreso-tipo-0"]').value, marca: !!document.querySelector('[data-testid="egreso-auto-0"]') }));
  check('E5 al corregirlo en la Papelera se guarda (archive_set_egreso con quién) y deja de decir «(automático)»',
    e5.t === 'contrarreferencia' && e5.sel === 'contrarreferencia' && !e5.marca && rpc.length === 1 && rpc[0].p_id === UID && rpc[0].p_tipo === 'contrarreferencia' && rpc[0].p_por === 'Tester', JSON.stringify({ e5, rpc }));
  // 🚪 Alta y Papelera: los mismos motivos
  const alta = await page.evaluate(() => { openConfirm(pid(patients[0])); const o = Array.from(document.querySelectorAll('#confirm-egreso-tipo option')).map(x => x.value); document.getElementById('confirm-modal').style.display = 'none'; return o; });
  const pap = await page.evaluate(() => { archivados = [{ nombre: 'PRUEBA FICTICIA', cama: '3-170', _supaArchiveId: 'zz', _archivedAt: new Date().toISOString(), _note: { _egreso: 'RETIRADO DEL CENSO (hoja)' } }]; renderPapelera(); return Array.from(document.querySelectorAll('[data-testid="egreso-tipo-0"] option')).map(x => x.value); });
  check('E6 🚪 Alta y la Papelera ofrecen los mismos motivos', alta.join() === ',alta,defuncion,cambio_servicio,contrarreferencia,traslado,alta_voluntaria,fuga,otro,no_egreso' && pap.join() === alta.join(), JSON.stringify({ alta, pap }));

  check('sin errores de página', errors.length === 0, errors.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
