// ═══════════════════════════════════════════════════════════════════════
// piso-libro · WinLab RPA scraper
//   - Login determinista (waitForSelector + waitForLoadState)
//   - Mapeo dinamico de columnas (header -> indices)
//   - Agrupacion patient-header (FEMENINO/MASCULINO) + filas hijas
//   - Upsert masivo unico a Supabase (1 round-trip HTTP)
//   - Falla con process.exit(1) si: login KO, tabla ausente, 0 filas,
//     o respuesta Supabase no-2xx -> el Action queda en rojo y GitHub
//     dispara el correo automatico de "workflow failed".
// ═══════════════════════════════════════════════════════════════════════

import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
import { N, todayISO, isAllowedEsp, esServicioSinRobot, formatDate as _formatDate, daysAgo, dedupRecords,
         isMenuTableText, isFormTableText, isNoResultsText, isIrrelevantTable,
         isMeaningfulReportRow, extractApellidos, buildSearchCandidates, buildSearchCandidatesWithAlias, normExp,
         selectTargetRows, reportKey, indexParsedReportes, mergeReportesPreservingValores, reportesFueraDeLista, juntarPaginas, parsedEsMejor, looksLikeCultureReport,
         conTope, esNavegacionPasajera, esNavegadorCaido, iniciales, expOculto, instalarLogSeguro, parseObjetivo, firmaFilaLabs,
         variantesApellidos, apellidosEquivalentes, filasDelObjetivo, hayReportesRecientes, parseCensusAge } from "./lib.js";
import { parsePdfToReport, findPdfFrameUrl, extractCultureFromText, extractLabValuesFromText, extractLabReportFromText, CULTURE_PARSER_VERSION } from "./pdf-extract.js";
import { orderDrillCandidates, isPendingCulture, isCultureInProcess } from "./drill-order.js";
// Bitácora pública: ningún nombre de paciente sale a GitHub Actions (ver instalarLogSeguro en lib.js).
instalarLogSeguro();

// ── ENV (todo via process.env, cero hard-code) ─────────────────────────
const ENV = (k, def) => {
  const v = process.env[k];
  if (v === undefined || v === "") {
    if (def === undefined) {
      console.error(`[FATAL] Falta variable de entorno: ${k}`);
      process.exit(1);
    }
    return def;
  }
  return v;
};

const WINLAB_URL             = ENV("WINLAB_URL");
const WINLAB_USER            = ENV("WINLAB_USER");
const WINLAB_PASS            = ENV("WINLAB_PASS");
const WINLAB_RESULTS_URL     = ENV("WINLAB_RESULTS_URL", "");
// Selectores que cubren los 2 forms tipicos de WinLab (header oculto + body visible).
// setField() resuelve el match VISIBLE entre los candidatos, asi nunca se llena el oculto.
const WINLAB_USER_SELECTOR   = ENV("WINLAB_USER_SELECTOR", '#txtUserName, #txtUsuario, #txtUser, input[name="txtUserName"], #Intestazione_TextBox1, input[name="Intestazione$TextBox1"], input[type="text"]:not([type="hidden"])');
const WINLAB_PASS_SELECTOR   = ENV("WINLAB_PASS_SELECTOR", '#txtPassword, #txtContrasena, #txtPass, input[name="txtPassword"], #Intestazione_TextBox2, input[name="Intestazione$TextBox2"], input[type="password"]');
const WINLAB_SUBMIT_SELECTOR = ENV("WINLAB_SUBMIT_SELECTOR", '#btnLogin, #btnEntrar, #btnAcceder, #btnAceptar, input[name="btnLogin"], #Intestazione_ImageButton1, input[name="Intestazione$ImageButton1"], #Intestazione_Button1, input[name="Intestazione$Button1"], button[type="submit"], input[type="submit"], input[type="image"]');
const WINLAB_TABLE_SELECTOR  = ENV("WINLAB_TABLE_SELECTOR", "table");
const WINLAB_LOGGED_SELECTOR = ENV("WINLAB_LOGGED_SELECTOR", "");
const WINLAB_NEXT_SELECTOR   = ENV("WINLAB_NEXT_SELECTOR", "");
const WINLAB_MAX_PAGES       = parseInt(ENV("WINLAB_MAX_PAGES", "30"), 10);
const NAV_TIMEOUT_MS         = parseInt(ENV("NAV_TIMEOUT_MS", "45000"), 10);
const SEL_TIMEOUT_MS         = parseInt(ENV("SEL_TIMEOUT_MS", "20000"), 10);

const SUPABASE_URL            = ENV("SUPABASE_URL");
const SUPABASE_SERVICE_KEY    = ENV("SUPABASE_SERVICE_KEY");
const SUPABASE_TABLE          = ENV("SUPABASE_TABLE", "winlab_labs");
const SUPABASE_CONFLICT       = ENV("SUPABASE_ON_CONFLICT", "exp,fecha");
const SUPABASE_CENSO_TABLE    = ENV("SUPABASE_CENSO_TABLE", "patients");
const SUPABASE_CENSO_SELECT   = ENV("SUPABASE_CENSO_SELECT", "id,cama,exp,nombre,esp,edad");
// Tabla con el resultado de la búsqueda por paciente (oct 2026): la app muestra "el robot no
// encontró a este paciente", qué buscó y los nombres parecidos que vio, para fijar el alias.
const SUPABASE_MATCH_TABLE    = ENV("SUPABASE_MATCH_TABLE", "winlab_match");
// Corrida dirigida a uno o varios expedientes (coma): la pide la app con "🔎 Buscar ahora".
// Con objetivo no aplica la cobertura mínima (1 paciente sin labs no es una corrida fallida).
// Corrida dirigida: «ID-<uuid>» (id del paciente en la base, lo que manda la app desde el 27 oct 2026: el dato de la
// corrida es público y un uuid no identifica a nadie) o expedientes (como antes).
const _WL_OBJETIVO = parseObjetivo(ENV("WL_TARGET_EXP", ""));
const WL_TARGET_IDS           = _WL_OBJETIVO.ids;
const WL_TARGET_EXP           = _WL_OBJETIVO.exps.concat(WL_TARGET_IDS.map((id) => "ID-" + id));

// Dry-run: recorre todo el flujo de WinLab (login → búsqueda → drill-down)
// pero NO escribe en Supabase. Actívalo con DRY_RUN=1 o el argumento --dry-run.
const DRY_RUN = ENV("DRY_RUN", "0") === "1"
  || ENV("DRY_RUN", "").toLowerCase() === "true"
  || process.argv.includes("--dry-run");

// Selectores del formulario de busqueda WinLab (descubiertos via explorador).
const WL_SEARCH_EXP_SEL         = ENV("WL_SEARCH_EXP_SEL", "#pnlMain_pnlPaziente_txtCodicePaziente");
const WL_SEARCH_COGNOME_SEL     = ENV("WL_SEARCH_COGNOME_SEL", "#pnlMain_pnlPaziente_txtCognome");
const WL_SEARCH_NOME_SEL        = ENV("WL_SEARCH_NOME_SEL", "#pnlMain_pnlPaziente_txtNome");
const WL_SEARCH_FECHA_DE_SEL    = ENV("WL_SEARCH_FECHA_DE_SEL", "#pnlMain_pnlReferti_txtDataRefertoDa");
const WL_SEARCH_FECHA_A_SEL     = ENV("WL_SEARCH_FECHA_A_SEL", "#pnlMain_pnlReferti_txtDataRefertoA");
const WL_SEARCH_BTN_SEL         = ENV("WL_SEARCH_BTN_SEL", "#Intestazione_DBToolbar_pnlCerca_btnCerca");
const WL_SEARCH_CLEAR_SEL       = ENV("WL_SEARCH_CLEAR_SEL", "#Intestazione_DBToolbar_pnlPulisci_btnPulisci");
// Selector de la pestaña "Por Temporalidad" de WinLab. Cuando está configurado
// el scraper hace clic en ella antes de llenar el formulario de fechas+apellido.
// Ejemplo: "#TabTemporalidad a, .tab-temporalidad, li[data-tab='fecha'] a"
const WL_TEMPORALIDAD_TAB_SEL   = ENV("WL_TEMPORALIDAD_TAB_SEL", "");
const WL_LOOKBACK_DAYS          = parseInt(ENV("WL_LOOKBACK_DAYS", "30"), 10);  // ventana amplia (fallback si el profilo falla)
const WL_DATE_FORMAT            = ENV("WL_DATE_FORMAT", "dd/MM/yyyy");
// Dropdown "Profilo Consultazione" — WinLab requiere seleccionarlo para que
// los filtros de fecha apliquen. Valores: "AYER Y HOY" | "HOY" | "SEMANA" | "MES".
// Si está vacío, se omite (compatible con instalaciones de WinLab que no lo tengan).
const WL_PROFILO_SEL            = ENV("WL_PROFILO_SEL", "#pnlMain_cboProfiloConsultazioneRichiesteRicerca");
// 24 jun 2026 — Gera: "todos deben tener AL MENOS los últimos labs registrados, aunque no
// sean los más recientes". "AYER Y HOY" (2 días) dejaba SIN labs a quien no tuvo estudios en
// las últimas 48h (26/39 con NINGUN REGISTRO). "MES" amplía la ventana a ~30 días → captura el
// último set de cada paciente. El drill sigue topado a WL_DRILLDOWN_MAX (más recientes primero),
// así que el costo por paciente NO crece por la ventana. Si "MES" no es opción válida del
// dropdown, hay fallback a rango manual amplio (ver doSingleSearchInner).
const WL_PROFILO_VALUE          = ENV("WL_PROFILO_VALUE", "MES");
const WL_PER_PATIENT_TIMEOUT    = parseInt(ENV("WL_PER_PATIENT_TIMEOUT", "30000"), 10);
const WL_DRILLDOWN              = parseInt(ENV("WL_DRILLDOWN", "1"), 10);          // 0 = solo lista, 1 = clickear cada reporte
// max reportes drilleados por paciente. SUBIDO 2→12 (14 jun 2026): WinLab guarda
// CADA panel (BIOMETRIA, QUIMICA SANGUINEA, PRUEBAS DE FUNCION HEPATICA, coags,
// gases...) como un REFERTO SEPARADO. Con tope 2 solo se drilleaban los 2 refertos
// de BH más recientes → la QS y la hepática NUNCA se capturaban (el usuario las hacía
// a mano). El targeting ya limita los drills a los reportes DEL OBJETIVO en el rango
// AYER+HOY, así que 12 cubre BH+QS+hepática(+coags/gases) de 2 días sin drillear
// homónimos. Costo: más drills = scraper más lento (completitud > velocidad, por
// pedido explícito). Tuneable por env WL_DRILLDOWN_MAX si hace falta más/menos.
// Saneado (oct 2026): una env mal puesta ("abc", vacía, negativa) vuelve al 12 por defecto, así el
// drill del objetivo (drill-order.js) y el fallback legacy comparten el mismo tope y ninguno queda
// en 0 drills ni "sin tope" por accidente.
const WL_DRILLDOWN_MAX          = (() => { const n = parseInt(ENV("WL_DRILLDOWN_MAX", "12"), 10); return Number.isFinite(n) && n >= 0 ? n : 12; })();     // max reportes/paciente
// Guarda de edad (oct 2026): un bloque cuyo encabezado coincide por nombre pero cuya
// |edad WinLab − edad censo| supera la tolerancia NO es el objetivo (homónimo de nombre
// completo). Corrida #386: 8 bloques en 7 camas con labs de otra persona. Ver lib.js.
const WL_AGE_TOLERANCE_YEARS    = parseInt(ENV("WL_AGE_TOLERANCE_YEARS", "2"), 10);
// Fallback ciego ("primeros N" cuando ningún encabezado identifica al objetivo). APAGADO
// por defecto: drillear a ciegas mete labs de homónimos en la tarjeta equivocada.
const WL_BLIND_FALLBACK         = parseInt(ENV("WL_BLIND_FALLBACK", "0"), 10);
// Búsqueda extra con VARIANTE de captura del apellido (2 dic 2026, cama 3-154: «VILLARREAL»/«VILLAREAL»). Una sola por
// paciente y con tope de tiempo (búsqueda + drill de lo nuevo); WL_VARIANTE=0 la apaga. Ver buscarVarianteApellido.
const WL_VARIANTE               = parseInt(ENV("WL_VARIANTE", "1"), 10);
const WL_VARIANTE_MAX_MS        = (() => { const n = parseInt(ENV("WL_VARIANTE_MAX_MS", "15000"), 10); return Number.isFinite(n) && n > 0 ? n : 15000; })();
// Flush incremental (oct 2026): upsert cada N pacientes (y al abortar/SIGTERM) en vez de un
// único upsert al final — un timeout del job a los 85-90 min perdía la corrida COMPLETA.
const WL_FLUSH_EVERY            = Math.max(1, parseInt(ENV("WL_FLUSH_EVERY", "5"), 10) || 5);
// Cobertura mínima (fracción del censo con labs) para considerar la corrida exitosa; por
// debajo el proceso termina con código ≠ 0 para que GitHub avise por correo.
const WL_MIN_COVERAGE           = Number.isFinite(parseFloat(ENV("WL_MIN_COVERAGE", "0.5"))) ? parseFloat(ENV("WL_MIN_COVERAGE", "0.5")) : 0.5;
const WL_DRILLDOWN_TIMEOUT      = parseInt(ENV("WL_DRILLDOWN_TIMEOUT", "20000"), 10);
// Pausa entre pacientes (ms) para no saturar WinLab con requests rapidos.
// WinLab throttlea/resetea la conexion si recibe demasiadas busquedas seguidas.
const WL_INTER_PATIENT_DELAY_MS = parseInt(ENV("WL_INTER_PATIENT_DELAY_MS", "5000"), 10);
// Robot congelado (27 oct 2026): dos corridas se quedaron ~55 min sin avanzar tras un error de WinLab, hasta que GitHub
// las cortó. Ninguna operación del navegador queda sin tope: abrir o cerrar la pestaña del paciente (15 s), guardar en
// Supabase (90 s). Si el navegador no responde, se guarda lo capturado, se reinicia (entra otra vez a WinLab) y se
// sigue con el siguiente paciente; como mucho WL_MAX_REINICIOS veces por corrida.
const WL_PAGE_OP_MS       = parseInt(ENV("WL_PAGE_OP_MS", "15000"), 10);
const WL_FLUSH_TOPE_MS    = parseInt(ENV("WL_FLUSH_TOPE_MS", "90000"), 10);
const WL_REINICIO_TOPE_MS = parseInt(ENV("WL_REINICIO_TOPE_MS", "180000"), 10);
const WL_MAX_REINICIOS    = parseInt(ENV("WL_MAX_REINICIOS", "3"), 10);
// Pestañas que abre el propio robot: el «page» del contexto que llega mientras se abren no es la ventana de un reporte
// (un drill abandonado por tiempo ya no puede quedarse con la pestaña del paciente siguiente).
let _abriendoPestanaPropia = 0;
async function abrirPestana(ctx) {
  _abriendoPestanaPropia++;
  try { return await conTope(ctx.newPage(), WL_PAGE_OP_MS, "abrir la pestaña del paciente"); }
  finally { _abriendoPestanaPropia--; }
}

// Flag para mostrar diagnóstico __cells solo una vez por ejecución.
let _firstCellsDumped = false;
// Flag para volcar las opciones del dropdown de perfil temporal solo una vez.
let _profiloOptsDumped = false;

// ── Helpers ────────────────────────────────────────────────────────────
// Wrapper local para fechas con el formato configurado por env.
const formatDate = (date) => _formatDate(date, WL_DATE_FORMAT);

// Resuelve el primer match VISIBLE entre todos los candidatos del selector.
// Si ninguno es visible, regresa el primero attached. Esto es CRITICO en WinLab
// porque la pagina tiene 2 forms de login (header oculto + body visible) y
// con .first() llenabamos el oculto.
async function pickVisible(page, selector) {
  const all = page.locator(selector);
  const total = await all.count();
  for (let i = 0; i < total; i++) {
    const el = all.nth(i);
    if (await el.isVisible().catch(() => false)) return { el, idx: i, total };
  }
  return { el: all.first(), idx: -1, total };
}

// WinLab usa ASP.NET AJAX UpdatePanel: el click "Busca" NO navega, solo
// hace un partial postback (XMLHttpRequest). domcontentloaded resuelve
// inmediatamente porque la URL no cambia.
//
// Esperar correctamente requiere:
//   1) networkidle (500ms sin trafico XHR)
//   2) Sys.WebForms.PageRequestManager.get_isInAsyncPostBack() === false
async function waitForAspNetReady(page, timeout = 15000) {
  try {
    await page.waitForLoadState("networkidle", { timeout });
  } catch (_) { /* networkidle puede colgarse en SPAs ruidosas */ }
  try {
    await page.waitForFunction(
      () => {
        if (typeof window.Sys === "undefined" || !window.Sys.WebForms) return true;
        const prm = window.Sys.WebForms.PageRequestManager.getInstance();
        return !prm || !prm.get_isInAsyncPostBack();
      },
      { timeout: 5000 }
    );
  } catch (_) { /* si Sys no existe tras 5s, asumimos que ya termino */ }
}

// Fill robusto: 1) prefiere visible, 2) fill force, 3) fallback JS via descriptor.
async function setField(page, selector, value, label) {
  const { el, idx, total } = await pickVisible(page, selector);
  console.log(`       ${label}: ${total} matches, usando indice ${idx >= 0 ? idx + " (visible)" : "0 (ninguno visible)"}`);
  await el.waitFor({ state: "attached", timeout: SEL_TIMEOUT_MS });
  try {
    await el.fill(value, { force: true, timeout: 5000 });
    return;
  } catch (e) {
    console.log(`       (fill normal fallo en ${label}: ${e.message.split("\n")[0]} -> JS fallback)`);
  }
  // Fallback JS: ubica el mismo elemento por indice y setea via descriptor.
  await page.evaluate(([sel, val, i]) => {
    const list = document.querySelectorAll(sel);
    const target = i >= 0 && list[i] ? list[i] : list[0];
    if (!target) throw new Error("No element for " + sel);
    const proto = window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(target, val);
    target.dispatchEvent(new Event("input",  { bubbles: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
  }, [selector, value, idx]);
}

// ── 1. LOGIN ───────────────────────────────────────────────────────────
async function login(page) {
  console.log(`[1/5] Login -> ${WINLAB_URL}`);
  await page.goto(WINLAB_URL, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });

  // Diagnostico: mapear todos los inputs presentes en la pagina (visibles u ocultos).
  const inputs = await page.evaluate(() =>
    Array.from(document.querySelectorAll("input")).map((i) => ({
      id: i.id || null,
      name: i.name || null,
      type: i.type || null,
      visible: !!(i.offsetParent || i.getClientRects().length),
    }))
  );
  // Sin truncar para no perder ningun campo en logs.
  console.log(`       Inputs en pagina (${inputs.length}):`, JSON.stringify(inputs));

  // Tambien volcamos botones/submit visibles para diagnostico.
  const buttons = await page.evaluate(() =>
    Array.from(document.querySelectorAll('button, input[type="submit"], input[type="image"], input[type="button"]')).map((b) => ({
      id: b.id || null,
      name: b.name || null,
      type: b.type || b.tagName.toLowerCase(),
      value: b.value || null,
      text: (b.innerText || "").trim().slice(0, 40) || null,
      visible: !!(b.offsetParent || b.getClientRects().length),
    }))
  );
  console.log(`       Botones en pagina (${buttons.length}):`, JSON.stringify(buttons));

  await setField(page, WINLAB_USER_SELECTOR, WINLAB_USER, "user");
  await setField(page, WINLAB_PASS_SELECTOR, WINLAB_PASS, "pass");

  const { el: submit, idx: subIdx, total: subTotal } = await pickVisible(page, WINLAB_SUBMIT_SELECTOR);
  console.log(`       submit: ${subTotal} matches, usando indice ${subIdx >= 0 ? subIdx + " (visible)" : "0 (ninguno visible)"}`);
  await submit.waitFor({ state: "attached", timeout: SEL_TIMEOUT_MS });

  // Click + esperar navegacion. Fallback JS si force falla.
  let clicked = false;
  try {
    await Promise.all([
      page.waitForLoadState("domcontentloaded", { timeout: NAV_TIMEOUT_MS }),
      submit.click({ force: true, timeout: 5000 }),
    ]);
    clicked = true;
  } catch (e) {
    console.log(`       (click normal fallo: ${e.message.split("\n")[0]} -> JS fallback)`);
  }
  if (!clicked) {
    await Promise.all([
      page.waitForLoadState("domcontentloaded", { timeout: NAV_TIMEOUT_MS }),
      page.evaluate(([sel, i]) => {
        const list = document.querySelectorAll(sel);
        const target = i >= 0 && list[i] ? list[i] : list[0];
        if (!target) throw new Error("No submit for " + sel);
        if (typeof target.click === "function") target.click();
        else target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      }, [WINLAB_SUBMIT_SELECTOR, subIdx]),
    ]);
  }

  // Verificacion determinista: el campo password ya no debe estar attached.
  const stillOnLogin = await page.locator(WINLAB_PASS_SELECTOR).count();
  if (stillOnLogin > 0) {
    throw new Error("Login fallido: el campo password sigue presente tras submit. Revisa credenciales o WINLAB_LOGGED_SELECTOR.");
  }
  if (WINLAB_LOGGED_SELECTOR) {
    await page.locator(WINLAB_LOGGED_SELECTOR).first().waitFor({ state: "visible", timeout: SEL_TIMEOUT_MS });
  }
  console.log("       OK login.");
}

// ── 2. CARGAR CENSO DESDE SUPABASE ─────────────────────────────────────
// Lee la tabla `patients` (mismo Supabase que la PWA) y filtra por especialidad
// quirurgica con la misma logica que el tampermonkey existente.
async function loadCenso(supa) {
  console.log(`[2/5] Leyendo censo de Supabase tabla="${SUPABASE_CENSO_TABLE}" select="${SUPABASE_CENSO_SELECT}"...`);
  const { data, error } = await supa
    .from(SUPABASE_CENSO_TABLE)
    .select(SUPABASE_CENSO_SELECT);
  if (error) throw new Error(`Lectura de censo fallo: ${error.message}`);

  const total = data?.length || 0;
  // NCX y Urología fuera (7 nov 2026): ni labs ni cultivos. Se registra por cama, sin nombres.
  const sinRobot = (data || []).filter((p) => esServicioSinRobot(p.esp));
  let filtrados = (data || []).filter((p) => isAllowedEsp(p.esp) && !esServicioSinRobot(p.esp));
  console.log(`       Censo total=${total}, despues de filtro especialidad=${filtrados.length}`);
  if (sinRobot.length) console.log(`       NCX/Urología: el robot no revisa este servicio · ${sinRobot.length} cama(s) omitida(s): ${sinRobot.map((p) => p.cama || "?").join(", ")}`);
  const esObjetivo = (p) => WL_TARGET_EXP.includes(normExp(p.exp)) || WL_TARGET_IDS.includes(String(p.id || "").toLowerCase());
  if (!filtrados.length) {
    // Una corrida dirigida a un paciente de NCX/Urología no es una falla: termina limpia más abajo.
    if (WL_TARGET_EXP.length && sinRobot.some(esObjetivo)) {
      console.log("       [objetivo] es de NCX/Urología: el robot no revisa labs ni cultivos de ese servicio; nada que hacer.");
      process.exit(0);
    }
    throw new Error(`Censo vacio o sin pacientes que revisar (NCX/Urología no se revisan). Revisa la columna 'esp' en ${SUPABASE_CENSO_TABLE}.`);
  }
  // Corrida dirigida (oct 2026): solo los expedientes pedidos.
  if (WL_TARGET_EXP.length) {
    filtrados = filtrados.filter(esObjetivo);
    if (!filtrados.length && sinRobot.some(esObjetivo)) {
      console.log("       [objetivo] es de NCX/Urología: el robot no revisa labs ni cultivos de ese servicio; nada que hacer.");
      process.exit(0);
    }
    console.log(`       [objetivo] ${WL_TARGET_EXP.map((t) => (/^ID-/.test(t) ? "id …" + t.slice(-6) : "exp " + expOculto(t))).join(", ")} → ${filtrados.length} paciente(s) del censo`);
    if (!filtrados.length) {
      console.log("       [objetivo] ninguno de esos expedientes está en el censo; nada que hacer.");
      process.exit(0);
    }
  }
  // Alias "nombre en WinLab" fijado desde la app (notes.checklist.winlab_alias): se busca PRIMERO.
  try {
    const ids = filtrados.map((p) => p.id).filter(Boolean);
    if (ids.length) {
      const { data: al, error: e2 } = await supa.from("notes").select("patient_id, alias:checklist->>winlab_alias").in("patient_id", ids);
      if (e2) throw e2;
      const byId = new Map((al || []).map((r) => [r.patient_id, String(r.alias || "").trim()]));
      let n = 0;
      for (const p of filtrados) { const a = byId.get(p.id); if (a) { p.alias = a; n++; } }
      console.log(`       Alias de WinLab fijados en la app: ${n} paciente(s)`);
    }
  } catch (e) {
    console.log(`       (alias de WinLab no disponibles: ${e && e.message || e})`);
  }
  return filtrados;
}

// ── 3. UBICAR LA PANTALLA DE BUSQUEDA ─────────────────────────────────
// Captura la URL post-login (que es la pantalla de busqueda) para volver
// a ella entre paciente y paciente sin perder sesion.
async function captureSearchUrl(page) {
  const explicit = WINLAB_RESULTS_URL || "";
  const url = explicit || page.url();
  console.log(`[3/5] Pantalla de busqueda: ${url}`);
  return url;
}

// ── 4. BUSQUEDA + SCRAPE POR PACIENTE ─────────────────────────────────
// Escalera de candidatos (jul 2026): la búsqueda primaria (apellidos = últimas 2 palabras,
// Ñ preservada) + retries SOLO cuando la anterior dio NINGUN REGISTRO (respuesta rápida,
// sin drill). Cubre los 4 modos de fallo reales: Ñ tecleada como N en WinLab, apellido
// extranjero de 3 palabras (ZAKHIA EL DOVAIHY), nombre invertido en la hoja (MARQUEZ
// VALLEJO JUAN JOSE) y 2-palabras invertido. Ver buildSearchCandidates en lib.js.
//
// SEGURIDAD ANTI-HOMÓNIMO: los retries (candidato >0) exigen identificación POSITIVA del
// objetivo por fila-encabezado (requireTargetMatch) — si la lista trae solo homónimos, se
// descarta y se prueba el siguiente candidato. NUNCA drill a ciegas en un retry. (El
// fallback ciego de jun 2026 con apellido único saturó memoria y colapsó el navegador —
// corrida 27665440228; esta escalera usa términos de 2+ palabras y drill solo-objetivo.)
async function searchAndScrapeOne(page, searchUrl, paciente, deadlineTs, opts = {}) {
  const candidates = buildSearchCandidatesWithAlias(paciente.nombre, paciente.alias);
  if (!candidates.length) {
    console.log(`       [skip] Sin apellidos extraíbles para: ${iniciales(paciente.nombre)}`);
    return { rows: [], headers: [], tableCount: 0, bestTableIdx: -1, noResults: true, tried: [], seenNames: [] };
  }
  if (paciente.alias) console.log(`       [alias] nombre en WinLab fijado en la app: ${iniciales(paciente.alias)}`);
  // 7 intentos (antes 6): con el candidato "invertido apellidos solos" (oct 2026) la escalera de un
  // nombre de 5 palabras con Ñ llega a 7. El presupuesto por paciente sigue mandando (abajo) y cada
  // NINGÚN REGISTRO es rápido. Caso real: cama 3-181 (corrida #419) con el paterno mal escrito en la
  // hoja → se encontró en el 3.er candidato.
  const MAX_TRIES = Math.min(candidates.length, 7);
  let last = null;
  // Diagnóstico para la app (winlab_match): qué se buscó y qué nombres parecidos devolvió WinLab.
  const tried = [], seen = new Set();
  const noteSearch = (res) => { if (res && Array.isArray(res.seenNames)) for (const n of res.seenNames) seen.add(n); };
  let huboHomonimos = false, listaIncompleta = false;   // algún intento trajo a otras personas (para el estado «homonimos» vs «sin_registro»)
  // Identidad de los registros identificados POR NOMBRE en cualquier intento (anclas de la búsqueda con variante).
  let anclas = [];
  const noteAnclas = (res) => { if (!anclas.length && res && Array.isArray(res.anclas) && res.anclas.length) anclas = res.anclas; };
  for (let ci = 0; ci < MAX_TRIES; ci++) {
    const c = candidates[ci];
    if (ci > 0) {
      // Presupuesto: cada retry cuesta ~12-15s (goto + postback). Dejar >=25s para drill.
      if (deadlineTs && Date.now() > deadlineTs - 25000) {
        console.log(`       [retry] sin presupuesto para candidato ${ci + 1}/${MAX_TRIES} (${iniciales(c.cognome)}) — devolviendo lo que hay`);
        break;
      }
      console.log(`       [retry ${ci}/${MAX_TRIES - 1}] ${c.tag}`);
    }
    console.log(`       [busqueda] Apellidos → txtCognome: "${iniciales(c.cognome)}"${c.nome ? ` + txtNome: "${iniciales(c.nome)}"` : ""}`);
    if (c.sibling) continue; // las variantes "sibling" se buscan junto con su principal (abajo), no como retry
    tried.push(c.cognome + (c.nome ? " + " + c.nome : ""));
    last = await doSingleSearch(page, searchUrl, paciente, {
      codice: null, cognome: c.cognome, nome: c.nome,
      tag: `apellidos="${iniciales(c.cognome)}"${c.nome ? `,nome="${iniciales(c.nome)}"` : ""}`,   // solo para la bitácora (pública)
      // El alias lo fijó una persona viendo WinLab: su primer candidato se trata como búsqueda
      // primaria; todo lo demás exige identificación positiva del objetivo.
      requireTargetMatch: c.requireTarget ? true : (c.alias ? false : ci > 0),
      parsedMap: opts.parsedMap || null,
    }, deadlineTs);
    noteSearch(last);
    noteAnclas(last);
    if (last && last.noTarget) { huboHomonimos = true; if (last.paginas > 1) listaIncompleta = true; }
    last.tried = tried.slice(); last.seenNames = Array.from(seen).slice(0, 8);
    if (!last.noResults) {
      // Variante literal del mismo nombre abreviado (ej. "MA ELISA" además de "MARIA ELISA"): WinLab
      // puede tener dos registros del mismo paciente; buscar también la otra y UNIR filas (dedupe por
      // celdas). Exige match positivo del objetivo (nunca homónimos a ciegas).
      const sib = candidates[ci + 1];
      if (sib && sib.sibling && (!deadlineTs || Date.now() < deadlineTs - 25000)) {
        try {
          console.log(`       [busqueda] variante literal → txtCognome: "${iniciales(sib.cognome)}" + txtNome: "${iniciales(sib.nome)}"`);
          const extra = await doSingleSearch(page, searchUrl, paciente, {
            codice: null, cognome: sib.cognome, nome: sib.nome,
            tag: `apellidos="${iniciales(sib.cognome)}",nome="${iniciales(sib.nome)}"`,
            requireTargetMatch: true,
            parsedMap: opts.parsedMap || null,
          }, deadlineTs);
          if (extra && !extra.noResults && extra.rows && extra.rows.length) {
            const sig = (r) => JSON.stringify(r && (r.__cells || r));
            const seen = new Set(last.rows.map(sig));
            const add = extra.rows.filter((r) => !seen.has(sig(r)));
            if (add.length) {
              last.paginasPorEnc = juntarPaginas(last, extra);
              last.rows = last.rows.concat(add); last.paginas = Math.max(last.paginas || 1, extra.paginas || 1);
              last.reusedValores = (last.reusedValores || 0) + (extra.reusedValores || 0);
              console.log(`       [variante literal] +${add.length} fila(s) del otro registro`);
            }
          }
        } catch (e) { console.log(`       [variante literal] error: ${e && e.message || e}`); }
      }
      return await buscarVarianteApellido(page, searchUrl, paciente, last, anclas, tried, deadlineTs, opts);
    }
  }
  if (last) {
    last.tried = tried.slice(); last.seenNames = Array.from(seen).slice(0, 8); last.noTarget = huboHomonimos; last.listaIncompleta = listaIncompleta;
    // Registro identificado por nombre pero SIN reportes (todo quedó en el registro con el apellido tecleado distinto).
    if (anclas.length) return await buscarVarianteApellido(page, searchUrl, paciente, last, anclas, tried, deadlineTs, opts);
    return last;
  }
  return { rows: [], headers: [], tableCount: 0, bestTableIdx: -1, noResults: true, tried, seenNames: [] };
}

// ── VARIANTE DE CAPTURA DEL APELLIDO (2 dic 2026, cama 3-154) ─────────────────────────────────────────────────────
// WinLab tenía a la paciente dos veces: «VILLARREAL VENTURA» (el que encontraba el robot, con el alias) y «VILLAREAL
// VENTURA» (una L… una R menos; misma fecha de nacimiento y sexo) con los labs del 27 y 30/11. La búsqueda es por prefijo
// de apellidos, así que el segundo registro nunca salía. Tras identificar al objetivo se hace COMO MÁXIMO UNA búsqueda
// extra con la variante más probable del apellido (variantesApellidos: RR→R, LL→L, Z→S interna, V→B, LL→Y, Y→LL, H
// inicial, Ñ→N; con alias y sin reportes de los últimos 2 días también R→RR, L→LL, S→Z, B→V, Z final). Sus bloques
// entran SOLO con la regla estricta (mismoPacienteVariante: misma FNAC completa, sexo, edad, apellidos iguales salvo la
// variante, nombre de pila igual o parecido) contra un registro ya identificado por nombre; se drillean con tope de
// WL_VARIANTE_MAX_MS (15 s por defecto, incluida la búsqueda) y se unen a la MISMA fila del paciente (__target).
// Bitácora: solo iniciales y el costo en ms.
// Segunda vuelta (2 dic 2026):
//   · SOLO se dispara si el paciente NO tiene reportes del objetivo con toma en los últimos 2 días (con o sin alias):
//     ese es el síntoma del registro partido (3-154). Con labs recientes nunca se gasta la búsqueda (los apellidos
//     comunes con H/Z/V —HERNANDEZ, VAZQUEZ, VEGA— ya no cuestan una búsqueda extra en cada corrida).
//   · Tope DURO: toda la búsqueda (goto, networkidle, formulario y drill) corre en carrera con WL_VARIANTE_MAX_MS
//     (Promise.race); si se vence o falla, se devuelven los reportes ya capturados (last) sin error. La página abandonada la
//     cierra el bucle principal al terminar el paciente. Y solo arranca si quedan ≥ WL_VARIANTE_MAX_MS + 15 s antes del
//     deadline del paciente, para que el timeout duro por paciente nunca tire lo ya capturado.
async function buscarVarianteApellido(page, searchUrl, paciente, last, anclas, tried, deadlineTs, opts = {}) {
  if (!WL_VARIANTE || !last || !anclas || !anclas.length) return last;
  // Sin edad en el censo, o sin fecha de nacimiento completa / sexo en el registro identificado, la regla estricta no
  // aceptaría ningún bloque: no se gasta la búsqueda.
  const a0 = anclas[0];
  if (parseCensusAge(paciente.edad) == null || !/^\d{2}\/\d{2}\/\d{4}$/.test(a0.fnac || "") || a0.fnac.startsWith("01/01/") || !a0.sexo) return last;
  // Con reportes del objetivo de los últimos 2 días el registro no está partido: no se busca la variante.
  if (hayReportesRecientes(last.rows, 2)) return last;
  const ampliar = !!paciente.alias;   // alias y sin reportes recientes (lo de arriba): variantes ampliadas
  const buscados = new Set((tried || []).map((t) => String(t).split(" + ")[0].trim()));
  let variante = null, de = null;
  for (const ap of [anclas[0].apellidos, extractApellidos(paciente.nombre)[0]]) {
    if (!ap) continue;
    variante = variantesApellidos(ap, { ampliar }).find((v) => !buscados.has(v) && apellidosEquivalentes(v, anclas[0].apellidos));
    if (variante) { de = ap; break; }
  }
  if (!variante) return last;
  // Solo con margen: el tope de la variante + 15 s (un drill en vuelo + guardar) antes del deadline del paciente.
  const restante = deadlineTs ? deadlineTs - Date.now() : Infinity;
  if (restante < WL_VARIANTE_MAX_MS + 15000) {
    console.log(`       [variante] sin presupuesto para buscar ${iniciales(variante)} (quedan ${Math.max(0, Math.round(restante))} ms)`);
    return last;
  }
  const t0 = Date.now();
  const tope = Math.min(deadlineTs || Infinity, t0 + WL_VARIANTE_MAX_MS);
  const motivo = ampliar ? " (alias sin reportes recientes)" : " (sin reportes recientes)";
  console.log(`       [variante] apellido ${iniciales(de)} → buscando también ${iniciales(variante)}` + motivo);
  tried.push(variante + " (variante)");
  last.tried = tried.slice();
  try {
    // Carrera con el tope (Promise.race): doSingleSearch respeta `tope` solo en el drill (goto/networkidle/formulario
    // tienen sus propios timeouts, hasta 45 s); la carrera corta TODO a los WL_VARIANTE_MAX_MS y el catch devuelve `last`
    // intacto. La búsqueda abandonada sigue sobre la pestaña hasta que el bucle principal la cierra.
    let reloj = null;
    const vencido = new Promise((_, rej) => {
      reloj = setTimeout(() => rej(Object.assign(new Error(`búsqueda con variante: sin respuesta en ${tope - t0} ms`), { atasco: true })), Math.max(1, tope - t0));
    });
    const busqueda = doSingleSearch(page, searchUrl, paciente, {
      codice: null, cognome: variante, nome: null, tag: `variante="${iniciales(variante)}"`,
      requireTargetMatch: true, anclasVariante: anclas, parsedMap: opts.parsedMap || null,
    }, tope);
    const extra = await Promise.race([busqueda, vencido]).finally(() => clearTimeout(reloj));
    const ms = Date.now() - t0;
    const nuevas = extra && !extra.noResults ? filasDelObjetivo(extra.rows) : [];
    const sig = (r) => JSON.stringify(r && (r.__cells || r));
    const ya = new Set((last.rows || []).map(sig));
    const add = nuevas.filter((r) => !ya.has(sig(r)));
    const nRep = add.filter((r) => r.__target === true).length;
    if (!nRep) {
      console.log(`       [variante] ${iniciales(variante)}: sin registro del mismo paciente (${ms} ms)`);
      return last;
    }
    const out = last.noResults ? { ...last, rows: [], noResults: false, noTarget: false } : last;
    // Ancla identificada SIN reportes (2 dic 2026, verificación): la fila llevaba solo el bloque de la variante y la app,
    // que saca las anclas de los encabezados de la propia fila, lo descartaba. Se antepone el encabezado del ancla con el
    // mismo formato que WinLab (APELLIDOS, NOMBRE, SEXO, FECHA DE NAC.) para que la app aplique la misma regla.
    if (last.noResults) {
      const sx = a0.sexo === "F" ? "FEMENINO" : a0.sexo === "M" ? "MASCULINO" : "";
      out.rows.push({ "": "", "CODIGO PACIENTE": "", "APELLIDOS COMPLETOS": a0.apellidos, NOMBRE: a0.nombrePila, SEXO: sx, "FECHA DE NAC.": a0.fnac,
        __cells: ["", "", "", a0.apellidos, a0.nombrePila, sx, a0.fnac], __hasLink: false, __anclaSinReportes: true });
    }
    out.paginasPorEnc = juntarPaginas(out, extra);
    out.rows = (out.rows || []).concat(add); out.paginas = Math.max(out.paginas || 1, extra.paginas || 1);
    out.reusedValores = (out.reusedValores || 0) + (extra.reusedValores || 0);
    if (!out.encontradoComo && extra.encontradoComo) out.encontradoComo = extra.encontradoComo;
    if (out.bestTableIdx == null || out.bestTableIdx < 0) { out.bestTableIdx = extra.bestTableIdx; out.headers = extra.headers || out.headers; out.tableCount = extra.tableCount; }
    out.variante = { apellidos: variante, reportes: nRep, ms };
    console.log(`       [variante] ${iniciales(variante)}: mismo paciente (misma fecha de nacimiento, sexo y edad; nombre parecido) → +${nRep} reporte(s) en la misma fila (${ms} ms)`);
    return out;
  } catch (e) {
    // Tope vencido o error de WinLab: el paciente conserva lo ya capturado. La etiqueta del tope no lleva nombres.
    console.log(`       [variante] ${e && e.atasco ? "tope vencido" : "error"} (${Date.now() - t0} ms): ${(e && e.message || String(e)).split("\n")[0]}`);
    return last;
  }
}

// Una sola tentativa de busqueda con parametros explicitos.
// Wrap con retry interno para "Execution context was destroyed" — error
// transitorio cuando la pagina navega justo durante un page.evaluate
// (frecuente en cascada de busquedas seguidas).
async function doSingleSearch(page, searchUrl, paciente, params, deadlineTs) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await doSingleSearchInner(page, searchUrl, paciente, params, deadlineTs);
    } catch (e) {
      lastErr = e;
      const msg = e?.message || "";
      if (attempt < 2 && esNavegacionPasajera(msg) && (attempt === 0 || !deadlineTs || Date.now() < deadlineTs - 20000)) {
        console.log(`       (retry tras: ${msg.split("\n")[0]})`);
        // Pequena pausa explicita para dejar que la navegacion termine.
        await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
        // Pausa real (21 dic 2026): si la página anterior ya estaba cargada, lo de arriba vuelve enseguida y el reintento
        // chocaba con la misma navegación.
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}

async function doSingleSearchInner(page, searchUrl, paciente, params, deadlineTs) {
  // Volver a la pantalla de busqueda fresca (limpia el form previo).
  await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
  // Esperar a que TODA la red descanse para evitar "context destroyed"
  // en operaciones siguientes (typical de ASP.NET con AJAX in-flight).
  await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});

  // Si hay una pestaña de temporalidad configurada, hacer clic en ella
  // antes de llenar el formulario (el formulario de esa pestaña tiene los
  // campos de fecha y apellido que el médico usa manualmente: HOY+AYER + apellidos).
  if (WL_TEMPORALIDAD_TAB_SEL) {
    const tabEl = page.locator(WL_TEMPORALIDAD_TAB_SEL);
    const tabCount = await tabEl.count();
    if (tabCount > 0) {
      console.log(`       [tab] Haciendo clic en pestaña temporalidad (${tabCount} matches)`);
      await tabEl.first().click({ force: true, timeout: 5000 }).catch(async () => {
        await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (el) el.click();
        }, WL_TEMPORALIDAD_TAB_SEL).catch(() => {});
      });
      await waitForAspNetReady(page, 8000);
    } else {
      console.log(`       [tab] WL_TEMPORALIDAD_TAB_SEL="${WL_TEMPORALIDAD_TAB_SEL}" no encontrado — continuando sin cambiar pestaña`);
    }
  }

  await page.locator(WL_SEARCH_EXP_SEL).waitFor({ state: "attached", timeout: SEL_TIMEOUT_MS });

  // PASO 1: seleccionar el perfil temporal ("AYER Y HOY") ANTES de escribir los
  // apellidos. Replica el flujo manual del médico (elegir el perfil y luego
  // teclear apellidos) y evita que el postback AJAX del dropdown borre el campo
  // de apellido si se llenara antes.
  const usandoProfilo = !!(WL_PROFILO_SEL && WL_PROFILO_VALUE);
  let profiloOk = false;
  if (usandoProfilo) {
    const profiloEl = page.locator(WL_PROFILO_SEL);
    if (await profiloEl.count()) {
      // Diagnóstico (una sola vez): qué opciones ofrece el dropdown de perfil temporal.
      // Sirve para descubrir el label/value exacto de la ventana amplia ("MES"/"SEMANA"/...).
      if (!_profiloOptsDumped) {
        _profiloOptsDumped = true;
        try {
          const opts = await profiloEl.first().evaluate((el) =>
            Array.from(el.options).map((o) => ({ value: o.value, label: (o.label || o.text || "").trim() })));
          console.log(`       [profilo] opciones del dropdown: ${JSON.stringify(opts)}`);
        } catch (_) {}
      }
      try {
        await profiloEl.first().selectOption({ label: WL_PROFILO_VALUE });
        console.log(`       profilo: seleccionado "${WL_PROFILO_VALUE}"`);
        await waitForAspNetReady(page, 5000);
        profiloOk = true;
      } catch (e) {
        // Fallback: intentar por valor en vez de label
        try {
          await profiloEl.first().selectOption({ value: WL_PROFILO_VALUE });
          console.log(`       profilo: seleccionado por value "${WL_PROFILO_VALUE}"`);
          await waitForAspNetReady(page, 5000);
          profiloOk = true;
        } catch (e2) {
          console.log(`       profilo: NO se pudo seleccionar "${WL_PROFILO_VALUE}" (${e2?.message?.slice(0, 100) || e2}) → fallback a rango de fechas manual`);
        }
      }
    }
  }

  // PASO 2: escribir el filtro de paciente (apellidos, o código si se pasó).
  if (params.codice) {
    await setField(page, WL_SEARCH_EXP_SEL, String(params.codice), `[${params.tag}]`);
  }
  if (params.cognome) {
    if (await page.locator(WL_SEARCH_COGNOME_SEL).count()) {
      await setField(page, WL_SEARCH_COGNOME_SEL, String(params.cognome), `[${params.tag}]`);
    }
  }
  // Nombre de pila en txtNome (solo para nombres de 2 palabras → desambigua sin homónimos).
  if (params.nome) {
    if (await page.locator(WL_SEARCH_NOME_SEL).count()) {
      await setField(page, WL_SEARCH_NOME_SEL, String(params.nome), `[nome=${iniciales(params.nome)}]`);
    }
  }

  // PASO 3: rango de fechas manual SOLO si NO hay perfil temporal configurado.
  // CRÍTICO: el perfil "AYER Y HOY" ya define el rango server-side. Rellenar
  // además los campos de fecha (como hacía antes) entra en conflicto con el
  // perfil y deja el rango vacío → WinLab devuelve "NINGUN REGISTRO" para todos.
  // El flujo manual del médico que sí funciona es: perfil + apellidos, sin fechas.
  if ((!usandoProfilo || !profiloOk) && WL_LOOKBACK_DAYS >= 0) {
    const fechaDe = formatDate(daysAgo(WL_LOOKBACK_DAYS));
    const fechaA  = formatDate(new Date());
    if (await page.locator(WL_SEARCH_FECHA_DE_SEL).count()) {
      await setField(page, WL_SEARCH_FECHA_DE_SEL, fechaDe, "fechaDe");
    }
    if (await page.locator(WL_SEARCH_FECHA_A_SEL).count()) {
      await setField(page, WL_SEARCH_FECHA_A_SEL, fechaA, "fechaA");
    }
  }

  // Click "Busca" (postback AJAX, esperamos via waitForAspNetReady).
  const { el: btn } = await pickVisible(page, WL_SEARCH_BTN_SEL);
  await btn.waitFor({ state: "attached", timeout: SEL_TIMEOUT_MS });
  try {
    await btn.click({ force: true, timeout: 5000 });
  } catch {
    await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el) el.click();
    }, WL_SEARCH_BTN_SEL);
  }
  await waitForAspNetReady(page, WL_PER_PATIENT_TIMEOUT);

  // Scrapear la(s) tabla(s) de resultados con mapeo dinamico.
  const result = await page.evaluate(() => {
    const norm = (s) =>
      String(s || "")
        .toUpperCase()
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .replace(/\s+/g, " ")
        .trim();

    const FORM_MARKERS = [
      // Pre-search header y post-search header (AJAX cambia BUSCA→LISTA tras click Busca)
      "BUSCA REPORTES", "LISTA REPORTES", "TODAS LAS UNIDADES ORGANIZATIVAS",
      "PACIENTE APELLIDO NOMBRE", "FECHA REPORTE DE A",
      "CON RESULTADOS", "UNIDAD SOLICITANTE", "CODIGO PACIENTE",
      "REPORTES IMPRESOS", "FECHA DE TOMA", "CODIGO TOMA",
      // Italiano (WinLab cambia de idioma sin aviso; 11 oct 2026)
      "CERCA REFERTI", "ELENCO REFERTI", "TUTTE LE UNITA", "PAZIENTE COGNOME NOME",
      "DATA REFERTO DA A", "CON RISULTATI", "UNITA RICHIEDENTE", "CODICE PAZIENTE",
      "REFERTI STAMPATI", "DATA PRELIEVO", "CODICE RICHIESTA",
    ];
    const isMenu = (txt) => txt.includes("INICIO REPORTES AYUDA") || txt.includes("HOME REFERTI AIUTO");
    const isForm = (txt) => {
      const head = txt.slice(0, 1500);
      let hits = 0;
      for (const m of FORM_MARKERS) if (head.includes(m)) hits++;
      return hits >= 2;
    };
    const isNoResults = (txt) =>
      /NING(U|Ú)N REGISTRO ENCONTRADO/.test(txt) || /NESSUN REGISTRO/.test(txt);

    const tables = Array.from(document.querySelectorAll("table"));

    // Si en CUALQUIER lugar de la pagina sale "Ningún Registro", el paciente
    // no tiene labs en el rango. Devolvemos 0 reportes (no falsos positivos).
    const fullText = norm(document.body?.innerText || "");
    if (isNoResults(fullText)) {
      return { headers: [], rows: [], tableCount: tables.length, bestTableIdx: -1, noResults: true };
    }

    // Elegir la tabla con más filas de datos reales.
    // NO usamos isForm() aquí porque la tabla de resultados de WinLab contiene
    // los mismos marcadores que el formulario ("LISTA REPORTES", "PACIENTE APELLIDO
    // NOMBRE", "CODIGO PACIENTE") — son también headers de columna en los resultados.
    // En cambio, contamos filas con >= 3 celdas no-vacías:
    //   - Tabla de resultados: fecha + paciente + examen + estado + ... = 5-6 celdas → cuenta
    //   - Tabla de formulario: label + input-vacío = 1-2 celdas → NO cuenta
    //   - Tabla de layout/spacer: todas vacías → NO cuenta
    let best = null, bestRows = 0, bestTableIdx = -1;
    const tableScores = [];
    for (let ti = 0; ti < tables.length; ti++) {
      const t = tables[ti];
      const txt = norm(t.innerText);
      if (isMenu(txt)) { tableScores.push({ ti, score: 0, reason: "menu" }); continue; }
      const allTrs = Array.from(t.querySelectorAll("tr"));
      if (allTrs.length < 2) { tableScores.push({ ti, score: 0, reason: "single-row" }); continue; }
      let contentRows = 0;
      for (const tr of allTrs) {
        const cells = Array.from(tr.querySelectorAll("td,th"))
          .map((c) => norm(c.innerText)).filter((c) => c.length > 0);
        if (cells.length >= 3) contentRows++;
      }
      const ths = t.querySelectorAll("th").length;
      const score = contentRows * (1 + (ths > 0 ? 1 : 0));
      tableScores.push({ ti, score, contentRows, trs: allTrs.length });
      if (score > bestRows) { best = t; bestRows = score; bestTableIdx = ti; }
    }
    // Fallback: si ninguna tabla tiene filas de contenido denso, elegir la mas
    // grande excluyendo solo menu (comportamiento anterior).
    if (!best) {
      for (let ti = 0; ti < tables.length; ti++) {
        const t = tables[ti];
        if (isMenu(norm(t.innerText))) continue;
        const trs = t.querySelectorAll("tr").length;
        const ths = t.querySelectorAll("th").length;
        if (trs < 1) continue;
        const score = trs * (1 + (ths > 0 ? 1 : 0));
        if (score > bestRows) { best = t; bestRows = score; bestTableIdx = ti; }
      }
    }
    if (!best) return { headers: [], rows: [], tableCount: tables.length, bestTableIdx: -1, tableScores };

    const trs = Array.from(best.querySelectorAll("tr"));
    let headers = [];
    let headerIdx = -1;

    // 1) Buscar fila con TH (estandar HTML).
    for (let i = 0; i < trs.length; i++) {
      const ths = Array.from(trs[i].querySelectorAll("th"));
      if (ths.length >= 2) {
        headers = ths.map((c) => norm(c.innerText));
        headerIdx = i;
        break;
      }
    }
    // 2) Si no, primera fila con TDs cortos y no vacios.
    if (headerIdx < 0) {
      for (let i = 0; i < Math.min(3, trs.length); i++) {
        const tds = Array.from(trs[i].querySelectorAll("td")).map((c) => norm(c.innerText));
        if (tds.length >= 3 && tds.filter((t) => t.length > 0 && t.length < 30).length >= 2) {
          headers = tds;
          headerIdx = i;
          break;
        }
      }
    }
    // 3) Fallback: tomar SIEMPRE la primera fila como headers (aunque
    //    esten vacios o raros) para no perder el mapeo posicional.
    if (headerIdx < 0 && trs.length > 0) {
      const firstCells = Array.from(trs[0].querySelectorAll("th, td"))
        .map((c) => norm(c.innerText));
      if (firstCells.length > 0) {
        headers = firstCells.map((c, idx) => c || `COL_${idx}`);
        headerIdx = 0;
      }
    }

    const rows = [];
    for (let i = headerIdx + 1; i < trs.length; i++) {
      const cells = Array.from(trs[i].querySelectorAll("td")).map((c) => norm(c.innerText));
      if (!cells.length) continue;
      const row = {};
      headers.forEach((h, k) => {
        if (h && cells[k] !== undefined) row[h] = cells[k];
      });
      row.__cells = cells;
      // Detectar si la fila tiene un link/boton clickable para drill-down.
      const link = trs[i].querySelector('a, input[type="image"], input[type="button"], input[type="submit"]');
      row.__hasLink = !!link;
      row.__rowIdxInTable = i;
      rows.push(row);
    }

    // Diagnóstico: cuando la tabla "best" existe pero no produce filas,
    // volcar su estructura para entender si los datos están en otro lugar.
    let zeroRowsDiag = null;
    if (rows.length === 0 && best && headerIdx >= 0) {
      zeroRowsDiag = {
        totalTrs: trs.length,
        headerIdx,
        firstRowTags: Array.from(trs[0]?.children || []).map((c) => c.tagName).join(","),
        firstRowText: Array.from(trs[0]?.querySelectorAll("th,td") || [])
          .map((c) => (c.innerText || "").trim().slice(0, 40)).slice(0, 8),
        dataRowSample: trs[headerIdx + 1]
          ? Array.from(trs[headerIdx + 1].querySelectorAll("td,th,span,div"))
              .slice(0, 8).map((c) => [(c.tagName || ""), (c.innerText || "").trim().slice(0, 40)])
          : null,
        bestScore: bestRows,
        tableScores,
      };
    }

    return { headers, rows, tableCount: tables.length, bestTableIdx, headerIdx, zeroRowsDiag };
  });

  // Pie de la lista de WinLab («ELEMENTOS ENCONTRADOS : 26 · PÁGINA 1 DE 2», 20 reportes por página): solo números, para
  // la bitácora (19 nov 2026: saber si a un paciente le quedan reportes en otra página). Se lee ANTES de quitar la basura.
  try {
    const pie = [];
    for (const r of (Array.isArray(result.rows) ? result.rows : [])) {
      for (const c of (r && r.__cells) || []) {
        const s = String(c || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
        let m = s.match(/^(?:ELEMENTOS ?ENCONTRADOS|(?:ELEMENTI|RECORD) ?TROVATI) ?: ?(\d+)/);
        if (m) pie.push(m[1] + " elementos");
        m = s.match(/^PAGINA (\d+) (?:DE|DI) (\d+)/);
        if (m) pie.push("página " + m[1] + " de " + m[2]);
      }
    }
    if (pie.length) result.pieLista = Array.from(new Set(pie)).join(" · ");
    result.paginas = Math.max(1, ...pie.map((t) => +((/^página \d+ de (\d+)$/.exec(t) || [])[1] || 1)));
  } catch (_) {}

  // Filtrar reportes basura: filas que solo tengan COL_X/__hasLink/etc
  // (= la heuristica capto el menu/form, no datos reales). Se descartan
  // ANTES del drill-down para no clickear cosas que no son reportes.
  if (Array.isArray(result.rows) && result.rows.length > 0) {
    const before = result.rows.length;
    const firstRowSample = result.rows[0];
    result.rows = result.rows.filter(isMeaningfulReportRow);
    const filtered = before - result.rows.length;
    if (filtered > 0) {
      console.log(`       (filtradas ${filtered} filas basura: solo COL_X o markers de menu)`);
      // Diagnóstico una vez: muestra __cells y keys de la primera fila filtrada
      // para entender qué estructura tiene la tabla de resultados real en WinLab.
      if (!_firstCellsDumped && result.rows.length === 0) {
        _firstCellsDumped = true;
        console.log(`       <<<CELLS>>> __cells=${JSON.stringify(firstRowSample.__cells)}`);
        console.log(`       <<<CELLS>>> keys=${JSON.stringify(Object.keys(firstRowSample))}`);
      }
    }
  }

  // ── TARGETING (jun 2026): WinLab busca por apellido y devuelve VARIOS homónimos.
  // Identificamos las filas del paciente OBJETIVO agrupando por fila-encabezado
  // FEMENINO/MASCULINO y matcheando el nombre (orden-independiente, difuso).
  // GUARDA DE EDAD (oct 2026): el nombre no distingue homónimos de nombre COMPLETO; si el
  // censo trae `edad` y el encabezado FECHA DE NAC., ambas deben ser compatibles.
  const sel = selectTargetRows(result.rows, paciente, { ageTolerance: WL_AGE_TOLERANCE_YEARS, anclasVariante: params.anclasVariante || undefined });
  const { targetIdxs, linkIdxs, ageRejected } = sel;
  // Identidad de los registros identificados por nombre (anclas de la búsqueda con variante de apellido).
  result.anclas = sel.anclas || [];
  for (const v of (sel.variante || [])) {
    console.log(`       [variante] bloque ${iniciales(v.hdrName)} (${v.reportes} reporte(s)): misma fecha de nacimiento, sexo y edad que ${iniciales(v.anclaApellidos)}; apellido con otra captura → del objetivo`);
  }
  // Para la app (winlab_match): nombres que WinLab listó y con cuál se identificó al objetivo.
  result.seenNames = sel.seenNames || [];
  if (sel.matchedHeader && targetIdxs.length) result.encontradoComo = sel.matchedHeader;
  if (targetIdxs.length && (sel.edadNoCuadra || []).length) {
    const e = sel.edadNoCuadra[0];
    result.edadNoCuadra = `edad en WinLab ${e.headerAge} años · censo ${e.censusAge}`;
    console.log(`       [age-guard] único registro con ese nombre en WinLab: se aceptó aunque la edad no cuadra (WinLab ${e.headerAge} vs censo ${e.censusAge}); la tarjeta lo avisa`);
  }
  // Coincidencia PARCIAL (oct 2026): WinLab lista menos nombres de pila que el censo (3 vs 2). Queda
  // en el log y en winlab_match.detalle para vigilar que la regla no cuele homónimos.
  if (sel.partialMatch && targetIdxs.length) {
    result.partialMatch = true;
    console.log(`       [targeting] coincidencia PARCIAL con ${iniciales(sel.matchedHeader)} (WinLab lista menos nombres que el censo)`);
  }
  // Mismo paciente con otro nombre de pila en WinLab (1 dic 2026, cama 3-152): mismos apellidos, sexo y fecha de nacimiento
  // que el bloque identificado. Sus reportes ya vienen en targetIdxs; queda en la bitácora (iniciales) y en winlab_match.
  if (targetIdxs.length && (sel.nombreDistinto || []).length) {
    result.nombreDistinto = true;
    for (const r of sel.nombreDistinto) {
      console.log(`       [identidad] mismo paciente, nombre distinto en WinLab: ${iniciales(r.hdrName)} (identificado como ${iniciales(r.anclaHeader)}; mismos apellidos, sexo y fecha de nacimiento) → ${r.reportes} reporte(s) aceptados`);
    }
  }
  // Marcar las filas del objetivo: la fusión entre corridas (y la app) solo confían en __target.
  for (const i of targetIdxs) result.rows[i].__target = true;
  // Reutilizar `valores` ya parseados en corridas previas (mismo referto = mismas celdas) para
  // no volver a drillearlos: el presupuesto por paciente se gasta solo en refertos nuevos y los
  // valores viejos sobreviven al upsert aunque esta corrida no alcance a drillearlos.
  const merged = mergeReportesPreservingValores(result.rows, params.parsedMap);
  result.reusedValores = merged.reused;
  // Cultivos ya capturados con una versión anterior del lector: re-leer el texto guardado del PDF
  // (sin volver a abrirlo) para que germen/antibiograma salgan con el formato real del HGL.
  for (const r of result.rows) {
    if (r && r.cultivo_texto && (!r.cultivo || r.cultivo.v !== CULTURE_PARSER_VERSION)) {
      // Sin cultivo en el texto completo (LCR/peritoneal con Gram y citoquímico pero sin sección de cultivo): el
      // «POSITIVO» que dejó el lector viejo con «gérmenes» del citoquímico se quita.
      try { const c = extractCultureFromText(r.cultivo_texto); if (c) r.cultivo = c; else if (r.cultivo_texto.length < 8000) delete r.cultivo; } catch (_) {}
      // Mismo texto del PDF → también los VALORES con el lector actual (19 nov 2026: LCR/líquidos con cultivo, con el
      // nombre partido, la bandera *A sola, el recuento celular y el examen físico). Solo si el texto está completo
      // (< 8000) y salen valores; si no, se quedan los de antes.
      if (r.cultivo_texto.length < 8000) {
        try { const v = extractLabValuesFromText(r.cultivo_texto); if (v.length) r.valores = v; } catch (_) {}
        try { const a = extractLabReportFromText(r.cultivo_texto).antigenos; if (a.length) r.antigenos = a; } catch (_) {}
      }
    }
    // (El texto guardado de un reporte sin lectura NO se re-lee: un solo valor espurio del texto compacto taparía el
    // texto completo. Se queda como texto y el reporte se revisa al final de cada corrida mientras sea reciente.)
  }
  for (const r of ageRejected) {
    console.log(`       [age-guard] encabezado coincide por nombre pero edad WinLab ${r.headerAge} vs censo ${r.censusAge} (±${sel.tolerance}) → bloque descartado`);
  }
  for (const r of (sel.ageRescued || [])) {
    console.log(`       [age-guard] bloque con edad WinLab ${r.headerAge} vs censo ${r.censusAge} RESCATADO: mismo nombre y misma fecha de nacimiento salvo el año que el bloque aceptado (${r.fnac} vs ${r.twinFnac}) → año mal capturado en WinLab`);
  }
  result.ageGuard = { census_age: sel.censusAge, tolerance: sel.tolerance, blocks_rejected: ageRejected.length, blocks_rescued: (sel.ageRescued || []).length };

  // RETRY-GUARD (jul 2026): en un candidato de retry (búsqueda "ancha": invertido, Ñ→N,
  // apellido 3 palabras) el objetivo DEBE identificarse positivamente por encabezado.
  // Si la lista trae solo homónimos, descartamos TODO (rows=[]) y el caller prueba el
  // siguiente candidato. Nunca drill a ciegas ni blob con puros ajenos. Precisión > recall.
  if (params.requireTargetMatch && !targetIdxs.length) {
    // Distinguir "WinLab no devolvió nada" de "devolvió solo homónimos": antes todo salía como
    // "0 filas de homónimos" y confundía el diagnóstico (corrida #441).
    if (result.noResults || !result.rows.length) console.log(`       [retry-guard] NINGÚN REGISTRO con este candidato → siguiente`);
    else console.log(`       [retry-guard] resultados sin match del objetivo (${result.rows.length} filas de homónimos${ageRejected.length ? `, ${ageRejected.length} bloque(s) descartados por edad` : ""}) → descartados`);
    // noTarget («solo homónimos») solo si WinLab devolvió a otras personas; si no devolvió nada es «sin registro».
    return { ...result, rows: [], noResults: true, noTarget: !result.noResults && result.rows.length > 0 };
  }

  // ── DRILL-DOWN: para cada reporte, click y extraer valores reales ──
  if (WL_DRILLDOWN === 1 && result.rows.length > 0 && result.bestTableIdx >= 0) {
    // Drilleamos SOLO los reportes del objetivo, no los primeros N a ciegas — eso
    // causaba que el 4º de 5 "GONZALEZ GONZALEZ" nunca se capturara y el blob quedara
    // con labs de otro paciente. Sin objetivo identificado NO se drillea (oct 2026): cada
    // enlace es de otra persona (homónimo de apellidos, o de nombre completo con edad
    // incompatible). Las filas se descartan para no guardar homónimos bajo este exp y se
    // devuelve noResults para que el caller pruebe el siguiente candidato de búsqueda.
    // El fallback legacy "primeros N" solo reaparece con WL_BLIND_FALLBACK=1.
    let drillIdxs;
    if (targetIdxs.length) {
      // Pendiente = sin valores, o cultivo cuyo PDF aún no se guardó (germen/antibiograma viven
      // en el PDF; las corridas anteriores solo tenían la tabla "CULTIVO POSITIVO").
      // CULTIVOS PRIMERO (oct 2026): un cultivo tarda 5-7 días, así que en la lista (más reciente
      // primero) queda detrás de los labs diarios; con >WL_DRILLDOWN_MAX pendientes el tope lo dejaba
      // fuera corrida tras corrida y la app nunca mostraba germen/antibiograma. El orden vive en
      // drill-order.js: cultivos pendientes → resto por recencia; el tope aplica a los no-cultivo.
      drillIdxs = orderDrillCandidates(result.rows, targetIdxs, { max: WL_DRILLDOWN_MAX, looksLikeCultureReport });
      const nCultivos = drillIdxs.filter((i) => isPendingCulture(result.rows[i], looksLikeCultureReport)).length;
      const nRevisar = drillIdxs.filter((i) => isCultureInProcess(result.rows[i])).length;
      console.log(`       [targeting] ${targetIdxs.length} reporte(s) del objetivo identificados; ${result.reusedValores || 0} con valores de corridas previas; drilleando ${drillIdxs.length} (${nCultivos} cultivos primero${nRevisar ? `, ${nRevisar} cultivo(s) en proceso que se vuelven a revisar al final` : ""})`);
      // Rango de fechas de toma del paciente en la lista (solo día/mes) y el pie de WinLab: si la toma más nueva se queda
      // días atrás, se ve aquí sin abrir la base.
      try {
        const dias = targetIdxs.map((i) => String(((result.rows[i] || {}).__cells || [])[3] || "").match(/^(\d{2})\/(\d{2})\/(\d{4})/))
          .filter(Boolean).map((m) => m[3] + m[2] + m[1]).sort();
        const dm = (s) => s.slice(6, 8) + "/" + s.slice(4, 6);
        console.log(`       [lista] WinLab: ${result.pieLista || "sin pie de página"}${dias.length ? ` · tomas del paciente del ${dm(dias[0])} al ${dm(dias[dias.length - 1])}` : ""}`);
      } catch (_) {}
    } else if (WL_BLIND_FALLBACK === 1) {
      drillIdxs = linkIdxs.slice(0, WL_DRILLDOWN_MAX);
      console.log(`       [targeting] objetivo no identificado por encabezado → fallback LEGACY (WL_BLIND_FALLBACK=1): primeros ${drillIdxs.length}`);
    } else {
      const why = ageRejected.length
        ? `${ageRejected.length} bloque(s) con nombre coincidente descartados por edad`
        : "ningún encabezado coincide con el nombre";
      console.log(`       [targeting] objetivo no identificado (${why}; ${linkIdxs.length} enlaces de homónimos) → sin drill, filas descartadas`);
      return { ...result, rows: [], noResults: true, noTarget: true };
    }
    // dumpFirst = true solo en la PRIMERA llamada real a drillDownReport.
    let firstDrilldownDone = false;
    let drilledOk = 0;
    for (const i of drillIdxs) {
      // SOFT-DEADLINE (jun 2026): si nos acercamos al presupuesto por-paciente,
      // PARAR de drillear y devolver lo que YA se capturó, en vez de dejar que el
      // Promise.race externo (timeout duro 90s) RECHACE todo y el paciente se quede
      // con CERO labs. Los refertos vienen más-reciente-primero (tras los cultivos
      // pendientes, que drill-order.js pone al frente), así que lo drilleado es lo de
      // HOY/AYER (BH+QS+hepática), que es lo clínicamente importante. La
      // historia profunda se acumula igual en corridas diarias. (Casos reales jun 2026:
      // tres pacientes de UCI/críticos con muchos refertos, timeout 90s = 0 reportes.)
      if (deadlineTs && Date.now() > deadlineTs) {
        console.log(`       [soft-deadline] presupuesto agotado: drilleados ${drilledOk}/${drillIdxs.length}, devolviendo parcial`);
        break;
      }
      const row = result.rows[i];
      const dumpFirst = !firstDrilldownDone;
      firstDrilldownDone = true;
      try {
        const rep = await drillDownReport(page, searchUrl, paciente, result.bestTableIdx, row.__rowIdxInTable, dumpFirst, params);
        const valores = Array.isArray(rep) ? rep : (rep && rep.valores) || [];
        if (valores && valores.length) {
          row.valores = valores;
          delete row.valores_src;
          drilledOk++;
        }
        // Cultivo: germen + antibiograma parseados y el texto íntegro del PDF (la app lo muestra).
        if (rep && !Array.isArray(rep) && rep.cultivo) {
          row.cultivo = rep.cultivo;
          row.cultivo_texto = rep.text || "";
          if (!valores.length) drilledOk++;
        } else if (rep && !Array.isArray(rep) && row.cultivo && (valores.length || rep.texto || (Array.isArray(rep.antigenos) && rep.antigenos.length))) {
          // PDF leído de nuevo y ya sin cultivo: no se arrastra el cultivo que trajo la fusión con la corrida anterior.
          delete row.cultivo; delete row.cultivo_texto;
        }
        // Antígenos / blancos de panel con nombre de germen (aparte de `valores`; ver PDF_APP_GERMEN_RE).
        const antigenos = (rep && !Array.isArray(rep) && Array.isArray(rep.antigenos)) ? rep.antigenos : [];
        if (antigenos.length) { row.antigenos = antigenos; if (!valores.length) drilledOk++; }
        else if (valores.length && row.antigenos) delete row.antigenos;
        // Sin valores ni cultivo (panel viral u otro formato que el lector no conoce): el cuerpo compacto del PDF
        // (sin datos del paciente) para que la app lo muestre y para no volver a abrirlo en cada corrida.
        if (rep && !Array.isArray(rep) && !rep.cultivo && !valores.length && !antigenos.length && rep.texto) {
          row.reporte_texto = rep.texto;
          drilledOk++;
        } else if ((valores.length || antigenos.length) && row.reporte_texto) delete row.reporte_texto;
      } catch (e) {
        console.log(`       drill-down [${i}]: ${e.message.split("\n")[0]}`);
      }
    }
  }

  return result;
}

// Click en una fila especifica de la tabla de resultados, scrapea la
// pantalla de detalle (lab values) y vuelve a la lista para la siguiente.
// Si dumpFirst=true, vuelca el DOM del detalle para diagnostico (1ra vez).
// ════════════════════════════════════════════════════════════════════════
// PDF EXTRACTION — la lógica vive en pdf-extract.js (testeable sin Playwright)
// Aquí solo se usan: parsePdfToLabValues(buffer), findPdfFrameUrl(popupPage)
// ════════════════════════════════════════════════════════════════════════

// ── DRILL-DOWN: para cada reporte, click → popup → frame PDF → descargar → parsear ──

async function drillDownReport(page, searchUrl, paciente, tableIdx, rowIdxInTable, dumpFirst, searchParams) {
  // Cierre GARANTIZADO del popup (oct 2026): si el drill fallaba a mitad (evaluate sobre una
  // página cerrada, timeout del PDF, etc.) la ventana emergente quedaba abierta; con cientos de
  // drills por corrida el navegador acumulaba popups y memoria (corrida 27665440228 colapsó).
  const st = { popup: null, listener: null };
  try {
    return await _drillDownReportInner(page, searchUrl, paciente, tableIdx, rowIdxInTable, dumpFirst, searchParams, st);
  } finally {
    try { if (st.popup && st.listener) st.popup.off("response", st.listener); } catch (_) {}
    try { if (st.popup && !st.popup.isClosed()) await st.popup.close(); } catch (_) {}
  }
}

async function _drillDownReportInner(page, searchUrl, paciente, tableIdx, rowIdxInTable, dumpFirst, searchParams, st) {
  const link = page.locator("table").nth(tableIdx)
    .locator("tr").nth(rowIdxInTable)
    .locator('a, input[type="image"], input[type="button"], input[type="submit"]').first();
  const linkCount = await link.count();
  if (!linkCount) return null;

  // ────────────────────────────────────────────────────────────────────────────
  // FIX RAÍZ (May 2026): WinLab abre el detalle del reporte (WinReferral.htm)
  // en una NUEVA VENTANA/PESTAÑA emergente, no como postback AJAX en la misma
  // página. El código anterior nunca cambiaba de contexto y terminaba parseando
  // la página de búsqueda (lista de reportes) como si fuera detalle, lo que
  // producía "valores" con estudio="22/05/2026 14:11" y valor="2605221486"
  // (códigos de reporte) en vez de Hb/Leu/Plaq/etc.
  //
  // Solución: suscribirse al evento "page" del contexto ANTES del click;
  // si abre popup trabajamos con él, si no abre (fallback) usamos page como antes.
  // ────────────────────────────────────────────────────────────────────────────
  const ctx = page.context();
  // Espera del popup (oct 2026): con 4 s, ~60 % de los primeros drills de cada corrida caían al
  // fallback "página actual" (que es la lista de búsqueda) y el reporte se DESCARTABA; se volvía
  // a intentar hasta la siguiente corrida → labs tarde (caso real 11-oct: BH/QS de las 10:31 sin
  // capturar en 3 corridas). WinLab tarda a veces 5–10 s en abrir la ventana cuando está cargado.
  const POPUP_TIMEOUT_MS = Number(process.env.WL_POPUP_TIMEOUT_MS || 12000);
  const pagesBefore = new Set(ctx.pages());
  const popupPromise = ctx.waitForEvent("page", { timeout: POPUP_TIMEOUT_MS, predicate: () => _abriendoPestanaPropia === 0 }).catch(() => null);

  // Click del link de detalle.
  try {
    await link.click({ force: true, timeout: 5000 });
  } catch {
    await page.evaluate((args) => {
      const el = document.querySelectorAll("table")[args.t]
        ?.querySelectorAll("tr")[args.r]
        ?.querySelector('a, input[type="image"], input[type="button"], input[type="submit"]');
      if (el) el.click();
    }, { t: tableIdx, r: rowIdxInTable });
  }

  // Race: popup vs postback. Resolver cuál tipo de instalación es.
  const popup = await popupPromise;
  // La pestaña del paciente se cerró mientras se esperaba (se acabó su tiempo): este drill ya no es de nadie.
  if (page.isClosed()) throw new Error("la pestaña del paciente se cerró (tiempo agotado)");
  // Último intento: una ventana nueva que el evento no entregó (ya estaba abierta al suscribirse).
  const popupFound = popup || ctx.pages().find((pg) => pg !== page && !pagesBefore.has(pg) && !pg.isClosed()) || null;
  let detailPage;
  let popupOpened = false;
  if (popupFound) {
    popupOpened = true;
    detailPage = popupFound;
    st.popup = popupFound;
    if (dumpFirst) console.log(`       [drilldown] POPUP detectado: ${detailPage.url()}`);

    // ────────────────────────────────────────────────────────────────────────
    // VÍA PRINCIPAL: interceptar la respuesta del browser al cargar EditPDF.aspx
    //
    // DESCUBRIMIENTO (May 2026 iter 3): EditPDF.aspx?FileName=...pdf retorna
    // un HTML wrapper de Microsoft Visual Studio, NO el PDF directo. El PDF
    // binario real viene en una request SEPARADA que hace ese HTML wrapper
    // (vía <embed>, <iframe>, o JavaScript).
    //
    // SOLUCIÓN v4:
    //   - Escuchar TODAS las responses del popup (no solo EditPDF)
    //   - Capturar la que tenga magic bytes %PDF o content-type application/pdf
    //   - Loggear el HTML wrapper completo para diagnosticar si no captura PDF
    // ────────────────────────────────────────────────────────────────────────
    let capturedPdfBuffer = null;
    let capturedPdfUrl = null;
    let capturedHtmlWrapper = null;
    const responseListener = async (response) => {
      const url = response.url();
      const ct = (response.headers()['content-type'] || '').toLowerCase();
      try {
        const body = await response.body();
        // 1) Capturar cualquier PDF binario (de cualquier URL del popup)
        const isPdfBinary = body.length >= 4 && body.slice(0, 4).toString() === '%PDF';
        if (isPdfBinary || (ct.includes('pdf') && body.length > 1000)) {
          capturedPdfBuffer = body;
          capturedPdfUrl = url;
        }
        // 2) Capturar el HTML wrapper de EditPDF para diagnosticar si falla
        else if (/EditPDF\.aspx/i.test(url) && ct.includes('html')) {
          capturedHtmlWrapper = body.toString('utf-8');
        }
      } catch (_) { /* response.body() puede fallar si la página cerró */ }
    };
    detailPage.on("response", responseListener);
    st.listener = responseListener;

    // AHORA esperar la carga del popup — el frame del PDF se cargará durante esto,
    // disparando el response listener.
    await detailPage.waitForLoadState("domcontentloaded", { timeout: WL_DRILLDOWN_TIMEOUT }).catch(() => {});
    await detailPage.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});

    // Espera ACTIVA: si el HTML wrapper carga el PDF binario en una request posterior
    // (vía <iframe>, <embed> lazy, o JS), darle tiempo para que llegue.
    // Salimos en cuanto capturemos PDF, o tras WAIT_PDF_MS si no hay más actividad.
    // SALIDA TEMPRANA (oct 2026): en Chromium headless el <embed> del wrapper NUNCA descarga
    // el PDF (sin plugin), así que este bucle agotaba los 8 s en CADA reporte antes de caer
    // en la descarga directa v5 (la que realmente funciona): ~7 s × ~12 reportes × ~45
    // pacientes ≈ 1 h de espera muerta por corrida. En cuanto tenemos el HTML wrapper
    // (que trae la ruta del PDF) damos solo un margen corto por si el binario llega y seguimos.
    const WAIT_PDF_MS = 8000;
    const WRAPPER_GRACE_MS = Number(process.env.WL_WRAPPER_GRACE_MS || 1000);
    const CHECK_INTERVAL = 250;
    const startedWaiting = Date.now();
    let wrapperSeenAt = null;
    while (!capturedPdfBuffer && (Date.now() - startedWaiting) < WAIT_PDF_MS) {
      if (detailPage.isClosed()) break;
      if (capturedHtmlWrapper) {
        if (wrapperSeenAt === null) wrapperSeenAt = Date.now();
        else if (Date.now() - wrapperSeenAt >= WRAPPER_GRACE_MS) break;
      }
      await detailPage.waitForTimeout(CHECK_INTERVAL).catch(() => {});
    }

    // Verificar también el frame (para logging)
    const pdfInfo = await findPdfFrameUrl(detailPage, 4);

    if (pdfInfo) {
      console.log(`       [drilldown] PDF frame detectado: FileName=${pdfInfo.fileName}`);
    }

    if (capturedPdfBuffer) {
      console.log(`       [drilldown] PDF capturado del browser: ${capturedPdfBuffer.length} bytes (url=${capturedPdfUrl})`);
      const repPDF = await parsePdfToReport(capturedPdfBuffer, 10000);
      console.log(`       [drilldown] PDF parseado: ${repPDF.valores.length} valores${repPDF.cultivo ? ` · CULTIVO ${repPDF.cultivo.resultado} (${repPDF.cultivo.germenes.join("+") || "sin germen"}, ${repPDF.cultivo.antibiograma.length} ATB)` : ""}${(repPDF.antigenos || []).length ? ` · ${repPDF.antigenos.length} antígeno(s) de panel` : ""}${repPDF.texto ? ` · sin lectura: texto guardado (${repPDF.texto.length} car.)` : ""}`);

      // Cleanup popup antes de retornar
      detailPage.off("response", responseListener);
      try {
        if (detailPage && !detailPage.isClosed()) await detailPage.close();
      } catch (_) { /* best-effort cleanup */ }

      return repPDF;
    }

    // ────────────────────────────────────────────────────────────────────────
    // V5: FETCH DIRECTO DEL PDF ESTÁTICO
    //
    // DESCUBRIMIENTO (May 2026 iter 5): EditPDF.aspx retorna HTML wrapper que
    // ejecuta `showPdfTimeOut('../Temp/.../UUID.pdf')` para crear un <embed>.
    // En Chromium headless NO hay plugin de PDF → el <embed> falla silenciosamente,
    // el browser NO descarga el PDF, mi listener nunca lo ve.
    //
    // SOLUCIÓN: extraer la ruta del PDF del wrapper y hacer ctx.request.get()
    // directo. A diferencia de EditPDF.aspx (ASP.NET WebForms con ViewState),
    // /Temp/.../UUID.pdf es un ARCHIVO ESTÁTICO servido por IIS directamente,
    // sin pipeline ASP.NET. Las cookies de sesión bastan para autorizar.
    // ────────────────────────────────────────────────────────────────────────
    if (!capturedPdfBuffer && capturedHtmlWrapper) {
      // Extraer la ruta relativa del PDF del onload script
      const pdfPathMatch = capturedHtmlWrapper.match(
        /showPdfTimeOut\(\s*['"]([^'"]+\.pdf)['"]/i
      );
      if (pdfPathMatch) {
        const relPath = pdfPathMatch[1]; // p.ej. "../Temp/hash/uuid.pdf"
        try {
          // Construir URL absoluta resolviendo relativo a la URL del popup
          const popupUrl = detailPage.url();
          const pdfUrl = new URL(relPath, popupUrl).toString();
          if (dumpFirst) {
            console.log(`       [drilldown] v5: descargando PDF directo: ${pdfUrl}`);
          }
          // ctx.request.get() hereda cookies del browser context (sesión WinLab)
          const apiResp = await ctx.request.get(pdfUrl, { timeout: 15000 });
          if (apiResp.ok()) {
            const body = await apiResp.body();
            const isPdf = body.length >= 4 && body.slice(0, 4).toString() === '%PDF';
            if (isPdf && body.length > 500) {
              console.log(`       [drilldown] v5: PDF descargado directo: ${body.length} bytes`);
              const repPDF = await parsePdfToReport(body, 10000);
              console.log(`       [drilldown] v5: PDF parseado: ${repPDF.valores.length} valores${repPDF.cultivo ? ` · CULTIVO ${repPDF.cultivo.resultado} (${repPDF.cultivo.germenes.join("+") || "sin germen"}, ${repPDF.cultivo.antibiograma.length} ATB)` : ""}${(repPDF.antigenos || []).length ? ` · ${repPDF.antigenos.length} antígeno(s) de panel` : ""}${repPDF.texto ? ` · sin lectura: texto guardado (${repPDF.texto.length} car.)` : ""}`);

              // Cleanup popup antes de retornar
              detailPage.off("response", responseListener);
              try {
                if (detailPage && !detailPage.isClosed()) await detailPage.close();
              } catch (_) { /* best-effort cleanup */ }

              return repPDF;
            } else if (dumpFirst) {
              console.log(`       [drilldown] v5: response no es PDF válido (${body.length} bytes, magic=${body.slice(0, 8).toString('hex')})`);
            }
          } else if (dumpFirst) {
            console.log(`       [drilldown] v5: HTTP ${apiResp.status()} ${apiResp.statusText()}`);
          }
        } catch (err) {
          if (dumpFirst) {
            console.log(`       [drilldown] v5: error en fetch directo: ${err.message}`);
          }
        }
      } else if (dumpFirst) {
        console.log(`       [drilldown] v5: no se encontró showPdfTimeOut(...) en HTML wrapper`);
      }
    }

    // Diagnóstico: si capturamos el HTML wrapper pero no el PDF, loggear
    // los primeros 3000 chars del HTML para entender su estructura.
    if (capturedHtmlWrapper && dumpFirst) {
      console.log(`       [drilldown] HTML wrapper de EditPDF (3000 chars):`);
      console.log(`==========================================`);
      console.log(capturedHtmlWrapper.substring(0, 3000));
      console.log(`==========================================`);
      // Buscar referencias a otras URLs .pdf dentro del HTML
      const pdfRefs = capturedHtmlWrapper.match(/[\w\/\.\?=&-]+\.pdf[\w\?=&-]*/gi) || [];
      console.log(`       [drilldown] URLs .pdf encontradas en HTML wrapper: ${JSON.stringify(pdfRefs.slice(0, 5))}`);
    }

    detailPage.off("response", responseListener);
    if (dumpFirst) {
      if (pdfInfo) {
        console.log(`       [drilldown] PDF frame detectado pero browser no entregó body — fallback DOM`);
      } else {
        console.log(`       [drilldown] No se detectó frame con PDF — intentando DOM scrape`);
      }
    }
    // Si llegamos aquí, no capturamos PDF utilizable: continuar con DOM scrape (fallback)
  } else {
    detailPage = page;
    if (dumpFirst) console.log(`       [drilldown] No hubo popup; usando página actual (postback AJAX)`);
    await waitForAspNetReady(page, WL_DRILLDOWN_TIMEOUT);
  }

  // Scrapear cualquier tabla en la pantalla de detalle que parezca tener
  // estudios/valores. Heuristica: buscar tablas con >= 3 columnas donde
  // la primera columna tiene texto y al menos otra columna parece numero/valor.
  // NOTA: usamos detailPage (popup si abrió, page si no) para no parsear la
  // página de búsqueda por accidente.
  const detail = await detailPage.evaluate(() => {
    const norm = (s) =>
      String(s || "")
        .toUpperCase()
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .replace(/\s+/g, " ")
        .trim();

    const out = { url: location.href, valores: [], headers: [] };
    const tables = Array.from(document.querySelectorAll("table"));
    for (const t of tables) {
      const txt = norm(t.innerText).slice(0, 200);
      if (txt.includes("INICIO REPORTES AYUDA") || txt.includes("HOME REFERTI AIUTO")) continue;
      const trs = Array.from(t.querySelectorAll("tr"));
      if (trs.length < 2) continue;

      // Detectar header: TH primero, o primera fila con tokens reconocibles.
      // WinLab es italiano — soportar ES + EN + IT en todos los términos.
      const HDR_RE = /^(ESTUDIO|EXAMEN|ANALISIS|ANALISI|ANALITA|ESAME|PRUEBA|TEST|NOMBRE|DESCRIPCION|PARAMETRO|COMPONENTE|DETERMINAZIONE|RESULTADO|VALOR|VAL|RISULTATO|VALORE|REFERTO|ESITO|UNIDADES|UNIDAD|U\.M\.|UM|UNITA|UNITA'|REFERENCIA|RANGO|V\.R\.|VR|RANGO REFERENCIAL|VALORI DI RIFERIMENTO|RANGE|INTERVALLO|VALORI NORMALI)$/;
      let headers = [];
      let headerIdx = -1;
      for (let i = 0; i < Math.min(5, trs.length); i++) {
        const ths = Array.from(trs[i].querySelectorAll("th"));
        if (ths.length >= 2) {
          headers = ths.map((c) => norm(c.innerText));
          headerIdx = i;
          break;
        }
        const tds = Array.from(trs[i].querySelectorAll("td")).map((c) => norm(c.innerText));
        if (tds.some((c) => HDR_RE.test(c))) {
          headers = tds;
          headerIdx = i;
          break;
        }
      }

      const idx = (re) => headers.findIndex((h) => re.test(h));
      let cE = idx(/^(ESTUDIO|EXAMEN|ANALISIS|ANALISI|ANALITA|ESAME|PRUEBA|TEST|NOMBRE|DESCRIPCION|PARAMETRO|COMPONENTE|DETERMINAZIONE)$/);
      let cV = idx(/^(RESULTADO|VALOR|VAL|RISULTATO|VALORE|REFERTO|ESITO)$/);
      let cU = idx(/^(UNIDADES|UNIDAD|U\.M\.|UM|UNITA|UNITA')$/);
      let cR = idx(/^(REFERENCIA|RANGO|V\.R\.|VR|RANGO REFERENCIAL|VALORI DI RIFERIMENTO|RANGE|INTERVALLO|VALORI NORMALI)$/);

      // Fallback: si no hay header reconocible, intentar deteccion posicional:
      // escanear filas de datos buscando col con texto largo (estudio)
      // y col con valor numerico. Aplica si hay >= 3 cols y >= 3 filas de datos.
      if ((headerIdx < 0 || cE < 0 || cV < 0) && trs.length >= 3) {
        const isNum = (s) => s.length > 0 && /^[<>≤≥]?\s*[\d]+[\d.,\s]*$/.test(s);
        const isText = (s) => s.length >= 2 && s.length <= 60 && /[A-Z]/.test(s) && !/^\d/.test(s);
        const sampleStart = headerIdx >= 0 ? headerIdx + 1 : 0;
        const sample = [];
        for (let i = sampleStart; i < Math.min(sampleStart + 6, trs.length); i++) {
          const cells = Array.from(trs[i].querySelectorAll("td")).map((c) => norm(c.innerText));
          if (cells.length >= 2) sample.push(cells);
        }
        if (sample.length >= 2) {
          const colCount = Math.max(...sample.map((r) => r.length));
          let textScores = new Array(colCount).fill(0);
          let numScores  = new Array(colCount).fill(0);
          for (const row of sample) {
            for (let ci = 0; ci < row.length; ci++) {
              if (isText(row[ci])) textScores[ci]++;
              if (isNum(row[ci]))  numScores[ci]++;
            }
          }
          if (cE < 0) {
            const bestText = textScores.indexOf(Math.max(...textScores));
            if (textScores[bestText] >= 2) cE = bestText;
          }
          if (cV < 0) {
            const bestNum  = numScores.indexOf(Math.max(...numScores));
            if (numScores[bestNum] >= 2) cV = bestNum;
          }
          // headerIdx remains -1 when positional: loop will start from row 0
        }
      }

      // Solo continuar si tenemos al menos columna de estudio y valor.
      // headerIdx=-1 es valido cuando el fallback posicional encontro cE/cV.
      if (cE < 0 || cV < 0) continue;

      const dataStart = headerIdx >= 0 ? headerIdx + 1 : 0;
      for (let i = dataStart; i < trs.length; i++) {
        const cells = Array.from(trs[i].querySelectorAll("td")).map((c) => norm(c.innerText));
        if (!cells.length) continue;
        const estudio = cells[cE];
        const valor = cells[cV];
        if (!estudio && !valor) continue;
        out.valores.push({
          estudio,
          valor,
          unidad: cU >= 0 ? (cells[cU] || "") : "",
          referencia: cR >= 0 ? (cells[cR] || "") : "",
        });
      }
      out.headers = headers;
      if (out.valores.length) break; // Ya encontramos la tabla buena.
    }
    return out;
  });

  // ────────────────────────────────────────────────────────────────────────────
  // VALIDACIÓN ANTI-CONFUSIÓN: si los headers extraídos son de la pantalla de
  // búsqueda (no de detalle), descartar valores. Esto sucede si el click no
  // navegó a detalle real (link muerto, popup bloqueado, etc.) y terminamos
  // parseando la lista de reportes como si fuera tabla de valores.
  // ────────────────────────────────────────────────────────────────────────────
  if (detail && Array.isArray(detail.headers)) {
    // ES + IT: si WinLab está en italiano, la lista de búsqueda trae CODICE PAZIENTE / COGNOME INTERO /
    // DATA DI NASCITA / UNITA RICHIEDENTE; sin esto se parseaba la lista como si fueran valores.
    const SEARCH_PAGE_HEADERS_RE = /CODIGO PACIENTE|APELLIDOS COMPLETOS|FECHA DE NAC|UNIDAD SOLICITANTE|REPORTES IMPRESOS|CODICE ?PAZIENTE|COGNOME ?INTERO|DATA DI NASC|UNIT[AÀ] RICHIEDENTE|REFERTI STAMPATI/i;
    const matchesSearchHeaders = detail.headers.some(h => SEARCH_PAGE_HEADERS_RE.test(String(h || "")));
    if (matchesSearchHeaders) {
      if (dumpFirst) {
        console.log(`       [drilldown] DESCARTADO — headers parecen ser de búsqueda, no detalle: ${JSON.stringify(detail.headers)}`);
      }
      detail.valores = [];
    }
  }

  if (dumpFirst && (!detail.valores || !detail.valores.length)) {
    console.log(`       <<<DETAIL>>> URL=${detail.url}`);
    const allTables = await detailPage.evaluate(() => {
      return Array.from(document.querySelectorAll("table")).slice(0, 5).map((t, i) => ({
        idx: i,
        rows: t.querySelectorAll("tr").length,
        ths: t.querySelectorAll("th").length,
        firstRow: Array.from(t.querySelectorAll("tr")[0]?.querySelectorAll("th, td") || [])
          .map((c) => (c.innerText || "").trim().slice(0, 40)),
        sample: (t.innerText || "").slice(0, 200),
      }));
    });
    allTables.forEach((tb) => console.log(`       <<<DETAIL TABLE ${tb.idx}>>> ${JSON.stringify(tb)}`));
  }

  // ────────────────────────────────────────────────────────────────────────────
  // CLEANUP — distinto según si abrió popup o no:
  //
  //   Si abrió popup → cerrar el popup. La página original (lista de reportes)
  //                    sigue intacta; la siguiente iteración del drill-down
  //                    encuentra los mismos índices de fila sin tener que
  //                    re-ejecutar la búsqueda.
  //
  //   Si NO abrió popup → flujo viejo: volver a la pantalla de búsqueda y
  //                       re-ejecutar la query con perfil + apellido para
  //                       que los índices de tabla sean válidos otra vez.
  // ────────────────────────────────────────────────────────────────────────────
  if (popupOpened) {
    try {
      if (detailPage && !detailPage.isClosed()) await detailPage.close();
    } catch (_) { /* best-effort cleanup */ }
  } else {
    // Volver a la pantalla de busqueda y re-ejecutar la busqueda con el MISMO
    // flujo que doSingleSearchInner (perfil primero → apellidos → sin fechas
    // manuales) para que la siguiente fila siga teniendo indices validos.
    await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    const reUsandoProfilo = !!(WL_PROFILO_SEL && WL_PROFILO_VALUE);
    if (reUsandoProfilo) {
      const profiloEl = page.locator(WL_PROFILO_SEL);
      if (await profiloEl.count()) {
        await profiloEl.first().selectOption({ label: WL_PROFILO_VALUE })
          .catch(() => profiloEl.first().selectOption({ value: WL_PROFILO_VALUE }))
          .catch(() => {});
        await waitForAspNetReady(page, 5000);
      }
    }
    // Re-buscar con el MISMO candidato que produjo la lista (jul 2026): en un retry
    // (nombre invertido / Ñ→N / apellido 3 palabras) extractApellidos ya NO es el término
    // correcto y el re-search devolvería NINGUN REGISTRO → drills restantes rotos.
    const reCognome = (searchParams && searchParams.cognome) || extractApellidos(paciente.nombre)[0] || "";
    const reNome = (searchParams && searchParams.nome) || null;
    if (reCognome && await page.locator(WL_SEARCH_COGNOME_SEL).count()) {
      await setField(page, WL_SEARCH_COGNOME_SEL, reCognome, `re-apellidos="${reCognome}"`);
    }
    if (reNome && await page.locator(WL_SEARCH_NOME_SEL).count()) {
      await setField(page, WL_SEARCH_NOME_SEL, reNome, `re-nome="${reNome}"`);
    }
    if (!reUsandoProfilo && WL_LOOKBACK_DAYS >= 0) {
      const fechaDe = formatDate(daysAgo(WL_LOOKBACK_DAYS));
      const fechaA  = formatDate(new Date());
      if (await page.locator(WL_SEARCH_FECHA_DE_SEL).count()) {
        await setField(page, WL_SEARCH_FECHA_DE_SEL, fechaDe, "re-fechaDe");
      }
      if (await page.locator(WL_SEARCH_FECHA_A_SEL).count()) {
        await setField(page, WL_SEARCH_FECHA_A_SEL, fechaA, "re-fechaA");
      }
    }
    const { el: btn } = await pickVisible(page, WL_SEARCH_BTN_SEL);
    await btn.click({ force: true, timeout: 5000 }).catch(() => {});
    await waitForAspNetReady(page, WL_PER_PATIENT_TIMEOUT);
  }

  return { valores: detail.valores || [], antigenos: [], text: "", cultivo: null, texto: "" };
}

// Filas de winlab_labs de hoy y ayer (zona León) para los exps del censo →
// Map exp → Map(reportKey → valores). Solo cuentan refertos marcados __target.
async function loadParsedByExp(supa, censo, fechaToday) {
  const byExp = new Map();
  try {
    const exps = Array.from(new Set(censo.map((p) => String(p.exp || "").trim()).filter(Boolean)));
    if (!exps.length) return byExp;
    const ayer = new Date(new Date(fechaToday + "T12:00:00Z").getTime() - 86400000).toISOString().slice(0, 10);
    const { data, error } = await supa.from(SUPABASE_TABLE).select("exp,paciente,fecha,data").in("exp", exps).gte("fecha", ayer);
    if (error) throw new Error(error.message);
    const runId = process.env.GITHUB_RUN_ID || "";
    const doneThisRun = new Set(), firmaHoy = new Map(), reportesHoy = new Map();
    // La fila MÁS RECIENTE gana (la consulta no trae orden); de otra fila solo entra lo que es mejor (con valores frente
    // a solo texto, cultivo terminado frente a «en proceso»): una entrada de ayer «en proceso» no tapa el resultado de hoy.
    const filas = (data || []).slice().sort((a, b) => String(b.fecha || "").localeCompare(String(a.fecha || "")));
    for (const row of filas) {
      if (row.fecha === fechaToday && row.data) {
        firmaHoy.set(String(row.exp || "").trim(), firmaFilaLabs(row.data));
        reportesHoy.set(String(row.exp || "").trim(), { paciente: row.paciente, reportes: Array.isArray(row.data.reportes) ? row.data.reportes : [] });
      }
      const m = byExp.get(row.exp) || new Map();
      for (const [k, v] of indexParsedReportes([row])) if (!m.has(k) || parsedEsMejor(v, m.get(k))) m.set(k, v);
      byExp.set(row.exp, m);
      // Fila de HOY escrita por ESTE mismo job (intento anterior que se agotó por tiempo): ya está
      // capturado; el reintento lo manda al final de la cola para llegar a los que faltan.
      if (runId && row.fecha === fechaToday && row.data && String(row.data.run_id || "") === runId) doneThisRun.add(String(row.exp || "").trim());
    }
    // Los que este mismo job ya revisó sin cambios no reescriben su fila: se saben por su registro en winlab_match.
    if (runId) try {
      const { data: vistos } = await supa.from(SUPABASE_MATCH_TABLE).select("exp").in("exp", exps).eq("run_id", runId).eq("status", "ok");
      for (const m of vistos || []) doneThisRun.add(String(m.exp || "").trim());
    } catch (e) { console.log(`       (sin registro de este job en ${SUPABASE_MATCH_TABLE}: ${e.message})`); }
    byExp.doneThisRun = doneThisRun;
    byExp.firmaHoy = firmaHoy;
    byExp.reportesHoy = reportesHoy;
    const total = Array.from(byExp.values()).reduce((n, m) => n + m.size, 0);
    console.log(`       Valores previos reutilizables: ${total} referto(s) en ${byExp.size} paciente(s) (fecha ≥ ${ayer})${doneThisRun.size ? ` · ${doneThisRun.size} ya guardados por este job` : ""}`);
  } catch (e) {
    console.log(`       (sin valores previos reutilizables: ${e.message})`);
  }
  return byExp;
}

// Procesa todo el censo en serie con aislamiento por paciente.
// Cada paciente recibe su propia Page (creada del mismo BrowserContext
// para preservar la sesion de WinLab) y se destruye en finally para
// evitar fuga de memoria. Circuit breaker: 45s por paciente. Si el
// browser entero colapsa, abortamos el bucle (el contexto/proceso de
// Chrome esta muerto y no se va a recuperar).
async function scrapeForCenso(page, searchUrl, censo, supa, opts = {}) {
  console.log(`[4/5] Buscando labs paciente por paciente (${censo.length} pacientes)...`);
  const records = [];
  const fechaToday = todayISO();
  const scraped_at = new Date().toISOString();
  let ctx = page.context(), reinicios = 0;
  const parsedByExp = await loadParsedByExp(supa, censo, fechaToday);
  // Reintento del mismo job (retry tras timeout): los pacientes ya guardados por este run van al
  // FINAL. Antes el 2º intento recorría todo el censo en el mismo orden (~20 s de búsqueda por
  // paciente ya hecho) y con un censo grande nunca alcanzaba a los últimos.
  const doneThisRun = (parsedByExp && parsedByExp.doneThisRun) || new Set();
  if (doneThisRun.size) {
    const pending = censo.filter((p) => !doneThisRun.has(String(p.exp || "").trim()));
    const done = censo.filter((p) => doneThisRun.has(String(p.exp || "").trim()));
    censo = pending.concat(done);
    console.log(`       Reintento: ${done.length} paciente(s) ya guardados por este job pasan al final; ${pending.length} pendientes primero.`);
  }
  // FLUSH INCREMENTAL (oct 2026): lo capturado se upsertea cada WL_FLUSH_EVERY pacientes, al
  // abortar y al recibir SIGTERM. Antes había un único upsert al final y un timeout del job
  // (85-90 min) perdía la corrida completa. El upsert es idempotente (onConflict exp,fecha).
  const pendingExps = new Set();
  // Resultado de la búsqueda por paciente (oct 2026) → tabla winlab_match (la app lo muestra).
  const matchRecords = [];
  let pendingMatch = [];
  let flushed = 0, flushing = null, aborted = false, sinCambios = 0;
  const flush = (why) => {
    if (flushing) return flushing;
    const keys = new Set(pendingExps); pendingExps.clear();
    let matchBatch = pendingMatch; pendingMatch = [];
    if (!keys.size && !matchBatch.length) return Promise.resolve();
    // Las filas iguales a las que ya están en la base no se reescriben (ver firmaFilaLabs).
    const conCambios = new Set(records.filter((r) => !r.__sinCambios).map((r) => r.exp));
    const batch = dedupRecords(records, SUPABASE_CONFLICT).filter((r) => keys.has(r.exp) && conCambios.has(r.exp)).map((r) => { const { __sinCambios, ...fila } = r; return fila; });
    flushing = (async () => {
      try { if (batch.length) flushed += await upsert(supa, batch, why); }
      catch (e) { console.error(`       [flush] fallo (${why}): ${e.message}`); for (const k of keys) pendingExps.add(k); pendingMatch = matchBatch.filter((m) => keys.has(m.exp)).concat(pendingMatch); matchBatch = matchBatch.filter((m) => !keys.has(m.exp)); }
      try { if (matchBatch.length) await upsertMatch(supa, matchBatch, why); }
      catch (e) { console.error(`       [flush] winlab_match fallo (${why}): ${e.message}`); pendingMatch = matchBatch.concat(pendingMatch); }
      flushing = null;
    })();
    return flushing;
  };
  const onSignal = (sig) => {
    console.error(`       [${sig}] guardando lo capturado antes de salir...`);
    aborted = true;
    // Si ya hay un flush en vuelo, esperar a que termine y volcar también lo encolado después.
    (flushing || Promise.resolve()).then(() => flush(sig)).finally(() => process.exit(1));
  };
  const onSigterm = () => onSignal("SIGTERM"), onSigint = () => onSignal("SIGINT");
  process.once("SIGTERM", onSigterm);
  process.once("SIGINT", onSigint);
  // Presupuesto estricto por paciente (search + TODO el drilling). SUBIDO 45s→90s
  // (15 jun 2026): con WL_DRILLDOWN_MAX alto (drillear BH+QS+hepática+coags) un paciente
  // con muchos refertos tardaba >45s y se ABANDONABA sin labs (caso real cama 3-175:
  // "ERROR timeout 45000ms"). 90s da margen para ~12 drills + búsqueda. Tuneable por env.
  const PER_PATIENT_BUDGET_MS = parseInt(ENV("WL_PER_PATIENT_BUDGET_MS", "90000"), 10);
  // Margen SOFT antes del timeout DURO: el drill se detiene a (budget - margen) para
  // alcanzar a devolver lo capturado y que records.push corra ANTES de que el
  // Promise.race rechace y se pierda todo. Debe cubrir 1 drill en vuelo (~10s) + return.
  const DRILL_SOFT_MARGIN_MS = parseInt(ENV("WL_DRILL_SOFT_MARGIN_MS", "15000"), 10);
  let consecutiveErrors = 0;
  let firstDiagDumped = false;

  for (let i = 0; i < censo.length; i++) {
    const p = censo[i];
    const tag = `[${i + 1}/${censo.length}] cama ${p.cama || "?"} exp=${expOculto(p.exp)} ${iniciales(p.nombre)}`;
    let subPage = null, necesitaReinicio = false;
    try {
      // Aislamiento: nueva Page por paciente, hereda cookies/sesion del contexto.
      subPage = await abrirPestana(ctx);
      subPage.setDefaultNavigationTimeout(PER_PATIENT_BUDGET_MS);
      subPage.setDefaultTimeout(SEL_TIMEOUT_MS);

      // Circuit breaker: timeout DURO por paciente via Promise.race. El soft-deadline
      // (deadlineTs) le dice al drill que pare ANTES (budget - margen) y devuelva parcial,
      // así el timeout duro casi nunca debería dispararse y el paciente nunca queda en 0.
      const deadlineTs = Date.now() + Math.max(20000, PER_PATIENT_BUDGET_MS - DRILL_SOFT_MARGIN_MS);
      const work = searchAndScrapeOne(subPage, searchUrl, p, deadlineTs, { parsedMap: parsedByExp.get(String(p.exp || "").trim()) || null });
      const timeout = new Promise((_, rej) =>
        setTimeout(() => rej(new Error(`timeout ${PER_PATIENT_BUDGET_MS}ms`)), PER_PATIENT_BUDGET_MS)
      );
      const res = await Promise.race([work, timeout]);

      const matched = res.rows.length;
      const tag2 = res.noTarget ? `${matched} reportes [SIN OBJETIVO: solo homónimos / edad incompatible]`
        : res.noResults ? `${matched} reportes [NINGUN REGISTRO]` : `${matched} reportes`;
      console.log(`       ${tag}: ${tag2} (tablas=${res.tableCount}, headers=[${res.headers.slice(0, 6).join(", ")}${res.headers.length > 6 ? ", ..." : ""}])`);
      if (res.encontradoComo) console.log(`       [identidad] encontrado como ${iniciales(res.encontradoComo)}${p.alias ? " (alias fijado en la app)" : ""}`);
      else if (!matched && (res.seenNames || []).length) console.log(`       [parecidos] WinLab listó: ${res.seenNames.slice(0, 5).map(iniciales).join(" | ")}`);
      const mrec = {
        exp: String(p.exp).slice(0, 64), cama: p.cama || null, nombre_censo: p.nombre || null, alias: p.alias || null,
        // «lista_incompleta» (21 dic 2026): WinLab tenía más páginas y solo se lee la primera; no se sabe si está en otra.
        status: matched > 0 ? "ok" : (res.noTarget ? (res.listaIncompleta ? "lista_incompleta" : "homonimos") : "sin_registro"),
        buscado: res.tried || [], candidatos: (res.seenNames || []).slice(0, 8), encontrado_como: res.encontradoComo || null,
        reportes: matched, detalle: [res.edadNoCuadra, res.partialMatch ? "coincidencia parcial: WinLab lista menos nombres de pila que el censo" : "",
          res.nombreDistinto ? "mismo paciente, nombre distinto en WinLab (mismos apellidos y fecha de nacimiento)" : "",
          res.variante ? "mismo paciente con el apellido capturado distinto en WinLab (misma fecha de nacimiento y sexo)" : ""].filter(Boolean).join(" · ") || null,
        checked_at: new Date().toISOString(), run_id: process.env.GITHUB_RUN_ID || null,
      };
      matchRecords.push(mrec); pendingMatch.push(mrec);

      // Diagnóstico: tabla encontrada pero 0 filas de datos.
      if (!firstDiagDumped && matched === 0 && !res.noResults && res.zeroRowsDiag) {
        firstDiagDumped = true;
        console.log(`       <<<ZERO-ROWS>>> best-table trs=${res.zeroRowsDiag.totalTrs} headerIdx=${res.zeroRowsDiag.headerIdx} score=${res.zeroRowsDiag.bestScore}`);
        console.log(`       <<<ZERO-ROWS>>> firstRowTags=${res.zeroRowsDiag.firstRowTags}`);
        console.log(`       <<<ZERO-ROWS>>> firstRowText=${JSON.stringify(res.zeroRowsDiag.firstRowText)}`);
        console.log(`       <<<ZERO-ROWS>>> dataRowSample=${JSON.stringify(res.zeroRowsDiag.dataRowSample)}`);
        if (res.zeroRowsDiag.tableScores) {
          console.log(`       <<<ZERO-ROWS>>> tableScores=${JSON.stringify(res.zeroRowsDiag.tableScores)}`);
        }
      }

      // Diagnostico unica vez si hay rows con headers raros.
      if (!firstDiagDumped && matched > 0 && (!res.headers.length || res.headers.every((h) => /^COL_\d+$/.test(h)))) {
        firstDiagDumped = true;
        console.log("       <<<DIAG>>> headers vacios o genericos. Dump de tablas:");
        try {
          const tablesDump = await conTope(subPage.evaluate(() => {
            return Array.from(document.querySelectorAll("table")).slice(0, 8).map((t, idx) => ({
              idx,
              rows: t.rows.length,
              rowsNested: t.querySelectorAll("tr").length,
              ths: t.querySelectorAll("th").length,
              firstRowTags: Array.from(t.rows[0]?.children || []).map((c) => c.tagName).join(","),
              firstRowText: Array.from(t.rows[0]?.children || [])
                .map((c) => (c.innerText || "").trim().slice(0, 40)).slice(0, 10),
              secondRowText: Array.from(t.rows[1]?.children || [])
                .map((c) => (c.innerText || "").trim().slice(0, 40)).slice(0, 10),
            }));
          }), WL_PAGE_OP_MS, "diagnóstico de tablas");
          tablesDump.forEach((tb) => console.log(`       <<<DIAG TABLE ${tb.idx}>>> ${JSON.stringify(tb)}`));
        } catch (_) { /* dump best-effort */ }
      }

      if (matched > 0) {
        // Lo capturado hoy que ya salió de la página 1 se conserva (la fila se reemplaza completa).
        const _hoy = parsedByExp && parsedByExp.reportesHoy ? parsedByExp.reportesHoy.get(String(p.exp).slice(0, 64).trim()) : null;
        const _fuera = _hoy ? reportesFueraDeLista(res.rows, _hoy.reportes, res.paginas, res.paginasPorEnc) : [];
        if (_fuera.length) {
          res.rows = res.rows.concat(_fuera);
          console.log(`       [conserva] ${_fuera.filter((r) => r.__target === true).length} reporte(s) de hoy que ya no salen en la página 1 de WinLab se conservan`);
        }
        const _firmaPrevia = parsedByExp && parsedByExp.firmaHoy ? parsedByExp.firmaHoy.get(String(p.exp).slice(0, 64).trim()) : null;
        records.push({
          exp: String(p.exp).slice(0, 64),
          paciente: p.nombre || null,
          fecha: fechaToday,
          data: {
            esp: p.esp || null,
            cama: p.cama || null,
            run_id: process.env.GITHUB_RUN_ID || null, // el reintento del mismo job salta lo ya guardado por este run
            age_guard: res.ageGuard || null,
            merge: { reused_valores: res.reusedValores || 0 },
            headers: res.headers,
            reportes: res.rows,
          },
          scraped_at,
        });
        const _rec = records[records.length - 1];
        // Con otro nombre en el censo la fila se reescribe aunque no haya reportes nuevos: la app compara ese nombre.
        if (_firmaPrevia && _hoy && String(_hoy.paciente || "") === String(p.nombre || "") && _firmaPrevia === firmaFilaLabs(_rec.data)) { _rec.__sinCambios = true; sinCambios++; }
        pendingExps.add(String(p.exp).slice(0, 64));
        if (pendingExps.size >= WL_FLUSH_EVERY) {
          await conTope(flush(`cada ${WL_FLUSH_EVERY} pacientes`), WL_FLUSH_TOPE_MS, "guardar en Supabase")
            .catch((e) => console.error(`       [flush] ${e.message} (se reintenta en el siguiente guardado)`));
        }
      }
      consecutiveErrors = 0;
    } catch (err) {
      consecutiveErrors++;
      const msg = err?.message?.split("\n")[0] || String(err);
      console.error(`       ${tag}: ERROR ${msg}`);
      const erec = { exp: String(p.exp).slice(0, 64), cama: p.cama || null, nombre_censo: p.nombre || null, alias: p.alias || null,
        status: "error", buscado: [], candidatos: [], encontrado_como: null, reportes: 0, detalle: msg.slice(0, 200),
        checked_at: new Date().toISOString(), run_id: process.env.GITHUB_RUN_ID || null };
      matchRecords.push(erec); pendingMatch.push(erec);

      // El navegador o el contexto ya no responden (colapsó, o abrir la pestaña se atascó): se reinicia en el finally y
      // se sigue con el siguiente paciente. Sin forma de reiniciar, se aborta y el reintento del workflow relanza todo.
      if (esNavegadorCaido(msg) || err?.atasco) necesitaReinicio = true;
      // Tolerancia a errores transientes: 10 seguidos -> abort.
      if (consecutiveErrors >= 10) {
        console.error(`       [CRITICO] 10 fallos seguidos. Abortando bucle.`);
        aborted = true;
        break;
      }
    } finally {
      // SIEMPRE destruir la subPage para liberar memoria, exitosa o no (con tope: aquí se quedó pasmado el robot). Cerrarla
      // también detiene el trabajo abandonado por tiempo (sus operaciones sobre esa pestaña fallan).
      if (subPage) {
        try { await conTope(subPage.close(), WL_PAGE_OP_MS, "cerrar la pestaña del paciente"); }
        catch (e) { if (e && e.atasco) { console.error(`       ${e.message}`); necesitaReinicio = true; } }
      }
      if (necesitaReinicio && !aborted) {
        if (opts.reiniciar && reinicios < WL_MAX_REINICIOS) {
          reinicios++;
          console.error(`       [reinicio ${reinicios}/${WL_MAX_REINICIOS}] el navegador no responde: se guarda lo capturado y se entra otra vez a WinLab.`);
          await conTope(flush("antes de reiniciar el navegador"), WL_FLUSH_TOPE_MS, "guardar en Supabase").catch((e) => console.error(`       [flush] ${e.message}`));
          try {
            const r = await conTope(opts.reiniciar(), WL_REINICIO_TOPE_MS, "reiniciar el navegador");
            ctx = r.page.context(); searchUrl = r.searchUrl; consecutiveErrors = 0;
            console.error(`       [reinicio ${reinicios}] listo: sigue con el paciente ${i + 2}/${censo.length}.`);
          } catch (e) {
            console.error(`       [CRITICO] no se pudo reiniciar el navegador (${e.message}). Abortando bucle (${i + 1}/${censo.length}).`);
            aborted = true;
          }
        } else {
          console.error(`       [CRITICO] Navegador colapsado${reinicios ? ` (ya se reinició ${reinicios} vez/veces)` : ""}. Abortando bucle (${i + 1}/${censo.length}).`);
          aborted = true;
        }
      }
      // Pausa entre pacientes para no saturar WinLab (throttle prevention).
      if (!aborted && i < censo.length - 1 && WL_INTER_PATIENT_DELAY_MS > 0) {
        await new Promise((r) => setTimeout(r, WL_INTER_PATIENT_DELAY_MS));
      }
    }
    if (aborted) break;
  }
  // Flush final acotado: si Supabase no responde, cada intento re-encola; sin tope sería un
  // bucle infinito. Lo que no se pudo guardar cuenta como corrida abortada (salida ≠ 0).
  // También con solo resultados de búsqueda por guardar (21 dic 2026): «🔎 Buscar ahora» sin resultado nunca avisaba.
  for (let attempt = 0; (pendingExps.size || pendingMatch.length) && attempt < 3; attempt++) await flush("final");
  if (pendingExps.size) {
    console.error(`       [flush] ${pendingExps.size} paciente(s) NO guardados tras reintentos: ${Array.from(pendingExps).map(expOculto).join(", ")}`);
    aborted = true;
  }
  process.off("SIGTERM", onSigterm);
  process.off("SIGINT", onSigint);
  console.log(`       OK busqueda. Pacientes con labs: ${records.length}/${censo.length} · filas upserteadas: ${flushed} · sin cambios (no se reescriben): ${sinCambios}${aborted ? " · corrida ABORTADA" : ""}`);
  const sinLabs = matchRecords.filter((m) => m.status !== "ok");
  if (sinLabs.length) console.log(`       Sin labs esta corrida: ${sinLabs.map((m) => `${m.cama || "?"} (${m.status})`).join(", ")}`);
  return { records, flushed, aborted, matchRecords };
}

// Resultado de la búsqueda por paciente → winlab_match (clave: exp). Nunca hace fallar la corrida.
async function upsertMatch(supa, recs, why = "final") {
  const byExp = new Map(); for (const r of recs) byExp.set(r.exp, r);
  const rows = Array.from(byExp.values());
  if (!rows.length) return 0;
  if (DRY_RUN) {
    console.log(`[DRY-RUN] (${why}) winlab_match: ${rows.length} fila(s) NO escritas: ${rows.map((r) => `${expOculto(r.exp)}=${r.status}${r.encontrado_como ? ` («${iniciales(r.encontrado_como)}»)` : ""}`).join(", ")}`);
    return rows.length;
  }
  const { error } = await supa.from(SUPABASE_MATCH_TABLE).upsert(rows, { onConflict: "exp" });
  if (error) throw new Error(`${error.message} (code=${error.code})`);
  console.log(`       OK winlab_match (${why}): ${rows.length} fila(s)`);
  return rows.length;
}

// ── 5. UPSERT MASIVO ───────────────────────────────────────────────────
// Upsert por lotes de 10 con 3 reintentos (1 s, 3 s, 7 s). Devuelve filas enviadas.
// Se llama varias veces por corrida (flush incremental); en DRY_RUN no toca la red.
async function upsert(supa, records, why = "final") {
  const deduped = dedupRecords(records, SUPABASE_CONFLICT);
  if (deduped.length !== records.length) {
    console.log(`[5/5] Dedup: ${records.length} -> ${deduped.length} filas (claves duplicadas en censo: ${records.length - deduped.length})`);
  }
  if (!deduped.length) return 0;
  if (DRY_RUN) {
    console.log(`[DRY-RUN] (${why}) ${deduped.length} fila(s) NO escritas en Supabase`);
    return deduped.length;
  }
  console.log(`[5/5] Upsert (${why}) -> tabla="${SUPABASE_TABLE}" onConflict="${SUPABASE_CONFLICT}" (${deduped.length} filas)`);
  const CHUNK = 10, DELAYS_MS = [1000, 3000, 7000];
  for (let i = 0; i < deduped.length; i += CHUNK) {
    const chunk = deduped.slice(i, i + CHUNK);
    let lastErr = null;
    for (let attempt = 0; attempt <= DELAYS_MS.length; attempt++) {
      const { error } = await supa.from(SUPABASE_TABLE).upsert(chunk, { onConflict: SUPABASE_CONFLICT });
      if (!error) { lastErr = null; break; }
      lastErr = error;
      if (attempt < DELAYS_MS.length) {
        console.log(`       upsert lote ${Math.floor(i / CHUNK) + 1}: ${error.message} (code=${error.code}) → reintento en ${DELAYS_MS[attempt] / 1000}s`);
        await new Promise((r) => setTimeout(r, DELAYS_MS[attempt]));
      }
    }
    if (lastErr) throw new Error(`Supabase upsert fallo: ${lastErr.message} (code=${lastErr.code})`);
  }
  console.log(`       OK upsert (${why}): ${deduped.length} fila(s)`);
  return deduped.length;
}

// Resumen legible del DRY-RUN al final de la corrida.
function dryRunReport(records) {
  const deduped = dedupRecords(records, SUPABASE_CONFLICT);
  console.log(`\n${"─".repeat(60)}`);
  console.log(`[DRY-RUN] ✅  Simulación completa — NADA escrito en Supabase.`);
  console.log(`[DRY-RUN] Filas que se enviarían: ${deduped.length}`);
  console.log(`${"─".repeat(60)}`);
  for (const r of deduped) {
    const reportes = r.data?.reportes || [];
    const conValores = reportes.filter(rep => rep.valores?.length);
    const totalValores = reportes.reduce((n, rep) => n + (rep.valores?.length || 0), 0);
    const estado = reportes.length > 0
      ? `✓ ${reportes.length} reporte(s) | ${totalValores} valor(es) drill-down`
      : `✗ 0 reportes`;
    console.log(`[DRY-RUN]  exp=${expOculto(r.exp).padEnd(12)} ${iniciales(r.paciente)}  →  ${estado}`);
    for (const rep of conValores.slice(0, 3)) {
      const muestra = rep.valores.slice(0, 4).map(v => `${v.estudio}=${v.valor}${v.unidad ? " " + v.unidad : ""}`).join("  |  ");
      const extra = rep.valores.length > 4 ? ` (+${rep.valores.length - 4} más)` : "";
      console.log(`[DRY-RUN]      └ ${muestra}${extra}`);
    }
  }
  console.log(`${"─".repeat(60)}\n`);
}

// Resumen en la pestaña Summary del run de GitHub Actions (si existe la variable).
async function writeStepSummary(resumen, records, censo) {
  const f = process.env.GITHUB_STEP_SUMMARY;
  if (!f) return;
  try {
    const fs = await import("node:fs");
    const sinLabs = censo.length - records.length;
    fs.appendFileSync(f, `### WinLab Scraper\n\n${resumen}\n\n- Con labs: **${records.length}** · Sin labs / sin objetivo: **${sinLabs}** · Censo: ${censo.length}\n`);
  } catch (_) { /* best-effort */ }
}

// ── MODO EXPLORADOR ────────────────────────────────────────────────────
// Cuando no hay pacientes: vuelca el mapa completo de la pantalla actual
// para que podamos descubrir los IDs reales de los campos de busqueda.
async function explorePage(page) {
  const url = page.url();
  console.log(`[EXPLORADOR] URL actual: ${url}`);
  console.log(`[EXPLORADOR] Titulo: ${await page.title()}`);

  const map = await page.evaluate(() => {
    const isVisible = (el) => !!(el.offsetParent || el.getClientRects().length);
    const labelOf = (el) => {
      if (el.id) {
        const lbl = document.querySelector(`label[for="${el.id}"]`);
        if (lbl) return (lbl.innerText || "").trim().slice(0, 60);
      }
      const wrap = el.closest("label");
      if (wrap) return (wrap.innerText || "").trim().slice(0, 60);
      const prev = el.previousElementSibling;
      if (prev && prev.tagName === "LABEL") return (prev.innerText || "").trim().slice(0, 60);
      return null;
    };

    const inputs = Array.from(document.querySelectorAll("input"))
      .filter(isVisible)
      .map((i) => ({
        id: i.id || null, name: i.name || null, type: i.type || null,
        value: (i.value || "").slice(0, 40) || null,
        placeholder: i.placeholder || null,
        label: labelOf(i),
      }));

    const selects = Array.from(document.querySelectorAll("select"))
      .filter(isVisible)
      .map((s) => ({
        id: s.id || null, name: s.name || null,
        label: labelOf(s),
        selected: s.value || null,
        options: Array.from(s.options).slice(0, 80).map((o) => ({
          value: o.value, text: (o.text || "").trim().slice(0, 60),
        })),
      }));

    const buttons = Array.from(document.querySelectorAll('button, input[type="submit"], input[type="button"], input[type="image"], a[onclick], a[href*="javascript"]'))
      .filter(isVisible)
      .map((b) => ({
        tag: b.tagName.toLowerCase(),
        id: b.id || null, name: b.name || null, type: b.type || null,
        value: b.value || null,
        text: (b.innerText || b.alt || "").trim().slice(0, 60) || null,
      }));

    const links = Array.from(document.querySelectorAll("a[href]"))
      .filter(isVisible)
      .map((a) => ({
        text: (a.innerText || a.title || "").trim().slice(0, 60) || null,
        href: (a.getAttribute("href") || "").slice(0, 120),
      }))
      .filter((l) => l.text);

    return { inputs, selects, buttons, links };
  });

  console.log(`[EXPLORADOR] Inputs visibles (${map.inputs.length}):`);
  map.inputs.forEach((i, k) => console.log(`<<<EXPL input:${k}>>> ${JSON.stringify(i)}`));
  console.log(`[EXPLORADOR] Selects visibles (${map.selects.length}):`);
  map.selects.forEach((s, k) => console.log(`<<<EXPL select:${k}>>> ${JSON.stringify(s)}`));
  console.log(`[EXPLORADOR] Botones visibles (${map.buttons.length}):`);
  map.buttons.forEach((b, k) => console.log(`<<<EXPL button:${k}>>> ${JSON.stringify(b)}`));
  console.log(`[EXPLORADOR] Links visibles (${map.links.length}, primeros 50):`);
  map.links.slice(0, 50).forEach((l, k) => console.log(`<<<EXPL link:${k}>>> ${JSON.stringify(l)}`));

  // Tambien escribir archivo JSON completo: se sube como artifact por
  // el workflow. Asi el usuario tiene 2 caminos: copiar las lineas <<<EXPL>>>
  // del log, o bajar el zip del artifact y mandar el archivo.
  try {
    const fs = await import("node:fs");
    const fname = `explorer-${Date.now()}.json`;
    fs.writeFileSync(fname, JSON.stringify({ url, title: await page.title(), ...map }, null, 2));
    console.log(`[EXPLORADOR] Dump completo guardado en artifact: ${fname}`);
  } catch (e) {
    console.log(`[EXPLORADOR] No pude escribir archivo: ${e.message}`);
  }
}

// ── MAIN ───────────────────────────────────────────────────────────────
(async () => {
  const t0 = Date.now();

  if (DRY_RUN) {
    console.log(`\n${"═".repeat(60)}`);
    console.log("  MODO DRY-RUN ACTIVADO");
    console.log("  Recorre todo el flujo de WinLab pero NO escribe en Supabase.");
    console.log(`${"═".repeat(60)}\n`);
  }

  const CTX_OPTS = {
    locale: "es-MX",
    timezoneId: "America/Mexico_City",
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  };
  let browser = await chromium.launch({ headless: true });
  let page = await (await browser.newContext(CTX_OPTS)).newPage();
  page.setDefaultTimeout(SEL_TIMEOUT_MS);
  page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
  // Navegador atascado a media corrida: se cierra (con tope; si no responde se abandona), se abre otro y se vuelve a
  // entrar a WinLab. Devuelve la página nueva y la URL de búsqueda.
  const reiniciar = async () => {
    const viejo = browser;
    await conTope(viejo.close(), WL_PAGE_OP_MS, "cerrar el navegador").catch((e) => console.error(`       ${e.message}`));
    browser = await chromium.launch({ headless: true });
    page = await (await browser.newContext(CTX_OPTS)).newPage();
    page.setDefaultTimeout(SEL_TIMEOUT_MS);
    page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
    await login(page);
    return { page, searchUrl: await captureSearchUrl(page) };
  };

  try {
    const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { transport: ws },
    });

    await login(page);
    const censo = await loadCenso(supa);
    const searchUrl = await captureSearchUrl(page);
    const { records, flushed, aborted } = await scrapeForCenso(page, searchUrl, censo, supa, { reiniciar });

    if (!records.length) {
      // 0 pacientes con labs: casi seguro un cambio de layout/sesión en WinLab. Dump de la
      // pantalla para diagnóstico; la salida ≠ 0 de abajo (cobertura) hace que GitHub avise.
      console.log("[!] 0 pacientes con labs. Dump de la ultima pantalla para diagnostico...");
      await explorePage(page);
    }
    if (DRY_RUN) dryRunReport(records);

    const coverage = censo.length ? records.length / censo.length : 0;
    const resumen = `Pacientes con labs: ${records.length}/${censo.length} (${(coverage * 100).toFixed(0)} %) · filas upserteadas: ${flushed}${aborted ? " · corrida ABORTADA" : ""}${WL_TARGET_EXP.length ? ` · objetivo ${WL_TARGET_EXP.length} paciente(s)` : ""} · ${((Date.now() - t0) / 1000).toFixed(1)}s`;
    await writeStepSummary(resumen, records, censo);
    console.log(`DONE. ${resumen}`);
    await browser.close();
    // Corrida dirigida a un expediente: que ese paciente no tenga labs no es una corrida fallida.
    const minCoverage = WL_TARGET_EXP.length ? 0 : WL_MIN_COVERAGE;
    if (aborted || coverage < minCoverage) {
      console.error(`::error title=WinLab Scraper: cobertura insuficiente::${resumen} (mínimo ${(WL_MIN_COVERAGE * 100).toFixed(0)} %)`);
      process.exit(1);
    }
    process.exit(0);
  } catch (err) {
    console.error("[FATAL]", err.message);
    try {
      const shot = `failure-${Date.now()}.png`;
      await page.screenshot({ path: shot, fullPage: true });
      console.error(`Screenshot guardado: ${shot}`);
    } catch (_) {}
    await browser.close().catch(() => {});
    process.exit(1);
  }
})();
