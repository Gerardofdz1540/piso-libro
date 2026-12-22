// Reportes que salen de la página 1 de WinLab, firma de la fila, reintentos y segundo intento del job (21 dic 2026).
// Corre con: `node rpa/lista-incompleta.test.js` — sin red ni Playwright. Pacientes ficticios.
// WinLab (lo que lista cada búsqueda) y Supabase (guarda lo que recibe, como jsonb) están simulados; el código del robot
// (búsqueda, guardado, reutilización) es el REAL de scraper.js y lib.js.
import fs from "node:fs";
import * as lib from "./lib.js";

let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log(`✓ ${n}`); } else { fail++; console.error(`✗ ${n}${x !== undefined ? " :: " + JSON.stringify(x).slice(0, 500) : ""}`); } };
const clon = (x) => JSON.parse(JSON.stringify(x));
// jsonb de Postgres: llaves por largo y luego alfabéticas.
const jsonb = (x) => Array.isArray(x) ? x.map(jsonb) : x && typeof x === "object"
  ? Object.keys(x).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).reduce((o, k) => { o[k] = jsonb(x[k]); return o; }, {}) : x;

const hdr = (ap, no, fnac, sexo = "FEMENINO") => ({ __cells: ["", "", "1", ap, no, sexo, fnac], __hasLink: false });
const rep = (orden, toma, valida, extra) => ({ __cells: ["", "", orden, "21/12/2026 " + toma, "21/12/2026 " + valida, "CIRUGIA GENERAL"], __hasLink: true, __target: true, ...extra });
const vals = (o) => ({ valores: Object.keys(o).map((k) => ({ estudio: k, valor: String(o[k]), unidad: "", referencia: "" })) });
const POS = { cultivo: { resultado: "POSITIVO", germenes: ["GERMEN FICTICIO"] }, cultivo_texto: "CULTIVO POSITIVO" };
const PEND = { cultivo: { resultado: "PENDIENTE" }, cultivo_texto: "EN PROCESO" };
const H = hdr("FICTICIA PRUEBA", "UNO", "04/09/1966");
const fuera = (nuevos, previos, paginas = 58) => (lib.reportesFueraDeLista ? lib.reportesFueraDeLista(nuevos, previos, paginas) : []);
const ids = (l) => (l || []).filter((r) => r.__target).map((r) => r.__cells[2] + "@" + r.__cells[4].slice(11)).join(" ");

// ── A. Qué se conserva y qué no ──
const cultQ = rep("90", "06:00", "08:00", { ...POS, ...vals({ GLUCOSA: 100, PROTEINAS: 4 }) });
const quim = rep("90", "06:00", "11:00", vals({ GLUCOSA: 90, PROTEINAS: 4 }));
check("A1 el cultivo positivo se conserva aunque la misma muestra siga en la lista solo con el citoquímico", ids(fuera([H, quim], [H, cultQ, quim])) === "90@08:00", ids(fuera([H, quim], [H, cultQ, quim])));
{ const l = fuera([H, quim], [H, cultQ, quim]);
  check("A2 vuelve con su encabezado delante y completo (germen y valores)", l.length === 2 && l[0] === H && JSON.stringify(l[1]) === JSON.stringify(cultQ)); }
check("A3 el cultivo ya revalidado con cultivo no se arrastra", fuera([H, rep("90", "06:00", "11:00", POS)], [H, rep("90", "06:00", "08:00", PEND)]).length === 0);
{ const l = ids(fuera([H, rep("90", "06:20", "11:00", { ...PEND, ...vals({ GLUCOSA: 90 }) })], [H, cultQ]));
  check("A4 misma orden con otra hora de toma es otra muestra: se conserva el positivo de las 06:00", l === "90@08:00", l); }
{ const l = ids(fuera([H, rep("90", "06:20", "11:00", vals({ GLUCOSA: 90 }))], [H, rep("90", "06:00", "08:00", vals({ GLUCOSA: 100 }))]));
  check("A5 lo mismo con química: la glucosa de las 06:00 no la reemplaza la de las 06:20", l === "90@08:00", l); }
{ const l = ids(fuera([H, rep("90", "06:00", "11:00", vals({ GLUCOSA: 90 }))], [H, rep("90", "06:00", "08:00", vals({ GLUCOSA: 100, POTASIO: 6.8 }))]));
  check("A6 revalidación parcial: el potasio 6.8 que la versión nueva no trae se conserva", l === "90@08:00", l); }
check("A7 revalidación completa: vale la versión de la lista", fuera([H, rep("90", "06:00", "11:00", vals({ GLUCOSA: 90, POTASIO: 4 }))], [H, rep("90", "06:00", "08:00", vals({ GLUCOSA: 100, POTASIO: 6.8 }))]).length === 0);
check("A8 revalidación completa repartida en dos renglones de la misma muestra: tampoco se arrastra",
  fuera([H, rep("90", "06:00", "11:00", vals({ GLUCOSA: 90 })), rep("90", "06:00", "11:30", vals({ POTASIO: 4 }))], [H, rep("90", "06:00", "08:00", vals({ GLUCOSA: 100, POTASIO: 6.8 }))]).length === 0);
{ const l = ids(fuera([H, rep("90", "06:00", "11:00", vals({ GLUCOSA: 90 }))], [H, rep("90", "06:00", "08:00", { reporte_texto: "TEXTO FICTICIO" }), rep("91", "06:00", "08:00", { cultivo_texto: "TEXTO" }), rep("92", "06:00", "08:00", { antigenos: [{ estudio: "X", valor: "DETECTADO" }] })]));
  check("A9 reportes que solo traen texto o antígenos se conservan", l === "90@08:00 91@08:00 92@08:00", l); }
check("A10 una sola página (o sin dato de páginas): no se arrastra nada", [1, 0, undefined, NaN].every((n) => fuera([H, quim], [H, cultQ], n === undefined ? null : n).length === 0));
check("A11 sin renglón nuevo leído (en la lista pero aún sin valores): se conserva lo anterior", ids(fuera([H, rep("90", "06:00", "11:00")], [H, rep("90", "06:00", "08:00", vals({ GLUCOSA: 100 }))])) === "90@08:00");
check("A12 el mismo renglón que sigue en la lista no se duplica; uno sin contenido no se arrastra", fuera([H, cultQ], [H, cultQ, rep("93", "06:00", "08:00")]).length === 0);
{ const ajeno = { ...rep("94", "06:00", "08:00", POS) }; delete ajeno.__target;
  check("A13 un reporte que no era del paciente (sin __target) no se arrastra", fuera([H, quim], [H, ajeno]).length === 0); }
check("A14 otra persona identificada hoy: lo guardado de la anterior no se arrastra", fuera([hdr("OTRA FICTICIA", "DOS", "01/02/1990"), quim], [H, cultQ]).length === 0);

// ── B. Encabezado en español, italiano o inglés ──
const otra = rep("97", "06:00", "11:00", vals({ SODIO: 140 }));   // otra orden: aquí solo cuenta el encabezado
for (const [f, m] of [["FEMMINA", "MASCHIO"], ["FEMALE", "MALE"], ["FEMENINO", "MASCULINO"]]) {
  const hf = hdr("FICTICIA PRUEBA", "UNO", "04/09/1966", f), hm = hdr("FICTICIO PRUEBA", "DOS", "05/10/1950", m);
  check(`B1 encabezado ${f}/${m}: el cultivo que salió de la página 1 se conserva`, ids(fuera([hf, otra], [hf, cultQ])) === "90@08:00" && ids(fuera([hm, otra], [hm, cultQ])) === "90@08:00");
}
check("B2 guardado en español y lista en italiano: es el mismo registro", ids(fuera([hdr("FICTICIA PRUEBA", "UNO", "04/09/1966", "FEMMINA"), otra], [H, cultQ])) === "90@08:00");
check("B3 misma fecha de nacimiento con otro sexo, o fecha comodín 01/01 con otro nombre: no es el mismo registro",
  fuera([hdr("OTRO FICTICIO", "TRES", "04/09/1966", "MASCHIO"), otra], [H, cultQ]).length === 0
  && fuera([hdr("OTRA FICTICIA", "TRES", "01/01/1966", "FEMMINA"), otra], [hdr("FICTICIA PRUEBA", "UNO", "01/01/1966", "FEMMINA"), cultQ]).length === 0);

// ── Robot REAL con WinLab y Supabase simulados ──
const src = fs.readFileSync(new URL("./scraper.js", import.meta.url), "utf8");
const trozo = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error("no encontré en scraper.js: " + a + " … " + b); return src.slice(i, j); };
const codigo = trozo("async function searchAndScrapeOne(", "async function doSingleSearchInner(") + trozo("async function loadParsedByExp(", "// Resumen legible del DRY-RUN");
const nube = { labs: {}, match: {}, escritas: [], fallaMatch: 0, fallaLabs: 0, caidaMatch: false };
const supa = { from: (t) => {
  const f = []; let sel = null;
  const correr = () => {
    if (t === "winlab_match" && nube.caidaMatch) return { data: null, error: { message: "sin red" } };
    const filas = Object.values(t === "winlab_labs" ? nube.labs : nube.match).filter((r) => f.every((g) => g(r)));
    return { data: filas.map((r) => { const o = {}; for (const c of sel.split(",")) o[c.trim()] = r[c.trim()]; return clon(o); }), error: null };
  };
  const q = { select: (s) => { sel = s; return q; }, in: (c, l) => { f.push((r) => l.includes(r[c])); return q; }, eq: (c, v) => { f.push((r) => r[c] === v); return q; }, gte: (c, v) => { f.push((r) => r[c] >= v); return q; },
    then: (ok, mal) => Promise.resolve().then(correr).then(ok, mal),
    upsert: async (filas) => {
      if (t === "winlab_labs" ? nube.fallaLabs-- > 0 : nube.fallaMatch-- > 0) return { error: { message: "falla ficticia", code: "X" } };
      for (const r of filas) { if (t === "winlab_labs") { nube.labs[r.exp + "|" + r.fecha] = jsonb(clon(r)); nube.escritas.push(r.exp); } else nube.match[r.exp] = clon(r); }
      return { error: null };
    } };
  return q;
} };
let buscar = null, orden = [];   // buscar(paciente, params) → lo que «lista» WinLab
const inner = async (_p, _u, pac, params) => { orden.push(pac.exp); return buscar(pac, params); };
const pagina = { context: () => ({}), waitForLoadState: async () => {}, setDefaultNavigationTimeout() {}, setDefaultTimeout() {}, close: async () => {} };
const silencio = { log() {}, error() {} };
const deps = { ...lib, console: silencio, doSingleSearchInner: inner, abrirPestana: async () => pagina, ENV: (_k, d) => d, DRY_RUN: false,
  SUPABASE_TABLE: "winlab_labs", SUPABASE_MATCH_TABLE: "winlab_match", SUPABASE_CONFLICT: "exp,fecha", WL_FLUSH_EVERY: 5, WL_FLUSH_TOPE_MS: 20000, WL_PAGE_OP_MS: 5000,
  SEL_TIMEOUT_MS: 1000, WL_MAX_REINICIOS: 2, WL_REINICIO_TOPE_MS: 1000, WL_INTER_PATIENT_DELAY_MS: 0, WL_VARIANTE: 1, WL_VARIANTE_MAX_MS: 15000 };
const robot = new Function(...Object.keys(deps), codigo + ";return { scrapeForCenso, loadParsedByExp, doSingleSearch, buscarVarianteApellido };")(...Object.values(deps));
const HOY = lib.todayISO();
const corrida = async (censo, winlab, runId = "corrida-" + Math.random()) => {
  buscar = winlab; orden = []; nube.escritas = []; process.env.GITHUB_RUN_ID = runId;
  return robot.scrapeForCenso(pagina, "u", censo, supa);
};
const limpia = () => { nube.labs = {}; nube.match = {}; nube.fallaLabs = 0; nube.fallaMatch = 0; nube.caidaMatch = false; };
const lista = (rows, paginas) => ({ rows: clon(rows), headers: ["A"], tableCount: 1, bestTableIdx: 0, noResults: false, seenNames: [], anclas: [], paginas });
const fila = (exp) => nube.labs[exp + "|" + HOY];
const P1 = { exp: "26-90001", cama: "3-901", nombre: "UNO FICTICIA PRUEBA", esp: "CG", edad: "60" };

// ── C. La fila del día, corrida tras corrida ──
limpia();
await corrida([P1], () => lista([H, cultQ], 58));
await corrida([P1], () => lista([H, quim], 58));
{ const r = fila(P1.exp).data.reportes;
  check("C1 10:30 cultivo positivo → 12:30 solo citoquímico en la página 1: la fila del día tiene los dos", ids(r) === "90@11:00 90@08:00" && r.some((x) => x.cultivo && x.cultivo.resultado === "POSITIVO"), ids(r)); }
await corrida([P1], () => lista([H, quim], 58));
check("C2 tercera corrida igual: no reescribe la fila y el cultivo sigue ahí", nube.escritas.length === 0 && ids(fila(P1.exp).data.reportes) === "90@11:00 90@08:00", { e: nube.escritas, r: ids(fila(P1.exp).data.reportes) });
await corrida([P1], () => lista([H, rep("95", "13:00", "14:00", vals({ SODIO: 140 }))], 58));
check("C3 cuarta corrida con otra orden nueva: se conservan las dos versiones, sin duplicar", ids(fila(P1.exp).data.reportes) === "95@14:00 90@11:00 90@08:00", ids(fila(P1.exp).data.reportes));
await corrida([P1], () => lista([H, rep("90", "06:00", "15:00", { ...POS, ...vals({ GLUCOSA: 90, PROTEINAS: 4 }) })], 58));
check("C4 cuando WinLab publica el cultivo final completo, las versiones viejas salen y lo demás sigue", ids(fila(P1.exp).data.reportes) === "90@15:00 95@14:00", ids(fila(P1.exp).data.reportes));
limpia();
await corrida([P1], () => lista([H, cultQ, rep("96", "06:00", "08:00", vals({ SODIO: 150 }))], 1));
await corrida([P1], () => lista([H, cultQ], 1));
check("C5 con una sola página, lo que WinLab quitó sí sale de la fila", ids(fila(P1.exp).data.reportes) === "90@08:00", ids(fila(P1.exp).data.reportes));

// ── D. Nombre corregido en el censo ──
limpia();
await corrida([P1], () => lista([H, cultQ], 1));
await corrida([{ ...P1, nombre: "UNO FICTICIA PRUEVA" }], () => lista([H, cultQ], 1));
check("D1 mismo reporte con el nombre corregido: la fila se reescribe con el nombre nuevo", fila(P1.exp).paciente === "UNO FICTICIA PRUEVA" && nube.escritas.length === 1, { p: fila(P1.exp).paciente, e: nube.escritas });
await corrida([{ ...P1, nombre: "UNO FICTICIA PRUEVA" }], () => lista([H, cultQ], 1));
check("D2 la corrida siguiente, ya sin cambios, no reescribe", nube.escritas.length === 0, nube.escritas);
await corrida([{ ...P1, nombre: "UNO FICTICIA PRUEVA", cama: "3-902" }], () => lista([H, cultQ], 1));
check("D3 un cambio de cama sí reescribe la fila", nube.escritas.length === 1 && fila(P1.exp).data.cama === "3-902");

// ── E. Reintentos tras un error pasajero de navegación ──
const PASAJERO = "page.evaluate: Execution context was destroyed, most likely because of a navigation";
const intentos = async (fallas, deadline, msg = PASAJERO) => { let n = 0; buscar = () => { if (n++ < fallas) throw new Error(msg); return lista([H, cultQ], 1); };
  const r = await robot.doSingleSearch(pagina, "u", P1, {}, deadline).then(() => "ok", () => "error"); return r + n; };
{ const r = await intentos(1, Date.now() + 15000);
  check("E1 con el tope de 15 s de la variante, el primer error pasajero se reintenta", r === "ok2", r); }
{ const r = await intentos(9, Date.now() + 15000); check("E2 cerca del límite solo hay un reintento", r === "error2", r); }
{ const r = await intentos(2, Date.now() + 75000); check("E3 con tiempo de sobra, dos errores seguidos se superan", r === "ok3", r); }
{ const r = await intentos(1, Date.now() + 75000, "Login fallido"); check("E4 un error que no es de navegación no se reintenta", r === "error1", r); }
{ // Registro partido en dos: el segundo (apellido con otra captura) falla una vez y se recupera.
  const HV = hdr("VILLAREAL FICTICIA", "UNO", "14/03/1940"), HA = hdr("VILLARREAL FICTICIA", "UNO", "14/03/1940"); let n = 0;
  const viejo = { ...rep("80", "06:00", "08:00", vals({ SODIO: 140 })) }; viejo.__cells = viejo.__cells.map((c) => c.replace("21/12/2026", "01/12/2026"));
  buscar = () => { if (n++ < 1) throw new Error(PASAJERO); return lista([HV, rep("81", "06:00", "08:00", vals({ POTASIO: 6.8 }))], 1); };
  const last = lista([HA, viejo], 1);
  const r = await robot.buscarVarianteApellido(pagina, "u", { nombre: "UNO VILLARREAL FICTICIA", edad: "86" }, last, [{ apellidos: "VILLARREAL FICTICIA", nombrePila: "UNO", sexo: "F", fnac: "14/03/1940" }], [], Date.now() + 75000, {});
  check("E5 apellido con otra captura: un error pasajero no deja fuera los reportes del segundo registro", ids(r.rows) === "80@08:00 81@08:00", ids(r.rows)); }

// ── F. Segundo intento del mismo job ──
const C = [1, 2, 3].map((n) => ({ exp: "26-9001" + n, cama: "3-91" + n, nombre: ["DOS", "TRES", "CUATRO"][n - 1] + " FICTICIO PRUEBA", esp: "CG", edad: "50" }));
const suLista = (p) => lista([hdr("FICTICIO PRUEBA", p.nombre.split(" ")[0], "0" + p.exp.slice(-1) + "/05/1976", "MASCULINO"), rep("7" + p.exp.slice(-1), "06:00", "08:00", vals({ SODIO: 140 }))], 1);
limpia();
await corrida(C, suLista, "job-0");
await corrida(C.slice(0, 2), suLista, "job-1");   // intento 1: se corta antes del tercero
check("F1 los revisados sin cambios no reescriben su fila y quedan registrados en winlab_match con este job", nube.escritas.length === 0 && nube.match[C[0].exp].run_id === "job-1" && nube.match[C[2].exp].run_id === "job-0", nube.escritas);
await corrida(C, suLista, "job-1");
check("F2 el segundo intento empieza por el que faltaba", [...new Set(orden)].join() === [C[2], C[0], C[1]].map((p) => p.exp).join(), orden);
await corrida(C, suLista, "job-2");
check("F3 otro job revisa a todos en el orden del censo", [...new Set(orden)].join() === C.map((p) => p.exp).join(), orden);
nube.match[C[0].exp] = { ...nube.match[C[0].exp], run_id: "job-3", status: "error" };
process.env.GITHUB_RUN_ID = "job-3";
{ const m = await robot.loadParsedByExp(supa, C, HOY); check("F4 el que terminó en error en este job sigue pendiente", !m.doneThisRun.has(C[0].exp), [...m.doneThisRun]); }
nube.caidaMatch = true;
{ const m = await robot.loadParsedByExp(supa, C, HOY); check("F5 si winlab_match no responde, lo ya leído se sigue reutilizando", m.size === 3 && m.reportesHoy && m.reportesHoy.size === 3 && m.doneThisRun.size === 0, m.size); }

// ── G. Aviso cuando no se encontró ──
limpia();
const nada = (paginas, noTarget) => ({ rows: [], headers: [], tableCount: 1, noResults: true, noTarget, seenNames: [], anclas: [], paginas });
nube.fallaMatch = 1;
await corrida([{ ...C[0] }], () => nada(1, false));
check("G1 un solo paciente sin resultado: se guarda aunque el primer intento de guardar falle", nube.match[C[0].exp] && nube.match[C[0].exp].status === "sin_registro", nube.match);
await corrida(C.slice(1), (p) => nada(p.exp === C[1].exp ? 3 : 1, true));
check("G2 con más páginas sin leer dice «lista_incompleta»; con una sola, «homonimos»", nube.match[C[1].exp]?.status === "lista_incompleta" && nube.match[C[2].exp]?.status === "homonimos", nube.match);
check("G3 no encontrarlo no toca la fila de labs", nube.escritas.length === 0 && Object.keys(nube.labs).length === 0);

console.log(`\nRESULT LISTA-INCOMPLETA: ${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
