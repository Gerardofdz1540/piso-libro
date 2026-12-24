#!/usr/bin/env node
// 🔬 Auditoría de laboratorios: ¿cada paciente del censo tiene en la app sus labs completos y al día? (2 dic 2026)
//
// Qué hace, sin credenciales y sin red:
//  1. Lee un JSON exportado de Supabase (consulta SQL de abajo): censo, notas (lab_history + «nombre en WinLab»),
//     filas del robot (winlab_labs) de la ventana y el resultado del robot por expediente (winlab_match).
//  2. Arma la VERDAD sin código de la app: de cada fila del robot toma los reportes del objetivo (__target, la identidad
//     del robot) y lee los analitos con nombre EXACTO (HEMOGLOBINA, LEUCOCITOS, PLAQUETAS, CREATININA, SODIO, POTASIO,
//     GLUCOSA…), con su fecha de toma. NO EJECUTADO, sin toma de muestra (incidencias), SIN MUESTRA y EGO no cuentan como
//     faltantes: se listan aparte.
//  3. Carga index.html en Chromium headless (mock mínimo como tests/headless, sin red: Supabase simulado con los datos
//     del JSON) y deja que la APP haga lo suyo: carga del censo, de las notas y de winlab_labs (ventana de 4 días),
//     respaldo de fechas viejas (_winlabBackfillOlder) y applyWinlabSyncToPatients → buildWinlabLabSnapshots /
//     _wlReportFilter / buildWinlabCultures. Luego abre la tarjeta (ficha) de cada paciente y lee la tabla de labs.
//  4. Compara por paciente (cama):
//     (1) cada reporte del objetivo con valores y toma dentro de la ventana (--dias) aparece en la app con el MISMO número
//         en cada analito (la toma más reciente del día gana, como en la app);
//     (2) la tabla de la tarjeta muestra la fecha más reciente que trae WinLab, con los mismos valores;
//     (3) NO EJECUTADO / sin toma / SIN MUESTRA / EGO / sin valores: se listan, no son faltantes;
//     (4) winlab_match: status «ok» y revisado en las últimas 12 h (--horas-match); sin_registro / homónimos / error /
//         no revisado = ALERTA.
//     Cultivos (rep.cultivo leído del PDF) con toma en la ventana: deben estar en la caja 🦠 de la app (FALTA si no).
//  Salida: tabla por cama (OK / FALTA / ALERTA / EXCLUIDO con motivo) y un resumen. Código de salida 1 si hay FALTA;
//  2 si el JSON o el navegador fallan. NCX y Urología (solo esos servicios) quedan EXCLUIDOS: el robot no los revisa.
//
// Uso (desde la raíz del repo; Playwright de tests/headless: `cd tests/headless && npm ci && npx playwright install chromium`):
//   node scripts/auditoria_labs.mjs export.json [más.json…] [--dias=4] [--horas-match=12] [--json=salida.json]
//        [--base-url=http://127.0.0.1:8771] [--inyectar=archivo.js]
//   · Varios JSON se juntan (arreglos concatenados; winlab_labs sin repetir id): sirve para exportar por partes.
//   · --base-url: un servidor que ya sirve el repo; sin él, el script sirve el repo en un puerto libre.
//   · --inyectar (SOLO PRUEBAS, tests/headless/app_auditoria.js): JS que corre en la página después del sync y antes de
//     leer, para simular una falla de la app (quitar un valor, una fecha) y comprobar que la auditoría la detecta.
//   · La hora de referencia es exported_at del JSON (no la del reloj): la página corre con el reloj corrido a esa hora.
//
// ── Consulta SQL exacta que genera el JSON (solo SELECT; Supabase → SQL editor o MCP execute_sql) ─────────────────────
//   with pts as (
//     select id, cama, nombre, exp, edad, esp, ingreso, estado, dx, seccion, es_mio, hoja_azul, created_at, updated_at from patients
//   ), vars as (   -- variantes del expediente, como getExpVariants de la app: «26-12345», «2612345», «12345»
//     select distinct v from pts, lateral unnest(array[trim(exp), replace(trim(exp),'-',''), split_part(trim(exp),'-',2)]) v
//     where coalesce(v,'') <> ''
//   )
//   select json_build_object(
//     'exported_at', now(),
//     'ventana_dias', 7,
//     'patients', coalesce((select json_agg(p order by p.cama) from pts p), '[]'),
//     'notes', coalesce((select json_agg(json_build_object('patient_id', n.patient_id, 'lab_history', n.lab_history,
//         'checklist', json_build_object('winlab_alias', n.checklist->'winlab_alias', '__lab_deleted', n.checklist->'__lab_deleted',
//         '__lab_deleted_labs', n.checklist->'__lab_deleted_labs'), 'updated_at', n.updated_at))
//       from notes n where n.patient_id in (select id from pts)), '[]'),
//     'winlab_labs', coalesce((select json_agg(json_build_object('id', w.id, 'exp', w.exp, 'paciente', w.paciente, 'fecha', w.fecha,
//         'scraped_at', w.scraped_at, 'updated_at', w.updated_at, 'data', w.data) order by w.scraped_at)
//       from winlab_labs w where w.exp in (select v from vars) and w.scraped_at >= now() - interval '7 days'), '[]'),
//     'winlab_match', coalesce((select json_agg(m) from winlab_match m where m.exp in (select v from vars)), '[]')
//   ) as export;
//   Guardar el valor de la columna `export` como archivo .json (NO en el repo: trae nombres de pacientes). Si el resultado
//   es muy grande para el cliente, exportar winlab_labs por partes (`and w.id = any(array[…])`) en archivos aparte y pasar
//   todos los archivos al script.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '..');
const DIA = 86400000;

// ── Argumentos y datos ────────────────────────────────────────────────────────────────────────────────────────────
function leerArgs(argv) {
  const o = { archivos: [], dias: 4, horasMatch: 12, json: '', baseUrl: '', inyectar: '' };
  for (const a of argv) {
    const m = /^--([a-z-]+)=(.*)$/.exec(a);
    if (!m) { if (a.startsWith('--')) throw new Error('opción desconocida: ' + a); o.archivos.push(a); continue; }
    if (m[1] === 'dias') o.dias = Math.max(1, parseInt(m[2], 10) || 4);
    else if (m[1] === 'horas-match') o.horasMatch = Math.max(1, parseFloat(m[2]) || 12);
    else if (m[1] === 'json') o.json = m[2];
    else if (m[1] === 'base-url') o.baseUrl = m[2].replace(/\/+$/, '');
    else if (m[1] === 'inyectar') o.inyectar = m[2];
    else throw new Error('opción desconocida: --' + m[1]);
  }
  if (!o.archivos.length) throw new Error('falta el JSON exportado (ver el encabezado de scripts/auditoria_labs.mjs)');
  return o;
}
export function juntarExports(lista) {
  const out = { exported_at: '', patients: [], notes: [], winlab_labs: [], winlab_match: [] };
  const wlIds = new Set();
  for (const d0 of lista) {
    const d = Array.isArray(d0) && d0[0] && d0[0].export ? d0[0].export : (d0 && d0.export ? d0.export : d0);
    if (!d || typeof d !== 'object') continue;
    if (d.exported_at && String(d.exported_at) > out.exported_at) out.exported_at = String(d.exported_at);
    for (const k of ['patients', 'notes', 'winlab_match']) if (Array.isArray(d[k])) out[k].push(...d[k]);
    for (const r of (Array.isArray(d.winlab_labs) ? d.winlab_labs : [])) {
      const id = r && r.id != null ? String(r.id) : null;
      if (id && wlIds.has(id)) continue;
      if (id) wlIds.add(id);
      out.winlab_labs.push(r);
    }
  }
  if (!out.exported_at) out.exported_at = new Date().toISOString();
  return out;
}

// ── La VERDAD, sin código de la app ───────────────────────────────────────────────────────────────────────────────
const norm = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
// Analitos que se auditan: nombre EXACTO del renglón de WinLab → llave de la app (las que se ven en la tarjeta).
export const NUCLEO = {
  'HEMOGLOBINA': 'hb', 'HEMATOCRITO': 'hct', 'LEUCOCITOS': 'leucos', 'PLAQUETAS': 'plaq',
  'NEUTROFILOS': 'neu_pct', 'NEUTROFILOS ABSOLUTOS': 'neu_abs',
  'GLUCOSA': 'glu', 'GLUCOSA SERICA': 'glu', 'CREATININA': 'cr', 'CREATININA SERICA': 'cr',
  'UREA': 'urea', 'NITROGENO UREICO': 'bun', 'SODIO': 'na', 'SODIO SERICO': 'na', 'POTASIO': 'k', 'POTASIO SERICO': 'k',
  'CLORO': 'cl', 'CALCIO': 'ca', 'MAGNESIO': 'mg', 'FOSFORO': 'p', 'ALBUMINA': 'alb',
  'PROTEINA C REACTIVA': 'pcr', 'PROCALCITONINA': 'pct', 'BILIRRUBINA TOTAL': 'bt', 'BILIRRUBINA DIRECTA': 'bd',
  'ASPARTATO AMINO TRANSFERASA': 'ast', 'ALANINO AMINO TRANSFERASA': 'alt', 'FOSFATASA ALCALINA': 'fa',
  'GAMMAGLUTAMILTRANSPEPTIDASA': 'ggt', 'DESHIDROGENASA LACTICA': 'ldh',
  'TIEMPO DE PROTROMBINA': 'tp', 'TIEMPO DE TROMBOPLASTINA PARCIAL': 'ttp', 'AMILASA': 'amilasa', 'LIPASA': 'lipasa',
};
// Renglones que solo trae el EGO (la tira y el sedimento): desde ahí los nombres «pelados» son de orina.
const RX_ORINA = /^(DENSIDAD|NITRITOS|UROBILINOGENO|CUERPOS CETONICOS|CILINDROS|CRISTALES|LEVADURAS|ESPERMA|MUCOSA|CELULAS (UROTELIALES|EPITELIALES)|BACTERIA|AGREGADOS LEUCOCITARIOS|HEMOGLOBINA LIBRE|ESTERASA LEUCOCITARIA|COLOR|ASPECTO|SIN REACTIVO|NEGATIVO A)\b/;
const RX_CULTIVO = /^(CULTIVO|HEMOCULTIVO|UROCULTIVO|ANTIBIOGRAMA|MICROORGANISMO|COPROCULTIVO|TINCION DE GRAM)/;
const RX_SECCION_NO_SANGRE = /ORINA|LIQUIDO|PLEURAL|PERITONEAL|ASCIT|CEFALORRAQ|URINARI/;
// De sangre sin duda (regresan del EGO o del cultivo a la sangre, como WINLAB_BLOOD_MARKERS de la app).
// ERITROCITOS no: también es renglón del sedimento urinario (en p/µL).
const RX_SANGRE = /^(HEMATOCRITO|PLAQUETAS|VOL\. CORPUSCULAR MEDIO|NEUTROFILOS ABSOLUTOS|TIEMPO DE PROTROMBINA|TIEMPO DE TROMBOPLASTINA PARCIAL)$/;
// Unidad de orina o de sedimento: por campo (XC, /CAMPO) o partículas por µL (p/µL). LEUCOCITOS «> 25 XC» del urocultivo y
// LEUCOCITOS «38.28 p/µL» del EGO no son la BH (falso faltante visto en el censo real del 2 dic 2026).
const RX_UNIDAD_ORINA = /^(XC|X ?CAMPO|\/ ?CAMPO|P\/)|CAMPO|ORINA|24 ?H/;
const unidadSangre = (key, u) => {
  const U = norm(u);
  if (key === 'hb') return /G\/DL/.test(U);
  if (key === 'leucos' || key === 'plaq' || key === 'neu_abs') return /10|³|\^|K\/|MIL/.test(U);
  return false;
};
const RX_NUM = /^[<>≤≥]?\s*-?\d+(?:[.,]\d+)?$/;
const RX_NOEJ = /NO\s*EJECUTAD|^NOEJ\b/;
const RX_SIN_MUESTRA = /^(SIN MUESTRA|MUESTRA COAGULADA|MALAFORADA|MUESTRA (MAL ?AFORADA|HEMOLIZADA|INSUFICIENTE|INADECUADA|LIPEMICA|RECHAZADA))$/;
const RX_INCIDENCIA = /INCIDENCIA|NO SE LOGR|TOMA DE MUESTRA|SIN MUESTRA|NO AUTORIZ|NO SE ENCUENTRA EN CAMA|SIN ESTUDIOS/;

// «dd/mm/aaaa hh:mm» → { fecha: 'aaaa-mm-dd', ts }
function fechaCelda(c) {
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(String(c || '').trim());
  if (!m) return null;
  return { fecha: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, ts: Date.UTC(+m[3], +m[2] - 1, +m[1], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0) };
}
// Analitos del núcleo de UN reporte (primer renglón de cada llave gana; EGO y cultivo por posición, como en el papel).
export function analitosDeReporte(rep) {
  const labs = {}; let modo = 'sangre', ego = false, noej = 0, sinMuestra = 0, cultivo = !!(rep && rep.cultivo && typeof rep.cultivo === 'object'), cultivoValor = '';
  for (const v of (Array.isArray(rep && rep.valores) ? rep.valores : [])) {
    const n = norm(v && (v.estudio || v.nombre)), val = String(v && v.valor != null ? v.valor : '').trim();
    if (!n) continue;
    if (RX_NOEJ.test(n) || RX_NOEJ.test(norm(val))) { noej++; continue; }
    if (RX_SIN_MUESTRA.test(n)) { sinMuestra++; continue; }
    if (RX_ORINA.test(n)) { modo = 'orina'; ego = true; continue; }
    if (RX_CULTIVO.test(n)) { modo = 'cultivo'; cultivo = true; if (!cultivoValor) cultivoValor = norm(val); continue; }
    const key = NUCLEO[n], u = norm(v && v.unidad);
    if (RX_UNIDAD_ORINA.test(u)) { ego = ego || modo !== 'cultivo'; if (modo === 'sangre') modo = 'orina'; continue; }
    if (RX_SANGRE.test(n) || (key && unidadSangre(key, u))) modo = 'sangre';
    if (!key || modo !== 'sangre') continue;
    if (RX_SECCION_NO_SANGRE.test(norm(v && v.seccion))) continue;
    const ref = norm(v && v.referencia), lim = /^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/.exec(ref);
    if ((key === 'leucos') && /^AUSENTES?$/.test(ref)) continue;                                   // recuento de un líquido corporal
    if (lim && ((key === 'na' && +lim[1] < 100) || (key === 'cl' && +lim[1] < 70) || (key === 'k' && +lim[2] > 15))) continue;   // electrolitos en orina
    if (key === 'k' && !lim && +val > 15) continue;
    if (!RX_NUM.test(val)) continue;                 // GLUCOSA «NEGATIVO» del EGO, texto: no es un número de sangre
    if (!(key in labs)) labs[key] = val;
  }
  return { labs, ego, noej, sinMuestra, cultivo, cultivoValor };
}
// Variantes del expediente (copia de getExpVariants de la app / expVariants del robot).
function variantesExp(exp) {
  const e = String(exp || '').trim(); if (!e) return [];
  const s = new Set([e]);
  if (e.includes('-')) { const nd = e.replace(/-/g, ''); if (nd) s.add(nd); const t = e.split('-').pop(); if (t && t !== e) s.add(t); }
  return [...s];
}
// Lo que WinLab dice de un paciente: por fecha y analito, los candidatos (fila, toma, valor) y los reportes que no cuentan.
export function esperadoDePaciente(p, filas, desde) {
  const porFecha = {};      // fecha → key → [{ fila, toma, orden, valor }]
  const cultivos = [];      // { fecha, orden, pdf }
  const otros = [];         // { tipo, fecha, orden, detalle }
  let fechaMax = '';
  filas.forEach((row, fi) => {
    const reps = Array.isArray(row && row.data && row.data.reportes) ? row.data.reportes : [];
    reps.forEach((rep, ri) => {
      if (!rep || typeof rep !== 'object' || rep.__target !== true || rep.__hasLink === false) return;
      const c = Array.isArray(rep.__cells) ? rep.__cells : [];
      const orden = String(c[2] || rep['CODIGO PACIENTE'] || '');
      const t = fechaCelda(c[3]) || fechaCelda(rep['APELLIDOS COMPLETOS']);
      const a = analitosDeReporte(rep);
      const nVal = Array.isArray(rep.valores) ? rep.valores.length : 0;
      if (!t) { otros.push({ tipo: 'sin toma', fecha: '', orden, detalle: 'sin fecha de toma' }); return; }
      const hay = Object.keys(a.labs).length > 0;
      if (hay && t.fecha > fechaMax) fechaMax = t.fecha;
      if (t.fecha < desde) return;
      if (hay) {
        const f = porFecha[t.fecha] = porFecha[t.fecha] || {};
        for (const [k, valor] of Object.entries(a.labs)) (f[k] = f[k] || []).push({ fila: fi, ri, toma: t.ts, orden, valor });
      }
      if (a.cultivo) {
        const pdf = !!(rep.cultivo && typeof rep.cultivo === 'object');
        // Cultivo sin PDF leído y aún «EN PROCESO»: no hay resultado que mostrar todavía; se lista, no es faltante.
        if (!pdf && /PROCESO|PENDIENTE/.test(a.cultivoValor)) otros.push({ tipo: 'cultivo en proceso', fecha: t.fecha, orden, detalle: a.cultivoValor.slice(0, 40) });
        else cultivos.push({ fecha: t.fecha, orden, pdf });
      }
      if (hay) return;
      if (a.cultivo) return;
      const txt = norm(rep.reporte_texto);
      if (!nVal) {
        if (RX_INCIDENCIA.test(txt)) otros.push({ tipo: 'sin toma de muestra', fecha: t.fecha, orden, detalle: txt.slice(0, 70) });
        else if (txt) otros.push({ tipo: 'texto', fecha: t.fecha, orden, detalle: txt.split('\n')[0].slice(0, 50) });
        else otros.push({ tipo: 'sin valores', fecha: t.fecha, orden, detalle: 'reporte sin renglones (el robot no lo abrió)' });
      } else if (a.noej) otros.push({ tipo: 'NO EJECUTADO', fecha: t.fecha, orden, detalle: a.noej + ' renglones' });
      else if (a.sinMuestra) otros.push({ tipo: 'sin muestra', fecha: t.fecha, orden, detalle: a.sinMuestra + ' renglones' });
      else if (a.ego) otros.push({ tipo: 'EGO', fecha: t.fecha, orden, detalle: '' });
      else otros.push({ tipo: 'otro estudio', fecha: t.fecha, orden, detalle: String((rep.valores[0] || {}).estudio || '').slice(0, 40) });
    });
  });
  return { porFecha, cultivos, otros, fechaMax };
}
// El valor que la app debe mostrar: fila más nueva → toma más reciente → primero en la lista (regla de la app).
function mejorCandidato(cands) {
  return cands.reduce((b, x) => (!b || x.fila > b.fila || (x.fila === b.fila && (x.toma > b.toma || (x.toma === b.toma && x.ri < b.ri)))) ? x : b, null);
}
const numDe = (v) => { const s = String(v == null ? '' : v).trim().replace(/^[<>≤≥]\s*/, '').replace(',', '.'); return RX_NUM.test(s) ? parseFloat(s) : NaN; };
export function mismoValor(a, b) {
  const x = numDe(a), y = numDe(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return Math.abs(x - y) < 1e-9 && /^[<>]/.test(String(a).trim()) === /^[<>]/.test(String(b).trim());
  return norm(a) !== '' && norm(a) === norm(b);
}

// ── La app, en Chromium headless ───────────────────────────────────────────────────────────────────────────────────
const MOCK = (offsetMs) => `(() => {
  // Reloj corrido a la hora del export (exported_at): las ventanas de 4 días y 12 h de la app se miden desde ahí.
  try { const off = ${Number(offsetMs) || 0}; if (Math.abs(off) > 120000) { const R = Date; class D extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } } window.Date = D; } } catch (_) {}
  try{ navigator.serviceWorker.register=function(){ return Promise.resolve({}); }; }catch(_){}
  const KEY='__mock_session'; const listeners=[];
  sessionStorage.setItem(KEY, JSON.stringify({ access_token:'mock-token-123', refresh_token:'r', user:{ email:'auditoria@local' } }));
  localStorage.setItem('pl_user_name', 'Auditoria');
  localStorage.setItem('pl_dc_off', '1');   // sin descargas por diferencia: cada consulta va completa al Supabase simulado
  window.prompt=function(){ return null; }; window.alert=function(){}; window.confirm=function(){ return true; };
  const auth={ getSession: async()=>({ data:{ session: JSON.parse(sessionStorage.getItem(KEY)) }, error:null }), onAuthStateChange: (cb)=>{ listeners.push(cb); return { data:{ subscription:{ unsubscribe(){} } } }; }, refreshSession: async()=>({ data:{ session:null }, error:{ message:'no' } }), signInWithPassword: async()=>({ data:{}, error:{ message:'n/a' } }), signOut: async()=>({ error:null }) };
  const chan={ on(){ return chan; }, subscribe(){ return chan; }, unsubscribe(){ return Promise.resolve('ok'); }, send(){ return Promise.resolve('ok'); } };
  window.supabase={ createClient:()=>({ auth, channel:()=>chan, removeChannel:()=>Promise.resolve('ok'), removeAllChannels:()=>Promise.resolve([]), getChannels:()=>[], storage:{ from:()=>({}) } }) };
})();`;

// PostgREST mínimo: eq / in / gt / gte / lt / lte / is, order y limit (lo que usa la app con estas tablas).
function postgrest(rows, qs) {
  const sp = new URLSearchParams(qs);
  let out = rows.slice();
  const cmp = (a, b) => { const ta = Date.parse(a), tb = Date.parse(b); if (/^\d{4}-\d{2}-\d{2}/.test(String(a)) && Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb; return String(a).localeCompare(String(b)); };
  for (const [k, raw] of sp.entries()) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k)) continue;
    const m = /^(not\.)?(eq|neq|in|gt|gte|lt|lte|is)\.(.*)$/s.exec(raw); if (!m) continue;
    const [, neg, op, val] = m;
    const lista = op === 'in' ? val.replace(/^\(|\)$/g, '').split(',').map((s) => s.replace(/^"|"$/g, '')) : null;
    out = out.filter((r) => {
      const x = r[k]; let ok;
      if (op === 'eq') ok = String(x) === val; else if (op === 'neq') ok = String(x) !== val;
      else if (op === 'in') ok = lista.includes(String(x));
      else if (op === 'is') ok = val === 'null' ? x == null : String(x) === val;
      else if (x == null) ok = false;
      else { const c = cmp(x, val); ok = op === 'gt' ? c > 0 : op === 'gte' ? c >= 0 : op === 'lt' ? c < 0 : c <= 0; }
      return neg ? !ok : ok;
    });
  }
  const ord = sp.get('order');
  if (ord) {
    const parts = ord.split(',').map((s) => s.split('.'));
    out.sort((a, b) => { for (const [f, dir] of parts) { const c = a[f] == null ? -1 : b[f] == null ? 1 : cmp(a[f], b[f]); if (c) return dir === 'desc' ? -c : c; } return 0; });
  }
  const lim = parseInt(sp.get('limit') || '', 10);
  if (Number.isFinite(lim)) out = out.slice(0, lim);
  return out;
}
function servirRepo() {
  const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.txt': 'text/plain' };
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(String(req.url || '/').split('?')[0]); if (p.endsWith('/')) p += 'index.html';
    const f = path.resolve(RAIZ, '.' + p);
    if (!f.startsWith(RAIZ + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TIPOS[path.extname(f).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, url: 'http://127.0.0.1:' + srv.address().port })));
}

async function correrApp(datos, opts) {
  const req = createRequire(path.join(RAIZ, 'tests', 'headless', 'package.json'));
  const { launch } = req('./_browser.js');
  let servidor = null, base = opts.baseUrl;
  if (!base) { servidor = await servirRepo(); base = servidor.url; }
  const offset = Date.parse(datos.exported_at) - Date.now();
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
    const errores = [];
    page.on('pageerror', (e) => errores.push(String((e && e.message) || e).slice(0, 200)));
    const tablas = {
      patients: datos.patients,
      notes: datos.notes.map((n) => Object.assign({ app: '', pa: '', drenajes: '', qx: '', manejo: '', sangrado: '', sv: '', balance: '', pendientes: '', imagen_history: [] }, n, { checklist: Object.fromEntries(Object.entries((n && n.checklist) || {}).filter(([, v]) => v != null)) })),
      winlab_labs: datos.winlab_labs,
      winlab_match: datos.winlab_match,
    };
    let escrituras = 0;
    await page.route('**/vendor/supabase*', (r) => r.abort());
    await page.route('**/rest/v1/**', async (route) => {
      const rq = route.request(), u = new URL(rq.url()), m = rq.method();
      const t = (u.pathname.match(/\/rest\/v1\/([a-z_]+)/) || [])[1] || '';
      const json = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
      if (m !== 'GET' && m !== 'HEAD') { escrituras++; return json(201, [{}]); }   // los guardados de la app no cambian el export
      if (tablas[t]) return json(200, postgrest(tablas[t], u.search.slice(1)));
      return json(200, []);
    });
    await page.addInitScript(MOCK(offset));
    await page.goto(base + '/index.html', { waitUntil: 'load', timeout: 90000 });
    const n = datos.patients.length;
    await page.waitForFunction((n) => typeof patients !== 'undefined' && patients.length === n && typeof _winlabLoadedOnce !== 'undefined' && _winlabLoadedOnce === true, n, { timeout: 60000 });
    await page.waitForTimeout(1500);
    // Lo que hace la app en los primeros segundos: respaldo de fechas viejas y sync (applyWinlabSyncToPatients).
    const sync = await page.evaluate(async () => {
      const bf = await _winlabBackfillOlder({ force: true });
      const st = await applyWinlabSyncToPatients({ verbose: false });
      return { backfill: bf, sync: { matched: st.matched, inserted: st.inserted, merged: st.merged, no_winlab: st.no_winlab, name_mismatch: st.name_mismatch || 0, no_labs_parsed: st.no_labs_parsed, errors: st.errors } };
    });
    if (opts.inyectar) await page.evaluate(fs.readFileSync(opts.inyectar, 'utf8'));
    const estado = await page.evaluate(() => patients.map((p) => {
      const k = pid(p), nd = noteData[k] || {}, ck = nd.checklist || {};
      const exp = String(p.exp || '').trim();
      return { k, id: p._supa_id || '', cama: p.cama, exp, esp: p.esp, sinRobot: _plSinRobot(p.esp), twins: _plExpTwins(p).map((q) => q.cama),
        hist: (Array.isArray(nd.labHistory) ? nd.labHistory : []).filter((s) => s && s.fecha).map((s) => ({ fecha: s.fecha, labs: s.labs || {}, source: s.source || '', manual: [].concat(Array.isArray(s.manual_keys) ? s.manual_keys : [], s.manual_by && typeof s.manual_by === 'object' ? Object.keys(s.manual_by) : []) })),
        borradas: Array.isArray(ck.__lab_deleted) ? ck.__lab_deleted : [],
        cult: (_winlabCultByK[k] || []).map((c) => ({ fecha: c.fecha, tipo: c.tipo })),
        otros: (_winlabOtrosByK[k] || []).map((o) => ({ fecha: o.fecha, nombre: o.nombre })),
        match: winlabMatchByExp[exp] || null };
    }));
    // La tarjeta (ficha) de cada paciente: qué fechas y qué números pinta la tabla de labs.
    for (const e of estado) {
      await page.evaluate((k) => focusGoTo(k), e.k);
      try { await page.waitForFunction((k) => window.__focusPid === k && !!document.querySelector('.ff-labs'), e.k, { timeout: 8000 }); } catch (_) {}
      await page.waitForTimeout(80);
      e.tarjeta = await page.evaluate(() => {
        const L = {};
        try { (typeof LAB_FIELDS !== 'undefined' ? LAB_FIELDS : []).forEach((f) => { if (f && f.key && f.label && !L[f.label]) L[f.label] = f.key; }); } catch (_) {}
        try { FOCUS_LAB_ORDER.forEach((x) => { L[x[0]] = x[1]; }); } catch (_) {}
        const box = document.querySelector('.ff-labs');
        if (!box) return { hay: false, fechas: [], filas: {}, vacio: '' };
        const tabs = Array.from(box.querySelectorAll('table.ff-labtable'));
        const fechas = tabs.length ? Array.from(tabs[0].querySelectorAll('thead th')).slice(1).map((th) => th.textContent.trim()) : [];
        const filas = {};
        tabs.forEach((t) => t.querySelectorAll('tbody tr').forEach((tr) => {
          const an = tr.querySelector('td.ff-an'); if (!an) return;
          const lab = an.textContent.trim(), key = L[lab] || lab.toLowerCase();
          filas[key] = Array.from(tr.querySelectorAll('td')).slice(1).map((td) => td.textContent.replace(/[▲▼✎≈]/g, '').trim());
        }));
        const v = box.querySelector('.ff-labs-empty');
        return { hay: true, fechas, filas, vacio: v ? v.textContent.trim() : '' };
      });
      e.chipUltima = e.hist.length ? await page.evaluate((f) => fmtDateChip(f), e.hist.map((s) => s.fecha).sort().pop()) : '';
    }
    const chips = {};
    for (const e of estado) for (const s of e.hist) if (!chips[s.fecha]) chips[s.fecha] = await page.evaluate((f) => fmtDateChip(f), s.fecha);
    return { estado, sync, errores, escrituras, chips };
  } finally {
    await browser.close();
    if (servidor) servidor.srv.close();
  }
}

// ── Comparación ────────────────────────────────────────────────────────────────────────────────────────────────────
export function auditar(datos, app, opts) {
  const ref = Date.parse(datos.exported_at) || Date.now();
  const refDia = new Date(ref - 6 * 3600000);   // León (UTC-6): el «hoy» del servicio
  const ymd = (d) => d.toISOString().slice(0, 10);
  const desde = ymd(new Date(refDia.getTime() - (opts.dias - 1) * DIA));
  const porId = new Map(app.estado.map((e) => [e.id, e]));
  const nubePorId = new Map(datos.notes.map((n) => [n.patient_id, Array.isArray(n.lab_history) ? n.lab_history : []]));
  const filasPorExp = {};
  datos.winlab_labs.forEach((r) => { const e = String(r && r.exp || '').trim(); if (e) (filasPorExp[e] = filasPorExp[e] || []).push(r); });
  Object.values(filasPorExp).forEach((l) => l.sort((a, b) => String(a.scraped_at || '').localeCompare(String(b.scraped_at || ''))));
  const res = [];
  for (const p of datos.patients.slice().sort((a, b) => String(a.cama || '').localeCompare(String(b.cama || ''), 'es', { numeric: true }))) {
    const e = porId.get(p.id) || null;
    const r = { cama: p.cama || '', exp: String(p.exp || '').trim(), esp: p.esp || '', estado: 'OK', faltas: [], alertas: [], info: [], noCuentan: [], revisados: 0, cultivos: 0, fechas: [] };
    res.push(r);
    if (sinRobotNode(p.esp)) { r.estado = 'EXCLUIDO'; r.info.push('NCX/Urología: el robot no revisa este servicio (a propósito)'); continue; }
    if (!e) { r.faltas.push('la app no cargó a este paciente'); r.estado = 'FALTA'; continue; }
    if (e.sinRobot !== sinRobotNode(p.esp)) r.alertas.push('la app y el robot no coinciden en si es NCX/URO');
    if (!r.exp) { r.alertas.push('sin expediente en el censo: el robot no puede buscarlo'); cerrar(r); continue; }
    const filas = [];
    variantesExp(r.exp).forEach((v) => (filasPorExp[v] || []).forEach((x) => { if (!filas.includes(x)) filas.push(x); }));
    filas.sort((a, b) => String(a.scraped_at || '').localeCompare(String(b.scraped_at || '')));
    const gemelo = e.twins.length > 0;
    if (gemelo) r.alertas.push('expediente repetido en el censo (también cama ' + e.twins.join(', ') + '): revisar a mano');
    const ex = esperadoDePaciente(p, filas, desde);
    const hist = {}; e.hist.forEach((s) => { hist[s.fecha] = s; });
    const nube = {}; (nubePorId.get(p.id) || []).forEach((s) => { if (s && s.fecha) nube[s.fecha] = s.labs || {}; });
    const sinNube = [];
    // (1) cada fecha/analito de WinLab, en la app y con el mismo número
    for (const f of Object.keys(ex.porFecha).sort()) {
      r.fechas.push(f);
      const s = hist[f];
      if (!s) {   // la fecha entera no llega: una sola línea con lo que trae WinLab
        const ks = Object.entries(ex.porFecha[f]).map(([k, c]) => k + '=' + mejorCandidato(c).valor);
        const ordenes = [...new Set(Object.values(ex.porFecha[f]).flat().map((c) => c.orden))];
        r.revisados += ks.length;
        if (e.borradas.includes(f)) r.alertas.push(`${f}: fecha borrada a mano en la app (WinLab la trae)`);
        else (gemelo ? r.alertas : r.faltas).push(`${f}: la fecha no llega a la app (${ks.length} analitos: ${ks.slice(0, 6).join(', ')}${ks.length > 6 ? '…' : ''}; orden ${ordenes.join(', ')})`);
        continue;
      }
      for (const [k, cands] of Object.entries(ex.porFecha[f])) {
        r.revisados++;
        const mejor = mejorCandidato(cands);
        const tomaMax = Math.max(...cands.map((c) => c.toma));
        const aceptados = cands.filter((c) => c.toma === mejor.toma || c.toma === tomaMax).map((c) => c.valor);
        const txt = `${f} ${k}=${mejor.valor} (orden ${mejor.orden})`;
        const grave = (m) => { if (gemelo) r.alertas.push(m); else r.faltas.push(m); };
        const v = s.labs[k];
        const vacio = v === undefined || v === null || String(v).trim() === '';
        if (!vacio && aceptados.some((a) => mismoValor(v, a))) {
          if (!(nube[f] && aceptados.some((a) => mismoValor(nube[f][k], a)))) sinNube.push(`${f} ${k}`);
          continue;
        }
        if (s.manual.includes(k) || s.source !== 'winlab') { r.alertas.push(`${txt}: la app muestra «${vacio ? '—' : v}» (corregido/capturado a mano)`); continue; }
        if (vacio) { grave(`${txt}: el valor no llega a la app`); continue; }
        if (/REVISAR UNIDAD/i.test(String(v))) { r.alertas.push(`${txt}: la app pide revisar la unidad («${v}»)`); continue; }
        if (cands.some((c) => mismoValor(v, c.valor))) { r.alertas.push(`${txt}: la app muestra «${v}» de otra toma del mismo día`); continue; }
        grave(`${txt}: la app muestra «${v}»`);
      }
    }
    // (2) la tarjeta muestra la fecha más reciente, con esos números
    const fechasApp = Object.keys(hist).sort();
    const ultimaApp = fechasApp[fechasApp.length - 1] || '';
    const t = e.tarjeta || { hay: false };
    if (ex.fechaMax) {
      if (ultimaApp < ex.fechaMax) { if (!hist[ex.fechaMax] && e.borradas.includes(ex.fechaMax)) r.alertas.push(`la fecha más reciente de WinLab (${ex.fechaMax}) fue borrada a mano`); else (gemelo ? r.alertas : r.faltas).push(`la app no tiene la fecha más reciente de WinLab (${ex.fechaMax}; la app llega a ${ultimaApp || 'ninguna'})`); }
    }
    if (ultimaApp) {
      if (!t.hay) r.faltas.push('la tarjeta no muestra la tabla de labs');
      else {
        const col = t.fechas.length - 1, chip = app.chips[ultimaApp] || e.chipUltima;
        if (t.fechas[col] !== chip) r.faltas.push(`la tarjeta no muestra la fecha más reciente (${chip}); muestra ${t.fechas.join(', ') || 'nada'}`);
        else {
          const labsU = hist[ultimaApp].labs || {};
          for (const [k, v] of Object.entries(labsU)) {
            if (v === undefined || v === null || String(v).trim() === '' || !Object.values(NUCLEO).includes(k)) continue;
            const celda = t.filas[k] ? t.filas[k][col] : undefined;
            if (celda === undefined) { r.faltas.push(`la tarjeta no pinta ${k} del ${ultimaApp} (la app lo tiene: ${v})`); continue; }
            if (!mismoValor(celda, String(v).trim())) r.faltas.push(`la tarjeta pinta ${k}=${celda} el ${ultimaApp}; la app tiene ${v}`);
          }
        }
      }
    } else if (t.hay && t.fechas.length) r.alertas.push('la tarjeta pinta fechas que la nota no tiene');
    // Cultivos leídos del PDF con toma en la ventana
    const fCult = new Set(e.cult.map((c) => c.fecha));
    const vistos = new Set();
    for (const c of ex.cultivos) {
      const llave = c.fecha + '|' + c.orden; if (vistos.has(llave)) continue; vistos.add(llave);
      r.cultivos++;
      if (fCult.has(c.fecha)) continue;
      if (c.pdf) (gemelo ? r.alertas : r.faltas).push(`cultivo del ${c.fecha} (orden ${c.orden}) no aparece en 🦠 Cultivos`);
      else r.alertas.push(`estudio de cultivo del ${c.fecha} (orden ${c.orden}) sin resultado leído: no se ve en 🦠 Cultivos`);
    }
    // (3) lo que no cuenta como faltante
    const vistosO = new Set();
    for (const o of ex.otros) {
      const llave = o.tipo + '|' + o.fecha + '|' + o.orden; if (vistosO.has(llave)) continue; vistosO.add(llave);
      r.noCuentan.push(o);
      if (o.tipo === 'sin valores' && o.fecha >= ymd(new Date(refDia.getTime() - DIA))) r.alertas.push(`reporte del ${o.fecha} (orden ${o.orden}) sin renglones: el robot no lo abrió`);
    }
    // (4) winlab_match
    const m = e.match;
    // Paciente recién agregado al censo (< 24 h): el robot lo busca en su siguiente corrida completa (o 🔎 Buscar ahora).
    const horasCenso = p.created_at ? (ref - Date.parse(p.created_at)) / 3600000 : NaN;
    if (!m) r.alertas.push('winlab_match: el robot no ha revisado este expediente' + (Number.isFinite(horasCenso) && horasCenso >= 0 && horasCenso < 24 ? ` (entró al censo hace ${Math.max(1, Math.round(horasCenso))} h: lo busca la siguiente corrida del robot, o 🔎 Buscar ahora)` : ''));
    else {
      const edad = (ref - Date.parse(m.checked_at)) / 3600000;
      if (m.status !== 'ok') r.alertas.push(`winlab_match: ${m.status}${m.detalle ? ' (' + String(m.detalle).slice(0, 60) + ')' : ''}`);
      if (!Number.isFinite(edad) || edad > opts.horasMatch) r.alertas.push(`winlab_match: revisado hace ${Number.isFinite(edad) ? Math.round(edad) + ' h' : '?'} (> ${opts.horasMatch} h)`);
      if (m.cama && String(m.cama).trim().toUpperCase() !== String(p.cama || '').trim().toUpperCase()) r.info.push(`winlab_match es de la cama ${m.cama}`);
      if (m.status === 'ok' && /edad en WinLab/.test(String(m.detalle || ''))) r.alertas.push('winlab_match: la edad de WinLab no cuadra con el censo');
    }
    if (sinNube.length) r.info.push(`${sinNube.length} valores aún no guardados en la nube (los guarda el primer equipo que abra la app): ${sinNube.slice(0, 4).join(', ')}${sinNube.length > 4 ? '…' : ''}`);
    if (!ex.fechaMax && !Object.keys(hist).length) r.info.push('sin labs en WinLab ni en la app');
    else if (!Object.keys(ex.porFecha).length) r.info.push(`WinLab no trae tomas con valores desde ${desde}` + (ex.fechaMax ? ` (la última es del ${ex.fechaMax}; la app llega a ${ultimaApp || 'ninguna'})` : ''));
    cerrar(r);
  }
  return { desde, ref: new Date(ref).toISOString(), res };
}
function cerrar(r) { r.estado = r.faltas.length ? 'FALTA' : r.alertas.length ? 'ALERTA' : r.estado === 'EXCLUIDO' ? 'EXCLUIDO' : 'OK'; }
let _sinRobot = null;
function sinRobotNode(esp) { return _sinRobot ? _sinRobot(esp) : false; }

function imprimir(a, app) {
  const L = [];
  L.push(`Auditoría de labs · referencia ${a.ref} · tomas desde ${a.desde} · ${a.res.length} pacientes`);
  L.push(`App: backfill ${app.sync.backfill.rows} filas · sync matched ${app.sync.sync.matched}, insertadas ${app.sync.sync.inserted}, sin WinLab ${app.sync.sync.no_winlab}, nombre distinto ${app.sync.sync.name_mismatch} · errores de página ${app.errores.length}`);
  L.push('');
  L.push('CAMA      EXP           ESP      ESTADO    ANALITOS  FECHAS  MOTIVO');
  for (const r of a.res) {
    const mot = [...r.faltas.map((x) => 'FALTA ' + x), ...r.alertas.map((x) => 'ALERTA ' + x)];
    L.push(`${(r.cama || '?').padEnd(9)} ${(r.exp || '—').padEnd(13)} ${(r.esp || '—').padEnd(8)} ${r.estado.padEnd(9)} ${String(r.revisados).padStart(8)}  ${String(r.fechas.length).padStart(6)}  ${mot[0] || (r.info[0] || '')}`);
    mot.slice(1).forEach((x) => L.push(' '.repeat(57) + x));
    const nc = {}; r.noCuentan.forEach((o) => { nc[o.tipo] = (nc[o.tipo] || 0) + 1; });
    if (Object.keys(nc).length) L.push(' '.repeat(57) + 'no cuentan: ' + Object.entries(nc).map(([k, v]) => `${k} ×${v}`).join(' · '));
    if (mot.length) r.info.forEach((x) => L.push(' '.repeat(57) + 'info: ' + x)); else r.info.slice(1).forEach((x) => L.push(' '.repeat(57) + 'info: ' + x));
  }
  const cuenta = (s) => a.res.filter((r) => r.estado === s).length;
  L.push('');
  L.push(`RESUMEN: OK ${cuenta('OK')} · ALERTA ${cuenta('ALERTA')} · FALTA ${cuenta('FALTA')} · EXCLUIDO (NCX/URO) ${cuenta('EXCLUIDO')} · analitos comparados ${a.res.reduce((s, r) => s + r.revisados, 0)} · fechas ${a.res.reduce((s, r) => s + r.fechas.length, 0)} · cultivos ${a.res.reduce((s, r) => s + r.cultivos, 0)} · reportes que no cuentan ${a.res.reduce((s, r) => s + r.noCuentan.length, 0)}`);
  if (app.errores.length) L.push('Errores de página: ' + app.errores.slice(0, 3).join(' | '));
  return L.join('\n');
}

async function main() {
  let opts, datos;
  try {
    opts = leerArgs(process.argv.slice(2));
    datos = juntarExports(opts.archivos.map((f) => JSON.parse(fs.readFileSync(f, 'utf8'))));
    if (!datos.patients.length) throw new Error('el JSON no trae pacientes');
  } catch (e) { console.error('ERROR ' + e.message); process.exit(2); }
  const lib = await import(pathToFileURL(path.join(RAIZ, 'rpa', 'lib.js')).href);
  _sinRobot = lib.esServicioSinRobot;
  let app;
  try { app = await correrApp(datos, opts); } catch (e) { console.error('ERROR navegador: ' + ((e && e.stack) || e)); process.exit(2); }
  const a = auditar(datos, app, opts);
  console.log(imprimir(a, app));
  if (opts.json) fs.writeFileSync(opts.json, JSON.stringify({ ref: a.ref, desde: a.desde, sync: app.sync, errores: app.errores, res: a.res }, null, 1));
  process.exit(a.res.some((r) => r.estado === 'FALTA') ? 1 : 0);
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
