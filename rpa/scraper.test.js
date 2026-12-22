// Test offline de la logica pura del scraper.
// Corre con: `node rpa/scraper.test.js` — no usa red ni Playwright.

import { reportesFueraDeLista } from "./lib.js";
import {
  dedupRecords, isAllowedEsp, esServicioSinRobot, formatDate,
  isMenuTableText, isFormTableText, isNoResultsText, isIrrelevantTable,
  isMeaningfulReportRow, extractApellidos, expVariants,
  stripAccentsKeepEnie, buildSearchCandidates, buildSearchCandidatesWithAlias, normExp,
  jaroWinkler, patientHeaderMatches,
  extractHeaderBirthDate, extractHeaderName, ageFromBirthDate, parseCensusAge, selectTargetRows, sameBirthdayOtherYear, possiblySameWinlabPerson, aliasIdentifica, aliasMismoNombre, aliasIdentificaA,
  todayISO, reportKey, indexParsedReportes, mergeReportesPreservingValores,
  normNameTokens, expandNomeAbbrev,
  isGarbageCell, looksLikeReportLinkRow, patientHeaderMatchKind,
  conTope, esNavegacionPasajera, esNavegadorCaido, iniciales, expOculto, sanearLog, instalarLogSeguro, parseObjetivo, firmaFilaLabs, nombresPilaParecidos,
  apellidosCompuestos, variantesApellidos, varianteApellidoProbable, apellidosEquivalentes, mismoPacienteVariante, filasDelObjetivo, hayReportesRecientes,
} from "./lib.js";
import fs from "node:fs";

let pass = 0, fail = 0;
function assert(cond, name) {
  if (cond) { pass++; console.log(`✓ ${name}`); }
  else      { fail++; console.error(`✗ ${name}`); }
}
function deepEq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// ── 1. Sin duplicados: passthrough ────────────────────────────────────
{
  const recs = [
    { exp: "A", fecha: "2026-04-25", paciente: "Pac1", data: { reportes: [{__cells: ["x"]}] } },
    { exp: "B", fecha: "2026-04-25", paciente: "Pac2", data: { reportes: [{__cells: ["y"]}] } },
  ];
  const out = dedupRecords(recs, "exp,fecha");
  assert(out.length === 2, "Sin duplicados: passthrough conserva 2");
}

// ── 2. Duplicados (mismo exp + mismo fecha) → 1 fila con merge ────────
{
  const recs = [
    { exp: "X", fecha: "2026-04-25", paciente: "Pac A", data: { reportes: [{__cells: ["lab1"]}] } },
    { exp: "X", fecha: "2026-04-25", paciente: "Pac B", data: { reportes: [{__cells: ["lab2"]}] } },
  ];
  const out = dedupRecords(recs, "exp,fecha");
  assert(out.length === 1, "Duplicados: 2 -> 1 fila");
  assert(out[0].data.reportes.length === 2, "Merge: 2 reportes en la fila resultante");
  assert(deepEq(out[0].data.aliases, ["Pac A", "Pac B"]), "Merge: aliases tiene ambos pacientes");
}

// ── 3. Duplicados con reportes IDENTICOS no se duplican ───────────────
{
  const lab = { __cells: ["foo", "bar"] };
  const recs = [
    { exp: "Y", fecha: "2026-04-25", paciente: "P1", data: { reportes: [lab] } },
    { exp: "Y", fecha: "2026-04-25", paciente: "P2", data: { reportes: [lab] } },
  ];
  const out = dedupRecords(recs, "exp,fecha");
  assert(out.length === 1 && out[0].data.reportes.length === 1, "Reportes identicos no se duplican (dedup interno)");
}

// ── 4. Caso real del usuario: 2 pacientes con exp 24-19161 ────────────
{
  const recs = [
    { exp: "24-19161", fecha: "2026-04-25", paciente: "ISAAC RAMIREZ",
      data: { reportes: [{__cells: ["bh", "10.3"]}] } },
    { exp: "24-19161", fecha: "2026-04-25", paciente: "MARTHA AIDA MARTINEZ GUZMAN",
      data: { reportes: [{__cells: ["glu", "120"]}] } },
  ];
  const out = dedupRecords(recs, "exp,fecha");
  assert(out.length === 1, "Censo bug exp duplicado: 2 -> 1 fila (no rompe upsert)");
  assert(out[0].data.reportes.length === 2, "Bug exp duplicado: ambos labs preservados");
  assert(out[0].data.aliases.includes("ISAAC RAMIREZ") && out[0].data.aliases.includes("MARTHA AIDA MARTINEZ GUZMAN"),
    "Bug exp duplicado: ambos nombres en aliases para que veas el conflicto");
}

// ── 5. Diferente fecha → no se mergea ─────────────────────────────────
{
  const recs = [
    { exp: "Z", fecha: "2026-04-25", paciente: "P", data: { reportes: [{__cells: ["a"]}] } },
    { exp: "Z", fecha: "2026-04-24", paciente: "P", data: { reportes: [{__cells: ["b"]}] } },
  ];
  const out = dedupRecords(recs, "exp,fecha");
  assert(out.length === 2, "Mismo exp + fecha distinta: NO se mergea (preserva historial)");
}

// ── 6. Lista vacia ────────────────────────────────────────────────────
{
  const out = dedupRecords([], "exp,fecha");
  assert(Array.isArray(out) && out.length === 0, "Lista vacia: passthrough");
}

// ── 7. isAllowedEsp ───────────────────────────────────────────────────
assert(isAllowedEsp("CG") === true,        "isAllowedEsp: CG -> true");
assert(isAllowedEsp("CT") === true,        "isAllowedEsp: CT -> true");
assert(isAllowedEsp("CG/GYO") === true,    "isAllowedEsp: CG/GYO -> true");
// 24 jun 2026 — Gera: "TODOS los pacientes deben tener labs". isAllowedEsp ahora procesa
// TODO el censo (cualquier esp no vacío). Antes excluía URO/GYO/NCX y esos quedaban sin labs.
assert(isAllowedEsp("URO") === true,       "isAllowedEsp: URO -> true (todos)");
assert(isAllowedEsp("GYO") === true,       "isAllowedEsp: GYO -> true (todos)");
assert(isAllowedEsp("") === true,          "isAllowedEsp: vacio -> true (esta en el censo, necesita labs)");
assert(isAllowedEsp(null) === true,        "isAllowedEsp: null -> true");
assert(isAllowedEsp("URGENCIAS") === true, "isAllowedEsp: URGENCIAS -> true");
assert(isAllowedEsp("CMF/CT") === true,    "isAllowedEsp: CMF/CT -> true");
assert(isAllowedEsp("URO/CG") === true,    "isAllowedEsp: URO/CG -> true");
assert(isAllowedEsp("CT/URO") === true,    "isAllowedEsp: CT/URO -> true");
assert(isAllowedEsp("CG/CT") === true,     "isAllowedEsp: CG/CT -> true");
assert(isAllowedEsp("NCX/CG") === true,    "isAllowedEsp: NCX/CG -> true");
assert(isAllowedEsp("URO/GYO") === true,   "isAllowedEsp: URO/GYO -> true (todos)");
// 7b. NCX y Urología fuera del robot (7 nov 2026): solo si TODOS los servicios anotados son NCX/URO.
for (const e of ["NCX", "URO", "ncx", " Uro ", "NEUROCX", "Neurocirugía", "UROLOGIA", "Urología", "NCX/URO", "URO / NCX", "NCX-URO", "NEURO"]) {
  assert(esServicioSinRobot(e) === true, `esServicioSinRobot: ${JSON.stringify(e)} → no se revisa`);
}
for (const e of ["CG", "CG/URO", "URO/CG", "CG / NCX", "NCX/CG", "CT/URO", "URO/GYO", "CCR", "CP", "CPR", "CMF", "CT", "CG/GYO", "", null, undefined, "  ", "/", "UROCG", "NCXX", "GINECOURO"]) {
  assert(esServicioSinRobot(e) === false, `esServicioSinRobot: ${JSON.stringify(e)} → sí se revisa`);
}
{
  const src = fs.readFileSync(new URL("./scraper.js", import.meta.url), "utf8");
  assert(/isAllowedEsp\(p\.esp\) && !esServicioSinRobot\(p\.esp\)/.test(src), "loadCenso: quita NCX/Urología del censo del robot de labs");
  assert(/NCX\/Urología: el robot no revisa este servicio · \$\{sinRobot\.length\} cama\(s\) omitida\(s\): \$\{sinRobot\.map\(\(p\) => p\.cama/.test(src), "loadCenso: registra por cama (sin nombres) los omitidos de NCX/Urología");
  const nSalidas = (src.match(/\[objetivo\] es de NCX\/Urología: el robot no revisa labs ni cultivos de ese servicio; nada que hacer\."\);\s*process\.exit\(0\);/g) || []).length;
  assert(nSalidas === 2, "loadCenso: corrida dirigida a un paciente de NCX/Urología termina limpia (exit 0) con aviso");
}
// 7c. El «respaldo» diario de GitHub cuenta solo el censo que el robot revisa: se ejecuta el mismo node -e del workflow.
{
  const { execFileSync } = await import("node:child_process");
  const yml = fs.readFileSync(new URL("../.github/workflows/winlab-scraper.yml", import.meta.url), "utf8");
  const m = /node --input-type=module -e '([^']+)'/.exec(yml);
  assert(!!m && /import \{ esServicioSinRobot \} from "\.\/lib\.js"/.test(m[1]), "workflow respaldo: cuenta el censo con esServicioSinRobot de lib.js");
  assert(/\[ -n "\$\{censo:-\}" \] \|\| censo="\$\(cuenta 'patients\?select=id' \|\| true\)"/.test(yml), "workflow respaldo: si no se puede contar así, usa el censo completo");
  if (m) {
    const run = (input) => { try { return execFileSync(process.execPath, ["--input-type=module", "-e", m[1]], { cwd: new URL(".", import.meta.url), input, encoding: "utf8" }).trim(); } catch (_) { return "ERROR"; } };
    assert(run(JSON.stringify([{ esp: "CG" }, { esp: "NCX" }, { esp: "URO" }, { esp: null }, { esp: "CG/URO" }, { esp: "Urología" }])) === "3", "workflow respaldo: 6 del censo, 3 NCX/URO → cuenta 3");
    assert(run('{"message":"JWT expired"}') === "ERROR" && run("no json") === "ERROR", "workflow respaldo: respuesta rara → falla (y el paso usa el censo completo)");
  }
}
assert(isAllowedEsp("NCX") === true,       "isAllowedEsp: NCX -> true (todos)");

// ── 8. formatDate ─────────────────────────────────────────────────────
{
  const d = new Date(2026, 3, 25); // 25 abril 2026 (mes 0-indexed)
  assert(formatDate(d, "dd/MM/yyyy") === "25/04/2026", "formatDate dd/MM/yyyy");
  assert(formatDate(d, "yyyy-MM-dd") === "2026-04-25", "formatDate ISO");
  assert(formatDate(d, "MM/dd/yyyy") === "04/25/2026", "formatDate US");
}

// ── 9. isMenuTableText ────────────────────────────────────────────────
assert(isMenuTableText("Inicio Reportes Ayuda Cierra") === true,  "menu: Inicio Reportes Ayuda Cierra");
assert(isMenuTableText("Inicio\nReportes\nAyuda\nCierra") === true, "menu: con saltos de linea");
assert(isMenuTableText("INICIO   REPORTES   AYUDA") === true,     "menu: espacios extra");
assert(isMenuTableText("Tabla cualquiera con datos") === false,    "menu: NO en texto de datos");
assert(isMenuTableText("") === false,                              "menu: vacio false");

// ── 10. isFormTableText ───────────────────────────────────────────────
{
  // Texto real del log: contiene varios markers del formulario.
  const formText = "Inicio Reportes Ayuda Cierra Busca Reportes Todas las Unidades organizativas accesibles al usuario Paciente Apellido Nombre Codigo Paciente RFC Reportes Con Resultados Todos Completos Incompletos Reportes Impresos Si No Fecha Reporte De A";
  assert(isFormTableText(formText) === true, "form: dump real del log -> true");
}
assert(isFormTableText("Hb 10.3 g/dL Glucosa 120 mg/dL") === false, "form: tabla de labs reales -> false");
assert(isFormTableText("Busca Reportes") === false,                  "form: solo 1 marker -> false (necesita 2+)");
assert(isFormTableText("Busca Reportes Codigo Paciente") === true,   "form: 2 markers -> true");

// ── 11. isNoResultsText ───────────────────────────────────────────────
assert(isNoResultsText("Ningún Registro Encontrado") === true, "no-results: con tilde");
assert(isNoResultsText("NINGUN REGISTRO ENCONTRADO") === true, "no-results: sin tilde mayusculas");
assert(isNoResultsText("Nessun registro presente") === true,    "no-results: italiano nessun");
assert(isNoResultsText("3 reportes encontrados") === false,     "no-results: tabla con datos -> false");

// ── 12. isIrrelevantTable ─────────────────────────────────────────────
assert(isIrrelevantTable("Inicio Reportes Ayuda") === true,       "irrelevant: menu");
assert(isIrrelevantTable("Busca Reportes Codigo Paciente Fecha Reporte De A") === true, "irrelevant: form");
assert(isIrrelevantTable("Hb 10.3 Glucosa 120 Creatinina 0.8") === false, "irrelevant: tabla de labs reales");

// ── 13. isFormTableText: post-search 'LISTA REPORTES' ─────────────────
{
  // Texto exacto del bug reportado por el usuario en la captura.
  const postSearchText = "LISTA REPORTES TODAS LAS UNIDADES ORGANIZATIVAS ACCESIBLES AL USUARIO";
  assert(isFormTableText(postSearchText) === true, "form: 'LISTA REPORTES TODAS LAS UNIDADES' -> true (post-search header)");
}
assert(isFormTableText("LISTA REPORTES") === false, "form: solo 'LISTA REPORTES' (1 marker) -> false");

// ── 14. isMeaningfulReportRow ─────────────────────────────────────────
// Reporte basura del bug: solo COL_X y markers tecnicos.
assert(isMeaningfulReportRow({
  COL_0: "LISTA REPORTES TODAS LAS UNIDADES ORGANIZATIVAS ACCESIBLES AL USUARIO",
  __hasLink: true,
  __rowIdxInTable: 1,
}) === false, "meaningful: fila basura COL_0+LISTA REPORTES -> false");

assert(isMeaningfulReportRow({
  COL_0: "TODAS LAS UNIDADES ORGANIZATIVAS ACCESIBLES AL USUARIO",
  __rowIdxInTable: 3,
}) === false, "meaningful: solo TODAS LAS UNIDADES -> false");

assert(isMeaningfulReportRow({
  __hasLink: true,
  __rowIdxInTable: 4,
}) === false, "meaningful: solo metadata tecnica -> false");

assert(isMeaningfulReportRow({
  FECHA: "25/04/2026",
  ESTUDIO: "BIOMETRIA HEMATICA",
  ESTADO: "COMPLETO",
  __cells: ["..."],
}) === true, "meaningful: fila con FECHA/ESTUDIO -> true (data real)");

assert(isMeaningfulReportRow({
  COL_0: "BIOMETRIA HEMATICA",
  COL_1: "25/04/2026",
}) === false, "meaningful: solo COL_X (no semantico) -> false");

assert(isMeaningfulReportRow(null) === false, "meaningful: null -> false");
assert(isMeaningfulReportRow({}) === false,    "meaningful: objeto vacio -> false");

// ── 14b. isMeaningfulReportRow: COL_X + __cells (caso real WinLab con headers genericos)
// Cuando WinLab usa headers COL_X pero __cells tiene data real, la fila ES valida.
assert(isMeaningfulReportRow({
  COL_0: "BIOMETRIA HEMATICA",
  COL_1: "25/04/2026",
  COL_2: "COMPLETO",
  __cells: ["BIOMETRIA HEMATICA", "25/04/2026", "COMPLETO"],
  __hasLink: true,
  __rowIdxInTable: 2,
}) === true, "meaningful: COL_X + __cells con data real -> true (fix headers genericos WinLab)");

assert(isMeaningfulReportRow({
  COL_0: "LISTA REPORTES TODAS LAS UNIDADES ORGANIZATIVAS ACCESIBLES AL USUARIO",
  __cells: ["LISTA REPORTES TODAS LAS UNIDADES ORGANIZATIVAS ACCESIBLES AL USUARIO"],
  __hasLink: false,
  __rowIdxInTable: 0,
}) === false, "meaningful: COL_X + __cells con 1 celda basura -> false (no >= 2 celdas reales)");

assert(isMeaningfulReportRow({
  COL_0: "BIOMETRIA HEMATICA",
  COL_1: "25/04/2026",
  __cells: ["BIOMETRIA HEMATICA", "25/04/2026"],
}) === true, "meaningful: exactamente 2 celdas reales en __cells -> true");

// ── 15. extractApellidos ──────────────────────────────────────────────
{
  const a1 = extractApellidos("AGUSTIN JAIME MENDOZA GONZALEZ");
  assert(a1.includes("MENDOZA GONZALEZ"), "apellidos: 2 ultimas palabras");
  assert(a1.includes("MENDOZA"),            "apellidos: solo penultima (paterno)");
}
{
  const a2 = extractApellidos("ALEJANDRO RAMIREZ HERNANDEZ");
  assert(a2.includes("RAMIREZ HERNANDEZ"), "apellidos: nombre simple + 2 apellidos");
  assert(a2.includes("RAMIREZ"),           "apellidos: paterno");
}
{
  const a3 = extractApellidos("MARIA");
  assert(a3.length === 0, "apellidos: una sola palabra -> []");
}
assert(extractApellidos(null).length === 0,  "apellidos: null -> []");
assert(extractApellidos("").length === 0,    "apellidos: vacio -> []");
{
  const a5 = extractApellidos("  Pedro  Romero  Juarez  ");
  assert(a5[0] === "ROMERO JUAREZ", "apellidos: trim + uppercase");
}
// FIX cobertura (24 jun 2026): acentos y partículas líderes.
// FIX jul 2026: la Ñ se PRESERVA (WinLab es Ñ-sensible: MUÑIZ matcheaba con Ñ literal
// pre-24jun; "ZUNIGA" post-strip daba NINGUN REGISTRO). Solo se quitan acentos de vocales.
assert(extractApellidos("JOSE ADRIÁN ARREGUIN RODRÍGUEZ")[0] === "ARREGUIN RODRIGUEZ", "apellidos: sin acentos");
assert(extractApellidos("AARON ZUÑIGA PÁRAMO")[0] === "ZUÑIGA PARAMO", "apellidos: Ñ preservada + acento vocal fuera");
assert(extractApellidos("ELIZABETH GARCÍA MÁRQUEZ")[0] === "GARCIA MARQUEZ", "apellidos: GARCIA MARQUEZ sin acento");
assert(extractApellidos("JUAN DANIEL DEL ANGEL GOMEZ")[0] === "DEL ANGEL GOMEZ", "apellidos: incluye partícula DEL");
assert(extractApellidos("MA GUADALUPE DIAZ DE LEON MARQUEZ")[0] === "DE LEON MARQUEZ", "apellidos: incluye partícula DE");
assert(extractApellidos("JOSE DE JESUS LUNA MELENDEZ")[0] === "LUNA MELENDEZ", "apellidos: 'DE JESUS' (nombre) NO altera apellido");

// ── 16. expVariants ───────────────────────────────────────────────────
{
  const v = expVariants("26-06437");
  assert(v.includes("26-06437"), "expVariants: original con dash");
  assert(v.includes("2606437"),  "expVariants: sin dash");
  assert(v.includes("06437"),    "expVariants: parte despues del ultimo dash");
}
{
  const v = expVariants("12345");
  assert(v.length === 1 && v[0] === "12345", "expVariants: sin dash -> 1 variante");
}
{
  const v = expVariants("25-023804");
  assert(v.includes("25-023804") && v.includes("25023804") && v.includes("023804"),
    "expVariants: 3 variantes con dash");
}
assert(expVariants(null).length === 0, "expVariants: null -> []");
assert(expVariants("").length === 0,   "expVariants: vacio -> []");

// ── 17. stripAccentsKeepEnie (jul 2026) ───────────────────────────────
assert(stripAccentsKeepEnie("RODRÍGUEZ ZUÑIGA") === "RODRIGUEZ ZUÑIGA", "strip: acento fuera, Ñ intacta");
assert(stripAccentsKeepEnie("pérez ñato") === "PEREZ ÑATO", "strip: uppercase + ñ minúscula preservada");
assert(stripAccentsKeepEnie("PIÑON") === "PIÑON", "strip: PIÑON intacto");
assert(stripAccentsKeepEnie("ÑATO") === "ÑATO", "strip: Ñ descompuesta (N+U+0303) se recompone y preserva");
assert(stripAccentsKeepEnie("  ÁÉÍÓÚÜ  ") === "AEIOUU", "strip: todas las vocales acentuadas + trim");
assert(stripAccentsKeepEnie(null) === "", "strip: null -> ''");

// ── 18. buildSearchCandidates (jul 2026) — escalera de búsqueda ───────
{
  // Caso Ñ (TADEO, 3-143): primaria con Ñ, retry con N.
  const c = buildSearchCandidates("TADEO DE JESUS RODRIGUEZ ZUÑIGA");
  assert(c[0].cognome === "RODRIGUEZ ZUÑIGA" && !c[0].nome, "cand: primaria Ñ preservada");
  assert(c.some((x) => x.cognome === "RODRIGUEZ ZUNIGA"), "cand: variante N-por-Ñ presente");
}
{
  // Caso nombre invertido en la hoja (MARQUEZ VALLEJO JUAN JOSE, 3-188).
  const c = buildSearchCandidates("MARQUEZ VALLEJO JUAN JOSE");
  assert(c[0].cognome === "JUAN JOSE", "cand: primaria = últimas 2 (convención)");
  assert(c.some((x) => x.cognome === "MARQUEZ VALLEJO" && x.nome === "JUAN JOSE"),
    "cand: retry invertido apellidos-primero con nome");
}
{
  // Caso apellido extranjero de 3 palabras (PIERROT, 3-150).
  const c = buildSearchCandidates("PIERROT TONY ZAKHIA EL DOVAIHY");
  assert(c[0].cognome === "EL DOVAIHY", "cand: primaria últimas 2");
  assert(c.some((x) => x.cognome === "ZAKHIA EL DOVAIHY"), "cand: retry apellido 3 palabras");
}
{
  // Caso 2 palabras (ARMANDO RIOS): apellido+nombre y su swap.
  const c = buildSearchCandidates("ARMANDO RIOS");
  assert(c[0].cognome === "RIOS" && c[0].nome === "ARMANDO", "cand: 2-palabras apellido+nombre");
  assert(c.some((x) => x.cognome === "ARMANDO" && x.nome === "RIOS"), "cand: 2-palabras swap");
}
{
  // Nombre normal de 4 palabras: la primaria correcta va PRIMERO (sin regresión).
  const c = buildSearchCandidates("AGUSTIN JAIME MENDOZA GONZALEZ");
  assert(c[0].cognome === "MENDOZA GONZALEZ" && !c[0].nome, "cand: normal 4 palabras sin cambio");
}
{
  // Caso real anonimizado (nombre ficticio) RUBEN SOLIS NOVELO: 37 días, sin labs con apellidos exactos → typo en materno.
  // Último recurso: paterno-solo + nombre de pila (el match difuso confirma NOVELO≈NOBELO).
  const c = buildSearchCandidates("RUBEN SOLIS NOVELO");
  assert(c[0].cognome === "SOLIS NOVELO" && !c[0].nome, "cand: primaria apellidos");
  assert(c.some((x) => x.cognome === "SOLIS" && x.nome === "RUBEN"), "cand: retry paterno-solo + nombre");
  // paterno-solo y materno-solo van AL FINAL (último recurso, búsquedas más anchas), en ese orden
  assert(c[c.length - 2].tag === "paterno-solo + nombre" && c[c.length - 1].tag === "materno-solo + nombre" && c[c.length - 1].cognome === "NOVELO" && c[c.length - 1].nome === "RUBEN", "cand: paterno-solo y materno-solo son los últimos");
}
{
  // El match difuso de encabezado reconoce el typo V/B en el materno.
  assert(jaroWinkler("NOVELO", "NOBELO") >= 0.88, "match: NOVELO≈NOBELO Jaro-Winkler ≥0.88");
  assert(patientHeaderMatches("SOLIS NOBELO RUBEN", "RUBEN SOLIS NOVELO") === true,
    "match: header con materno mal escrito aún identifica al objetivo");
  assert(patientHeaderMatches("SOLIS HERNANDEZ PEDRO", "RUBEN SOLIS NOVELO") === false,
    "match: homónimo de apellido distinto NO se confunde (nombre de pila distinto)");
}
{
  // Sin candidatos duplicados.
  const c = buildSearchCandidates("JUAN PEREZ PEREZ");
  const keys = c.map((x) => x.key);
  assert(new Set(keys).size === keys.length, "cand: sin duplicados");
}
assert(buildSearchCandidates("MARIA").length === 0, "cand: 1 palabra -> []");
assert(buildSearchCandidates(null).length === 0, "cand: null -> []");
{
  // Caso cama 3-160 (oct 2026, corrida #441): hoja con APELLIDOS primero y nombre de pila que WinLab
  // guarda distinto ("MA DEL ROSARIO"): el invertido CON nome dio NINGÚN REGISTRO. Además del invertido
  // con nome debe existir el invertido con apellidos SOLOS (sin filtro de nombre), después de aquel.
  const c = buildSearchCandidates("SOTO MEDINA MARIA DEL ROSARIO");
  const iNome = c.findIndex((x) => x.cognome === "SOTO MEDINA" && x.nome === "MARIA DEL ROSARIO");
  const iSolo = c.findIndex((x) => x.cognome === "SOTO MEDINA" && !x.nome);
  assert(iNome >= 0 && iSolo >= 0 && iSolo === iNome + 1, "cand: invertido apellidos-primero con nome y, justo después, invertido apellidos SOLOS");
  assert(c[iSolo].tag === "invertido apellidos solos", "cand: etiqueta 'invertido apellidos solos'");
  assert(c[c.length - 1].tag === "materno-solo + nombre", "cand: paterno/materno-solo siguen siendo los últimos");
  assert(c.length <= 7, "cand: la escalera de 5 palabras cabe en los 7 intentos del scraper");
  // Con Ñ (una variante más) tampoco se pasa de 7, para que materno-solo no quede fuera.
  assert(buildSearchCandidates("PEÑA LOYOLA MARIA DEL ROSARIO").length <= 7, "cand: 5 palabras + Ñ ≤ 7 candidatos");
  // El encabezado real que lista WinLab ("SOTO MEDINA, MA DEL ROSARIO") identifica al objetivo del censo
  // invertido (MA→MARIA, orden libre, DEL ignorado) y un homónimo de apellidos no.
  assert(patientHeaderMatches("SOTO MEDINA MA DEL ROSARIO", "SOTO MEDINA MARIA DEL ROSARIO") === true, "match: encabezado con MA. identifica al censo invertido");
  assert(patientHeaderMatches("SOTO MEDINA ROSARIO", "SOTO MEDINA MARIA DEL ROSARIO") === true, "match: WinLab con un solo nombre de pila (3 tokens ⊆ censo) identifica");
  assert(patientHeaderMatches("SOTO MEDINA MARIA JOSE", "SOTO MEDINA MARIA DEL ROSARIO") === false, "match: otro nombre de pila (JOSE) sigue siendo otra persona");
  // Nombre con abreviatura al inicio: el orden es evidente y NO se agrega el invertido solos.
  assert(!buildSearchCandidates("MA GUADALUPE RIOS PEREZ").some((x) => x.tag === "invertido apellidos solos"), "cand: con nombre abreviado al inicio no hay invertido solos");
  // Nombre normal de 4 palabras: el invertido solos existe pero va DESPUÉS de la primaria (no cambia el orden útil).
  const n = buildSearchCandidates("AGUSTIN JAIME MENDOZA GONZALEZ");
  assert(n[0].cognome === "MENDOZA GONZALEZ" && n.findIndex((x) => x.tag === "invertido apellidos solos") > 0, "cand: 4 palabras normales: primaria primero, invertido solos después");
}
{
  // Menú/formulario de WinLab en italiano con las palabras pegadas (blobs del 11-12 oct 2026).
  for (const s of ["ELENCOREFERTI", "ELENCO REFERTI", "CERCAREFERTI", "TUTTE ENTITA UTENTE", "TUTTE LE UNITÀ", "HOME REFERTI HELP CHIUDI", "HELP"])
    assert(isGarbageCell(s) === true, `garbage IT: "${s}" es menú/formulario`);
  for (const s of ["REFERTO EMOCROMO", "UNITA DI TERAPIA INTENSIVA", "HOMERO LOPEZ", "TUTTI I RISULTATI"])
    assert(isGarbageCell(s) === false, `garbage IT: "${s}" NO es basura`);
  assert(isMeaningfulReportRow({ __cells: ["HOME REFERTI HELP CHIUDI"], __hasLink: true }) === false, "fila de menú IT de una celda con enlace no es reporte");
  assert(isMeaningfulReportRow({ __cells: Array(16).fill("ELENCOREFERTI TUTTE ENTITA UTENTE"), __hasLink: true }) === false, "fila de formulario IT repetida en 16 celdas no es reporte");
}

// ── Guarda de edad en el targeting (oct 2026) ─────────────────────────
{
  const TODAY = new Date(2026, 9, 9); // 9 oct 2026 (mes 0-based)
  // Fila-encabezado real de WinLab: ["", "", codigo(vacío), APELLIDOS, NOMBRE, SEXO, FECHA DE NAC.]
  const hdr = (ap, no, sexo, fnac) => ({ __cells: ["", "", "", ap, no, sexo, fnac], __hasLink: false });
  const rep = (id) => ({ __cells: ["", id, "08/10/2026 06:16", "08/10/2026 06:34", "08/10/2026 12:56", ""], __hasLink: true });

  assert(extractHeaderBirthDate(hdr("PEREZ LOPEZ", "JUAN", "MASCULINO", "01/01/1946").__cells) === "01/01/1946",
    "fnac: se extrae de la celda siguiente a SEXO");
  assert(extractHeaderBirthDate(rep("1").__cells) === "", "fnac: fila de reporte (sin SEXO) -> ''");
  assert(ageFromBirthDate("10/05/1973", TODAY) === 53, "edad: 10/05/1973 -> 53 el 9 oct 2026");
  assert(ageFromBirthDate("15/12/2010", TODAY) === 15, "edad: cumpleaños pendiente resta 1");
  assert(ageFromBirthDate("09/10/2010", TODAY) === 16, "edad: cumple hoy -> 16");
  assert(ageFromBirthDate("garbage", TODAY) === null && ageFromBirthDate("", TODAY) === null, "edad: inválida -> null");
  assert(parseCensusAge("52") === 52 && parseCensusAge("52a") === 52 && parseCensusAge("52 años") === 52,
    "censo edad: '52' / '52a' / '52 años' -> 52");
  assert(parseCensusAge("3m") === null && parseCensusAge("20 dias") === null && parseCensusAge("") === null && parseCensusAge(null) === null,
    "censo edad: meses/días/vacío -> null (guarda no aplica)");

  // Caso real corrida #386 (cama 2-024): homónimo de nombre COMPLETO, 16 años, listado
  // ANTES del paciente real (80). Sin guarda, el bloque del joven se drilleaba.
  const paciente = { nombre: "JUAN PEREZ LOPEZ", edad: "80" };
  const rows = [
    hdr("PEREZ LOPEZ", "JUAN", "MASCULINO", "01/01/2010"), rep("1"), rep("2"),   // idx 0..2 → 16 años
    hdr("PEREZ LOPEZ", "JUAN", "MASCULINO", "01/01/1946"), rep("3"), rep("4"),   // idx 3..5 → 80 años
    hdr("PEREZ HERNANDEZ", "PEDRO", "MASCULINO", "01/01/1946"), rep("5"),         // idx 6..7 → otro nombre
  ];
  const sel = selectTargetRows(rows, paciente, { ageTolerance: 2, today: TODAY });
  assert(deepEq(sel.targetIdxs, [4, 5]), "target: solo el bloque con edad compatible (80)");
  assert(sel.ageRejected.length === 1 && sel.ageRejected[0].headerAge === 16 && sel.ageRejected[0].censusAge === 80,
    "target: el homónimo de 16 años queda registrado como rechazado por edad");
  assert(deepEq(sel.linkIdxs, [1, 2, 4, 5, 7]), "target: linkIdxs lista todos los enlaces (diagnóstico)");

  // Tolerancia: censo 75 vs WinLab 74 (cumpleaños reciente / edad del censo sin actualizar) sí pasa.
  const sel2 = selectTargetRows([hdr("PEREZ LOPEZ", "JUAN", "MASCULINO", "01/01/1952"), rep("1")], { nombre: "JUAN PEREZ LOPEZ", edad: "75" }, { today: TODAY });
  assert(deepEq(sel2.targetIdxs, [1]) && sel2.ageRejected.length === 0, "target: diferencia de 1 año dentro de la tolerancia");

  // Sin edad en el censo → la guarda no aplica (comportamiento previo: solo nombre).
  const sel3 = selectTargetRows(rows, { nombre: "JUAN PEREZ LOPEZ", edad: "" }, { today: TODAY });
  assert(deepEq(sel3.targetIdxs, [1, 2, 4, 5]) && sel3.censusAge === null, "target: sin edad en censo -> ambos bloques homónimos (legacy)");

  // Único registro con ese nombre y edad que no cuadra (27 oct 2026): se acepta (el nombre manda, #434) pero se avisa.
  const selEdad = selectTargetRows([hdr("PEREZ LOPEZ", "JUAN", "MASCULINO", "01/01/1965"), rep("1")], { nombre: "JUAN PEREZ LOPEZ", edad: "39" }, { ageTolerance: 2, today: TODAY });
  assert(deepEq(selEdad.targetIdxs, [1]) && selEdad.edadNoCuadra.length === 1 && selEdad.edadNoCuadra[0].headerAge === 61 && selEdad.edadNoCuadra[0].censusAge === 39,
    "target: único registro con edad que no cuadra → se aceptan sus labs y queda el aviso (WinLab 61 · censo 39)");
  assert(sel2.edadNoCuadra.length === 0 && sel.edadNoCuadra.length === 0, "target: con edad compatible (o el homónimo descartado) no hay aviso de edad");

  // Encabezado sin fecha de nacimiento (6 celdas) → no se puede verificar → se mantiene el match por nombre.
  const sel4 = selectTargetRows([{ __cells: ["", "", "", "PEREZ LOPEZ", "JUAN", "MASCULINO"], __hasLink: false }, rep("1")], paciente, { today: TODAY });
  assert(deepEq(sel4.targetIdxs, [1]), "target: encabezado sin fnac -> match por nombre se mantiene");

  // Nombre distinto nunca entra, con o sin edad compatible.
  const sel5 = selectTargetRows([hdr("PEREZ HERNANDEZ", "PEDRO", "MASCULINO", "01/01/1946"), rep("1")], paciente, { today: TODAY });
  assert(deepEq(sel5.targetIdxs, []) && sel5.ageRejected.length === 0, "target: nombre distinto no es objetivo (sin pasar por guarda de edad)");
}

// ── WinLab en italiano (11 oct 2026: la interfaz cambió de idioma y dos corridas dieron 0/48) ──
{
  const TODAY = new Date("2026-10-11T12:00:00Z");
  const hdrIt = (ap, nom, sexo, fnac) => ({ __cells: ["", "", "", ap, nom, sexo, fnac], __hasLink: false });
  const repIt = (id) => ({ __cells: ["", "", id, "11/10/2026 07:15", "11/10/2026 10:31", "CHIRURGIA GENERALE"], __hasLink: true });
  const paciente = { nombre: "MARIA ELISA HERNANDEZ", edad: "49" };
  const sel = selectTargetRows([hdrIt("HERNANDEZ", "MA ELISA", "Femminile", "12/06/1977"), repIt("1"), hdrIt("HERNANDEZ", "PEDRO", "Maschile", "01/01/1950"), repIt("2")], paciente, { today: TODAY });
  assert(deepEq(sel.targetIdxs, [1]), "IT: encabezado con Femminile/Maschile se reconoce (targeting igual que en español)");
  const selF = selectTargetRows([hdrIt("HERNANDEZ", "MA ELISA", "F", "12/06/1977"), repIt("1")], paciente, { today: TODAY });
  assert(deepEq(selF.targetIdxs, [1]), "IT: sexo abreviado F/M también se reconoce");
  const selX = selectTargetRows([hdrIt("HERNANDEZ", "MA ELISA", "Weiblich", "12/06/1977"), repIt("1")], paciente, { today: TODAY });
  assert(deepEq(selX.targetIdxs, [1]), "idioma desconocido: la fila-encabezado se reconoce por su forma (nombre, nombre, sexo corto, fecha de nacimiento)");
  assert(extractHeaderBirthDate(["", "", "", "HERNANDEZ", "MA ELISA", "Femminile", "12/06/1977"]) === "12/06/1977", "IT: fecha de nacimiento tras la celda de sexo");
  assert(extractHeaderName(repIt("1").__cells) === "", "IT: una fila de reporte (barcode + fechas-hora) nunca se toma por encabezado");
  assert(isMenuTableText("Home\nReferti\nAiuto\nChiudi") === true, "IT: menú superior Home Referti Aiuto");
  assert(isFormTableText("Cerca Referti Tutte le Unità organizzative Paziente Cognome Nome Codice Paziente Data Referto da a") === true, "IT: formulario de búsqueda");
  assert(isMeaningfulReportRow({ __cells: ["ELENCO REFERTI", "HOME", "REFERTI"], COL_0: "x" }) === false, "IT: fila de menú/formulario no es un reporte");
}

// ── Fecha en zona León y fusión de valores entre corridas (oct 2026) ───
{
  const at = new Date("2026-10-10T02:30:00Z"); // 20:30 del 9 de octubre en León
  assert(todayISO("America/Mexico_City", at) === "2026-10-09", "todayISO: 02:30Z es 9 oct en León (no 10 oct)");
  assert(todayISO("UTC", at) === "2026-10-10", "todayISO: en UTC sí sería 10 oct (comportamiento viejo del runner)");
  assert(/^\d{4}-\d{2}-\d{2}$/.test(todayISO("Zona/Invalida", at)), "todayISO: zona inválida → fallback con formato ISO");

  const rep = (code, valores, target) => ({
    __cells: ["", "", code, "08/10/2026 06:16", "08/10/2026 06:34", ""], __hasLink: true,
    ...(target ? { __target: true } : {}), ...(valores ? { valores } : {}),
  });
  const prevRows = [{ exp: "X", data: { reportes: [
    rep("A1", [{ estudio: "GLUCOSA", valor: "90" }], true), // objetivo con valores → reutilizable
    rep("B2", [{ estudio: "HB", valor: "13" }], false),     // homónimo con valores → NO reutilizable
    rep("C3", null, true),                                   // objetivo sin valores → nada que reutilizar
  ] } }];
  const parsed = indexParsedReportes(prevRows);
  assert(parsed.size === 1 && parsed.has(reportKey(rep("A1"))), "indexParsed: solo refertos __target con valores");
  assert(reportKey(rep("A1")) === reportKey(rep("A1", null, true)), "reportKey: depende solo de __cells (no de flags)");

  const nuevos = [rep("A1", null, true), rep("B2", null, true), rep("D4", [{ estudio: "K", valor: "4" }], true), rep("A1", null, false)];
  const m = mergeReportesPreservingValores(nuevos, parsed);
  assert(m.reused === 1, "merge: reutiliza exactamente 1 (A1 objetivo sin valores)");
  assert(nuevos[0].valores && nuevos[0].valores[0].estudio === "GLUCOSA" && nuevos[0].valores_src === "prev", "merge: A1 recibe valores previos marcados src=prev");
  assert(!nuevos[1].valores, "merge: B2 (valores previos de un homónimo) no recibe nada");
  assert(nuevos[2].valores[0].valor === "4" && !nuevos[2].valores_src, "merge: valores propios de esta corrida se respetan");
  assert(!nuevos[3].valores, "merge: una fila no-objetivo nunca recibe valores");
  assert(mergeReportesPreservingValores(nuevos, new Map()).reused === 0, "merge: mapa vacío → 0 reutilizados");
  assert(indexParsedReportes([]).size === 0 && indexParsedReportes(null).size === 0, "indexParsed: entradas vacías → mapa vacío");
}

// ── P1 (oct 2026): variante de género A/O, abreviaturas de nombre, candidatos con puntos ──
{
  assert(patientHeaderMatches("GARCIA LOPEZ ANTONIO", "ANTONIO GARCIA LOPEZ") === true, "match: mismo nombre completo → true");
  assert(patientHeaderMatches("GARCIA LOPEZ ANTONIA", "ANTONIO GARCIA LOPEZ") === false, "match: ANTONIO vs ANTONIA (otro sexo) → false");
  assert(patientHeaderMatches("HERNANDEZ RUIZ MARIO", "MARIA HERNANDEZ RUIZ") === false, "match: MARIO vs MARIA → false");
  assert(patientHeaderMatches("HERNANDEZ RUIZ FRANCISCA", "FRANCISCO HERNANDEZ RUIZ") === false, "match: FRANCISCO vs FRANCISCA → false");
  assert(patientHeaderMatches("RAMIREZ SOTO ESEQUIEL", "EZEQUIEL RAMIREZ SOTO") === true, "match: typo ESEQUIEL≈EZEQUIEL sigue tolerado (no es variante A/O)");
  assert(patientHeaderMatches("PEREZ LUNA ROSARIO", "ROSARIO PEREZ LUNA") === true, "match: ROSARIO exacto → true");

  assert(deepEq(normNameTokens("FCO. JAVIER PEREZ"), ["FRANCISCO", "JAVIER", "PEREZ"]), "normNameTokens: FCO. → FRANCISCO");
  assert(deepEq(normNameTokens("FCA. ELENA"), ["FRANCISCA", "ELENA"]), "normNameTokens: FCA. → FRANCISCA");
  assert(expandNomeAbbrev("MA. DEL CARMEN") === "MARIA DEL CARMEN", "expandNomeAbbrev: MA. → MARIA");
  assert(expandNomeAbbrev("J. GPE") === "JOSE GUADALUPE", "expandNomeAbbrev: J. GPE → JOSE GUADALUPE");
  assert(expandNomeAbbrev("") === "" && expandNomeAbbrev(null) === "", "expandNomeAbbrev: vacío/null → ''");

  const c = buildSearchCandidates("FCO. JAVIER PEREZ LOPEZ");
  assert(c.length > 0 && c[0].cognome === "PEREZ LOPEZ" && c[0].nome === "FRANCISCO JAVIER", "cand FCO.: primer candidato = apellidos + nombre expandido FRANCISCO JAVIER");
  assert(c.some((x) => x.cognome === "PEREZ LOPEZ" && x.nome === null), "cand FCO.: segundo candidato = apellidos estándar sin nome");
  assert(c.some((x) => x.cognome === "PEREZ" && x.nome === "FRANCISCO JAVIER"), "cand FCO.: paterno-solo + nombre expandido");
  assert(!c.some((x) => !x.sibling && (/\bFCO\b|\./.test(x.cognome) || /\bFCO\b|\./.test(x.nome || ""))), "cand FCO.: ningún candidato principal lleva la abreviatura ni puntos");
  assert(c.some((x) => x.sibling && x.cognome === "PEREZ LOPEZ" && x.nome === "FCO JAVIER") && c.findIndex((x) => x.sibling) === 1, "cand FCO.: variante literal 'FCO JAVIER' como sibling justo después de la expandida (otro registro en WinLab)");
  const c3 = buildSearchCandidates("MA. ELISA HERNANDEZ");
  assert(c3[0].cognome === "HERNANDEZ" && c3[0].nome === "MARIA ELISA" && c3[1].sibling && c3[1].nome === "MA ELISA", "cand MA. ELISA: expandida y luego literal como sibling");
  assert(!c.some((x) => x.cognome === "FCO JAVIER" || x.cognome === "FRANCISCO JAVIER"), "cand FCO.: no se genera el 'invertido' con el nombre como apellido");
  const c2 = buildSearchCandidates("MA. GUADALUPE RIOS");
  assert(c2[0].cognome === "RIOS" && c2[0].nome === "MARIA GUADALUPE", "cand MA.: RIOS + nombre MARIA GUADALUPE");
  assert(c2.some((x) => x.cognome === "RIOS" && x.nome === null), "cand MA.: fallback apellido a secas");
  assert(!c2.some((x) => x.cognome === "GUADALUPE RIOS"), "cand MA.: GUADALUPE ya no se toma como apellido");
}

// ── Alias "nombre en WinLab", materno-solo + nombre y corrida dirigida (oct 2026) ──
{
  // Caso real cama 3-181 (corrida #419): paterno con letras invertidas en el censo.
  const c = buildSearchCandidates("ADRIAN HERNADNEZ CASTRO");
  assert(c.some((x) => x.cognome === "CASTRO" && x.nome === "ADRIAN" && x.tag === "materno-solo + nombre"), "cand 3-181: materno-solo + nombre (CASTRO + ADRIAN) tolera el error de dedo en el paterno");
  const iPat = c.findIndex((x) => x.tag === "paterno-solo + nombre"), iMat = c.findIndex((x) => x.tag === "materno-solo + nombre");
  assert(iPat >= 0 && iMat === iPat + 1 && iMat === c.length - 1, "cand: materno-solo va justo después del paterno-solo y es el último recurso");
  assert(jaroWinkler("HERNADNEZ", "HERNANDEZ") >= 0.88 && patientHeaderMatches("HERNANDEZ CASTRO ADRIAN", "ADRIAN HERNADNEZ CASTRO"), "match difuso: HERNADNEZ≈HERNANDEZ (letras invertidas) identifica al objetivo en el encabezado");
  const c4 = buildSearchCandidates("MARIA GARCIA DE LA TORRE");
  assert(c4.some((x) => x.cognome === "DE LA TORRE" && x.nome === "MARIA"), "cand: materno con partícula (DE LA TORRE) + nombre");
  const same = buildSearchCandidates("JUAN PEREZ PEREZ");
  assert(same.filter((x) => x.cognome === "PEREZ" && x.nome === "JUAN").length === 1, "cand: paterno = materno no duplica el candidato");
  // Alias con coma: APELLIDOS, NOMBRE (como lo lista WinLab) → primero, con respaldos; luego el censo.
  const ca = buildSearchCandidatesWithAlias("ADRIAN HERNADNEZ CASTRO", "HERNANDEZ CASTRO, ADRIAN");
  assert(ca[0].alias === true && ca[0].cognome === "HERNANDEZ CASTRO" && ca[0].nome === "ADRIAN", "alias con coma: primer candidato = apellidos de WinLab + nombre");
  assert(ca[1].alias === true && ca[1].cognome === "HERNANDEZ CASTRO" && ca[1].nome === null, "alias: segundo = apellidos solos");
  assert(ca.some((x) => x.alias && x.cognome === "HERNANDEZ" && x.nome === "ADRIAN") && ca.some((x) => x.alias && x.cognome === "CASTRO" && x.nome === "ADRIAN"), "alias: también paterno + nombre y materno + nombre");
  assert(ca.some((x) => !x.alias && x.cognome === "HERNADNEZ CASTRO"), "alias: después siguen los candidatos del censo");
  assert(buildSearchCandidatesWithAlias("ADRIAN HERNADNEZ CASTRO", "MA. DEL CARMEN RIOS, MA. ELENA")[0].nome === "MARIA ELENA", "alias: abreviaturas del nombre expandidas");
  const cb = buildSearchCandidatesWithAlias("ADRIAN HERNADNEZ CASTRO", "ADRIAN HERNANDEZ CASTRO");
  assert(cb[0].alias === true && cb[0].cognome === "HERNANDEZ CASTRO" && cb[0].nome === null, "alias sin coma: se lee como en el censo (NOMBRE APELLIDOS)");
  assert(deepEq(buildSearchCandidatesWithAlias("ADRIAN HERNADNEZ CASTRO", "  "), buildSearchCandidates("ADRIAN HERNADNEZ CASTRO")), "sin alias: mismos candidatos de siempre");
  // selectTargetRows: el alias identifica al objetivo; seenNames en formato APELLIDOS, NOMBRE; edad sigue mandando.
  const rowsW = [
    { __cells: ["", "", "", "HERNANDEZ CASTRO", "ADRIAN", "Masculino", "03/01/1990"], __hasLink: false },
    { __cells: ["", "", "2610141380", "14/10/2026 09:07", "14/10/2026 10:51", "CIRUGIA"], __hasLink: true },
    { __cells: ["", "", "", "HERNANDEZ CASTRO", "ADRIAN", "Masculino", "15/07/1960"], __hasLink: false },   // homónimo real: otra fecha de nacimiento
    { __cells: ["", "", "2610141381", "14/10/2026 09:07", "14/10/2026 10:51", "CIRUGIA"], __hasLink: true },
  ];
  const hoy = new Date("2026-10-14T12:00:00");
  const selA = selectTargetRows(rowsW, { nombre: "JUAN LOPEZ LOPEZ", alias: "HERNANDEZ CASTRO, ADRIAN", edad: "36" }, { today: hoy });
  assert(deepEq(selA.targetIdxs, [1]) && selA.matchedHeader === "HERNANDEZ CASTRO ADRIAN", "selectTargetRows: el alias identifica al objetivo aunque el censo diga otro nombre; matchedHeader");
  assert(deepEq(selA.seenNames, ["HERNANDEZ CASTRO, ADRIAN"]), "selectTargetRows: seenNames como APELLIDOS, NOMBRE sin repetir (sugerencias para la app)");
  const selB = selectTargetRows(rowsW, { nombre: "ADRIAN HERNADNEZ CASTRO", edad: "36" }, { today: hoy });
  assert(deepEq(selB.targetIdxs, [1]) && selB.ageRejected.length === 1, "selectTargetRows: sin alias, HERNADNEZ≈HERNANDEZ elige al de 36 años y descarta al homónimo de nombre completo de 66 por edad");
  const selC = selectTargetRows(rowsW, { nombre: "JUAN LOPEZ LOPEZ", edad: "36" }, { today: hoy });
  assert(deepEq(selC.targetIdxs, []) && selC.matchedHeader === "" && selC.seenNames.length === 1, "selectTargetRows: sin match no hay objetivo pero sí nombres vistos");
  assert(normExp(" 26-00001 ") === "2600001" && normExp("2600001") === "2600001" && normExp(null) === "", "normExp: con guion, sin guion y vacío");
}

// ── Rescate por año de nacimiento mal capturado (15 oct 2026, cama 3-163) ─────────────────────
// El mismo paciente tenía en WinLab tres registros con el mismo nombre: 05/03/2006, 05/03/1968 y
// 05/03/2006 (censo 58 años). La guarda de edad descartaba los dos "de 20 años" y los labs de
// hospitalización (13-14 oct) nunca se drilleaban: la app solo mostraba los de urgencias del 12.
{
  const TODAY = new Date("2026-10-15T12:00:00");
  const hdr = (ap, no, fnac) => ({ __cells: ["", "", "", ap, no, "MASCULINO", fnac], __hasLink: false });
  const rep = (id) => ({ __cells: ["", "", id, "13/10/2026 06:19", "13/10/2026 09:31", "CIRUGIA GENERAL"], __hasLink: true });
  const paciente = { nombre: "JUAN PEREZ LOPEZ", edad: "58" };
  const rows = [
    hdr("PEREZ LOPEZ", "JUAN", "05/03/2006"), rep("1"), rep("2"),   // 20 años: año mal capturado
    hdr("PEREZ LOPEZ", "JUAN", "05/03/1968"), rep("3"),             // 58: el que pasa la guarda
    hdr("PEREZ LOPEZ", "JUAN", "05/03/2006"), rep("4"), rep("5"), rep("6"),
  ];
  const sel = selectTargetRows(rows, paciente, { ageTolerance: 2, today: TODAY });
  assert(deepEq(sel.targetIdxs, [1, 2, 4, 6, 7, 8]), "mismo paciente: los 3 bloques del mismo nombre y mismo día/mes de nacimiento (año mal escrito) son del paciente");
  assert(sel.ageRejected.length === 0, "mismo paciente: la edad no descarta ningún bloque");
  assert(sel.matchedHeader === "PEREZ LOPEZ JUAN", "matchedHeader sigue siendo el nombre del encabezado");
  // UN SOLO registro con el nombre exacto: aunque la edad no cuadre, NO se tira el único match (#434: 3-168).
  const selN = selectTargetRows([hdr("PEREZ LOPEZ", "JUAN", "05/03/2006"), rep("1")], paciente, { today: TODAY });
  assert(deepEq(selN.targetIdxs, [1]) && selN.ageRejected.length === 0, "un solo registro con el nombre: se acepta aunque la edad (20) no cuadre con el censo (58)");
  // DOS personas DISTINTAS con el mismo nombre completo (homónimos reales) → la edad elige (#386).
  const selH = selectTargetRows([hdr("PEREZ LOPEZ", "JUAN", "19/06/2004"), rep("1"), hdr("PEREZ LOPEZ", "JUAN", "05/03/1968"), rep("2")], paciente, { today: TODAY });
  assert(deepEq(selH.targetIdxs, [3]) && selH.ageRejected.length === 1, "homónimo real (otro día/mes de nacimiento): la edad descarta al que no es");
  // 01/01 es comodín: dos registros 01/01 de años distintos son posibles homónimos → la edad decide.
  const selP = selectTargetRows([hdr("PEREZ LOPEZ", "JUAN", "01/01/2006"), rep("1"), hdr("PEREZ LOPEZ", "JUAN", "01/01/1968"), rep("2")], paciente, { today: TODAY });
  assert(deepEq(selP.targetIdxs, [3]) && selP.ageRejected.length === 1, "01/01 (fecha desconocida) no une a dos registros → homónimos, la edad decide");
  // El homónimo que NO coincide por nombre completo no es competidor: el único que sí coincide se acepta
  // aunque su edad no cuadre (#434: 3-181, "MUÑOZ GUTIERREZ MA GUILLERMINA" vs "… PAOLA ISABEL").
  const selU = selectTargetRows([hdr("MUNOZ GUTIERREZ", "MA GUILLERMINA", "05/03/2006"), rep("1"), hdr("MUNOZ GUTIERREZ", "PAOLA ISABEL", "05/03/1990"), rep("2")], { nombre: "MARIA GUILLERMINA MUÑOZ GUTIERREZ", edad: "58" }, { today: TODAY });
  assert(deepEq(selU.targetIdxs, [1]) && selU.ageRejected.length === 0, "solo un nombre coincide (el otro es otra persona): se acepta aunque la edad no cuadre");
  // Nombre escrito distinto (JUAN CARLOS vs JUAN) → son posibles personas distintas → la edad decide.
  const selL = selectTargetRows([hdr("PEREZ LOPEZ", "JUAN CARLOS", "05/03/2006"), rep("1"), hdr("PEREZ LOPEZ", "JUAN", "05/03/1968"), rep("2")], paciente, { today: TODAY });
  assert(deepEq(selL.targetIdxs, [3]) && selL.ageRejected.length === 1, "nombre escrito distinto (JUAN CARLOS) → la edad decide, se queda el de 58");
  assert(sameBirthdayOtherYear("05/03/2006", "05/03/1968") === true && sameBirthdayOtherYear("05/03/2006", "05/03/2006") === false && sameBirthdayOtherYear("01/01/2006", "01/01/1968") === false && sameBirthdayOtherYear("x", "05/03/1968") === false,
    "sameBirthdayOtherYear: mismo día/mes y otro año; misma fecha, 01/01 o basura → false");
  assert(possiblySameWinlabPerson({ label: "PEREZ LOPEZ, JUAN", fnac: "05/03/2006" }, { label: "PEREZ LOPEZ, JUAN", fnac: "05/03/1968" }) === true
    && possiblySameWinlabPerson({ label: "PEREZ LOPEZ, JUAN", fnac: "05/03/2006" }, { label: "PEREZ LOPEZ, JUAN CARLOS", fnac: "05/03/1968" }) === false
    && possiblySameWinlabPerson({ label: "A, B", fnac: "19/06/2004" }, { label: "A, B", fnac: "05/03/1968" }) === false
    && possiblySameWinlabPerson({ label: "A, B", fnac: "" }, { label: "A, B", fnac: "05/03/1968" }) === true,
    "possiblySameWinlabPerson: mismo nombre + año distinto = sí; nombre distinto = no; día/mes distinto = no; sin fecha = sí");
  // Sin edad en el censo no interviene (todos por nombre, como antes).
  const selS = selectTargetRows(rows, { nombre: "JUAN PEREZ LOPEZ", edad: "" }, { today: TODAY });
  assert(deepEq(selS.targetIdxs, [1, 2, 4, 6, 7, 8]), "sin edad en el censo: todos los bloques del nombre (como antes)");
}

// ── Cotejo simétrico: censo con TRES nombres de pila y WinLab con dos (16 oct 2026, cama 3-162) ──
// El censo trae tres nombres de pila (p.ej. "JUAN PABLO ANDRES SOTO MEDINA") y WinLab lista solo dos
// ("SOTO MEDINA, JUAN PABLO"): el tercer nombre no está en el encabezado y el paciente caía en
// "homónimos" sin labs (solo funcionaba con alias puesto a mano). Nombres inventados.
{
  assert(patientHeaderMatches("SOTO MEDINA JUAN PABLO", "JUAN PABLO ANDRES SOTO MEDINA") === true,
    "match 3 nombres: encabezado con 2 nombres ⊆ censo con 3 → true");
  assert(patientHeaderMatches("SOTO MEDINA, JUAN PABLO", "JUAN PABLO ANDRES SOTO MEDINA") === true,
    "match 3 nombres: también en formato APELLIDOS, NOMBRE (coma) → true");
  assert(patientHeaderMatches("GARCIA RUIZ ANA", "ANA MARIA GARCIA RUIZ") === true,
    "match 3 nombres: GARCIA RUIZ ANA ⊆ ANA MARIA GARCIA RUIZ → true");
  assert(patientHeaderMatches("PEREZ LOPEZ JUAN", "PEDRO PEREZ LOPEZ") === false,
    "match 3 nombres: nombre de pila distinto (JUAN vs PEDRO) sigue siendo otra persona → false");
  assert(patientHeaderMatches("SOTO MEDINA PEDRO", "JUAN PABLO ANDRES SOTO MEDINA") === false,
    "match 3 nombres: mismos apellidos pero otro nombre de pila → false");
  assert(patientHeaderMatches("LOPEZ JUAN", "JUAN CARLOS LOPEZ RUIZ") === false,
    "match 3 nombres: encabezado de solo 2 tokens NO usa la regla nueva (le falta un apellido) → false");
  assert(patientHeaderMatches("LOPEZ JUAN", "JUAN LOPEZ") === true,
    "match 3 nombres: la regla original (censo ⊆ encabezado) sigue intacta con 2 tokens");
  // La precisión por token no cambia con la regla nueva.
  assert(patientHeaderMatches("GARCIA RUIZ ANTONIA", "ANTONIO MANUEL GARCIA RUIZ") === false,
    "match 3 nombres: variante de género ANTONIA/ANTONIO tampoco pasa por la regla nueva → false");
  assert(patientHeaderMatches("RAMIREZ SOTO ESEQUIEL", "EZEQUIEL JOSE RAMIREZ SOTO") === true,
    "match 3 nombres: typo ESEQUIEL≈EZEQUIEL (Jaro-Winkler, tokens ≥5) tolerado también en la regla nueva");
  assert(patientHeaderMatches("GARCIA LOPEZ ANTONIA", "ANTONIO GARCIA LOPEZ") === false
    && patientHeaderMatches("HERNANDEZ RUIZ MARIO", "MARIA HERNANDEZ RUIZ") === false
    && patientHeaderMatches("SOLIS NOBELO RUBEN", "RUBEN SOLIS NOVELO") === true
    && patientHeaderMatches("SOLIS HERNANDEZ PEDRO", "RUBEN SOLIS NOVELO") === false,
    "match 3 nombres: los casos previos de género/typo/homónimo no cambian");
  assert(patientHeaderMatches("", "JUAN PEREZ") === false && patientHeaderMatches("PEREZ JUAN", "") === false,
    "match 3 nombres: vacío → false");

  // De punta a punta: encabezado de WinLab con 2 nombres, censo con 3 → ahora sí hay objetivo.
  const TODAY = new Date("2026-10-16T12:00:00");
  const rows = [
    { __cells: ["", "", "", "SOTO MEDINA", "JUAN PABLO", "Masculino", "12/05/1960"], __hasLink: false },
    { __cells: ["", "", "2610151234", "15/10/2026 06:20", "15/10/2026 09:02", "CIRUGIA GENERAL"], __hasLink: true },
    { __cells: ["", "", "2610161235", "16/10/2026 06:11", "16/10/2026 08:40", "CIRUGIA GENERAL"], __hasLink: true },
    { __cells: ["", "", "", "SOTO MEDINA", "PEDRO", "Masculino", "01/01/1980"], __hasLink: false },      // otro paciente
    { __cells: ["", "", "2610161236", "16/10/2026 07:00", "16/10/2026 09:30", "URGENCIAS"], __hasLink: true },
  ];
  const sel = selectTargetRows(rows, { nombre: "JUAN PABLO ANDRES SOTO MEDINA", edad: "66" }, { today: TODAY });
  assert(deepEq(sel.targetIdxs, [1, 2]) && sel.matchedHeader === "SOTO MEDINA JUAN PABLO",
    "selectTargetRows 3 nombres: el bloque con 2 nombres es el objetivo sin alias; el otro apellido-homónimo no");
  assert(deepEq(sel.seenNames, ["SOTO MEDINA, JUAN PABLO", "SOTO MEDINA, PEDRO"]), "selectTargetRows 3 nombres: seenNames lista ambos encabezados");
  assert(sel.ageRejected.length === 0, "selectTargetRows 3 nombres: la edad del único match (66) cuadra, nada rechazado");
}

// ── Cautela con la coincidencia PARCIAL (revisión 16 oct 2026) ───────────────────────────────
// "SOTO MEDINA, JUAN PABLO" ⊆ "JUAN PABLO ANDRES SOTO MEDINA" también puede ser OTRA persona. Por eso la
// coincidencia parcial (regla b) NO goza de la excepción de registro único (#434: si la edad no cuadra se
// descarta aunque sea el único bloque) y NO compite con un bloque que coincide por nombre completo.
{
  assert(patientHeaderMatchKind("SOTO MEDINA JUAN PABLO ANDRES", "JUAN PABLO ANDRES SOTO MEDINA") === "full", "matchKind: nombre completo → full");
  assert(patientHeaderMatchKind("SOTO MEDINA JUAN PABLO", "JUAN PABLO ANDRES SOTO MEDINA") === "partial", "matchKind: encabezado ⊆ censo (le falta un nombre) → partial");
  assert(patientHeaderMatchKind("SOTO MEDINA PEDRO", "JUAN PABLO ANDRES SOTO MEDINA") === "" && patientHeaderMatchKind("", "JUAN PEREZ") === "", "matchKind: otra persona / vacío → ''");
  assert(patientHeaderMatchKind("LOPEZ JUAN", "JUAN LOPEZ RUIZ") === "", "matchKind: encabezado de 2 tokens no usa la regla parcial");
  assert(patientHeaderMatchKind("HERNANDEZ CASTRO ADRIAN", "ADRIAN HERNADNEZ CASTRO") === "full", "matchKind: difuso (letras invertidas) sigue siendo full");
  assert([["SOTO MEDINA JUAN PABLO", "JUAN PABLO ANDRES SOTO MEDINA"], ["SOTO MEDINA PEDRO", "JUAN PABLO ANDRES SOTO MEDINA"], ["LOPEZ JUAN", "JUAN LOPEZ"], ["LOPEZ JUAN", "JUAN LOPEZ RUIZ"]]
    .every(([h, t]) => patientHeaderMatches(h, t) === (patientHeaderMatchKind(h, t) !== "")), "patientHeaderMatches equivale a matchKind !== ''");

  const TODAY = new Date("2026-10-16T12:00:00");
  const hdr = (ap, no, fnac) => ({ __cells: ["", "", "", ap, no, "Masculino", fnac], __hasLink: false });
  const rep = (id) => ({ __cells: ["", "", id, "15/10/2026 06:20", "15/10/2026 09:02", "CIRUGIA GENERAL"], __hasLink: true });
  const pac = { nombre: "JUAN PABLO ANDRES SOTO MEDINA", edad: "66" };
  // Único bloque, parcial, edad que cuadra → objetivo (caso real de la cama 3-162), marcado partialMatch.
  const s1 = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO", "12/05/1960"), rep("2610151234")], pac, { today: TODAY });
  assert(deepEq(s1.targetIdxs, [1]) && s1.partialMatch === true && s1.ageRejected.length === 0, "parcial: único bloque con edad compatible → objetivo (partialMatch=true)");
  // Único bloque, parcial, edad que NO cuadra → se descarta: puede ser otra persona (sin excepción #434).
  const s2 = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO", "12/05/2001"), rep("2610151234")], pac, { today: TODAY });
  assert(deepEq(s2.targetIdxs, []) && s2.ageRejected.length === 1 && s2.ageRejected[0].headerAge === 25 && s2.partialMatch === false && s2.matchedHeader === "",
    "parcial: único bloque con edad 25 vs censo 66 → descartado (la excepción de registro único NO aplica a la parcial)");
  // Mismo caso con nombre COMPLETO: la excepción #434 sigue igual (comportamiento previo intacto).
  const s3 = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO ANDRES", "12/05/2001"), rep("2610151234")], pac, { today: TODAY });
  assert(deepEq(s3.targetIdxs, [1]) && s3.partialMatch === false, "completo: único registro con nombre completo se acepta aunque la edad no cuadre (#434, como antes)");
  // Edad del censo desconocida (vacía/meses) o sin fecha de nacimiento en WinLab → la parcial se acepta (no hay con qué contrastar).
  const s4 = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO", "12/05/2001"), rep("1")], { nombre: pac.nombre, edad: "" }, { today: TODAY });
  const s4m = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO", "12/05/2001"), rep("1")], { nombre: pac.nombre, edad: "3m" }, { today: TODAY });
  const s5 = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO", ""), rep("1")], pac, { today: TODAY });
  assert(deepEq(s4.targetIdxs, [1]) && deepEq(s4m.targetIdxs, [1]) && deepEq(s5.targetIdxs, [1]) && s4.partialMatch && s5.partialMatch,
    "parcial: sin edad del censo (vacía o en meses) o sin fecha de nacimiento en WinLab → se acepta");
  // Bloque COMPLETO + bloque PARCIAL: el parcial no compite. Aunque la edad del completo no cuadre (año mal
  // capturado) y la del parcial sí, el objetivo es el completo — exactamente lo que pasaba antes de la regla b.
  const s6 = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO ANDRES", "12/05/2001"), rep("1"), hdr("SOTO MEDINA", "JUAN PABLO", "12/05/1960"), rep("2")], pac, { today: TODAY });
  assert(deepEq(s6.targetIdxs, [1]) && s6.ageRejected.length === 0 && s6.matchedHeader === "SOTO MEDINA JUAN PABLO ANDRES" && s6.partialMatch === false,
    "completo + parcial: el parcial no compite ni como homónimo; el completo se acepta como registro único (igual que antes)");
  const s7 = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO ANDRES", "12/05/1960"), rep("1"), hdr("SOTO MEDINA", "JUAN PABLO", "12/05/1960"), rep("2")], pac, { today: TODAY });
  // 1 dic 2026: con la MISMA fecha de nacimiento, mismos apellidos y sexo, el parcial es el mismo paciente con el nombre
  // capturado distinto en WinLab (regla «mismo paciente, nombre distinto», cama 3-152): sus reportes también son del objetivo,
  // pero «encontrado como» y partialMatch siguen siendo los del bloque completo.
  assert(deepEq(s7.targetIdxs, [1, 3]) && s7.nombreDistinto.length === 1 && s7.matchedHeader === "SOTO MEDINA JUAN PABLO ANDRES" && s7.partialMatch === false
    && deepEq(s7.seenNames, ["SOTO MEDINA, JUAN PABLO ANDRES", "SOTO MEDINA, JUAN PABLO"]),
    "completo + parcial con la misma fecha de nacimiento: mismo paciente con nombre distinto en WinLab; seenNames lista ambos");
  // Dos bloques PARCIALES con distinta fecha de nacimiento (dos personas posibles): la edad elige.
  const s8 = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO", "19/06/2001"), rep("1"), hdr("SOTO MEDINA", "JUAN PABLO", "12/05/1960"), rep("2")], pac, { today: TODAY });
  assert(deepEq(s8.targetIdxs, [3]) && s8.ageRejected.length === 1 && s8.partialMatch === true, "dos parciales (otro día/mes): la edad elige al de 66");
  // Dos parciales con el mismo día/mes y otro año = mismo paciente con el año mal escrito → rescate (como con nombre completo).
  const s8b = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO", "12/05/2001"), rep("1"), hdr("SOTO MEDINA", "JUAN PABLO", "12/05/1960"), rep("2")], pac, { today: TODAY });
  assert(deepEq(s8b.targetIdxs, [1, 3]) && s8b.ageRescued.length === 1 && s8b.ageRejected.length === 0, "dos parciales con mismo día/mes: el del año mal capturado se rescata");
  // Alias = nombre que lista WinLab → coincidencia COMPLETA: conserva la excepción #434 (vía manual intacta).
  const s9 = selectTargetRows([hdr("SOTO MEDINA", "JUAN PABLO", "12/05/2001"), rep("1")], { ...pac, alias: "SOTO MEDINA, JUAN PABLO" }, { today: TODAY });
  assert(deepEq(s9.targetIdxs, [1]) && s9.partialMatch === false, "alias con el nombre de WinLab: coincidencia completa, se acepta aunque la edad no cuadre");
}

// ── Paginación de WinLab colada como reporte (16 oct 2026, cama 3-154) ───────────────────────
// La tabla de resultados termina con ["Elementos Encontrados : 20", "", "Inicio Página"] y
// ["", "", "", "INICIO PAGINA"], ambas con enlaces de paginación. Pasaban isMeaningfulReportRow,
// caían bajo el bloque del paciente y se drilleaban en vano (0 valores, cupo gastado).
{
  // isGarbageCell: formas reales (normaliza acento/mayúsculas/espacios)
  for (const c of ["Inicio Página", "INICIO PAGINA", "Fin Página", "FIN DE PAGINA", "Elementos Encontrados : 20", "ELEMENTOS ENCONTRADOS: 3",
                   "Selecciona Todo", "Página 2", "PAGINA 1 DE 3", "Inizio Pagina", "Fine Pagina", "Elementi trovati : 5", "Seleziona tutto", "  Inicio   Página  ",
                   // formas reales guardadas en los blobs (IT con palabras pegadas)
                   "RECORDTROVATI : 4", "SELEZIONATUTTO", "PAGINA 1 DI 2", "ELEMENTOSENCONTRADOS : 7"])
    assert(isGarbageCell(c) === true, `isGarbageCell: "${c}" es paginación → true`);
  for (const c of ["BIOMETRIA HEMATICA", "14/10/2026 09:07", "2610141380", "CIRUGIA GENERAL", "INICIO DE TRATAMIENTO", "PAGINADOR", "", null, 20])
    assert(isGarbageCell(c) === false, `isGarbageCell: "${c}" no es basura → false`);

  // isMeaningfulReportRow: las filas de paginación reales → false; un reporte real → true
  assert(isMeaningfulReportRow({ COL_0: "Elementos Encontrados : 20", COL_1: "", COL_2: "Inicio Página", __cells: ["Elementos Encontrados : 20", "", "Inicio Página"], __hasLink: true, __rowIdxInTable: 21 }) === false,
    "meaningful: fila 'Elementos Encontrados : 20' / 'Inicio Página' (headers COL_X) → false");
  assert(isMeaningfulReportRow({ COL_3: "INICIO PAGINA", __cells: ["", "", "", "INICIO PAGINA"], __hasLink: true, __rowIdxInTable: 22 }) === false,
    "meaningful: fila ['', '', '', 'INICIO PAGINA'] → false");
  assert(isMeaningfulReportRow({ PACIENTE: "Elementos Encontrados : 20", FECHA: "Inicio Página", __cells: ["Elementos Encontrados : 20", "", "Inicio Página"], __hasLink: true }) === false,
    "meaningful: paginación bajo headers REALES (no COL_X) tampoco cuenta como dato");
  assert(isMeaningfulReportRow({ __cells: ["Fin de Página", "Selecciona Todo", "Página 1 de 3"], __hasLink: true }) === false,
    "meaningful: FIN DE PAGINA / SELECCIONA TODO / PAGINA N → false");
  // Formas reales de los blobs (9-15 oct 2026): pie en español con 2 páginas y pie en italiano (palabras pegadas).
  assert(isMeaningfulReportRow({ __cells: ["", "ELEMENTOS ENCONTRADOS : 26", "PAGINA 1 DE 2", "INICIO PAGINA"], __hasLink: true }) === false,
    "meaningful: pie real ES con 'PAGINA 1 DE 2' → false");
  assert(isMeaningfulReportRow({ __cells: ["SELEZIONATUTTO", "RECORDTROVATI : 4", "", "FINE PAGINA"], __hasLink: true }) === false
    && isMeaningfulReportRow({ __cells: ["", "RECORDTROVATI : 36", "PAGINA 1 DI 2", "INIZIO PAGINA"], __hasLink: true }) === false,
    "meaningful: pie real IT (SELEZIONATUTTO / RECORDTROVATI / FINE-INIZIO PAGINA / PAGINA 1 DI 2) → false");
  assert(isMeaningfulReportRow({ __cells: ["", "", "2610141380", "14/10/2026 09:07", "14/10/2026 10:51", "CIRUGIA"], __hasLink: true }) === true,
    "meaningful: reporte real (barcode + fechas-hora) → true");
  assert(isMeaningfulReportRow({ __cells: ["", "", "", "PEREZ LOPEZ", "JUAN", "MASCULINO", "01/01/1946"], __hasLink: false }) === true,
    "meaningful: fila-encabezado de paciente sigue siendo significativa");
  assert(isMeaningfulReportRow({ COL_0: "BIOMETRIA HEMATICA", COL_1: "25/04/2026", __cells: ["BIOMETRIA HEMATICA", "25/04/2026"] }) === true
    && isMeaningfulReportRow({ __cells: ["LISTA REPORTES TODAS LAS UNIDADES", "INICIO", "REPORTES"], COL_0: "x" }) === false,
    "meaningful: los casos previos (data real / menú ES) no cambian");

  // looksLikeReportLinkRow directo
  assert(looksLikeReportLinkRow(["", "", "2610141380", "14/10/2026 09:07", "14/10/2026 10:51", "CIRUGIA"]) === true, "reportLinkRow: barcode + fecha-hora → true");
  assert(looksLikeReportLinkRow(["", "1", "08/10/2026 06:16", "08/10/2026 06:34", "08/10/2026 12:56", ""]) === true, "reportLinkRow: solo fecha-hora (sin barcode largo) → true");
  assert(looksLikeReportLinkRow(["", "", "2610141380", "", "", "CIRUGIA"]) === true, "reportLinkRow: solo barcode ≥8 dígitos → true");
  assert(looksLikeReportLinkRow(["Elementos Encontrados : 20", "", "Inicio Página"]) === false, "reportLinkRow: paginación 'Elementos Encontrados' → false");
  assert(looksLikeReportLinkRow(["", "", "", "INICIO PAGINA"]) === false, "reportLinkRow: paginación 'INICIO PAGINA' → false");
  assert(looksLikeReportLinkRow(["1", "2", "3", "Siguiente"]) === false, "reportLinkRow: números de página → false");
  assert(looksLikeReportLinkRow(["25/04/2026", "BIOMETRIA"]) === false, "reportLinkRow: fecha sin hora ni barcode → false (no es fila de reporte de WinLab)");
  assert(looksLikeReportLinkRow([]) === false && looksLikeReportLinkRow(null) === false && looksLikeReportLinkRow(undefined) === false, "reportLinkRow: vacío/null → false");

  // selectTargetRows: bloque del paciente seguido de 2 filas de paginación con __hasLink → solo el reporte real
  const TODAY = new Date("2026-10-16T12:00:00");
  const rows = [
    { __cells: ["", "", "", "PEREZ LOPEZ", "JUAN", "Masculino", "03/01/1990"], __hasLink: false },
    { __cells: ["", "", "2610151380", "15/10/2026 09:07", "15/10/2026 10:51", "CIRUGIA"], __hasLink: true },
    { COL_0: "Elementos Encontrados : 20", COL_2: "Inicio Página", __cells: ["Elementos Encontrados : 20", "", "Inicio Página"], __hasLink: true },
    { COL_3: "INICIO PAGINA", __cells: ["", "", "", "INICIO PAGINA"], __hasLink: true },
  ];
  const sel = selectTargetRows(rows, { nombre: "JUAN PEREZ LOPEZ", edad: "36" }, { today: TODAY });
  assert(deepEq(sel.targetIdxs, [1]), "selectTargetRows paginación: targetIdxs solo trae el reporte real");
  assert(deepEq(sel.linkIdxs, [1]), "selectTargetRows paginación: las filas de paginación tampoco cuentan como enlaces (diagnóstico)");
  assert(sel.matchedHeader === "PEREZ LOPEZ JUAN", "selectTargetRows paginación: el encabezado del paciente se sigue reconociendo");
  // Y en la práctica el scraper filtra antes con isMeaningfulReportRow: el mismo resultado.
  const filtered = rows.filter(isMeaningfulReportRow);
  assert(filtered.length === 2 && deepEq(selectTargetRows(filtered, { nombre: "JUAN PEREZ LOPEZ", edad: "36" }, { today: TODAY }).targetIdxs, [1]),
    "selectTargetRows paginación: tras el filtro isMeaningfulReportRow quedan encabezado + reporte, objetivo = [1]");
  // Reportes reales de distintos formatos (ES e IT) nunca se descartan por la capa (b).
  const selIt = selectTargetRows([
    { __cells: ["", "", "", "HERNANDEZ", "MA ELISA", "Femminile", "12/06/1977"], __hasLink: false },
    { __cells: ["", "", "1", "11/10/2026 07:15", "11/10/2026 10:31", "CHIRURGIA GENERALE"], __hasLink: true },
    { __cells: ["SELEZIONATUTTO", "RECORDTROVATI : 1", "", "FINE PAGINA"], __hasLink: true },
    { __cells: ["", "RECORDTROVATI : 1", "", "INIZIO PAGINA"], __hasLink: true },
  ], { nombre: "MARIA ELISA HERNANDEZ", edad: "49" }, { today: TODAY });
  assert(deepEq(selIt.targetIdxs, [1]) && deepEq(selIt.linkIdxs, [1]), "selectTargetRows paginación: reporte real en italiano (fecha-hora) sigue siendo objetivo; el pie IT no");
}

// ─── Robot congelado (27 oct 2026): tope de tiempo y errores que se reintentan o reinician ───
{
  const nunca = new Promise(() => {});
  const t0 = Date.now();
  const r1 = await conTope(nunca, 50, "cerrar la pestaña").then(() => null, (e) => e);
  assert(r1 && r1.atasco === true && /cerrar la pestaña: sin respuesta en 50 ms/.test(r1.message) && Date.now() - t0 < 1000, "conTope: una promesa que nunca responde se corta con { atasco } en su tope");
  const r2 = await conTope(Promise.resolve(7), 50, "x");
  assert(r2 === 7, "conTope: la que responde a tiempo devuelve su valor");
  const r3 = await conTope(Promise.reject(new Error("falla propia")), 50, "x").then(() => null, (e) => e);
  assert(r3 && !r3.atasco && r3.message === "falla propia", "conTope: el error propio pasa tal cual (no es un atasco)");
  assert(esNavegacionPasajera("page.goto: Navigation to \"x\" is interrupted by another navigation to \"y\"") && esNavegacionPasajera("Execution context was destroyed, most likely because of a navigation")
    && !esNavegacionPasajera("timeout 90000ms"), "esNavegacionPasajera: «interrupted by another navigation» se reintenta como «context destroyed» (corridas #415 y #449)");
  assert(esNavegadorCaido("Target page, context or browser has been closed") && esNavegadorCaido("Browser has been disconnected") && !esNavegadorCaido("timeout 90000ms"), "esNavegadorCaido: navegador o contexto cerrados piden reinicio");
}

// ─── Privacidad: las bitácoras de GitHub Actions son públicas (27 oct 2026) ───
{
  assert(iniciales("PRUEBA FICTICIA DE LA ROSA") === "P.F.R." && iniciales("") === "(sin nombre)" && iniciales("María Ñúñez") === "M.N.", "iniciales: solo la primera letra de cada palabra (sin partículas ni acentos)");
  assert(expOculto("0012345") === "…345" && expOculto("") === "(sin exp)", "expOculto: solo los 3 últimos dígitos del expediente");
  const linea = 'homónimo descartado: cama 3-176 ← "PRUEBA FICTICIA UNO" 2 Días · se conservó «OTRA PERSONA FICTICIA» 53 a · exp=0012345 · "Execution context was destroyed"';
  const sana = sanearLog(linea);
  assert(!/PRUEBA FICTICIA|OTRA PERSONA|0012345/.test(sana) && /"P\.F\.U\."/.test(sana) && /«O\.P\.F\.»/.test(sana) && /exp=…345/.test(sana) && /cama 3-176/.test(sana) && /Execution context was destroyed/.test(sana),
    "sanearLog: nombres entre comillas → iniciales, expediente recortado; la cama y los mensajes de error en minúsculas se conservan");
  const ext = sanearLog("[3/30] cama EXT (26-12345) exp=…345 P.F. · cama EXT (26-12345 P.F.) sin labs · cama UCI (2026-10-30) · cama 3-150 (5) · reporte ✓ (1234 letras, ok)");
  assert(!/12345/.test(ext) && /cama EXT \(…345\)/.test(ext) && /cama EXT \(…345 P\.F\.\)/.test(ext) && /\(2026-10-30\)/.test(ext) && /\(5\)/.test(ext) && /\(1234 letras, ok\)/.test(ext),
    "sanearLog: la cama sin número con expediente entre paréntesis («EXT (26-12345)») sale recortada; fechas, conteos y textos entre paréntesis se conservan");
  const salida = []; const consola = { log: (...a) => salida.push(a.join(" ")), error: (...a) => salida.push(a.join(" ")), warn: (...a) => salida.push(a.join(" ")), info: (...a) => salida.push(a.join(" ")) };
  instalarLogSeguro(consola); consola.log('casi-coincidencia: "PRUEBA FICTICIA DOS" 40 Años'); consola.error("exp=7654321 falló");
  assert(salida.join("|") === 'casi-coincidencia: "P.F.D." 40 Años|exp=…321 falló', "instalarLogSeguro: la red de seguridad sanea todo lo que pasa por console");
  // Ninguna línea de bitácora de los robots interpola un nombre sin iniciales() (revisión del código fuente).
  const fuentes = ["scraper.js", "ris-scraper.js", "ris-lib.js"].map((f) => [f, fs.readFileSync(new URL("./" + f, import.meta.url), "utf8")]);
  const malas = [];
  for (const [f, src] of fuentes) src.split("\n").forEach((l, i) => {
    if (!/console\.(log|error|warn|info)\(|\blog\(|out\.push\(/.test(l)) return;
    const m = l.match(/\$\{[^}]*\b(nombre|alias|encontradoComo|seenNames|matchedHeader|paciente\.nombre|winlab_paciente)\b[^}]*\}/g) || [];
    m.forEach((x) => { if (!/iniciales\(|\.length|\bmap\(iniciales\)|\balias\s*\?/.test(x)) malas.push(f + ":" + (i + 1) + " " + x); });
  });
  assert(!malas.length, "ninguna línea de bitácora de los robots imprime un nombre sin iniciales(): " + malas.join(" ; "));
}

// ── 15 nov 2026: hoja con APELLIDOS primero en un nombre de 3 palabras y alias = los dos apellidos (cama 3-151) ──
{
  // Nombre ficticio con la forma real: «PATERNO MATERNO NOMBRE».
  const c = buildSearchCandidates("ROJAS PRUEBA ANDRES");
  assert(c[0].cognome === "PRUEBA ANDRES" && !c[0].nome, "cand 3 palabras: la primaria sigue siendo la convención (últimas 2)");
  const iNome = c.findIndex((x) => x.cognome === "ROJAS PRUEBA" && x.nome === "ANDRES" && x.tag === "invertido apellidos-primero");
  const iSolo = c.findIndex((x) => x.cognome === "ROJAS PRUEBA" && !x.nome && x.tag === "invertido apellidos solos");
  assert(iNome > 0 && iSolo === iNome + 1, "cand 3 palabras: invertido apellidos-primero (+ nombre) y, justo después, invertido apellidos solos");
  assert(c[c.length - 2].tag === "paterno-solo + nombre" && c[c.length - 1].tag === "materno-solo + nombre", "cand 3 palabras: paterno/materno-solo siguen al final");
  assert(c.length <= 7 && buildSearchCandidates("ROJAS PEÑA ANDRES").length <= 7, "cand 3 palabras (con y sin Ñ): caben en los 7 intentos");
  // Nombre normal de 3 palabras: nada cambia al frente.
  const n = buildSearchCandidates("ANDRES ROJAS PRUEBA");
  assert(n[0].cognome === "ROJAS PRUEBA" && !n[0].nome, "cand 3 palabras normal: la primaria es la de siempre");
  // Nombre abreviado al inicio: sin invertidos.
  assert(!buildSearchCandidates("MA GUADALUPE RIOS").some((x) => /^invertido/.test(x.tag)), "cand: con nombre abreviado de 3 palabras no hay invertidos");
  // WinLab lista «PATERNO MATERNO, NOMBRE»: el encabezado identifica al censo invertido; otro nombre de pila no.
  assert(patientHeaderMatches("ROJAS PRUEBA ANDRES", "ROJAS PRUEBA ANDRES") === true && patientHeaderMatches("ROJAS PRUEBA LUIS", "ROJAS PRUEBA ANDRES") === false, "match: censo invertido de 3 palabras vs encabezado de WinLab");
  // Alias sin coma = los DOS APELLIDOS: también se buscan juntos como apellidos (sin nombre), como 2.º candidato.
  const ca = buildSearchCandidatesWithAlias("ROJAS PRUEBA ANDRES", "ROJAS PRUEBA");
  const iAp = ca.findIndex((x) => x.alias && x.cognome === "ROJAS PRUEBA" && !x.nome);
  assert(iAp === 1 && ca[iAp].tag === "alias · como apellidos", "alias de 2 palabras sin coma: «como apellidos» es el 2.º candidato");
  assert(new Set(ca.map((x) => x.key)).size === ca.length, "alias + censo: sin candidatos repetidos");
  assert(ca.slice(0, 7).some((x) => x.cognome === "ROJAS PRUEBA" && x.nome === "ANDRES"), "alias + censo: el invertido del censo con nombre cabe en los 7 intentos");
  // Alias con coma o de una sola palabra: sin cambios.
  assert(!buildSearchCandidatesWithAlias("ROJAS PRUEBA ANDRES", "ROJAS PRUEBA, ANDRES").some((x) => x.tag === "alias · como apellidos"), "alias con coma: sin «como apellidos» (ya trae apellidos solos)");
}
// ── 15 nov 2026: un alias con SOLO los dos apellidos busca, pero no identifica (hermanos / homónimos de apellidos) ──
{
  const TODAY = new Date(2026, 10, 15);
  const hdr = (ap, no, sexo, fnac) => ({ __cells: ["", "", "", ap, no, sexo, fnac], __hasLink: false });
  const rep = (id) => ({ __cells: ["", id, "12/11/2026 06:16", "12/11/2026 06:34", "12/11/2026 12:56", ""], __hasLink: true });
  assert(aliasIdentifica("ROJAS PRUEBA") === false && aliasIdentifica("ROJAS PRUEBA,") === false && aliasIdentifica("") === false
    && aliasIdentifica("ROJAS PRUEBA, ANDRES") === true && aliasIdentifica("RIOS, ADRIAN") === true
    && aliasIdentifica("ANDRES ROJAS PRUEBA") === false && aliasIdentifica("DIAZ DE LEON LOPEZ") === false,
    "aliasIdentifica: por sí solo, solo «APELLIDOS, NOMBRE» con nombre tras la coma (sin coma no se sabe cuál es el nombre de pila)");
  assert(aliasMismoNombre("ROJAS PRUEBA", "ROJAS PRUEBA LUIS") === false && aliasMismoNombre("DIAZ DE LEON LOPEZ", "DIAZ DE LEON LOPEZ LUIS") === false
    && aliasMismoNombre("LOPEZ DIAS ANA MARIA", "LOPEZ DIAS ANA MARIA") === true && aliasMismoNombre("LOPEZ DIAS ANA MARIA", "LOPEZ DIAS ANA SOFIA") === false
    && aliasMismoNombre("ANA MARIA LOPEZ DIAS", "LOPEZ DIAS, ANA MARIA") === true && aliasMismoNombre("LOPEZ DIAS ANA", "LOPEZ DIAS ANA MARIA") === false
    && aliasMismoNombre("LOPEZ RAMIREZ ANA", "LOPEZ RAMIRES ANA") === true && aliasMismoNombre("LOPEZ RAMIREZ ANTONIO", "LOPEZ RAMIREZ ANTONIA") === false
    && aliasMismoNombre("LOPEZ RAMIREZ MA ELENA", "LOPEZ RAMIREZ MARIA ELENA") === true && aliasMismoNombre("", "") === false
    && aliasMismoNombre("SANTIAGO LOPEZ", "LOPEZ HERNANDEZ SANTIAGO") === false
    && aliasMismoNombre("DIAZ DE LEON LOPEZ", "DIAZ LOPEZ LEON") === false && aliasMismoNombre("LOPEZ RAMIRES RAMIRES", "LOPEZ RAMIREZ GARCIA") === false,
    "aliasMismoNombre: sin coma identifica solo un nombre con exactamente sus palabras (cualquier orden, una letra de tolerancia, partículas incluidas)");
  assert(aliasIdentificaA("ROJAS PRUEBA, ANDRES", "ROJAS PRUEBA LUIS") === true && aliasIdentificaA("ROJAS PRUEBA", "ROJAS PRUEBA LUIS") === false
    && aliasIdentificaA("ROJAS PRUEBA ANDRES", "ROJAS PRUEBA ANDRES") === true && aliasIdentificaA("", "ROJAS PRUEBA ANDRES") === false,
    "aliasIdentificaA: con coma y nombre, sí (el cotejo decide); sin coma, solo el mismo nombre");
  // Revisión del 15 nov 2026: un alias de solo apellidos NO identifica a un extraño cuyo nombre de pila es uno de ellos
  // (antes: «LOPEZ HERNANDEZ, SANTIAGO», niño, era el único bloque y la excepción de registro único saltaba la edad).
  const s0 = selectTargetRows([hdr("LOPEZ HERNANDEZ", "SANTIAGO", "MASCULINO", "03/04/2019"), rep("9")],
    { nombre: "MARIA SANTIAGO LOPEZ", edad: "70", alias: "SANTIAGO LOPEZ" }, { today: TODAY });
  assert(s0.targetIdxs.length === 0, "alias de solo apellidos: no toma a un extraño cuyo nombre de pila es uno de esos apellidos :: " + JSON.stringify(s0.targetIdxs));
  // WinLab lista a tres hermanos con los mismos apellidos.
  const lista = [hdr("ROJAS PRUEBA", "ANDRES", "MASCULINO", "01/01/1960"), rep("1"), hdr("ROJAS PRUEBA", "LUIS", "MASCULINO", "01/01/1961"), rep("2"), hdr("ROJAS PRUEBA", "MARTHA", "FEMENINO", "01/01/1990"), rep("3")];
  const pac = (edad, alias) => ({ nombre: "ROJAS PRUEBA ANDRES", edad, alias });
  const s1 = selectTargetRows(lista, pac("66", "ROJAS PRUEBA"), { today: TODAY });
  const s2 = selectTargetRows(lista, pac("", "ROJAS PRUEBA"), { today: TODAY });
  const s3 = selectTargetRows([hdr("ROJAS PRUEBA", "LUIS", "MASCULINO", "01/01/1940"), rep("2")], pac("66", "ROJAS PRUEBA"), { today: TODAY });
  const s4 = selectTargetRows(lista, pac("", "ROJAS PRUEBA, ANDRES"), { today: TODAY });
  assert(JSON.stringify(s1.targetIdxs) === "[1]" && JSON.stringify(s2.targetIdxs) === "[1]", "alias de solo apellidos: con o sin edad, solo los reportes del paciente (ANDRES), nunca los del hermano ni la hermana :: " + JSON.stringify([s1.targetIdxs, s2.targetIdxs]));
  assert(s3.targetIdxs.length === 0, "alias de solo apellidos: si WinLab solo lista al hermano, no se le asigna nada");
  assert(JSON.stringify(s4.targetIdxs) === "[1]", "alias con nombre de pila: sigue identificando");
  // Apellidos COMPUESTOS como alias (3 palabras tras normalizar, sin nombre de pila): tampoco toman al hermano.
  const comp = [hdr("DIAZ DE LEON LOPEZ", "ANDRES", "MASCULINO", "01/01/1960"), rep("1"), hdr("DIAZ DE LEON LOPEZ", "LUIS", "MASCULINO", "01/01/1961"), rep("2")];
  const s5 = selectTargetRows(comp, { nombre: "DIAZ DE LEON LOPEZ ANDRES", edad: "", alias: "DIAZ DE LEON LOPEZ" }, { today: TODAY });
  const s6 = selectTargetRows([comp[2], comp[3]], { nombre: "DIAZ DE LEON LOPEZ ANDRES", edad: "30", alias: "DIAZ DE LEON LOPEZ" }, { today: TODAY });
  assert(JSON.stringify(s5.targetIdxs) === "[1]" && s6.targetIdxs.length === 0, "alias de apellidos compuestos: solo el paciente; si WinLab solo lista al hermano, nada :: " + JSON.stringify([s5.targetIdxs, s6.targetIdxs]));
  // Alias sin coma con el nombre completo (censo con error de dedo): sigue identificando al paciente, no al hermano.
  const s7 = selectTargetRows([hdr("LOPEZ DIAS", "ANA MARIA", "FEMENINO", "01/01/1960"), rep("1"), hdr("LOPEZ DIAS", "ANA VIRGINIA", "FEMENINO", "01/01/1990"), rep("2")],
    { nombre: "ANA MARIA LOPEZ DIAZ", edad: "", alias: "LOPEZ DIAS ANA MARIA" }, { today: TODAY });
  assert(JSON.stringify(s7.targetIdxs) === "[1]", "alias sin coma con el nombre completo: identifica al paciente y no a la hermana :: " + JSON.stringify(s7.targetIdxs));
  // «como apellidos» solo si el censo trae un nombre de pila además de esos apellidos.
  assert(!buildSearchCandidatesWithAlias("ROJAS PRUEBA", "ROJAS PRUEBA").some((x) => x.tag === "alias · como apellidos"), "censo sin nombre de pila: no se agrega «alias · como apellidos»");
  // El candidato «como apellidos» exige que el objetivo se identifique (por el nombre del censo).
  const ca = buildSearchCandidatesWithAlias("ROJAS PRUEBA ANDRES", "ROJAS PRUEBA");
  assert(ca.find((x) => x.tag === "alias · como apellidos").requireTarget === true, "alias · como apellidos: exige identificación positiva");
  const src = fs.readFileSync(new URL("./scraper.js", import.meta.url), "utf8");
  assert(/requireTargetMatch:\s*c\.requireTarget \? true/.test(src), "scraper: requireTarget del candidato manda sobre «alias sin exigencia»");
  // Bitácora pública: los expedientes no salen completos (flush final y DRY-RUN de winlab_match).
  assert(!/Array\.from\(pendingExps\)\.join/.test(src) && /Array\.from\(pendingExps\)\.map\(expOculto\)/.test(src) && !/\$\{r\.exp\}=/.test(src) && /\$\{expOculto\(r\.exp\)\}=\$\{r\.status\}/.test(src),
    "scraper: [flush] y [DRY-RUN] winlab_match imprimen el expediente oculto (…123), no completo");
}
// ── 15 nov 2026: bitácora pública: términos de búsqueda de UNA palabra y etiquetas sin comillas ──
{
  const s1 = sanearLog('       [busqueda] Apellidos → txtCognome: "PRUEBA" + txtNome: "ANDRES"');
  const s2 = sanearLog('       [apellidos="PRUEBA",nome="ANDRES"]: 1 matches, usando indice 0 (visible)');
  const s3 = sanearLog('       [nome=ANDRES ROJAS]: 1 matches, usando indice 0 (visible)');
  const s4 = sanearLog('       profilo: seleccionado "MES" · [apellidos="P.A."]: 1 matches');
  assert(s1 === '       [busqueda] Apellidos → txtCognome: "P." + txtNome: "A."', "sanearLog: txtCognome/txtNome de una palabra → iniciales :: " + s1);
  assert(s2 === '       [apellidos="P.",nome="A."]: 1 matches, usando indice 0 (visible)', "sanearLog: [apellidos=\"X\",nome=\"Y\"] de una palabra → iniciales :: " + s2);
  assert(s3 === '       [nome=A.R.]: 1 matches, usando indice 0 (visible)', "sanearLog: [nome=X Y] sin comillas → iniciales :: " + s3);
  assert(s4 === '       profilo: seleccionado "MES" · [apellidos="P.A."]: 1 matches', "sanearLog: lo que ya son iniciales y el perfil de WinLab no cambian :: " + s4);
  // Ninguna línea del robot interpola términos de búsqueda sin iniciales().
  const src = fs.readFileSync(new URL("./scraper.js", import.meta.url), "utf8");
  const malas = [];
  src.split("\n").forEach((l, i) => {
    if (!/console\.(log|error|warn|info)\(|\btag:|setField\(/.test(l)) return;
    (l.match(/\$\{[^}]*\b(c|sib|params)\.(cognome|nome)\b[^}]*\}/g) || []).forEach((x) => { if (!/iniciales\(|^\$\{c\.nome \?|^\$\{sib\.nome \?/.test(x)) malas.push("scraper.js:" + (i + 1) + " " + x); });
  });
  assert(!malas.length, "bitácora: ningún término de búsqueda sin iniciales(): " + malas.join(" ; "));
}
{
  const o = parseObjetivo("ID-8F0C2A4E-1111-4B7A-9C1D-000000000001, 26-00001 0012345");
  assert(JSON.stringify(o) === JSON.stringify({ ids: ["8f0c2a4e-1111-4b7a-9c1d-000000000001"], exps: ["2600001", "0012345"] }) && parseObjetivo("").ids.length === 0 && parseObjetivo("ID-corto").exps[0] === "IDCORTO",
    "parseObjetivo: «ID-<uuid>» de la app (no público el expediente) y expedientes viejos, juntos");
}

{
  const rep = [{ __cells: ["", "", "F1", "27/10/2026 06:00"], __target: true, valores: [{ estudio: "HEMOGLOBINA", valor: "12.1" }] }];
  const a = firmaFilaLabs({ cama: "3-301", esp: "CG", run_id: "1", age_guard: { x: 1 }, merge: { reused_valores: 3 }, headers: ["A"], reportes: rep });
  const b = firmaFilaLabs({ cama: "3-301", esp: "CG", run_id: "2", age_guard: null, merge: { reused_valores: 0 }, headers: ["B"], reportes: JSON.parse(JSON.stringify(rep)) });
  const c = firmaFilaLabs({ cama: "3-302", esp: "CG", reportes: rep });
  const d = firmaFilaLabs({ cama: "3-301", esp: "CG", reportes: [{ ...rep[0], valores: [{ estudio: "HEMOGLOBINA", valor: "11.0" }] }] });
  assert(a === b && a !== c && a !== d, "firmaFilaLabs: misma fila sin cambios aunque cambien run_id, contadores y encabezados; un valor o la cama nuevos sí cambian la firma");
}

// ── Firma con el orden de llaves de jsonb, reportes fuera de la página 1 y avisos sin labs (21 dic 2026; datos ficticios) ──
{
  const jsonb = (x) => Array.isArray(x) ? x.map(jsonb) : x && typeof x === "object" ? Object.keys(x).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).reduce((o, k) => { o[k] = jsonb(x[k]); return o; }, {}) : x;
  const rep = { __target: true, __cells: ["", "", "91", "21/12/2026 06:00"], valores: [{ valor: "12.1", estudio: "HEMOGLOBINA", unidad: "g/dL" }], __rowIdxInTable: 4 };
  const a = { cama: "3-301", esp: "CG", reportes: [rep] };
  assert(firmaFilaLabs(a) === firmaFilaLabs(jsonb({ ...a, reportes: [{ ...rep, valores_src: "prev", __rowIdxInTable: 9 }] })), "firmaFilaLabs: igual tras pasar por jsonb y con las marcas de la corrida");
  assert(firmaFilaLabs(a) !== firmaFilaLabs({ ...a, reportes: [{ ...rep, valores: [{ valor: "9.1", estudio: "HEMOGLOBINA", unidad: "g/dL" }] }] }), "firmaFilaLabs: un valor distinto cambia la firma");

  const hdr = (ap, no, fnac, sx = "FEMENINO") => ({ __cells: ["", "", "", ap, no, sx, fnac] });
  const r = (o, valida, extra) => ({ __cells: ["", "", o, "21/12/2026 06:00", valida], __target: true, ...extra });
  const cult = { cultivo: { resultado: "POSITIVO", germen: "ENTEROCOCCUS FAECALIS" }, cultivo_texto: "x" };
  const v = (e, n) => ({ valores: [{ estudio: e, valor: n }] });
  const H = hdr("PRUEBA FICTICIA", "ANA", "04/09/1966");
  const prev = [H, r("90", "A", cult), r("91", "A", v("GLUCOSA", "100"))];
  const nums = (l) => l.filter((x) => x.__target).map((x) => x.__cells[2]).join();
  assert(nums(reportesFueraDeLista([H, r("91", "A", v("GLUCOSA", "100"))], prev, 58)) === "90", "fuera de la página 1: el cultivo positivo de la mañana se conserva con su encabezado");
  assert(reportesFueraDeLista([H, r("91", "A", v("GLUCOSA", "100"))], prev, 58)[0] === H, "fuera de la página 1: va con el encabezado del paciente (la app lo identifica por él)");
  assert(!reportesFueraDeLista([H, r("91", "A")], prev, 1).length, "una sola página: lo que ya no está lo quitó WinLab, no se arrastra");
  assert(!reportesFueraDeLista([hdr("OTRA PERSONA", "ANA", "01/02/1990"), r("95", "A")], prev, 58).length, "otra persona identificada (se corrigió el nombre en WinLab): no se arrastra nada");
  assert(!reportesFueraDeLista([hdr("OTRA PERSONA", "ANA", "01/01/1966"), r("95", "A")], [hdr("PRUEBA FICTICIA", "EVA", "01/01/1966"), r("90", "A", cult)], 58).length, "fecha comodín 01/01 no identifica");
  assert(nums(reportesFueraDeLista([H, r("91", "B", v("GLUCOSA", "300"))], prev, 58)) === "90", "orden revalidada con el mismo estudio: vale la versión de la lista");
  assert(nums(reportesFueraDeLista([H, r("91", "B")], prev, 58)) === "90,91", "orden revalidada todavía sin leer: se conserva lo anterior");
  assert(!reportesFueraDeLista([], prev, 58).length && !reportesFueraDeLista([H, r("91", "A")], [H, r("92", "A")], 58).length, "sin objetivo en esta corrida, o reporte sin contenido: nada que conservar");
}
{
  // scrapeForCenso REAL con WinLab y Supabase simulados.
  const src = fs.readFileSync(new URL("./scraper.js", import.meta.url), "utf8");
  const ini = src.indexOf("async function scrapeForCenso("), fin = src.indexOf("// Resultado de la búsqueda por paciente → winlab_match (clave: exp).");
  const H = { __cells: ["", "", "", "PRUEBA FICTICIA", "ANA", "FEMENINO", "04/09/1966"] };
  const g = { match: [], labs: [], fallas: 0 };
  const lib = await import("./lib.js");
  const previos = new Map(); previos.firmaHoy = new Map(); previos.reportesHoy = new Map([["1", { paciente: "ANA", reportes: [H, { __cells: ["", "", "90"], __target: true, cultivo: { resultado: "POSITIVO" } }] }]]);
  const deps = { ...lib, loadParsedByExp: async () => previos, abrirPestana: async () => ({ setDefaultNavigationTimeout() {}, setDefaultTimeout() {}, close: async () => {} }),
    searchAndScrapeOne: async (_a, _b, p) => (p.labs ? { rows: [H, { __cells: ["", "", "91"], __target: true }], headers: ["A"], tableCount: 1, tried: [], seenNames: [], paginas: 58 }
      : { rows: [], headers: [], tableCount: 1, noResults: true, noTarget: !!p.otros, listaIncompleta: p.otros === 2, tried: ["A"], seenNames: [] }),
    upsert: async (_s, b) => { g.labs.push(...b); return b.length; },
    upsertMatch: async (_s, b) => { if (g.fallas-- > 0) throw new Error("red"); g.match.push(...b.map((r) => r.exp + ":" + r.status)); },
    ENV: (_k, d) => d, SUPABASE_CONFLICT: "exp,fecha", WL_FLUSH_EVERY: 5, WL_FLUSH_TOPE_MS: 5000, WL_PAGE_OP_MS: 5000, SEL_TIMEOUT_MS: 1000, WL_MAX_REINICIOS: 2, WL_REINICIO_TOPE_MS: 1000, WL_INTER_PATIENT_DELAY_MS: 0 };
  const f = new Function(...Object.keys(deps), src.slice(ini, fin) + ";return scrapeForCenso;")(...Object.values(deps));
  const corre = async (censo, fallas = 0) => {
    g.match = []; g.labs = []; g.fallas = fallas; const l = console.log, e = console.error; console.log = console.error = () => {};
    try { return await f({ context: () => ({}) }, "u", censo, {}); } finally { console.log = l; console.error = e; }
  };
  await corre([{ exp: "9", nombre: "UNO", cama: "1" }]);
  assert(g.match.join() === "9:sin_registro", "«Buscar ahora» sin resultado: el robot sí guarda que no lo encontró (" + g.match.join() + ")");
  await corre([{ exp: "9", nombre: "UNO", otros: 1 }, { exp: "8", nombre: "DOS", otros: 2 }], 1);
  assert(g.match.join() === "9:homonimos,8:lista_incompleta", "si falla guardar el resultado se reintenta; con más páginas dice «lista_incompleta» (" + g.match.join() + ")");
  const res = await corre([{ exp: "1", nombre: "ANA", labs: 1 }]);
  assert(g.labs[0].data.reportes.filter((x) => x.__target).map((x) => x.__cells[2]).join() === "91,90" && !res.aborted, "la fila del día conserva el cultivo que salió de la página 1");
}

// ── Mismo paciente, nombre de pila distinto en WinLab (1 dic 2026, cama 3-152; datos ficticios) ──
{
  const TODAY = new Date(2026, 10, 30);   // 30 nov 2026
  const hdr = (ap, no, sexo, fnac) => ({ __cells: ["", "", "", ap, no, sexo, fnac], __hasLink: false });
  const rep = (orden, valida) => ({ __cells: ["", "", orden, "29/11/2026 08:36", valida, "CIRUGIA GENERAL"], __hasLink: true });
  const pac = { nombre: "ANA VICTORIA TORRES VEGA", edad: "60" };
  // Forma real: el registro con el nombre mal capturado va PRIMERO (labs del día) y el bueno después.
  const rows = [hdr("TORRES VEGA", "ANA. VIRGINIA", "FEMENINO", "04/09/1966"), rep("9100000001", "29/11/2026 12:19"), rep("9100000001", "29/11/2026 10:10"),
    hdr("TORRES VEGA", "ANA VICTORIA", "FEMENINO", "04/09/1966"), rep("9100000002", "26/11/2026 11:07")];
  const sel = selectTargetRows(rows, pac, { ageTolerance: 2, today: TODAY });
  assert(JSON.stringify(sel.targetIdxs) === "[1,2,4]", "nombre distinto: mismos apellidos, fecha de nacimiento y sexo que el objetivo → sus reportes son del objetivo (" + JSON.stringify(sel.targetIdxs) + ")");
  assert((sel.nombreDistinto || []).length === 1 && sel.nombreDistinto[0].idx === 0 && sel.nombreDistinto[0].reportes === 2, "nombre distinto: queda registrado (bloque y número de reportes) para la bitácora");
  assert(/TORRES VEGA ANA VICTORIA/.test(sel.matchedHeader), "nombre distinto: «encontrado como» sigue siendo el encabezado que coincide por nombre");
  const solo = (h) => selectTargetRows([h, rep("9100000001", "29/11/2026 12:19"), hdr("TORRES VEGA", "ANA VICTORIA", "FEMENINO", "04/09/1966"), rep("9100000002", "26/11/2026 11:07")], pac, { ageTolerance: 2, today: TODAY }).targetIdxs;
  assert(JSON.stringify(solo(hdr("TORRES VEGA", "ANA VIRGINIA", "FEMENINO", "05/09/1966"))) === "[3]", "nombre distinto: otra fecha de nacimiento → NO (homónimo de apellidos)");
  assert(JSON.stringify(solo(hdr("TORRES VEGA", "ANA VIRGINIA", "FEMENINO", ""))) === "[3]", "nombre distinto: sin fecha de nacimiento → NO");
  assert(JSON.stringify(solo(hdr("TORRES VEGA", "ANA VIRGINIA", "MASCULINO", "04/09/1966"))) === "[3]", "nombre distinto: otro sexo → NO");
  assert(JSON.stringify(solo(hdr("TORRES VEGAS", "ANA VIRGINIA", "FEMENINO", "04/09/1966"))) === "[3]", "nombre distinto: apellidos no idénticos → NO");
  assert(JSON.stringify(solo(hdr("TORRES", "VEGA ANA", "FEMENINO", "04/09/1966"))) === "[3]", "nombre distinto: apellidos partidos distinto → NO");
  // Edad del censo incompatible o desconocida → no se acepta (la fecha de nacimiento debe cuadrar con el censo).
  const r2 = [hdr("TORRES VEGA", "ANA VIRGINIA", "FEMENINO", "04/09/1966"), rep("9100000001", "29/11/2026 12:19"), hdr("TORRES VEGA", "ANA VICTORIA", "FEMENINO", "04/09/1966"), rep("9100000002", "26/11/2026 11:07")];
  assert(JSON.stringify(selectTargetRows(r2, { ...pac, edad: "45" }, { ageTolerance: 2, today: TODAY }).targetIdxs) === "[3]", "nombre distinto: edad del censo incompatible → NO (el objetivo por nombre sí, regla #434)");
  assert(JSON.stringify(selectTargetRows(r2, { ...pac, edad: "" }, { ageTolerance: 2, today: TODAY }).targetIdxs) === "[3]", "nombre distinto: censo sin edad → NO");
  // Sin un encabezado identificado por nombre no hay ancla: nada se acepta.
  assert(selectTargetRows([r2[0], r2[1]], pac, { ageTolerance: 2, today: TODAY }).targetIdxs.length === 0, "nombre distinto: sin objetivo identificado por nombre → nada");
  // Comodín 01/01 de fecha desconocida no identifica.
  const r3 = [hdr("TORRES VEGA", "ANA VIRGINIA", "FEMENINO", "01/01/1966"), rep("9100000001", "29/11/2026 12:19"), hdr("TORRES VEGA", "ANA VICTORIA", "FEMENINO", "01/01/1966"), rep("9100000002", "26/11/2026 11:07")];
  assert(JSON.stringify(selectTargetRows(r3, pac, { ageTolerance: 2, today: TODAY }).targetIdxs) === "[3]", "nombre distinto: fecha comodín 01/01 → NO");
  // Salvaguarda contra gemelos del mismo sexo (1 dic 2026): el nombre de pila debe parecerse (nombresPilaParecidos).
  const casos = [["MA. VICTORIA", "MA. VIRGINIA", true], ["GRACIELA", "GABRIELA", true], ["CECILIO", "CEALIO", true], ["BRANDON", "BRANDO YISHAR", true],
    ["MARIA JOSE", "MARIA FERNANDA", false], ["JUAN", "PEDRO", false], ["ANA SOFIA", "ANA LUISA", false], ["MARIA", "MARIA JOSE", false],
    ["ANTONIO", "ANTONIA", false], ["JUAN CARLOS", "JUAN PABLO", false], ["JOSE LUIS", "LUIS", true], ["", "PEDRO", false]];
  const malos = casos.filter(([a, b, esp]) => nombresPilaParecidos(a, b) !== esp || nombresPilaParecidos(b, a) !== esp);
  assert(!malos.length, "nombresPilaParecidos: casos de la regla (simétrica) " + JSON.stringify(malos));
  const gem = (a, b) => selectTargetRows([hdr("TORRES VEGA", b, "FEMENINO", "04/09/1966"), rep("9100000001", "29/11/2026 12:19"), hdr("TORRES VEGA", a, "FEMENINO", "04/09/1966"), rep("9100000002", "26/11/2026 11:07")],
    { nombre: a + " TORRES VEGA", edad: "60" }, { ageTolerance: 2, today: TODAY }).targetIdxs;
  assert(JSON.stringify(gem("MA. VICTORIA", "MA. VIRGINIA")) === "[1,3]" && JSON.stringify(gem("GRACIELA", "GABRIELA")) === "[1,3]",
    "nombre distinto: nombre de pila parecido (MA. VICTORIA/MA. VIRGINIA, GRACIELA/GABRIELA) → sí");
  assert(JSON.stringify(gem("MARIA JOSE", "MARIA FERNANDA")) === "[3]" && JSON.stringify(gem("ANA SOFIA", "ANA LUISA")) === "[3]",
    "nombre distinto: gemelas del mismo sexo con otro nombre de pila (MARIA JOSE/MARIA FERNANDA, ANA SOFIA/ANA LUISA) → NO");
  const src = fs.readFileSync(new URL("./scraper.js", import.meta.url), "utf8");
  assert(/mismo paciente, nombre distinto en WinLab: \$\{iniciales\(r\.hdrName\)\}/.test(src) && /sel\.nombreDistinto/.test(src), "nombre distinto: la bitácora lo registra con iniciales");
}

// ── Paterno compuesto y variantes de captura del apellido (2 dic 2026, camas 3-164 y 3-154; datos ficticios) ──
{
  // 3-164: «NOMBRE NOMBRE MONTES DE OCA MATERNO». La primaria lee «DE OCA RUIZ»; debe existir «MONTES DE OCA RUIZ» + nombre
  // justo después (retry: exige que el encabezado identifique al objetivo) y el paterno compuesto solo + nombre.
  const c = buildSearchCandidates("PABLO ESTEBAN MONTES DE OCA RUIZ");
  assert(c[0].cognome === "DE OCA RUIZ" && !c[0].nome, "compuesto: la primaria no cambia (sin regresión)");
  assert(c[1].cognome === "MONTES DE OCA RUIZ" && c[1].nome === "PABLO" && c[1].tag === "paterno compuesto + nombre", "compuesto: «MONTES DE OCA RUIZ» + nombre es el 2.º candidato");
  assert(c.some((x) => x.cognome === "MONTES DE OCA" && x.nome === "PABLO" && x.tag === "paterno compuesto solo + nombre"), "compuesto: paterno compuesto solo + nombre");
  assert(c.length <= 7 && c[c.length - 1].tag === "materno-solo + nombre", "compuesto: cabe en los 7 intentos y materno-solo sigue al final");
  assert(patientHeaderMatches("MONTES DE OCA RUIZ PABLO ESTEBAN", "PABLO ESTEBAN MONTES DE OCA RUIZ"), "compuesto: el encabezado de WinLab identifica al objetivo");
  // Otras formas: PONCE DE LEON, DIAZ DE LA ROSA, SAN JUAN, SANTA ANA; con nombre abreviado; DE JESUS como nombre no cuenta.
  const tiene = (n, cog, nome) => buildSearchCandidates(n).some((x) => x.cognome === cog && x.nome === nome);
  assert(tiene("LUIS PONCE DE LEON SOTO", "PONCE DE LEON SOTO", "LUIS"), "compuesto: PONCE DE LEON");
  assert(tiene("ANA DIAZ DE LA ROSA VEGA", "DIAZ DE LA ROSA VEGA", "ANA"), "compuesto: DIAZ DE LA ROSA (DE + artículo)");
  assert(tiene("PEDRO SAN JUAN LOPEZ", "SAN JUAN LOPEZ", "PEDRO"), "compuesto: SAN JUAN");
  assert(tiene("ROSA SANTA ANA LUNA", "SANTA ANA LUNA", "ROSA"), "compuesto: SANTA ANA");
  assert(tiene("MA. ELENA MONTES DE OCA RUIZ", "MONTES DE OCA RUIZ", "MARIA ELENA"), "compuesto: con nombre abreviado (MA. → MARIA) el nombre son las 2 primeras palabras");
  assert(tiene("JOSE DE JESUS MONTES DE OCA RUIZ", "MONTES DE OCA RUIZ", "JOSE") && !tiene("JOSE DE JESUS MONTES DE OCA RUIZ", "JOSE DE JESUS MONTES DE OCA RUIZ", null)
    && !buildSearchCandidates("JOSE DE JESUS MONTES DE OCA RUIZ").some((x) => x.cognome.startsWith("JOSE DE JESUS")), "compuesto: «DE JESUS» del nombre de pila no se toma como apellido");
  assert(deepEq(apellidosCompuestos("MARIA GARCIA DE LA TORRE"), []), "compuesto: materno con partícula al final (GARCIA DE LA TORRE) no genera lectura extra");
  assert(deepEq(apellidosCompuestos("JUAN DE LOS SANTOS PEREZ"), []) && buildSearchCandidates("JUAN DE LOS SANTOS PEREZ")[0].cognome === "DE LOS SANTOS PEREZ", "compuesto: partícula al inicio del paterno (DE LOS SANTOS) ya la resuelve la primaria");
  assert(buildSearchCandidates("ANA DEL VALLE RUIZ")[0].cognome === "DEL VALLE RUIZ" && buildSearchCandidates("JUAN DE LA ROSA PEREZ")[0].cognome === "DE LA ROSA PEREZ", "compuesto: DEL VALLE / DE LA ROSA como paterno, primaria intacta");
  assert(deepEq(buildSearchCandidates("AGUSTIN JAIME MENDOZA GONZALEZ").map((x) => x.tag).filter((t) => /compuesto/.test(t)), []), "compuesto: nombre sin partículas no gana candidatos");
  // Alias con coma: los candidatos del alias van primero y los del censo (con el compuesto) después.
  const ca = buildSearchCandidatesWithAlias("PABLO ESTEBAN MONTES DE OCA RUIZ", "MONTES DE OCA RUIZ, PABLO ESTEBAN");
  assert(ca[0].alias && ca[0].cognome === "MONTES DE OCA RUIZ" && ca[0].nome === "PABLO ESTEBAN", "compuesto: alias «APELLIDOS, NOMBRE» sigue mandando");
}
{
  // Variantes de captura: la más probable primero; un apellido sin RR/LL/Z interna/V/Y/H/Ñ no dispara búsqueda extra.
  assert(varianteApellidoProbable("VILLARREAL VENTURA") === "VILLAREAL VENTURA", "variante: VILLARREAL → VILLAREAL (RR→R) es la más probable");
  const v = variantesApellidos("VILLARREAL VENTURA");
  assert(v.includes("VILARREAL VENTURA") && v.includes("VILLARREAL BENTURA") && v.includes("VIYARREAL VENTURA"), "variante: LL→L, V→B, LL→Y");
  assert(variantesApellidos("VAZQUEZ HUERTA").includes("VASQUEZ HUERTA") && variantesApellidos("VAZQUEZ HUERTA").includes("VAZQUEZ UERTA"), "variante: Z interna→S y H inicial muda");
  assert(variantesApellidos("PEÑA MAYA").includes("PENA MAYA") && variantesApellidos("PEÑA MAYA").includes("PEÑA MALLA"), "variante: Ñ→N y Y→LL entre vocales");
  assert(deepEq(variantesApellidos("PEREZ LOPEZ"), []) && deepEq(variantesApellidos("GOMEZ DIAZ"), []), "variante: -EZ/-AZ final (medio censo) no dispara búsqueda extra");
  const amp = variantesApellidos("PEREZ LOPEZ", { ampliar: true });
  assert(amp.includes("PERES LOPEZ") && amp.includes("PERREZ LOPEZ"), "variante: con «ampliar» (alias sin reportes recientes) Z final→S y R→RR entre vocales");
  assert(variantesApellidos("MORA DE LA ROSA").every((x) => /DE LA/.test(x)), "variante: las partículas no se tocan");
  // Equivalencia de apellidos (en orden, palabra por palabra).
  assert(apellidosEquivalentes("VILLAREAL VENTURA", "VILLARREAL VENTURA") && apellidosEquivalentes("BASQUEZ", "VAZQUEZ") && apellidosEquivalentes("ERRERA LUNA", "HERRERA LUNA")
    && apellidosEquivalentes("CEBALLOS", "CEBAYOS") && apellidosEquivalentes("NUNEZ", "NUÑEZ") && apellidosEquivalentes("MUÑÓZ", "MUÑOZ"), "equivalentes: RR/R, Z/S+V/B, H muda, LL/Y, Ñ/N, acentos");
  assert(!apellidosEquivalentes("VENTURA VILLARREAL", "VILLARREAL VENTURA") && !apellidosEquivalentes("VILLARREAL VENEGAS", "VILLARREAL VENTURA")
    && !apellidosEquivalentes("VILLARREAL", "VILLARREAL VENTURA") && !apellidosEquivalentes("", ""), "equivalentes: otro orden, otro apellido o falta uno → NO");
}
{
  // Regla ESTRICTA de identidad para los bloques de la búsqueda con variante.
  const TODAY = new Date(2026, 11, 2);   // 2 dic 2026
  const ancla = { apellidos: "VILLARREAL VENTURA", nombrePila: "MARIA SOLEDAD", sexo: "F", fnac: "14/03/1940" };
  const ok = { apellidos: "VILLAREAL VENTURA", nombrePila: "MARIA SOLEDAD", sexo: "F", fnac: "14/03/1940" };
  const o = { today: TODAY };
  assert(mismoPacienteVariante(ok, ancla, 86, o) === true, "estricta: misma FNAC, sexo, edad, nombre y apellido con otra captura → sí");
  assert(mismoPacienteVariante({ ...ok, nombrePila: "MA. SOLEDAD" }, ancla, 86, o) === true, "estricta: MA. = MARIA (nombre igual)");
  assert(mismoPacienteVariante({ ...ok, nombrePila: "SOLEDA" }, ancla, 86, o) === true, "estricta: nombre parecido (nombresPilaParecidos) → sí");
  assert(mismoPacienteVariante({ ...ok, fnac: "14/03/1941" }, ancla, 86, o) === false, "estricta: otra FNAC (aunque sea solo el año) → NO");
  assert(mismoPacienteVariante({ ...ok, fnac: "01/01/1940" }, { ...ancla, fnac: "01/01/1940" }, 86, o) === false, "estricta: FNAC comodín 01/01 → NO");
  assert(mismoPacienteVariante({ ...ok, sexo: "M" }, ancla, 86, o) === false && mismoPacienteVariante({ ...ok, sexo: "" }, ancla, 86, o) === false, "estricta: otro sexo o sin sexo → NO");
  assert(mismoPacienteVariante(ok, ancla, null, o) === false && mismoPacienteVariante(ok, ancla, 60, o) === false, "estricta: sin edad en el censo o edad incompatible → NO");
  assert(mismoPacienteVariante({ ...ok, nombrePila: "MARIA FERNANDA" }, ancla, 86, o) === false && mismoPacienteVariante({ ...ok, nombrePila: "ROSA" }, ancla, 86, o) === false, "estricta: otro nombre de pila (gemela) → NO");
  assert(mismoPacienteVariante({ ...ok, apellidos: "VILLARREAL VENEGAS" }, ancla, 86, o) === false && mismoPacienteVariante({ ...ok, apellidos: "VENTURA VILLARREAL" }, ancla, 86, o) === false, "estricta: otro apellido o apellidos invertidos → NO");
  // Generico idéntico (MARIA/MARIA) sí cuenta como «igual» aunque nombresPilaParecidos lo rechace.
  assert(mismoPacienteVariante({ ...ok, nombrePila: "MARIA" }, { ...ancla, nombrePila: "MARIA" }, 86, o) === true && nombresPilaParecidos("MARIA", "MARIA") === false, "estricta: nombre genérico idéntico → sí");
}
{
  // selectTargetRows: (1) devuelve las anclas del bloque aceptado por nombre; (2) con anclasVariante solo entra la regla estricta.
  const TODAY = new Date(2026, 11, 2);
  const hdr = (ap, no, sexo, fnac) => ({ __cells: ["", "", "", ap, no, sexo, fnac], __hasLink: false });
  const rep = (orden, toma) => ({ __cells: ["", "", orden, toma, toma, "CIRUGIA GENERAL"], __hasLink: true });
  const pac = { nombre: "MARIA SOLEDAD VILLARREAL VENTURA", edad: "86", alias: "VILLARREAL VENTURA" };
  const principal = selectTargetRows([hdr("VILLARREAL VENTURA", "MARIA SOLEDAD", "FEMENINO", "14/03/1940"), rep("9200000001", "19/11/2026 08:00")], pac, { today: TODAY });
  assert(deepEq(principal.targetIdxs, [1]) && principal.anclas.length === 1 && principal.anclas[0].fnac === "14/03/1940" && principal.anclas[0].sexo === "F"
    && principal.anclas[0].apellidos === "VILLARREAL VENTURA", "anclas: identidad del bloque aceptado por nombre (apellidos, sexo, FNAC)");
  // Lista de la búsqueda «VILLAREAL VENTURA»: el mismo paciente (labs del 27 y 30/11), un homónimo de apellido con otra FNAC y
  // otro con la misma FNAC pero otro nombre de pila (gemela).
  const lista = [hdr("VILLAREAL VENTURA", "MARIA SOLEDAD", "FEMENINO", "14/03/1940"), rep("9200000002", "30/11/2026 07:10"), rep("9200000003", "27/11/2026 07:05"),
    hdr("VILLAREAL VENTURA", "MARIA SOLEDAD", "FEMENINO", "02/06/1975"), rep("9200000004", "29/11/2026 09:00"),
    hdr("VILLAREAL VENTURA", "ROSA ELENA", "FEMENINO", "14/03/1940"), rep("9200000005", "28/11/2026 09:00")];
  // Si la lista de la variante solo trae a un homónimo con el mismo nombre (otra FNAC), la regla normal lo aceptaría (registro
  // único: el nombre manda, #434); la estricta no.
  const soloHomonimo = [lista[3], lista[4]];
  assert(deepEq(selectTargetRows(soloHomonimo, pac, { today: TODAY }).targetIdxs, [1]) && deepEq(selectTargetRows(soloHomonimo, pac, { today: TODAY, anclasVariante: principal.anclas }).targetIdxs, []),
    "variante: un homónimo de nombre con otra FNAC (que la regla normal tomaría por registro único) NO entra con la regla estricta");
  const v = selectTargetRows(lista, pac, { today: TODAY, anclasVariante: principal.anclas });
  assert(deepEq(v.targetIdxs, [1, 2]), "variante: con anclasVariante solo entran los reportes del mismo paciente (" + JSON.stringify(v.targetIdxs) + ")");
  assert(v.variante.length === 1 && v.variante[0].reportes === 2 && v.anclas.length === 0 && v.nombreDistinto.length === 0, "variante: queda registrado (bloque, reportes) y no encadena anclas");
  assert(deepEq(selectTargetRows(lista, { ...pac, edad: "" }, { today: TODAY, anclasVariante: principal.anclas }).targetIdxs, []), "variante: sin edad en el censo no entra nada");
  // Filas que se unen a la fila del paciente: encabezado + reportes __target, sin homónimos.
  const marcadas = lista.map((r, i) => (v.targetIdxs.includes(i) ? { ...r, __target: true } : r));
  const f = filasDelObjetivo(marcadas);
  assert(f.length === 3 && f[0] === marcadas[0] && f[1].__target && f[2].__target, "filasDelObjetivo: encabezado del bloque + sus reportes __target, sin los homónimos");
  assert(hayReportesRecientes(f, 2, TODAY) === true && hayReportesRecientes([{ ...rep("1", "19/11/2026 08:00"), __target: true }], 2, TODAY) === false
    && hayReportesRecientes([rep("1", "01/12/2026 08:00")], 2, TODAY) === false, "hayReportesRecientes: solo reportes __target de los últimos 2 días");
}
{
  // Integración en scraper.js (sin navegador): una sola búsqueda extra, con tope de tiempo, regla estricta, misma fila,
  // bitácora con iniciales y costo en ms; también cuando el alias encontró el registro pero sin reportes.
  const src = fs.readFileSync(new URL("./scraper.js", import.meta.url), "utf8");
  const fn = src.slice(src.indexOf("async function buscarVarianteApellido"), src.indexOf("// Una sola tentativa de busqueda"));
  assert(fn.length > 0 && (fn.match(/doSingleSearch\(page/g) || []).length === 1, "scraper variante: UNA sola búsqueda extra por paciente");
  assert(/anclasVariante: anclas/.test(fn) && /requireTargetMatch: true/.test(fn) && /anclasVariante: params\.anclasVariante/.test(src), "scraper variante: la búsqueda pasa las anclas a selectTargetRows (regla estricta) y exige objetivo");
  assert(/Math\.min\(deadlineTs \|\| Infinity, t0 \+ WL_VARIANTE_MAX_MS\)/.test(fn) && /WL_VARIANTE_MAX_MS", "15000"/.test(src), "scraper variante: tope de 15 s (configurable) incluido el drill");
  assert(/filasDelObjetivo\(extra\.rows\)/.test(fn) && /out\.rows = \(out\.rows \|\| \[\]\)\.concat\(add\)/.test(fn), "scraper variante: los reportes se unen a la MISMA fila del paciente");
  assert(/\(\$\{ms\} ms\)/.test(fn) && !/\$\{variante\}|\$\{de\}|\$\{paciente\.nombre\}/.test(fn), "scraper variante: bitácora con costo en ms y sin nombres completos");
  assert(/if \(hayReportesRecientes\(last\.rows, 2\)\) return last;/.test(fn) && /ampliar = !!paciente\.alias;/.test(fn), "scraper variante: solo sin reportes recientes; con alias además se amplían las variantes (3-154)");
  assert(/await Promise\.race\(\[busqueda, vencido\]\)/.test(fn) && /restante < WL_VARIANTE_MAX_MS \+ 15000/.test(fn), "scraper variante: carrera con el tope (Promise.race) y margen de 15 s antes del deadline");
  assert((src.match(/await buscarVarianteApellido\(page, searchUrl, paciente, last, anclas/g) || []).length === 2, "scraper variante: se intenta tras encontrar al objetivo y cuando el registro identificado no trajo reportes");
  assert(/res\.variante \? "mismo paciente con el apellido capturado distinto/.test(src), "scraper variante: queda en winlab_match.detalle");
}

// ── Variante de apellido: tope DURO y disparo solo sin reportes recientes (2 dic 2026, segunda vuelta; datos ficticios) ──
// Ejecuta el código REAL de buscarVarianteApellido (extraído de scraper.js) con un doSingleSearch simulado y el tiempo a
// escala (tope 200 ms; el margen fijo de 15 s se simula con deadlines relativos a él). Antes del arreglo, una búsqueda que no respeta el tope (página de WinLab lenta:
// goto/networkidle tienen sus propios timeouts) colgaba al paciente hasta el timeout duro y perdía lo ya capturado.
{
  const src = fs.readFileSync(new URL("./scraper.js", import.meta.url), "utf8");
  const fnSrc = src.slice(src.indexOf("async function buscarVarianteApellido"), src.indexOf("// Una sola tentativa de busqueda"));
  const L = await import("./lib.js");
  const MAX = 200, MARGEN = 15000;
  const silencio = { log() {}, error() {} };
  const mk = (doSingleSearch) => new Function("L", "doSingleSearch", "WL_VARIANTE", "WL_VARIANTE_MAX_MS", "console",
    "const { parseCensusAge, hayReportesRecientes, variantesApellidos, apellidosEquivalentes, extractApellidos, iniciales, filasDelObjetivo, juntarPaginas } = L;\n"
    + fnSrc + "\nreturn buscarVarianteApellido;")(L, doSingleSearch, 1, MAX, silencio);
  const dmyHace = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`; };
  const repo = (orden, toma) => ({ __cells: ["", "", orden, toma + " 08:00", toma + " 09:00", "CG"], __hasLink: true, __target: true });
  const pacV = { nombre: "MARIA SOLEDAD VILLARREAL VENTURA", edad: "86" };
  const anclaV = [{ apellidos: "VILLARREAL VENTURA", nombrePila: "MARIA SOLEDAD", sexo: "F", fnac: "14/03/1940" }];
  const pacH = { nombre: "JUAN HERNANDEZ VAZQUEZ", edad: "70" };
  const anclaH = [{ apellidos: "HERNANDEZ VAZQUEZ", nombrePila: "JUAN", sexo: "M", fnac: "05/06/1956" }];
  const viejo = () => ({ rows: [repo("9000001", dmyHace(10))], noResults: false });
  const reciente = () => ({ rows: [repo("9000002", dmyHace(0))], noResults: false });
  // Contador de llamadas y búsquedas simuladas.
  const contar = (impl) => { const f = (...a) => { f.n++; f.args = a; return impl(...a); }; f.n = 0; return f; };
  const nunca = () => new Promise(() => {});                                  // WinLab colgado: ni goto responde
  const lenta = () => new Promise((r) => setTimeout(() => r({ rows: [], noResults: true }), 35 * MAX));
  const carrera = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout duro del paciente")), ms))]);

  // T1: búsqueda colgada → a los ~MAX ms devuelve lo ya capturado, sin error y antes del timeout duro del paciente.
  for (const [nom, impl] of [["colgada", nunca], ["lenta (35× el tope)", lenta]]) {
    const s1 = contar(impl), last = viejo(), t0 = Date.now();
    const r = await carrera(mk(s1)({}, "", pacV, last, anclaV, ["VILLARREAL VENTURA + MARIA SOLEDAD"], Date.now() + MARGEN + 20 * MAX, {}), 5 * MAX).then((x) => x, (e) => e);
    const ms = Date.now() - t0;
    assert(s1.n === 1 && !(r instanceof Error) && r === last && r.rows.length === 1 && ms < 3 * MAX,
      `variante tope DURO: búsqueda ${nom} → devuelve los reportes ya capturados a los ~${MAX} ms (tardó ${ms} ms${r instanceof Error ? "; " + r.message : ""})`);
  }
  // T2: la búsqueda que falla devuelve lo capturado sin error.
  {
    const s2 = contar(() => Promise.reject(new Error("Navigation failed")));
    const last = viejo();
    const r = await mk(s2)({}, "", pacV, last, anclaV, [], Date.now() + MARGEN + 20 * MAX, {}).then((x) => x, (e) => e);
    assert(s2.n === 1 && r === last && r.rows.length === 1, "variante: un error de WinLab devuelve lo ya capturado (sin error)");
  }
  // T3: margen. Con restante < tope + margen no arranca; con restante suficiente sí.
  {
    const s3 = contar(nunca);
    const last = viejo();
    const r = await carrera(mk(s3)({}, "", pacV, last, anclaV, [], Date.now() + MAX + MARGEN / 2, {}), 5 * MAX).then((x) => x, (e) => e);
    assert(s3.n === 0 && r === last, "variante: sin margen (restante < WL_VARIANTE_MAX_MS + 15 s) no se arranca la búsqueda");
    const s3b = contar(() => Promise.resolve({ rows: [], noResults: true }));
    await mk(s3b)({}, "", pacV, viejo(), anclaV, [], Date.now() + MAX + 2 * MARGEN, {});
    assert(s3b.n === 1 && s3b.args[4] <= Date.now() + MAX, "variante: con margen suficiente se busca, con soft-deadline = tope");
  }
  // T4: disparo SOLO sin reportes recientes del objetivo (con o sin alias).
  {
    const casos = [
      ["VILLARREAL con labs de hoy, sin alias", pacV, anclaV, reciente(), 0],
      ["VILLARREAL con labs de hoy, con alias", { ...pacV, alias: "VILLARREAL VENTURA, MARIA SOLEDAD" }, anclaV, reciente(), 0],
      ["HERNANDEZ VAZQUEZ (H/Z) con labs de hoy", pacH, anclaH, reciente(), 0],
      ["HERNANDEZ VAZQUEZ con labs de ayer", pacH, anclaH, { rows: [repo("9000003", dmyHace(1))], noResults: false }, 0],
      ["VILLARREAL solo con labs de hace 10 d (registro partido)", pacV, anclaV, viejo(), 1],
      ["VILLARREAL identificado sin reportes", pacV, anclaV, { rows: [], noResults: true }, 1],
      ["HERNANDEZ VAZQUEZ solo con labs de hace 10 d", pacH, anclaH, viejo(), 1],
    ];
    for (const [nom, pac, an, last, esperado] of casos) {
      const s4 = contar(() => Promise.resolve({ rows: [], noResults: true }));
      await mk(s4)({}, "", pac, last, an, [], Date.now() + MARGEN + 20 * MAX, {});
      assert(s4.n === esperado, `variante disparo: ${nom} → ${esperado ? "UNA búsqueda" : "sin búsqueda"} (hizo ${s4.n})`);
    }
    // Varias corridas de un censo con apellidos comunes (H/Z/V) y labs recientes: cero búsquedas extra.
    const comunes = ["HERNANDEZ LOPEZ", "VAZQUEZ PEREZ", "VEGA RAMIREZ", "GONZALEZ HERRERA", "HUERTA VALDEZ", "ZAVALA SOSA"];
    const s5 = contar(() => Promise.resolve({ rows: [], noResults: true }));
    for (let corrida = 0; corrida < 3; corrida++) for (const ap of comunes)
      await mk(s5)({}, "", { nombre: "PEDRO " + ap, edad: "70" }, reciente(), [{ apellidos: ap, nombrePila: "PEDRO", sexo: "M", fnac: "05/06/1956" }], [], Date.now() + MARGEN + 20 * MAX, {});
    assert(s5.n === 0, `variante: 3 corridas × ${comunes.length} apellidos comunes con H/Z/V y labs recientes → 0 búsquedas extra (hizo ${s5.n})`);
  }
  // T5: dentro del tope, los reportes del registro con la variante se unen a la misma fila.
  {
    const nuevo = repo("9000009", dmyHace(1));
    const s6 = contar(() => Promise.resolve({ rows: [nuevo], noResults: false, reusedValores: 0 }));
    const last = viejo();
    const r = await mk(s6)({}, "", pacV, last, anclaV, [], Date.now() + MARGEN + 20 * MAX, {});
    assert(r.rows.length === 2 && r.rows[1] === nuevo && r.variante && r.variante.reportes === 1, "variante: dentro del tope, +1 reporte en la misma fila");
  }
  // T6 (verificación 2 dic 2026): ancla identificada SIN reportes (todo quedó en el registro con la variante). La fila debe
  // llevar el encabezado del ancla (formato WinLab) antes del bloque de la variante; si no, la app no tiene ancla y lo descarta.
  {
    const hdrVar = { "APELLIDOS COMPLETOS": "VILLAREAL VENTURA", NOMBRE: "MARIA SOLEDAD", SEXO: "FEMENINO", "FECHA DE NAC.": "14/03/1940",
      __cells: ["", "", "1", "VILLAREAL VENTURA", "MARIA SOLEDAD", "FEMENINO", "14/03/1940"], __hasLink: false };
    const nuevo = repo("9000010", dmyHace(1));
    const s7 = contar(() => Promise.resolve({ rows: [hdrVar, nuevo], noResults: false, reusedValores: 0 }));
    const r = await mk(s7)({}, "", pacV, { rows: [], noResults: true }, anclaV, [], Date.now() + MARGEN + 20 * MAX, {});
    const h0 = r && r.rows && r.rows[0];
    assert(h0 && h0.__anclaSinReportes === true && h0.__cells[3] === "VILLARREAL VENTURA" && h0.__cells[4] === "MARIA SOLEDAD"
      && h0.__cells[5] === "FEMENINO" && h0.__cells[6] === "14/03/1940" && r.rows.includes(nuevo) && r.noResults === false,
      "variante con ancla SIN reportes: la fila lleva el encabezado del ancla (apellidos, nombre, FEMENINO, FNAC) + el bloque de la variante");
  }
}

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
