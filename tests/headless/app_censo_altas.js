// 🛏 Altas, camas, Papelera y duplicados del censo (22 dic 2026). Restaurar no duplica a quien ya está ni bloquea a un
// homónimo; una cama ocupada no se asigna; quitar un duplicado no borra al paciente de verdad; las indicaciones del Doc
// con «MASCULINO», «PACIENTE»… junto al nombre siguen siendo del paciente; búsqueda, filtros y menú del teléfono.
//   node tests/headless/app_censo_altas.js   (ver run_all.sh). Pacientes ficticios.
const { launch } = require('./_browser');
const BASE_URL = process.env.PL_BASE_URL || 'http://127.0.0.1:8771';
const MOCK = `(() => {
  try{ navigator.serviceWorker.register=function(){ return Promise.resolve({}); }; }catch(_){}
  const KEY='__mock_session';
  sessionStorage.setItem(KEY, JSON.stringify({ access_token:'mock-token-123', refresh_token:'r', user:{ email:'t@t.t' } }));
  localStorage.setItem('pl_user_name', 'Doctor Bravo');
  window.__alerts=[]; window.__confirms=[]; window.__prompts=[]; window.__no=null; window.__resp=[];
  window.alert=function(m){ window.__alerts.push(String(m)); };
  window.confirm=function(m){ window.__confirms.push(String(m)); return !(window.__no && new RegExp(window.__no).test(m)); };
  window.prompt=function(m){ window.__prompts.push(String(m)); return window.__resp.length ? window.__resp.shift() : null; };
  const ses=()=>({ data:{ session: JSON.parse(sessionStorage.getItem(KEY)) }, error:null });
  const auth={ getSession: async()=>ses(), onAuthStateChange: ()=>({ data:{ subscription:{ unsubscribe(){} } } }), refreshSession: async()=>ses(), signOut: async()=>({}) };
  const chan={ on(){ return chan; }, subscribe(){ return chan; }, unsubscribe(){ return Promise.resolve('ok'); }, send(){ return Promise.resolve('ok'); } };
  window.supabase={ createClient:()=>({ auth, channel:()=>chan, removeChannel:()=>Promise.resolve('ok'), removeAllChannels:()=>Promise.resolve([]), getChannels:()=>[], realtime:{ setAuth(){} }, storage:{ from:()=>({}) } }) };
})();`;
const id = (n) => 'ce000000-0000-4000-8000-0000000000' + String(n).padStart(2, '0');
const P = (n, cama, nombre, mas) => Object.assign({ id: id(n), cama, exp: '26-900' + String(n).padStart(2, '0'), nombre, esp: 'CG', estado: 'ESTABLE', dx: 'DX ' + n, edad: String(30 + n), ingreso: '2026-12-01', seccion: 'PISO', adscrito: '', residente: '' }, mas || {});
const clon = (x) => JSON.parse(JSON.stringify(x));
let seq = 0; const ts = () => new Date(Date.now() + (seq++)).toISOString();
// Nube de mentira que guarda lo que recibe: una fila por cama (409 si está ocupada), upsert por exp+cama, notas en cascada.
const nube = (pts, archivo, notas) => {
  const N = { pts: clon(pts), arch: clon(archivo || []), notas: {}, sinRed: false, calls: [] };
  N.pts.forEach(p => { N.notas[p.id] = Object.assign({ patient_id: p.id, app: '', pendientes: '', checklist: {}, lab_history: [], imagen_history: [], updated_at: ts() }, (notas || {})[p.id] || {}); });
  N.fila = (cama) => N.pts.filter(p => p.cama === cama);
  N.atender = async (route) => {
    if (N.sinRed) return route.abort('internetdisconnected');
    const req = route.request(), u = new URL(req.url()), m = req.method(), q = u.searchParams, tabla = u.pathname.split('/').pop();
    let body = null; try { body = JSON.parse(req.postData() || 'null'); } catch (_) {}
    if (m !== 'GET') N.calls.push({ m, tabla, q: u.search, body });
    const json = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
    const filtra = (arr) => arr.filter(r => ['id', 'exp', 'cama', 'patient_id'].every(c => { const v = q.get(c); return !v || (v.startsWith('eq.') ? String(r[c]) === v.slice(3) : v.startsWith('in.(') ? v.slice(4, -1).replace(/"/g, '').split(',').includes(String(r[c])) : true); }));
    const choca = (r, yo) => N.pts.some(x => x !== yo && x.cama === r.cama);
    if (tabla === 'patients') {
      if (m === 'GET') return json(200, clon(filtra(N.pts)));
      if (m === 'POST') { const out = []; for (const r of [].concat(body)) { let x = N.pts.find(y => y.exp === r.exp && y.cama === r.cama);
        if (!x && choca(r)) return json(409, { code: '23505', message: 'duplicate key value violates unique constraint "patients_cama"' });
        if (!x) { x = { id: id(50 + (seq++ % 49)) }; N.pts.push(x); } Object.assign(x, clon(r)); out.push(clon(x)); } return json(201, out); }
      if (m === 'PATCH') { const f = filtra(N.pts); if (body.cama && f.some(x => choca(body, x))) return json(409, { code: '23505', message: 'duplicate key' }); f.forEach(x => Object.assign(x, clon(body))); return json(200, clon(f)); }
      if (m === 'DELETE') { const f = filtra(N.pts); N.pts = N.pts.filter(x => !f.includes(x)); f.forEach(x => { delete N.notas[x.id]; }); return json(200, []); }
    }
    if (tabla === 'notes') {
      if (m === 'GET') return json(200, clon(filtra(Object.values(N.notas))));
      if (m === 'DELETE') { filtra(Object.values(N.notas)).forEach(r => { delete N.notas[r.patient_id]; }); return json(200, []); }
      const arr = m === 'PATCH' ? filtra(Object.values(N.notas)).map(r => Object.assign({}, body, { patient_id: r.patient_id })) : [].concat(body);
      if (arr.some(r => !N.pts.some(p => p.id === r.patient_id))) return json(409, { code: '23503', message: 'violates foreign key constraint "notes_patient_id_fkey"' });
      return json(201, arr.map(r => clon(N.notas[r.patient_id] = Object.assign(N.notas[r.patient_id] || {}, clon(r), { updated_at: ts() }))));
    }
    if (tabla === 'archive') {
      if (m === 'GET') return json(200, clon(filtra(N.arch)));
      if (m === 'POST') { const a = Object.assign({ id: 700 + (seq++), archived_at: ts() }, clon([].concat(body)[0])); N.arch.push(a); return json(201, [a]); }
      if (m === 'DELETE') { const f = filtra(N.arch); N.arch = N.arch.filter(x => !f.includes(x)); return json(200, []); }
    }
    return json(200, []);
  };
  return N;
};
const deBaja = (n, p, nota) => ({ id: n, archived_at: '2026-12-20T10:00:00Z', patient_data: Object.assign({}, p, { id: undefined, _supa_id: p.id }), note_data: Object.assign({ labs: {}, checklist: {} }, nota || {}) });
(async () => {
  const browser = await launch(); const errors = [];
  let pass = 0, fail = 0; const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x !== undefined ? ' :: ' + JSON.stringify(x).slice(0, 900) : '')); } };
  const listo = (pg, n) => pg.waitForFunction((k) => typeof patients !== 'undefined' && patients.length >= k && Object.keys(noteData).length >= k, n, { timeout: 30000 });
  const abrir = async (N, vp) => {
    const ctx = await browser.newContext({ viewport: vp || { width: 1180, height: 820 }, timezoneId: 'America/Mexico_City' });
    const pg = await ctx.newPage(); pg.on('pageerror', e => errors.push(String((e && e.stack) || e).slice(0, 300)));
    await pg.route('**/vendor/supabase*', r => r.abort()); await pg.route('**/rest/v1/**', N.atender); await pg.addInitScript(MOCK);
    await pg.goto(BASE_URL + '/index.html', { waitUntil: 'load', timeout: 90000 }); await listo(pg, N.pts.length); await pg.waitForTimeout(1200);
    return pg;
  };
  const esperar = async (fn, ms) => { for (let t = 0; t < (ms || 15000); t += 200) { if (await fn()) return true; await new Promise(r => setTimeout(r, 200)); } return false; };
  const limpia = (pg, no, resp) => pg.evaluate(([n, r]) => { window.__alerts.length = window.__confirms.length = window.__prompts.length = 0; window.__no = n; window.__resp = r || []; }, [no || null, resp || []]);
  const avisos = (pg) => pg.evaluate(() => ({ a: window.__alerts.slice(), c: window.__confirms.slice(), p: window.__prompts.slice() }));
  const censo = (pg) => pg.evaluate(() => patients.map(p => p.cama + '|' + p.exp + '|' + p.nombre).sort());
  const cola = (pg) => pg.evaluate(() => outboxLoad().map(x => x.type + ':' + (x.key || (x.patient && x.patient.cama))));
  const correr = async (nombre, fn) => { try { await fn(); } catch (e) { check(nombre + ' (el bloque terminó)', false, String(e).slice(0, 300)); } };
  const bloques = {};   // cada uno con su nube y su página; al final corren en tres filas a la vez

  // ── C1 · indicaciones: palabras que el Doc pone junto al nombre
  bloques.C1 = () => correr('C1', async () => {
    const N = nube([P(1, '3-401', 'GARCIA FICTICIO JUAN CARLOS'), P(2, '3-402', 'MORA FICTICIO JUAN'), P(3, '3-403', 'FICTICIO NEUTRO UNO')]);
    const pg = await abrir(N);
    const doc = (cama, nom, dieta, f) => ['INDICACIONES MÉDICAS CIRUGÍA GENERAL', nom + ' | EXP 26-90001 | CAMA ' + cama, 'FECHA ' + f, '', 'DIETA:', dieta, ''].join('\n');
    const ver = (n, bloques) => pg.evaluate(([i, t]) => {
      localStorage.removeItem('pl_ind_v23_blocks'); PLIndicaciones.importPasted(t);
      const p = patients.find(x => x.exp === '26-9000' + i), b = PLIndicaciones.getForPatient(p), d = document.createElement('div'); d.innerHTML = renderIndicacionesSection(p, getNote(pid(p)), pid(p)) || '';
      const c = d.querySelector('.ind-content');
      return { n: PLIndicaciones.loadBlocks().length, dieta: b && JSON.stringify(b.DIETA), aviso: b && b._matchWarn, metodo: b && b._matchMethod, nombre: b && b.nombre, visible: !!c && c.style.display !== 'none' ? c.textContent : '' };
    }, [n, bloques.join('\n')]);
    const viejo = doc('3-401', 'GARCIA FICTICIO JUAN CARLOS', 'AYUNO VIEJO', '20/12/2026'), mal = [];
    for (const nom of ['GARCIA FICTICIO JUAN CARLOS MASCULINO DE 54 AÑOS', 'GARCIA FICTICIO JUAN CARLOS MASCULINO | 54 AÑOS', 'PACIENTE GARCIA FICTICIO JUAN CARLOS',
      'GARCIA FICTICIO JUAN CARLOS HOMBRE DE 54 AÑOS', 'HOMBRE GARCIA FICTICIO JUAN CARLOS', 'DATOS GARCIA FICTICIO JUAN CARLOS', 'GARCIA FICTICIO JUAN CARLOS IDENTIFICADO']) {
      const dos = await ver(1, [doc('3-401', nom, 'BLANDA NUEVA', '21/12/2026'), viejo]), uno = await ver(1, [doc('3-401', nom, 'BLANDA NUEVA', '21/12/2026')]);
      if (dos.n !== 2 || dos.aviso || !/BLANDA NUEVA/.test(dos.visible) || uno.aviso || !/BLANDA NUEVA/.test(uno.visible)) mal.push({ nom, dos, uno });
    }
    check('C1 con «MASCULINO…», «PACIENTE», «HOMBRE…», «DATOS» o «IDENTIFICADO» junto al nombre sale el bloque de HOY (no el de ayer) y, si es el único, se ve sin aviso', !mal.length, mal);
    const sr = [await ver(1, [doc('3-401', 'JUAN GARCIA FICTICIO (AISLADO)', 'BLANDA', '21/12/2026')]), await ver(1, [doc('3-401', 'SR. JUAN GARCIA FICTICIO', 'BLANDA', '21/12/2026')]), await ver(1, [doc('3-401', 'GARCIA FICTICIO JUAN HOMBRE DE 54 AÑOS', 'BLANDA', '21/12/2026')])];
    check('C1b «(AISLADO)», «SR.» u «HOMBRE DE…» con un nombre de pila menos: el único bloque se ve', sr.every(x => !x.aviso && /BLANDA/.test(x.visible)), sr);
    const otra = [await ver(2, [doc('3-402', 'MORA FICTICIO MARIA', 'AJENA', '21/12/2026')]), await ver(2, [doc('3-402', 'MORA FICTICIO MARIA FEMENINO DE 30 AÑOS', 'AJENA', '21/12/2026')])];
    check('C1c mismos apellidos y otro nombre de pila: sigue oculto y con aviso', otra.every(x => x.aviso === true && !/AJENA/.test(x.visible)), otra);
    const rn = []; for (const n of ['RN DE MORA FICTICIO JUAN', 'HIJO DE MORA FICTICIO JUAN', 'RECIEN NACIDO MORA FICTICIO JUAN HOMBRE', 'DESCONOCIDO MORA FICTICIO HOMBRE', 'MORA FICTICIO PEDRO HOMBRE DE 30 AÑOS']) rn.push(await ver(2, [doc('3-402', n, 'AJENA', '21/12/2026')]));
    check('C1d RN, HIJO, DESCONOCIDO u otro nombre de pila con «HOMBRE»: siguen siendo otra persona', rn.every(x => x.aviso === true && !/AJENA/.test(x.visible)), rn);
    await pg.context().close();
  });

  // ── C2 · Papelera
  bloques.C2 = () => correr('C2', async () => {
    const D1 = P(1, '3-411', 'DESCONOCIDO MASCULINO', { edad: '30' }), H1 = P(2, '3-412', 'FICTICIO JUAN GARCIA', { edad: '25' }), X1 = P(3, '3-413', 'FICTICIO REPETIDO TRES'), O1 = P(4, '3-414', 'FICTICIO OCUPANTE CUATRO');
    const N = nube([D1, H1, X1, O1], [
      deBaja(601, P(21, '3-421', 'DESCONOCIDO MASCULINO', { edad: '70' }), { pendientes: 'PEND DEL DESCONOCIDO' }),
      deBaja(602, P(22, '3-412', 'FICTICIO JUAN GARCIA', { edad: '80' }), { pendientes: 'PEND DEL HOMONIMO' }),
      deBaja(603, Object.assign(P(3, '3-433', 'FICTICIO REPETIDO TRES')), { pendientes: 'PEND DE LA COPIA' }),
      deBaja(604, P(24, '3-424', 'FICTICIO UNICO CINCO')),
      deBaja(605, P(25, '3-414', 'FICTICIO SINCAMA SEIS')),
      deBaja(606, P(26, '3-426', 'FICTICIO ENNUBE SIETE'))], { [id(3)]: { pendientes: 'PEND VIGENTES' } });
    const pg = await abrir(N);
    await pg.evaluate(() => { setView('papelera'); Array.from(document.querySelectorAll('#view-papelera button')).find(b => /syncArchiveFromCloud/.test(b.getAttribute('onclick') || '')).click(); }); await pg.waitForFunction(() => archivados.length === 6, null, { timeout: 20000 });
    const restaurar = async (exp, no, resp) => { await limpia(pg, no, resp); await pg.evaluate((e) => { if (currentView !== 'papelera') setView('papelera'); restaura(archivados.findIndex(a => a.exp === e)); function restaura(i) { const b = Array.from(document.querySelectorAll('#view-papelera button')).find(x => (x.getAttribute('onclick') || '') === 'restorePatient(' + i + ')'); if (b) b.click(); else restorePatient(i); } }, exp); await pg.waitForTimeout(1500); return avisos(pg); };
    const enPap = (exp) => pg.evaluate((e) => archivados.some(a => a.exp === e), exp);
    let v = await restaurar('26-90003'), c = await censo(pg);
    check('C2 quien ya está en el censo (mismo expediente) no se duplica y su copia se queda en la Papelera, aquí y en la nube', c.filter(x => /REPETIDO TRES/.test(x)).length === 1 && await enPap('26-90003') && N.arch.some(a => a.id === 603) && N.notas[id(3)].pendientes === 'PEND VIGENTES' && v.a.some(a => /ya está en el censo.*3-413/.test(a)), { v, c });
    v = await restaurar('26-90021', 'OTRA persona'); c = await censo(pg);
    check('C3 «DESCONOCIDO» con otro expediente: pregunta (con cama, expediente y edad de los dos) y al cancelar no cambia nada', v.c.some(x => /3-411/.test(x) && /26-90001/.test(x) && /26-90021/.test(x) && /70/.test(x)) && c.length === 4 && await enPap('26-90021') && !v.a.length, { v, c });
    v = await restaurar('26-90021'); await esperar(() => N.fila('3-421').length === 1 && Object.values(N.notas).some(n => /DESCONOCIDO/.test(n.pendientes)));
    check('C3b al aceptar se restaura en su cama, sube con su nota y el otro DESCONOCIDO queda intacto', N.fila('3-421').length === 1 && N.fila('3-421')[0].exp === '26-90021' && (N.notas[N.fila('3-421')[0].id] || {}).pendientes === 'PEND DEL DESCONOCIDO' && N.fila('3-411')[0].exp === '26-90001' && !(await enPap('26-90021')), { v, p: N.pts });
    v = await restaurar('26-90022', null, ['3-422']); await esperar(() => N.fila('3-422').length === 1 && Object.values(N.notas).some(n => /HOMONIMO/.test(n.pendientes)));
    check('C4 homónimo cuya cama ocupa el otro: tras confirmar pide otra cama y los dos quedan, cada uno con su nota', v.p.length === 1 && /3-412/.test(v.p[0]) && N.fila('3-412').length === 1 && N.fila('3-412')[0].exp === '26-90002' && N.fila('3-422').length === 1 && N.notas[N.fila('3-422')[0].id].pendientes === 'PEND DEL HOMONIMO' && !N.notas[id(2)].pendientes, { v, p: N.pts });
    v = await restaurar('26-90025', null, ['3-413']); c = await censo(pg);
    check('C5 su cama la tiene otra persona y la que se escribe también: no se restaura', v.p.length === 1 && v.a.some(a => /también está ocupada/.test(a)) && await enPap('26-90025') && !c.some(x => /SINCAMA/.test(x)), { v, c });
    v = await restaurar('26-90025', null, ['3-425']); await esperar(() => N.fila('3-425').length === 1);
    check('C5b con una cama libre sí', N.fila('3-425').length === 1 && N.fila('3-414')[0].exp === '26-90004', N.pts);
    N.pts.push(P(26, '3-436', 'FICTICIO ENNUBE SIETE'));
    v = await restaurar('26-90026');
    check('C6 otro equipo ya lo tiene en el censo (este aún no lo ve): no se duplica en la nube', N.pts.filter(p => p.exp === '26-90026').length === 1 && await enPap('26-90026') && v.a.some(a => /3-436/.test(a)), { v });
    v = await restaurar('26-90024'); await esperar(() => N.fila('3-424').length === 1 && !N.arch.some(a => a.id === 604));
    check('C7 nombre único: se restaura sin preguntas de más y la copia de la nube se retira al subir', v.c.length === 1 && !v.p.length && N.fila('3-424').length === 1 && !N.arch.some(a => a.id === 604) && N.arch.some(a => a.id === 603), { v, a: N.arch.map(a => a.id) });
    // «Es OTRA persona»: el que se quitó como duplicado y no lo era se recupera
    await limpia(pg); await pg.evaluate(() => { setView('piso'); removeDupByIndex(patients.findIndex(p => p.exp === '26-90022')); });
    await esperar(() => N.fila('3-422').length === 0 && N.arch.some(a => a.patient_data.exp === '26-90022' && a.id !== 602));
    const arch = N.arch.find(a => a.patient_data.exp === '26-90022' && a.id !== 602);
    check('C8 quitar un duplicado lo deja antes en la Papelera (aquí y en la nube) con su nota', !N.fila('3-422').length && !!arch && arch.note_data.pendientes === 'PEND DEL HOMONIMO' && N.fila('3-412').length === 1, { a: N.arch.length, p: N.pts.map(p => p.cama) });
    v = await restaurar('26-90022'); await esperar(() => N.fila('3-422').length === 1 && (N.notas[N.fila('3-422')[0].id] || {}).pendientes);
    check('C8b y desde ahí se recupera aunque se llame igual que otro del censo', N.fila('3-422').length === 1 && (N.notas[N.fila('3-422')[0].id] || {}).pendientes === 'PEND DEL HOMONIMO', { v });
    await pg.context().close();
  });

  // ── C10 · ✏️ Editar y ＋ Agregar en una cama ocupada
  bloques.C10 = () => correr('C10', async () => {
    const N = nube([P(1, '3-441', 'FICTICIO MODAL UNO'), P(2, 'UCI AIS', 'FICTICIO MODAL DOS'), P(3, '3-443', 'FICTICIO MODAL TRES'), P(4, 'EXT (26-90004)', 'FICTICIO MODAL CUATRO')]);
    const pg = await abrir(N);
    const editar = async (exp, campos) => { await limpia(pg); await pg.evaluate(([e, c]) => { openEditModal(pid(patients.find(p => p.exp === e))); Object.keys(c).forEach(k => { document.getElementById('mf-' + k).value = c[k]; }); document.getElementById('modal-save-btn').click(); }, [exp, campos]); await pg.waitForTimeout(1200); const v = await avisos(pg); await pg.evaluate(() => closeModal()); return v; };
    const agregar = async (campos) => { await limpia(pg); await pg.evaluate((c) => { openAddModal(); Object.keys(c).forEach(k => { document.getElementById('mf-' + k).value = c[k]; }); document.getElementById('modal-save-btn').click(); }, Object.assign({ esp: 'CG' }, campos)); await pg.waitForTimeout(1200); const v = await avisos(pg); await pg.evaluate(() => closeModal()); return v; };
    const camaDe = (exp) => pg.evaluate((e) => (patients.find(p => p.exp === e) || {}).cama, exp);
    let v = await editar('26-90003', { cama: '3-441' });
    check('C10 ✏️ Editar a una cama ocupada: avisa quién la tiene y no cambia nada ni deja cola', v.a.some(a => /3-441/.test(a) && /MODAL UNO/.test(a)) && await camaDe('26-90003') === '3-443' && N.fila('3-441').length === 1 && !(await cola(pg)).length, { v, q: await cola(pg) });
    v = await editar('26-90003', { cama: 'UCI AIS' });
    check('C11 ✏️ Editar a UCI/UTI sin número ocupada («UCI AIS»): también avisa', v.a.some(a => /UCI AIS/.test(a) && /MODAL DOS/.test(a)) && await camaDe('26-90003') === '3-443' && !(await cola(pg)).length, { v, cama: await camaDe('26-90003'), q: await cola(pg) });
    v = await editar('26-90002', { dx: 'DX CORREGIDO' }); await esperar(() => N.fila('UCI AIS')[0].dx === 'DX CORREGIDO');
    check('C11b el ocupante de «UCI AIS» sí se puede editar sin cambiar de cama', !v.a.length && N.fila('UCI AIS')[0].dx === 'DX CORREGIDO', { v });
    v = await agregar({ cama: '3-441', exp: '26-90031', nombre: 'FICTICIO NUEVO OCHO' });
    check('C12 ＋ Agregar en una cama ocupada no crea la tarjeta', v.a.some(a => /MODAL UNO/.test(a)) && !(await camaDe('26-90031')) && !(await cola(pg)).length, { v });
    v = await agregar({ cama: 'UCI AIS', exp: '26-90033', nombre: 'FICTICIO NUEVO DIEZ' });
    check('C12b ＋ Agregar en «UCI AIS» ocupada: también avisa y no crea la tarjeta', v.a.some(a => /MODAL DOS/.test(a)) && !(await camaDe('26-90033')) && !(await cola(pg)).length && N.fila('UCI AIS').length === 1, { v, q: await cola(pg) });
    v = await agregar({ cama: 'UCI AIS', exp: '26-90003', nombre: 'FICTICIO MODAL TRES' });
    check('C13 ＋ Agregar con el expediente de alguien del censo y «UCI AIS» ocupada: no ofrece moverlo ahí', v.a.some(a => /MODAL DOS/.test(a)) && !v.c.some(c => /Moverlo/.test(c)) && await camaDe('26-90003') === '3-443', { v });
    v = await agregar({ cama: 'EXT', exp: '26-90032', nombre: 'FICTICIO NUEVO NUEVE' }); await esperar(() => N.fila('EXT (26-90032)').length === 1);
    check('C14 en EXT caben varios: se agrega y sube', !v.a.length && N.fila('EXT (26-90032)').length === 1 && N.fila('EXT (26-90004)').length === 1, { v, p: N.pts.map(p => p.cama) });
    const varios = []; for (const c of [{ cama: 'PASILLO', exp: '26-90034' }, { cama: 'PASILLO', exp: '26-90035' }, { cama: '', exp: '26-90036' }, { cama: 'UCI B', exp: '26-90037' }]) varios.push((await agregar(Object.assign({ nombre: 'FICTICIO VARIOS ' + c.exp.slice(-2) }, c))).a.length);
    const pone = ['PASILLO (26-90034)', 'PASILLO (26-90035)', 'SIN CAMA (26-90036)', 'UCI B'];
    check('C14a dos en PASILLO, uno sin cama y una UCI libre: se agregan sin aviso y suben', await esperar(() => pone.every(c => N.fila(c).length === 1)) && varios.every(n => !n), { varios, p: N.pts.map(p => p.cama) });
    v = await editar('26-90003', { cama: 'EXT' }); await esperar(() => N.fila('EXT (26-90003)').length === 1);
    check('C14b y ✏️ Editar a EXT o a una cama libre sigue funcionando', !v.a.length && N.fila('EXT (26-90003)').length === 1 && !!(await editar('26-90003', { cama: '3-443' })) && await esperar(() => N.fila('3-443').length === 1), { v, p: N.pts.map(p => p.cama) });
    await pg.context().close();
  });

  // ── C20 · quitar duplicados
  bloques.C20 = () => correr('C20', async () => {
    const N = nube([P(1, '3-451', 'FICTICIO REAL UNO'), P(2, '3-452', 'FICTICIO DOBLE DOS'), P(3, '3-453', 'FICTICIO DOBLE DOS', { exp: '26-90092' })], [], { [id(1)]: { pendientes: 'PEND DEL REAL' } });
    const pg = await abrir(N);
    N.sinRed = true;
    // Tarjeta que nunca subió, de la misma persona; en el aviso se le corrigen expediente y cama y luego se elimina.
    await pg.evaluate(() => { const p = { cama: '3-459', exp: '26-90091', nombre: 'FICTICIO REAL UNO', esp: 'CG', edad: 31, estado: 'ESTABLE', dx: 'DX', ingreso: '' }; patients.push(p); noteData[pid(p)] = Object.assign(defaultData(), { pendientes: 'PEND DEL REPETIDO' }); saveNote(pid(p), noteData[pid(p)]); _savePtsImmediate(p); renderView(); });
    await pg.waitForTimeout(2500); await limpia(pg);
    const paso = await pg.evaluate(async () => {
      const boton = (re) => Array.from(document.querySelectorAll('button')).find(b => re.test(b.getAttribute('onclick') || ''));
      const idx = patients.findIndex(p => p.exp === '26-90091'), g = boton(new RegExp("saveDupInlineEdit\\('[^']+'," + idx + "\\)")); if (!g) return { sinBoton: 1 };
      const uid = /'([^']+)'/.exec(g.getAttribute('onclick'))[1];
      document.getElementById('dup-fld-' + uid + '-exp').value = '26-90001'; document.getElementById('dup-fld-' + uid + '-cama').value = '3-451'; g.click();
      await new Promise(r => setTimeout(r, 1500));
      const i2 = patients.findIndex(p => p.exp === '26-90001' && !p._supa_id), e = boton(new RegExp('removeDupByIndex\\(' + i2 + '\\)')); if (!e) return { sinEliminar: 1, i2 };
      e.click(); return { ok: 1, n: patients.filter(p => /REAL UNO/.test(p.nombre)).length };
    });
    await pg.waitForTimeout(1500); const q20 = await cola(pg);
    N.sinRed = false; await pg.evaluate(() => { window.dispatchEvent(new Event('online')); return flushOutbox(); }); await pg.waitForTimeout(3500);
    check('C20 eliminar una tarjeta sin subir con el expediente y la cama del paciente real no borra al real ni su nota', paso.ok === 1 && paso.n === 1 && N.pts.some(p => p.id === id(1) && p.cama === '3-451') && (N.notas[id(1)] || {}).pendientes === 'PEND DEL REAL' && !N.calls.some(c => c.m === 'DELETE' && c.tabla === 'patients'), { paso, q20, del: N.calls.filter(c => c.m === 'DELETE'), p: N.pts });
    check('C20b y lo que traía la tarjeta eliminada queda en la Papelera', await pg.evaluate(() => archivados.some(a => (a._note || {}).pendientes === 'PEND DEL REPETIDO')) && await esperar(() => N.arch.some(a => a.note_data.pendientes === 'PEND DEL REPETIDO')), N.arch);
    check('C20c la tarjeta eliminada no vuelve como otro paciente con su cama de antes', !N.pts.some(p => p.exp === '26-90091' || p.cama === '3-459') && !(await censo(pg)).some(x => /3-459|26-90091/.test(x)), { q20, p: N.pts.map(p => p.cama + '|' + p.exp), c: await censo(pg) });
    // Duplicado que sí está en la nube, quitado sin red: se va al volver la red.
    N.sinRed = true; await pg.evaluate(() => removeDupByIndex(patients.findIndex(p => p.exp === '26-90092'))); await esperar(async () => (await cola(pg)).some(x => /^delete_patient/.test(x)), 20000);
    const q21 = await cola(pg), antes = N.fila('3-453').length; N.sinRed = false;
    await pg.evaluate(() => { window.dispatchEvent(new Event('online')); }); await esperar(() => !N.fila('3-453').length);   // solo el aviso de red, como en el piso
    await pg.reload({ waitUntil: 'load' }); await listo(pg, 2); await pg.waitForTimeout(1500);
    check('C21 quitar un duplicado sin red: espera en la cola, al volver se borra solo ese y no reaparece al recargar; copia en la Papelera', antes === 1 && q21.some(x => /^delete_patient/.test(x)) && !N.fila('3-453').length && N.fila('3-452').length === 1 && N.arch.some(a => a.patient_data.exp === '26-90092') && !(await censo(pg)).some(x => /26-90092/.test(x)), { antes, q21, p: N.pts.map(p => p.cama + p.exp), c: await censo(pg) });
    // Dos tarjetas de la MISMA fila: solo se quita la tarjeta.
    await pg.evaluate(() => { patients.push(Object.assign({}, patients.find(p => p.exp === '26-90001'))); removeDupByIndex(patients.length - 1); }); await pg.waitForTimeout(1500);
    check('C22 dos tarjetas de la misma fila: se quita la repetida y la fila de la nube se queda', N.pts.some(p => p.id === id(1)) && (await censo(pg)).filter(x => /26-90001/.test(x)).length === 1, await censo(pg));
    await pg.context().close();
  });

  // ── C23 · formulario del aviso de duplicados
  const botonDup = (pg, exp, campos) => pg.evaluate(([e, c]) => { const i = patients.findIndex(p => p.exp === e), g = Array.from(document.querySelectorAll('button')).find(b => new RegExp("saveDupInlineEdit\\('[^']+'," + i + "\\)").test(b.getAttribute('onclick') || '')); if (!g) return 'sin botón'; const uid = /'([^']+)'/.exec(g.getAttribute('onclick'))[1]; Object.keys(c).forEach(k => { document.getElementById('dup-fld-' + uid + '-' + k).value = c[k]; }); g.click(); return ''; }, [exp, campos]);
  bloques.C23 = () => correr('C23', async () => {
    const N = nube([P(1, '3-456', 'FICTICIO REAL UNO')]); const pg = await abrir(N); N.sinRed = true;
    await pg.evaluate(() => { openAddModal(); const s = (k, v) => { document.getElementById('mf-' + k).value = v; }; s('cama', '3-457'); s('exp', '26-90093'); s('nombre', 'FICTICIO REAL UNO'); s('esp', 'CG'); document.getElementById('modal-save-btn').click(); }); await pg.waitForTimeout(1000);
    await pg.evaluate(() => { const k = pid(patients.find(p => p.exp === '26-90093')), nd = getNote(k); nd.pendientes = 'PEND SIN RED'; nd.checklist.dieta = 'BLANDA'; if (!_dirtyFields[k]) _dirtyFields[k] = new Set(); ['pendientes', 'checklist'].forEach(f => _dirtyFields[k].add(f)); _saveNoteNow(k, nd); }); await pg.waitForTimeout(2500);
    const b = await botonDup(pg, '26-90093', { exp: '26-90094', cama: '3-458' }); await pg.waitForTimeout(2000); const q = await cola(pg);
    N.sinRed = false; await pg.evaluate(() => { window.dispatchEvent(new Event('online')); return flushOutbox(); }); const n = () => (N.fila('3-458')[0] && N.notas[N.fila('3-458')[0].id]) || {}; await esperar(() => n().pendientes); await pg.waitForTimeout(3000);
    check('C23 corregir expediente y cama de una tarjeta sin subir: sube UNA fila, con lo corregido y su nota completa', !b && N.pts.length === 2 && N.fila('3-458').length === 1 && N.fila('3-458')[0].exp === '26-90094' && n().pendientes === 'PEND SIN RED' && (n().checklist || {}).dieta === 'BLANDA' && (await censo(pg)).length === 2, { b, q, p: N.pts.map(p => p.cama + '|' + p.exp), n: n(), c: await censo(pg) });
    await pg.context().close();
  });
  bloques.C24 = () => correr('C24', async () => {
    const N = nube([P(1, '3-402', 'FICTICIO DOBLE DOS'), P(2, '3-403', 'FICTICIO DOBLE DOS'), P(3, '3-404', 'FICTICIO CUATRO SOLO')]); const pg = await abrir(N); await limpia(pg);
    const b = await botonDup(pg, '26-90002', { cama: '3-404' }); await pg.waitForTimeout(1500); const v = await avisos(pg);
    check('C24 aviso de duplicados: cambiar a la cama de otra persona avisa y no cambia nada', !b && v.a.some(a => /3-404/.test(a) && /CUATRO SOLO/.test(a)) && (await censo(pg)).some(x => /^3-403\|26-90002/.test(x)) && !(await cola(pg)).length && N.fila('3-404').length === 1, { b, v, c: await censo(pg), q: await cola(pg) });
    await limpia(pg); const b2 = await botonDup(pg, '26-90002', { cama: '3-405', dx: 'DX CORREGIDO' }); await esperar(() => N.fila('3-405').length === 1);
    check('C24b y a una cama libre sí, con los demás datos', !b2 && !(await avisos(pg)).a.length && N.fila('3-405').length === 1 && N.fila('3-405')[0].dx === 'DX CORREGIDO' && !N.fila('3-403').length, { b2, p: N.pts });
    await pg.context().close();
  });
  // ── C25 · quitado y restaurado sin red, con la baja lenta al volver (la recarga trae la fila que se está borrando)
  bloques.C25 = () => correr('C25', async () => {
    const N = nube([P(1, '3-406', 'FICTICIO BASE UNO'), P(2, '3-407', 'FICTICIO VUELVE DOS')], [], { [id(2)]: { pendientes: 'PEND DOS' } }), at = N.atender;
    N.atender = async (r) => { if (!N.sinRed && r.request().method() === 'DELETE' && /\/patients/.test(r.request().url())) await new Promise(x => setTimeout(x, 1200)); return at(r); };
    const pg = await abrir(N); N.sinRed = true;
    await pg.evaluate(() => removeDupByIndex(patients.findIndex(p => p.exp === '26-90002'))); const baja = await esperar(async () => (await cola(pg)).some(x => /^delete_patient/.test(x)), 20000);
    await pg.evaluate(() => restorePatient(archivados.findIndex(a => a.exp === '26-90002'))); await esperar(async () => { const q = await cola(pg); return q.some(x => /^patient/.test(x)) && q.some(x => /^note/.test(x)); }, 20000); const q = await cola(pg);
    N.sinRed = false; await pg.evaluate(() => { window.dispatchEvent(new Event('online')); return flushOutbox(); });
    const nota = () => (N.fila('3-407')[0] && N.notas[N.fila('3-407')[0].id]) || {}; await esperar(() => N.fila('3-407').some(p => p.id !== id(2)) && nota().pendientes, 20000); await pg.waitForTimeout(2000);
    await pg.reload({ waitUntil: 'load' }); await listo(pg, 2); await pg.waitForTimeout(1000);
    check('C25 quitado y restaurado sin red: al volver, la baja lenta no borra al restaurado ni su nota', baja && N.fila('3-407').length === 1 && nota().pendientes === 'PEND DOS' && (await censo(pg)).some(x => /26-90002/.test(x)), { q, p: N.pts.map(p => p.id.slice(-2) + p.cama), n: nota().pendientes, calls: N.calls.map(c => c.m + ' ' + c.tabla) });
    await pg.context().close();
  });

  // ── C30 · paciente creado sin red al que se le cambia la cama antes de subir
  bloques.C30 = () => correr('C30', async () => {
    const N = nube([P(1, '3-461', 'FICTICIO BASE UNO')]); const pg = await abrir(N); N.sinRed = true;
    await pg.evaluate(() => { openAddModal(); const s = (k, v) => { document.getElementById('mf-' + k).value = v; }; s('cama', '3-462'); s('exp', '26-90041'); s('nombre', 'FICTICIO SINRED DIEZ'); s('esp', 'CG'); document.getElementById('modal-save-btn').click(); });
    await pg.waitForTimeout(1200);
    await pg.evaluate(() => { const k = pid(patients.find(p => p.exp === '26-90041')), nd = getNote(k); nd.pendientes = 'PEND SIN RED'; nd.manejo = 'MANEJO SIN RED'; nd.checklist.dieta = 'BLANDA'; if (!_dirtyFields[k]) _dirtyFields[k] = new Set(); ['pendientes', 'manejo', 'checklist'].forEach(f => _dirtyFields[k].add(f)); _saveNoteNow(k, nd); });
    await pg.waitForTimeout(3000);
    await pg.evaluate(() => { openEditModal(pid(patients.find(p => p.exp === '26-90041'))); document.getElementById('mf-cama').value = '3-463'; document.getElementById('modal-save-btn').click(); });
    await pg.waitForTimeout(3000);
    const q = await cola(pg); N.sinRed = false;
    await pg.evaluate(() => { window.dispatchEvent(new Event('online')); return flushOutbox(); }); await esperar(() => N.fila('3-463').length === 1 && (N.notas[N.fila('3-463')[0].id] || {}).pendientes); await pg.waitForTimeout(2500);
    const n = N.fila('3-463')[0] && N.notas[N.fila('3-463')[0].id] || {};
    check('C30 alta sin red y cambio de cama con ✏️ Editar: sube UN paciente en la cama nueva con su nota completa', N.pts.filter(p => p.exp === '26-90041').length === 1 && N.fila('3-463').length === 1 && n.pendientes === 'PEND SIN RED' && n.manejo === 'MANEJO SIN RED' && (n.checklist || {}).dieta === 'BLANDA', { q, n, p: N.pts.map(p => p.cama) });
    check('C30b cola vacía y en pantalla una sola tarjeta', await esperar(async () => !(await cola(pg)).length, 20000) && (await censo(pg)).filter(x => /26-90041/.test(x)).length === 1, { q: await cola(pg), c: await censo(pg) });
    await pg.context().close();
  });

  // ── C40 · búsqueda, filtros, tablero y teléfono
  bloques.C40 = () => correr('C40', async () => {
    const N = nube([P(1, '3-471', 'PÉREZ FICTICIO ANA MARIA', { esp: 'CG' }), P(2, '3-472', 'LOPEZ FICTICIO ANA', { esp: 'URO' }), P(3, '3-473', 'PEREZ FICTICIO BRUNO', { esp: 'CG' }), P(4, '3-474', 'FICTICIO RUIZ CARLA', { esp: 'URO' })]);
    const pg = await abrir(N);
    await pg.evaluate(() => setView('census')); await pg.waitForTimeout(500);
    const visibles = () => pg.evaluate(() => patients.filter(p => document.getElementById('view-census').textContent.includes(p.nombre)).map(p => p.cama).sort().join(','));
    const buscar = async (t) => { await pg.evaluate((x) => { const s = document.getElementById('search'); s.value = x; s.dispatchEvent(new Event('input', { bubbles: true })); }, t); await pg.waitForTimeout(500); return visibles(); };
    const b = { a: await buscar('ana perez'), b: await buscar('Bruno  3-473'), c: await buscar('ficticio ana'), d: await buscar('26-90004 carla'), e: await buscar('ana bruno') };
    check('C40 búsqueda por palabras sueltas, en cualquier orden y sin acentos (nombre, cama, expediente)', b.a === '3-471' && b.b === '3-473' && b.c === '3-471,3-472' && b.d === '3-474' && b.e === '', b);
    await buscar(''); const sin = await pg.evaluate(() => !!document.getElementById('filtro-aviso'));
    await pg.evaluate(() => setEsp('URO')); await pg.waitForTimeout(400);
    const av = await pg.evaluate(() => (document.getElementById('filtro-aviso') || {}).textContent || ''), f1 = await visibles();
    await pg.evaluate(() => { const x = document.querySelector('#filtro-aviso button'); if (x) x.click(); }); await pg.waitForTimeout(400);
    check('C41 censo con filtro: avisa «se ven 2 de 4» y «Quitar filtros» regresa a todos; sin filtro no hay aviso', !sin && /2 de 4/.test(av) && f1 === '3-472,3-474' && await visibles() === '3-471,3-472,3-473,3-474' && !(await pg.evaluate(() => !!document.getElementById('filtro-aviso'))), { sin, av, f1 });
    // Del tablero de pendientes al paciente, aunque esté abierta otra tarjeta y un filtro lo esconda.
    await pg.evaluate(() => { setView('piso'); enterFocus(pid(patients.find(p => p.cama === '3-471'))); setEsp('CG'); setView('tablero'); tableroGotoPaciente('3-474'); }); await pg.waitForTimeout(1200);
    const g = await pg.evaluate(() => { const p = patients.find(x => x.cama === '3-474'), c = document.getElementById('card-' + pid(p)); return { v: currentView, foco: window.__focusPid === pid(p), visible: !!c && c.getBoundingClientRect().height > 0, otras: patients.filter(x => x !== p && document.getElementById('card-' + pid(x)) && document.getElementById('card-' + pid(x)).getBoundingClientRect().height > 0).map(x => x.cama) }; });
    check('C42 desde el tablero se abre la tarjeta del paciente pedido, no la que estaba en pantalla', g.v === 'piso' && g.foco && g.visible && !g.otras.length, g);
    await limpia(pg); await pg.evaluate(() => tableroGotoPaciente('3-499')); check('C42b cama ya vacía: avisa', (await avisos(pg)).a.some(a => /3-499/.test(a)));
    await pg.context().close();

    const tel = await abrir(N, { width: 390, height: 800 });
    await tel.evaluate(() => setView('census')); await tel.waitForTimeout(600);
    const h = await tel.evaluate(() => { const s = Array.from(document.querySelectorAll('.census-section')).find(x => x.scrollWidth > x.clientWidth + 5) || document.querySelector('.census-section'); s.scrollLeft = 9999; const t = s.querySelector('table'), r = t && t.getBoundingClientRect(); return { corrio: s.scrollLeft, fin: r ? Math.round(r.right) : null, ancho: innerWidth }; });
    check('C43 en el teléfono la tabla del censo se desliza y se alcanza la última columna', h.corrio > 0 && h.fin !== null && h.fin <= h.ancho + 2, h);
    const mas = tel.locator('#rnav-mas'), hay = await mas.count() && await mas.isVisible();
    const ir = async (t) => { await mas.click(); await tel.locator('#rnav-menu button', { hasText: t }).click(); await tel.waitForTimeout(500); return tel.evaluate(() => ({ v: currentView, menu: !!document.getElementById('rnav-menu') })); };
    const m = hay ? { n: await ir('No olvidar'), t: await ir('Tablero') } : null;
    let cierra = null; if (hay) { await mas.click(); const ab = await tel.locator('#rnav-menu').isVisible(); await tel.waitForTimeout(150); await tel.mouse.click(150, 300); cierra = ab && await esperar(async () => !(await tel.locator('#rnav-menu').count()), 3000); }
    check('C44 teléfono: «⋯ Más» abre No olvidar y Tablero, y se cierra al tocar fuera', !!m && m.n.v === 'noOlvidar' && !m.n.menu && m.t.v === 'tablero' && cierra, { hay, m, cierra });
    await tel.context().close();
  });

  await Promise.all([['C1', 'C2'], ['C10', 'C24', 'C30', 'C23'], ['C20', 'C25', 'C40']].map(async (f) => { for (const b of f) await bloques[b](); }));
  check('C50 sin errores de página', errors.length === 0, errors);
  console.log(`\nRESULT APP-CENSO-ALTAS: ${pass} passed, ${fail} failed`);
  await browser.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
