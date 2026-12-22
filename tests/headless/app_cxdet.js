// 🔎 Cirugía marcada en otra caja (28 oct 2026). Pacientes ficticios.
// · Si el DX («PO LAPE 26/10»), la Cronología («pasa a quirófano para…») o la fecha POP dicen que hubo una cirugía que no
//   está en la caja Cirugías, la caja lo avisa en un renglón discreto. Nada se escribe solo.
// · «➕ Registrar» la agrega (con fecha y procedimiento limpios; ↩ Regresar la quita); «✕» deja de avisar (se guarda en
//   la nota para todos los iPads).
// · No avisa lo planeado («programada», «pendiente», «mañana»), los antecedentes ni lo que ya está en la caja (mismo día).
// node tests/headless/app_cxdet.js   (ver run_all.sh)
const { launch } = require('./_browser');
const BASE_URL = process.env.PL_BASE_URL || 'http://127.0.0.1:8771';
const MOCK = `(() => {
  try{ navigator.serviceWorker.register=function(){ return Promise.resolve({}); }; }catch(_){}
  const KEY='__mock_session'; const listeners=[];
  sessionStorage.setItem(KEY, JSON.stringify({ access_token:'mock-token-123', refresh_token:'r', user:{ email:'t@t.t' } }));
  localStorage.setItem('pl_user_name', 'Tester');
  window.prompt=function(){ return null; }; window.alert=function(){}; window.confirm=function(){ return true; };
  const auth={ getSession: async()=>({ data:{ session: JSON.parse(sessionStorage.getItem(KEY)) }, error:null }), onAuthStateChange: (cb)=>{ listeners.push(cb); return { data:{ subscription:{ unsubscribe(){} } } }; }, refreshSession: async()=>({ data:{ session:null }, error:{ message:'no' } }), signInWithPassword: async()=>({ data:{}, error:{ message:'n/a' } }), signOut: async()=>({ error:null }) };
  const chan={ on(){ return chan; }, subscribe(){ return chan; }, unsubscribe(){ return Promise.resolve('ok'); }, send(){ return Promise.resolve('ok'); } };
  window.supabase={ createClient:()=>({ auth, channel:()=>chan, removeChannel:()=>Promise.resolve('ok'), removeAllChannels:()=>Promise.resolve([]), getChannels:()=>[], storage:{ from:()=>({}) } }) };
})();`;
const PTS = [
  { id: 'x1', cama: '3-401', exp: '26-70001', nombre: 'PEDRO SALAS VIDAL', esp: 'CG', edad: '45', dx: 'OCLUSION INTESTINAL', ingreso: '' },
  { id: 'x2', cama: '3-402', exp: '26-70002', nombre: 'LAURA NUNEZ GIL', esp: 'CG', edad: '58', dx: 'COLECISTITIS AGUDA', ingreso: '' },
];
(async () => {
  const browser = await launch(); const page = await browser.newPage({ viewport: { width: 1194, height: 834 } });
  const errors = []; page.on('pageerror', e => errors.push(String((e && e.stack) || e).slice(0, 300)));
  const posts = [];
  await page.route('**/vendor/supabase*', r => r.abort());
  await page.route('**/rest/v1/**', async (route) => {
    const req = route.request(); const url = req.url().replace(/^https?:\/\/[^/]+/, ''); const m = req.method();
    const json = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
    if (url.startsWith('/rest/v1/patients') && m === 'GET') return json(200, PTS);
    if (url.startsWith('/rest/v1/notes') && m !== 'GET') { posts.push(req.postData() || ''); return json(201, [{}]); }
    return json(200, []);
  });
  await page.addInitScript(MOCK);
  let pass = 0, fail = 0; const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' :: ' + String(x).slice(0, 900) : '')); } };
  await page.goto(BASE_URL + '/index.html', { waitUntil: 'load', timeout: 90000 });
  await page.waitForFunction(() => typeof patients !== 'undefined' && patients.length === 2, null, { timeout: 30000 });
  await page.waitForTimeout(1200);

  // Ayudante: pone DX, ingreso, Cronología y cirugías (fechas relativas a hoy) al paciente 0 y repinta su tarjeta.
  await page.evaluate(() => {
    const iso = (d) => { const t = new Date(); t.setDate(t.getDate() - d); return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); };
    const dm = (d) => { const s = iso(d); return s.slice(8, 10) + '/' + s.slice(5, 7); };
    window.__iso = iso; window.__dm = dm;
    window.__pon = function (o) {
      const p = patients[0], k = pid(p);
      p.dx = o.dx || ''; p.ingreso = fmtDateFromISO(iso(o.ing != null ? o.ing : 6));
      const nd = defaultData(); nd.cronologia = o.crono || '';
      nd.checklist.cirugias = (o.cx || []).map((c, i) => ({ id: 'cx' + i, fecha: c[0] == null ? '' : iso(c[0]), procedimiento: c[1], hallazgos: '', sangrado: '', cirujano: '' }));
      if (o.qx != null) nd.checklist.qx_fecha = iso(o.qx);
      if (o.no) nd.checklist.cx_det_no = o.no;
      noteData[k] = nd;
      if (!document.getElementById('card-' + k)) { try { window.__focusPid = k; } catch (_) {} try { render(); } catch (_) {} }
      _rerenderCard(k);
      return k;
    };
    window.__det = function () {
      const k = pid(patients[0]), card = document.getElementById('card-' + k);
      const rows = card ? Array.from(card.querySelectorAll('[data-testid="cx-det"]')) : [];
      return { hayCard: !!card, n: rows.length, txt: rows.map(r => r.querySelector('.cx-det-t').textContent.trim()), keys: rows.map(r => r.querySelector('[data-testid="cx-det-add"]').dataset.key),
        cx: JSON.parse(JSON.stringify((noteData[k].checklist || {}).cirugias || [])), no: (noteData[k].checklist || {}).cx_det_no || null };
    };
  });
  const pon = (o) => page.evaluate((o) => window.__pon(o), o);
  const det = () => page.evaluate(() => window.__det());
  const dm = (d) => page.evaluate((d) => window.__dm(d), d);
  const iso = (d) => page.evaluate((d) => window.__iso(d), d);

  // X1 — DX con «PO LAPE dd/mm» y caja vacía: un renglón discreto; nada escrito.
  const f2 = await dm(2), i2 = await iso(2);
  await pon({ dx: 'PO LAPE ' + f2 + ' + ABSCESO RESIDUAL' });
  const postsAntes = posts.length;
  let r = await det();
  check('X1 DX «PO LAPE ' + f2 + '» sin cirugía en la caja: un aviso discreto «¿Cirugía sin registrar? DX: …» con su fecha',
    r.hayCard && r.n === 1 && /¿Cirugía sin registrar\? DX: «PO LAPE/.test(r.txt[0]) && r.cx.length === 0, JSON.stringify(r));
  await page.waitForTimeout(700);
  check('X2 el aviso NO escribe nada: la caja sigue vacía y no se sube ninguna nota por mostrarlo', (await det()).cx.length === 0 && posts.length === postsAntes, JSON.stringify({ antes: postsAntes, despues: posts.length }));

  // X3 — ➕ Registrar: agrega la cirugía con fecha y procedimiento limpio; el aviso se va; ↩ Regresar la quita.
  await page.click('[data-testid="cx-det-add"]');
  await page.waitForTimeout(400);
  r = await det();
  check('X3 ➕ Registrar agrega {fecha ' + i2 + ', «LAPE»} y el aviso desaparece', r.n === 0 && r.cx.length === 1 && r.cx[0].fecha === i2 && r.cx[0].procedimiento === 'LAPE', JSON.stringify(r));
  await page.waitForTimeout(900);
  check('X3b la nota con la cirugía nueva se sube (sync normal)', posts.slice(postsAntes).some(b => /LAPE/.test(b) && /cirugias/.test(b)), posts.slice(postsAntes).map(b => b.slice(0, 200)).join(' || '));
  const etiqueta = await page.evaluate(() => undoLast(pid(patients[0])));
  r = await det();
  check('X4 ↩ Regresar quita la cirugía registrada y el aviso vuelve', /registrar cirugía de DX/.test(etiqueta) && r.cx.length === 0 && r.n === 1, JSON.stringify({ etiqueta, r }));

  // X5 — ✕: deja de avisar (se guarda en la nota) y sigue así al repintar.
  const key = r.keys[0];
  await page.click('[data-testid="cx-det-no"]');
  await page.waitForTimeout(300);
  r = await det();
  check('X5 ✕ oculta el aviso y lo guarda en la nota (cx_det_no) sin tocar la caja', r.n === 0 && r.cx.length === 0 && Array.isArray(r.no) && r.no.indexOf(key) >= 0, JSON.stringify(r));
  await pon({ dx: 'PO LAPE ' + f2 + ' + ABSCESO RESIDUAL', no: [key] });
  check('X5b al repintar (o en otro iPad con la misma nota) sigue oculto', (await det()).n === 0);

  // X6 — Cronología: «pasa a quirófano para colecistectomía»; con la caja del mismo día ya no avisa.
  const f1 = await dm(1);
  await pon({ crono: f1 + ' 14:00 R3: PASA A QUIRÓFANO PARA COLECISTECTOMÍA LAPAROSCÓPICA\n' + f1 + ' 20:00 R1: SE REALIZA CURACIÓN DE HERIDA' });
  r = await det();
  check('X6 Cronología «pasa a quirófano para colecistectomía»: un aviso (la curación no cuenta)', r.n === 1 && /Cronología: «/.test(r.txt[0]), JSON.stringify(r));
  await page.click('[data-testid="cx-det-add"]'); await page.waitForTimeout(300);
  r = await det();
  check('X6b ➕ Registrar desde la Cronología: el procedimiento queda sin la hora, el autor ni «pasa a quirófano para»',
    r.cx.length === 1 && r.cx[0].procedimiento === 'COLECISTECTOMÍA LAPAROSCÓPICA' && r.cx[0].fecha === (await iso(1)) && r.n === 0, JSON.stringify(r.cx));
  await pon({ crono: f1 + ' 14:00 R3: PASA A QUIRÓFANO PARA COLECISTECTOMÍA LAPAROSCÓPICA', cx: [[1, 'COLECISTECTOMÍA LAP']] });
  check('X7 ya está en la caja (mismo día y grupo): no avisa', (await det()).n === 0);
  await pon({ dx: 'PO LAPE ' + f2, cx: [[2, 'CIRUGÍA DE URGENCIA']] });
  check('X7b un procedimiento sin grupo reconocido el mismo día también cuenta como registrado', (await det()).n === 0);
  await pon({ dx: 'OCLUSION INTESTINAL. PO LAPE + RESECCION INTESTINAL', cx: [[2, 'RESECCIÓN INTESTINAL + ENTEROENTEROANASTOMOSIS']] });
  check('X7c «PO LAPE + RESECCIÓN INTESTINAL» con la resección en la caja: la LAPE es su abordaje, no avisa', (await det()).n === 0);

  // X8 — No avisa lo planeado, los antecedentes ni fechas de antes del ingreso.
  await pon({ dx: 'COLECISTITIS, PROGRAMADA PARA COLECISTECTOMÍA + ANTECEDENTE DE PO APENDICECTOMÍA + PO HERNIOPLASTIA 02/01/2019', crono: f1 + ' 09:00 R2: PENDIENTE PASA A QUIRÓFANO MAÑANA PARA LAPE' });
  r = await det();
  check('X8 «programada», «antecedente de…», una fecha de 2019 y «pendiente… mañana» no generan aviso', r.n === 0, JSON.stringify(r));

  // X9 — Fecha de cirugía (POP) sin ninguna cirugía en la lista.
  await pon({ qx: 3 });
  r = await det();
  check('X9 fecha POP sin cirugías: «Fecha de cirugía»; ➕ la agrega con esa fecha y el procedimiento vacío para escribirlo', r.n === 1 && /Fecha de cirugía/.test(r.txt[0]), JSON.stringify(r));
  await page.click('[data-testid="cx-det-add"]'); await page.waitForTimeout(300);
  r = await det();
  check('X9b registrada con la fecha POP', r.cx.length === 1 && r.cx[0].fecha === (await iso(3)) && r.cx[0].procedimiento === '' && r.n === 0, JSON.stringify(r.cx));

  // X9c — DX sin fecha, caja vacía y fecha POP ya descartada: al registrar toma la fecha POP (no la borra).
  const kPop = await pon({ dx: 'POP COLECISTECTOMÍA', qx: 2 });
  r = await det();
  const kq = r.keys.find(x => /^Fecha de cirugía/.test(x));
  await pon({ dx: 'POP COLECISTECTOMÍA', qx: 2, no: [kq] });
  r = await det();
  check('X9c con la fecha POP descartada queda el aviso del DX (sin fecha)', r.n === 1 && /DX: «POP COLECISTECTOMÍA»/.test(r.txt[0]), JSON.stringify(r));
  await page.click('[data-testid="cx-det-add"]'); await page.waitForTimeout(300);
  const qxDespues = await page.evaluate((k) => noteData[k].checklist.qx_fecha, kPop);
  r = await det();
  check('X9d al registrarla toma la fecha POP de la tarjeta y la fecha POP no se borra', r.cx.length === 1 && r.cx[0].fecha === i2 && r.cx[0].procedimiento === 'COLECISTECTOMÍA' && qxDespues === i2, JSON.stringify({ cx: r.cx, qxDespues }));

  // X10 — Máximo 3 avisos y el renglón no se imprime.
  await pon({ dx: 'PO LAPE ' + f2 + ' + PO TRAQUEOSTOMÍA ' + f1, crono: (await dm(4)) + ' 10:00 R2: PASA A QUIRÓFANO PARA TORACOTOMÍA\n' + (await dm(5)) + ' 10:00 R2: SE REALIZA AMPUTACIÓN SUPRACONDÍLEA' });
  r = await det();
  const print = await page.evaluate(() => { const s = Array.from(document.styleSheets).flatMap(ss => { try { return Array.from(ss.cssRules); } catch (_) { return []; } }); return s.some(x => x.media && /print/.test(x.media.mediaText) && /cx-det-box/.test(x.cssText)); });
  check('X10 cuatro cirugías marcadas en otras cajas: se muestran 3 como máximo; en papel no salen', r.n === 3 && print, JSON.stringify({ n: r.n, print }));

  // 🧱 Quitar una cirugía a propósito lleva su marca (la base no deja que una copia vieja la quite sin ella; ver
  // scripts/supabase_copia_vieja.sql). Regresar la cambia a «hora|R», Rehacer la pone otra vez.
  await pon({ cx: [[5, 'APENDICECTOMIA'], [2, 'LAPE']] });
  const marca = () => page.evaluate(() => { const c = noteData[pid(patients[0])].checklist; return { ids: c.cirugias.map(x => x.id).sort().join(), m: Object.assign({}, c.__cx_borradas), by: (((c.__pl_note_meta || {}).by || {}).cirugias || {}).t || '' }; });
  const mandado = async () => { await page.waitForTimeout(3500); for (let i = posts.length - 1; i >= 0; i--) { try { let b = JSON.parse(posts[i]); b = Array.isArray(b) ? b[0] : b; if (b.checklist) return b.checklist; } catch (_) {} } return {}; };
  posts.length = 0;
  await page.evaluate(() => removeCirugia(pid(patients[0]), 'cx1'));
  let mk = await marca(), env = await mandado();
  check('CB1 quitar deja la marca con hora y sello', mk.ids === 'cx0' && /^\d{4}-.*Z$/.test(mk.m.cx1) && mk.by, JSON.stringify(mk));
  check('CB2 la marca viaja a la base', env.__cx_borradas && env.__cx_borradas.cx1 === mk.m.cx1 && env.cirugias.length === 1, JSON.stringify(env.__cx_borradas));
  posts.length = 0; await page.evaluate(() => undoLast(pid(patients[0])));
  mk = await marca(); env = await mandado();
  check('CB3 ↩ Regresar: vuelve y la marca dice «regresada»', mk.ids === 'cx0,cx1' && /Z\|R$/.test(mk.m.cx1), JSON.stringify(mk));
  check('CB4 la marca de regresada viaja a la base', env.__cx_borradas && /\|R$/.test(env.__cx_borradas.cx1) && env.cirugias.length === 2, JSON.stringify(env.__cx_borradas));
  await page.evaluate(() => redoLast(pid(patients[0]))); mk = await marca();
  check('CB5 ↪ Rehacer: se quita y vuelve la marca', mk.ids === 'cx0' && /Z$/.test(mk.m.cx1), JSON.stringify(mk));
  let u = await page.evaluate(() => { const k = pid(patients[0]), nd = noteData[k]; _undoPush(k, 'x'); nd.checklist.cirugias.push({ id: 'cNueva', fecha: '2026-12-20', procedimiento: 'LAPE' }); _saveCirugias(k, nd); undoLast(k);
    return Object.assign({}, noteData[k].checklist.__cx_borradas); });
  check('CB6 ↩ Regresar una recién registrada la marca como quitada; las demás marcas siguen', /Z$/.test(u.cNueva) && /Z$/.test(u.cx1), JSON.stringify(u));
  u = await page.evaluate(() => ({ a: _cxMarcasUnir({ x: '2026-12-22T10:00:00.000Z' }, { x: '2026-12-22T10:05:00.000Z|R', y: '1' }), b: _cxMarcasUnir(null, 5),
    c: _ckAplicar({ __cx_borradas: { q: '2' } }, { __cx_borradas: { z: '1' } }, {}).__cx_borradas }));
  check('CB7 las marcas de dos equipos se unen y gana la más nueva', /R$/.test(u.a.x) && u.a.y === '1' && !Object.keys(u.b).length && u.c.q === '2' && u.c.z === '1', JSON.stringify(u));
  u = await page.evaluate(() => { const k = pid(patients[0]); const v = JSON.parse(JSON.stringify(noteData[k])); v.checklist.cirugias.push({ id: 'cx1', fecha: '2026-12-20', procedimiento: 'LAPE' }); delete v.checklist.__cx_borradas;
    localStorage.setItem('pl_snap_' + k, JSON.stringify([{ ts: 1, data: v }])); restoreNoteSnapshot(k, 0); return { m: noteData[k].checklist.__cx_borradas, n: noteData[k].checklist.cirugias.length }; });
  check('CB8 «Restaurar esta versión» regresa la cirugía con su marca', u.n === 2 && /R$/.test(u.m.cx1), JSON.stringify(u));
  u = await page.evaluate(() => { const p0 = patients[0], k = pid(p0), H = 3600e3, viejo = new Date(Date.now() - H).toISOString(), futuro = new Date(Date.now() + 2 * H).toISOString(), out = {};
    const pon = (txt, t) => { const nd = JSON.parse(JSON.stringify(noteData[k])); nd.pendientes = txt; nd.checklist[NOTE_SYNC_META_KEY] = Object.assign({}, nd.checklist[NOTE_SYNC_META_KEY], { by: { pendientes: { t } } });
      noteData[k] = nd; lsSaveNote(k, nd); _noteBaseline[p0._supa_id] = JSON.parse(JSON.stringify(nd)); };
    const t = () => Date.parse(noteData[k].checklist[NOTE_SYNC_META_KEY].by.pendientes.t);
    pon('✓ TAC', viejo); noteData[k].pendientes = 'TAC'; saveNote(k, noteData[k]); out.sella = t() > Date.now() - 5000;
    pon('✓ TAC', futuro); noteData[k].pendientes = 'TAC'; saveNote(k, noteData[k]); out.futuro = t() > Date.parse(futuro);
    pon('a', viejo); _noteBaseline[p0._supa_id].pendientes = 'a\nTAC urgente'; saveNote(k, noteData[k]); out.noTocado = t() === Date.parse(viejo);
    pon('a', viejo); saveNote(k, noteData[k]); out.igual = t() === Date.parse(viejo); return out; });
  check('CB9 una caja cambiada aquí sale con sello nuevo (también si el otro reloj va adelantado); un texto viejo sin tocar no se sella', u.sella && u.futuro && u.noTocado && u.igual, JSON.stringify(u));

  check('X11 sin errores de página', errors.length === 0, errors.join(' | '));
  console.log('RESULT CXDET: ' + pass + ' passed, ' + fail + ' failed');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
