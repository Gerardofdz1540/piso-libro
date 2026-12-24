// 🫀 Ronda de signos (22 dic 2026): una cama a la vez, en el orden del pase, con lo de ayer en gris. Escribe con las mismas
// funciones de la ficha. También: las copias de rescate de la Papelera van plegadas.
//   node tests/headless/app_ronda_signos.js   (ver run_all.sh). Pacientes ficticios.
const { launch } = require('./_browser');
const BASE_URL = process.env.PL_BASE_URL || 'http://127.0.0.1:8771';
const MOCK = `(() => {
  try{ navigator.serviceWorker.register=function(){ return Promise.resolve({}); }; }catch(_){}
  const KEY='__mock_session';
  sessionStorage.setItem(KEY, JSON.stringify({ access_token:'mock-token-123', refresh_token:'r', user:{ email:'t@t.t' } }));
  localStorage.setItem('pl_user_name', 'Doctor Bravo'); localStorage.setItem('pl_ronda_signos', '1');
  window.prompt=function(){ return 'Tester'; }; window.alert=function(){}; window.confirm=function(){ return true; };
  const ses=()=>({ data:{ session: JSON.parse(sessionStorage.getItem(KEY)) }, error:null });
  const auth={ getSession: async()=>ses(), onAuthStateChange: ()=>({ data:{ subscription:{ unsubscribe(){} } } }), refreshSession: async()=>ses(), signOut: async()=>({}) };
  const chan={ on(){ return chan; }, subscribe(){ return chan; }, unsubscribe(){ return Promise.resolve('ok'); }, send(){ return Promise.resolve('ok'); } };
  window.supabase={ createClient:()=>({ auth, channel:()=>chan, removeChannel:()=>Promise.resolve('ok'), removeAllChannels:()=>Promise.resolve([]), getChannels:()=>[], realtime:{ setAuth(){} }, storage:{ from:()=>({}) } }) };
})();`;
const id = (n) => '7e000000-0000-4000-8000-0000000000' + String(n).padStart(2, '0');
const dia = (d) => { const x = new Date(Date.now() - d * 864e5); return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(x); };
const HOY = dia(0), AYER = dia(1), ANTIER = dia(2);
const N = 6;
const PTS = Array.from({ length: N }, (_, i) => ({ id: id(i + 1), cama: '3-40' + (i + 1), exp: '26-7300' + (i + 1), nombre: 'FICTICIO ' + 'ABCDEFGHI'[i] + ' PRUEBA', esp: i === 5 ? 'URO' : 'CG', estado: 'ESTABLE', dx: 'DX', edad: '40', ingreso: '2026-12-01', seccion: 'PISO' }));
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

  const val = (f, n) => page.locator(`#rsig-body [data-c="${f}"] input`).nth(n || 0);
  const faltan = () => page.locator('[data-testid="rsig-faltan"]').textContent();
  const cama = () => page.locator('[data-testid="rsig-pac"]').textContent();

  // R1 · abre con el botón de arriba en la primera cama que falta; lo de ayer solo en gris, nunca como de hoy.
  await page.locator('[data-testid="tab-rsig"]').click();
  const r1 = { f: await faltan(), c: await cama(), fc: await val('pm_fc').inputValue(), ant: await page.locator('#rsig-body [data-c="pm_fc"] .rsig-ant').textContent(), foco: await page.evaluate(() => document.activeElement.closest('.rsig-c').dataset.c + document.activeElement.dataset.ta) };
  check('R1 abre en la primera cama que falta, casillas vacías y lo de ayer en gris', r1.f === 'Faltan 5 camas de 5' && /3-401/.test(r1.c) && r1.fc === '' && /: 111$/.test(r1.ant) && r1.foco === 'pm_ta0', r1);
  check('R1b abrir y ver no escribe nada', ck(1).pm_fecha === AYER && ck(1).pm_fc === '111', ck(1));

  // R2 · se teclea de corrido: 120 pasa solo a la diastólica y Enter a la siguiente casilla. Lo de ayer va al historial.
  await page.keyboard.type('120'); await page.keyboard.type('80'); await page.keyboard.press('Enter'); await page.keyboard.type('78'); await page.keyboard.press('Enter'); await page.keyboard.type('18'); await page.keyboard.press('Enter'); await page.keyboard.type('36.6');
  await page.waitForTimeout(3000);
  { const c = ck(1), h = c.pm_hist.find(x => x.fecha === AYER) || {}; check('R2 se guarda lo de hoy y ayer queda en el historial', c.pm_fecha === HOY && c.pm_ta === '120/80' && c.pm_fc === '78' && c.pm_fr === '18' && c.pm_temp === '36.6' && c.pm_uresis === '' && h.fc === '111' && h.ta === '90/50' && h.uresis === '400', c); }
  check('R2b el contador baja y la cama sale con ✓', /Faltan 4 camas/.test(await faltan()) && /✓ 3-401/.test(await page.locator('.rsig-cama').first().textContent()));

  // R3 · drenaje y peso con las funciones de la ficha; Enter en la última casilla pasa de cama.
  await val('pm_peso').fill('70'); const dren = page.locator('#rsig-body [data-d="d1"] input'); await dren.fill('45'); await page.waitForTimeout(3000);
  check('R3 drenaje y peso se guardan', ck(1).dispositivos[0].gasto === '45' && ck(1).dispositivos[0].tipo === 'Saratoga' && ck(1).pm_peso === '70', ck(1));
  await dren.press('Enter'); check('R3b Enter en la última casilla pasa a la siguiente cama con el cursor en la TA', /3-402/.test(await cama()) && await page.evaluate(() => document.activeElement.dataset.ta === '0'));

  // R4 · dedazos: avisa sin bloquear ni corregir.
  await val('pm_temp').fill('336.5'); await val('pm_fc').fill('80|'); await val('pm_fr').focus();
  const avisos = await page.locator('#rsig-body .rsig-c.raro').evaluateAll(a => a.map(x => x.dataset.c + x.querySelector('.rsig-av').textContent));
  await val('pm_fc').fill('80'); await val('pm_temp').fill('36.5'); await val('pm_uresis').fill('1200/12 h'); await val('pm_fr').focus();
  check('R4 avisa de 336.5 y «80|», y el aviso se quita al corregir; «1200/12 h» es válido', avisos.length === 2 && avisos.some(a => /336\.5/.test(a)) && await page.locator('#rsig-body .rsig-c.raro').count() === 0, avisos);

  // R5 · un compañero captura la misma cama: lo suyo aparece y la casilla donde se escribe no se toca.
  await val('pm_fr').fill('2');
  await page.evaluate((s) => { const k = pid(patients.find(p => p._supa_id === s)); noteData[k].checklist.pm_sao2 = '97'; noteData[k].checklist.pm_ta = '130/85'; noteData[k].checklist.pm_fr = '19'; }, id(2)); await page.waitForTimeout(2600);
  const r5 = [await val('pm_sao2').inputValue(), await val('pm_ta').inputValue(), await val('pm_ta', 1).inputValue(), await val('pm_fr').inputValue()];
  check('R5 aparece lo del compañero sin tocar lo que se escribe', r5.join() === '97,130,85,2', r5);

  // R6 · TA escrita en otro formato: una sola casilla, sin tocarla.
  await page.evaluate((s) => { const k = pid(patients.find(p => p._supa_id === s)); const nd = getNote(k); Object.assign(nd.checklist, { pm_fecha: todayStr(), pm_ta: '90/50 (65)' }); noteData[k] = nd; }, id(3));
  await page.locator('.rsig-cama').nth(2).click();
  check('R6 «90/50 (65)» se muestra completa en una casilla', await page.locator('#rsig-body [data-c="pm_ta"] input').count() === 1 && await val('pm_ta').inputValue() === '90/50 (65)');

  await page.evaluate((s) => { Object.assign(noteData['su-' + s].checklist, { pm_ta: '95/55', pm_peso: '71' }); }, id(3)); await page.locator('.rsig-cama').nth(2).click(); await val('pm_fr').focus();
  await page.evaluate((s) => { window.__b = document.querySelector('.rsig-cama'); noteData['su-' + s].checklist.pm_ta = '90/50 (65)'; }, id(3)); await page.waitForTimeout(2300); await page.keyboard.type('18'); await page.waitForTimeout(2600);
  const r6 = await page.evaluate((s) => { const c = noteData['su-' + s].checklist; return { ta: c.pm_ta, fr: c.pm_fr, tira: window.__b === document.querySelector('.rsig-cama'), peso: document.querySelector('#rsig-body [data-c="pm_peso"] .rsig-ant').textContent }; }, id(3));
  check('R6b si la TA cambia de formato, el cursor se queda en su casilla; la tira no se repinta de más; el peso dice que es el último', r6.ta === '90/50 (65)' && r6.fr === '18' && r6.tira && r6.peso === 'último guardado', r6);

  // R7 · dan de alta a la persona abierta en otro equipo: se avisa, no se pone a otra en su lugar y nadie recibe lo tecleado.
  await page.locator('.rsig-cama').nth(3).click(); await val('pm_fc').focus();
  const antes7 = JSON.stringify([1, 2, 3, 5].map(n => ck(n)));
  const baja = (n) => page.evaluate((s) => { const p = patients.find(x => x._supa_id === s), k = pid(p); patients = patients.filter(x => x !== p); delete noteData[k]; }, id(n));
  await baja(4); await page.keyboard.type('99'); await page.waitForTimeout(3000);
  const fuera = await page.locator('[data-testid="rsig-fuera"]').textContent();
  check('R7 si dan de alta a la persona abierta, avisa que no se guardó y no escribe en nadie', /3-404/.test(fuera) && /no se guardó: 9/.test(fuera) && await page.locator('#rsig-body input').count() === 0 && antes7 === JSON.stringify([1, 2, 3, 5].map(n => ck(n))) && await page.evaluate((s) => !noteData['su-' + s], id(4)), fuera);
  await page.locator('[data-testid="rsig-sig"]').click();
  check('R7b «Siguiente» sigue con la cama de después, no con la primera', /3-405/.test(await cama()), await cama());

  // R8 · última cama: Terminar cierra, y la ficha enseña lo capturado.
  await val('pm_fc').fill('66'); const txt = await page.locator('[data-testid="rsig-sig"]').textContent(); await page.locator('[data-testid="rsig-sig"]').click(); await page.waitForTimeout(3000);
  const r8 = await page.evaluate(() => ({ abierta: document.getElementById('rsig').classList.contains('open'), scroll: document.body.style.overflow }));
  check('R8 «Terminar» cierra la ronda y lo capturado quedó guardado', /Terminar/.test(txt) && !r8.abierta && r8.scroll === '' && ck(5).pm_fecha === HOY && ck(5).pm_fc === '66', { r8, txt });

  // R9 · Escape cierra; en teléfono se abre desde ⋯ Más y nada se sale de la pantalla.
  await page.setViewportSize({ width: 390, height: 844 }); await page.locator('#rnav-mas').click(); await page.getByRole('button', { name: '🫀 Ronda de signos' }).last().click();
  const r9 = await page.evaluate(() => { const b = document.getElementById('rsig-body'); return { ancho: b.scrollWidth <= b.clientWidth, sale: document.querySelector('[data-testid="rsig-salir"]').getBoundingClientRect().right <= 390, nav: document.getElementById('rsig-sig').getBoundingClientRect().bottom <= 844 }; });
  await page.keyboard.press('Escape'); check('R9 cabe en el teléfono y Escape cierra', r9.ancho && r9.sale && r9.nav && await page.evaluate(() => !document.getElementById('rsig').classList.contains('open')), r9);

  // R10 · TA de corrido con «/», con Enter y con Tab; y pegada completa.
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.locator('#hc-more-btn').click(); await page.locator('[data-testid="mas-rsig"]').click();
  const ir = async (n) => { await page.locator('.rsig-cama').nth(n).click(); };
  const ta = async () => [await val('pm_ta').inputValue(), await val('pm_ta', 1).inputValue(), await val('pm_fc').inputValue()].join();
  const r10 = {}; await ir(0); await page.keyboard.type('121/81'); r10.barra = await ta();
  await ir(0); await page.keyboard.type('122'); await page.keyboard.press('Enter'); await page.keyboard.type('82'); r10.enter = await ta();
  await ir(0); await page.keyboard.type('123'); await page.keyboard.press('Tab'); await page.keyboard.type('83'); r10.tab = await ta();
  await ir(0); await page.keyboard.type('95/55'); r10.dos = await ta();
  await ir(0); await page.keyboard.insertText('118/76'); r10.pega = await ta();
  check('R10 la TA entra igual con «/», Enter, Tab o pegada, y la diastólica nunca cae en la FC (abierta desde ⋯ Más en el iPad vertical)', r10.barra === '121,81,78' && r10.enter === '122,82,78' && r10.tab === '123,83,78' && r10.dos === '95,55,78' && r10.pega === '118,76,78', r10);

  // R11 · con el cursor en la TA sin escribir, otro la cambia: se ve la nueva y corregir media TA no revive la vieja.
  const nota = (n, o) => page.evaluate(([s, o]) => { Object.assign(noteData['su-' + s].checklist, o); }, [id(n), o]);
  await ir(0); await nota(1, { pm_ta: '130/60' }); await page.keyboard.type('95'); await page.waitForTimeout(2500);
  check('R11 media TA corregida usa la otra mitad vigente, no la que estaba pintada', ck(1).pm_ta === '95/60', ck(1).pm_ta);
  await ir(1); await ir(0); await nota(1, { pm_ta: '140/70' }); await page.waitForTimeout(2300);
  check('R11b la casilla con el cursor, sin escribir, enseña lo del compañero', /^140,70/.test(await ta()), await ta());
  // R12 · pasa la medianoche con la ronda abierta: nada de ayer queda como de hoy.
  await page.evaluate(() => { window.__hoy = todayStr; todayStr = () => '2099-01-01'; }); await page.keyboard.type('145'); await page.waitForTimeout(2600);
  check('R12 a medianoche media TA no se completa con la diastólica de ayer', ck(1).pm_fecha === '2099-01-01' && ck(1).pm_ta === '145' && !ck(1).pm_fc && (await ta()) === '145,,', { c: ck(1), t: await ta() });
  await page.evaluate(() => { todayStr = window.__hoy; });

  // R13 · el cursor no puede ir a la ficha de atrás; los atajos no la cambian; Escape cierra aun sin cursor.
  await ir(1); const fuga = []; for (let i = 0; i < 14; i++) { await page.keyboard.press('Shift+Tab'); fuga.push(await page.evaluate(() => { const a = document.activeElement; return a === document.body || !!a.closest('#rsig'); })); }
  await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('3'); const vista = await page.evaluate(() => currentView);
  const abiertaV = await page.evaluate(() => _plVerVentanaAbierta()); await page.keyboard.press('Escape');
  const r13 = await page.evaluate(() => ({ cerrada: !document.getElementById('rsig').classList.contains('open'), libre: !document.getElementById('main').inert && !document.getElementById('header').inert }));
  check('R13 el cursor no sale de la ronda, los atajos no cambian la vista, no se recarga sola y Escape cierra', fuga.every(Boolean) && vista === 'piso' && abiertaV && r13.cerrada && r13.libre, { fuga, vista, abiertaV, r13 });

  // R14 · cambio de cama y de clave con la ronda abierta; drenaje cambiado o quitado por otro; tarjeta simple fuera.
  await page.locator('[data-testid="tab-rsig"]').evaluate(b => b.click()); await ir(1); await val('pm_fc').focus();
  await page.evaluate((s) => { patients.find(p => p._supa_id === s).cama = '3-499'; const d = noteData['su-' + s].checklist.dispositivos[0]; d.gasto = '77'; }, id(2)); await page.waitForTimeout(2300);
  const r14 = { c: await cama(), g: await page.locator('#rsig-body [data-d] input').inputValue(), n: await page.locator('.rsig-cama').count(), px: await val('pm_fc').evaluate(e => getComputedStyle(e).fontSize) };
  check('R14 sigue a la persona a su cama nueva, enseña el drenaje del compañero, letra grande y sin tarjetas simples', /3-499/.test(r14.c) && r14.g === '77' && r14.n === 4 && parseFloat(r14.px) >= 22, r14);
  const dr = page.locator('#rsig-body [data-d] input'); await dr.focus(); await page.evaluate((s) => { noteData['su-' + s].checklist.dispositivos = [{ id: 'd9', tipo: 'Penrose', gasto: '5' }]; }, id(2)); await page.keyboard.type('6');
  check('R14b si otro quitó ese drenaje, dice que no se guardó', /no se guardó/.test(await page.locator('#rsig-body [data-d] .rsig-av').textContent()));
  const nid = '7e000000-0000-4000-8000-0000000000aa';
  await page.evaluate(() => { const p = { cama: '3-498', exp: '26-73998', nombre: 'FICTICIO NUEVO PRUEBA', esp: 'CG', estado: 'ESTABLE' }; patients.push(p); noteData[pid(p)] = defaultData(); rsigIr(pid(p)); }); await val('pm_fc').focus(); await page.keyboard.type('9');
  await page.evaluate((n) => _relinkPatientId(patients.find(p => p.exp === '26-73998'), n), nid); await page.keyboard.type('5');
  const r14c = await page.evaluate((n) => ({ fc: (noteData['su-' + n].checklist || {}).pm_fc, viejas: Object.keys(noteData).filter(k => k.startsWith('pt-')).length }), nid);
  check('R14c persona recién agregada que sube a media captura: no pierde cifras ni deja nota huérfana', r14c.fc === '95' && r14c.viejas === 0 && /FICTICIO NUEVO/.test(await cama()), r14c);
  // R14d · se van a la vez la abierta y una de antes: «Siguiente» no se salta ninguna, aunque se pulse antes de que la ronda se entere.
  const r14d = await page.evaluate(() => { const b = patients; const mk = (n) => ({ cama: '3-60' + n, exp: '26-7360' + n, nombre: 'FICTICIO ' + 'QRSTU'[n] + ' LOTE', esp: 'CG', _supa_id: 'lote' + n }); const l = [0, 1, 2, 3, 4].map(mk); patients = l; rsigIr(pid(l[2])); patients = [l[0], l[3], l[4]]; rsigMover(1); const aviso = !!document.querySelector('[data-testid="rsig-fuera"]'); rsigMover(1); const c = document.querySelector('.rsig-pac').textContent; patients = b; return { aviso, c }; });
  check('R14d avisa aunque se pulse «Siguiente» enseguida y no se salta camas', r14d.aviso && /3-603/.test(r14d.c), r14d);
  const f0 = await page.evaluate(() => { rsigIr(pid(_rsigLista()[0])); document.activeElement.blur(); return window.__focusPid; }); await page.keyboard.press('ArrowRight');
  check('R14e las flechas no mueven la ficha de atrás', f0 === await page.evaluate(() => window.__focusPid));
  await page.evaluate(() => rsigCerrar());

  // R15 · Papelera: rescates plegados con aviso en la tarjeta del egreso; únicos y de otra persona, a la vista; Eliminar quita el suyo.
  await page.setViewportSize({ width: 1180, height: 820 });
  const pap = await page.evaluate(() => {
    const t = new Date().toISOString(), r = 'CAMBIOS DE ESTE iPad SIN SUBIR (egresado desde otro dispositivo)', e = 'RETIRADO DEL CENSO (hoja)', m = (nombre, x, eg) => Object.assign({ nombre: 'FICTICIO ' + nombre, cama: '3-501', _archivedAt: t, _note: { _egreso: eg } }, x);
    archivados = [m('RESCATE', { _supa_id: 'x1', _archiveKey: 'su-x1' }, r), m('COMPLETO', { _supa_id: 'x1', _archiveKey: 'su-x1' }, e), m('NUBE', { _supa_id: 'x9', _archiveKey: 'su-x9', exp: '26-1' }, e), m('UNICO', { _supa_id: 'x2', _archiveKey: 'su-x2' }, r), m('GEMELO', { _supa_id: 'x2', _archiveKey: 'su-x2' }, r),
      m('COLA', { _archiveKey: 'su-x1' }, r), m('NUBE', { _archiveKey: 'pt-26-1-3-501', exp: '26-1' }, r), m('PERSONA AAA', { _archiveKey: 'pt--EXT' }, r), m('SUJETO BBB', { _archiveKey: 'pt--EXT' }, e)];
    archivados[0]._note.pendientes = 'SOLO DEL IPAD'; archivados[0]._note.app = 'IGUAL'; archivados[1]._note.app = 'IGUAL';
    setView('papelera'); const el = document.getElementById('view-papelera'), v = () => archivados.map(a => a.nombre.slice(9)).filter(n => el.textContent.includes('FICTICIO ' + n)).join(), q = (s) => el.querySelectorAll(`[data-testid="${s}"]`).length;
    const o = { a: v(), avisos: q('papelera-hay-rescate'), marcas: q('papelera-rescate') };
    const c = window.confirm; let txt = ''; const tarjeta = (n) => Array.from(el.querySelectorAll('details')).map(d => d.parentNode.parentNode).filter(x => x.textContent.includes('FICTICIO ' + n)).pop(), boton = (n, re) => Array.from(tarjeta(n).querySelectorAll('button')).find(b => re.test(b.textContent));
    const pide = (n) => { txt = ''; window.confirm = (x) => { txt = x; return false; }; boton(n, /Restaurar/).click(); window.confirm = c; return txt; };
    const t1 = pide('COMPLETO'), t2 = pide('SUJETO BBB'), t3 = pide('NUBE'); o.restaurar = /FICTICIO COMPLETO/.test(t1) && /copia de rescate/.test(t1) && /SUJETO BBB/.test(t2) && !/rescate/.test(t2) && /FICTICIO NUBE/.test(t3) && /copia de rescate/.test(t3);
    o.motivo = Array.from(el.querySelectorAll('select[data-testid^="egreso-tipo-"]')).every(x => { const n = +x.dataset.testid.slice(12); return x.getAttribute('onchange') === 'setEgresoTipo(' + n + ', this)' && x.closest('div').parentNode.textContent.includes(archivados[n].nombre); });
    const tog = () => el.querySelector('[data-testid="papelera-rescates"]').click(); tog(); o.ab = el.textContent.includes('FICTICIO RESCATE'); o.t4 = /puede estar atrasada/.test(pide('RESCATE')); tog(); o.ce = !el.textContent.includes('FICTICIO RESCATE');
    boton('GEMELO', /Eliminar/).click(); o.sin = archivados.map(a => a.nombre.slice(9)).join();
    el.querySelector('[data-testid="papelera-hay-rescate"]').click(); o.b = v(); const d = tarjeta('RESCATE').querySelector('details'); d.open = true; _papeleraVer(d, 0); o.ver = d.textContent; return o;
  });
  check('R15 Papelera: pliega y avisa, también lo bajado de la nube, sin confundir personas', pap.a === 'COMPLETO,NUBE,UNICO,GEMELO,NUBE,PERSONA AAA,SUJETO BBB' && pap.avisos === 2 && pap.marcas === 3 && pap.ab && pap.ce && pap.b === pap.sin, pap);
  check('R15b Restaurar, Motivo y Eliminar actúan sobre su tarjeta; el aviso de rescate sale solo donde toca', pap.restaurar && pap.motivo && pap.t4 && pap.sin === 'RESCATE,COMPLETO,NUBE,UNICO,COLA,NUBE,PERSONA AAA,SUJETO BBB', pap);
  check('R15c 👁 Ver contenido del rescate enseña solo lo distinto', /SOLO DEL IPAD/.test(pap.ver) && !/IGUAL/.test(pap.ver), pap.ver);

  check('R16 sin errores de página', errors.length === 0, errors);
  console.log(`\nRESULT APP-RONDA-SIGNOS: ${pass} passed, ${fail} failed`);
  await browser.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
