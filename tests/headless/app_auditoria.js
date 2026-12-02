// 🔬 Auditoría de labs (2 dic 2026): scripts/auditoria_labs.mjs detecta lo que falta y no da falsos positivos.
// Corre el script de verdad (Chromium headless con la app, Supabase simulado) dos veces con datos FICTICIOS:
//  A) censo limpio → código de salida 0. 3-501 trae lo que NO cuenta como faltante: EGO (con LEUCOCITOS en p/µL y
//     ERITROCITOS antes), urocultivo con LEUCOCITOS «> 25 XC», NO EJECUTADO, incidencia «NO SE LOGRÓ LA TOMA DE MUESTRA»,
//     química «SIN MUESTRA» y dos tomas el mismo día (gana la última). NCX → EXCLUIDO; winlab_match sin_registro y
//     revisado hace 20 h → ALERTA (no FALTA).
//  B) los mismos datos + fallas sembradas → código 1 con cada FALTA en su cama:
//     · 3-502: el potasio de hoy no llega y la glucosa muestra otro número (falla de la app simulada con --inyectar);
//     · 3-503: la fecha de hoy no llega (se quita de la nota);
//     · 3-506: la tarjeta pinta otra Hb que la nota;
//     · 3-507: falla REAL del camino de la app, sin inyectar nada: el robot marcó (__target) los reportes de un encabezado
//       con otro nombre y la app los descarta por identidad → la fecha no llega.
//     Y 3-501 sigue OK (sin falsos positivos).
// node tests/headless/app_auditoria.js   (ver run_all.sh). No usa puertos de run_all: el script sirve el repo él mismo.
const { spawnSync } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path');
const RAIZ = path.join(__dirname, '..', '..');
const SCRIPT = path.join(RAIZ, 'scripts', 'auditoria_labs.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pl_auditoria_'));

const ahora = Date.now();
const leon = new Date(ahora - 6 * 3600e3);   // el «hoy» del servicio (León, UTC-6), como el script
const dia = (n) => new Date(Date.UTC(leon.getUTCFullYear(), leon.getUTCMonth(), leon.getUTCDate() - n));
const dmy = (d, hm) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()} ${hm}`;
const ymd = (d) => d.toISOString().slice(0, 10);
const iso = (h) => new Date(ahora - h * 3600e3).toISOString();
const HOY = dia(0), AYER = dia(1), HACE10 = dia(10);

const PTS = [
  { id: '00000000-0000-4000-8000-000000000501', cama: '3-501', exp: '26-95001', nombre: 'ANA FICTICIA AUDITORIA', esp: 'CG', edad: '50', ingreso: ymd(dia(5)), estado: 'ESTABLE', dx: 'DX FICTICIO', created_at: iso(200) },
  { id: '00000000-0000-4000-8000-000000000502', cama: '3-502', exp: '26-95002', nombre: 'BRUNO FICTICIO AUDITORIA', esp: 'CG', edad: '61', ingreso: ymd(dia(5)), estado: 'ESTABLE', dx: 'DX FICTICIO', created_at: iso(200) },
  { id: '00000000-0000-4000-8000-000000000503', cama: '3-503', exp: '26-95003', nombre: 'CARLA FICTICIA AUDITORIA', esp: 'CG', edad: '40', ingreso: ymd(dia(5)), estado: 'ESTABLE', dx: 'DX FICTICIO', created_at: iso(200) },
  { id: '00000000-0000-4000-8000-000000000504', cama: '3-504', exp: '26-95004', nombre: 'DIEGO FICTICIO AUDITORIA', esp: 'NCX', edad: '70', ingreso: ymd(dia(5)), estado: 'ESTABLE', dx: 'DX FICTICIO', created_at: iso(200) },
  { id: '00000000-0000-4000-8000-000000000505', cama: '3-505', exp: '26-95005', nombre: 'ELENA FICTICIA AUDITORIA', esp: 'CG', edad: '35', ingreso: ymd(dia(1)), estado: 'ESTABLE', dx: 'DX FICTICIO', created_at: iso(200) },
  { id: '00000000-0000-4000-8000-000000000506', cama: '3-506', exp: '26-95006', nombre: 'FABIOLA FICTICIA AUDITORIA', esp: 'CG', edad: '44', ingreso: ymd(dia(5)), estado: 'ESTABLE', dx: 'DX FICTICIO', created_at: iso(200) },
];
const G = { id: '00000000-0000-4000-8000-000000000507', cama: '3-507', exp: '26-95007', nombre: 'GERARDO FICTICIO AUDITORIA', esp: 'CG', edad: '58', ingreso: ymd(dia(5)), estado: 'ESTABLE', dx: 'DX FICTICIO', created_at: iso(200) };

// Formato de WinLab que guarda el robot: encabezado del paciente y reportes (__cells: orden, toma, validación, servicio).
const hdr = (ap, nom, sx, fnac) => ({ '': '', 'CODIGO PACIENTE': '1', 'APELLIDOS COMPLETOS': ap, NOMBRE: nom, SEXO: sx, 'FECHA DE NAC.': fnac, __cells: ['', '', '1', ap, nom, sx, fnac], __hasLink: false });
const rep = (orden, d, hm, valores, extra) => Object.assign({ '': '', 'CODIGO PACIENTE': orden, 'APELLIDOS COMPLETOS': dmy(d, hm), NOMBRE: dmy(d, '23:50'), SEXO: 'CIRUGIA GENERAL',
  __cells: ['', '', orden, dmy(d, hm), dmy(d, '23:50'), 'CIRUGIA GENERAL'], __hasLink: true, __target: true, valores: valores || [] }, extra || {});
const V = (estudio, valor, unidad) => ({ estudio, valor, unidad: unidad || '', referencia: '' });
const BH = (hb, leu, plq) => [V('LEUCOCITOS', leu, '10³/μL'), V('ERITROCITOS', '4.10', '10⁶/μL'), V('HEMOGLOBINA', hb, 'g/dL'), V('HEMATOCRITO', '33.0', '%'), V('PLAQUETAS', plq, '10³/μL'), V('NEUTROFILOS', '70.0', '%')];
const QS = (glu, cr, na, k) => [V('GLUCOSA', glu, 'mg/dL'), V('UREA', '30.0', 'mg/dL'), V('CREATININA', cr, 'mg/dL'), V('SODIO', na, 'mmol/L'), V('POTASIO', k, 'mmol/L'), V('CLORO', '101.0', 'mmol/L')];
const EGO = [V('DENSIDAD', '1.020'), V('PH', '6.0'), V('GLUCOSA', 'NEGATIVO'), V('NITRITOS', 'NEGATIVO'), V('ERITROCITOS', '<4', 'p/μL'), V('LEUCOCITOS', '38.28', 'p/μL'), V('BACTERIAS', '0.00', 'p/μL')];
const fila = (p, reportes, d, horas) => ({ id: Number(p.cama.replace(/\D/g, '')) * 10 + horas, exp: p.exp, paciente: p.nombre, fecha: ymd(d), scraped_at: iso(horas), updated_at: iso(horas), data: { headers: [], reportes } });
const H = (p) => { const w = p.nombre.split(' '); return hdr(w.slice(1).join(' '), w[0], /A$/.test(w[0]) ? 'FEMENINO' : 'MASCULINO', '01/01/1970'); };

const WL = [
  // 3-501: todo lo que NO es faltante, más dos tomas el mismo día
  fila(PTS[0], [H(PTS[0]),
    rep('2690000101', HOY, '18:00', BH('9.00', '8.10', '210')),                 // segunda toma del día: gana
    rep('2690000102', HOY, '06:00', BH('10.00', '8.00', '200').concat(QS('101.0', '0.80', '139.0', '4.10')).concat(EGO)),
    rep('2690000103', HOY, '06:05', EGO),                                        // EGO solo
    rep('2690000104', HOY, '06:10', [V('LEUCOCITOS', '> 25', 'XC'), V('CELULAS EPITELIALES', '< 10', 'XC'), V('CULTIVO', 'EN PROCESO')]),
    rep('2690000105', HOY, '06:15', [V('NOEJ - NO EJECUTADO', '3.7', '-'), V('NOEJ - NO EJECUTADO', '30.0', '-')]),
    rep('2690000106', HOY, '06:20', [], { reporte_texto: 'INCIDENCIAS Y ACCIDENTES NO SE LOGRÓ LA TOMA DE MUESTRA.' }),
    rep('2690000107', AYER, '06:00', [V('SIN MUESTRA', '0.00'), V('SIN MUESTRA', '11.00')].concat(BH('10.50', '9.00', '190'))),
    rep('2690000108', HACE10, '06:00', BH('8.00', '12.0', '150')),               // fuera de la ventana: no se audita
  ], HOY, 2),
  fila(PTS[1], [H(PTS[1]), rep('2690000201', HOY, '06:00', BH('12.40', '7.00', '250').concat(QS('95.0', '0.90', '140.0', '4.40'))), rep('2690000202', AYER, '06:00', BH('12.10', '7.20', '240'))], HOY, 2),
  fila(PTS[2], [H(PTS[2]), rep('2690000301', HOY, '06:00', BH('11.00', '6.00', '300').concat(QS('99.0', '0.70', '138.0', '4.00'))), rep('2690000302', AYER, '06:00', BH('11.30', '6.50', '310'))], HOY, 2),
  fila(PTS[3], [H(PTS[3]), rep('2690000401', HOY, '06:00', BH('13.00', '9.00', '260'))], HOY, 2),
  fila(PTS[5], [H(PTS[5]), rep('2690000601', HOY, '06:00', BH('11.20', '5.40', '180'))], HOY, 2),
];
// 3-507: el robot marcó __target bajo un encabezado con OTRO nombre (homónimo de apellidos): la app no lo acepta.
const WL_G = fila(G, [hdr('FICTICIO AUDITORIA', 'ROBERTO', 'MASCULINO', '02/02/1980'), rep('2690000701', HOY, '06:00', BH('14.00', '10.00', '220'))], HOY, 2);
const MATCH = [
  { exp: '26-95001', cama: '3-501', status: 'ok', encontrado_como: 'FICTICIA AUDITORIA, ANA', checked_at: iso(1), detalle: '' },
  { exp: '26-95002', cama: '3-502', status: 'ok', checked_at: iso(1), detalle: '' },
  { exp: '26-95003', cama: '3-503', status: 'ok', checked_at: iso(1), detalle: '' },
  { exp: '26-95005', cama: '3-505', status: 'sin_registro', checked_at: iso(1), detalle: '', buscado: ['FICTICIA AUDITORIA'] },
  { exp: '26-95006', cama: '3-506', status: 'ok', checked_at: iso(20), detalle: '' },
  { exp: '26-95007', cama: '3-507', status: 'ok', checked_at: iso(1), detalle: '' },
];
// La nube ya tiene la fecha de ayer de 3-501 (lo guardó otro equipo).
const NOTES = [{ patient_id: PTS[0].id, lab_history: [{ fecha: ymd(AYER), labs: { hb: '10.50', leucos: '9.00', plaq: '190', hct: '33.0', neu_pct: '70.0' }, extra: [], source: 'winlab', scraped_at: iso(26) }], checklist: { winlab_alias: null }, updated_at: iso(20) }];

const base = { exported_at: new Date(ahora).toISOString(), patients: PTS, notes: NOTES, winlab_labs: WL, winlab_match: MATCH };
fs.writeFileSync(path.join(TMP, 'a.json'), JSON.stringify(base));
// B en dos archivos (el script los junta): el censo con 3-507 y su fila del robot por separado.
fs.writeFileSync(path.join(TMP, 'b1.json'), JSON.stringify(Object.assign({}, base, { patients: PTS.concat([G]) })));
fs.writeFileSync(path.join(TMP, 'b2.json'), JSON.stringify({ exported_at: base.exported_at, winlab_labs: [WL_G] }));
// Fallas de la app simuladas (corre en la página después del sync, antes de leer las tarjetas).
const HOYS = ymd(HOY);
fs.writeFileSync(path.join(TMP, 'falla.js'), `(() => {
  const P = (c) => patients.find((p) => p.cama === c), S = (c) => (noteData[pid(P(c))].labHistory || []).find((s) => s.fecha === ${JSON.stringify(HOYS)});
  delete S('3-502').labs.k;                        // valor que no llega
  S('3-502').labs.glu = '59.0';                    // número distinto
  const n3 = noteData[pid(P('3-503'))]; n3.labHistory = n3.labHistory.filter((s) => s.fecha !== ${JSON.stringify(HOYS)});   // fecha que no llega
  const k6 = pid(P('3-506')), orig = renderFocusLabs;
  renderFocusLabs = function (nd, k) { const h = orig(nd, k); return k === k6 ? h.replace('>11.20', '>11.90') : h; };   // la tarjeta pinta otro número
})();`);

let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' :: ' + x : '')); } };
const correr = (args, sal) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args, '--json=' + path.join(TMP, sal)], { encoding: 'utf8', timeout: 240000 });
  let j = null; try { j = JSON.parse(fs.readFileSync(path.join(TMP, sal), 'utf8')); } catch (_) {}
  const por = {}; (j ? j.res : []).forEach((x) => { por[x.cama] = x; });
  return { rc: r.status, out: String(r.stdout || '') + String(r.stderr || ''), j, por };
};
const txt = (x) => x ? JSON.stringify({ estado: x.estado, faltas: x.faltas, alertas: x.alertas }) : 'sin cama';

// ── A: datos limpios ───────────────────────────────────────────────────────────────────────────────────────────
const A = correr([path.join(TMP, 'a.json')], 'a_out.json');
check('A0 la auditoría corre y escribe su JSON', !!A.j, A.out.slice(-800));
check('A1 sin fallas → código de salida 0', A.rc === 0, 'rc=' + A.rc + ' ' + A.out.slice(-600));
const a1 = A.por['3-501'] || {};
check('A2 3-501 OK aunque trae EGO, urocultivo con leucos por campo, NO EJECUTADO, sin toma, SIN MUESTRA y dos tomas el mismo día', a1.estado === 'OK', txt(a1));
const nc = (a1.noCuentan || []).map((o) => o.tipo);
check('A3 lo que no cuenta se lista: EGO, urocultivo «EN PROCESO», NO EJECUTADO y sin toma de muestra (la química SIN MUESTRA va con su BH)', ['EGO', 'cultivo en proceso', 'NO EJECUTADO', 'sin toma de muestra'].every((t) => nc.includes(t)), JSON.stringify(nc));
check('A4 3-501 compara hoy y ayer (la toma de hace 10 días queda fuera de la ventana)', JSON.stringify(a1.fechas) === JSON.stringify([ymd(AYER), ymd(HOY)]) && a1.revisados >= 15, JSON.stringify({ f: a1.fechas, n: a1.revisados }));
check('A5 3-502 y 3-503 OK', (A.por['3-502'] || {}).estado === 'OK' && (A.por['3-503'] || {}).estado === 'OK', txt(A.por['3-502']) + txt(A.por['3-503']));
check('A6 NCX → EXCLUIDO aunque haya filas del robot', (A.por['3-504'] || {}).estado === 'EXCLUIDO', txt(A.por['3-504']));
check('A7 winlab_match sin_registro → ALERTA (no FALTA)', (A.por['3-505'] || {}).estado === 'ALERTA' && /sin_registro/.test(JSON.stringify(A.por['3-505'].alertas)), txt(A.por['3-505']));
check('A8 winlab_match revisado hace 20 h → ALERTA (no FALTA)', (A.por['3-506'] || {}).estado === 'ALERTA' && /hace 20 h/.test(JSON.stringify(A.por['3-506'].alertas)) && !A.por['3-506'].faltas.length, txt(A.por['3-506']));
check('A9 sin errores de página en la app', A.j && A.j.errores.length === 0, A.j && A.j.errores.join(' | '));
check('A10 la tabla imprime una línea por cama y el resumen', /3-501\s+26-95001/.test(A.out) && /RESUMEN: OK 3 · ALERTA 2 · FALTA 0 · EXCLUIDO \(NCX\/URO\) 1 /.test(A.out), A.out.slice(-400));

// ── B: fallas sembradas ─────────────────────────────────────────────────────────────────────────────────────────
const B = correr([path.join(TMP, 'b1.json'), path.join(TMP, 'b2.json'), '--inyectar=' + path.join(TMP, 'falla.js')], 'b_out.json');
check('B1 con faltantes → código de salida 1', B.rc === 1, 'rc=' + B.rc + ' ' + B.out.slice(-600));
const b2 = B.por['3-502'] || { faltas: [] };
check('B2 3-502: el potasio que no llega es FALTA', b2.estado === 'FALTA' && b2.faltas.some((f) => /k=4\.40.*no llega/.test(f)), txt(b2));
check('B3 3-502: la glucosa con otro número es FALTA (muestra «59.0», WinLab 95.0)', b2.faltas.some((f) => /glu=95\.0.*«59\.0»/.test(f)), txt(b2));
const b3 = B.por['3-503'] || { faltas: [] };
check('B4 3-503: la fecha que no llega es FALTA (y la app no tiene la fecha más reciente)', b3.estado === 'FALTA' && b3.faltas.some((f) => /la fecha no llega/.test(f)) && b3.faltas.some((f) => /fecha más reciente/.test(f)), txt(b3));
const b6 = B.por['3-506'] || { faltas: [] };
check('B5 3-506: la tarjeta pinta otra Hb que la nota → FALTA', b6.estado === 'FALTA' && b6.faltas.some((f) => /tarjeta pinta hb=11\.90/.test(f)), txt(b6));
const b7 = B.por['3-507'] || { faltas: [] };
check('B6 3-507 (sin inyectar): reportes del robot bajo otro nombre que la app descarta → la fecha no llega (FALTA)', b7.estado === 'FALTA' && b7.faltas.some((f) => /la fecha no llega/.test(f)), txt(b7));
check('B7 sin falsos positivos: 3-501 sigue OK y 3-505 sigue en ALERTA', (B.por['3-501'] || {}).estado === 'OK' && (B.por['3-505'] || {}).estado === 'ALERTA', txt(B.por['3-501']) + txt(B.por['3-505']));
check('B8 resumen con 4 FALTA', /FALTA 4 /.test(B.out), B.out.slice(-300));

// ── C: entrada inválida ─────────────────────────────────────────────────────────────────────────────────────────
fs.writeFileSync(path.join(TMP, 'vacio.json'), '{}');
const C = spawnSync(process.execPath, [SCRIPT, path.join(TMP, 'vacio.json')], { encoding: 'utf8' });
check('C1 JSON sin pacientes → código 2 (no «todo OK»)', C.status === 2, 'rc=' + C.status);

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
