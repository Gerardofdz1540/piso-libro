// 🦠 Cultivos de WinLab (1 dic 2026): lo que se vio en el censo del 30 nov.
// · Dos versiones de la misma orden (parcial «en proceso» validada antes + final positiva): solo sale la final; ya no
//   «Hemocultivo central en proceso» junto al positivo (tarjeta, nota y entrega). También entre filas de días distintos.
// · Cultivo leído del PDF (rep.cultivo) sin `valores`: sí llega a la tarjeta (positivo con dos gérmenes, uno BLEE).
// · Nota automática y Entrega: los no positivos con toma de hace más de 14 días ya no salen; los positivos viejos sí,
//   con «hace N d». La caja 🦠 Cultivos de la tarjeta sigue mostrando todos.
// · Cuadro «🧫 Cultivos (lab)» (vista winlab_cultivos): oculto si la tarjeta ya tiene cultivos del PDF; sin el aviso
//   «Antibiograma no capturado por el scraper».
// · Un cultivo que solo viene en una fila anterior del robot (se cayó de la página 1 de WinLab) sigue en la tarjeta,
//   sin consultas nuevas a Supabase.
// Segunda vuelta (1 dic 2026):
// · K1e-g: por orden + toma gana la validación más reciente ENTRE las que traen rep.cultivo; una versión sin cultivo solo
//   gana si ninguna lo trae o si ella sola da un resultado (cama 3-161: la versión nueva solo traía el citoquímico).
// · K1b: el respaldo solo descarta una sección pendiente con resultado de la MISMA orden y la MISMA toma.
// · K6: de filas anteriores solo cultivos con toma de los últimos 45 días; la fecha de ingreso del censo (llegada al
//   servicio) no corta: un cultivo de Urgencias/UCI de la misma hospitalización sí entra.
// · K7: «mismo paciente, nombre distinto en WinLab» (cama 3-152): la app acepta el bloque con la MISMA regla del robot;
//   homónimo con otra fecha de nacimiento, otro sexo o gemela con otro nombre de pila siguen fuera.
// · K8: _plNombresPilaParecidos (app) responde igual que nombresPilaParecidos (rpa/lib.js).
// · K10 (2 dic 2026, cama 3-154): _plApellidosEquivalentes (app) responde igual que apellidosEquivalentes (robot) en
//   muchos pares; K11: _wlReportFilter acepta el bloque con el apellido capturado distinto (VEGA/BEGA, misma FNAC y
//   sexo) como «partial» (solo __target); otra FNAC, otro sexo, gemelo del expediente o censo sin edad → fuera.
// Pacientes y datos ficticios.   node tests/headless/app_cultivos.js   (ver run_all.sh)
const { launch } = require('./_browser');
const path = require('path'); const { pathToFileURL } = require('url');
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
const d0 = new Date();
const dias = (n) => new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() - n);
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dmy = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
const PTS = [
  { id: 'c1', cama: '3-401', exp: '26-92001', nombre: 'ANA LUCIA FICTICIA PRUEBA', esp: 'CG', edad: '50', sexo: 'F', estado: 'ESTABLE', dx: 'DX FICTICIO', ingreso: ymd(dias(30)) },
  { id: 'c2', cama: '3-402', exp: '26-92002', nombre: 'BRUNO FICTICIO EJEMPLO', esp: 'CG', edad: '61', sexo: 'M', estado: 'ESTABLE', dx: 'DX FICTICIO', ingreso: ymd(dias(30)) },
  { id: 'c3', cama: '3-403', exp: '26-92003', nombre: 'CARLA FICTICIA MUESTRA', esp: 'CG', edad: '40', sexo: 'F', estado: 'ESTABLE', dx: 'DX FICTICIO', ingreso: ymd(dias(30)) },
  { id: 'c4', cama: '3-404', exp: '26-92004', nombre: 'DIEGO FICTICIO SIMULADO', esp: 'CG', edad: '70', sexo: 'M', estado: 'ESTABLE', dx: 'DX FICTICIO', ingreso: ymd(dias(30)) },
  { id: 'c5', cama: '3-405', exp: '26-92005', nombre: 'ELENA FICTICIA INVENTADA', esp: 'CG', edad: '35', sexo: 'F', estado: 'ESTABLE', dx: 'DX FICTICIO', ingreso: ymd(dias(30)) },
  { id: 'c6', cama: '3-406', exp: '26-92006', nombre: 'FABIOLA FICTICIA ENSAYO', esp: 'CG', edad: '44', sexo: 'F', estado: 'ESTABLE', dx: 'DX FICTICIO', ingreso: ymd(dias(30)) },
  { id: 'c7', cama: '3-407', exp: '26-92007', nombre: 'GERARDO FICTICIO PRUEBAS', esp: 'CG', edad: '58', sexo: 'M', estado: 'ESTABLE', dx: 'DX FICTICIO', ingreso: ymd(dias(5)) },
  { id: 'c8', cama: '3-408', exp: '26-92008', nombre: 'MA. VICTORIA FICTICIA EJEMPLAR', esp: 'CG', edad: '60', sexo: 'F', estado: 'ESTABLE', dx: 'DX FICTICIO', ingreso: ymd(dias(30)) },
];
const NPTS = PTS.length;
// Vista vieja winlab_cultivos: una fila por día de corrida (como en producción) para 3-401 y una positiva para 3-404.
const VISTA = [
  { exp: '26-92001', cama: '3-401', nombre: PTS[0].nombre, fecha: ymd(dias(0)), tipo: 'Hemocultivo', germen: '', resultado: 'Negativo', texto_origen: '', busqueda: null },
  { exp: '26-92001', cama: '3-401', nombre: PTS[0].nombre, fecha: ymd(dias(1)), tipo: 'Hemocultivo', germen: '', resultado: 'Negativo', texto_origen: '', busqueda: null },
  { exp: '26-92004', cama: '3-404', nombre: PTS[3].nombre, fecha: ymd(dias(2)), tipo: 'Urocultivo', germen: 'Proteus mirabilis', resultado: 'POSITIVO', texto_origen: '', busqueda: null },
];
(async () => {
  const browser = await launch(); const page = await browser.newPage({ viewport: { width: 834, height: 1194 } });
  const errors = []; page.on('pageerror', e => errors.push(String((e && e.stack) || e).slice(0, 300)));
  const gets = {};
  await page.route('**/vendor/supabase*', r => r.abort());
  await page.route('**/rest/v1/**', async (route) => {
    const req = route.request(); const url = req.url().replace(/^https?:\/\/[^/]+/, ''); const m = req.method();
    const json = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
    if (m === 'GET') { const t = (url.match(/^\/rest\/v1\/([a-z_]+)/) || [])[1] || '?'; gets[t] = (gets[t] || 0) + 1; }
    if (url.startsWith('/rest/v1/patients') && m === 'GET') return json(200, PTS);
    if (url.startsWith('/rest/v1/winlab_cultivos') && m === 'GET') return json(200, VISTA);
    if (url.startsWith('/rest/v1/notes') && m !== 'GET') return json(201, [{}]);
    return json(200, []);
  });
  await page.addInitScript(MOCK);
  let pass = 0, fail = 0; const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' :: ' + x : '')); } };
  await page.goto(BASE_URL + '/index.html', { waitUntil: 'load', timeout: 90000 });
  await page.waitForFunction((n) => typeof patients !== 'undefined' && patients.length === n, NPTS, { timeout: 30000 });
  await page.waitForTimeout(1500);
  // La vista vieja (cuadro «🧫 Cultivos (lab)») ya cargada
  await page.evaluate(() => window.__plLoadCultivos && window.__plLoadCultivos());
  const getsAntes = JSON.stringify(gets);

  const F = {};
  [0, 1, 2, 3, 4, 5, 6, 12, 23, 28, 35, 40, 50, 55].forEach(n => { F['d' + n] = dmy(dias(n)); F['i' + n] = ymd(dias(n)); });
  F.fnac60 = '15/03/' + (d0.getFullYear() - 60); F.fnacOtra = '16/03/' + (d0.getFullYear() - 60);
  const res = await page.evaluate(async (F) => {
    const out = {};
    const hdr = (ap, nom, sx, fnac) => ({ '': '', 'CODIGO PACIENTE': '1', 'APELLIDOS COMPLETOS': ap, NOMBRE: nom, SEXO: sx, 'FECHA DE NAC.': fnac, __cells: ['', '', '1', ap, nom, sx, fnac], __hasLink: false });
    // __cells: [.., .., orden, toma, validación, servicio] (como WinLab)
    const rep = (orden, toma, valida, valores, extra) => Object.assign({ '': '', 'CODIGO PACIENTE': orden, 'APELLIDOS COMPLETOS': toma, NOMBRE: valida, SEXO: 'CIRUGIA GENERAL', __cells: ['', '', orden, toma, valida, 'CIRUGIA GENERAL'], __hasLink: true, __target: true, valores: valores || [] }, extra || {});
    const sec = (tipo, resultado, germenes, detalle) => ({ nombre: '', tipo, muestra: '', resultado, detalle: detalle || '', germenes: (germenes || []).map(g => ({ nombre: g[0], flags: g[1] || [], ufc: '', antibiograma: g[2] || [] })), antibiograma: [] });
    // Con el renglón «CULTIVO» de `valores` que trae WinLab (salvo el caso sin valores, que lo pone en [])
    const cult = (secciones, resultado) => ({ valores: [{ estudio: 'CULTIVO', valor: resultado === 'PENDIENTE' ? 'EN PROCESO' : resultado, unidad: '', referencia: '' }], cultivo: { v: 3, tipo: secciones[0].tipo, resultado, germenes: [], antibiograma: [], secciones }, cultivo_texto: 'CULTIVO FICTICIO\n' + secciones.map(s => s.tipo + ' ' + s.resultado).join('\n') });
    const row = (exp, paciente, reportes, fecha, horasAtras) => ({ exp, paciente, fecha, scraped_at: new Date(Date.now() - (horasAtras || 1) * 3600e3).toISOString(), data: { headers: [], reportes } });
    const BH = [{ estudio: 'LEUCOCITOS', valor: '9.10', unidad: '10³/μL', referencia: '4.00 - 10.00' }, { estudio: 'HEMOGLOBINA', valor: '12.10', unidad: 'g/dL', referencia: '12.00 - 16.00' }, { estudio: 'PLAQUETAS', valor: '250', unidad: '10³/μL', referencia: '130 - 400' }];
    const P = (cama) => patients.find(p => p.cama === cama);
    patients.forEach(p => { noteData[pid(p)] = defaultData(); });

    // ── 3-401: hemocultivos de la orden 2611000001 en dos versiones (parcial validada antes, final después) ─────────
    const H1 = hdr('FICTICIA PRUEBA', 'ANA LUCIA', 'FEMENINO', '01/01/1976');
    const parcial = rep('2611000001', F.d3 + ' 08:00', F.d2 + ' 11:46', [], cult([sec('Hemocultivo periférico 1', 'PENDIENTE'), sec('Hemocultivo central', 'PENDIENTE')], 'PENDIENTE'));
    const final = rep('2611000001', F.d3 + ' 08:00', F.d1 + ' 11:08', [{ estudio: 'CULTIVO', valor: 'DESARROLLO NEGATIVO A 5 DIAS', unidad: '', referencia: '' }],
      cult([sec('Hemocultivo periférico 1', 'NEGATIVO', [], 'negativo a 5 días'), sec('Hemocultivo central', 'POSITIVO', [['Burkholderia cepacia']])], 'POSITIVO'));
    // Respaldo: misma orden, otra toma (minutos después) solo con la sección pendiente, validada antes que la final.
    const parcialOtraToma = rep('2611000002', F.d3 + ' 09:00', F.d2 + ' 12:00', [], cult([sec('Urocultivo', 'PENDIENTE')], 'PENDIENTE'));
    const finalOtraToma = rep('2611000002', F.d3 + ' 09:05', F.d1 + ' 13:40', [], cult([sec('Urocultivo', 'NEGATIVO', [], 'negativo a 2 días')], 'NEGATIVO'));
    // ── 3-402: positivo leído del PDF SIN valores ───────────────────────────────────────────────────────────────
    const H2 = hdr('FICTICIO EJEMPLO', 'BRUNO', 'MASCULINO', '03/03/1965');
    const sinValores = rep('2611000010', F.d5 + ' 10:00', F.d2 + ' 09:00', [], Object.assign(cult([sec('Cultivo de secreción', 'POSITIVO', [['Citrobacter freundii'], ['Klebsiella oxytoca', ['BLEE']]])], 'POSITIVO'), { valores: [] }));
    // ── 3-403: negativo de hace 28 d, positivo de hace 28 d y negativo de ayer ───────────────────────────────────
    const H3 = hdr('FICTICIA MUESTRA', 'CARLA', 'FEMENINO', '01/01/1986');
    const negViejo = rep('2611000020', F.d28 + ' 07:00', F.d23 + ' 10:00', [], cult([sec('Hemocultivo periférico 1', 'NEGATIVO', [], 'negativo a 5 días')], 'NEGATIVO'));
    const posViejo = rep('2611000021', F.d28 + ' 07:10', F.d23 + ' 10:05', [], cult([sec('Hemocultivo central', 'POSITIVO', [['Escherichia coli']])], 'POSITIVO'));
    const negNuevo = rep('2611000022', F.d1 + ' 07:00', F.d0 + ' 06:00', [], cult([sec('Urocultivo', 'NEGATIVO', [], 'negativo a 1 día')], 'NEGATIVO'));
    // ── 3-404: sin cultivos del PDF (el cuadro viejo de la vista sí se muestra) ───────────────────────────────────
    const H4 = hdr('FICTICIO SIMULADO', 'DIEGO', 'MASCULINO', '04/04/1956');
    // ── 3-405: el cultivo solo viene en la fila de antier (se cayó de la página 1 hoy) ────────────────────────────
    const H5 = hdr('FICTICIA INVENTADA', 'ELENA', 'FEMENINO', '05/05/1991');
    const soloViejo = rep('2611000030', F.d5 + ' 08:00', F.d2 + ' 08:30', [], cult([sec('Cultivo de herida', 'POSITIVO', [['Pseudomonas aeruginosa']])], 'POSITIVO'));

    // ── 3-406: versiones con y sin rep.cultivo (K1e-g) ─────────────────────────────────────────────────────────────
    const H6 = hdr('FICTICIA ENSAYO', 'FABIOLA', 'FEMENINO', '06/06/1982');
    // K1e: la vieja trae el PDF (Urocultivo E. coli BLEE); la nueva, solo la tabla «CULTIVO=POSITIVO», sin rep.cultivo.
    const uroViejaPdf = rep('2611000040', F.d4 + ' 08:00', F.d2 + ' 09:00', [{ estudio: 'CULTIVO', valor: 'POSITIVO', unidad: '', referencia: 'Sin desarrollo' }],
      { cultivo: { v: 3, tipo: 'Urocultivo', resultado: 'POSITIVO', germenes: [], antibiograma: [], secciones: [sec('Urocultivo', 'POSITIVO', [['Escherichia coli', ['BLEE']]])] }, cultivo_texto: 'UROCULTIVO FICTICIO' });
    const uroNuevaSinPdf = rep('2611000040', F.d4 + ' 08:00', F.d1 + ' 10:00', [{ estudio: 'CULTIVO', valor: 'POSITIVO', unidad: '', referencia: 'Sin desarrollo' }]);
    // K1f (forma de 3-161): la vieja trae el cultivo PENDIENTE; la nueva solo el citoquímico (sin cultivo).
    const hemoPend = rep('2611000041', F.d3 + ' 23:00', F.d3 + ' 23:48', [], cult([sec('Cultivo de líquido peritoneal', 'PENDIENTE')], 'PENDIENTE'));
    const citoNuevo = rep('2611000041', F.d3 + ' 23:00', F.d2 + ' 01:02', [{ estudio: 'GLUCOSA EN LIQUIDO', valor: '80', unidad: 'mg/dL', referencia: '' }, { estudio: 'PROTEINAS EN LIQUIDO', valor: '2.1', unidad: 'g/dL', referencia: '' }]);
    // K1g: la vieja con rep.cultivo PENDIENTE; la nueva sin rep.cultivo pero con resultado en la tabla → gana la nueva.
    const liqPend = rep('2611000042', F.d5 + ' 08:00', F.d4 + ' 09:00', [], cult([sec('Cultivo de líquido pleural', 'PENDIENTE')], 'PENDIENTE'));
    const liqNuevoValores = rep('2611000042', F.d5 + ' 08:00', F.d1 + ' 09:00', [{ estudio: 'CULTIVO', valor: 'NO DESARROLLO', unidad: '', referencia: 'SIN DESARROLLO' }]);
    // ── 3-407 (ingreso hace 5 d): respaldo por orden + toma (K1b) y ventana de filas anteriores (K6) ───────────────────
    const H7 = hdr('FICTICIO PRUEBAS', 'GERARDO', 'MASCULINO', '07/07/1968');
    const viejo40 = rep('2611000052', F.d55 + ' 08:00', F.d50 + ' 09:00', [], cult([sec('Cultivo de herida', 'POSITIVO', [['Serratia marcescens']])], 'POSITIVO'));
    const otroInternamiento = rep('2611000053', F.d12 + ' 08:00', F.d6 + ' 09:00', [], cult([sec('Cultivo de herida', 'POSITIVO', [['Proteus vulgaris']])], 'POSITIVO'));
    const dentroVentana = rep('2611000054', F.d3 + ' 08:00', F.d2 + ' 09:00', [], cult([sec('Cultivo de herida', 'POSITIVO', [['Enterobacter cloacae']])], 'POSITIVO'));
    // ── 3-408: mismo paciente con otro nombre de pila en WinLab (K7) ─────────────────────────────────────────────────
    const H8mal = hdr('FICTICIA EJEMPLAR', 'MA VIRGINIA', 'FEMENINO', F.fnac60);
    const H8ok = hdr('FICTICIA EJEMPLAR', 'MA. VICTORIA', 'FEMENINO', F.fnac60);
    const H8otraFnac = hdr('FICTICIA EJEMPLAR', 'MA. VIRGINIA', 'FEMENINO', F.fnacOtra);
    const H8otroSexo = hdr('FICTICIA EJEMPLAR', 'MA. VIRGINIA', 'MASCULINO', F.fnac60);
    const H8gemela = hdr('FICTICIA EJEMPLAR', 'MARIA FERNANDA', 'FEMENINO', F.fnac60);
    const cultMal = rep('2611000060', F.d1 + ' 08:36', F.d1 + ' 12:19', [], cult([sec('Urocultivo', 'POSITIVO', [['Klebsiella pneumoniae']])], 'POSITIVO'));
    const cultOtraFnac = rep('2611000062', F.d1 + ' 09:00', F.d1 + ' 13:00', [], cult([sec('Cultivo de herida', 'POSITIVO', [['Acinetobacter baumannii']])], 'POSITIVO'));
    const cultOtroSexo = rep('2611000063', F.d1 + ' 09:10', F.d1 + ' 13:10', [], cult([sec('Cultivo de herida', 'POSITIVO', [['Morganella morganii']])], 'POSITIVO'));
    const cultGemela = rep('2611000064', F.d1 + ' 09:20', F.d1 + ' 13:20', [], cult([sec('Cultivo de herida', 'POSITIVO', [['Stenotrophomonas maltophilia']])], 'POSITIVO'));

    const rows = [
      // 3-401: la fila de antier solo traía la parcial; la de hoy, las dos versiones (lista de WinLab: validación más nueva arriba)
      row('26-92001', P('3-401').nombre, [H1, rep('2611000003', F.d2 + ' 06:00', F.d2 + ' 07:00', BH), parcial], F.i2, 48),
      row('26-92001', P('3-401').nombre, [H1, rep('2611000004', F.d0 + ' 06:00', F.d0 + ' 07:00', BH), final, parcial], F.i0, 1),
      row('26-92006', P('3-406').nombre, [H6, rep('2611000049', F.d0 + ' 06:00', F.d0 + ' 07:00', BH), uroNuevaSinPdf, citoNuevo, liqNuevoValores, uroViejaPdf, hemoPend, liqPend], F.i0, 1),
      row('26-92007', P('3-407').nombre, [H7, rep('2611000050', F.d2 + ' 06:00', F.d2 + ' 07:00', BH), viejo40, otroInternamiento, dentroVentana], F.i2, 48),
      row('26-92007', P('3-407').nombre, [H7, rep('2611000051', F.d0 + ' 06:00', F.d0 + ' 07:00', BH), finalOtraToma, parcialOtraToma], F.i0, 1),
      row('26-92008', P('3-408').nombre, [H8mal, cultMal, H8ok, rep('2611000061', F.d0 + ' 06:00', F.d0 + ' 07:00', BH), H8otraFnac, cultOtraFnac, H8otroSexo, cultOtroSexo, H8gemela, cultGemela], F.i0, 1),
      row('26-92002', P('3-402').nombre, [H2, rep('2611000011', F.d0 + ' 06:00', F.d0 + ' 07:00', BH), sinValores], F.i0, 1),
      row('26-92003', P('3-403').nombre, [H3, rep('2611000023', F.d0 + ' 06:00', F.d0 + ' 07:00', BH), negNuevo, posViejo, negViejo], F.i0, 1),
      row('26-92004', P('3-404').nombre, [H4, rep('2611000025', F.d0 + ' 06:00', F.d0 + ' 07:00', BH)], F.i0, 1),
      row('26-92005', P('3-405').nombre, [H5, rep('2611000031', F.d2 + ' 06:00', F.d2 + ' 07:00', BH), soloViejo], F.i2, 48),
      row('26-92005', P('3-405').nombre, [H5, rep('2611000032', F.d0 + ' 06:00', F.d0 + ' 07:00', BH)], F.i0, 1),
    ];
    const latest = {}, all = {};
    rows.forEach(r => { latest[r.exp] = r; (all[r.exp] = all[r.exp] || []).push(r); });
    winlabByExp = latest; winlabRowsByExp = all; _winlabExpIndex = null;
    await applyWinlabSyncToPatients({ verbose: false });
    const C = (cama) => (_winlabCultByK[pid(P(cama))] || []).map(c => ({ f: c.fecha, t: c.tipo, o: c.organismo, pos: !!c.positivo, pend: !!c.pendiente, pdf: !!c.pdf }));
    ['3-401', '3-402', '3-403', '3-404', '3-405', '3-406', '3-407', '3-408'].forEach(c => { out[c] = C(c); });
    // K7e: misma fila, censo sin edad → el bloque con otro nombre de pila no entra
    { const id8 = _wlIdent(P('3-408')); id8.edad = ''; const f8 = _wlReportFilter(rows.find(r => r.exp === '26-92008'), id8); let vio = false; rows.find(r => r.exp === '26-92008').data.reportes.forEach(r => { const u = f8(r); if (r === cultMal) vio = u; }); out.k7SinEdad = vio; }
    const p3 = P('3-403');
    try { out.nota = _plneBuild(p3, noteData[pid(p3)]); } catch (e) { out.nota = 'ERR ' + e.message; }
    try { out.entrega = _egCultivos(p3, noteData[pid(p3)]); } catch (e) { out.entrega = ['ERR ' + e.message]; }
    const p1 = P('3-401');
    try { out.nota1 = _plneBuild(p1, noteData[pid(p1)]); } catch (e) { out.nota1 = 'ERR ' + e.message; }
    try { out.entrega1 = _egCultivos(p1, noteData[pid(p1)]); } catch (e) { out.entrega1 = ['ERR ' + e.message]; }
    return out;
  }, F);
  const getsDespues = JSON.stringify(gets);

  // ── (1) versiones de la misma orden ───────────────────────────────────────────────────────────────────────────
  const c1 = res['3-401'];
  check('K1 dos versiones de la misma orden (parcial «en proceso» + final positiva): un solo resultado final, sin «en proceso»',
    c1.some(c => c.t === 'Hemocultivo central' && c.pos && /Burkholderia cepacia/.test(c.o)) && c1.some(c => c.t === 'Hemocultivo periférico 1' && !c.pos && !c.pend) && !c1.some(c => c.pend) && c1.filter(c => /^Hemocultivo/.test(c.t)).length === 2, JSON.stringify(c1));
  const c7 = res['3-407'];
  check('K1b respaldo: la sección pendiente de OTRA toma de la misma orden se conserva (solo la misma orden + toma la descarta)',
    c7.filter(c => c.t === 'Urocultivo').length === 2 && c7.some(c => c.t === 'Urocultivo' && c.pend) && c7.some(c => c.t === 'Urocultivo' && !c.pend), JSON.stringify(c7));
  // ── versiones con y sin rep.cultivo ───────────────────────────────────────────────────────────────────────────
  const c6 = res['3-406'];
  check('K1e versión vieja con PDF (Urocultivo E. coli BLEE) + nueva sin cultivo (CULTIVO=POSITIVO): se conservan tipo, germen y BLEE',
    c6.filter(c => c.f === F.i4).length === 1 && c6.some(c => c.f === F.i4 && c.t === 'Urocultivo' && c.pos && c.pdf && /Escherichia coli \(BLEE\)/.test(c.o)), JSON.stringify(c6));
  check('K1f versión vieja con cultivo PENDIENTE + nueva solo con citoquímico (forma de 3-161): el cultivo sigue «en proceso»',
    c6.some(c => c.f === F.i3 && /peritoneal/.test(c.t) && c.pend), JSON.stringify(c6));
  check('K1g versión vieja con cultivo PENDIENTE + nueva sin cultivo con resultado en la tabla: gana la nueva (sin «en proceso»)',
    c6.filter(c => c.f === F.i5).length === 1 && c6.some(c => c.f === F.i5 && !c.pend && /Sin desarrollo/.test(c.o)), JSON.stringify(c6));
  // ── filas anteriores: ventana de 30 días y del internamiento ─────────────────────────────────────────────────
  check('K6 fila anterior: el cultivo con toma de hace 55 d (fuera de la ventana de 45 d) no entra', !c7.some(c => /Serratia/.test(c.o)), JSON.stringify(c7));
  check('K6b fila anterior: un cultivo tomado ANTES del ingreso al servicio (Urgencias/UCI, misma hospitalización) sí entra', c7.some(c => /Proteus vulgaris/.test(c.o)), JSON.stringify(c7));
  check('K6c fila anterior: el cultivo con toma dentro del internamiento sí entra', c7.some(c => /Enterobacter cloacae/.test(c.o)), JSON.stringify(c7));
  // ── mismo paciente, nombre distinto en WinLab ─────────────────────────────────────────────────────────────────
  const c8 = res['3-408'];
  check('K7 encabezado con otro nombre de pila (MA VIRGINIA) y mismos apellidos, fecha de nacimiento y sexo que el aceptado (MA. VICTORIA): sus reportes entran',
    c8.some(c => /Klebsiella pneumoniae/.test(c.o)), JSON.stringify(c8));
  check('K7b homónimo de apellidos con otra fecha de nacimiento: fuera aunque el robot lo marcara', !c8.some(c => /Acinetobacter/.test(c.o)), JSON.stringify(c8));
  check('K7c otro sexo: fuera', !c8.some(c => /Morganella/.test(c.o)), JSON.stringify(c8));
  check('K7d gemela del mismo sexo con otro nombre de pila (MARIA FERNANDA): fuera', !c8.some(c => /Stenotrophomonas/.test(c.o)), JSON.stringify(c8));
  check('K7e la regla no se aplica si el censo no tiene edad', res.k7SinEdad === false, String(res.k7SinEdad));
  check('K1c nota y entrega de 3-401 sin «en proceso»', !/EN PROCESO/.test(res.nota1) && !res.entrega1.some(s => /en proceso/i.test(s)) && /BURKHOLDERIA CEPACIA/i.test(res.nota1), JSON.stringify(res.entrega1));
  // ── (2) cultivo del PDF sin valores ───────────────────────────────────────────────────────────────────────────
  const c2 = res['3-402'];
  check('K2 cultivo con cultivo{} y valores=[] aparece (Citrobacter + Klebsiella BLEE)', c2.length === 1 && c2[0].pos && /Citrobacter freundii/.test(c2[0].o) && /Klebsiella oxytoca \(BLEE\)/.test(c2[0].o), JSON.stringify(c2));
  // ── (3) nota y entrega: antigüedad ────────────────────────────────────────────────────────────────────────────
  const c3 = res['3-403'];
  check('K3 los tres cultivos de 3-403 siguen en memoria (caja de la tarjeta)', c3.length === 3, JSON.stringify(c3));
  const cultNota = (res.nota.match(/CULTIVOS: [^\n]*/) || [''])[0];
  check('K3b nota: el negativo de hace 28 d no sale', !/HEMOCULTIVO PERIFÉRICO 1/.test(cultNota), cultNota);
  check('K3c nota: el positivo de hace 28 d sale con «hace 28 d»', /HEMOCULTIVO CENTRAL DEL [\d.]+ \(HACE 28 D\)[^;]*ESCHERICHIA COLI/i.test(cultNota), cultNota);
  check('K3d nota: el urocultivo de ayer sale sin antigüedad', /UROCULTIVO DEL [\d.]+ SIN DESARROLLO/.test(cultNota) && !/UROCULTIVO DEL [\d.]+ \(HACE/.test(cultNota), cultNota);
  check('K3e entrega: el negativo de hace 28 d no sale; el positivo sí, con «hace 28 d»; el de ayer sin antigüedad',
    !res.entrega.some(s => /periférico 1/i.test(s)) && res.entrega.some(s => /\(hace 28 d\)/.test(s) && /Escherichia coli/.test(s)) && res.entrega.some(s => /Urocultivo/.test(s) && !/hace/.test(s)), JSON.stringify(res.entrega));
  // ── (5) cultivo solo en una fila anterior ─────────────────────────────────────────────────────────────────────
  const c5 = res['3-405'];
  check('K5 cultivo que solo viene en una fila anterior del robot sigue en memoria', c5.some(c => c.pos && /Pseudomonas aeruginosa/.test(c.o)), JSON.stringify(c5));
  check('K5b sin consultas nuevas a Supabase al juntar filas', getsAntes === getsDespues, getsAntes + ' → ' + getsDespues);

  // ── K8: _plNombresPilaParecidos (app) = nombresPilaParecidos (robot) ─────────────────────────────────────────────
  const lib = await import(pathToFileURL(path.join(__dirname, '..', '..', 'rpa', 'lib.js')).href);
  const nombres = ['MA. VICTORIA', 'MA VIRGINIA', 'MARIA VICTORIA', 'GRACIELA', 'GABRIELA', 'CECILIO', 'CEALIO', 'BRANDON', 'BRANDO YISHAR', 'MARIA JOSE', 'MARIA FERNANDA',
    'JUAN', 'PEDRO', 'ANA SOFIA', 'ANA LUISA', 'ANTONIO', 'ANTONIA', 'JUAN CARLOS', 'JUAN PABLO', 'JOSE LUIS', 'LUIS', 'MA. GPE.', 'GUADALUPE', 'J. JESUS', 'JESÚS', 'ÁNGELES',
    'ANGELES', 'DEL CARMEN', 'MARIA DEL CARMEN', 'CARMEN', 'MIGUEL', 'MANUEL', 'ROSA', 'ROSARIO', 'FCO. JAVIER', 'FRANCISCO JAVIER', '', 'X', 'LUZ', 'LUZ MARIA', 'ELSA', 'ELENA'];
  const pares = []; nombres.forEach(a => nombres.forEach(b => pares.push([a, b])));
  const enApp = await page.evaluate((pp) => pp.map(([a, b]) => _plNombresPilaParecidos(a, b)), pares);
  const difs = pares.filter((pr, i) => lib.nombresPilaParecidos(pr[0], pr[1]) !== enApp[i]);
  check('K8 _plNombresPilaParecidos (app) responde EXACTAMENTE igual que nombresPilaParecidos (robot) en ' + pares.length + ' pares', difs.length === 0, JSON.stringify(difs.slice(0, 5)));
  const esperados = [['MA. VICTORIA', 'MA. VIRGINIA', true], ['GRACIELA', 'GABRIELA', true], ['CECILIO', 'CEALIO', true], ['BRANDON', 'BRANDO YISHAR', true], ['MARIA JOSE', 'MARIA FERNANDA', false], ['JUAN', 'PEDRO', false]];
  const malE = await page.evaluate((ee) => ee.filter(([a, b, e]) => _plNombresPilaParecidos(a, b) !== e), esperados);
  check('K8b casos de la regla en la app (VICTORIA/VIRGINIA, GRACIELA/GABRIELA, CECILIO/CEALIO, BRANDON/BRANDO YISHAR sí; MARIA JOSE/MARIA FERNANDA, JUAN/PEDRO no)', malE.length === 0, JSON.stringify(malE));

  // ── K10: _plApellidosEquivalentes (app) = apellidosEquivalentes (robot) ─────────────────────────────────────────
  const apes = ['VILLARREAL VENTURA', 'VILLAREAL VENTURA', 'VENTURA VILLARREAL', 'VILLARREAL', 'VEGA', 'BEGA', 'VEGA RUIZ', 'BEGA RUIZ', 'HERRERA', 'ERRERA',
    'HERRERA LUNA', 'ERRERA LUNA', 'MUÑOZ', 'MUNOZ', 'MUÑÓZ', 'NUÑEZ', 'NUNEZ', 'VAZQUEZ', 'VASQUEZ', 'BASQUEZ', 'VÁZQUEZ', 'CEBALLOS', 'CEBAYOS', 'VALLE', 'VAYE',
    'LARA', 'LARRA', 'SOTO', 'SOTA', 'ROSAS', 'ROSA', 'MEJIA', 'MEGIA', 'GARCIA', 'GARSIA', 'GARCIA LOPEZ', 'GARCIA LOPES', 'PEREZ GARCIA', 'GARCIA PEREZ',
    'DE LA ROSA PEREZ', 'DE LA ROSA PERES', 'DEL VALLE DIAZ', 'DEL BALLE DIAZ', 'HUERTA', 'UERTA', 'ZAVALA', 'SABALA', 'YAÑEZ', 'LLANES', 'ALVAREZ', 'ALBAREZ',
    'GONZÁLEZ HERNÁNDEZ', 'GONSALEZ ERNANDEZ', 'MA. LOPEZ', '', 'X', 'O', 'DIAZ DE LEON', 'DIAS DE LEON'];
  const paresAp = []; apes.forEach(a => apes.forEach(b => paresAp.push([a, b])));
  const enAppAp = await page.evaluate((pp) => pp.map(([a, b]) => _plApellidosEquivalentes(a, b)), paresAp);
  const difsAp = paresAp.filter((pr, i) => lib.apellidosEquivalentes(pr[0], pr[1]) !== enAppAp[i]);
  check('K10 _plApellidosEquivalentes (app) responde EXACTAMENTE igual que apellidosEquivalentes (robot) en ' + paresAp.length + ' pares', difsAp.length === 0, JSON.stringify(difsAp.slice(0, 5)));
  const espAp = [['VEGA RUIZ', 'BEGA RUIZ', true], ['VILLARREAL VENTURA', 'VILLAREAL VENTURA', true], ['HERRERA', 'ERRERA', true], ['VENTURA VILLARREAL', 'VILLARREAL VENTURA', false], ['ROSAS', 'ROSA', false]];
  const malAp = await page.evaluate((ee) => ee.filter(([a, b, e]) => _plApellidosEquivalentes(a, b) !== e), espAp);
  check('K10b casos de la regla en la app (VEGA/BEGA, VILLARREAL/VILLAREAL, HERRERA/ERRERA sí; apellidos invertidos, ROSAS/ROSA no)', malAp.length === 0, JSON.stringify(malAp));
  // _wlMismoPacienteVariante (app) = mismoPacienteVariante (robot) en una rejilla de bloques
  const hoyY = d0.getFullYear(), fnacV = '15/03/' + (hoyY - 60), fnacV2 = '16/03/' + (hoyY - 60);
  const anclaV = { apellidos: 'VEGA RUIZ', nombre: 'ROSA ELENA', sexo: 'F', fnac: fnacV };
  const bloques = [];
  ['BEGA RUIZ', 'VEGA RUIZ', 'RUIZ BEGA', 'BEGA RUIS', 'VEGA'].forEach(ap => ['ROSA ELENA', 'ROSA ELENA', 'ROSA HELENA', 'MARIA FERNANDA', ''].forEach(no => ['F', 'M', ''].forEach(sx =>
    [fnacV, fnacV2, '01/01/' + (hoyY - 60), ''].forEach(fn => [60, 61, 64, null].forEach(ed => bloques.push([{ apellidos: ap, nombre: no, sexo: sx, fnac: fn }, ed]))))));
  const enAppV = await page.evaluate(([bb, an]) => bb.map(([b, ed]) => _wlMismoPacienteVariante(b, an, ed)), [bloques, anclaV]);
  const difsV = bloques.filter(([b, ed], i) => lib.mismoPacienteVariante({ ...b, nombrePila: b.nombre }, { ...anclaV, nombrePila: anclaV.nombre }, ed) !== enAppV[i]);
  check('K10c _wlMismoPacienteVariante (app) = mismoPacienteVariante (robot) en ' + bloques.length + ' bloques', difsV.length === 0, JSON.stringify(difsV.slice(0, 3)));

  // ── K11: _wlReportFilter con el apellido capturado distinto (VEGA/BEGA) ─────────────────────────────────────────
  const k11 = await page.evaluate(([fnacV, fnacV2, hoyDmy]) => {
    const hdr = (ap, nom, sx, fnac) => ({ 'APELLIDOS COMPLETOS': ap, NOMBRE: nom, SEXO: sx, 'FECHA DE NAC.': fnac, __cells: ['', '', '1', ap, nom, sx, fnac], __hasLink: false });
    const rep = (orden, target) => ({ __cells: ['', '', orden, hoyDmy + ' 08:00', hoyDmy + ' 09:00', 'CIRUGIA GENERAL'], __hasLink: true, __target: target !== false });
    const H = { ok: hdr('VEGA RUIZ', 'ROSA ELENA', 'FEMENINO', fnacV), bega: hdr('BEGA RUIZ', 'ROSA ELENA', 'FEMENINO', fnacV),
      begaNoTarget: hdr('BEGA RUIZ', 'ROSA ELENA', 'FEMENINO', fnacV), otraFnac: hdr('BEGA RUIZ', 'ROSA ELENA', 'FEMENINO', fnacV2),
      otroSexo: hdr('BEGA RUIZ', 'ROSA ELENA', 'MASCULINO', fnacV), otroNombre: hdr('BEGA RUIZ', 'MARIA FERNANDA', 'FEMENINO', fnacV) };
    const R = { ok: rep('3000001'), bega: rep('3000002'), begaNoTarget: rep('3000003', false), otraFnac: rep('3000004'), otroSexo: rep('3000005'), otroNombre: rep('3000006') };
    // El bloque con la variante va ANTES del que coincide por nombre (como en 3-154).
    const reportes = [H.bega, R.bega, H.begaNoTarget, R.begaNoTarget, H.otraFnac, R.otraFnac, H.otroSexo, R.otroSexo, H.otroNombre, R.otroNombre, H.ok, R.ok];
    const row = { exp: '26-99154', paciente: 'ROSA ELENA VEGA RUIZ', data: { reportes } };
    const usa = (ident) => { const f = _wlReportFilter(row, ident); const out = {}; reportes.forEach(r => { const u = f(r); Object.keys(R).forEach(k => { if (R[k] === r) out[k] = u; }); }); return out; };
    const base = { names: ['ROSA ELENA VEGA RUIZ'], aliasLibre: '', twins: [], edad: '60' };
    return { normal: usa(base), sinEdad: usa({ ...base, edad: '' }), gemelo: usa({ ...base, twins: ['ROSA ELENA BEGA RUIZ'] }) };
  }, [fnacV, fnacV2, dmy(d0)]);
  check('K11 bloque BEGA RUIZ con la misma FNAC, sexo y nombre que el aceptado VEGA RUIZ: su reporte __target entra', k11.normal.bega === true && k11.normal.ok === true, JSON.stringify(k11.normal));
  check('K11b sigue «partial»: el reporte SIN __target del bloque con la variante queda fuera', k11.normal.begaNoTarget === false, JSON.stringify(k11.normal));
  check('K11c otra FNAC, otro sexo u otro nombre de pila (MARIA FERNANDA): fuera', k11.normal.otraFnac === false && k11.normal.otroSexo === false && k11.normal.otroNombre === false, JSON.stringify(k11.normal));
  check('K11d censo sin edad: el bloque con la variante no entra (el aceptado por nombre sí)', k11.sinEdad.bega === false && k11.sinEdad.ok === true, JSON.stringify(k11.sinEdad));
  check('K11e gemelo del expediente con ese nombre (ROSA ELENA BEGA RUIZ): el bloque queda fuera', k11.gemelo.bega === false, JSON.stringify(k11.gemelo));
  // K12 (verificación 2 dic 2026): ancla identificada SIN reportes. El robot antepone el encabezado del ancla (formato
  // WinLab, sin código) y la fila trae solo el bloque con la variante: la app debe aceptarlo con la misma regla.
  const k12 = await page.evaluate(([fnacV, hoyDmy]) => {
    const ancla = { '': '', 'CODIGO PACIENTE': '', 'APELLIDOS COMPLETOS': 'VEGA RUIZ', NOMBRE: 'ROSA ELENA', SEXO: 'FEMENINO', 'FECHA DE NAC.': fnacV,
      __cells: ['', '', '', 'VEGA RUIZ', 'ROSA ELENA', 'FEMENINO', fnacV], __hasLink: false, __anclaSinReportes: true };
    const hdrB = { 'APELLIDOS COMPLETOS': 'BEGA RUIZ', NOMBRE: 'ROSA ELENA', SEXO: 'FEMENINO', 'FECHA DE NAC.': fnacV, __cells: ['', '', '1', 'BEGA RUIZ', 'ROSA ELENA', 'FEMENINO', fnacV], __hasLink: false };
    const r1 = { __cells: ['', '', '3000101', hoyDmy + ' 08:00', hoyDmy + ' 09:00', 'CIRUGIA GENERAL'], __hasLink: true, __target: true };
    const r2 = { __cells: ['', '', '3000102', hoyDmy + ' 10:00', hoyDmy + ' 11:00', 'CIRUGIA GENERAL'], __hasLink: true, __target: true };
    const ident = { names: ['ROSA ELENA VEGA RUIZ'], aliasLibre: '', twins: [], edad: '60' };
    // Como la app: el filtro se aplica en orden a TODOS los renglones (los encabezados fijan de quién es lo que sigue).
    const corre = (reps) => { const f = _wlReportFilter({ exp: '26-99155', paciente: 'ROSA ELENA VEGA RUIZ', data: { reportes: reps } }, ident); const m = new Map(); reps.forEach(r => m.set(r, f(r))); return [m.get(r1), m.get(r2)]; };
    return { con: corre([ancla, hdrB, r1, r2]), sin: corre([hdrB, r1, r2]) };
  }, [fnacV, dmy(d0)]);
  check('K12 ancla SIN reportes: con el encabezado del ancla que antepone el robot, los 2 reportes del bloque BEGA RUIZ entran (sin él no)', k12.con[0] === true && k12.con[1] === true && k12.sin[0] === false, JSON.stringify(k12));

  // ── K13 (2 dic 2026, cama 3-180): la glucosa del citoquímico del LCR NO es un germen ────────────────────────────
  // Filas viejas del robot (parser < v3) guardaron «0 mg/dL 40.0 - 70.0» como germen de un LCR NEGATIVO A 5 DÍAS y la
  // tarjeta decía «Cultivo LCR POSITIVO a 0 mg/dL 40.0 - 70.0». Formas reales de producción, datos ficticios.
  const k13 = await page.evaluate((hoyDmy) => {
    const TX_NEG = 'LIQUIDO CEFALORRAQUIDEO\nTINCION\nGram NO SE OBSERVAN\nBACTERIAS\nNo se observan\nmicroorganismos\nCULTIVO\nCULTIVO DESARROLLO\nNEGATIVO A 5 DIAS\nSin desarrollo\n'
      + 'GLUCOSA EN LIQUIDO\nCEFALORRAQUIDEO\n40.0 mg/dL 40.0 - 70.0\nPROTEINAS EN LIQUIDO\nCEFALORRAQUIDEO\n35.5 mg/dL 15.0 - 45.0\n';
    const TX_CITO = 'GLUCOSA EN LIQUIDO\nCEFALORRAQUIDEO\n40.0 mg/dL 40.0 - 70.0\nRECUENTO CELULAR DE LCR\nLEUCOCITOS 0.136 10³/μL 0.000 - 5.000\n';
    const TX_POS = 'CULTIVO\nCULTIVO POSITIVO Sin desarrollo\nGLUCOSA EN LIQUIDO\nCEFALORRAQUIDEO\n37.0 mg/dL 40.0 - 70.0\n';
    const g = (n, ab) => ({ ufc: '', flags: [], nombre: n, deteccion: '', antibiograma: ab || [] });
    const cult = (tipo, germs, ab) => ({ v: 2, tipo, resultado: 'POSITIVO', germenes: germs.map(x => x.nombre), antibiograma: ab || [],
      secciones: [{ tipo, nombre: '', detalle: '', muestra: '', resultado: 'POSITIVO', germenes: germs, antibiograma: ab || [] }] });
    const vals = [{ valor: '5', unidad: 'DIAS', estudio: 'NEGATIVO A', referencia: '' }, { valor: '40.0', unidad: 'mg/dL', estudio: 'CEFALORRAQUIDEO', referencia: '40.0 - 70.0' }];
    const rep = (cod, c, tx, v) => ({ __cells: ['', '', cod, hoyDmy + ' 08:00', hoyDmy + ' 10:00', 'NEUROCIRUGIA'], __hasLink: true, __target: true, cultivo: c, cultivo_texto: tx, valores: v || [] });
    const ab = [{ cim: '<=4', interp: 'S', antibiotico: 'Amikacina' }];
    const res = (r) => { const x = extractWinlabCulture(r); return x == null ? null : (Array.isArray(x) ? x : [x]).map(c => ({ t: c.tipo, o: c.organismo, pos: c.positivo, g: (c.germenes || []).map(z => z.nombre) })); };
    const a = res(rep('3000201', cult('Cultivo LCR', [g('0 mg/dL 40.0 - 70.0')]), TX_NEG, vals));
    const b = res(rep('3000202', cult('Cultivo LCR', [g('0 mg/dL 40.0 - 70.0'), g('5 mg/dL 15.0 - 45.0')]), TX_NEG));
    const c = res(rep('3000203', cult('Cultivo líquido peritoneal', [g('0 mg/dL 60.0 - 90.0'), g('0 U/L <200')]), TX_NEG));
    const d = res(rep('3000204', cult('Cultivo LCR', [g('Klebsiella pneumoniae', ab), g('8 mg/dL 15.0 - 45.0')], ab), TX_NEG));
    const e = res(rep('3000205', cult('Cultivo LCR', [g('0 mg/dL 40.0 - 70.0')]), TX_CITO, [{ valor: '40.0', unidad: 'mg/dL', estudio: 'CEFALORRAQUIDEO', referencia: '40.0 - 70.0' }]));
    const f = res(rep('3000206', cult('Cultivo LCR', [g('7 mg/dL 15.0 - 45.0')]), TX_POS));
    const v1 = res(rep('3000207', { tipo: 'Cultivo LCR', resultado: 'POSITIVO', germenes: ['0 mg/dL 40.0 - 70.0'], antibiograma: [] }, TX_NEG));
    const v1real = res(rep('3000208', { tipo: 'Urocultivo', resultado: 'POSITIVO', germenes: ['Escherichia coli'], antibiograma: ab }, 'UROCULTIVO DESARROLLO DE: Escherichia coli'));
    // Por la tubería de la tarjeta (buildWinlabCultures) con la fila del robot
    const fila = { exp: '26-99180', fecha: new Date().toISOString().slice(0, 10), data: { reportes: [rep('3000209', cult('Cultivo LCR', [g('0 mg/dL 40.0 - 70.0')]), TX_NEG, vals)] } };
    const tarj = buildWinlabCultures(fila, null).map(x => ({ t: x.tipo, o: x.organismo, pos: x.positivo }));
    const falsos = ['0 mg/dL 40.0 - 70.0', '5 mg/dL 15.0 - 45.0', '0 U/L <200', '0 mg/dL 60.0 - 90.0', '12 células/μL', '68.30 %', '> 2500.0', '0.136 10³/μL', '1.2 g/dL', '87 mmol/L', '', '40.', 'Glucosa 40 mg/dL', 'LEUCOCITOS 0.136 10³/μL 0.000 - 5.000'];
    const reales = ['Acinetobacter baumannii', 'Acinetobacter spp', 'Bacillus spp', 'Burkholderia cepacia', 'Candida albicans', 'Candida tropicalis', 'Citrobacter freundii', 'Enterobacter cloacae',
      'Enterococcus avium', 'Enterococcus faecalis', 'Enterococcus faecium', 'Escherichia coli', 'Klebsiella oxytoca', 'Klebsiella pneumoniae', 'Morganella morganii', 'Proteus mirabilis',
      'Proteus vulgaris', 'Providencia rettgeri', 'Pseudomonas aeruginosa', 'Salmonella', 'Salmonella enterica', 'Salmonella spp', 'Serratia marcescens', 'Staphylococcus', 'Staphylococcus aureus',
      'Staphylococcus epidermidis', 'Staphylococcus haemolyticus', 'Staphylococcus hominis', 'Stenotrophomonas maltophilia', 'Streptococcus anginosus', 'Streptococcus constellatus',
      'Streptococcus pneumoniae', 'Staphylococcus coagulasa negativa', 'Streptococcus grupo B', 'Candida glabrata', 'Klebsiella pneumoniae subsp pneumoniae',
      'Kluyvera ascorbata > 100 000 UFC/mL', 'Escherichia coli >100,000 UFC/mL', 'Escherichia coli 10^5 UFC/mL', '>100,000 UFC/mL Escherichia coli',
      'Células levaduriformes', 'Levaduras', 'Bacilo gram negativo', 'Cocos gram positivos', 'E. coli'];
    // Revisión 2 dic 2026: germen real con la cuenta en la misma línea (género fuera de la lista del parser) y levaduras
    const j = res(rep('3000210', cult('Urocultivo', [g('Kluyvera ascorbata > 100 000 UFC/mL')]), 'UROCULTIVO\nMicrorganismo\n1. Kluyvera ascorbata > 100 000 UFC/mL\n'));
    // Varias secciones: el «NEGATIVO A 5 DIAS» de OTRA sección no vuelve negativa a la que perdió su germen
    const dos = (germ) => ({ v: 2, tipo: 'Hemocultivo', resultado: 'POSITIVO', germenes: [germ], antibiograma: [], secciones: [
      { tipo: 'Hemocultivo periférico 1', nombre: '', detalle: '', muestra: '', resultado: 'NEGATIVO', germenes: [], antibiograma: [] },
      { tipo: 'Hemocultivo central', nombre: '', detalle: '', muestra: '', resultado: 'POSITIVO', germenes: [g(germ)], antibiograma: [] }] });
    const TX_DOS = 'HEMOCULTIVO PERIFERICO 1\nNEGATIVO A 5 DIAS\nHEMOCULTIVO CENTRAL\nCULTIVO POSITIVO\nMicrorganismo\n1. ';
    const k = res(rep('3000211', dos('Células levaduriformes'), TX_DOS + 'Células levaduriformes'));
    const l = res(rep('3000212', dos('0 mg/dL 40.0 - 70.0'), TX_DOS + '0 mg/dL 40.0 - 70.0'));
    const gf = typeof _wlGermenFalso === 'function' ? _wlGermenFalso : null;
    return { a, b, c, d, e, f, j, k, l, v1, v1real, tarj, falsosMal: gf ? falsos.filter(x => !gf(x)) : ['sin _wlGermenFalso'], realesMal: gf ? reales.filter(x => gf(x)) : [] };
  }, dmy(d0));
  const sinUnidad = (arr) => !JSON.stringify(arr || []).match(/mg\/dL|U\/L|\d\s*-\s*\d/);
  check('K13 LCR «NEGATIVO A 5 DIAS» con germen «0 mg/dL 40.0 - 70.0» → negativo a 5 días, no POSITIVO', k13.a && k13.a.length === 1 && k13.a[0].pos === false && /Sin desarrollo \(negativo a 5 días\)/.test(k13.a[0].o) && sinUnidad(k13.a), JSON.stringify(k13.a));
  check('K13b dos «gérmenes» numéricos (glucosa y proteínas) → negativo, ninguno como germen', k13.b && k13.b[0].pos === false && k13.b[0].g.length === 0 && sinUnidad(k13.b), JSON.stringify(k13.b));
  check('K13c peritoneal con «0 mg/dL 60.0 - 90.0» y «0 U/L <200» → negativo', k13.c && k13.c[0].pos === false && sinUnidad(k13.c), JSON.stringify(k13.c));
  check('K13d germen real + valor numérico: queda solo Klebsiella pneumoniae, POSITIVO', k13.d && k13.d[0].pos === true && k13.d[0].o === 'Klebsiella pneumoniae' && k13.d[0].g.length === 1, JSON.stringify(k13.d));
  check('K13e citoquímico de LCR sin cultivo en el texto → ningún cultivo POSITIVO', k13.e === null || k13.e.every(x => !x.pos), JSON.stringify(k13.e));
  check('K13f «CULTIVO POSITIVO» del texto sin germen legible → POSITIVO sin número como germen', k13.f && k13.f[0].pos === true && /^POSITIVO/.test(k13.f[0].o) && sinUnidad(k13.f), JSON.stringify(k13.f));
  check('K13j germen real con «> 100 000 UFC/mL» en la misma línea (género fuera de la lista) → POSITIVO con su nombre', k13.j && k13.j.length === 1 && k13.j[0].pos === true && /^Kluyvera ascorbata/.test(k13.j[0].o), JSON.stringify(k13.j));
  check('K13k «Células levaduriformes» en el hemocultivo central sigue POSITIVO aunque el periférico diga NEGATIVO A 5 DIAS', k13.k && k13.k.length === 2 && k13.k[0].pos === false && k13.k[1].pos === true && /levaduriformes/i.test(k13.k[1].o), JSON.stringify(k13.k));
  check('K13l varias secciones: la que pierde su germen falso NO toma el NEGATIVO de otra (queda POSITIVO sin número)', k13.l && k13.l.length === 2 && k13.l[0].pos === false && k13.l[1].pos === true && sinUnidad([k13.l[1]]), JSON.stringify(k13.l));
  check('K13g formato v1 (germenes en texto, sin secciones) también se corrige; un germen real v1 sigue', k13.v1 && k13.v1[0].pos === false && sinUnidad(k13.v1) && k13.v1real && k13.v1real[0].pos === true && /Escherichia coli/.test(k13.v1real[0].o), JSON.stringify([k13.v1, k13.v1real]));
  check('K13h tarjeta (buildWinlabCultures): el LCR sale «Sin desarrollo», no POSITIVO a 0 mg/dL', k13.tarj.length === 1 && k13.tarj[0].pos === false && sinUnidad(k13.tarj), JSON.stringify(k13.tarj));
  check('K13i _wlGermenFalso: todo valor con unidad/rango es falso; ningún germen real de producción (oct–nov 2026) lo es', k13.falsosMal.length === 0 && k13.realesMal.length === 0, JSON.stringify([k13.falsosMal, k13.realesMal]));

  // ── Tarjetas ──────────────────────────────────────────────────────────────────────────────────────────────────
  const tarjeta = async (cama) => {
    await page.evaluate((cama) => { const p = patients.find(x => x.cama === cama); focusGoTo(pid(p)); }, cama);
    await page.waitForTimeout(600);
    return page.evaluate((cama) => {
      const p = patients.find(x => x.cama === cama), k = pid(p);
      const host = Array.from(document.querySelectorAll('.cultivos-box')).find(b => { const c = b.closest('[data-k], [data-pid], .full-card, .card'); return !c || (c.outerHTML.indexOf(k) >= 0); }) || null;
      const lab = document.querySelector('.cultivos-lab-box');
      return { box: host ? host.textContent : '', nBox: document.querySelectorAll('.cultivos-box').length, lab: lab ? lab.textContent : null };
    }, cama);
  };
  const t1 = await tarjeta('3-401');
  check('K4 cuadro viejo «🧫 Cultivos (lab)» oculto cuando la tarjeta ya tiene cultivos del PDF', t1.lab === null && /Burkholderia/.test(t1.box), JSON.stringify(t1).slice(0, 400));
  check('K1d tarjeta de 3-401 sin «En proceso»', !/En proceso/.test(t1.box), t1.box.slice(0, 400));
  const t4 = await tarjeta('3-404');
  check('K4b sin cultivos del PDF el cuadro viejo sigue, sin «Antibiograma no capturado por el scraper»', t4.lab !== null && /Proteus mirabilis/.test(t4.lab) && !/no capturado/i.test(t4.lab), JSON.stringify(t4.lab));
  const t3 = await tarjeta('3-403');
  check('K3f la caja 🦠 Cultivos de la tarjeta sigue mostrando todos (también el negativo de hace 28 d)', /periférico 1/.test(t3.box) && /Escherichia coli/.test(t3.box) && /Urocultivo/.test(t3.box), t3.box.slice(0, 400));
  const t2 = await tarjeta('3-402');
  check('K2b tarjeta de 3-402 con Citrobacter + Klebsiella BLEE', /Citrobacter freundii/.test(t2.box) && /Klebsiella oxytoca/.test(t2.box), t2.box.slice(0, 300));
  const t5 = await tarjeta('3-405');
  check('K5c tarjeta de 3-405 con el cultivo de la fila anterior', /Pseudomonas aeruginosa/.test(t5.box), t5.box.slice(0, 300));

  check('K9 sin errores de página', errors.length === 0, errors.join(' | '));
  console.log(`\n${pass} passed, ${fail} failed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('CRASH ' + (e && e.stack || e)); process.exit(1); });
