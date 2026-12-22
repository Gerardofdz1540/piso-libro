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

// 22 dic 2026: qué cuenta como «todos sus estudios».
const uno = (vieja, nueva) => ids(fuera([H, rep("90", "06:00", "11:00", nueva)], [H, rep("90", "06:00", "08:00", vieja)]));
const PANEL = { antigenos: [{ estudio: "GERMEN FICTICIO", valor: "DETECTADO", seccion: "IDENTIFICACION HEMOCULTIVO" }] };
{ const l = uno({ ...PEND, ...vals({ GLUCOSA: 100, POTASIO: 6.8 }) }, POS);
  check("A15 cultivo + potasio 6.8 y luego solo el cultivo: el potasio se conserva", l === "90@08:00", l); }
{ const l = [uno({ ...PANEL, ...vals({ GLUCOSA: 100 }) }, vals({ GLUCOSA: 100 })), uno({ ...PEND, ...PANEL }, PEND)];
  check("A16 el germen detectado por el panel rápido se conserva si la versión nueva no trae el panel", l.every((x) => x === "90@08:00"), l); }
check("A17 el panel que vuelve revalidado (ahora NO DETECTADO) sí reemplaza al anterior", uno({ ...PEND, ...PANEL }, { ...PEND, antigenos: [{ ...PANEL.antigenos[0], valor: "NO DETECTADO" }] }) === "");
{ const liq = { valores: [{ estudio: "GLUCOSA", valor: "300", seccion: "LIQUIDO PERITONEAL" }] }, l = [uno(vals({ GLUCOSA: 45 }), liq), uno(liq, vals({ GLUCOSA: 45 })), uno(liq, liq)];
  check("A18 la glucosa de un líquido no reemplaza a la de sangre (ni al revés); la del mismo líquido sí", l[0] === "90@08:00" && l[1] === "90@08:00" && l[2] === "", l); }
{ const HB = hdr("FICTISIA PRUEBA", "UNO", "04/09/1966"), nuevo = rep("97", "06:00", "11:00", vals({ SODIO: 140 }));
  const l = [ids(fuera([H, nuevo], [H, quim, HB, cultQ], 1)), ids(fuera([H, nuevo, HB, rep("98", "06:00", "11:00", vals({ CLORO: 100 }))], [H, quim, HB, cultQ], 1))];
  check("A19 con una página, el segundo registro de la misma persona se conserva si no salió en esta corrida; si salió, vale la lista", l[0] === "90@08:00" && l[1] === "", l); }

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

limpia();
await corrida([P1], () => lista([H, cultQ], 58));
await corrida([{ ...P1, nombre: "UNO FICTICIA PRUEVA" }], () => lista([H, otra], 58));
check("D4 nombre corregido cuando el cultivo ya salió de la página 1: se conserva", ids(fila(P1.exp).data.reportes) === "97@11:00 90@08:00" && fila(P1.exp).paciente === "UNO FICTICIA PRUEVA", ids(fila(P1.exp).data.reportes));
await corrida([P1], () => lista([hdr("OTRA FICTICIA", "DOS", "01/02/1990"), otra], 58));
check("D5 nombre corregido a OTRA persona: lo de la anterior no se arrastra", ids(fila(P1.exp).data.reportes) === "97@11:00", ids(fila(P1.exp).data.reportes));
{ // Mismo expediente en dos pacientes del censo: el primero sin cambios, el segundo con potasio nuevo.
  const P2 = { ...P1, nombre: "DOS FICTICIO PRUEBA", cama: "3-950" }, k = rep("60", "07:00", "08:00", vals({ POTASIO: 6.8 }));
  limpia(); await corrida([P1], () => lista([H, otra], 1));
  await corrida([P1, P2], (p) => (p.cama === P1.cama ? lista([H, otra], 1) : lista([hdr("FICTICIO PRUEBA", "DOS", "01/02/1950", "MASCULINO"), k], 1)));
  check("D6 expediente repetido: «sin cambios» del primero no impide guardar los labs del segundo", ids(fila(P1.exp).data.reportes) === "97@11:00 60@08:00", ids(fila(P1.exp).data.reportes)); }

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

{ // Corridas completas con el registro partido (la variante solo se busca si el primero no trae nada reciente).
  const dia = (n) => { const x = new Date(Date.now() - n * 864e5); return String(x.getDate()).padStart(2, "0") + "/" + String(x.getMonth() + 1).padStart(2, "0") + "/" + x.getFullYear(); };
  const rr = (o, d, e) => ({ ...rep(o, "06:00", "08:00", e), __cells: ["", "", o, dia(d) + " 06:00", dia(d) + " 08:00", "CIRUGIA GENERAL"] });
  const HA = hdr("VILLARREAL FICTICIA", "UNO", "14/03/1940"), HV = hdr("VILLAREAL FICTICIA", "UNO", "14/03/1940"), PV = { ...P1, nombre: "UNO VILLARREAL FICTICIA", edad: "86" };
  const viejo = rr("80", 9, vals({ SODIO: 140 })), nuevo = rr("82", 0, vals({ SODIO: 141 })), l = []; let conVariante = 0;
  const wl = (rs, falla) => (_p, params) => {
    if (!params.anclasVariante) return { ...lista([HA, ...rs], 1), anclas: [{ apellidos: "VILLARREAL FICTICIA", nombrePila: "UNO", sexo: "F", fnac: "14/03/1940" }] };
    conVariante++; if (falla) throw new Error("goto timeout");
    return lista([HV, rr("81", 0, { ...POS, ...vals({ POTASIO: 6.8 }) })], 1);
  };
  for (const [rs, falla] of [[[nuevo, viejo], false], [[viejo], true]]) {
    limpia(); await corrida([PV], wl([viejo])); await corrida([PV], wl(rs, falla));
    l.push(ids(fila(PV.exp).data.reportes)); }
  check("E6 registro partido: lo del segundo sigue si esta vez no se buscó (lab nuevo en el primero) o si la búsqueda falló", conVariante >= 3 && l[0] === "82@08:00 80@08:00 81@08:00" && l[1] === "80@08:00 81@08:00", [conVariante, l]); }
{ // «MA ELISA» y «MARIA ELISA» son dos registros: el segundo tiene 58 páginas.
  const PM = { ...P1, nombre: "MA ELISA FICTICIA PRUEBA" }, HM = hdr("FICTICIA PRUEBA", "MA ELISA", "04/09/1966"), HN = hdr("FICTICIA PRUEBA", "MARIA ELISA", "04/09/1966");
  let n = 0; const wl = (seg) => () => (n++ % 2 === 0 ? lista([HM, otra], 1) : lista([HN, seg], 58));
  limpia(); await corrida([PM], wl(cultQ)); n = 0; await corrida([PM], wl(rep("99", "06:00", "09:00", vals({ CLORO: 100 }))));
  check("E7 MA/MARIA: cuentan las páginas de la segunda búsqueda y su cultivo se conserva", ids(fila(PM.exp).data.reportes) === "97@11:00 99@09:00 90@08:00", ids(fila(PM.exp).data.reportes)); }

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

nube.caidaMatch = false;
{ // No se pudieron guardar los labs, pero winlab_match sí respondía (esperas del guardado acortadas).
  const espera = globalThis.setTimeout; globalThis.setTimeout = (f, ms) => espera(f, [1000, 3000, 7000].includes(ms) ? 1 : ms);
  limpia(); nube.fallaLabs = 99; await corrida([C[0]], suLista, "job-4");
  const sinMarca = !nube.match[C[0].exp];
  nube.fallaLabs = 0; await corrida(C.slice(0, 2), suLista, "job-4");
  check("F6 el paciente cuyos labs no se guardaron no cuenta como hecho y va primero en el segundo intento", sinMarca && orden[0] === C[0].exp, { sinMarca, orden });
  limpia(); nube.fallaLabs = 4; await corrida([C[0]], suLista, "job-5"); globalThis.setTimeout = espera;
  check("F7 si el guardado se recupera en la misma corrida, quedan los labs y su registro", !!fila(C[0].exp) && nube.match[C[0].exp]?.status === "ok", nube.match); }

// ── G. Aviso cuando no se encontró ──
limpia();
const nada = (paginas, noTarget) => ({ rows: [], headers: [], tableCount: 1, noResults: true, noTarget, seenNames: [], anclas: [], paginas });
nube.fallaMatch = 1;
await corrida([{ ...C[0] }], () => nada(1, false));
check("G1 un solo paciente sin resultado: se guarda aunque el primer intento de guardar falle", nube.match[C[0].exp] && nube.match[C[0].exp].status === "sin_registro", nube.match);
await corrida(C.slice(1), (p) => nada(p.exp === C[1].exp ? 3 : 1, true));
check("G2 con más páginas sin leer dice «lista_incompleta»; con una sola, «homonimos»", nube.match[C[1].exp]?.status === "lista_incompleta" && nube.match[C[2].exp]?.status === "homonimos", nube.match);
check("G3 no encontrarlo no toca la fila de labs", nube.escritas.length === 0 && Object.keys(nube.labs).length === 0);

// ── H. Casos vecinos (22 dic 2026) ──
{ const nueva = rep("90", "06:00", "11:00", { ...POS, ...PANEL, ...vals({ GLUCOSA: 90 }) });
  limpia(); await corrida([P1], () => lista([H, rep("90", "06:00", "08:00", { ...PEND, ...PANEL, ...vals({ GLUCOSA: 100 }) })], 58)); await corrida([P1], () => lista([H, nueva], 58));
  check("H1 la versión final con el mismo cultivo, panel y química sí reemplaza a la anterior", ids(fila(P1.exp).data.reportes) === "90@11:00", ids(fila(P1.exp).data.reportes)); }
{ // Dos registros de la misma persona: la variante falla una vez y luego vuelve a listarse completa (una página).
  const dia = (n) => { const x = new Date(Date.now() - n * 864e5); return String(x.getDate()).padStart(2, "0") + "/" + String(x.getMonth() + 1).padStart(2, "0") + "/" + x.getFullYear(); };
  const rr = (o, n, e) => ({ ...rep(o, "06:00", "08:00", e), __cells: ["", "", o, dia(n) + " 06:00", dia(n) + " 08:00", "CIRUGIA GENERAL"] });
  const HA = hdr("VILLARREAL FICTICIA", "UNO", "14/03/1940"), HV = hdr("VILLAREAL FICTICIA", "UNO", "14/03/1940"), PV = { ...P1, nombre: "UNO VILLARREAL FICTICIA", edad: String(new Date().getFullYear() - 1940) };
  const anclas = [{ apellidos: "VILLARREAL FICTICIA", nombrePila: "UNO", sexo: "F", fnac: "14/03/1940" }], viejo = rr("80", 9, vals({ SODIO: 140 }));
  const wl = (seg) => (_p, q) => { if (!q.anclasVariante) return { ...lista([HA, viejo], 1), anclas }; if (!seg) throw new Error("goto timeout"); return lista([HV, seg], 1); };
  limpia(); await corrida([PV], wl(rr("81", 0, vals({ POTASIO: 6.8 })))); await corrida([PV], wl(null)); const medio = ids(fila(P1.exp).data.reportes);
  await corrida([PV], wl(rr("83", 0, vals({ SODIO: 139 }))));
  check("H2 lo del segundo registro sigue si su búsqueda falla, y sale si WinLab lo quitó al volver a listarlo", medio === "80@08:00 81@08:00" && ids(fila(P1.exp).data.reportes) === "80@08:00 83@08:00", [medio, ids(fila(P1.exp).data.reportes)]); }
{ // Mismo expediente en dos pacientes; el que no cambió va en segundo lugar.
  const P2 = { ...P1, nombre: "DOS FICTICIO PRUEBA", cama: "3-950" }, k = lista([hdr("FICTICIO PRUEBA", "DOS", "01/02/1950", "MASCULINO"), rep("60", "07:00", "08:00", vals({ POTASIO: 6.8 }))], 1);
  limpia(); await corrida([P1], () => lista([H, otra], 1)); await corrida([P2, P1], (p) => (p.cama === P1.cama ? lista([H, otra], 1) : clon(k)));
  check("H3 expediente repetido, con el que no cambió en segundo lugar: se guardan los labs de los dos", ids(fila(P1.exp).data.reportes) === "60@08:00 97@11:00", ids(fila(P1.exp).data.reportes)); }

{ // Registro 1 con una página y registro 2 (apellido con otra letra) con 58: lo que WinLab quita del primero sí se va.
  const rr = (o, n, e) => { const x = new Date(Date.now() - n * 864e5), d = String(x.getDate()).padStart(2, "0") + "/" + String(x.getMonth() + 1).padStart(2, "0") + "/" + x.getFullYear(); return { ...rep(o, "06:00", "08:00", e), __cells: ["", "", o, d + " 06:00", d + " 08:00", "CIRUGIA GENERAL"] }; };
  const HA = hdr("VILLARREAL FICTICIA", "UNO", "14/03/1940"), HV = hdr("VILLAREAL FICTICIA", "UNO", "14/03/1940"), PV = { ...P1, nombre: "UNO VILLARREAL FICTICIA", edad: String(new Date().getFullYear() - 1940) };
  const anclas = [{ apellidos: "VILLARREAL FICTICIA", nombrePila: "UNO", sexo: "F", fnac: "14/03/1940" }], viejo = rr("80", 9, vals({ SODIO: 140 })), malo = rr("70", 0, vals({ POTASIO: 9 }));
  const wl = (uno, dos) => (_p, q) => q.anclasVariante ? lista([HV, ...dos], 58) : { ...lista([HA, viejo, ...uno], 1), anclas };
  const a = rr("81", 0, vals({ POTASIO: 4 })), b = rr("82", 0, vals({ SODIO: 139 }));
  limpia(); await corrida([PV], wl([malo], [])); const antes = ids(fila(P1.exp).data.reportes); await corrida([PV], wl([], [a])); await corrida([PV], wl([], [b]));   // con lo de hoy en el primero no se busca el segundo
  const luego = ids(fila(P1.exp).data.reportes);
  check("H4 dos registros: lo retirado del que tiene una página se va; lo que salió de la página 1 del otro se queda", /70@/.test(antes) && !/70@/.test(luego) && /81@/.test(luego) && /82@/.test(luego), [antes, luego]); }

console.log(`\nRESULT LISTA-INCOMPLETA: ${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
