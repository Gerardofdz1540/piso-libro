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
// Pacientes y datos ficticios.   node tests/headless/app_cultivos.js   (ver run_all.sh)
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
];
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
  await page.waitForFunction(() => typeof patients !== 'undefined' && patients.length === 5, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  // La vista vieja (cuadro «🧫 Cultivos (lab)») ya cargada
  await page.evaluate(() => window.__plLoadCultivos && window.__plLoadCultivos());
  const getsAntes = JSON.stringify(gets);

  const F = {};
  [0, 1, 2, 3, 5, 23, 28].forEach(n => { F['d' + n] = dmy(dias(n)); F['i' + n] = ymd(dias(n)); });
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

    const rows = [
      // 3-401: la fila de antier solo traía la parcial; la de hoy, las dos versiones (lista de WinLab: validación más nueva arriba)
      row('26-92001', P('3-401').nombre, [H1, rep('2611000003', F.d2 + ' 06:00', F.d2 + ' 07:00', BH), parcial, parcialOtraToma], F.i2, 48),
      row('26-92001', P('3-401').nombre, [H1, rep('2611000004', F.d0 + ' 06:00', F.d0 + ' 07:00', BH), finalOtraToma, final, parcialOtraToma, parcial], F.i0, 1),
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
    const C = (cama) => (_winlabCultByK[pid(P(cama))] || []).map(c => ({ f: c.fecha, t: c.tipo, o: c.organismo, pos: !!c.positivo, pend: !!c.pendiente }));
    ['3-401', '3-402', '3-403', '3-404', '3-405'].forEach(c => { out[c] = C(c); });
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
  check('K1b respaldo: la sección pendiente de otra toma de la misma orden se descarta si una versión posterior ya trae resultado',
    c1.filter(c => c.t === 'Urocultivo').length === 1 && c1.some(c => c.t === 'Urocultivo' && !c.pend), JSON.stringify(c1));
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
