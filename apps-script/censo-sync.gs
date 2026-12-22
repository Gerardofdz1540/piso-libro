/***************************************************************************************************
 * PisoLibro — Sync Censo (Google Sheet) -> Supabase (patients)
 * --------------------------------------------------------------------------------------------------
 * Flujo:  Editas la hoja  ->  Apps Script empuja SOLO columnas censales  ->  Supabase  ->  Realtime
 *         (canal patients-changes del monolito)  ->  la app se re-renderiza sola.
 *
 * REGLA DE ORO (P0): este script SOLO escribe columnas censales de `patients`
 *   (cama, nombre, exp, edad, dx, esp, adscrito, residente, ingreso, dias, estado, seccion, es_mio)
 *   y las dos columnas de control de cama (cama_app_ts, cama_hoja_prev; ver caso (e) en syncPatients_).
 *   NUNCA toca la tabla `notes` ni ninguna otra columna clinica. UPSERT por ON CONFLICT(cama):
 *   actualiza censales y deja intacto el resto de la fila (id estable -> la nota sigue ligada).
 *   Unica escritura fuera de `patients` (25 nov 2026): el MOTIVO del egreso (alta / defuncion) en la copia de
 *   `archive` del paciente, tomado de las secciones ALTAS y DEFUNCIONES de la hoja, via archive_set_egreso_si_vacio
 *   (atomica: solo escribe si nadie lo eligio antes; ver aplicarEgresosCenso_). Y (25 nov 2026, v2) la seccion
 *   PROCEDIMIENTOS de la hoja en la tabla censo_procedimientos, para el seguimiento de los operados (ver
 *   guardarProcedimientosCenso_). Ninguna de las dos cambia que pacientes se sincronizan.
 *   Y (25 nov 2026, v3) copia a Google Drive las altas en Word que la app sube al bucket «altas» de Supabase
 *   (tabla altas_docs; ver pasarAltasADrive_): solo lee ese bucket y escribe drive_* / error en altas_docs.
 *
 * SEGURIDAD: la SERVICE KEY de Supabase vive SOLO en Script Properties (clave SUPABASE_KEY),
 *   nunca en la hoja ni en el repo. El censo (PHI) viaja de este script a Supabase autenticado por
 *   HTTPS; la hoja no se expone por ningun enlace publico. OJO: el Doc de indicaciones
 *   (INDICACIONES_DOC_ID) SI se descarga por su enlace publico de Google ("cualquiera con el
 *   enlace", export?format=txt) desde Supabase (pg_cron + pg_net, scripts/supabase_indicaciones_doc.sql):
 *   quien tenga ese enlace lee las indicaciones de todo el piso. syncIndicaciones() de este script
 *   lo lee con la cuenta de Google (DocumentApp) y es el camino si el Doc deja de ser publico.
 *
 * INSTALACION (1 sola vez): ver apps-script/README.md. Resumen:
 *   1) Pega este archivo en Extensiones -> Apps Script.
 *   2) Project Settings -> Script Properties -> agrega  SUPABASE_KEY = <service_role key>.
 *   3) Ejecuta createTriggers() una vez (acepta el OAuth).
 ***************************************************************************************************/

// --- CONFIG -------------------------------------------------------------------------------------
// Versión de este archivo (27 oct 2026): se reporta a Supabase una vez al día (config «versiones», función
// pl_reportar_version) y el vigilante la compara con la del repositorio: si no coinciden, falta pegar esta versión.
// Cambiarla en cada cambio del archivo.
var CENSO_SYNC_VERSION = '2026.12.22.1';
var SUPABASE_URL   = 'https://vkxplmrzyqlamxpbtmes.supabase.co';
var CENSO_SHEET_ID = '1ChvdR-DZ8K5Bhl0MYmwW7mLbWioNlc-T';
var CENSO_GID      = 14179734;
var _censoWriteStats_ = { upserts: 0, unchanged: 0 };
// false si la base todavía no tiene patients.hoja_azul (ver syncPatients_): se sincroniza igual, sin la marca de ingreso.
var _hojaAzulCol_ = true;
// Expedientes que siguen en el tablero (tabla patients) al terminar syncPatients_: {exp: n filas}; null = no se sabe
// (25 nov 2026). Mientras el paciente siga ahí (gracia de RETIRO_GRACIA_MIN, guardas) su copia del egreso aún no existe
// y aplicarEgresosCenso_ espera en vez de tomar una copia anterior del mismo expediente.
var _censoExpTablero_ = null;
// Google Doc "INDICACIONES HOSPITALIZACION": su texto completo se empuja a Supabase
// (tabla indicaciones_doc, una sola fila) y la app lo cruza por cama + nombre en cada tarjeta.
var INDICACIONES_DOC_ID = '1gRCydpjiByBjMxp5edTbuiEwrzHTh8Ir2IvgYqZY73A';

// Secciones ADMINISTRATIVAS (no son pacientes activos del piso): se ignoran por completo.
// 25 nov 2026: también «ALTA» en singular y «EGRESOS» (antes sus pacientes se sincronizaban como activos).
var EXCLUDE_ALWAYS_RE = [
  /^ALTAS?\b/, /^DEFUNCION/, /^EGRESOS?\b/, /^PROCEDIMIENTO/, /^INGRESOS/, /MOVIMIENTO/, /^TPN/
];
// Salas de OTROS servicios: se ignoran SUS pacientes, pero un paciente NUESTRO (quirúrgico)
// hospedado ahí SÍ se capta — p. ej. una embarazada de cirugía general en cama de gine (oct 2026,
// cama 2-092): antes la sección entera se descartaba y el paciente no aparecía en el tablero.
var OTHER_WARD_RE = [/ONCOLOG/, /HEMATOLOG/, /GINECOLOG/];

// Servicios "ajenos" para es_mio (FALSE solo si TODOS los componentes estan aqui).
var ES_MIO_EXCL = ['URO', 'UROLOGIA', 'NCX', 'NEUROCX', 'NEUROCIRUGIA', 'TYO'];

// ¿La especialidad es un servicio QUIRÚRGICO que el piso sigue? Se usa para rescatar a nuestros
// pacientes hospedados en salas de otros servicios (gine/onco/hemato). Cirugía = empieza con C y no
// es cardiología; más las subespecialidades quirúrgicas conocidas. Un paciente del servicio de esa
// sala (GO/GINE, ONC, HEM) o sin especialidad NO se capta. Combinaciones ("CG/URO") entran si algún
// componente es quirúrgico.
function isSurgicalService_(esp) {
  var toks = norm_(esp).split(/[\/,+&]+/).map(function (t) { return t.trim(); }).filter(Boolean);
  if (!toks.length) return false;
  return toks.some(function (t) {
    if (/^C[A-Z]*$/.test(t) && t.length <= 5 && !/^CARD/.test(t)) return true;   // CG, CT, CV, CP, CPR, CCR, CMF, CYC, CPL…
    return /^(NCX|NEUROCX|NEUROCIRUGIA|URO|UROLOGIA|ANGIO|MAXILO|PLASTICA|COLOPROCTO|PROCTO|ONCOQX|TRASPLANTE)$/.test(t);
  });
}

// --- ENTRADAS (triggers) ------------------------------------------------------------------------

/** Trigger INSTALABLE onEdit (el simple no permite UrlFetchApp). Sincroniza al editar el censo. */
function onCensoEdit(e) {
  try {
    if (e && e.range && e.range.getSheet && e.range.getSheet().getSheetId() !== CENSO_GID) return;
  } catch (_) { /* si no hay contexto de rango, sincroniza igual */ }
  // Lock no bloqueante: si ya hay un sync corriendo, ese leera el estado mas reciente de la hoja.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try { doSync(); } finally { lock.releaseLock(); }
}

/** Respaldo time-driven (cada 5 min): captura ediciones que el onEdit no haya alcanzado. */
function doSyncScheduled() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try { doSync(); } finally { lock.releaseLock(); }
}

/**
 * MANUAL (editor → doSyncForce → ▶ Ejecutar): una corrida que salta UNA vez la guarda de ">50 % a borrar",
 * para un recambio masivo REAL (p. ej. el sync estuvo caído el fin de semana y hoy medio piso es gente
 * nueva). Mientras esa guarda salta, los pacientes nuevos de camas reasignadas no entran a la app (ver
 * guardUpsert_). Antes corre testParseOnly y confirma que la hoja se lee bien: esta corrida SÍ archiva y
 * retira. La guarda de hoja < 10 sigue puesta (eso huele a error de lectura, no a recambio) y los retiros
 * siguen esperando su gracia de RETIRO_GRACIA_MIN.
 */
function doSyncForce() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('doSyncForce: hay otro sync corriendo; vuelve a ejecutarlo en un minuto.'); return null; }
  try { return doSync({ force: true }); } finally { lock.releaseLock(); }
}

// --- NUCLEO -------------------------------------------------------------------------------------

/** Lee la hoja, parsea, deduplica/cuarentena y hace UPSERT column-scoped a Supabase. opts.force: ver doSyncForce. */
function doSync(opts) {
  _censoWriteStats_ = { upserts: 0, unchanged: 0 };
  _hojaAzulCol_ = true;
  _censoExpTablero_ = null;
  var key = PropertiesService.getScriptProperties().getProperty('SUPABASE_KEY');
  if (!key) { Logger.log('FALTA Script Property SUPABASE_KEY'); throw new Error('Falta SUPABASE_KEY en Script Properties'); }

  var rows = readCensoRows_();                 // valores crudos de la hoja
  var parsed = parseCenso_(rows);              // [{cama,exp,nombre,...,seccion}] ya filtrado por seccion
  var result = dedupAndQuarantine_(parsed);    // {keep:[...], avisos:[...]}

  if (result.avisos.length) logQuarantine_(key, result.avisos);

  // 1) dedup por CAMA: si la hoja tiene el mismo cuarto repetido (dos pacientes en una cama),
  // un upsert ON CONFLICT(cama) con ambos revienta con "cannot affect row a second time" y
  // TODA la sincronización falla. Quitamos el duplicado (gana el de más abajo en la hoja) y
  // lo logueamos a sync_log para que sea visible.
  //    Antes, cada paciente en cama sin número (EXT…) recibe su cama única (camasUnicas_): ya no chocan entre sí.
  var dd = dedupByCama_(camasUnicas_(result.keep.map(toPatientRow_)), key);

  // 2) RECONCILIACIÓN identidad-segura (Supabase REFLEJA la hoja, no solo acumula):
  //    (a) RETIRO — paciente que ya NO está en la hoja (alta/defunción) y cuya fila vino del
  //        sheet-sync → se retira. SIN esto los egresos quedaban como FANTASMAS en la app
  //        (la queja "el 83 ya no es Claudio"). NO toca pacientes agregados a mano en la app.
  //    (b) REASIGNACIÓN — misma cama con OTRO exp → borra fila+nota vieja para que el nuevo
  //        ocupante NO herede la nota clínica del anterior (fuga clínica del upsert-por-cama).
  //    GUARDAS anti-catástrofe dentro de syncPatients_ (hoja <10 o borrar >50% → solo upsert de las
  //    camas que no necesitan reconciliar; las demás se retienen y se avisa en sync_log).
  var retired = syncPatients_(key, dd.rows, opts);

  Logger.log('Sync OK: ' + dd.rows.length + ' capturados, ' + _censoWriteStats_.upserts + ' upserts, ' + _censoWriteStats_.unchanged + ' sin cambios, ' + retired + ' retirados, ' + dd.dups + ' camas duplicadas, ' + result.avisos.length + ' avisos de expediente repetido.');
  // 3) Motivo del egreso desde las secciones ALTAS / DEFUNCIONES de la hoja (25 nov 2026). Nunca rompe el sync.
  aplicarEgresosCenso_(key, parsed._egresos, parsed);
  // 4) Sección PROCEDIMIENTOS → censo_procedimientos (25 nov 2026, v2). Nunca rompe el sync.
  guardarProcedimientosCenso_(key, parsed._procedimientos, parsed._fechaCenso, parsed._fechaCensoRespaldo);
  // 5) Altas (.docx) que la app subió a Storage → Google Drive (25 nov 2026, v3). Nunca rompe el sync.
  try { pasarAltasADrive_(key); } catch (_) { /* pasarAltasADrive_ ya atrapa sus errores */ }
  reportarVersion_(key, 'censo-sync', CENSO_SYNC_VERSION);
  return { capturados: dd.rows.length, upserts: _censoWriteStats_.upserts, sin_cambios: _censoWriteStats_.unchanged, retired: retired, camas_duplicadas: dd.dups, avisos: result.avisos.length };
}

/** Reporta la versión instalada (una vez al día; si falla, se reintenta en la siguiente corrida y nunca detiene el sync). */
function reportarVersion_(key, pieza, version) {
  try {
    var ps = PropertiesService.getScriptProperties();
    var marca = version + '|' + new Date().toISOString().slice(0, 10);
    if (ps.getProperty('VERSION_REPORTADA') === marca) return;
    var res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/rpc/pl_reportar_version', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { apikey: key, Authorization: 'Bearer ' + key },
      payload: JSON.stringify({ p_pieza: pieza, p_version: version })
    });
    if (res.getResponseCode() >= 200 && res.getResponseCode() < 300) ps.setProperty('VERSION_REPORTADA', marca);
  } catch (e) { Logger.log('reportarVersion_: ' + e); }
}

/** Lee el censo por gid; si cambió el gid, exige una única pestaña con encabezados censales. */
function readCensoRows_() {
  var ss = SpreadsheetApp.openById(CENSO_SHEET_ID), sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getSheetId() === CENSO_GID) return conColores_(sheets[i].getDataRange());
  }
  var candidates = [];
  sheets.forEach(function (sheet) {
    var range = sheet.getDataRange(), rows = range.getValues();
    var hasHeader = rows.slice(0, 8).some(function (row) {
      var up = row.map(norm_);
      return up.indexOf('CAMA') >= 0 && contains_(up, 'NOMBRE') && contains_(up, 'EXPEDIENTE');
    });
    if (hasHeader) candidates.push({ range: range, rows: rows });
  });
  if (candidates.length !== 1) throw new Error('Censo: se esperaba una sola pestaña con CAMA/NOMBRE/EXPEDIENTE; encontradas: ' + candidates.length + '. No se sincronizó.');
  return conColores_(candidates[0].range, candidates[0].rows);
}

/**
 * Valores de la hoja con sus colores de fondo en `rows._bg` (misma forma que los valores; propiedad no enumerable, así
 * las filas siguen siendo la matriz de siempre). 12 nov 2026: la hoja marca los INGRESOS pintando la fila de azul claro y
 * la app los pinta de otro color en el navegador de camas (parseCenso_ → azul → patients.hoja_azul).
 * Si los colores no se pueden leer o no cuadran con los valores, se sincroniza igual, sin la marca (nunca falla por esto).
 */
function conColores_(range, rows) {
  rows = rows || range.getValues();
  try {
    var bg = range.getBackgrounds();
    if (bg && bg.length === rows.length) Object.defineProperty(rows, '_bg', { value: bg });
    else Logger.log('Censo: los colores de la hoja no cuadran con las filas (' + (bg ? bg.length : 'sin colores') + ' vs ' + rows.length + '); se sincroniza sin la marca de ingreso.');
  } catch (e) {
    Logger.log('Censo: no se pudieron leer los colores de la hoja (' + e + '); se sincroniza sin la marca de ingreso.');
  }
  return rows;
}

/**
 * ¿El color de fondo de una celda es el AZUL con que la hoja marca los ingresos? La hoja usa «azul aciano claro 3»
 * (#c9daf8) en toda la fila. Se acepta cualquier azul o celeste de relleno: tono entre cian y azul, con color y sin ser
 * oscuro. NO cuentan el azul marino de la columna de la izquierda y de los encabezados de sección (#051643, #001746…),
 * ni el blanco, los grises, el verde, el rojo, el amarillo o el morado claros.
 */
function esAzulHoja_(hex) {
  var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex == null ? '' : hex).trim());
  if (!m) return false;
  var r = parseInt(m[1], 16) / 255, g = parseInt(m[2], 16) / 255, b = parseInt(m[3], 16) / 255;
  var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  if (d < 0.04) return false;                              // blanco, gris o negro
  var s = d / (1 - Math.abs(2 * l - 1));
  var h = max === r ? ((g - b) / d) % 6 : (max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  h = (h * 60 + 360) % 360;
  return h >= 175 && h <= 250 && s >= 0.2 && l >= 0.4 && l <= 0.95;
}

/** ¿La fila del paciente está pintada de azul? Cuenta la celda del NOMBRE, o las de CAMA y EXPEDIENTE juntas (una sola celda suelta de otra columna no). */
function filaAzul_(bgRow, col) {
  if (!bgRow) return false;
  var az = function (i) { return i >= 0 && esAzulHoja_(bgRow[i]); };
  return az(col.nombre) || (az(col.cama) && az(col.exp));
}

/**
 * Parser robusto a la menseria:
 *  - Encuentra la fila de encabezados (CAMA + NOMBRE + EXPEDIENTE) y mapea columnas por nombre.
 *  - Fila = PACIENTE si EXP y NOMBRE no vacios. Fila-encabezado de seccion = exp vacio y 1-2 celdas.
 *  - seccion = ultimo encabezado visto. Ignora las secciones administrativas (EXCLUDE_ALWAYS_RE) y,
 *    en salas de otro servicio (OTHER_WARD_RE: gine/onco/hemato), deja solo a nuestros quirúrgicos.
 */
function parseCenso_(rows) {
  var headerRow = -1, col = {};
  for (var r = 0; r < Math.min(rows.length, 8); r++) {
    var up = rows[r].map(function (c) { return norm_(c); });
    if (up.indexOf('CAMA') >= 0 && contains_(up, 'NOMBRE') && contains_(up, 'EXPEDIENTE')) { headerRow = r; mapCols_(up, col); break; }
  }
  if (headerRow < 0) throw new Error('No se encontro la fila de encabezados (CAMA/NOMBRE/EXPEDIENTE).');

  var out = [], section = 'PISO';   // primer bloque es PISO (implicito)
  var etiqueta = 'PISO';            // última sección de pacientes RECONOCIDA (ver seccionReconocida_)
  var sueltaTras = false;           // hubo un encabezado o celda suelta que no se reconoce después de `etiqueta`
  var egresos = [];                 // filas de ALTAS / DEFUNCIONES (ver egresoTipoSeccion_)
  Object.defineProperty(out, '_egresos', { value: egresos });   // no enumerable: la lista de pacientes no cambia
  // Sección PROCEDIMIENTOS (25 nov 2026, v2): las cirugías y procedimientos del día, para el seguimiento de los operados
  // (guardarProcedimientosCenso_). Igual que _egresos: aparte y no enumerable, no se sincronizan a patients.
  var procs = [];
  Object.defineProperty(out, '_procedimientos', { value: procs });
  // Fecha del censo (A2). 25 nov 2026 (revisión): si no se entiende se usa hoy, pero queda marcado (_fechaCensoRespaldo)
  // para que guardarProcedimientosCenso_ no vuelva a insertar la lista de ayer con la fecha de hoy.
  var fechaLeida = fechaCensoLeida_(rows, headerRow);
  Object.defineProperty(out, '_fechaCenso', { value: fechaLeida || hoyScript_() });
  Object.defineProperty(out, '_fechaCensoRespaldo', { value: !fechaLeida });
  var bg = rows._bg || null;        // colores de fondo (conColores_); sin ellos nadie sale marcado
  for (var i = headerRow + 1; i < rows.length; i++) {
    var row = rows[i];
    // DETENER en una 2a fila-encabezado: la hoja trae OTRA tabla mas abajo con columnas en
    // distinto orden (ej. "NUMERO DE EXPEDIENTE | NOMBRE DEL PACIENTE | EDAD | CIRUJANO A
    // CARGO | ..."). Reusar el mapeo de la 1a tabla la corrompia (exp<-nombre, nombre<-edad,
    // el header entraba como paciente). Esa 2a tabla NO se sincroniza.
    // Una fila con expediente válido es un PACIENTE aunque su dx/adscrito contengan palabras de
    // encabezado ("PACIENTE POSTOPERADA…", "CIRUJANO DE GUARDIA"): antes cortaba la tabla ahí y
    // todos los de abajo se "retiraban" (archivo + borrado) en la siguiente corrida.
    if (looksLikeHeader_(row) && !expLooksValid_(cell_(row, col.exp))) break;
    var exp = cell_(row, col.exp), nombre = cell_(row, col.nombre);
    if (exp && nombre) {
      // Guarda anti-mismap: un expediente real es numerico (ej. "26-13060"). Si "exp" trae
      // un nombre (letras), la fila esta mal mapeada (2a tabla) -> saltarla.
      if (!expLooksValid_(exp)) continue;
      if (sectionExcludedAlways_(section)) {           // ALTAS/DEFUNCIONES/… -> nunca se sincroniza
        // …pero las filas de ALTAS y DEFUNCIONES dicen el MOTIVO del egreso (25 nov 2026): se juntan aparte
        // (out._egresos, no enumerable) para aplicarEgresosCenso_. Las demás administrativas no.
        // El tipo lo dan la sección Y la columna ESTADO (egresoTipoFila_); si se contradicen → 'duda' (no se aplica).
        var tipoEg = egresoTipoFila_(section, cell_(row, col.estado));
        if (tipoEg) egresos.push({ exp: exp, nombre: nombre, tipo: tipoEg });
        if (/^PROCEDIMIENTO/.test(norm_(section))) {
          procs.push({ cama: cell_(row, col.cama), exp: exp, nombre: nombre, edad: cell_(row, col.edad), dx: cell_(row, col.dx),
            esp: cell_(row, col.esp), adscrito: cell_(row, col.adscrito), residente: cell_(row, col.residente) });
        }
        continue;
      }
      // Sala de otro servicio (gine/onco/hemato): solo NUESTROS pacientes quirúrgicos.
      if (sectionOtherWard_(section) && !isSurgicalService_(cell_(row, col.esp))) continue;
      out.push({
        cama:      cell_(row, col.cama),
        exp:       exp,
        nombre:    nombre,
        edad:      cell_(row, col.edad),
        dx:        cell_(row, col.dx),
        esp:       cell_(row, col.esp),
        adscrito:  cell_(row, col.adscrito),
        residente: cell_(row, col.residente),
        ingreso:   toISODate_(row[col.ingreso]),
        _invalidIngreso: String(row[col.ingreso] == null ? '' : row[col.ingreso]).trim() !== '' && !toISODate_(row[col.ingreso]),
        dias:      toInt_(cell_(row, col.dias)),
        estado:    cell_(row, col.estado),
        // Una cama de piso («3-181») debajo de un título desconocido no hereda la terapia intensiva de arriba.
        seccion:   sueltaTras && /^(UCI|UTI)/.test(etiqueta) && /^\d+\s*-\s*\d+/.test(cell_(row, col.cama)) ? 'PISO' : etiqueta,
        azul:      filaAzul_(bg && bg[i], col)
      });
    } else if (!exp) {
      var nonEmpty = row.map(function (c) { return String(c == null ? '' : c).trim(); }).filter(Boolean);
      // Fila-encabezado de SECCION: 1-2 celdas Y la 1a NO parece una cama. Un paciente a medio
      // capturar (cama puesta pero exp/nombre aun vacios, ej "3-184" + dx, 2 celdas) NO debe
      // leerse como encabezado: corrompia "seccion" con un numero de cama Y -peor- podia
      // DES-excluir una seccion ya excluida (si cae tras ALTAS/DEFUNCIONES) -> fuga de un egreso
      // al censo activo. La identidad de seccion la dan los nombres reales (ALTAS, UCIA, ...).
      if (nonEmpty.length >= 1 && nonEmpty.length <= 2 && !looksLikeCama_(nonEmpty[0])) {
        section = norm_(nonEmpty[0]);
        // 21 dic 2026: una celda suelta (un nombre, un diagnóstico, «ESTABLE», «#REF!») quedaba como la sección de todos los
        // de abajo. Quién entra y quién no se decide igual que antes; solo cambia el nombre de sección que se guarda.
        if (seccionReconocida_(section)) { etiqueta = section; sueltaTras = false; } else sueltaTras = true;
      }
      // 25 nov 2026 (revisión): un encabezado administrativo con contador o fecha al lado («INGRESOS | 5 | 25/11/2026»,
      // 3+ celdas) cierra la sección PROCEDIMIENTOS; antes sus pacientes entraban como operados. Solo al salir de
      // PROCEDIMIENTOS y solo hacia otra sección administrativa: los pacientes sincronizados no cambian.
      else if (nonEmpty.length >= 3 && /^PROCEDIMIENTO/.test(norm_(section)) && encabezadoConNotas_(nonEmpty)) section = norm_(nonEmpty[0]);
    }
  }
  // Si más de la mitad de los pacientes sale «azul» no son ingresos: es el diseño de la hoja (bandas de color, una
  // columna pintada). Se ignora la marca completa en vez de pintar media hoja de ingreso.
  var nAzul = out.filter(function (p) { return p.azul; }).length;
  if (out.length >= 6 && nAzul * 2 > out.length) {
    out.forEach(function (p) { p.azul = false; });
    Logger.log('Censo: ' + nAzul + ' de ' + out.length + ' filas pintadas de azul: se toma como diseño de la hoja y no se marca ningún ingreso por color.');
  }
  return out;
}

// ¿El texto es el nombre de una sección de pacientes? Todas sus palabras son de sala o servicio (misma idea que
// REG_SECCIONES en registro-pacientes.gs). Si el hospital abre una sección con otro nombre, agregar aquí su palabra.
var SECCION_PALABRAS = ['PISO', 'RECUPERACION', 'PEDIATRIA', 'MEDICINA', 'INTERNA', 'ONCOLOGIA', 'GINECOLOGIA', 'HEMATOLOGIA', 'OBSTETRICIA', 'CIRUGIA', 'GENERAL', 'URGENCIAS', 'TERAPIA',
  'INTENSIVA', 'INTERMEDIA', 'INTERMEDIOS', 'CUIDADOS', 'INTENSIVOS', 'OTRAS', 'OTROS', 'CAMAS', 'INHABILITADAS', 'AREA', 'MANTENIMIENTO', 'SALA', 'UCIA', 'UCI', 'UTI', 'UCIN', 'UCIP', 'UCIPE', 'ADULTOS',
  'QUIROFANO', 'TRAUMATOLOGIA', 'ORTOPEDIA', 'TRAUMA', 'CHOQUE', 'CORTA', 'ESTANCIA', 'HOSPITALIZACION', 'AISLADOS', 'AISLAMIENTO', 'QUEMADOS', 'NEONATOS', 'CARDIOLOGIA', 'NEUROCIRUGIA', 'UROLOGIA',
  'TRASPLANTES', 'UNIDAD', 'PEDIATRICA', 'PEDIATRICO', 'PEDIATRICOS', 'PRIMER', 'PRIMERO', 'SEGUNDO', 'TERCER', 'TERCERO', 'CUARTO', 'QUINTO', 'CENSABLES', 'OBSERVACION', 'CORONARIA', 'CORONARIOS',
  'NEONATAL', 'NEONATALES', 'NEFROLOGIA', 'HEMODIALISIS', 'GASTROENTEROLOGIA', 'NEUROLOGIA', 'INFECTOLOGIA', 'EXTRA', 'EXTRAS', 'NORTE', 'SUR', 'CUNERO', 'CUNEROS',
  'CARDIOVASCULAR', 'VASCULAR', 'TORAX', 'PLASTICA', 'TOCOCIRUGIA', 'CG', 'CT', 'NO', 'FORANEOS', 'CRITICA', 'QX', 'PACIENTES', 'DE', 'DEL', 'LA', 'EN', 'Y'];
function seccionReconocida_(texto) {
  var s = norm_(texto);
  if (!s || s.length > 60 || sectionExcludedAlways_(s)) return false;
  var pal = s.split(/[\s\/,.\-:()]+/).filter(Boolean);
  return pal.some(function (w) { return w.length > 2 && w !== 'PACIENTES' && SECCION_PALABRAS.indexOf(w) !== -1; })
    && pal.every(function (w) { return SECCION_PALABRAS.indexOf(w) !== -1 || /^\d{1,3}(ER|DO|TO|RO|O|°|º)?$/.test(w); });
}

// ¿La fila parece un ENCABEZADO de columnas (otra tabla)? True si >=2 celdas son keywords
// de encabezado. Las filas-encabezado de SECCION (1 sola celda "PISO"/"UCIA") NO disparan.
function looksLikeHeader_(row) {
  var KW = ['CAMA', 'EXPEDIENTE', 'NUMERO DE EXPEDIENTE', 'NOMBRE', 'PACIENTE', 'EDAD',
    'DIAGNOSTICO', 'ESPECIALIDAD', 'SERVICIO', 'ADSCRITO', 'RESIDENTE', 'CIRUJANO', 'ESTADO'];
  var hits = 0;
  for (var i = 0; i < row.length; i++) {
    var c = norm_(row[i]);
    if (!c || c.length > 30) continue;   // un encabezado es corto; un dx largo con "PACIENTE" no lo es
    for (var j = 0; j < KW.length; j++) { if (c.indexOf(KW[j]) >= 0) { hits++; break; } }
    if (hits >= 2) return true;
  }
  return false;
}

// ¿Fila con 3+ celdas que es un encabezado de sección administrativa con anotaciones? La 1a celda EMPIEZA con el
// nombre de la sección (ALTAS, DEFUNCIONES, EGRESOS, INGRESOS, MOVIMIENTOS, TPN) y las demás son notas cortas
// (números, fechas o a lo más una palabra: «5», «25/11/2026», «TOTAL: 5»), no un nombre ni un diagnóstico. 25 nov 2026.
var SECCION_ADMIN_INICIO_RE = /^(ALTAS?\b|DEFUNCION|EGRESOS?\b|INGRESOS|MOVIMIENTO|TPN\b)/;
function encabezadoConNotas_(celdas) {
  var primera = norm_(celdas[0]);
  if (primera.length > 40 || !SECCION_ADMIN_INICIO_RE.test(primera) || !sectionExcludedAlways_(primera)) return false;
  for (var i = 1; i < celdas.length; i++) {
    var c = norm_(celdas[i]);
    if (c.length > 20 || (c.match(/[A-Z]{2,}/g) || []).length > 1) return false;
  }
  return true;
}

// ¿El texto parece una CAMA (no un encabezado de seccion)? Camas: "3-181", "2-026", "UCI 3",
// "UTI AIS", "UTI-3", "EXT", "RECU". Cuida los HOMONIMOS por \b: "UCIA"/"RECUPERACION" son
// SECCIONES (no llevan boundary tras el prefijo) y SI deben fijar seccion.
function looksLikeCama_(s) {
  var c = norm_(s);
  return /^\d/.test(c) || /^(UCI|UTI|EXT|RECU)\b/.test(c);
}

// Un expediente real es numerico (ej. "26-13060", "2613060"). Rechaza valores con corridas
// de >=3 letras (un nombre mal mapeado a la columna exp).
function expLooksValid_(exp) {
  var e = String(exp == null ? '' : exp).trim();
  return /\d/.test(e) && !/[A-Za-z]{3,}/.test(e);
}

/**
 * Dedup por expediente, agrupando por PERSONA (mismo exp ya no implica misma persona).
 *  - Mismo exp en 2+ camas, MISMA persona -> conserva SOLO una cama (UCI/UTI gana a piso).
 *  - Mismo exp con NOMBRES distintos (error de captura en la hoja) -> se sincronizan TODOS (17 oct
 *    2026): es más importante que el paciente aparezca en la app. Antes se ponían en cuarentena: no
 *    entraba ninguno y el que ya estaba en la app se retiraba a los 12 min (caso real 3-154/3-189).
 *    Se deja aviso en sync_log para corregirlo en la hoja; syncPatients_ distingue a esas personas
 *    por nombre (sheetCamaFor_ / sameOccupant_) para no cruzar sus notas.
 * Devuelve { keep, avisos } (avisos = filas para sync_log).
 */
function dedupAndQuarantine_(list) {
  var byExp = {};
  list.forEach(function (p) { (byExp[p.exp] = byExp[p.exp] || []).push(p); });

  var keep = [], avisos = [];
  Object.keys(byExp).forEach(function (exp) {
    var grp = byExp[exp];
    if (grp.length === 1) { keep.push(grp[0]); return; }

    var people = groupPeople_(grp);
    if (people.length > 1) {
      avisos.push({ exp: exp, camas: grp.map(function (p) { return p.cama; }).join(', '),
                    nombres: grp.map(function (p) { return p.nombre; }).join(' | '),
                    motivo: 'exp_repetido_sincronizado' });
    }

    people.forEach(function (rows) {
      if (rows.length === 1) { keep.push(rows[0]); return; }
      // misma persona en varias camas -> UCI/UTI gana a piso
      var ref = rows.slice().sort(function (a, b) { return nameTokens_(b.nombre).length - nameTokens_(a.nombre).length; })[0];
      var uci = rows.filter(function (p) { return /^(UCI|UTI)/i.test(String(p.cama || '').trim()); });
      keep.push(uci.length ? uci[0] : rows[0]);
      avisos.push({ exp: exp, camas: rows.map(function (p) { return p.cama; }).join(', '),
                    nombres: ref.nombre, motivo: uci.length ? 'dedup_uci_gana_a_piso' : 'dedup_misma_persona_multi_cama' });
    });
  });
  return { keep: keep, avisos: avisos };
}

// Agrupa filas por PERSONA. Una fila entra a un grupo solo si es la misma persona que TODOS sus miembros
// y no encaja también en otro grupo: un nombre incompleto ("PEREZ RUIZ", solo apellidos) que encaja con
// dos personas distintas queda aparte en vez de juntarlas (antes se quedaba una sola fila y las otras dos
// personas no entraban al censo).
function groupPeople_(rows) {
  rows = rows || [];
  // Fila ambigua: encaja con dos filas que entre sí son personas distintas → va sola.
  var amb = rows.map(function (r, i) {
    var m = rows.filter(function (s, j) { return j !== i && samePerson_(r.nombre, s.nombre); });
    return m.some(function (s) { return m.some(function (t) { return s !== t && !samePerson_(s.nombre, t.nombre); }); });
  });
  var people = [];
  rows.forEach(function (p, i) {
    if (amb[i]) { var solo = [p]; solo.ambig = true; people.push(solo); return; }
    var fits = people.filter(function (g) { return !g.ambig && g.every(function (q) { return samePerson_(p.nombre, q.nombre); }); });
    if (fits.length === 1) fits[0].push(p); else people.push([p]);
  });
  return people;
}

// ¿Dos nombres son casi iguales (corrección de dedo en la hoja)? Mismo número de palabras y todas iguales
// salvo UNA, que solo puede diferir por una letra (palabras de 5+ letras: PERES/PEREZ) o ser abreviatura
// de apellido (HDZ/HDEZ ↔ HERNANDEZ: misma inicial, a lo más una vocal y sus letras en orden). Así
// ANA/ADRIANA, JUAN/JULIAN, LUIS/LUISA o ROSA/ROSARIO NO son "casi iguales". Solo se usa con expediente
// ambiguo, junto con la edad (closePerson_) y con "no es el nombre de la otra persona".
function closeName_(n1, n2) {
  var a = nameTokens_(n1), b = nameTokens_(n2);
  if (!a.length || a.length !== b.length) return false;
  var used = {}, diffs = 0;
  var ok = a.every(function (t) {
    for (var i = 0; i < b.length; i++) if (!used[i] && b[i] === t) { used[i] = true; return true; }
    for (var j = 0; j < b.length; j++) if (!used[j] && tokenClose_(t, b[j])) { used[j] = true; diffs++; return true; }
    return false;
  });
  return ok && diffs <= 1;
}
function tokenClose_(t, u) {
  if (t === u) return true;
  if (t.length >= 5 && u.length >= 5 && editDistance1_(t, u)) return true;
  var sh = t.length <= u.length ? t : u, lo = t.length <= u.length ? u : t;
  var vowels = (sh.match(/[AEIOU]/g) || []).length;
  if (sh.length >= 2 && sh.length <= 5 && vowels <= 1 && lo.length > sh.length && sh[0] === lo[0]) {   // abreviatura
    var j = 0;
    for (var i = 0; i < lo.length && j < sh.length; i++) if (lo[i] === sh[j]) j++;
    if (j === sh.length) return true;
  }
  return false;
}
// ── Expediente ÚNICO: ¿la fila de Supabase (r) y la de la hoja (s) son la misma persona? ─────────────────────────
// Manda el expediente (como siempre) salvo que el nombre PRUEBE que es otra persona:
//   · MISMA persona si TODAS las palabras de uno de los dos nombres encajan, una a una, en el otro: iguales, mismo
//     sonido (DIAS/DIAZ, BAEZ/VAES), error de dedo o letras cruzadas (JUAM/JUAN, JUNA/JUAN, GRACIA/GARCIA; dos
//     letras en palabras de 7+), abreviatura (HDZ, FCO, ALEJ), inicial (J, L) o palabras juntas o separadas
//     (DELACRUZ / DE LA CRUZ, MONTESDEOCA, MARIAJOSE). Así siguen las correcciones y los nombres que se completan.
//   · OTRA persona si a LOS DOS nombres les sobra alguna palabra: hermanos (JUAN/MARIA, JUAN/JUANA), un exp copiado a
//     otro ingreso, el caso real de la 3-154/3-189 (un solo apellido en común).
//   · La EDAD no cuenta: mientras se reescribe una fila, la hoja conserva la edad del ocupante anterior.
//   · No identificados (DESCONOCIDO, FEMENINA, N.N., RN, HIJO DE…): el que se identifica sigue siendo él; uno con
//     nombre que pasa a no identificado es OTRO ingreso. Sin nombre en alguno: decide el expediente.
function namesCompatible_(r, s) {
  if (!s) return true;
  var a = nameWords_(r && r.nombre || ''), b = nameWords_(s.nombre || '');
  if (!a.length || !b.length || namePlaceholder_(a)) return true;
  if (namePlaceholder_(b)) return false;
  var cov = coverWords_(a, b);
  return cov.a || cov.b;
}
// Palabras para namesCompatible_: sin acentos ni signos; DE/DEL/LA/LAS/LOS se pegan a la palabra siguiente
// (DE LA CRUZ → DELACRUZ, núcleo CRUZ); abreviaturas y apodos usuales al nombre completo (MA → MARIA, LUPE →
// GUADALUPE, PACO → FRANCISCO); las iniciales (J, L) se quedan. Solo apodos que no son ambiguos (BETO, FER, ALE no).
var NAME_PARTICLE = { DE: 1, DEL: 1, LA: 1, LAS: 1, LOS: 1 };
var NAME_EXPAND = { MA: 'MARIA', GPE: 'GUADALUPE', LUPE: 'GUADALUPE', LUPITA: 'GUADALUPE', PACO: 'FRANCISCO', PANCHO: 'FRANCISCO',
  PEPE: 'JOSE', CHUY: 'JESUS', CHUCHO: 'JESUS', CONCHA: 'CONCEPCION', CONCHITA: 'CONCEPCION', NACHO: 'IGNACIO', MEMO: 'GUILLERMO',
  LALO: 'EDUARDO', TONO: 'ANTONIO', TONA: 'ANTONIA', CHAVA: 'SALVADOR', QUIQUE: 'ENRIQUE', LOLA: 'DOLORES', TERE: 'TERESA',
  PATY: 'PATRICIA', MAGO: 'MARGARITA', MAGOS: 'MARGARITA', FCO: 'FRANCISCO', FCA: 'FRANCISCA' };
function nameWords_(name) {
  var out = [], pre = '';
  norm_(name).replace(/[^A-Z\s]/g, ' ').split(/\s+/).forEach(function (w) {
    if (!w || w === 'Y') return;
    if (NAME_PARTICLE[w]) { pre += w; return; }
    w = NAME_EXPAND[w] || w;
    out.push({ w: pre + w, core: w }); pre = '';
  });
  if (pre) out.push({ w: pre, core: pre });
  return out;
}
// Nombre de paciente aún no identificado (DESCONOCIDO y sus errores de dedo, FEMENINA, N.N., S/N, RN, HIJO DE…, SIN
// IDENTIFICAR, IGNORADO, ANÓNIMO, SIN DATOS, XX) o solo iniciales (N N, X). Una "N" suelta junto a palabras reales
// (PEREZ N JUAN: apellido que aún no se sabe) NO vuelve comodín al nombre entero: vale por una palabra (coverWords_).
var NAME_PLACEHOLDER_RE = /^(DESCON[A-Z]*|DESCO|DESC|NN|RN|RECIEN|NACID[OA]|IDENT|IDENTIF[A-Z]*|IGNORAD[OA]|ANONIM[OA]|INCOGNIT[OA]|FILIAD[OA]|REGISTRAD[OA]|REGISTRO|NI|NOMBRE|PACIENTE|MASC|MASCULIN[OA]|FEM|FEMENIN[OA]|XX+|DATOS|HIJ[OA]|BEBE|PRODUCTO|MUJER|HOMBRE)$/;
function namePlaceholder_(words) {
  return words.some(function (x) { return NAME_PLACEHOLDER_RE.test(x.core) || (x.core.length >= 9 && editDistance_(x.core, 'DESCONOCIDO') <= 2); })
    || words.every(function (x) { return /^[NXSDI]$/.test(x.core); });
}
// "N" o "X" sueltas: apellido/nombre que aún no se sabe → encaja con cualquier palabra que sobre del otro nombre.
function nameWild_(x) { return /^[NX]$/.test(x.core); }
// ¿Mismo nombre (palabra por palabra, ya normalizado y con apodos/abreviaturas expandidos)?
function exactName_(r, s) {
  var a = nameWords_(r && r.nombre || ''), b = nameWords_(s && s.nombre || '');
  return a.length > 0 && a.length === b.length && a.every(function (x, i) { return x.w === b[i].w; });
}
// ¿Todas las palabras de a (o todas las de b) encajan, una a una, en el otro nombre? → { a, b }
function coverWords_(a, b) {
  var ua = a.map(function () { return 0; }), ub = b.map(function () { return 0; });   // 0 = sin par; 1 = igual; 2 = parecida
  var pass = function (eq, kind) {
    a.forEach(function (x, i) {
      if (ua[i]) return;
      for (var j = 0; j < b.length; j++) if (!ub[j] && eq(x, b[j])) { ua[i] = ub[j] = kind; return; }
    });
  };
  pass(function (x, y) { return x.w === y.w; }, 1);
  pass(function (x, y) { return x.core === y.core || x.w === y.core || x.core === y.w; }, 1);
  pass(function (x, y) { return wordClose_(x.core, y.core) || wordClose_(x.w, y.w); }, 2);
  joinCover_(a, ua, b, ub); joinCover_(b, ub, a, ua);
  // "N"/"X" sueltas que quedaron sin par valen por UNA palabra que sobre del otro nombre (PEREZ N JUAN / PEREZ GOMEZ JUAN).
  var wild = function (a, ua, b, ub) {
    a.forEach(function (x, i) {
      if (ua[i] || !nameWild_(x)) return;
      for (var j = 0; j < b.length; j++) if (!ub[j]) { ua[i] = ub[j] = 1; return; }
    });
  };
  wild(a, ua, b, ub); wild(b, ub, a, ua);
  // Una sola palabra corta (3 letras: ANA/AMA, DIA/DIAZ, LUI/LUIS) con un error de dedo, si TODAS las demás son iguales.
  var ia = ua.indexOf(0), ib = ub.indexOf(0);
  if (ia >= 0 && ib >= 0 && ua.indexOf(0, ia + 1) < 0 && ub.indexOf(0, ib + 1) < 0
      && ua.every(function (k, i) { return i === ia || k === 1; }) && ub.every(function (k, j) { return j === ib || k === 1; })) {
    if (shortWordFix_(a[ia].core, b[ib].core)) ua[ia] = ub[ib] = 2;
  }
  return { a: ua.every(Boolean), b: ub.every(Boolean) };
}
// Palabra corta (3 letras) con un error de dedo: solo si una es la otra sin la última letra (DIA/DIAZ, LUI/LUIS) o cambia
// UNA consonante (AMA/ANA). Una vocal distinta o una letra de más en medio ya es otro nombre (LUZ/LIZ, EVA/IVA, LUZ/LUIS,
// IAN/IVAN, LIA/LILA); y si la corta es un nombre de pila completo (NOE/NOEL, ELI/ELIA, LEO/LEON) o las dos lo son
// (ANA/ADA), son dos personas, como JUAN/JUANA.
var SHORT_GIVEN_NAMES = {};
'ANA EVA IVA LUZ LIZ LIA MIA ZOE NOE ELI ELY IAN LEO SOL PAZ ALI ADA IDA EMA AMY RUT GIL ABI ABY ARI BEA ISA IVO JOB JON KIM LEA LIS LUA MAX MEL NOA NIA PIA RAY REY ROY SAM TEO UMA VAL JOE GUS TOM ANI ANY AZU LUIS IVAN NOEL ELIA ELIO LILA LANA LEON EVAN JOEL LIAM ADAN JUAN JOSE RAUL SAUL ABEL ALAN ALMA ARON AXEL CLOE DANA ELSA EMMA ERIK GAEL HUGO IKER INES IRIS ISAI JADE LUNA LEVI LOLA LUCA MARA NOAH OMAR OTTO RITA ROSA RUTH SARA'.split(' ').forEach(function (n) { SHORT_GIVEN_NAMES[n] = 1; });
function shortWordFix_(x, y) {
  var sh = x.length <= y.length ? x : y, lo = x.length <= y.length ? y : x;
  if (sh.length < 3 || genderPair_(x, y)) return false;
  if (lo.length === sh.length + 1) return lo.indexOf(sh) === 0 && !SHORT_GIVEN_NAMES[sh];
  if (lo.length !== sh.length) return false;
  var d = 0, k = -1;
  for (var i = 0; i < sh.length; i++) if (sh[i] !== lo[i]) { d++; k = i; }
  if (d !== 1 || /[AEIOU]/.test(sh[k]) || /[AEIOU]/.test(lo[k])) return false;
  return !(SHORT_GIVEN_NAMES[sh] && SHORT_GIVEN_NAMES[lo]);
}
// Una palabra que son dos o tres seguidas del otro nombre, pegadas (MONTESDEOCA / MONTES DE OCA, MARIAJOSE / MARIA JOSE).
function joinCover_(a, ua, b, ub) {
  a.forEach(function (x, i) {
    if (ua[i]) return;
    for (var j = 0; j + 1 < b.length; j++) {
      for (var k = j + 1; k < b.length && k <= j + 2; k++) {
        var free = true, s = '', q;
        for (q = j; q <= k; q++) { if (ub[q]) free = false; s += b[q].w; }
        if (free && editDistance_(phon_(s), phon_(x.w)) <= 1) { ua[i] = 2; for (q = j; q <= k; q++) ub[q] = 2; return; }
      }
    }
  });
}
// ¿Dos palabras de nombre son la misma con un error de captura?
function wordClose_(t, u) {
  if (t === u) return true;
  if (t.length === 1 || u.length === 1) return t[0] === u[0];                 // inicial: J = JUAN
  if (genderPair_(t, u)) return false;                                        // JUAN/JUANA, MARIO/MARIA: otro nombre
  var pt = phon_(t), pu = phon_(u);
  if (pt === pu || tokenClose_(t, u)) return true;                            // DIAS/DIAZ; una letra (5+); HDZ, FCO
  var sh = t.length <= u.length ? t : u, lo = t.length <= u.length ? u : t;
  if (sh.length >= 3 && lo.length >= sh.length + 2 && /[^AEIOU]$/.test(sh) && lo.indexOf(sh) === 0) return true;   // ALEJ
  var d = editDistance_(pt, pu), n = Math.min(pt.length, pu.length);
  return (d <= 1 && n >= 4) || (d <= 2 && n >= 7);                           // JUNA/JUAN; HERNADES/HERNANDEZ
}
// Masculino/femenino del mismo nombre de pila (JUAN/JUANA, LUIS/LUISA, MARIO/MARIA): son personas distintas, no un error
// de dedo. Lista de nombres de pila conocidos (cortos) y, para palabras de 7+ letras, la regla general (una A al final o
// O/A final: EUGENIO/EUGENIA, NICOLAS/NICOLASA, GREGORIO/GREGORIA). En un apellido corto, una A de más o de menos o una A
// por O (GARCI/GARCIA, SOTA/SOTO, OCHO/OCHOA) es captura, y los hermanos comparten apellidos, así que ahí no distingue a nadie.
var NAME_GENDER_PAIRS = ['JUAN JUANA', 'LUIS LUISA', 'MARIO MARIA', 'JOSE JOSEFA', 'JOSE JOSEFINA', 'FRANCISCO FRANCISCA', 'ANTONIO ANTONIA',
  'DANIEL DANIELA', 'ALEJANDRO ALEJANDRA', 'ADRIAN ADRIANA', 'CRISTIAN CRISTINA', 'JULIO JULIA', 'ROBERTO ROBERTA', 'FERNANDO FERNANDA',
  'MANUEL MANUELA', 'RAFAEL RAFAELA', 'ANGEL ANGELA', 'VICTOR VICTORIA', 'ANDRES ANDREA', 'GABRIEL GABRIELA', 'EMILIO EMILIA',
  'PAULO PAULA', 'PABLO PAULA', 'PABLO PABLA', 'MARIANO MARIANA', 'AGUSTIN AGUSTINA', 'JOAQUIN JOAQUINA', 'MARTIN MARTINA', 'VALENTIN VALENTINA',
  'RAMON RAMONA', 'LORENZO LORENZA', 'VICENTE VICENTA', 'CARLOS CARLA', 'EDUARDO EDUARDA', 'RICARDO RICARDA', 'IGNACIO IGNACIA',
  'PEDRO PETRA', 'JESUS JESUSA', 'TOMAS TOMASA', 'DOMINGO DOMINGA', 'ALBERTO ALBERTA', 'ERNESTO ERNESTINA', 'AURELIO AURELIA',
  'CLAUDIO CLAUDIA', 'SILVIO SILVIA', 'OCTAVIO OCTAVIA', 'JUSTINO JUSTINA', 'FLORENTINO FLORENTINA', 'MAXIMO MAXIMA', 'PATRICIO PATRICIA',
  'LUCIO LUCIA', 'RUBEN RUBI', 'ALEJO ALEJA', 'GERMAN GERMANA', 'JULIAN JULIANA', 'SEBASTIAN SEBASTIANA', 'ELIAS ELISA', 'BENITO BENITA',
  'FELIPE FELIPA', 'GUILLERMO GUILLERMINA', 'LEONARDO LEONARDA', 'ARTURO ARTURA', 'MARCO MARCA', 'MARCELO MARCELA', 'ROGELIO ROGELIA',
  'HILARIO HILARIA', 'EVARISTO EVARISTA', 'CELESTINO CELESTINA', 'TEODORO TEODORA', 'ISIDRO ISIDRA', 'JACINTO JACINTA', 'EUSEBIO EUSEBIA',
  'IVAN IVANA', 'PAUL PAULA', 'LEON LEONA', 'ERIK ERIKA', 'DARIO DARIA', 'ELIO ELIA', 'PAOLO PAOLA', 'SIMON SIMONA', 'BRUNO BRUNA',
  'ADOLFO ADOLFA', 'ELISEO ELISEA', 'ROMAN ROMANA', 'AMADO AMADA', 'SERGIO SERGIA', 'FABIAN FABIANA', 'DAMIAN DAMIANA', 'ELENO ELENA',
  'CIRILO CIRILA', 'ELADIO ELADIA', 'FAUSTO FAUSTA', 'FIDEL FIDELA', 'GENARO GENARA', 'JOVITO JOVITA', 'LAZARO LAZARA', 'LINO LINA',
  'MAURO MAURA', 'PASCUAL PASCUALA', 'RAMIRO RAMIRA', 'RUFINO RUFINA', 'SEVERO SEVERA', 'SOTERO SOTERA', 'URBANO URBANA', 'ZENON ZENONA'];
var NAME_GENDER_SET = {};
NAME_GENDER_PAIRS.forEach(function (p) { var m = p.split(' '); NAME_GENDER_SET[m[0] + ' ' + m[1]] = NAME_GENDER_SET[m[1] + ' ' + m[0]] = true; });
function genderPair_(t, u) {
  if (t === u) return false;
  if (NAME_GENDER_SET[t + ' ' + u]) return true;
  if (t.length < 7 || u.length < 7) return false;
  if (t + 'A' === u || u + 'A' === t) return true;
  return t.length === u.length && t.slice(0, -1) === u.slice(0, -1) && /^[OA]$/.test(t.slice(-1)) && /^[OA]$/.test(u.slice(-1));
}
// Forma "como suena" para errores de captura comunes: V=B, Z=S, CE/CI=SE/SI, LL=Y, sin letras repetidas.
function phon_(w) {
  return w.replace(/V/g, 'B').replace(/Z/g, 'S').replace(/C([EI])/g, 'S$1').replace(/LL/g, 'Y').replace(/(.)\1+/g, '$1');
}
// Distancia de edición contando como 1 el cruce de dos letras vecinas (Damerau restringida).
function editDistance_(a, b) {
  var prev2 = null, prev = [], i, j;
  for (j = 0; j <= b.length; j++) prev[j] = j;
  for (i = 1; i <= a.length; i++) {
    var cur = [i];
    for (j = 1; j <= b.length; j++) {
      var v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
    }
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}
// Exp único: ¿la fila de la hoja en esa cama es la persona de la fila r de Supabase? (namesCompatible_). Si además la
// hoja tiene en SU cama actual a alguien con OTRO exp, la foto admite dos historias: le corrigieron el exp (se queda, caso
// d; el caso real de la 3-189: el exp viejo quedó en la cama de otra persona) o se fue a `cama` y su cama la ocupa otro
// ingreso. Decide, en este orden: su nombre exacto en su cama → se queda; su nombre exacto en el destino → se mueve; la
// fecha de ingreso (la hoja la copia con el paciente) → donde esté la suya; y si nada lo aclara y los dos son no
// identificados, EMPATE: el bucle deja las dos camas quietas (maps.tie) y avisa, en vez de adivinar.
function uniqueExpMatch_(maps, r, cama) {
  var s = maps.rowByCama[cama];
  if (!namesCompatible_(r, s)) return false;
  var own = normalizeCama_(r && r.cama), o = maps.rowByCama[own];
  if (own === cama || !o || !s || String(o.exp || '').trim() === String(s.exp || '').trim()) return true;
  var rPh = namePlaceholder_(nameWords_(r && r.nombre || ''));
  if (!rPh) {   // un nombre real sí identifica; dos "DESCONOCIDO" iguales no dicen nada
    var exOwn = exactName_(r, o), exDest = exactName_(r, s);
    if (exOwn && !exDest) return false;
    if (exDest && !exOwn) return true;
  }
  var ing = String(r && r.ingreso || '').trim(), ingOwn = String(o.ingreso || '').trim(), ingDest = String(s.ingreso || '').trim();
  // La fecha de su cama solo vale si el nombre de esa cama puede ser él: mientras se reescribe la fila para otra persona
  // la hoja conserva la fecha del ocupante anterior (como la edad), y con ella se le archivaba en vez de moverlo.
  if (ing && ingOwn === ing && ingDest !== ing && namesCompatible_(r, o)) {
    // Un no identificado cuya cama ya tiene a alguien CON nombre y otro exp no puede "quedarse" como corrección de exp
    // (ese nombre no es el suyo) y acababa archivado: EMPATE, las dos camas esperan a que la hoja lo aclare.
    if (rPh && !namePlaceholder_(nameWords_(o.nombre || '')) && maps.tie) maps.tie[r.id] = cama;
    return false;
  }
  if (ing && ingDest === ing && ingOwn !== ing) return true;
  var ws = nameWords_(s.nombre || '');
  if (rPh && namePlaceholder_(nameWords_(o.nombre || '')) && ws.length && !namePlaceholder_(ws)) {
    if (maps.tie) maps.tie[r.id] = cama;
    return false;
  }
  return true;
}
// Casi la misma persona: nombre casi igual y la edad no lo contradice (±1 año cuando ambas se conocen).
function closePerson_(r, s) {
  if (!closeName_(r && r.nombre || '', s && s.nombre || '')) return false;
  var ea = parseInt(r && r.edad, 10), eb = parseInt(s && s.edad, 10);
  return isNaN(ea) || isNaN(eb) || Math.abs(ea - eb) <= 1;
}
// ¿Distancia de edición ≤ 1 (una letra cambiada, de más o de menos)?
function editDistance1_(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  var i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

// Normaliza la cama al formato canónico de la app: GUION (no punto), MAYÚS, 1 espacio.
// "3.183" -> "3-183", " uci 8 " -> "UCI 8". Sin esto, un punto en la hoja crea un DUPLICADO
// (3.183 ≠ 3-183) → el paciente viejo nunca se reemplaza y aparece stale en la app.
function normalizeCama_(c) {
  return String(c == null ? '' : c).trim().toUpperCase().replace(/\./g, '-').replace(/\s+/g, ' ');
}

// Camas SIN número (30 oct 2026): «EXT» (quirófano / recuperación), RECU, PASILLO… o vacía. Ahí puede haber varios
// pacientes a la vez y la base guarda UNO por cama (on_conflict=cama): dedupByCama_ se quedaba con el último y los
// demás no entraban a la app. Cada uno recibe una cama ÚNICA y ESTABLE con su expediente, «EXT (26-12345)», la misma
// que pone la app (camaUnicaSinNumero en index.html). Pasar de ahí a una cama con número es un cambio de cama normal
// (la fila se mueve con su nota). UCI/UTI sin número («UCI AIS», «UTI AISL») son camas reales y no cambian.
function camaSinNumero_(cama) {
  var c = normalizeCama_(cama);
  return !/\d/.test(c) && !/^(UCI|UTI)\b/.test(c);
}
function camaUnica_(cama, exp, extra) {
  var c = normalizeCama_(cama), e = String(exp == null ? '' : exp).trim();
  if (!e || !camaSinNumero_(c)) return c;
  return (c.replace(/[\s-]+$/, '') || 'SIN CAMA') + ' (' + e + (extra ? ' ' + extra : '') + ')';
}
// A cada fila (ya con toPatientRow_) en cama sin número le pone su cama única. Si dos personas con el MISMO expediente
// (error de captura) están en la misma área, se distinguen además por sus iniciales; así ninguna se queda fuera.
function camasUnicas_(rows) {
  var base = rows.map(function (r) { return camaUnica_(r.cama, r.exp); }), n = {};
  base.forEach(function (c) { n[c] = (n[c] || 0) + 1; });
  rows.forEach(function (r, i) {
    var ini = norm_(r.nombre).split(/\s+/).filter(Boolean).map(function (w) { return w.charAt(0); }).join('');
    r.cama = n[base[i]] > 1 && ini ? camaUnica_(r.cama, r.exp, ini) : base[i];
  });
  return rows;
}

// Quita filas con CAMA repetida (la hoja a veces lista el mismo cuarto 2 veces, o dos pacientes
// distintos en una cama). Conserva la ÚLTIMA ocurrencia (la de más abajo en la hoja) y loguea el
// duplicado a sync_log. SIN esto, el upsert ON CONFLICT(cama) revienta (error 21000 "cannot affect
// row a second time") y NADA se sincroniza.
function dedupByCama_(rows, key) {
  var seen = {}, dups = [];
  for (var i = 0; i < rows.length; i++) {
    var c = rows[i].cama;
    if (seen[c] !== undefined) {
      dups.push({ exp: rows[i].exp, camas: c, nombres: rows[seen[c]].nombre + ' | ' + rows[i].nombre, motivo: 'cama_duplicada_en_hoja' });
    }
    seen[c] = i;
  }
  var out = [];
  Object.keys(seen).forEach(function (c) { out.push(rows[seen[c]]); });
  if (dups.length && key) { try { logQuarantine_(key, dups); } catch (_) {} }
  return { rows: out, dups: dups.length };
}

/** Convierte un registro parseado a la fila censal que se manda a Supabase (incluye es_mio calculado). */
function toPatientRow_(p) {
  var result = {
    cama: normalizeCama_(p.cama), nombre: p.nombre, exp: p.exp, edad: p.edad || '', dx: p.dx || '',
    esp: p.esp || '', adscrito: p.adscrito || '', residente: p.residente || '',
    ingreso: p.ingreso || null, dias: (p.dias === '' ? null : p.dias),
    estado: p.estado || '', seccion: p.seccion || '', es_mio: computeEsMio_(p.esp),
    hoja_azul: p.azul === true,   // la fila está pintada de azul en la hoja (ingreso); siempre presente: el upsert por lotes exige las mismas llaves
    updated_by: 'sheet-sync'
  };
  // Marca interna: nunca se envía como columna a PostgREST.
  if (p._invalidIngreso) Object.defineProperty(result, '_invalidIngreso', { value: true });
  return result;
}

/**
 * Sincroniza el censo haciendo que Supabase REFLEJE la hoja (fuente de verdad), de forma
 * identidad-segura. Antes de upsertear:
 *   (a) REASIGNACIÓN — misma cama con OTRO exp (otra persona) → borra la fila vieja (y su nota)
 *       para que el nuevo entre como fila NUEVA. Sin esto, el upsert-por-cama heredaba la nota
 *       clínica del paciente anterior al nuevo ocupante (fuga clínica).
 *   (b) RETIRO — cama que ya NO está en la hoja Y la fila vino del sheet-sync → la retira
 *       (paciente que salió del censo). NO toca pacientes agregados a mano en la app.
 *   (e) CAMA CAMBIADA DESDE LA APP (16 oct 2026) — ver appBedDecisions_: la cama que un residente
 *       fijó en la app se RESPETA hasta que la hoja la cambie; mientras tanto la fila de la hoja con
 *       ese exp en la cama vieja no entra al upsert (si no, on_conflict=cama lo duplicaba allí).
 * GUARDAS: si la hoja parseó <10 o habría que borrar >50% del censo → NO reconcilia (ni archiva ni
 * mueve), para que un error de lectura nunca borre el piso; solo upsertea las camas que no lo necesitan
 * (guardUpsert_). opts.force (doSyncForce) salta la de >50 %. Devuelve cuántas filas retiró.
 */
// Periodo de GRACIA antes de retirar (13 oct 2026). El trigger onEdit sincroniza en CADA tecla: al
// cortar/pegar una fila para cambiar de cama (o al reescribir un expediente) la hoja pasa por un
// estado intermedio en el que el paciente NO está; antes eso bastaba para archivarlo y borrarlo
// (CASCADE a su nota: labs, pendientes, diagrama) y 3 s después el pegado lo creaba como fila NUEVA
// y VACÍA (caso real: UCI 7 → 3-162, 3-180 → 3-161, 3-153 cortada y repegada). Ahora un paciente
// solo se retira cuando lleva >= RETIRO_GRACIA_MIN minutos seguidos sin aparecer en la hoja.
// Un egreso real sigue saliendo del tablero, solo que unos minutos después.
var RETIRO_GRACIA_MIN = 12;
var MISSING_PROP = 'PL_MISSING_SINCE';   // Script Property: {"<id>": epoch_ms} (primera corrida sin verlo)

function readMissingSince_() {
  try { var raw = PropertiesService.getScriptProperties().getProperty(MISSING_PROP); var o = raw ? JSON.parse(raw) : {}; return (o && typeof o === 'object') ? o : {}; }
  catch (_) { return {}; }
}
function writeMissingSince_(map) {
  try { var ps = PropertiesService.getScriptProperties(); if (ps && ps.setProperty) ps.setProperty(MISSING_PROP, JSON.stringify(map || {})); } catch (_) {}
}

// Mapas de la hoja (camas ya normalizadas): cama→exp, exp→todas sus camas y cama→fila.
function sheetMaps_(payload) {
  var byCama = {}, camasByExp = {}, rowByCama = {};
  payload.forEach(function (p) {
    var e = String(p.exp || '').trim();
    byCama[p.cama] = e;
    rowByCama[p.cama] = p;
    if (e) (camasByExp[e] = camasByExp[e] || []).push(p.cama);
  });
  return { byCama: byCama, camasByExp: camasByExp, rowByCama: rowByCama };
}

// Cama de la hoja para una persona (exp + nombre). Exp único en la hoja: su cama, como siempre.
// Exp que comparten 2+ personas (error de captura que ya no se pone en cuarentena): solo la cama
// cuya fila es la MISMA persona; si no hay exactamente una, undefined (no se adivina: adivinar
// movería la fila, con su nota, a la cama de la otra persona).
function sheetCamaFor_(maps, exp, r) {
  var camas = maps.camasByExp[exp];
  if (!camas || !camas.length) return undefined;
  // Exp único: su cama, salvo que el nombre sea de otra persona (uniqueExpMatch_; caso real 18 oct: a la 3-189
  // le corrigieron el exp y el viejo quedó solo en la 3-154, de OTRA persona; se movía la fila de la 3-189,
  // con su nota, a la 3-154 y se le ponía el nombre del de la 3-154).
  if (!expAmbiguous_(maps, exp)) {
    if (camas.length !== 1) return undefined;
    var c0 = camas[0], s0 = maps.rowByCama[c0];
    if (uniqueExpMatch_(maps, r, c0)) return c0;
    // Fila escrita desde la APP (ver sameOccupant_) cuyo exp la hoja tiene en OTRA cama con un nombre no compatible:
    // la hoja lo movió (cortar/pegar) antes de escribir el nombre. Si la hoja trae un no identificado, no contradice
    // a nadie → se MUEVE conservando su nombre (appMove: el PATCH no toca updated_by y la cama nueva queda fuera del
    // upsert; en la siguiente corrida espera ahí como en la misma cama). Si trae otro nombre, no se adivina: las dos
    // camas esperan (appHold). Sin esto quedaba como fantasma en la cama vieja y la hoja lo insertaba duplicado.
    // Salvo que en SU cama la hoja lo tenga a él con otro exp (le corrigieron el exp y el viejo quedó en otra cama, el
    // caso real de la 3-189): entonces manda la corrección de exp (d) y no se mueve ni espera.
    var own0 = normalizeCama_(r && r.cama), o0 = maps.rowByCama[own0];
    if (r && appWritten_(r) && c0 !== own0 && s0 && !namesCompatible_(r, s0) && !(o0 && namesCompatible_(r, o0))) {
      if (maps.appHold) maps.appHold[r.id] = c0;
      // ...y si su fecha de ingreso sigue en SU cama (y no en la nueva), la hoja está reescribiendo su fila (exp
      // corregido, nombre pendiente): se queda esperando ahí, no se mueve (misma regla de fecha que uniqueExpMatch_).
      var ingR = String(r.ingreso || '').trim();
      var dateStays = ingR && o0 && String(o0.ingreso || '').trim() === ingR && String(s0.ingreso || '').trim() !== ingR;
      if (!dateStays && namePlaceholder_(nameWords_(s0.nombre || '')) && !namePlaceholder_(nameWords_(r.nombre || ''))) {
        if (maps.appMove) maps.appMove[r.id] = c0;
        return c0;
      }
    }
    return undefined;
  }
  var nombre = (r && r.nombre) || '';
  var hits = camas.filter(function (c) { var sr = maps.rowByCama[c]; return !!sr && samePerson_(nombre, sr.nombre || ''); });
  // Varias filas encajan (p. ej. una con solo apellidos): se descartan las ambiguas de la hoja.
  if (hits.length > 1) hits = hits.filter(function (c) { return !ambiguousSheetRow_(maps, exp, c); });
  if (!hits.length) {   // nombre corregido en la hoja: casi igual, misma edad y que no sea el de otra persona
    hits = camas.filter(function (c) { var sr = maps.rowByCama[c]; return !!sr && closePerson_(r, sr) && !otherHasName_(maps, exp, r && r.id, sr.nombre); });
  }
  return hits.length === 1 ? hits[0] : undefined;
}
// ¿La fila de la hoja en esa cama encaja con dos filas de la hoja (mismo exp) que entre sí son personas
// distintas? (un nombre con solo apellidos): no se usa para decidir a quién mover.
function ambiguousSheetRow_(maps, exp, cama) {
  var sr = maps.rowByCama[cama];
  var m = (maps.camasByExp[exp] || []).filter(function (c) { var o = maps.rowByCama[c]; return c !== cama && o && sr && samePerson_(sr.nombre || '', o.nombre || ''); });
  return m.some(function (a) { return m.some(function (b) { return a !== b && !samePerson_(maps.rowByCama[a].nombre || '', maps.rowByCama[b].nombre || ''); }); });
}

// ¿Expediente AMBIGUO? 2+ personas distintas con ese exp en la hoja O en Supabase. Basta con que Supabase
// aún tenga a las dos (la hoja ya dio de alta a una, le corrigió el exp o está a medio intercambiar camas):
// sin esto el exp, otra vez único en la hoja, volvía a emparejar por expediente y una fila, con su nota,
// recibía el nombre y la cama de la otra persona.
function expAmbiguous_(maps, exp) {
  return (maps.camasByExp[exp] || []).length >= 2 || !!(maps.ambig && maps.ambig[exp]);
}
// Expedientes con 2+ personas distintas en Supabase (cur) → { exp: true }.
function ambiguousExps_(cur) {
  var byExp = {}, out = {};
  (cur || []).forEach(function (r) { var e = String(r.exp || '').trim(); if (e && String(r.nombre || '').trim()) (byExp[e] = byExp[e] || []).push(r); });
  Object.keys(byExp).forEach(function (e) { if (groupPeople_(byExp[e]).length > 1) out[e] = true; });
  return out;
}
// ¿Algún OTRO paciente de Supabase con ese exp tiene ese nombre (igual o parecido)?
function otherHasName_(maps, exp, selfId, nombre) {
  return (maps.curByExp && maps.curByExp[exp] || []).some(function (q) {
    return q.id !== selfId && (samePerson_(q.nombre || '', nombre || '') || closeName_(q.nombre || '', nombre || ''));
  });
}

// ¿La fila la escribió la app (o un import) y no este script? El upsert pone 'sheet-sync' en cada corrida; cualquier
// otro valor, vacío incluido (dispositivo sin nombre de usuario), es una escritura ajena a la hoja.
function appWritten_(r) { return String(r && r.updated_by || '') !== 'sheet-sync'; }

// ¿La fila r de Supabase sigue siendo quien la hoja tiene en esa cama? Mismo exp basta salvo que el exp
// sea ambiguo: entonces también tiene que ser la misma persona (si no, el upsert por cama le pondría a
// esta fila, con su nota, el nombre de la otra persona). Un nombre corregido en la hoja ("PERES" → "PEREZ",
// "HDZ" → "HERNANDEZ") sigue siendo la misma persona si no es el nombre de la otra.
function sameOccupant_(maps, r, cama, exp) {
  if (maps.byCama[cama] === undefined || maps.byCama[cama] !== exp) return false;
  // Exp único: misma cama + mismo exp basta salvo que el nombre sea claramente de otra persona (exp copiado
  // a un ingreso nuevo en esa cama): entonces es cama reasignada, nunca renombrar la fila con su nota.
  // Si la fila la escribió la APP hace un momento (updated_by ≠ sheet-sync; el upsert lo vuelve a poner en ≤ 5 min) y
  // la hoja trae OTRO nombre con el mismo exp, la foto admite dos historias: el residente identificó a un DESCONOCIDO
  // o corrigió el nombre y la hoja va atrasada, o la hoja puso un ingreso nuevo encima con el exp copiado. No se
  // adivina: ni se renombra (la nota quedaría bajo otro nombre) ni se archiva (perdería la corrección): la cama espera
  // (maps.appHold → fuera del upsert) y se avisa en sync_log hasta que la hoja coincida o cambie el exp.
  if (!expAmbiguous_(maps, exp)) {
    if (appWritten_(r) && !namesCompatible_(r, maps.rowByCama[cama])) {
      if (maps.appHold) maps.appHold[r.id] = cama;
      return false;
    }
    return uniqueExpMatch_(maps, r, cama);
  }
  if (!String(r.nombre || '').trim()) return true;
  var sr = maps.rowByCama[cama];
  if (!sr) return false;
  if (samePerson_(r.nombre, sr.nombre || '')) return true;
  // Si su propio nombre está en OTRA cama de la hoja con ese exp, se movió: no es una corrección de nombre.
  var ownElsewhere = (maps.camasByExp[exp] || []).some(function (c) { var o = maps.rowByCama[c]; return c !== cama && o && samePerson_(r.nombre, o.nombre || ''); });
  if (ownElsewhere) return false;
  return closePerson_(r, sr) && !otherHasName_(maps, exp, r.id, sr.nombre);
}

// Columnas de control del caso (e). cama_hoja_prev guarda o bien la cama que decía la hoja cuando se vio
// por 1ª vez el movimiento de la app (pin activo), o bien la marca 'ok@<cama_app_ts>' = "ese movimiento
// ya se resolvió" (la hoja lo alcanzó o lo cambió). La marca existe porque la app REENVÍA cama_app_ts en
// cada guardado mientras su copia local no se refresque (iPad sin Realtime tras dormir, red intermitente):
// sin ella, ese reenvío re-armaba un movimiento ya resuelto y la siguiente corrida fijaba la cama vieja de
// la app por encima de un cambio legítimo de la hoja. Un movimiento NUEVO trae un cama_app_ts posterior.
var CAMA_OK_PREFIX = 'ok@';
function camaTsMs_(v) { var t = new Date(String(v)).getTime(); return isNaN(t) ? null : t; }
function camaPrevIsMark_(r) { return r.cama_hoja_prev != null && String(r.cama_hoja_prev).indexOf(CAMA_OK_PREFIX) === 0; }
// ¿El cama_app_ts de la fila ya está cubierto por la marca de resuelto (mismo o anterior)?
function camaAppResolved_(r) {
  if (r.cama_app_ts == null || !camaPrevIsMark_(r)) return false;
  var done = String(r.cama_hoja_prev).slice(CAMA_OK_PREFIX.length), ts = String(r.cama_app_ts);
  if (done === ts) return true;
  var a = camaTsMs_(ts), b = camaTsMs_(done);
  return a !== null && b !== null && a <= b;
}
// Movimiento de la app pendiente de resolver.
function camaAppActive_(r) { return r.cama_app_ts != null && !camaAppResolved_(r); }
// Cama de la hoja anotada para el pin activo (null si no hay o si es la marca de resuelto).
function camaHojaPrev_(r) { return (r.cama_hoja_prev == null || camaPrevIsMark_(r)) ? null : normalizeCama_(r.cama_hoja_prev); }
// Columnas para dar por resuelto el movimiento de la app ({} si no hay nada que cambiar).
function camaResolvedCols_(r) {
  if (r.cama_app_ts == null) return (r.cama_hoja_prev != null && !camaPrevIsMark_(r)) ? { cama_hoja_prev: null } : {};
  if (camaAppResolved_(r)) return { cama_app_ts: null };   // reenvío de una marca ya resuelta: no se baja la marca
  return { cama_app_ts: null, cama_hoja_prev: CAMA_OK_PREFIX + String(r.cama_app_ts) };
}

/**
 * (e) CAMA CAMBIADA DESDE LA APP. Cuando un residente mueve a un paciente desde la app (Editar /
 * cambiar cama) la fila queda con cama_app_ts = now(). La hoja tarda en enterarse y sigue mostrando
 * al mismo exp en la cama VIEJA: antes el caso (c) lo devolvía ahí en ≤ 5 min y, si la fila ya no
 * estaba en esa cama, el upsert on_conflict=cama lo recreaba en la cama vieja (duplicado).
 * Regla: la cama de la app se RESPETA hasta que la HOJA la cambie. Para una fila r con cama_app_ts
 * cuyo exp aparece en la hoja en OTRA cama (sheetNow):
 *   · cama_hoja_prev null       → 1ª vez que vemos la divergencia: se anota PATCH {cama_hoja_prev: sheetNow}
 *                                 (sin tocar la cama) y la app gana.
 *   · cama_hoja_prev === sheetNow → la hoja no ha cambiado desde el movimiento → la app sigue ganando.
 *   · cama_hoja_prev !== sheetNow → alguien editó la hoja DESPUÉS → la hoja manda: el caso (c) la mueve
 *                                 y deja la marca de resuelto (movePatients_ → camaResolvedCols_).
 *   · la hoja ya coincide con la app → marca de resuelto (bucle principal, "sigue igual").
 *   · cama_app_ts ya cubierto por la marca 'ok@…' (reenvío de una copia vieja de la app) → no cuenta.
 * Mientras la app gana: (1) la fila de la hoja con ese exp (cama vieja) sale del payload y de los
 * mapas (si no, el upsert lo duplicaría en la cama vieja; un duplicado viejo del sheet-sync en esa
 * cama pasa a "fuera de la hoja" y se retira con la gracia normal); (2) si la hoja pone a OTRO exp
 * en la cama que la app fijó, esa fila de la hoja NO se upsertea (pisaría la fila fijada y su nota
 * quedaría bajo otro nombre) ni se mueve a nadie ahí (chocaría con UNIQUE(cama)). Si en la cama
 * vieja la hoja ya puso a otra persona, esa fila sí entra al upsert (reasignación normal).
 * Devuelve { pinnedIds, pinnedCamas, dropCamas (fuera de mapas y upsert), holdCamas (solo fuera del
 * upsert), toPin [{row, prev}], kept [texto para log], azul [{row, azul}] (marca de ingreso de la hoja que cambió) }.
 */
function appBedDecisions_(cur, maps) {
  var out = { pinnedIds: {}, pinnedCamas: {}, dropCamas: {}, holdCamas: {}, toPin: [], kept: [], azul: [] };
  cur.forEach(function (r) {
    if (!camaAppActive_(r)) return;
    var cama = normalizeCama_(r.cama), exp = String(r.exp || '').trim();
    if (!exp) return;
    var sheetNow = sheetCamaFor_(maps, exp, r);
    if (sheetNow === undefined || sheetNow === cama) return;   // no está en la hoja / ya coincide (se resuelve en el bucle)
    var prev = camaHojaPrev_(r);
    if (prev !== null && prev !== sheetNow) return;            // la hoja cambió después del movimiento → manda la hoja (caso c)
    out.pinnedIds[r.id] = true;
    out.pinnedCamas[cama] = true;
    out.dropCamas[sheetNow] = true;                            // la fila de la hoja con este exp (cama vieja) no cuenta
    // La marca de ingreso (fila azul) de una cama fijada no viaja en el upsert (su fila de la hoja queda fuera): se anota
    // aquí y syncPatients_ la aplica con un PATCH por id de esa sola columna (no toca la cama ni updated_by).
    var srow = maps.rowByCama && maps.rowByCama[sheetNow];
    if (srow && typeof srow.hoja_azul === 'boolean' && (r.hoja_azul === true) !== srow.hoja_azul) out.azul.push({ row: r, azul: srow.hoja_azul });
    if (prev === null) out.toPin.push({ row: r, prev: sheetNow });
    else out.kept.push(cama + ' (la hoja aún dice ' + sheetNow + ')');
    // otra persona (otro exp, o el mismo exp repetido con otro nombre) en la cama fijada → no pisar
    if (maps.byCama[cama] !== undefined && !sameOccupant_(maps, r, cama, exp)) out.holdCamas[cama] = true;
  });
  return out;
}

function syncPatients_(key, payload, opts) {
  var force = !!(opts && opts.force === true);   // estricto: un objeto de evento de trigger nunca fuerza
  if (!payload.length) { Logger.log('syncPatients: payload vacío → no se toca nada.'); return 0; }
  var maps = sheetMaps_(payload);
  var nSheet = Object.keys(maps.byCama).length;   // tamaño REAL de la hoja (antes de excluir nada) para la guarda

  // Estado actual en Supabase
  var SEL_CUR = '/rest/v1/patients?select=id,cama,exp,nombre,updated_by,cama_app_ts,cama_hoja_prev,edad,ingreso,dx,esp,adscrito,residente,dias,estado,seccion,es_mio';
  var getCur = function (sel) { return UrlFetchApp.fetch(SUPABASE_URL + sel, { method: 'get', headers: { apikey: key, Authorization: 'Bearer ' + key }, muteHttpExceptions: true }); };
  var res = getCur(SEL_CUR + ',hoja_azul');
  // Base sin la columna hoja_azul (12 nov 2026; scripts/db/supabase_patients_hoja_azul_20261112.sql): el censo se
  // sincroniza igual que antes, solo que sin la marca de ingreso por color. Nunca se detiene el sync por esto.
  if (res.getResponseCode() === 400 && /hoja_azul/.test(res.getContentText() || '')) {
    _hojaAzulCol_ = false;
    Logger.log('Censo: la base no tiene la columna patients.hoja_azul; se sincroniza sin la marca de ingreso por color.');
    res = getCur(SEL_CUR);
  }
  // Sin el estado actual NO se upsertea a ciegas: con camas fijadas desde la app (caso e) la fila de la
  // hoja en la cama vieja caería sobre OTRO paciente que la app puso ahí (intercambio, cama liberada) y su
  // nota quedaría bajo otro nombre, o duplicaría al paciente. Mejor una corrida perdida (≤ 5 min) que dato ajeno.
  if (res.getResponseCode() !== 200) throw new Error('syncPatients: GET patients HTTP ' + res.getResponseCode() + '. No se sincronizó: no se puede comprobar la identidad de los pacientes. Revisa SUPABASE_KEY y los permisos del proyecto.');
  var cur = JSON.parse(res.getContentText() || '[]');
  // Expedientes en el tablero (ver _censoExpTablero_); los retirados con éxito se quitan más abajo.
  var tablero = {};
  cur.forEach(function (r) { var e = String(r.exp || '').trim(); if (e) tablero[e] = (tablero[e] || 0) + 1; });
  _censoExpTablero_ = tablero;
  // Expedientes ambiguos vistos desde Supabase (ver expAmbiguous_) y sus filas, para decidir por nombre.
  var curAmbig = ambiguousExps_(cur), curByExp = {}, ties = {}, appHold = {}, appMove = {};
  cur.forEach(function (r) { var e = String(r.exp || '').trim(); if (e) (curByExp[e] = curByExp[e] || []).push(r); });
  maps.ambig = curAmbig; maps.curByExp = curByExp; maps.tie = ties; maps.appHold = appHold; maps.appMove = appMove;

  // (e) Camas fijadas desde la app: decidir ANTES de reconciliar y quitar del payload/mapas las
  //     filas de la hoja que la app gana (así ni el caso (c) ni el upsert las devuelven a la cama vieja).
  var ab = appBedDecisions_(cur, maps);
  var dropped = Object.keys(ab.dropCamas);
  if (dropped.length) {
    payload = payload.filter(function (p) { return !ab.dropCamas[p.cama]; });
    maps = sheetMaps_(payload);
    maps.ambig = curAmbig; maps.curByExp = curByExp; maps.tie = ties; maps.appHold = appHold; maps.appMove = appMove;
    Logger.log('syncPatients: ' + dropped.length + ' fila(s) de la hoja ignoradas por cama fijada desde la app (cama vieja): ' + dropped.join(', '));
  }
  var held = Object.keys(ab.holdCamas);
  if (held.length) Logger.log('syncPatients: ' + held.length + ' cama(s) fijada(s) desde la app con OTRO exp en la hoja → no se upsertean hasta que la hoja se aclare: ' + held.join(', '));
  // Lo que puede ir al upsert sin pisar una cama fijada (se aplica también en las rutas de guarda).
  var safePayload = held.length ? payload.filter(function (p) { return !ab.holdCamas[p.cama]; }) : payload;
  var sheetByCama = maps.byCama, sheetRowByCama = maps.rowByCama;

  // Camas que se quedan tal cual (misma persona en la misma cama): nadie puede moverse ahí.
  var stayCamas = {}, ingresoByCama = {};
  cur.forEach(function (r) {
    var cama = normalizeCama_(r.cama);
    if (sameOccupant_(maps, r, cama, String(r.exp || '').trim())) {
      stayCamas[cama] = true;
      ingresoByCama[cama] = r.ingreso;
    }
  });

  var toDelete = [], toMove = [], toFixExp = [], toClear = [], enConflicto = [], enEmpate = [], moveTargets = {}, holdLoop = {}, appMoveHold = {};
  var missing = readMissingSince_(), missingNext = {}, now = Date.now(), enGracia = [];
  cur.forEach(function (r) {
    if (ab.pinnedIds[r.id]) return;   // (e) cama fijada desde la app: ni se mueve ni se retira
    var cama = normalizeCama_(r.cama);
    var exp = String(r.exp || '').trim();
    var sheetExp = sheetByCama[cama];
    if (sameOccupant_(maps, r, cama, exp)) {                  // sigue igual
      // (e) la hoja ya alcanzó a la app → movimiento resuelto (marca ok@ para que un reenvío viejo no lo re-arme)
      var cc = camaResolvedCols_(r);
      if (Object.keys(cc).length) toClear.push({ row: r, cols: cc });
      return;
    }
    // (c) CAMBIO DE CAMA — la MISMA persona (mismo exp) sigue en la hoja pero en OTRA cama →
    //     se MUEVE la fila (PATCH de cama), no se borra. Antes esto caía en "retiro" + fila
    //     nueva por el upsert: la nota clínica (FK ON DELETE CASCADE) se perdía en cada cambio
    //     de cama. Si la cama destino ya la ocupa una fila que se queda (duplicado) o ya la
    //     reclamó otra fila que se mueve, esta fila es un duplicado → se retira (archivada).
    var newCama = exp ? sheetCamaFor_(maps, exp, r) : undefined;
    if (newCama !== undefined && newCama !== cama && !stayCamas[newCama] && !moveTargets[newCama] && !ab.pinnedCamas[newCama]) {
      // appMove (ver sheetCamaFor_): fila escrita desde la app que la hoja movió aún como no identificado → se mueve
      // conservando su nombre: el PATCH no toca updated_by y la cama nueva no se upsertea esta corrida.
      var keepBy = !!appMove[r.id];
      toMove.push({ row: r, from: cama, to: newCama, keepBy: keepBy });
      moveTargets[newCama] = true;
      if (keepBy) appMoveHold[newCama] = true;   // se vuelca a holdLoop tras el bucle (si el movimiento sobrevive)
      return;
    }
    if (newCama !== undefined && newCama !== cama && ab.pinnedCamas[newCama]) {
      // (e) la hoja lo pone en una cama que la app fijó para OTRO paciente: no se mueve (UNIQUE) ni
      //     se retira; se deja donde está hasta que la hoja o la app se aclaren. Si en SU cama actual la hoja
      //     ya puso a otra persona, esa fila tampoco se upsertea: on_conflict=cama reescribiría ESTA fila
      //     (con su nota) con el nombre/exp del otro → fuga clínica.
      enConflicto.push(cama + '→' + newCama);
      if (sheetExp !== undefined) holdLoop[cama] = true;
      return;
    }
    // EMPATE (ver uniqueExpMatch_): no identificado cuya cama ahora tiene a OTRO no identificado con otro exp y cuyo exp
    // aparece en otra cama con nombre. Ni se mueve, ni se le corrige el exp, ni se archiva: las dos camas quedan fuera
    // del upsert hasta que la hoja lo aclare (identificar a alguno o corregir el exp) y se avisa en sync_log.
    if (ties[r.id]) {
      holdLoop[cama] = true; holdLoop[ties[r.id]] = true;
      enEmpate.push({ exp: exp, camas: cama + ', ' + ties[r.id], nombres: (r.nombre || '') + ' | ' + ((sheetRowByCama[cama] || {}).nombre || '') + ' | ' + ((sheetRowByCama[ties[r.id]] || {}).nombre || ''), motivo: 'no_identificado_ambiguo' });
      return;
    }
    // Fila escrita desde la APP con otro nombre en la hoja (ver sameOccupant_ y sheetCamaFor_): ni se renombra ni se
    // archiva; su cama (si la hoja puso a alguien ahí) y la cama donde la hoja tiene su exp quedan fuera del upsert y se
    // avisa hasta que la hoja coincida con la app o cambie el exp (cama reasignada normal). La fila se marca una vez
    // (cama_hoja_prev = ok@hold, marca ya resuelta para el caso e) como paciente del censo: así, si la hoja lo da de
    // alta mientras espera, el retiro con gracia (b) sí lo alcanza (el upsert, que ponía sheet-sync, ya no la toca).
    var sr = sheetRowByCama[cama];
    // (d) EXPEDIENTE CORREGIDO — misma cama, MISMA persona (nombre igual), otro exp en la hoja (typo corregido): PATCH
    //     del exp sobre la misma fila; la nota sigue ligada. Con el MISMO exp no aplica (ya decidió sameOccupant_: es
    //     otra persona), ni si el nombre de la hoja es de un no identificado para alguien con nombre (HIJO DE MARIA
    //     LOPEZ en la cama de MARIA LOPEZ).
    var dFix = !!(sheetExp !== undefined && sr && sheetExp && sheetExp !== exp && samePerson_(r.nombre || '', sr.nombre || '') && namesCompatible_(r, sr) && String(r.nombre || '').trim() && String(sr.nombre || '').trim());
    var holdApp = appHold[r.id] ? appHold[r.id]
      // Fila escrita desde la app con otro exp en su cama y un nombre que no prueba otro ingreso: la fila de la hoja
      // sigue como no identificado (el residente ya lo identificó en la app) o trae un nombre compatible pero no igual
      // (inicial, error de dedo, apodo: a (d) no le basta). Espera en vez de archivarse; se libera cuando la hoja
      // escribe el nombre: igual → corrección de exp (d); otro → cama reasignada.
      : (!dFix && sheetExp !== undefined && sr && appWritten_(r) && !namePlaceholder_(nameWords_(r.nombre || ''))
         && (namePlaceholder_(nameWords_(sr.nombre || '')) || namesCompatible_(r, sr))) ? cama : null;
    if (holdApp) {
      if (sheetExp !== undefined) holdLoop[cama] = true;
      holdLoop[holdApp] = true;
      if (holdApp === cama && r.cama_app_ts != null) {
        // (e) la hoja ya alcanzó la cama que fijó la app (aunque el nombre aún no coincida): el movimiento queda
        // resuelto (marca ok@…, que también sirve de marca de censo); si no, un movimiento posterior de la hoja se
        // tomaba como "primera divergencia" y la app ganaba para siempre.
        var ccH = camaResolvedCols_(r);
        if (Object.keys(ccH).length) toClear.push({ row: r, cols: ccH });
      } else if (r.cama_hoja_prev == null && r.cama_app_ts == null) {
        toClear.push({ row: r, cols: { cama_hoja_prev: CAMA_OK_PREFIX + 'hold' } });
      }
      var camasHold = holdApp === cama ? cama : cama + ', ' + holdApp;
      enEmpate.push({ exp: exp, camas: camasHold, nombres: (r.nombre || '') + ' (app) | ' + ((sheetRowByCama[holdApp] || {}).nombre || '') + ' (hoja)', motivo: 'nombre_app_vs_hoja' });
      return;
    }
    if (sheetExp !== undefined) {
      if (dFix) {
        toFixExp.push({ row: r, from: exp, to: sheetExp });
        return;
      }
      toDelete.push({ row: r, motivo: 'CAMA REASIGNADA (hoja)' });        // (a) reasignación: otra persona ocupa la cama
    } else if (r.updated_by === 'sheet-sync' || r.cama_hoja_prev != null) {
      // (b) retiro: solo si lleva >= RETIRO_GRACIA_MIN min sin aparecer en la hoja (ver arriba).
      //     cama_hoja_prev solo lo escribe este script: tras ver el exp en la hoja (caso e) o como marca ok@hold mientras
      //     la fila espera por su nombre → es paciente del censo aunque la app lo haya editado (updated_by =
      //     residente): sin esto, un paciente movido en la app y dado de
      //     alta en la hoja antes de que la hoja actualizara su cama quedaba como FANTASMA para siempre.
      var since = missing[r.id] || now;
      missingNext[r.id] = since;
      if (now - since >= RETIRO_GRACIA_MIN * 60000) toDelete.push({ row: r, motivo: 'RETIRADO DEL CENSO (hoja)' });
      else enGracia.push(cama + ' (' + Math.round((now - since) / 60000) + ' min)');
    }
  });
  // Dos filas reclaman la MISMA fila de la hoja: una se movería a esa cama (r, su exp está ahí) y la que ya ocupa esa
  // cama en Supabase con otro exp (q, no identificado) la tomaría como "exp corregido" (d). Sin esto el PATCH de cama
  // chocaba con UNIQUE(cama), q se quedaba con el exp de r y r era un fantasma sin aviso. Decide la fecha de ingreso
  // (la hoja la copia con el paciente): la de r → q es cama reasignada y r se mueve; la de q → q corrige su exp y r
  // (que ya no está en la hoja) se retira con gracia o, si su cama ya tiene a otro, como reasignada; sin fecha que lo
  // aclare, las dos camas esperan y se avisa.
  toFixExp = toFixExp.filter(function (f) {
    var c = normalizeCama_(f.row.cama);
    var mv = toMove.filter(function (m) { return m.to === c; });
    if (!mv.length) return true;
    var srC = sheetRowByCama[c] || {}, ingS = String(srC.ingreso || '').trim(), ingQ = String(f.row.ingreso || '').trim();
    var m = mv[0], ingR = String(m.row.ingreso || '').trim(), from = normalizeCama_(m.row.cama);
    if (ingS && ingS === ingR && ingS !== ingQ) {
      toDelete.push({ row: f.row, motivo: 'CAMA REASIGNADA (hoja)' });
      return false;
    }
    toMove = toMove.filter(function (x) { return x !== m; }); delete moveTargets[c];
    if (ingS && ingS === ingQ && ingS !== ingR) {
      if (sheetByCama[from] !== undefined) toDelete.push({ row: m.row, motivo: 'CAMA REASIGNADA (hoja)' });
      else {
        var sinceM = missing[m.row.id] || now;
        missingNext[m.row.id] = sinceM;
        if (now - sinceM >= RETIRO_GRACIA_MIN * 60000) toDelete.push({ row: m.row, motivo: 'RETIRADO DEL CENSO (hoja)' });
        else {
          enGracia.push(from + ' (' + Math.round((now - sinceM) / 60000) + ' min)');
          // marca de censo: en la siguiente corrida el exp ya es ambiguo y (b) solo alcanza filas marcadas
          if (m.row.cama_hoja_prev == null && m.row.cama_app_ts == null) toClear.push({ row: m.row, cols: { cama_hoja_prev: CAMA_OK_PREFIX + 'hold' } });
        }
      }
      return true;
    }
    holdLoop[c] = true; if (sheetByCama[from] !== undefined) holdLoop[from] = true;
    enEmpate.push({ exp: String(m.row.exp || '').trim(), camas: from + ', ' + c, nombres: (m.row.nombre || '') + ' | ' + (f.row.nombre || '') + ' | ' + (srC.nombre || '') + ' (hoja)', motivo: 'cama_en_disputa' });
    return false;
  });
  // Un movimiento hacia una cama que otra fila dejó en espera (p. ej. la escribió la app y la hoja ya trae otro exp ahí)
  // chocaría con UNIQUE(cama) en cada corrida y, al fallar, dejaba fuera del upsert la cama de origen para siempre, sin
  // aviso: mejor no intentarlo; las dos camas esperan y se avisa hasta que la hoja aclare la cama destino.
  toMove = toMove.filter(function (m) {
    if (!holdLoop[m.to]) return true;
    var from = normalizeCama_(m.row.cama);
    delete moveTargets[m.to];
    if (sheetByCama[from] !== undefined) holdLoop[from] = true;
    enEmpate.push({ exp: String(m.row.exp || '').trim(), camas: from + ', ' + m.to, nombres: (m.row.nombre || '') + ' | ' + ((sheetRowByCama[m.to] || {}).nombre || '') + ' (hoja)', motivo: 'cama_en_disputa' });
    return false;
  });
  toMove.forEach(function (m) { if (m.keepBy) holdLoop[m.to] = true; });
  writeMissingSince_(missingNext);   // los que volvieron a la hoja salen del mapa
  if (enGracia.length) Logger.log('syncPatients: ' + enGracia.length + ' fuera de la hoja en periodo de gracia (' + RETIRO_GRACIA_MIN + ' min): ' + enGracia.join(', '));
  if (enConflicto.length) Logger.log('syncPatients: ' + enConflicto.length + ' movimiento(s) de la hoja hacia una cama fijada desde la app, en espera: ' + enConflicto.join(', '));
  if (enEmpate.length) {
    Logger.log('syncPatients: ' + enEmpate.length + ' cama(s) en espera por nombre: ' + enEmpate.map(function (e) { return e.camas + ' [' + e.motivo + ']'; }).join(' / '));
    try { logQuarantine_(key, enEmpate); } catch (_) {}
  }
  var heldLoop = Object.keys(holdLoop);
  if (heldLoop.length) {
    safePayload = safePayload.filter(function (p) { return !holdLoop[p.cama]; });
    Logger.log('syncPatients: ' + heldLoop.length + ' cama(s) en espera (cama fijada desde la app, empate o nombre distinto en la app) → no se upsertean (pisarían su fila): ' + heldLoop.join(', '));
  }

  // GUARDAS anti-catástrofe (los movimientos no borran nada, pero tampoco se aplican con una
  // hoja sospechosa: la cama destino podría ser basura). Con hoja sospechosa tampoco se anota
  // cama_hoja_prev (podría ser basura y haría "ganar" a la hoja en la siguiente corrida buena).
  var stats = 'hoja ' + nSheet + ', supabase ' + cur.length + ', a retirar ' + toDelete.length;
  preserveInvalidIngresos_(safePayload, ingresoByCama);
  if (nSheet < 10) {
    Logger.log('syncPatients: solo ' + nSheet + ' en la hoja (posible error) → solo upsert, sin borrar.');
    return guardUpsert_(key, 'guarda_hoja_chica', safePayload, cur, stayCamas, toMove, stats);
  }
  if (toDelete.length > Math.max(10, Math.floor(cur.length * 0.5))) {
    if (!force) {
      Logger.log('syncPatients: ' + toDelete.length + ' a borrar (>50%) → ABORTA reconciliación, solo upsert.');
      return guardUpsert_(key, 'guarda_borrado_masivo', safePayload, cur, stayCamas, toMove, stats);
    }
    Logger.log('syncPatients: ' + toDelete.length + ' a borrar (>50%) → doSyncForce: se reconcilia igual (guarda saltada a mano).');
    try { logQuarantine_(key, [{ exp: '', camas: toDelete.map(function (d) { return normalizeCama_(d.row.cama); }).join(', '), nombres: stats, motivo: 'sync_forzado' }]); } catch (_) {}
  }

  // 1) Retiros/reasignaciones: ARCHIVAR (paciente + nota → public.archive, la papelera de la app)
  //    y solo entonces borrar. Si el archivo falla, la fila NO se borra (reintenta en 5 min).
  var retired = 0;
  var skipCamas = {};   // camas cuyo ocupante anterior NO pudo archivarse: no tocar esa fila todavía
  toDelete.forEach(function (d) {
    if (archiveAndDeletePatient_(key, d.row, d.motivo)) {
      retired++;
      var eR = String(d.row.exp || '').trim();
      if (eR && tablero[eR] && !--tablero[eR]) delete tablero[eR];
    } else skipCamas[d.row.cama] = true;
  });
  if (toDelete.length) Logger.log('syncPatients: retirados ' + retired + '/' + toDelete.length + ' (reasignación/egreso): ' + toDelete.map(function (d) { return d.row.cama; }).join(', '));

  // 2) Cambios de cama: PATCH de la cama sobre la MISMA fila (id estable → la nota sigue ligada).
  //    Intercambios A↔B chocarían con UNIQUE(cama); esos pasan primero por una cama temporal.
  var mv = movePatients_(key, toMove);
  if (toMove.length) Logger.log('syncPatients: movidos ' + mv.ok + '/' + toMove.length + ': ' + toMove.map(function (m) { return m.from + '→' + m.to; }).join(', '));
  // Un movimiento que no llegó a su cama (PATCH fallido, choque con UNIQUE): su cama de origen y la de
  // destino quedan fuera del upsert esta corrida. Si no, la fila que no se movió recibía el nombre del
  // siguiente ocupante de su cama (con su nota) y en la de destino se creaba una copia vacía.
  mv.failed.forEach(function (m) { skipCamas[m.from] = true; skipCamas[m.to] = true; });
  toMove.forEach(function (m) { if (!skipCamas[m.to]) ingresoByCama[m.to] = m.row.ingreso; });
  // 2b) Expediente corregido (misma persona, misma cama): PATCH del exp antes del upsert.
  var fixed = 0;
  toFixExp.forEach(function (f) { if (patchPatient_(key, f.row.id, { exp: f.to, updated_by: 'sheet-sync' })) fixed++; });
  if (toFixExp.length) Logger.log('syncPatients: expedientes corregidos ' + fixed + '/' + toFixExp.length + ': ' + toFixExp.map(function (f) { return normalizeCama_(f.row.cama) + ' ' + f.from + '→' + f.to; }).join(', '));
  toFixExp.forEach(function (f) { ingresoByCama[normalizeCama_(f.row.cama)] = f.row.ingreso; });
  // 2c) (e) Camas fijadas desde la app: anotar la cama que hoy dice la hoja (1ª divergencia) y
  //     limpiar las columnas de control cuando la hoja ya coincide con la app.
  var pinnedOk = 0;
  ab.toPin.forEach(function (p) { if (patchPatient_(key, p.row.id, { cama_hoja_prev: p.prev })) pinnedOk++; });
  if (ab.toPin.length) Logger.log('syncPatients: cama fijada desde la app (1ª vez) ' + pinnedOk + '/' + ab.toPin.length + ': ' + ab.toPin.map(function (p) { return normalizeCama_(p.row.cama) + ' (la hoja dice ' + p.prev + ')'; }).join(', '));
  if (ab.kept.length) Logger.log('syncPatients: ' + ab.kept.length + ' cama(s) fijada(s) desde la app, la hoja no ha cambiado: ' + ab.kept.join(', '));
  // Marca de ingreso (fila azul en la hoja) de las camas fijadas: su fila de la hoja no entra al upsert, así que va aparte.
  if (_hojaAzulCol_ && ab.azul.length) {
    var azulOk = 0;
    ab.azul.forEach(function (p) { if (patchPatient_(key, p.row.id, { hoja_azul: p.azul })) azulOk++; });
    Logger.log('syncPatients: marca de ingreso (azul en la hoja) puesta al día en ' + azulOk + '/' + ab.azul.length + ' cama(s) fijada(s) desde la app: ' + ab.azul.map(function (p) { return normalizeCama_(p.row.cama); }).join(', '));
  }
  var cleared = 0;
  toClear.forEach(function (c) { if (patchPatient_(key, c.row.id, c.cols)) cleared++; });
  if (toClear.length) Logger.log('syncPatients: la hoja ya coincide con la app en ' + cleared + '/' + toClear.length + ' cama(s), movimiento resuelto: ' + toClear.map(function (c) { return normalizeCama_(c.row.cama); }).join(', '));

  // Si el archivo del ocupante anterior falló, su fila sigue viva: el upsert por cama (on_conflict=cama)
  // la REESCRIBIRÍA con el exp/nombre del nuevo ocupante y su nota clínica quedaría pegada al paciente
  // equivocado (y nunca se archivaría). Esa cama se deja fuera y se reintenta en 5 min.
  var finalPayload = safePayload.filter(function (p) { return !skipCamas[p.cama]; });
  if (finalPayload.length !== safePayload.length) {
    Logger.log('syncPatients: ' + (safePayload.length - finalPayload.length) + ' cama(s) sin archivar aún, se reintentan en la próxima corrida: ' + Object.keys(skipCamas).join(', '));
  }
  preserveInvalidIngresos_(finalPayload, ingresoByCama);
  upsertPatients_(key, finalPayload, cur);   // solo diferencias reales; reasignados entran limpios
  return retired;
}

/**
 * Upsert con la GUARDA puesta (19 oct 2026). Sin reconciliar no se archiva ni se mueve nada, así que solo
 * entran las camas que no lo necesitan: sin ocupante en Supabase o con la misma persona (stayCamas).
 * Una cama reasignada (otra persona), el origen o destino de un cambio de cama o un expediente corregido
 * se RETIENEN: on_conflict=cama reescribía la fila vieja con el nombre del nuevo, su nota quedaba pegada a
 * otra persona y desde la corrida siguiente esa fila contaba como "sigue igual" (cruce permanente; al
 * archivarla después, el trigger de restaurar nota se la podía dar a quien tuviera ese nombre y exp).
 * El destino LIBRE de un cambio de cama también se retiene: crearía una copia vacía del paciente.
 * Avisa en sync_log (throttle de 6 h) para que alguien arregle la hoja o corra doSyncForce.
 */
function guardUpsert_(key, motivo, payload, cur, stayCamas, toMove, stats) {
  var occupied = {}, moving = {};
  cur.forEach(function (r) { occupied[normalizeCama_(r.cama)] = true; });
  toMove.forEach(function (m) { moving[m.from] = true; moving[m.to] = true; });
  var held = [];
  var rows = payload.filter(function (p) {
    var ok = !moving[p.cama] && (!occupied[p.cama] || !!stayCamas[p.cama]);
    if (!ok) held.push(p.cama);
    return ok;
  });
  if (held.length) {
    Logger.log('syncPatients: guarda → ' + held.length + ' cama(s) retenida(s) hasta reconciliar (otra persona o cambio de cama; el upsert le pondría a la fila vieja, con su nota, otro nombre): ' + held.join(', '));
    try { logQuarantine_(key, [{ exp: '', camas: held.join(', '), nombres: stats || '', motivo: motivo }]); } catch (_) {}
  }
  upsertPatients_(key, rows, cur);
  return 0;
}

/** PATCH de columnas sobre una fila de patients por id. true si 2xx. */
function patchPatient_(key, id, cols) {
  var res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/patients?id=eq.' + encodeURIComponent(id), {
    method: 'patch', contentType: 'application/json',
    headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=minimal' },
    payload: JSON.stringify(cols), muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code < 200 || code >= 300) { Logger.log('PATCH patients ' + id + ' HTTP ' + code + ': ' + res.getContentText()); return false; }
  return true;
}

/**
 * Aplica los cambios de cama. Si la cama destino de un movimiento es la cama ORIGEN de otro
 * (intercambio/rotación), se usa una cama temporal única ('#MV-<id>') en una primera fase; si el
 * script muriera a medias, la siguiente corrida los vuelve a detectar (exp en la hoja, cama '#MV')
 * y los termina. Devuelve cuántos quedaron en su cama final.
 */
function movePatients_(key, toMove) {
  var failed = [];
  if (!toMove.length) return { ok: 0, failed: failed };
  var fromCamas = {};
  toMove.forEach(function (m) { fromCamas[m.from] = true; });
  var ok = 0;
  var viaTemp = toMove.filter(function (m) { return fromCamas[m.to]; });
  viaTemp.forEach(function (m) { patchPatient_(key, m.row.id, { cama: '#MV-' + String(m.row.id).slice(0, 8) }); });
  toMove.forEach(function (m) {
    // keepBy (appMove): la fila la escribió la app y la hoja aún no tiene su nombre → updated_by se conserva para que
    // en la cama nueva siga esperando (sameOccupant_) en vez de que el upsert la renombre.
    var cols = m.keepBy ? { cama: m.to } : { cama: m.to, updated_by: 'sheet-sync' };
    // (e) la hoja cambió DESPUÉS de un movimiento hecho desde la app (o la app reenvió una cama vieja con una
    //     marca ya resuelta) → manda la hoja y el movimiento de la app queda resuelto (marca ok@).
    var cc = camaResolvedCols_(m.row);
    Object.keys(cc).forEach(function (k) { cols[k] = cc[k]; });
    if (patchPatient_(key, m.row.id, cols)) ok++; else failed.push(m);
  });
  return { ok: ok, failed: failed };
}

/**
 * Archiva una fila de patients (con su nota) en public.archive con el formato que la app usa en
 * su Papelera (patient_data / note_data restaurables) y DESPUÉS la borra. Si el archivo falla
 * por cualquier motivo, NO borra: mejor un fantasma 5 min más que una nota perdida.
 */
function archiveAndDeletePatient_(key, r, motivo) {
  var H = { apikey: key, Authorization: 'Bearer ' + key };
  try {
    var pr = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/patients?id=eq.' + encodeURIComponent(r.id) + '&select=*,notes(*)', {
      method: 'get', headers: H, muteHttpExceptions: true
    });
    if (pr.getResponseCode() !== 200) { Logger.log('archive: GET paciente ' + r.cama + ' HTTP ' + pr.getResponseCode() + ' → NO se borra'); return false; }
    var rows = JSON.parse(pr.getContentText() || '[]');
    var p = rows[0];
    if (p) {   // si ya no existe, solo queda limpiar
      var n = Array.isArray(p.notes) ? (p.notes[0] || {}) : (p.notes || {});
      delete p.notes;
      var body = { patient_data: patientForArchive_(p), note_data: noteForArchive_(n, motivo), archived_by: 'sheet-sync' };
      var ar = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/archive', {
        method: 'post', contentType: 'application/json',
        headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=minimal' },
        payload: JSON.stringify(body), muteHttpExceptions: true
      });
      var ac = ar.getResponseCode();
      if (ac < 200 || ac >= 300) { Logger.log('archive: POST ' + r.cama + ' HTTP ' + ac + ': ' + ar.getContentText() + ' → NO se borra'); return false; }
    }
  } catch (e) { Logger.log('archive: error en ' + r.cama + ' → NO se borra: ' + e); return false; }
  // Borrar nota (FK) y luego la fila, por id.
  UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/notes?patient_id=eq.' + encodeURIComponent(r.id), { method: 'delete', headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=minimal' }, muteHttpExceptions: true });
  var dr = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/patients?id=eq.' + encodeURIComponent(r.id), { method: 'delete', headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=minimal' }, muteHttpExceptions: true });
  var dc = dr.getResponseCode();
  return dc >= 200 && dc < 300;
}

// Fila de patients → objeto paciente tal como lo guarda la app en su papelera (restaurable).
function patientForArchive_(p) {
  return {
    cama: p.cama || '', nombre: p.nombre || '', exp: p.exp || '', dx: p.dx || '', edad: p.edad || '',
    esp: p.esp || '', adscrito: p.adscrito || '', residente: p.residente || '', ingreso: p.ingreso || '',
    estado: p.estado || '', seccion: p.seccion || '', es_mio: p.es_mio !== false, _supa_id: p.id
  };
}
// Fila de notes → nota de la app (lab_history → labHistory, etc.) con la etiqueta de egreso.
function noteForArchive_(n, motivo) {
  n = n || {};
  var out = {
    app: n.app || '', pa: n.pa || '', drenajes: n.drenajes || '', qx: n.qx || '', manejo: n.manejo || '',
    sangrado: n.sangrado || '', sv: n.sv || '', balance: n.balance || '', pendientes: n.pendientes || '',
    checklist: n.checklist || {}, misc: n.misc || '',
    labHistory: Array.isArray(n.lab_history) ? n.lab_history : [],
    imagenHistory: Array.isArray(n.imagen_history) ? n.imagen_history : [],
    _egreso: motivo || 'RETIRADO DEL CENSO (hoja)',
    _egresoFecha: Utilities.formatDate(new Date(), 'America/Mexico_City', 'dd/MM/yyyy')
  };
  return out;
}

/** UPSERT column-scoped en lotes. Prefer: resolution=merge-duplicates -> ON CONFLICT(cama) DO UPDATE. */
function preserveInvalidIngresos_(payload, known) {
  payload.forEach(function (p) {
    if (!p._invalidIngreso) return;
    p.ingreso = known[p.cama] || null;
    Logger.log('Censo: fecha de ingreso inválida en cama ' + p.cama + (p.ingreso ? '; se conserva la fecha previa.' : '; se sincroniza sin fecha.'));
  });
}

function upsertPatients_(key, payload, current) {
  if (!_hojaAzulCol_) payload.forEach(function (p) { delete p.hoja_azul; });   // la base aún no tiene la columna
  var byCama = {};
  (current || []).forEach(function (r) { byCama[normalizeCama_(r.cama)] = r; });
  // Se compara la foto actual, nunca un hash de la hoja: una edición en la app también se detecta.
  payload = payload.filter(function (p) {
    var old = byCama[p.cama];
    var same = old && Object.keys(p).every(function (k) {
      return Object.prototype.hasOwnProperty.call(old, k) && old[k] === p[k];
    });
    if (same) _censoWriteStats_.unchanged++;
    return !same;
  });
  if (!payload.length) return;
  var url = SUPABASE_URL + '/rest/v1/patients?on_conflict=cama';
  var CHUNK = 200;
  for (var i = 0; i < payload.length; i += CHUNK) {
    var batch = payload.slice(i, i + CHUNK);
    var res = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json',
      headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'resolution=merge-duplicates,return=minimal' },
      payload: JSON.stringify(batch), muteHttpExceptions: true
    });
    var code = res.getResponseCode();
    if (code < 200 || code >= 300) throw new Error('UPSERT patients HTTP ' + code + ': ' + res.getContentText());
    _censoWriteStats_.upserts += batch.length;
  }
}

/**
 * Inserta filas de cuarentena/dedup en public.sync_log, UNA vez cada 6 h por (motivo, exp, camas).
 * El sync corre cada 5 min y la misma cuarentena se re-registraba en cada corrida: sync_log llegó
 * a ~29 000 filas de puro ruido y la tabla dejó de servir para diagnosticar.
 */
function logQuarantine_(key, rows) {
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (_) { cache = null; }
  var keyOf = function (q) { return ('sl|' + q.motivo + '|' + q.exp + '|' + q.camas).slice(0, 240); };
  var fresh = rows.filter(function (q) { return !(cache && cache.get(keyOf(q))); });
  if (!fresh.length) return 0;
  var url = SUPABASE_URL + '/rest/v1/sync_log';
  var body = fresh.map(function (q) { return { exp: q.exp, camas: q.camas, nombres: q.nombres, motivo: q.motivo }; });
  var res = UrlFetchApp.fetch(url, {
    method: 'post', contentType: 'application/json',
    headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=minimal' },
    payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code < 200 || code >= 300) { Logger.log('sync_log HTTP ' + code + ': ' + res.getContentText()); return 0; }
  if (cache) fresh.forEach(function (q) { try { cache.put(keyOf(q), '1', 21600); } catch (_) {} });
  return fresh.length;
}

// --- MOTIVO DEL EGRESO DESDE EL CENSO (ALTAS / DEFUNCIONES) --------------------------------------
// 25 nov 2026. Casi todos los egresos se archivan como «RETIRADO DEL CENSO (hoja)» sin decir si fue alta o defunción,
// y el registro de pacientes no puede calcular mortalidad. La hoja SÍ lo dice: sus secciones ALTAS y DEFUNCIONES traen
// la fila completa del paciente (parseCenso_ → out._egresos; el tipo sale de la sección Y de la columna ESTADO, ver
// egresoTipoFila_). Por cada una se busca la copia del paciente en archive y, si aún no tiene motivo, se registra con
// archive_set_egreso_si_vacio (25 nov 2026, v2: atómica, solo escribe si _egreso_tipo sigue vacío; 'ya-tenia' = lo eligió
// alguien entre el GET y la llamada → se da por resuelto sin pisarlo) con p_por «Censo (hoja · ALTAS|DEFUNCIONES)».
//   · La copia es la MÁS RECIENTE del expediente (de los últimos 15 días), archivada no antes de 48 h de que la hoja
//     lo pusiera ahí ni antes de la última vez que se vio al paciente en el censo activo o en el tablero, y del MISMO
//     paciente (namesCompatible_ con el nombre de la fila). Si la más reciente no cumple, no se aplica (no se busca
//     otra más vieja: sería de un ingreso o retiro anterior).
//   · Mientras el expediente siga en el censo activo o en el tablero (gracia de RETIRO_GRACIA_MIN, guardas), se espera:
//     su copia todavía no existe.
//   · Solo mientras la fila siga en ALTAS/DEFUNCIONES: un pendiente cuya fila ya salió de la hoja se descarta sin
//     pedir nada (no se guarda el nombre, así que ya no se puede comprobar que la copia sea de esa persona).
//   · NUNCA se pisa un motivo ya elegido por una persona; si la hoja dice DEFUNCIONES y la copia otra cosa (o al
//     revés), solo se cuenta como discrepancia en el log.
//   · Sin copia todavía: queda PENDIENTE en Script Properties y se reintenta con espera creciente (4, 8, 16… hasta
//     EGRESO_REINTENTO_MAX_MIN) hasta EGRESO_PEND_DIAS días; luego se descarta. Primero los que menos intentos llevan
//     y los más nuevos: los que nunca encuentran copia (pacientes de otro servicio, exp escrito distinto) no frenan
//     a los egresos nuevos.
//   · Los ya resueltos se recuerdan mientras sigan en la hoja (+2 días) para no repetir peticiones cada 5 min.
//   · Tope de EGRESO_MAX_REQ peticiones por corrida. Logs solo con conteos (nada de nombres ni expedientes).
var EGRESO_PEND_PROP = 'PL_EGRESOS_PEND';     // {"<exp>": {tipo, n (huella del nombre), visto (ISO), u (ms último intento), k (intentos), act (ms última vez activo)}}
var EGRESO_HECHOS_PROP = 'PL_EGRESOS_HECHOS'; // {"<exp>": {tipo, n, t (YYYY-MM-DD última vez en la hoja), x? (1 = descartado)}}
var EGRESO_MAX_REQ = 30;
var EGRESO_PEND_DIAS = 10;
var EGRESO_VENTANA_DIAS = 15;
var EGRESO_MARGEN_H = 48;
var EGRESO_MARGEN_ACT_MIN = 5;                // tolerancia de reloj entre Apps Script y la base
var EGRESO_REINTENTO_MIN = 4;
var EGRESO_REINTENTO_MAX_MIN = 240;
var EGRESO_HECHOS_DIAS = 2;
var EGRESO_PROP_MAX = 8000;                   // una Script Property admite ~9 KB

function egresoLeerProp_(ps, k) {
  try { var raw = ps.getProperty(k); var o = raw ? JSON.parse(raw) : {}; return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {}; }
  catch (_) { return {}; }
}
// Guarda el mapa solo si cambió; si no cabe en una propiedad, quita primero los más viejos (campo de fecha `campo`).
function egresoGuardarProp_(ps, k, map, antes, campo) {
  var keys = Object.keys(map).sort(function (a, b) { return String(map[a][campo] || '') < String(map[b][campo] || '') ? -1 : 1; });
  var txt = JSON.stringify(map);
  while (txt.length > EGRESO_PROP_MAX && keys.length) { delete map[keys.shift()]; txt = JSON.stringify(map); }
  if (txt !== antes) ps.setProperty(k, txt);
}
// Huella corta del nombre completo normalizado (hash de 32 bits en base 36): reconoce si la fila de un expediente cambió
// de persona entre corridas sin guardar el nombre en Script Properties.
function egresoHuella_(nombre) {
  var t = nameTokens_(nombre).join(' ');
  if (!t) return '';
  var h = 5381;
  for (var i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
// Espera antes del intento k+1 (k = intentos ya hechos): 4, 8, 16… minutos, como mucho EGRESO_REINTENTO_MAX_MIN.
function egresoEsperaMs_(k) {
  return Math.min(EGRESO_REINTENTO_MIN * Math.pow(2, Math.max(0, k - 1)), EGRESO_REINTENTO_MAX_MIN) * 60000;
}
// ¿La copia de archive es la MISMA persona que la fila de la hoja? Ambos con nombre real (no «DESCONOCIDO»…) y
// compatibles (namesCompatible_).
function egresoMismaPersona_(nombreCopia, nombreHoja) {
  var a = nameWords_(nombreCopia || ''), b = nameWords_(nombreHoja || '');
  if (!a.length || !b.length || namePlaceholder_(a) || namePlaceholder_(b)) return false;
  return namesCompatible_({ nombre: nombreCopia }, { nombre: nombreHoja });
}
function egresoUrlArchive_(exp, desdeIso) {
  var q = [['select', 'id,archived_at,tipo:note_data->>_egreso_tipo,exp:patient_data->>exp,nombre:patient_data->>nombre'],
    ['patient_data->>exp', 'eq.' + exp], ['archived_at', 'gte.' + desdeIso], ['order', 'archived_at.desc']];
  return SUPABASE_URL + '/rest/v1/archive?' + q.map(function (kv) { return encodeURIComponent(kv[0]) + '=' + encodeURIComponent(kv[1]); }).join('&');
}
// Respuesta de archive_set_egreso_si_vacio ('ok' | 'ya-tenia' | 'no-encontrado'): PostgREST la manda como texto JSON
// ("ok"); se acepta también sin comillas. '' si no se entiende.
function egresoRespuestaRpc_(txt) {
  var t = String(txt == null ? '' : txt).trim();
  try { var v = JSON.parse(t); if (typeof v === 'string') t = v; } catch (_) { /* texto plano */ }
  t = String(t).trim();
  return /^(ok|ya-tenia|no-encontrado)$/.test(t) ? t : '';
}
function egresoFetch_(key, url, opts) {
  opts = opts || {};
  var o = { method: opts.method || 'get', headers: { apikey: key, Authorization: 'Bearer ' + key }, muteHttpExceptions: true };
  if (opts.payload !== undefined) { o.contentType = 'application/json'; o.payload = JSON.stringify(opts.payload); }
  return UrlFetchApp.fetch(url, o);
}

/**
 * Aplica a las copias de archive el motivo de egreso que dice la hoja (ver arriba). egresos: [{exp, nombre, tipo}]
 * (parseCenso_ → _egresos; tipo 'alta' | 'defuncion' | 'duda'); activos: pacientes del censo activo (si el expediente
 * sigue ahí, aún no egresó: espera). También espera mientras el expediente siga en el tablero (_censoExpTablero_).
 * Nunca lanza: todo error queda en el log (solo conteos) y el sync sigue. Devuelve los conteos (o null si falló).
 */
function aplicarEgresosCenso_(key, egresos, activos) {
  var st = { hoja: 0, altas: 0, defunciones: 0, aplicados: 0, ya_tenian: 0, discrepancias: 0, pendientes: 0, descartados: 0, dudosos: 0, errores: 0, peticiones: 0 };
  try {
    egresos = egresos || [];
    var ps = PropertiesService.getScriptProperties();
    var rawPend = ps.getProperty(EGRESO_PEND_PROP) || '', rawHechos = ps.getProperty(EGRESO_HECHOS_PROP) || '';
    var pend = egresoLeerProp_(ps, EGRESO_PEND_PROP), hechos = egresoLeerProp_(ps, EGRESO_HECHOS_PROP);
    var now = Date.now(), hoy = new Date(now).toISOString().slice(0, 10), nowIso = new Date(now).toISOString();
    var enActivos = {}, tablero = _censoExpTablero_ || {};
    (activos || []).forEach(function (p) { var e = String(p && p.exp || '').trim(); if (e) enActivos[e] = true; });

    // 1) Filas de la hoja por expediente. El mismo expediente en ALTAS y en DEFUNCIONES (o con dos nombres), o una fila
    //    cuyo ESTADO contradice a la sección ('duda'), es una duda: no se aplica nada a ese expediente en esta corrida.
    var hoja = {}, dudosos = {};
    egresos.forEach(function (e) {
      var exp = String(e && e.exp || '').trim();
      if (!exp || !e.tipo) return;
      if (e.tipo !== 'alta' && e.tipo !== 'defuncion') { dudosos[exp] = true; return; }
      var prev = hoja[exp];
      if (prev && (prev.tipo !== e.tipo || !samePerson_(prev.nombre, e.nombre))) { dudosos[exp] = true; return; }
      if (!prev) hoja[exp] = { tipo: e.tipo, nombre: String(e.nombre || '') };
    });
    Object.keys(dudosos).forEach(function (exp) { delete hoja[exp]; });
    st.dudosos = Object.keys(dudosos).length;
    Object.keys(hoja).forEach(function (exp) {
      var h = hoja[exp], n = egresoHuella_(h.nombre);
      st.hoja++; if (h.tipo === 'alta') st.altas++; else st.defunciones++;
      var hh = hechos[exp];
      if (hh && hh.tipo === h.tipo && hh.n === n) { if (hh.t !== hoy) hh.t = hoy; return; }   // ya resuelto: solo se recuerda
      if (hh) delete hechos[exp];                                                            // cambió el tipo o la persona
      var pp = pend[exp];
      if (!pp || pp.tipo !== h.tipo || pp.n !== n) pend[exp] = { tipo: h.tipo, n: n, visto: nowIso };
    });

    // 2) Pendientes: primero los que menos intentos llevan y, entre ellos, los más nuevos; tope de peticiones.
    var resolver = function (exp, p, extra) {
      hechos[exp] = { tipo: p.tipo, n: p.n, t: hoy };
      if (extra) hechos[exp].x = 1;
      delete pend[exp];
    };
    var orden = Object.keys(pend).sort(function (a, b) {
      var ka = +pend[a].k || 0, kb = +pend[b].k || 0;
      if (ka !== kb) return ka - kb;
      return String(pend[a].visto) > String(pend[b].visto) ? -1 : 1;
    });
    for (var i = 0; i < orden.length; i++) {
      var exp = orden[i], p = pend[exp];
      if (!p || (p.tipo !== 'alta' && p.tipo !== 'defuncion')) { delete pend[exp]; continue; }
      var vistoMs = new Date(p.visto).getTime();
      if (isNaN(vistoMs)) { vistoMs = now; p.visto = nowIso; }
      if (now - vistoMs > EGRESO_PEND_DIAS * 864e5) { resolver(exp, p, true); st.descartados++; continue; }
      if (dudosos[exp]) continue;
      var h = hoja[exp];
      if (!h) { delete pend[exp]; st.descartados++; continue; }                            // su fila ya salió de la hoja
      if (enActivos[exp] || tablero[exp]) { p.act = now; continue; }                       // aún no egresa / en la gracia
      var k = +p.k || 0;
      if (k && p.u && now - p.u < egresoEsperaMs_(k)) continue;                            // espera creciente entre intentos
      if (st.peticiones + 2 > EGRESO_MAX_REQ) break;
      p.u = now; p.k = k + 1;
      var desde = new Date(now - EGRESO_VENTANA_DIAS * 864e5).toISOString();
      st.peticiones++;
      var res = egresoFetch_(key, egresoUrlArchive_(exp, desde));
      if (res.getResponseCode() !== 200) { st.errores++; continue; }
      var copias = JSON.parse(res.getContentText() || '[]');
      // La copia de ESTE egreso es la más reciente del expediente; una anterior es de otro ingreso o retiro.
      var reciente = null, recMs = -Infinity;
      for (var j = 0; j < (copias || []).length; j++) {
        var c = copias[j];
        if (!c || !c.id || String(c.exp == null ? '' : c.exp).trim() !== exp) continue;
        var am = new Date(c.archived_at).getTime();
        if (!isNaN(am) && am > recMs) { reciente = c; recMs = am; }
      }
      var minMs = vistoMs - EGRESO_MARGEN_H * 36e5;
      if (p.act) minMs = Math.max(minMs, p.act - EGRESO_MARGEN_ACT_MIN * 60000);
      var copia = reciente && recMs >= minMs && egresoMismaPersona_(reciente.nombre, h.nombre) ? reciente : null;
      if (!copia) continue;                                                                // todavía sin copia: sigue pendiente
      var tipoCopia = String(copia.tipo == null ? '' : copia.tipo).trim();
      if (tipoCopia) {                                                                     // ya lo eligió una persona: no se toca
        if (tipoCopia !== p.tipo && (p.tipo === 'defuncion' || tipoCopia === 'defuncion')) st.discrepancias++;
        else st.ya_tenian++;
        resolver(exp, p);
        continue;
      }
      st.peticiones++;
      // Atómica (25 nov 2026, v2): la base solo escribe si _egreso_tipo sigue vacío. Si alguien lo eligió en la app
      // entre el GET y esta llamada, responde 'ya-tenia' y no se pisa (ni se reintenta).
      var rr = egresoFetch_(key, SUPABASE_URL + '/rest/v1/rpc/archive_set_egreso_si_vacio', {
        method: 'post',
        payload: { p_id: copia.id, p_tipo: p.tipo, p_por: p.tipo === 'defuncion' ? 'Censo (hoja · DEFUNCIONES)' : 'Censo (hoja · ALTAS)' }
      });
      var rc = rr.getResponseCode(), rTxt = egresoRespuestaRpc_(rr.getContentText());
      if (rc >= 200 && rc < 300 && rTxt === 'ok') { st.aplicados++; resolver(exp, p); }
      else if (rc >= 200 && rc < 300 && rTxt === 'ya-tenia') { st.ya_tenian++; resolver(exp, p); }
      else st.errores++;
    }

    // 3) Memoria: los resueltos se olvidan EGRESO_HECHOS_DIAS después de salir de la hoja.
    var limite = new Date(now - EGRESO_HECHOS_DIAS * 864e5).toISOString().slice(0, 10);
    Object.keys(hechos).forEach(function (exp) { if (!hoja[exp] && String(hechos[exp].t || '') < limite) delete hechos[exp]; });
    st.pendientes = Object.keys(pend).length;
    egresoGuardarProp_(ps, EGRESO_PEND_PROP, pend, rawPend, 'visto');
    egresoGuardarProp_(ps, EGRESO_HECHOS_PROP, hechos, rawHechos, 't');
    if (st.hoja || st.pendientes || st.peticiones || st.descartados || st.dudosos) {
      Logger.log('Egresos del censo: ' + st.hoja + ' en la hoja (' + st.altas + ' altas, ' + st.defunciones + ' defunciones), ' + st.aplicados + ' motivos aplicados, '
        + st.ya_tenian + ' ya tenían motivo, ' + st.discrepancias + ' discrepancias, ' + st.pendientes + ' pendientes, ' + st.descartados + ' descartados, '
        + st.dudosos + ' dudosos, ' + st.errores + ' errores, ' + st.peticiones + ' peticiones.');
    }
    return st;
  } catch (e) {
    Logger.log('Egresos del censo: error (' + (e && e.name ? e.name : 'Error') + '); se reintenta en la próxima corrida. Conteos: ' + st.aplicados + ' aplicados, ' + st.peticiones + ' peticiones.');
    return null;
  }
}

// --- PROCEDIMIENTOS DEL CENSO (seguimiento de operados) ------------------------------------------
// 25 nov 2026 (v2). «En procedimientos se centra el total de cirugías que se realizan, al menos de cirugía general; que
// lo registre, nos servirá para conservar a esos pacientes como seguimiento». La sección PROCEDIMIENTOS de la hoja (cama
// «3-152», «EXT» = ambulatorio, «QX», «UCIP»…) se guarda en public.censo_procedimientos, una fila por fecha + expediente +
// nombre normalizado (el mismo expediente con dos nombres son dos filas). Google no guarda los censos viejos: solo hay
// datos desde que corre esta versión. El registro de pacientes (registro-pacientes.gs) los copia a su hoja.
//   · Fecha: la del censo (celda A2, fechaCenso_); si no se entiende, hoy en la zona del script. 25 nov 2026 (revisión):
//     A2 se lee también como «25/11/26», «25-11-2026», «25.11.2026», «MIÉRCOLES 25/11/2026» o «25 DE NOVIEMBRE DE 2026».
//     Con la fecha de respaldo (hoy) no se vuelve a escribir la lista del día anterior si es idéntica (la hoja no se
//     tocó): así no se duplican los procedimientos con otra fecha; y el log lo dice.
//   · UPSERT on_conflict=fecha,exp,nombre_norm sin visto_primero (lo pone la base al insertar y se conserva) y con
//     visto_ultimo = ahora.
//   · Para no escribir lo mismo cada 5 min: huella de la lista del día en la Script Property PL_PROC_CENSO
//     ({f: fecha, h: huella, t: ms}); se escribe si cambió o si pasaron PROC_REESCRIBIR_MIN (así visto_ultimo se
//     mantiene al día). Al cambiar la fecha se limpia. Tope de PROC_MAX_FILAS por corrida.
//   · Nunca lanza; el log solo lleva conteos.
var PROC_PROP = 'PL_PROC_CENSO';
var PROC_REESCRIBIR_MIN = 60;
var PROC_MAX_FILAS = 80;

// Hoy (AAAA-MM-DD) en la zona del script; si no se puede, en UTC.
function hoyScript_() {
  try {
    var tz = (typeof Session !== 'undefined' && Session.getScriptTimeZone && Session.getScriptTimeZone()) || 'America/Mexico_City';
    var f = validISODate_(String(Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd')));
    if (f) return f;
  } catch (_) { /* sin Utilities/Session */ }
  return new Date().toISOString().slice(0, 10);
}
// Fecha del censo: la celda A2 (en la hoja es la fila de encabezados, columna A) o, si no, la columna A de la fila de
// encabezados. Acepta Date o texto (fechaDeTextoCenso_). Si no hay fecha válida, hoy (hoyScript_).
function fechaCenso_(rows, headerRow) {
  return fechaCensoLeida_(rows, headerRow) || hoyScript_();
}
// Igual que fechaCenso_ pero '' si A2 no trae una fecha que se entienda (sin respaldo).
function fechaCensoLeida_(rows, headerRow) {
  var cands = [rows && rows[1] ? rows[1][0] : null];
  if (headerRow != null && headerRow !== 1 && rows && rows[headerRow]) cands.push(rows[headerRow][0]);
  for (var i = 0; i < cands.length; i++) {
    var v = cands[i], f = '';
    if (v == null || v === '') continue;
    try {
      if (Object.prototype.toString.call(v) === '[object Date]') f = isNaN(v.getTime()) ? '' : validISODate_(String(toISODate_(v)));
      else f = fechaDeTextoCenso_(v);
    } catch (_) { f = ''; }
    if (f) return f;
  }
  return '';
}
// Fecha escrita en una celda → AAAA-MM-DD, o '' si no se entiende o es imposible (31/02). 25 nov 2026 (revisión): antes
// solo «AAAA-MM-DD» o «D/M/AAAA» exactos; ahora también año de 2 cifras, guion o punto, texto alrededor («MIÉRCOLES
// 25/11/2026») y el mes con letra («25 DE NOVIEMBRE DE 2026», «25-NOV-2026»).
var MESES_CENSO_ = { ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8, SEP: 9, SET: 9, OCT: 10, NOV: 11, DIC: 12 };
function fechaDeTextoCenso_(v) {
  var s = norm_(v);
  if (!s) return '';
  var iso = s.match(/(?:^|\D)(\d{4})-(\d{2})-(\d{2})(?!\d)/);
  if (iso) return validISODate_(iso[1] + '-' + iso[2] + '-' + iso[3]);
  var m = s.match(/(?:^|\D)(\d{1,2}) ?[\/\-.] ?(\d{1,2}) ?[\/\-.] ?(\d{4}|\d{2})(?!\d)/);
  if (m) return toISODate_(m[1] + '/' + m[2] + '/' + m[3]);
  var t = s.match(/(?:^|\D)(\d{1,2})(?: DE | ?[\/\-.] ?| )([A-Z]{3,})\.?(?: DE(?:L)? | ?[\/\-.] ?| )(\d{4})(?!\d)/);
  if (t && MESES_CENSO_[t[2].slice(0, 3)]) return toISODate_(t[1] + '/' + MESES_CENSO_[t[2].slice(0, 3)] + '/' + t[3]);
  return '';
}
// Huella corta (32 bits, base 36) de un texto.
function procHuella_(txt) {
  var h = 5381, t = String(txt || '');
  for (var i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
// Filas para censo_procedimientos: con expediente válido y nombre, una por (exp, nombre_norm) (gana la última de la
// hoja: un upsert con la misma llave dos veces falla entero), como mucho PROC_MAX_FILAS.
function procFilas_(procs, fecha) {
  var porLlave = {}, orden = [];
  (procs || []).forEach(function (p) {
    var exp = String(p && p.exp || '').trim(), nombre = String(p && p.nombre || '').trim();
    if (!exp || !nombre || !expLooksValid_(exp)) return;
    var nn = norm_(nombre), k = exp + '|' + nn;
    if (!porLlave[k]) orden.push(k);
    porLlave[k] = { fecha: fecha, cama: String(p.cama || '').trim(), exp: exp, nombre: nombre, nombre_norm: nn, edad: String(p.edad == null ? '' : p.edad).trim(),
      dx: String(p.dx || '').trim(), esp: String(p.esp || '').trim(), adscrito: String(p.adscrito || '').trim(), residente: String(p.residente || '').trim() };
  });
  return orden.slice(0, PROC_MAX_FILAS).map(function (k) { return porLlave[k]; });
}

/**
 * Guarda la sección PROCEDIMIENTOS del censo en censo_procedimientos (ver arriba). procs: parseCenso_ → _procedimientos;
 * fecha: parseCenso_ → _fechaCenso (AAAA-MM-DD); respaldo: parseCenso_ → _fechaCensoRespaldo (true = A2 no se entendió y
 * la fecha es la de hoy). Nunca lanza. Devuelve {filas, escritas, omitida, error} o null si falló.
 */
function guardarProcedimientosCenso_(key, procs, fecha, respaldo) {
  var st = { filas: 0, escritas: 0, omitida: false, error: false };
  try {
    fecha = validISODate_(String(fecha || '')) || hoyScript_();
    var filas = procFilas_(procs, fecha);
    st.filas = filas.length;
    var ps = PropertiesService.getScriptProperties();
    var prev = null;
    try { prev = JSON.parse(ps.getProperty(PROC_PROP) || 'null'); } catch (_) { prev = null; }
    // Huella de la lista sin la fecha (l): con la fecha de respaldo, la misma lista de otro día es la de ayer sin tocar.
    var lista = filas.map(function (r) {
      return [r.cama, r.exp, r.nombre_norm, r.edad, r.dx, r.esp, r.adscrito, r.residente].join('\t');
    }).sort().join('\n');
    var huellaLista = procHuella_(lista);
    if (respaldo && filas.length && prev && prev.f !== fecha && prev.l === huellaLista) {
      st.omitida = true;
      Logger.log('Procedimientos del censo: A2 no trae una fecha que se entienda y la lista es la misma del día anterior; no se vuelve a guardar.');
      return st;
    }
    if (prev && prev.f !== fecha) { ps.deleteProperty(PROC_PROP); prev = null; }            // otro día: se limpia
    if (!filas.length) return st;
    var huella = procHuella_(fecha + '\n' + lista);
    var now = Date.now();
    if (prev && prev.h === huella && now - (+prev.t || 0) < PROC_REESCRIBIR_MIN * 60000) { st.omitida = true; return st; }
    var ahora = new Date(now).toISOString();
    var body = filas.map(function (r) { var o = {}; for (var k in r) o[k] = r[k]; o.visto_ultimo = ahora; return o; });
    var res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/censo_procedimientos?on_conflict=fecha,exp,nombre_norm', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'resolution=merge-duplicates,return=minimal' },
      payload: JSON.stringify(body)
    });
    var code = res.getResponseCode();
    if (code < 200 || code >= 300) {
      st.error = true;
      Logger.log('Procedimientos del censo: HTTP ' + code + ' al guardar ' + filas.length + ' filas; se reintenta en la próxima corrida.');
      return st;
    }
    st.escritas = filas.length;
    ps.setProperty(PROC_PROP, JSON.stringify({ f: fecha, h: huella, l: huellaLista, t: now }));
    Logger.log('Procedimientos del censo: ' + filas.length + ' filas guardadas' + ((procs || []).length > PROC_MAX_FILAS ? ' (tope de ' + PROC_MAX_FILAS + ')' : '')
      + (respaldo ? ' con la fecha de hoy (A2 no trae una fecha que se entienda)' : '') + '.');
    return st;
  } catch (e) {
    Logger.log('Procedimientos del censo: error (' + (e && e.name ? e.name : 'Error') + '); se reintenta en la próxima corrida.');
    return null;
  }
}

// --- ALTAS (.docx) -> GOOGLE DRIVE (25 nov 2026, v3) ---------------------------------------------
// La app genera el alta en Word con el machote del servicio, la sube al bucket privado «altas» de Supabase
// Storage y registra una fila en public.altas_docs (scripts/supabase_altas.sql). Al final de cada sincronización
// exitosa, pasarAltasADrive_ toma las filas sin drive_file_id (ALTAS_DRIVE_MAX por corrida, las más viejas
// primero; las que ya fallaron van después de las nuevas), descarga cada objeto con la service key, crea el
// archivo en Drive del dueño del script dentro de «Altas · Piso Libro» / «AAAA-MM» y escribe drive_file_id,
// drive_url y drive_en. Si algo falla, PATCH error (texto corto sin datos personales) y sigue con la siguiente.
// Nunca rompe la sincronización del censo; el log solo lleva conteos.
var ALTAS_DRIVE_MAX = 10;
// Reintentos por fila (revisión 25 nov 2026, 2.ª vuelta): un error PERMANENTE (ruta inválida, o el objeto no existe:
// descarga 4xx que no sea 401/403/408/429) marca la fila como definitiva al primer intento (intentos =
// ALTAS_DRIVE_DEFINITIVO) y no se vuelve a pedir. Uno PASAJERO (excepción de Drive, 5xx, 401/403 de la llave, PATCH
// fallido) NO abandona la fila por conteo: suma 1 a intentos, guarda ultimo_intento y espera cada vez más
// (5, 10, 20… hasta 360 min desde el último intento). Solo se da por perdida si lleva más de ALTAS_DRIVE_TOPE_HORAS
// desde creado_en y al menos ALTAS_DRIVE_MIN_INTENTOS intentos (antes: 5 fallos en 25 min la abandonaban, p. ej. un
// rato sin permiso de Drive o con la llave rotada).
var ALTAS_DRIVE_DEFINITIVO = 99;        // intentos con este valor = no se reintenta (un pasajero no llega: ~20 en 72 h)
var ALTAS_DRIVE_TOPE_HORAS = 72;
var ALTAS_DRIVE_MIN_INTENTOS = 3;
var ALTAS_DRIVE_ESPERA_MAX_MIN = 360;
function altaEsperaMin_(n) { return Math.min(ALTAS_DRIVE_ESPERA_MAX_MIN, 5 * Math.pow(2, Math.max(0, (Number(n) || 0) - 1))); }
/** ¿A una fila que ya falló le toca reintento? (ya pasó su espera desde ultimo_intento; sin ultimo_intento, sí). */
function altaToca_(r, ahora) {
  var n = Number(r && r.intentos) || 0;
  if (n >= ALTAS_DRIVE_DEFINITIVO) return false;
  var t = Date.parse(String((r && r.ultimo_intento) || ''));
  return isNaN(t) || ahora - t >= altaEsperaMin_(n) * 60000;
}
/** Columnas del PATCH de una fila que falló. */
function altaFallo_(r, err, ahora) {
  var n = (Number(r && r.intentos) || 0) + 1, creado = Date.parse(String((r && r.creado_en) || ''));
  var vieja = !isNaN(creado) && ahora - creado > ALTAS_DRIVE_TOPE_HORAS * 3600000 && n >= ALTAS_DRIVE_MIN_INTENTOS;
  return { error: err, intentos: altaErrorPermanente_(err) || vieja ? ALTAS_DRIVE_DEFINITIVO : n, ultimo_intento: new Date(ahora).toISOString() };
}
function altaErrorPermanente_(err) {
  var m = /^descarga_http_(\d{3})$/.exec(String(err || ''));
  if (err === 'ruta_invalida') return true;
  return !!m && +m[1] >= 400 && +m[1] < 500 && [401, 403, 408, 429].indexOf(+m[1]) < 0;
}
var ALTAS_DRIVE_CARPETA = 'Altas · Piso Libro';
var ALTAS_FOLDER_PROP = 'ALTAS_FOLDER_ID';
var ALTAS_DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function pasarAltasADrive_(key) {
  var st = { pendientes: 0, subidas: 0, errores: 0, reusadas: 0 };
  try {
    var filas = altasPendientes_(key);
    if (filas === null) { Logger.log('Altas a Drive: no se pudo leer la cola; se reintenta en la próxima corrida.'); st.errores = 1; return st; }
    st.pendientes = filas.length;
    if (!filas.length) return st;
    var carpetas = {};                              // caché de la corrida: raíz y meses (se crean una sola vez)
    for (var i = 0; i < filas.length; i++) {
      var r = filas[i], err = '';
      try {
        err = altaADrive_(key, r, carpetas, st);
      } catch (e) {
        err = 'drive_' + String(e && e.name ? e.name : 'Error').slice(0, 40);
      }
      if (err) {
        st.errores++;
        altasPatch_(key, r.id, altaFallo_(r, err, Date.now()));
      }
    }
    Logger.log('Altas a Drive: ' + st.subidas + ' subidas' + (st.reusadas ? ' (' + st.reusadas + ' ya estaban en Drive)' : '')
      + ', ' + st.errores + ' con error, de ' + st.pendientes + ' pendientes.');
    return st;
  } catch (e) {
    Logger.log('Altas a Drive: error (' + (e && e.name ? e.name : 'Error') + '); se reintenta en la próxima corrida.');
    return null;
  }
}

/** Cola: primero las que nunca fallaron (las más viejas primero); si sobra lugar, las que fallaron, no son definitivas
 *  (intentos < ALTAS_DRIVE_DEFINITIVO) y ya cumplieron su espera (altaToca_), la que lleva más sin intentarse primero.
 *  Así un archivo roto no frena a los nuevos ni se pide cada 5 min. null = error. */
function altasPendientes_(key) {
  var base = SUPABASE_URL + '/rest/v1/altas_docs?select=id,patient_id,exp,nombre,fecha,storage_path,error,intentos,ultimo_intento,creado_en&drive_file_id=is.null';
  var opts = { method: 'get', headers: { apikey: key, Authorization: 'Bearer ' + key }, muteHttpExceptions: true };
  var leer = function (filtro, n, orden) {
    var res = UrlFetchApp.fetch(base + filtro + '&order=' + (orden || 'creado_en.asc') + '&limit=' + n, opts);
    if (res.getResponseCode() !== 200) return null;
    var a = JSON.parse(res.getContentText() || '[]');
    return Array.isArray(a) ? a : null;
  };
  var nuevas = leer('&error=is.null', ALTAS_DRIVE_MAX);
  if (nuevas === null) return null;
  if (nuevas.length >= ALTAS_DRIVE_MAX) return nuevas.slice(0, ALTAS_DRIVE_MAX);
  // Se leen más de las que caben (50) porque las que aún están en espera se filtran aquí.
  var ahora = Date.now();
  var fallidas = (leer('&error=not.is.null&intentos=lt.' + ALTAS_DRIVE_DEFINITIVO, 50, 'ultimo_intento.asc.nullsfirst') || [])
    .filter(function (r) { return altaToca_(r, ahora); });
  return nuevas.concat(fallidas).slice(0, ALTAS_DRIVE_MAX);
}

/** Sube una fila a Drive. Devuelve '' si quedó registrada o el código corto del error. */
function altaADrive_(key, r, carpetas, st) {
  var ruta = String(r && r.storage_path || '');
  if (!r || !r.id || !/\.docx$/i.test(ruta) || ruta.charAt(0) === '/' || ruta.indexOf('..') !== -1 || ruta.indexOf('/') === -1) return 'ruta_invalida';
  var fecha = validISODate_(String(r.fecha || '').slice(0, 10)) || hoyScript_();
  var nombreArchivo = altaNombreArchivo_(r.exp, r.nombre, fecha);
  var carpeta = altasCarpetaMes_(carpetas, fecha.slice(0, 7));
  // Si una corrida anterior creó el archivo pero no alcanzó a registrar el PATCH, se reusa (no se duplica).
  var previo = null;
  try {
    var it = carpeta.getFilesByName(nombreArchivo);
    while (it.hasNext()) { var f = it.next(); if (String(f.getDescription() || '') === ruta) { previo = f; break; } }
  } catch (_) { previo = null; }
  var file = previo;
  if (!file) {
    var url = SUPABASE_URL + '/storage/v1/object/altas/' + ruta.split('/').map(encodeURIComponent).join('/');
    var res = UrlFetchApp.fetch(url, { method: 'get', headers: { apikey: key, Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
    var code = res.getResponseCode();
    if (code !== 200) return 'descarga_http_' + code;
    var blob = res.getBlob();
    if (!blob || (blob.getBytes && !blob.getBytes().length)) return 'descarga_vacia';
    blob.setName(nombreArchivo);
    if (blob.setContentType) blob.setContentType(ALTAS_DOCX_MIME);
    file = carpeta.createFile(blob);
    try { file.setDescription(ruta); } catch (_) {}
  } else {
    st.reusadas++;
  }
  var ok = altasPatch_(key, r.id, { drive_file_id: file.getId(), drive_url: file.getUrl(), drive_en: new Date().toISOString(), error: null });
  if (!ok) return 'registro_fallo';                // el archivo ya existe en Drive: la próxima corrida lo reusa
  st.subidas++;
  return '';
}

/** «ALTA <exp> <NOMBRE> <AAAA-MM-DD>.docx», sin caracteres que estorben en Drive. */
function altaNombreArchivo_(exp, nombre, fecha) {
  var limpio = function (s, max) {
    return String(s == null ? '' : s).replace(/[\u0000-\u001f\/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  };
  var partes = ['ALTA', limpio(exp, 40), limpio(nombre, 120).toUpperCase(), fecha].filter(function (x) { return x; });
  return partes.join(' ') + '.docx';
}

/** Carpeta raíz (id en Script Properties) y la del mes, creadas una sola vez. */
function altasCarpetaRaiz_(carpetas) {
  if (carpetas.raiz) return carpetas.raiz;
  var ps = PropertiesService.getScriptProperties();
  var id = ps.getProperty(ALTAS_FOLDER_PROP), raiz = null;
  if (id) {
    try { raiz = DriveApp.getFolderById(id); if (raiz.isTrashed && raiz.isTrashed()) raiz = null; } catch (_) { raiz = null; }
  }
  if (!raiz) {
    var it = DriveApp.getRootFolder().getFoldersByName(ALTAS_DRIVE_CARPETA);
    while (it.hasNext()) { var f = it.next(); if (!(f.isTrashed && f.isTrashed())) { raiz = f; break; } }
    if (!raiz) raiz = DriveApp.createFolder(ALTAS_DRIVE_CARPETA);   // en la raíz de Mi unidad del dueño
    ps.setProperty(ALTAS_FOLDER_PROP, raiz.getId());
  }
  carpetas.raiz = raiz;
  return raiz;
}
function altasCarpetaMes_(carpetas, mes) {
  if (carpetas[mes]) return carpetas[mes];
  var raiz = altasCarpetaRaiz_(carpetas), it = raiz.getFoldersByName(mes), f = null;
  while (it.hasNext()) { var c = it.next(); if (!(c.isTrashed && c.isTrashed())) { f = c; break; } }
  carpetas[mes] = f || raiz.createFolder(mes);
  return carpetas[mes];
}

/** PATCH de una fila de altas_docs (solo si sigue sin drive_file_id). true si la base lo aceptó. */
function altasPatch_(key, id, cols) {
  try {
    var res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/altas_docs?id=eq.' + encodeURIComponent(id) + '&drive_file_id=is.null', {
      method: 'patch', contentType: 'application/json', muteHttpExceptions: true,
      headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=minimal' },
      payload: JSON.stringify(cols)
    });
    var code = res.getResponseCode();
    return code >= 200 && code < 300;
  } catch (_) { return false; }
}

// --- WATCHDOG DE LABORATORIOS --------------------------------------------------------------------
// El scraper de WinLab (GitHub Actions, 3 corridas/día) se quedó 5 semanas apagado en sept-oct 2026
// (GitHub desactiva los cron tras 60 días sin actividad) y nadie se enteró hasta que faltaron labs.
// Este chequeo corre cada 4 h: si el último scrape tiene más de LABS_STALE_HOURS, manda un correo
// (máximo uno cada 6 h) y deja constancia en sync_log.
var LABS_STALE_HOURS = 26;
function checkLabsFreshness() {
  var key = PropertiesService.getScriptProperties().getProperty('SUPABASE_KEY');
  if (!key) { Logger.log('FALTA Script Property SUPABASE_KEY'); return { ok: false, reason: 'no_key' }; }
  var res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/winlab_labs?select=scraped_at&order=scraped_at.desc&limit=1', {
    method: 'get', headers: { apikey: key, Authorization: 'Bearer ' + key }, muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) { Logger.log('labs watchdog: GET HTTP ' + res.getResponseCode()); return { ok: false, reason: 'http_' + res.getResponseCode() }; }
  var rows = JSON.parse(res.getContentText() || '[]');
  var last = rows[0] && rows[0].scraped_at;
  var hours = last ? (Date.now() - new Date(last).getTime()) / 36e5 : Infinity;
  Logger.log('labs watchdog: último scrape ' + (last || '(ninguno)') + ' → ' + (isFinite(hours) ? hours.toFixed(1) + ' h' : 'sin datos'));
  if (hours < LABS_STALE_HOURS) return { ok: true, last: last, hours: hours };

  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (_) { cache = null; }
  if (cache && cache.get('labs_stale_alert')) return { ok: false, last: last, hours: hours, muted: true };
  var to = PropertiesService.getScriptProperties().getProperty('ALERT_EMAIL') || Session.getEffectiveUser().getEmail();
  var h = isFinite(hours) ? Math.round(hours) + ' h' : 'nunca';
  MailApp.sendEmail(to,
    '⚠️ PisoLibro: sin laboratorios nuevos (último scrape: ' + h + ')',
    'El último scrape de WinLab guardado en Supabase (winlab_labs.scraped_at) es de ' + (last || 'nunca') + '.\n\n' +
    '1) Revisa el workflow: https://github.com/Gerardofdz1540/piso-libro/actions/workflows/winlab-scraper.yml\n' +
    '2) Si dice "This scheduled workflow is disabled", pulsa "Enable workflow".\n' +
    '3) Lanza una corrida manual con "Run workflow" y revisa el log si falla (credenciales de WinLab, layout, etc.).\n\n' +
    'Este aviso se repite como máximo cada 6 h mientras no lleguen labs nuevos.');
  if (cache) try { cache.put('labs_stale_alert', '1', 21600); } catch (_) {}
  try { logQuarantine_(key, [{ exp: '', camas: '', nombres: '', motivo: 'labs_stale_' + h.replace(/\s+/g, '') }]); } catch (_) {}
  return { ok: false, last: last, hours: hours, alerted: true };
}

// --- INDICACIONES (Google Doc -> Supabase) ------------------------------------------------------
// Cada 5 min: si el Doc cambió desde la última vez (fecha de modificación de Drive), lee TODO su
// texto y lo sube a public.indicaciones_doc (fila única id=1). La app parsea los bloques
// ("INDICACIONES MÉDICAS DE …", cama, DIETA/SOLUCIONES/MEDICAMENTOS/ANTIBIÓTICOS/MEDIDAS) y los
// cruza por cama + nombre; Realtime avisa a las tarjetas abiertas. Nunca toca patients ni notes.
function syncIndicaciones(force) {
  var key = PropertiesService.getScriptProperties().getProperty('SUPABASE_KEY');
  if (!key) { Logger.log('FALTA Script Property SUPABASE_KEY'); return { ok: false, reason: 'no_key' }; }
  var props = PropertiesService.getScriptProperties();
  var file = DriveApp.getFileById(INDICACIONES_DOC_ID);
  var updated = file.getLastUpdated();
  var updatedIso = updated && updated.toISOString ? updated.toISOString() : String(updated);
  var last = props.getProperty('IND_LAST_UPDATED');
  if (!force && last && last === updatedIso) { Logger.log('indicaciones: sin cambios desde ' + last); return { ok: true, skipped: true, docUpdated: updatedIso }; }

  var leido = indTextoDoc_(INDICACIONES_DOC_ID), text = leido.text;
  var hash = indHash_(text);
  var row = { id: 1, doc_id: INDICACIONES_DOC_ID, text: text, text_hash: hash, doc_updated: updatedIso, synced_at: new Date().toISOString() };
  var res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/indicaciones_doc?on_conflict=id', {
    method: 'post', contentType: 'application/json',
    headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'resolution=merge-duplicates,return=minimal' },
    payload: JSON.stringify(row), muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code < 200 || code >= 300) { Logger.log('indicaciones: UPSERT HTTP ' + code + ' ' + res.getContentText()); return { ok: false, reason: 'http_' + code }; }
  props.setProperty('IND_LAST_UPDATED', updatedIso);
  var bloques = (text.match(/INDICACIONES\s+(DE\s+|M[EÉ]DICAS)/gi) || []).length;
  Logger.log('indicaciones: subidas ' + text.length + ' letras de ' + leido.tabs + ' pestaña(s), ~' + bloques + ' bloques (Doc editado ' + updatedIso + ')');
  return { ok: true, chars: text.length, tabs: leido.tabs, bloques: bloques, docUpdated: updatedIso, hash: hash };
}
/** Texto de TODAS las pestañas del Doc (24 oct 2026: «hay indicaciones de algunas camas que en el Drive sí aparecen pero
 *  no en la app»). Con pestañas, getBody() devuelve solo la PRIMERA: el Doc de 326 KB subía 2 337 letras (3 bloques
 *  para 43 pacientes). Se recorren las pestañas y sus subpestañas en orden; sin pestañas (o sin la API) queda getBody(). */
function indTextoDoc_(id) {
  var doc = DocumentApp.openById(id), partes = [];
  var recorrer = function (tabs) {
    (tabs || []).forEach(function (t) {
      try { partes.push(t.asDocumentTab().getBody().getText() || ''); } catch (_) {}
      try { recorrer(t.getChildTabs()); } catch (_) {}
    });
  };
  try { if (typeof doc.getTabs === 'function') recorrer(doc.getTabs()); } catch (_) { partes = []; }
  if (!partes.length) return { text: doc.getBody().getText() || '', tabs: 1 };
  return { text: partes.join('\n\n'), tabs: partes.length };
}
function syncIndicacionesScheduled() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try { syncIndicaciones(false); } finally { lock.releaseLock(); }
}
/** Fuerza la subida aunque el Doc no haya cambiado (útil tras instalar). */
function syncIndicacionesForce() { return syncIndicaciones(true); }
/** Diagnóstico sin escribir nada: cuántos bloques y camas detecta en el Doc. */
function testIndicacionesOnly() {
  var text = indTextoDoc_(INDICACIONES_DOC_ID).text;
  var bloques = (text.match(/INDICACIONES\s+(DE\s+|M[EÉ]DICAS)/gi) || []).length;
  var camas = (text.match(/CAMA\s*[:#\-]?\s*\d+-\d{2,4}/gi) || []).length;
  Logger.log('Doc: ' + text.length + ' letras · ~' + bloques + ' bloques de indicaciones · ' + camas + ' menciones de cama');
  return { chars: text.length, bloques: bloques, camas: camas };
}
function indHash_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, text, Utilities.Charset.UTF_8);
  var out = '';
  for (var i = 0; i < bytes.length; i++) { var b = (bytes[i] + 256) % 256; out += (b < 16 ? '0' : '') + b.toString(16); }
  return out;
}

// --- HELPERS ------------------------------------------------------------------------------------

// Quita acentos por codigo de caracter (rango combinante U+0300..U+036F) sin literales fragiles.
function stripAccents_(s) {
  var d = String(s == null ? '' : s).normalize('NFD'), out = '';
  for (var i = 0; i < d.length; i++) { var c = d.charCodeAt(i); if (c < 0x300 || c > 0x36f) out += d.charAt(i); }
  return out;
}
function norm_(s) { return stripAccents_(s).toUpperCase().replace(/\s+/g, ' ').trim(); }
function contains_(arr, kw) { for (var i = 0; i < arr.length; i++) { if (arr[i].indexOf(kw) >= 0) return true; } return false; }
function cell_(row, idx) { return (idx == null || idx < 0) ? '' : String(row[idx] == null ? '' : row[idx]).trim(); }

function mapCols_(up, col) {
  for (var i = 0; i < up.length; i++) {
    var h = up[i];
    if (h.indexOf('CAMA') >= 0 && col.cama == null) col.cama = i;
    else if (h.indexOf('EXPEDIENTE') >= 0) col.exp = i;
    else if (h.indexOf('NOMBRE') >= 0) col.nombre = i;
    else if (h.indexOf('EDAD') >= 0) col.edad = i;
    else if (h.indexOf('DIAGNOS') >= 0) col.dx = i;
    else if (h.indexOf('ESPECIALIDAD') >= 0 || h === 'ESP' || h.indexOf('SERVICIO') >= 0) col.esp = i;
    else if (h.indexOf('ADSCRITO') >= 0) col.adscrito = i;
    else if (h.indexOf('RESIDENTE') >= 0) col.residente = i;
    else if (h.indexOf('INGRESO') >= 0) col.ingreso = i;
    else if (h.indexOf('DIAS') >= 0) col.dias = i;
    else if (h.indexOf('ESTADO') >= 0) col.estado = i;
  }
}

function sectionExcludedAlways_(section) {
  var s = norm_(section);
  for (var i = 0; i < EXCLUDE_ALWAYS_RE.length; i++) { if (EXCLUDE_ALWAYS_RE[i].test(s)) return true; }
  return false;
}
// Sección de EGRESOS del censo (ALTA[S], DEFUNCIONES, EGRESOS) → 'alta' | 'defuncion' | 'ambas' (nombra las dos:
// «ALTAS Y DEFUNCIONES») | 'egresos' (no dice cuál) | 'duda' (otro tipo: voluntaria, traslado, probables…) | '' si no
// es sección de egresos. 25 nov 2026.
var EGRESO_DEF_RE = /DEFUNC|FALLEC|FINAD|OBITO|MURIO|MUERT/;
var EGRESO_ALTA_RE = /\bALTAS?\b/;
var EGRESO_OTRO_RE = /VOLUNTARI|TRASLAD|FUGA|CONTRARREF|CAMBIO DE SERV|PROBABLE|PENDIENTE|PREALTA|PRE ALTA|MAXIMO BENEFICIO/;
function egresoTipoSeccion_(section) {
  var s = norm_(section);
  if (!/^ALTAS?\b/.test(s) && !/^DEFUNCION/.test(s) && !/^EGRESOS?\b/.test(s)) return '';
  if (EGRESO_OTRO_RE.test(s)) return 'duda';
  var a = EGRESO_ALTA_RE.test(s), d = EGRESO_DEF_RE.test(s);
  return a && d ? 'ambas' : d ? 'defuncion' : a ? 'alta' : 'egresos';
}
// Columna ESTADO de una fila de egresos → 'alta' | 'defuncion' | 'otro' (otro tipo de egreso o dice las dos) | ''
// (no dice nada del egreso: ESTABLE, GRAVE, vacío…).
function egresoTipoEstado_(estado) {
  var s = norm_(estado);
  if (!s) return '';
  var a = EGRESO_ALTA_RE.test(s), d = EGRESO_DEF_RE.test(s);
  if (EGRESO_OTRO_RE.test(s) || (a && d)) return 'otro';
  return d ? 'defuncion' : a ? 'alta' : '';
}
// Tipo de egreso de una fila: la sección y el ESTADO tienen que estar de acuerdo. Sección que nombra las dos cosas
// (o solo «EGRESOS») → decide el ESTADO; sin él, o si contradice a la sección → 'duda' (aplicarEgresosCenso_ no
// aplica nada a ese expediente). '' = no es fila de egresos.
function egresoTipoFila_(section, estado) {
  var sec = egresoTipoSeccion_(section);
  if (!sec) return '';
  var est = egresoTipoEstado_(estado);
  if (sec === 'duda' || est === 'otro') return 'duda';
  if (sec === 'ambas' || sec === 'egresos') return est || 'duda';
  return est && est !== sec ? 'duda' : sec;
}
function sectionOtherWard_(section) {
  var s = norm_(section);
  for (var i = 0; i < OTHER_WARD_RE.length; i++) { if (OTHER_WARD_RE[i].test(s)) return true; }
  return false;
}

function computeEsMio_(esp) {
  var toks = norm_(esp).split(/[\/,+]+/).map(function (t) { return t.trim(); }).filter(Boolean);
  if (!toks.length) return true;
  return toks.some(function (t) { return ES_MIO_EXCL.indexOf(t) === -1; });
}

// Nombre -> tokens normalizados (NFD, upper, expansion de abreviaturas, sin palabras cortas/stopwords).
function nameTokens_(name) {
  var s = norm_(name).replace(/[^A-Z\s]/g, ' ');
  var EXP = { MA: 'MARIA', J: 'JOSE', GPE: 'GUADALUPE' };
  var STOP = { DE: 1, DEL: 1, LA: 1, LAS: 1, LOS: 1, Y: 1, O: 1, CON: 1, SIN: 1, POR: 1, PARA: 1 };
  return s.split(/\s+/).map(function (w) { return EXP[w] != null ? EXP[w] : w; })
    .filter(function (w) { return w && w.length >= 2 && !STOP[w]; });
}

// Misma persona? Order-independent: un set de tokens es subconjunto del otro.
function samePerson_(n1, n2) {
  var a = nameTokens_(n1), b = nameTokens_(n2);
  if (!a.length || !b.length) return false;
  var sa = {}, sb = {};
  a.forEach(function (t) { sa[t] = 1; }); b.forEach(function (t) { sb[t] = 1; });
  var aInB = a.every(function (t) { return sb[t]; });
  var bInA = b.every(function (t) { return sa[t]; });
  return aInB || bInA;
}

function toInt_(v) { var n = parseInt(String(v).replace(/[^\d-]/g, ''), 10); return isNaN(n) ? '' : n; }

// Fecha de la hoja -> 'YYYY-MM-DD' (acepta Date nativo o texto DD/MM/AA[AA]); '' si no se entiende.
function toISODate_(v) {
  if (v == null || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, Session.getScriptTimeZone() || 'America/Mexico_City', 'yyyy-MM-dd');
  }
  var s = String(v).trim();
  var m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (m) {
    var d = ('0' + m[1]).slice(-2), mo = ('0' + m[2]).slice(-2), y = m[3];
    if (y.length === 2) y = (parseInt(y, 10) > 50 ? '19' : '20') + y;
    return validISODate_(y + '-' + mo + '-' + d);
  }
  var iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? validISODate_(iso[0]) : '';
}

function validISODate_(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  var y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  var days = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return y > 0 && m >= 1 && m <= 12 && d >= 1 && d <= days[m - 1] ? s : '';
}

// --- INSTALACION / DIAGNOSTICO (se ejecutan a mano una vez) -------------------------------------

/** Reinstala solo los triggers de este sincronizador; conserva los de otros módulos del proyecto. */
function createTriggers() {
  var handlers = ['onCensoEdit', 'doSyncScheduled', 'checkLabsFreshness', 'syncIndicacionesScheduled'];
  var previous = ScriptApp.getProjectTriggers().filter(function (t) { return handlers.indexOf(t.getHandlerFunction()) >= 0; });
  var created = [], onEdit = false;
  // Crear primero: si Google rechaza un trigger obligatorio, los anteriores siguen funcionando.
  try {
    created.push(ScriptApp.newTrigger('doSyncScheduled').timeBased().everyMinutes(5).create());
    created.push(ScriptApp.newTrigger('checkLabsFreshness').timeBased().everyHours(4).create());
    created.push(ScriptApp.newTrigger('syncIndicacionesScheduled').timeBased().everyMinutes(5).create());
    // Si Google rechaza onEdit para este archivo, conserva el sync de cada 5 min.
    try { created.push(ScriptApp.newTrigger('onCensoEdit').forSpreadsheet(CENSO_SHEET_ID).onEdit().create()); onEdit = true; }
    catch (e) { Logger.log('onEdit no instalado (el censo puede ser Excel): ' + e); }
  } catch (e) {
    created.forEach(function (t) { ScriptApp.deleteTrigger(t); });
    throw new Error('No se pudieron instalar los triggers; se conservaron los anteriores. ' + e);
  }
  previous.forEach(function (t) { ScriptApp.deleteTrigger(t); });
  Logger.log('Triggers creados: sync cada 5 min + watchdog de labs cada 4 h + indicaciones cada 5 min' + (onEdit ? ' + onEdit instalable.' : ' (sin onEdit).'));
  // Primera subida del Doc de indicaciones ahora mismo (si falla, el trigger reintenta en 5 min).
  try { syncIndicaciones(true); } catch (e) { Logger.log('indicaciones: primera subida falló: ' + e); }
}

/** Diagnostico sin escribir nada: cuantos pacientes parsea y que expedientes repetidos hay. */
function testParseOnly() {
  var rows = readCensoRows_();
  var parsed = parseCenso_(rows);
  var res = dedupAndQuarantine_(parsed);
  Logger.log('Parseados: ' + parsed.length + ' | A sincronizar: ' + res.keep.length + ' | Avisos de expediente repetido: ' + res.avisos.length);
  Logger.log('Avisos: ' + JSON.stringify(res.avisos, null, 2));
  return res;
}
