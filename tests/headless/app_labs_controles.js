// 🧪 Controles de labs del robot de WinLab (22 dic 2026): qué se queda y qué se va cuando cambia la lista de WinLab.
// · C1/C2 «Nombre en WinLab» o nombre del censo corregido: los labs de la otra persona se van, también si ya no están listados.
// · C3-C8 foto o PDF sobre un control de WinLab: rellena huecos (gasometría), no tapa un resultado posterior; ✏️ siempre gana.
// · C9-C11 la hora se compara por analito: una troponina de la noche no hace ganar a la Hb de la mañana.
// · C12 cultivo guardado en el equipo: la versión con germen reemplaza a «POSITIVO» de la misma validación.
// · C13-C15 un INR rechazado o un día sin K no esconden el crítico anterior; testigo imposible → INR estimado con 13 s.
// · C16-C18 wl_ts/wl_id/ia_ts viajan a la nube y al otro equipo, y un sync igual no manda ni repinta nada.
// · C23-C27 «¿eran de OTRA persona?» al corregir «Nombre en WinLab»: Aceptar quita (menos ✏️ y foto), Cancelar conserva, ↩ devuelve.
// · C28 un acento en el nombre del censo no es otro paciente. C29 un control de la versión anterior se marca una sola vez.
// · C30 reportes sin hora de toma: lo que ya no está listado también se queda.
// La nube de mentira guarda lo que recibe; el paso 1 corre en el equipo A y el paso 2 en el B, que solo conoce la nube.
//   node tests/headless/app_labs_controles.js   (ver run_all.sh). Pacientes ficticios.
const { launch } = require('./_browser');
const BASE_URL = process.env.PL_BASE_URL || 'http://127.0.0.1:8771';
const MOCK = `(() => {
  try{ navigator.serviceWorker.register=function(){ return Promise.resolve({}); }; }catch(_){}
  const KEY='__mock_session';
  sessionStorage.setItem(KEY, JSON.stringify({ access_token:'mock-token-123', refresh_token:'r', user:{ email:'t@t.t' } }));
  localStorage.setItem('pl_user_name', 'Doctor Bravo');
  localStorage.setItem('hgl-worker-config', JSON.stringify({ url:'https://worker.invalid', token:'x' }));
  window.prompt=function(){ return 'Tester'; }; window.__alertas=[]; window.alert=function(m){ window.__alertas.push(String(m)); }; window.__si=true; window.__preguntas=[]; window.confirm=function(m){ window.__preguntas.push(String(m)); return window.__si; };
  const ses=()=>({ data:{ session: JSON.parse(sessionStorage.getItem(KEY)) }, error:null });
  const auth={ getSession: async()=>ses(), onAuthStateChange: ()=>({ data:{ subscription:{ unsubscribe(){} } } }), refreshSession: async()=>ses(), signOut: async()=>({}) };
  const chan={ on(){ return chan; }, subscribe(){ return chan; }, unsubscribe(){ return Promise.resolve('ok'); }, send(){ return Promise.resolve('ok'); } };
  window.supabase={ createClient:()=>({ auth, channel:()=>chan, removeChannel:()=>Promise.resolve('ok'), removeAllChannels:()=>Promise.resolve([]), getChannels:()=>[], realtime:{ setAuth(){} }, storage:{ from:()=>({}) } }) };
})();`;
const TZ = 'America/Mexico_City';   // la hora local importa: la toma de WinLab y la de la foto se comparan entre sí
const id = (n) => '7f000000-0000-4000-8000-0000000000' + String(n).padStart(2, '0');
const dia = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() - d * 864e5));
const dmy = (iso) => iso.split('-').reverse().join('/');
const HOY = dia(0), AYER = dia(1);
const clon = (x) => JSON.parse(JSON.stringify(x));
// [apellidos, nombre]
const NOM = { 1: ['FICTICIO ALFARO', 'UNO PRUEBA'], 2: ['FICTICIO BRAVO', 'DOS PRUEBA'], 3: ['FICTICIO CASTRO', 'TRES PRUEBA'], 4: ['FICTICIO DURAN', 'CUATRO PRUEBA'],
  5: ['FICTICIO ESPINO', 'CINCO PRUEBA'], 6: ['FICTICIO FUENTES', 'SEIS PRUEBA'], 7: ['FICTICIO GALLO', 'SIETE PRUEBA'], 8: ['FICTICIO HURTADO', 'OCHO PRUEBA'],
  9: ['FICTICIO IBARRA', 'NUEVE PRUEBA'], 10: ['FICTICIO JURADO', 'DIEZ PRUEBA'], 11: ['FICTICIO KURI', 'ONCE PRUEBA'], 12: ['FICTICIO LUGO', 'DOCE PRUEBA'],
  13: ['FICTICIO MURO', 'TRECE PRUEBA'], 14: ['FICTICIO NAVA', 'CATORCE PRUEBA'], 15: ['FICTICIO OCAMPO', 'QUINCE PRUEBA'], 16: ['FICTICIO PARDO', 'DIECISEIS PRUEBA'],
  17: ['FICTICIO QUIROGA', 'DIECISIETE PRUEBA'], 18: ['FICTICIO RIVAS', 'DIECIOCHO PRUEBA'],
  19: ['FICTICIO SALAS', 'DIECINUEVE PRUEBA'], 20: ['FICTICIO TOVAR', 'VEINTE PRUEBA'], 21: ['FICTICIO URIBE', 'VEINTIUNO PRUEBA'], 22: ['FICTICIO VERA', 'VEINTIDOS PRUEBA'],
  23: ['FICTICIO WONG', 'VEINTITRES PRUEBA'], 24: ['FICTICIO XOLO', 'VEINTICUATRO PRUEBA'], 25: ['FICTICIO YUNES', 'VEINTICINCO PRUEBA'], 26: ['FICTICIO ZAVALA', 'VEINTISEIS PRUEBA'],
  27: ['FICTICIO ACUNA', 'VEINTISIETE PRUEBA'], 28: ['FICTICIO BELTRAN', 'VEINTIOCHO PRUEBA'] };
const N = Object.keys(NOM).length;
const OTRA = ['SIMULADA ZERTUCHE', 'BETINA EJEMPLO'], OTRO = ['SIMULADO YEPEZ', 'DARIO EJEMPLO'];
const exp = (n) => '26-9600' + String(n).padStart(2, '0');
const PTS = Object.keys(NOM).map(Number).map((n) => ({ id: id(n), cama: '3-4' + String(n).padStart(2, '0'), exp: exp(n), nombre: NOM[n].join(' '), esp: 'CG', estado: 'ESTABLE', dx: 'DX FICTICIO', edad: '40', ingreso: AYER, seccion: 'PISO' }));
PTS[7].nombre = OTRO.join(' ');   // 8: el censo trae mal el nombre
const U = { HEMOGLOBINA: 'g/dL', POTASIO: 'mmol/L', SODIO: 'mmol/L', LEUCOCITOS: '10³/μL', 'TROPONINA I': 'pg/mL', 'TIEMPO DE PROTROMBINA': 'seg', TESTIGO: 'seg' };
const hdr = (nom) => ({ '': '', 'APELLIDOS COMPLETOS': nom[0], NOMBRE: nom[1], __cells: ['', '', '1', nom[0], nom[1], 'MASCULINO', '01/01/1986'], __hasLink: false });
// Un renglón de WinLab: orden, hora de toma (de HOY salvo `f`), valores { estudio: valor }
const rep = (orden, hora, vals, extra, f) => { const t = dmy(f || HOY) + ' ' + hora, v = dmy(f || HOY) + ' 23:00';
  return Object.assign({ '': '', 'CODIGO PACIENTE': orden, 'APELLIDOS COMPLETOS': t, NOMBRE: v, SEXO: 'CIRUGIA GENERAL', __cells: ['', '', orden, t, v, 'CIRUGIA GENERAL'], __hasLink: true, __target: true,
    valores: Object.keys(vals).map(e => ({ estudio: e, valor: vals[e], unidad: U[e] || '', referencia: '' })) }, extra || {}); };
// Nube
const cloud = { notes: {}, wl: [] }; let seq = 0, sello = 0;
PTS.forEach(p => { cloud.notes[p.id] = { patient_id: p.id, app: '', pendientes: '', checklist: { winlab_alias: '' }, lab_history: [], imagen_history: [], updated_at: new Date().toISOString() }; });
cloud.notes[id(1)].checklist.winlab_alias = OTRA[0] + ', ' + OTRA[1];   // 1: «Nombre en WinLab» mal fijado
// 17: igual, y el control lo guardó una versión anterior de la app (sin wl_reps, wl_toma, wl_ts ni wl_id)
cloud.notes[id(17)].checklist.winlab_alias = OTRA[0] + ', ' + OTRA[1];
cloud.notes[id(17)].lab_history = [{ fecha: HOY, labs: { hb: '6.00', k: '6.90' }, extra: [], source: 'winlab', winlab_paciente: PTS[16].nombre }];
for (const n of [19, 20, 21, 22, 26, 28]) cloud.notes[id(n)].checklist.winlab_alias = OTRA[0] + ', ' + OTRA[1];
// 25: control propio guardado por la versión anterior (sin marcas wl_*)
cloud.notes[id(25)].lab_history = [{ fecha: HOY, labs: { hb: '10.00', na: '139' }, extra: [], source: 'winlab', winlab_paciente: PTS[24].nombre }];
// 26: el control de hoy empezó a mano (lactato) y el robot llenó lo demás
cloud.notes[id(28)].lab_history = [{ fecha: HOY, labs: { lac: '2.2' }, extra: [], source: 'manual' }];
cloud.notes[id(26)].lab_history = [{ fecha: HOY, labs: { lac: '2.2' }, extra: [], source: 'manual' }];
// Renglón sin hora de toma: solo trae la de resultado
const sinToma = (orden, hora, vals) => { const r = rep(orden, hora, vals); r.__cells[3] = r['APELLIDOS COMPLETOS'] = ''; r.__cells[4] = r.NOMBRE = dmy(HOY) + ' ' + hora; return r; };
const fila = (n, reps, o) => { o = o || {}; const p = PTS[n - 1], f = o.fecha || HOY, t = new Date(Date.now() - 3600e3 + (++sello) * 1000).toISOString();
  const r = { id: exp(n) + '|' + f, exp: exp(n), paciente: p.nombre, fecha: f, scraped_at: t, updated_at: t, data: { headers: [], reportes: [hdr(o.enc || NOM[n])].concat(reps) } };
  cloud.wl = cloud.wl.filter(x => x.id !== r.id).concat([r]); return r; };
let envios = [], foto = null; const errors = [];
const rutas = async (ctx) => {
  await ctx.route('**/vendor/supabase*', r => r.abort());
  await ctx.route('https://worker.invalid/**', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify({ patients: foto ? [foto] : [] }) }));
  await ctx.route('**/rest/v1/**', async (route) => {
    const req = route.request(), url = decodeURIComponent(req.url().replace(/^https?:\/\/[^/]+/, '')), m = req.method();
    let body = null; try { body = JSON.parse(req.postData() || 'null'); } catch (_) {}
    const json = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
    if (m !== 'GET') envios.push({ m, url, body });
    if (url.startsWith('/rest/v1/patients')) { const w = /[?&]id=eq\.([^&]+)/.exec(url), p = PTS.find(x => x.id === (w ? w[1] : (body && body.id)));
      if (m === 'GET') return json(200, w ? [p].filter(Boolean) : PTS);
      if (p && body) ['nombre', 'exp', 'edad'].forEach(c => { if (body[c] !== undefined) p[c] = body[c]; });
      return json(200, p ? [p] : []); }
    if (url.startsWith('/rest/v1/winlab_labs')) { const e = /exp=in\.\(([^)]*)\)/.exec(url), i = /[?&]id=in\.\(([^)]*)\)/.exec(url), g = /scraped_at=gte\.([^&]+)/.exec(url), l = /scraped_at=lt\.([^&]+)/.exec(url);
      return json(200, cloud.wl.filter(r => (!e || e[1].split(',').includes(r.exp)) && (!i || i[1].split(',').includes(r.id)) && (!g || r.scraped_at >= g[1]) && (!l || r.scraped_at < l[1]))); }
    if (url.startsWith('/rest/v1/notes')) {
      const w = /patient_id=eq\.([^&]+)/.exec(url);
      if (m === 'GET') return json(200, clon(w ? [cloud.notes[w[1]]].filter(Boolean) : Object.values(cloud.notes)));
      const arr = [].concat(body); arr.forEach(r => { const s = r.patient_id || (w && w[1]); cloud.notes[s] = Object.assign(cloud.notes[s] || {}, clon(r), { patient_id: s, updated_at: new Date(Date.now() + (seq++)).toISOString() }); });
      return json(201, arr.map(r => cloud.notes[r.patient_id || (w && w[1])]));
    }
    return json(200, []);
  });
  await ctx.addInitScript(MOCK);
};
(async () => {
  const browser = await launch();
  let pass = 0, fail = 0; const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x !== undefined ? ' :: ' + JSON.stringify(x).slice(0, 700) : '')); } };
  const equipo = async () => { const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, timezoneId: TZ }); await rutas(ctx); const pg = await ctx.newPage();
    pg.on('pageerror', e => errors.push(String((e && e.stack) || e).slice(0, 300)));
    await pg.goto(BASE_URL + '/index.html', { waitUntil: 'load', timeout: 90000 });
    await pg.waitForFunction((n) => typeof patients !== 'undefined' && patients.length === n && Object.keys(noteData).length >= n, N, { timeout: 60000 });
    await pg.waitForTimeout(2500); return pg; };
  const quieto = async (pg) => { await pg.waitForFunction(() => { if (_wlRtTimer) return false; try { return !outboxLoad().length; } catch (_) { return true; } }, null, { timeout: 30000 }); await pg.waitForTimeout(1800); };
  // El robot terminó de escribir estas filas: llegan por Realtime, como en el piso.
  const robot = async (pg, filas) => { await pg.evaluate((rows) => rows.forEach(r => handleWinlabChange({ eventType: 'INSERT', new: r })), clon(filas)); await quieto(pg); };
  // 📷 Foto o PDF por el botón de la tarjeta (el worker contesta `lee`)
  const subirFoto = async (pg, n, lee, hora) => { foto = { paciente: PTS[n - 1].nombre, fecha_labs: HOY, hora_labs: hora || '', values: lee };
    await pg.evaluate(async (s) => { const k = pid(patients.find(p => p._supa_id === s)); await handleLabPDF(k, { files: [new File(['x'.repeat(400)], 'hoja.jpg', { type: 'image/jpeg' })], value: 'x' }); }, id(n)); };
  const ver = (pg, n, f) => pg.evaluate(([s, f]) => { const p = patients.find(p => p._supa_id === s), k = pid(p), nd = noteData[k], c = (nd.labHistory || []).find(x => x.fecha === f) || {}; const card = document.getElementById('card-' + k), b = card && card.querySelector('.lab-guardian-banner .lgb-items');
    return { labs: c.labs || {}, ia: c.ia_keys || [], man: c.manual_keys || [], crit: getUnackedCriticals(nd).map(x => x.key + '=' + x.value).sort(), banner: b ? b.textContent : '' }; }, [id(n), f || HOY]);
  // La misma lectura con la tarjeta de ese paciente a la vista (aviso rojo de críticos y tabla)
  const enTarjeta = async (pg, n) => { await pg.evaluate((s) => { focusGoTo(pid(patients.find(p => p._supa_id === s))); }, id(n)); await pg.waitForFunction((s) => !!document.getElementById('card-' + pid(patients.find(p => p._supa_id === s))), id(n), { timeout: 15000 }); return ver(pg, n); };
  const nube = (n, f) => (cloud.notes[id(n)].lab_history || []).find(x => x.fecha === (f || HOY)) || { labs: {} };
  const editar = async (pg, n, key, v) => pg.evaluate(([s, f, key, v]) => { const k = pid(patients.find(p => p._supa_id === s)); openLabEditor(k, f); const i = document.querySelector('#labedit-overlay .le-in[data-labkey="' + key + '"]'); i.value = v; labEditorSave(); }, [id(n), HOY, key, v]);
  const cult = (org) => ({ valores: [{ estudio: 'CULTIVO', valor: 'POSITIVO', unidad: '', referencia: '' }], ...(org ? { cultivo: { v: 3, tipo: 'Hemocultivo', resultado: 'POSITIVO', germenes: [], antibiograma: [], secciones: [{ nombre: '', tipo: 'Hemocultivo', muestra: '', resultado: 'POSITIVO', detalle: '', germenes: [{ nombre: org, flags: [], ufc: '', antibiograma: [] }], antibiograma: [] }] }, cultivo_texto: 'HEMOCULTIVO\n' + org } : {}) });
  const cultivos = (pg, n) => pg.evaluate((s) => (_winlabCultByK[pid(patients.find(p => p._supa_id === s))] || []).map(c => [c.organismo].concat((c.germenes || []).map(g => g.nombre || g)).join('/')), id(n));

  const ajena = (n) => fila(n, [rep('9' + n + '01', '10:00', { HEMOGLOBINA: '6.00', POTASIO: '6.90', SODIO: '150' })], { enc: OTRA });   // labs de otra persona
  const sinLabs = (o) => !Object.keys(o.labs).length;
  // ── Equipo A, paso 1 ─────────────────────────────────────────────────────────────────────────────────────────────
  let A = await equipo();
  await robot(A, [
    fila(1, [rep('90101', '10:00', { HEMOGLOBINA: '6.00', POTASIO: '6.90' })], { enc: OTRA }),
    fila(2, [rep('90201', '06:00', { HEMOGLOBINA: '10.80', POTASIO: '4.20', SODIO: '138' })]),
    fila(3, [rep('90301', '09:15', { HEMOGLOBINA: '10.00' }), rep('90302', '21:52', { 'TROPONINA I': '12' })]),
    fila(4, [rep('90401', '09:15', { HEMOGLOBINA: '10.00' }), rep('90402', '17:08', { HEMOGLOBINA: '6.50' }), rep('90403', '21:52', { 'TROPONINA I': '12' })]),
    fila(5, [rep('90501', '08:00', {}, cult(''), AYER), rep('90502', '07:00', { HEMOGLOBINA: '11.00' })]),
    fila(6, [rep('90601', '07:00', { INR: '6.0', HEMOGLOBINA: '12.00' }, null, AYER)], { fecha: AYER }),
    fila(7, [rep('90701', '06:00', { HEMOGLOBINA: '9.10', SODIO: '131', POTASIO: '3.40' })]),
    fila(8, [rep('90801', '10:00', { HEMOGLOBINA: '5.80', POTASIO: '7.10' })], { enc: OTRO }),
    fila(9, [rep('90901', '06:00', { HEMOGLOBINA: '10.00' })]),
    fila(10, [rep('91001', '06:00', { HEMOGLOBINA: '10.00', POTASIO: '4.00' })]),
    fila(11, [rep('91101', '06:00', { HEMOGLOBINA: '10.00', POTASIO: '4.00' })]),
    fila(12, [rep('91201', '06:00', { HEMOGLOBINA: '10.00' })]),
    fila(13, [rep('91301', '06:00', { 'TIEMPO DE PROTROMBINA': '26.00', TESTIGO: '30.00', HEMOGLOBINA: '11.00' })]),
    fila(14, [rep('91401', '07:00', { POTASIO: '6.80', HEMOGLOBINA: '11.00' }, null, AYER)], { fecha: AYER }),
    fila(15, [rep('91501', '06:00', { HEMOGLOBINA: '10.00', SODIO: '139' }), rep('91502', '14:00', { POTASIO: '6.90' })]),
    fila(16, [rep('91601', '06:00', { HEMOGLOBINA: '10.00', SODIO: '139' })]),
    fila(17, [rep('91701', '10:00', { HEMOGLOBINA: '6.00', POTASIO: '6.90' })], { enc: OTRA }),
    fila(18, [rep('91801', '06:00', { HEMOGLOBINA: '10.00', SODIO: '139' }), rep('91899', '10:00', { POTASIO: '6.90' })]),
    ...[19, 20, 21, 22, 26, 28].map(ajena),
    fila(23, [rep('92301', '06:00', { HEMOGLOBINA: '9.10', SODIO: '131' })]),
    fila(24, [sinToma('92401', '08:00', { HEMOGLOBINA: '9.10', SODIO: '131' })]),
    fila(27, [sinToma('92701', '08:00', { HEMOGLOBINA: '9.10', SODIO: '131' }), sinToma('92702', '18:00', { POTASIO: '6.90', LEUCOCITOS: '9.00' })]),
    fila(25, [rep('92501', '06:00', { HEMOGLOBINA: '10.00', SODIO: '139' })]),
  ]);
  const p1 = {}; for (const n of [1, 4, 6, 8, 14]) p1[n] = await ver(A, n, n === 6 || n === 14 ? AYER : HOY);
  check('C0 el paso 1 dejó lo esperado: labs ajenos por el alias y el nombre mal puestos, y los críticos de ayer', p1[1].labs.k === '6.90' && p1[8].labs.k === '7.10' && p1[4].labs.hb === '6.50' && p1[6].crit.join() === 'inr=6.0' && p1[14].crit.join() === 'k=6.80', p1);
  await subirFoto(A, 2, { hb: '10.2', k: '4.0' });                                         // sin hora
  await subirFoto(A, 9, { ph: '7.31', lac: '3.4' });                                       // gasometría
  await subirFoto(A, 10, { hb: '7.9' }, '14:00');                               // posterior a la de WinLab
  await subirFoto(A, 12, { hb: '10.2' }, '08:00');
  await editar(A, 11, 'k', '4.6');
  await subirFoto(A, 20, { lac: '3.4', ph: '7.31' }); await editar(A, 20, 'k', '4.4');
  await quieto(A);
  await robot(A, [ fila(5, [rep('90501', '08:00', {}, cult('KLEBSIELLA PNEUMONIAE'), AYER), rep('90502', '07:00', { HEMOGLOBINA: '11.00' })]) ]);
  const c12a = await cultivos(A, 5);
  // C12 se revisa en A (la copia de cultivos es de cada equipo): el referto sale de la lista.
  await robot(A, [ fila(5, [rep('90502', '07:00', { HEMOGLOBINA: '11.00' })]) ]);
  const c12b = await cultivos(A, 5);
  check('C12 cultivo: la validación releída con el germen se guarda y se queda al salir de la lista', /KLEBSIELLA/.test(c12a.join()) && /KLEBSIELLA/.test(c12b.join()), { c12a, c12b });
  await A.reload({ waitUntil: 'load' }); await A.waitForFunction((n) => typeof patients !== 'undefined' && patients.length === n && Object.keys(noteData).length >= n, N, { timeout: 60000 }); await A.waitForTimeout(2500);
  const c12c = await cultivos(A, 5); check('C12b y sigue ahí al volver a abrir la app', /KLEBSIELLA/.test(c12c.join()), c12c);
  // Nombre equivocado: se corrige con los controles de la app.
  for (const n of [1, 17]) await A.evaluate((s) => setWinlabAlias(pid(patients.find(p => p._supa_id === s)), ''), id(n));
  await A.evaluate(([s, nom]) => { openEditModal(pid(patients.find(p => p._supa_id === s))); document.getElementById('mf-nombre').value = nom; saveModal(); }, [id(8), NOM[8].join(' ')]);
  await quieto(A); PTS[7].nombre = NOM[8].join(' ');
  // «¿Los labs de WinLab de estas fechas eran de OTRA persona?»: 19-21 Aceptar, 22 Cancelar (la misma persona con otro nombre en WinLab)
  const alias = (n, v, si) => A.evaluate(([s, v, si]) => { window.__si = si; window.__preguntas = []; setWinlabAlias(pid(patients.find(p => p._supa_id === s)), v); window.__si = true; return window.__preguntas; }, [id(n), v, si]);
  const a26 = await ver(A, 26);
  const preg = []; for (const n of [19, 20, 21, 26]) preg.push((await alias(n, '', true)).join());
  preg.push((await alias(22, 'SEGUNDO REGISTRO, VEINTIDOS', false)).join());
  await quieto(A);
  const q19 = await enTarjeta(A, 19), q20 = await ver(A, 20), q21 = await ver(A, 21), q22 = await ver(A, 22);
  check('C23 al corregir el nombre pregunta; Aceptar quita los labs ajenos aunque el paciente no tenga labs de hoy: sin críticos ni aviso, y en la nube', preg.every(p => /OTRA persona/.test(p)) && sinLabs(q19) && !q19.crit.length && !q19.banner && sinLabs(nube(19)) && sinLabs(q21), { preg, q19, n: nube(19).labs, q21 });
  check('C24 Aceptar conserva lo escrito a mano y lo leído de una foto', JSON.stringify(Object.entries(q20.labs).sort()) === JSON.stringify([['k', '4.4'], ['lac', '3.4'], ['ph', '7.31']]) && !q20.crit.length && !nube(20).labs.hb, { q20, n: nube(20).labs });
  // 28: el K ajeno se corrige a mano ANTES de quitar los labs de la otra persona: su K 6.90 deja de anunciarse.
  await editar(A, 28, 'k', '4.1'); await quieto(A); await alias(28, '', true);
  const q28 = await A.evaluate((s) => { const k = pid(patients.find(p => p._supa_id === s)); return { labs: noteData[k].labHistory[0].labs, nuevos: ((_labNewsFor(k) || {}).items || []).map(x => x.key + '=' + x.valor) }; }, id(28));
  check('C32 tras Aceptar, el aviso no anuncia el K de la otra persona aunque haya uno propio', q28.labs.k === '4.1' && !q28.labs.hb && !q28.nuevos.includes('k=6.90'), q28);
  const q26 = await ver(A, 26);
  check('C31 control empezado a mano: Aceptar quita lo que llenó el robot y deja el lactato', a26.labs.k === '6.90' && a26.labs.lac === '2.2' && JSON.stringify(q26.labs) === '{"lac":"2.2"}' && !q26.crit.length && !nube(26).labs.k, { a26, q26, n: nube(26).labs });
  check('C25 Cancelar los conserva', q22.labs.hb === '6.00' && q22.labs.na === '150', q22);
  await robot(A, [19, 20].map(ajena)); await A.evaluate(() => applyWinlabSyncToPatients({ verbose: false })); await quieto(A);
  const s19 = await ver(A, 19), s20 = await ver(A, 20);
  check('C23b el robot con la búsqueda vieja no los repone', sinLabs(s19) && !s20.labs.hb && !s20.labs.na, { s19, s20 });
  const nov19 = await A.evaluate((s) => { const n = _labNewsFor(pid(patients.find(p => p._supa_id === s))); return ((n && n.items) || []).map(i => i.key + '=' + i.valor); }, id(19));
  check('C23d tras Aceptar, los labs ajenos tampoco siguen en «Laboratorios nuevos»', !nov19.length, nov19);
  await A.evaluate((s) => undoLast(pid(patients.find(p => p._supa_id === s))), id(21)); await quieto(A);
  const u21 = await ver(A, 21), c21 = cloud.notes[id(21)].checklist;
  check('C27 ↩ Regresar devuelve los labs y el nombre, también en la nube', u21.labs.k === '6.90' && nube(21).labs.k === '6.90' && c21.winlab_alias === OTRA.join(', ') && !(c21.__lab_deleted || []).includes(HOY), { u21, n: nube(21).labs, a: c21.winlab_alias, d: c21.__lab_deleted });
  // 23: al nombre del censo solo se le pone un acento
  await A.evaluate(([s, nom]) => { openEditModal(pid(patients.find(p => p._supa_id === s))); document.getElementById('mf-nombre').value = nom; saveModal(); }, [id(23), 'FICTICIO WONG VEINTITRÉS PRUEBA']);
  await quieto(A); PTS[22].nombre = 'FICTICIO WONG VEINTITRÉS PRUEBA';
  const marca25 = { id: nube(25).wl_id, envios: envios.filter(e => /\/notes/.test(e.url) && [].concat(e.body).some(b => b && b.patient_id === id(25))).length };
  await A.context().close();
  const n4 = nube(4), n10 = nube(10);
  check('C16 la nube guarda la hora por analito, la identidad y la hora de la foto', !!n4.wl_id && !!n4.wl_ts && Number.isFinite(n4.wl_ts.hb) && n4.wl_ts.hb < n4.wl_toma && !!n10.ia_ts && Number.isFinite(n10.ia_ts.hb), { ts: n4.wl_ts, id: n4.wl_id, ia: n10.ia_ts });

  // ── Equipo B ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const B = await equipo(); await quieto(B);
  const r9 = await ver(B, 9), r11 = await ver(B, 11), r12 = await ver(B, 12);
  check('C3 la gasometría de la foto se queda tras el sync, y la Hb de WinLab también', r9.labs.ph === '7.31' && r9.labs.lac === '3.4' && r9.labs.hb === '10.00' && r9.ia.includes('ph'), r9);
  { const r = await ver(B, 10); check('C4 foto con hora de toma posterior a la de WinLab: se queda su Hb (y su marca 🤖)', r.labs.hb === '7.9' && r.ia.includes('hb') && r.labs.k === '4.00', r); }
  // C17 · sync idéntico (otro sello, mismos resultados): nada viaja ni se repinta.
  envios = []; const iguales = cloud.wl.filter(r => r.fecha === HOY && ![1, 8, 17, 19, 20, 21, 22, 24, 26, 27, 28].map(exp).includes(r.exp)).map(r => { const n = +r.exp.slice(-2); return fila(n, r.data.reportes.slice(1)); });
  const antes = await B.evaluate(() => { const o = {}; patients.forEach(p => { o[pid(p)] = _noteViewSig(noteData[pid(p)]); }); return o; });
  await robot(B, iguales); const st = await B.evaluate(async () => { const r = await applyWinlabSyncToPatients({ verbose: false }); return { s: r.saved || 0, ch: r.changed_keys.length }; }); await quieto(B);
  const desp = await B.evaluate(() => { const o = {}; patients.forEach(p => { o[pid(p)] = _noteViewSig(noteData[pid(p)]); }); return o; });
  const env = envios.filter(e => /\/notes/.test(e.url));
  check('C17 un sync con los mismos resultados no guarda ni manda nada', env.length === 0 && st.s === 0 && st.ch === 0 && JSON.stringify(antes) === JSON.stringify(desp), { env: env.length, st });
  await enTarjeta(B, 16);
  const c18 = await B.evaluate((row) => { const k = pid(patients.find(p => p._supa_id === row.patient_id)); const c = document.getElementById('card-' + k); if (c) c.__marca = 1; _suppressRealtimeKeys.clear();
    row.lab_history.forEach(s => { s.wl_id = 'otra'; s.wl_ts = { hb: 1 }; s.synced_at = new Date().toISOString(); }); row.updated_at = new Date(Date.now() + 9e5).toISOString(); handleNoteChange({ eventType: 'UPDATE', new: row }); return { k, hay: !!c }; }, clon(cloud.notes[id(16)]));
  await B.waitForTimeout(2600);
  const c18b = await B.evaluate((k) => { const c = document.getElementById('card-' + k); return !!(c && c.__marca); }, c18.k);
  check('C18 una nota que solo cambia esas marcas internas no repinta la tarjeta', c18.hay && c18b, { c18, c18b });

  // ── Equipo B, paso 2: cambia la lista de WinLab ──────────────────────────────────────────────────────────────────
  await robot(B, [
    fila(1, [rep('90102', '08:00', { HEMOGLOBINA: '13.00' })]),
    fila(2, [rep('90202', '20:00', { HEMOGLOBINA: '5.90', POTASIO: '6.80' })]),
    fila(3, [rep('90301', '09:15', { HEMOGLOBINA: '10.00' }), rep('90303', '17:08', { HEMOGLOBINA: '6.50' })]),
    fila(4, [rep('90401', '09:15', { HEMOGLOBINA: '10.00' }), rep('90403', '21:52', { 'TROPONINA I': '12' })]),
    fila(6, [rep('90602', '07:00', { 'INR MUESTRA COAGULADA': '0.9', HEMOGLOBINA: '12.00' })]),
    fila(7, [rep('90702', '18:00', { 'TIEMPO DE PROTROMBINA': '13.00', TESTIGO: '13.00' })]),
    fila(8, [rep('90802', '08:00', { HEMOGLOBINA: '12.40' })]),
    fila(9, [rep('90902', '19:00', { HEMOGLOBINA: '9.50' })]),
    fila(11, [rep('91102', '20:00', { HEMOGLOBINA: '9.80', POTASIO: '5.90' })]),
    fila(12, [rep('91201', '06:00', { HEMOGLOBINA: '10.00' }), rep('91202', '12:00', { HEMOGLOBINA: '5.90' })]),
    fila(14, [rep('91402', '07:00', { HEMOGLOBINA: '11.20' })]),
    fila(15, [rep('91502', '14:00', { 'POTASIO MUESTRA HEMOLIZADA': '3.5' })]),
    fila(16, [rep('91601', '06:00', { HEMOGLOBINA: '10.00' })]),
    fila(17, [rep('91702', '08:00', { HEMOGLOBINA: '13.00' })]),
    fila(18, [rep('91802', '18:00', { HEMOGLOBINA: '9.90' }), rep('91899', '10:00', { POTASIO: '6.90' }, { __target: false })]),
    fila(19, [rep('91902', '08:00', { HEMOGLOBINA: '12.10' }, null, AYER)]),
    fila(20, [rep('92002', '14:00', { HEMOGLOBINA: '13.00', SODIO: '140' })]),
    fila(22, [rep('92202', '18:00', { HEMOGLOBINA: '9.90' })], { enc: ['SEGUNDO REGISTRO', 'VEINTIDOS'] }),
    fila(23, [rep('92302', '18:00', { LEUCOCITOS: '9.00' })]),
    fila(24, [sinToma('92402', '18:00', { LEUCOCITOS: '9.00' })]),
    fila(27, [sinToma('92702', '18:00', { LEUCOCITOS: '9.00' })]),
    fila(26, [rep('92602', '14:00', { HEMOGLOBINA: '13.00', SODIO: '140' })]),
  ]);
  const r = {}; for (let n = 1; n <= N; n++) r[n] = await ver(B, n);
  for (const n of [1, 2, 6, 14, 17, 19]) r[n] = await enTarjeta(B, n);
  check('C1 «Nombre en WinLab» corregido: se van K 6.9 y Hb 6.0 de la otra persona, sin críticos, y queda la Hb propia', r[1].labs.hb === '13.00' && !r[1].labs.k && !r[1].crit.length && !r[1].banner, r[1]);
  check('C1b y así queda en la nube', nube(1).labs.hb === '13.00' && !nube(1).labs.k, nube(1).labs);
  check('C1c igual si el control ajeno lo había guardado la versión anterior de la app', r[17].labs.hb === '13.00' && !r[17].labs.k && !r[17].crit.length && !r[17].banner, r[17]);
  check('C2 nombre del censo corregido: igual', r[8].labs.hb === '12.40' && !r[8].labs.k && !r[8].crit.length && !nube(8).labs.k, { r: r[8], n: nube(8).labs });
  check('C5 foto de la mañana sin hora: el resultado de las 20:00 entra, con sus críticos y el aviso en la tarjeta', r[2].labs.hb === '5.90' && r[2].labs.k === '6.80' && r[2].crit.join() === 'hb=5.90,k=6.80' && /6\.80/.test(r[2].banner) && !r[2].ia.includes('hb'), r[2]);
  check('C5b lo que WinLab ya no lista ni repite se queda (Na de la mañana)', r[2].labs.na === '138', r[2].labs);
  check('C6 la gasometría de la foto sobrevive a un control nuevo de WinLab', r[9].labs.ph === '7.31' && r[9].labs.lac === '3.4' && r[9].labs.hb === '9.50', r[9]);
  check('C7 la corrección ✏️ a mano gana siempre; lo demás sigue a WinLab', r11.labs.k === '4.6' && r[11].labs.k === '4.6' && r[11].labs.hb === '9.80' && nube(11).labs.k === '4.6', r[11]);
  check('C8 foto con hora 08:00: una toma de WinLab de las 12:00 es posterior y gana (hora de México, no UTC)', r[12].labs.hb === '5.90' && r[12].crit.join() === 'hb=5.90', { antes: r12, r: r[12] });
  check('C9 sale la troponina de las 21:52 y entra la BH de las 17:08: Hb 6.5 crítica, no la de las 09:15', r[3].labs.hb === '6.50' && r[3].labs.tropI === '12' && r[3].crit.join() === 'hb=6.50', r[3]);
  check('C10 sale la BH de las 17:08: la Hb 6.5 no regresa a la de las 09:15', r[4].labs.hb === '6.50' && r[4].labs.tropI === '12' && r[4].crit.join() === 'hb=6.50', r[4]);
  check('C11 el reporte de la mañana sale de la lista: Hb, Na y K se quedan junto al TP de la tarde', r[7].labs.hb === '9.10' && r[7].labs.na === '131' && r[7].labs.k === '3.40' && r[7].labs.tp === '13.00' && nube(7).labs.na === '131', { r: r[7], n: nube(7).labs });
  check('C13 INR de hoy rechazado: sigue el INR 6.0 de ayer sin reconocer', r[6].crit.join() === 'inr=6.0' && /6\.0/.test(r[6].banner), r[6]);
  check('C14 ayer K 6.8 y hoy sin K: sigue en críticos y en el aviso de la tarjeta', r[14].crit.join() === 'k=6.80' && /6\.80/.test(r[14].banner), r[14]);
  await enTarjeta(B, 13);
  const c15 = await B.evaluate(([s, f]) => { const k = pid(patients.find(p => p._supa_id === s)); const labs = noteData[k].labHistory.find(x => x.fecha === f).labs; return { a: inrOf(labs), b: inrOf({ tp: '26', tp_testigo: '12' }), c: inrOf({ inr: '3.1', tp: '26', tp_testigo: '30' }), card: ((document.getElementById('card-' + k) || {}).textContent || '') }; }, [id(13), HOY]);
  check('C15 testigo de 30 s (imposible): INR ≈2.00 con 13 s, no 0.87; con testigo válido se usa el suyo y el INR reportado manda (también en la tarjeta)', c15.a.v === 2 && c15.a.est && c15.a.ctl === true && c15.b.v === 2.17 && !c15.b.ctl && c15.c.v === 3.1 && /2\.00/.test(c15.card) && !/0\.87/.test(c15.card), { a: c15.a, b: c15.b, c: c15.c, card: (c15.card.match(/.{0,20}INR.{0,20}/) || [])[0] });
  check('C19 un K que el laboratorio anula por hemólisis (mismo reporte, aún listado) no se queda como crítico', r[15].labs.k !== '6.90' && !r[15].crit.length && r[15].labs.hb === '10.00', r[15]);
  check('C19b un reporte aún listado que el robot ya no marca como suyo se va, aunque otro propio haya salido de la lista', r[18].labs.hb === '9.90' && r[18].labs.na === '139' && !r[18].labs.k && !r[18].crit.length, r[18]);
  check('C20 si el reporte sigue en la lista y ya no trae un valor, el valor se va (mal leído)', r[16].labs.hb === '10.00' && !r[16].labs.na, r[16]);
  const r19 = await ver(B, 19, AYER);
  check('C23c en el otro equipo tampoco están; entra lo propio de ayer', sinLabs(r[19]) && !r[19].crit.length && !r[19].banner && r19.labs.hb === '12.10' && sinLabs(nube(19)), { hoy: r[19], ayer: r19, n: nube(19).labs });
  check('C24b llegan los labs del paciente correcto y siguen el K a mano y la gasometría', r[20].labs.hb === '13.00' && r[20].labs.na === '140' && r[20].labs.k === '4.4' && r[20].labs.lac === '3.4' && nube(20).labs.hb === '13.00', { r: r[20], n: nube(20).labs });
  check('C26 tras Cancelar (misma persona, otro nombre en WinLab), Na y K de la mañana siguen al llegar la Hb de la tarde', r[22].labs.hb === '9.90' && r[22].labs.na === '150' && r[22].labs.k === '6.90', r[22]);
  check('C31b y entran los del paciente correcto', r[26].labs.hb === '13.00' && r[26].labs.na === '140' && r[26].labs.lac === '2.2' && !r[26].labs.k, r[26]);
  check('C28 un acento en el nombre del censo no quita los labs de la mañana', r[23].labs.leucos === '9.00' && r[23].labs.hb === '9.10' && r[23].labs.na === '131', r[23]);
  check('C29 control propio de la versión anterior: se le pone la marca con un solo guardado', !!marca25.id && marca25.envios === 1 && r[25].labs.hb === '10.00' && r[25].labs.na === '139', { marca25, r: r[25] });
  check('C30 reportes sin hora de toma: el de la mañana sale de la lista y su Hb y Na se quedan', r[24].labs.leucos === '9.00' && r[24].labs.hb === '9.10' && r[24].labs.na === '131', r[24]);
  check('C30b sin hora de toma: el K que anula un reporte aún listado se va, y queda lo del reporte que salió', !r[27].labs.k && !r[27].crit.length && r[27].labs.hb === '9.10' && r[27].labs.na === '131' && r[27].labs.leucos === '9.00', r[27]);
  // Otra vuelta igual: lo que se quedó, se queda, y no vuelve a viajar.
  envios = []; await B.evaluate(() => applyWinlabSyncToPatients({ verbose: false })); await quieto(B);
  const v2 = {}; for (const n of [2, 3, 4, 7, 9]) v2[n] = await ver(B, n);
  check('C21 un sync más: mismos valores y nada viaja', [2, 3, 4, 7, 9].every(n => JSON.stringify(v2[n].labs) === JSON.stringify(r[n].labs)) && !envios.some(e => /\/notes/.test(e.url)), { n: envios.length });
  check('C22 sin errores de página', errors.length === 0, errors);
  console.log(`\nRESULT APP-LABS-CONTROLES: ${pass} passed, ${fail} failed`);
  await browser.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
