// Pruebas offline del Apps Script de sincronización (sin Google, sin Supabase).
// Carga censo-sync.gs en un sandbox con stubs de UrlFetchApp/Logger/CacheService/MailApp y
// verifica la RECONCILIACIÓN: archivar antes de borrar, mover en vez de borrar, intercambios,
// guardas, throttle de sync_log y watchdog de labs.
//   node apps-script/censo-sync.test.js
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = fs.readFileSync(path.join(__dirname, "censo-sync.gs"), "utf8");

function makeSandbox(state) {
  const calls = [];
  const cache = {};
  const logs = [];
  const mails = [];
  const resp = (code, body) => ({ getResponseCode: () => code, getContentText: () => (typeof body === "string" ? body : JSON.stringify(body)) });
  const sb = {
    console,
    Logger: { log: (m) => logs.push(String(m)) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k === "SUPABASE_KEY" ? "svc" : state.props && state.props[k] || null),
      setProperty: (k, v) => { state.props = state.props || {}; state.props[k] = v; },
      deleteProperty: (k) => { if (state.props) delete state.props[k]; }
    }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
    MailApp: { sendEmail: (to, subject, body) => mails.push({ to, subject, body }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => "owner@example.com" }) },
    Utilities: { formatDate: () => "09/10/2026" },
    ScriptApp: {}, SpreadsheetApp: {}, LockService: {},
    UrlFetchApp: {
      fetch(url, opts) {
        const m = ((opts && opts.method) || "get").toUpperCase();
        const u = url.replace(/^https?:\/\/[^/]+/, "");
        let body = null;
        try { body = opts && opts.payload ? JSON.parse(opts.payload) : null; } catch (_) { body = opts.payload; }
        calls.push({ m, u, body, h: (opts && opts.headers) || {} });
        const h = state.handler && state.handler(m, u, body, calls);
        if (h) return resp(h.code, h.body);
        if (m === "GET" && u.startsWith("/rest/v1/patients?select=id,cama,exp,nombre,updated_by")) return resp(200, state.cur || []);
        if (m === "GET" && /^\/rest\/v1\/patients\?id=eq\./.test(u)) {
          const id = decodeURIComponent(u.match(/id=eq\.([^&]+)/)[1]);
          const row = (state.full || {})[id];
          return resp(200, row ? [row] : []);
        }
        if (m === "POST" && u.startsWith("/rest/v1/archive")) return resp(201, "");
        if (m === "POST" && u.startsWith("/rest/v1/sync_log")) return resp(201, "");
        if (m === "POST" && u.startsWith("/rest/v1/censo_procedimientos")) return resp(201, "");
        if (m === "POST" && u.startsWith("/rest/v1/patients?on_conflict=cama")) return resp(201, "");
        if (m === "PATCH") return resp(204, "");
        if (m === "DELETE") return resp(204, "");
        if (m === "GET" && u.startsWith("/rest/v1/winlab_labs")) return resp(200, state.labs || []);
        return resp(500, "unhandled " + m + " " + u);
      }
    }
  };
  vm.createContext(sb);
  vm.runInContext(SRC, sb, { filename: "censo-sync.gs" });
  return { sb, calls, logs, mails, cache };
}

let pass = 0, fail = 0;
const check = (name, cond, extra) => { if (cond) { pass++; console.log("PASS " + name); } else { fail++; console.log("FAIL " + name + (extra ? " :: " + extra : "")); } };
const row = (cama, exp, extra) => Object.assign({ cama, nombre: "P " + exp, exp, es_mio: true }, extra || {});
const seq = (calls, pred) => calls.findIndex(pred);
// Mapa "fuera de la hoja desde…" ya vencido (20 min) para los ids dados → el retiro procede.
const missingOld = (ids) => ({ PL_MISSING_SINCE: JSON.stringify(Object.fromEntries(ids.map((id) => [id, Date.now() - 20 * 60000]))) });

// ── 0) Periodo de gracia: la primera corrida sin el paciente NO lo retira (corte/pegado en la hoja)
{
  const cur = [{ id: "a1", cama: "3-101", exp: "1", updated_by: "sheet-sync" }, { id: "b1", cama: "UCI 7", exp: "2", updated_by: "sheet-sync" }];
  const full = { b1: { id: "b1", cama: "UCI 7", nombre: "B DOS", exp: "2", notes: [{ patient_id: "b1", lab_history: [{ fecha: "2026-10-11", labs: { hb: "9" } }] }] } };
  const sheet = [row("3-101", "1")]; for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i)));
  const st = { cur, full, props: {} };
  const { sb, calls } = makeSandbox(st);
  const retired = sb.syncPatients_("svc", sheet);
  const since = JSON.parse(st.props.PL_MISSING_SINCE || "{}");
  check("T0 gracia: UCI 7 desaparece de la hoja → NO se archiva ni borra; se anota desde cuándo falta; el upsert sigue",
    retired === 0 && !calls.some((c) => c.m === "DELETE" || c.u.startsWith("/rest/v1/archive")) && typeof since.b1 === "number" && Date.now() - since.b1 < 5000
    && calls.some((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")), JSON.stringify({ retired, since, calls: calls.map((c) => c.m + " " + c.u) }));
  // 2ª corrida (3 s después): la fila ya está pegada en 3-162 → se MUEVE (PATCH), nada se borra y sale del mapa
  const sheet2 = sheet.concat([row("3-162", "2")]);
  const { sb: sb2, calls: c2 } = makeSandbox(st);
  sb2.syncPatients_("svc", sheet2);
  const patches = c2.filter((c) => c.m === "PATCH");
  check("T0b pegado en 3-162 dentro de la gracia → PATCH de cama b1→3-162, sin DELETE, y b1 sale del mapa de ausentes",
    patches.length === 1 && patches[0].u.includes("id=eq.b1") && patches[0].body.cama === "3-162" && !c2.some((c) => c.m === "DELETE")
    && !JSON.parse(st.props.PL_MISSING_SINCE || "{}").b1, JSON.stringify({ patches, props: st.props }));
  // Egreso real: sigue ausente 20 min → ahora sí se archiva y se retira
  const st3 = { cur, full, props: missingOld(["b1"]) };
  const { sb: sb3, calls: c3 } = makeSandbox(st3);
  const r3 = sb3.syncPatients_("svc", sheet);
  check("T0c ausente >12 min → archive + DELETE (egreso real)", r3 === 1 && c3.some((c) => c.u.startsWith("/rest/v1/archive")) && c3.some((c) => c.m === "DELETE" && c.u.includes("id=eq.b1")));
}

// ── 0d) Expediente corregido (misma cama, misma persona, otro exp) → PATCH del exp, nunca archivo ─
{
  const cur = [{ id: "a1", cama: "3-101", exp: "26-1234", nombre: "GARCIA LOPEZ JUAN", updated_by: "sheet-sync" }];
  const sheet = [row("3-101", "26-12345", { nombre: "GARCIA LOPEZ JUAN" })]; for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i)));
  const { sb, calls } = makeSandbox({ cur, props: {} });
  sb.syncPatients_("svc", sheet);
  const patches = calls.filter((c) => c.m === "PATCH");
  check("T0d typo de expediente corregido en la hoja: PATCH exp sobre la misma fila; sin archive ni DELETE",
    patches.length === 1 && patches[0].u.includes("id=eq.a1") && patches[0].body.exp === "26-12345" && !calls.some((c) => c.m === "DELETE" || c.u.startsWith("/rest/v1/archive")), JSON.stringify(patches));
  // Otra persona en la misma cama (nombre distinto) → sigue siendo reasignación (archivo inmediato)
  const cur2 = [{ id: "a1", cama: "3-101", exp: "26-1234", nombre: "GARCIA LOPEZ JUAN", updated_by: "sheet-sync" }];
  const sheet2 = [row("3-101", "26-9999", { nombre: "PEREZ RUIZ MARIA" })]; for (let i = 0; i < 12; i++) sheet2.push(row("4-" + (10 + i), String(100 + i)));
  const { sb: sb2, calls: c2 } = makeSandbox({ cur: cur2, full: { a1: { id: "a1", cama: "3-101", exp: "26-1234", nombre: "GARCIA LOPEZ JUAN", notes: [] } }, props: {} });
  sb2.syncPatients_("svc", sheet2);
  check("T0e otra persona en la cama → CAMA REASIGNADA (archive + DELETE), sin PATCH", c2.some((c) => c.u.startsWith("/rest/v1/archive")) && c2.some((c) => c.m === "DELETE") && !c2.some((c) => c.m === "PATCH"));
}

// ── 1) Retiro: archivar (con nota mapeada) ANTES de borrar nota y fila ───────────────────────────
{
  const cur = [{ id: "a1", cama: "3-101", exp: "1", updated_by: "sheet-sync" }, { id: "b1", cama: "3-102", exp: "2", updated_by: "sheet-sync" }];
  const full = { b1: { id: "b1", cama: "3-102", nombre: "B DOS", exp: "2", dx: "DX", esp: "CG", notes: [{ patient_id: "b1", pendientes: "nota B", lab_history: [{ fecha: "2026-10-08", labs: { hb: "12" } }], checklist: { atb: true } }] } };
  const sheet = [row("3-101", "1")].concat([]).concat([]); // 10+ filas para pasar la guarda
  for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i)));
  const { sb, calls } = makeSandbox({ cur, full, props: missingOld(["b1"]) });
  const retired = sb.syncPatients_("svc", sheet);
  const iArc = seq(calls, (c) => c.m === "POST" && c.u.startsWith("/rest/v1/archive"));
  const iDelN = seq(calls, (c) => c.m === "DELETE" && c.u.includes("/notes?patient_id=eq.b1"));
  const iDelP = seq(calls, (c) => c.m === "DELETE" && c.u.includes("/patients?id=eq.b1"));
  const arc = calls[iArc] && calls[iArc].body;
  check("T1 retiro: archive POST antes de los DELETE", iArc >= 0 && iDelN > iArc && iDelP > iDelN, JSON.stringify({ iArc, iDelN, iDelP }));
  check("T1b archive lleva paciente + nota en formato de la app (labHistory, _egreso) y archived_by sheet-sync",
    arc && arc.archived_by === "sheet-sync" && arc.patient_data.exp === "2" && arc.patient_data._supa_id === "b1"
    && arc.note_data.pendientes === "nota B" && Array.isArray(arc.note_data.labHistory) && arc.note_data.labHistory[0].labs.hb === "12"
    && arc.note_data.checklist.atb === true && /RETIRADO/.test(arc.note_data._egreso), JSON.stringify(arc));
  check("T1c el paciente que sigue (a1) no se toca; retired=1 y upsert al final", retired === 1 && !calls.some((c) => c.m === "DELETE" && c.u.includes("a1")) && calls[calls.length - 1].u.startsWith("/rest/v1/patients?on_conflict=cama"));
}

// ── 2) Si el archivo falla, NO se borra ──────────────────────────────────────────────────────────
{
  const cur = [{ id: "b1", cama: "3-102", exp: "2", updated_by: "sheet-sync" }];
  const full = { b1: { id: "b1", cama: "3-102", nombre: "B", exp: "2", notes: [] } };
  const sheet = []; for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i)));
  const { sb, calls } = makeSandbox({ cur, full, props: missingOld(["b1"]), handler: (m, u) => (m === "POST" && u.startsWith("/rest/v1/archive") ? { code: 500, body: "boom" } : null) });
  const retired = sb.syncPatients_("svc", sheet);
  check("T2 archive falla → sin DELETE, retired=0, upsert sigue", retired === 0 && !calls.some((c) => c.m === "DELETE") && calls.some((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")));
}
// ── 2b) Cama REASIGNADA cuyo archivo falla: el upsert NO toca esa cama (si no, la fila vieja se
//        reescribía con el exp nuevo y la nota del paciente anterior quedaba pegada al nuevo) ──────
{
  const cur = [{ id: "b1", cama: "3-102", exp: "2", updated_by: "sheet-sync" }];
  const full = { b1: { id: "b1", cama: "3-102", nombre: "B", exp: "2", notes: [] } };
  const sheet = [row("3-102", "9")]; for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i)));
  const { sb, calls } = makeSandbox({ cur, full, handler: (m, u) => (m === "POST" && u.startsWith("/rest/v1/archive") ? { code: 500, body: "boom" } : null) });
  sb.syncPatients_("svc", sheet);
  const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama"));
  const camas = up && Array.isArray(up.body) ? up.body.map((p) => p.cama) : [];
  check("T2b archivo fallido en cama reasignada: esa cama queda fuera del upsert y las demás entran",
    !!up && !camas.includes("3-102") && camas.length === 12 && !calls.some((c) => c.m === "DELETE"), JSON.stringify({ camas }));
}

// ── 3) Cambio de cama: PATCH de la misma fila, nunca DELETE ni archive ───────────────────────────
{
  const cur = [{ id: "d1", cama: "3-104", exp: "4", updated_by: "sheet-sync" }];
  const sheet = [row("3-107", "4")]; for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i)));
  const { sb, calls } = makeSandbox({ cur });
  sb.syncPatients_("svc", sheet);
  const patches = calls.filter((c) => c.m === "PATCH");
  check("T3 movido: un PATCH id=d1 con cama 3-107 + updated_by sheet-sync; sin DELETE ni archive",
    patches.length === 1 && patches[0].u.includes("id=eq.d1") && patches[0].body.cama === "3-107" && patches[0].body.updated_by === "sheet-sync"
    && !calls.some((c) => c.m === "DELETE" || c.u.startsWith("/rest/v1/archive")), JSON.stringify(patches));
  const iPatch = seq(calls, (c) => c.m === "PATCH"), iUp = seq(calls, (c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama"));
  check("T3b el PATCH ocurre antes del upsert (así el upsert por cama cae en la misma fila)", iPatch >= 0 && iUp > iPatch);
}

// ── 4) Intercambio A↔B: fase temporal para no chocar con UNIQUE(cama) ────────────────────────────
{
  const cur = [{ id: "a1", cama: "3-101", exp: "1", updated_by: "sheet-sync" }, { id: "b1", cama: "3-102", exp: "2", updated_by: "sheet-sync" }];
  const sheet = [row("3-102", "1"), row("3-101", "2")]; for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i)));
  const { sb, calls } = makeSandbox({ cur });
  sb.syncPatients_("svc", sheet);
  const patches = calls.filter((c) => c.m === "PATCH").map((c) => (c.u.match(/id=eq\.(\w+)/)[1]) + ":" + c.body.cama);
  const temps = patches.filter((p) => /#MV-/.test(p));
  const finals = patches.filter((p) => !/#MV-/.test(p));
  check("T4 swap: 2 PATCH temporales primero y luego los 2 finales; sin DELETE",
    temps.length === 2 && finals.length === 2 && patches.indexOf(temps[1]) < patches.indexOf(finals[0])
    && finals.includes("a1:3-102") && finals.includes("b1:3-101") && !calls.some((c) => c.m === "DELETE"), JSON.stringify(patches));
}

// ── 5) Reasignación (otra persona en la cama) + duplicado del mismo exp ──────────────────────────
{
  // 3-101 la ocupa ahora exp 9 (otra persona) → a1 se archiva como CAMA REASIGNADA.
  // exp 4 está dos veces en Supabase (3-104 y 3-105) y la hoja lo pone en 3-105 → 3-104 es duplicado → se retira, NO se mueve.
  const cur = [{ id: "a1", cama: "3-101", exp: "1", updated_by: "sheet-sync" }, { id: "d1", cama: "3-104", exp: "4", updated_by: "sheet-sync" }, { id: "d2", cama: "3-105", exp: "4", updated_by: "app" }];
  const full = { a1: { id: "a1", cama: "3-101", exp: "1", nombre: "A", notes: [] }, d1: { id: "d1", cama: "3-104", exp: "4", nombre: "D", notes: [] } };
  const sheet = [row("3-101", "9"), row("3-105", "4")]; for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i)));
  const { sb, calls } = makeSandbox({ cur, full, props: missingOld(["d1"]) });
  sb.syncPatients_("svc", sheet);
  const arcs = calls.filter((c) => c.m === "POST" && c.u.startsWith("/rest/v1/archive")).map((c) => c.body.patient_data.exp + "|" + c.body.note_data._egreso);
  check("T5 reasignación archiva a1 con etiqueta CAMA REASIGNADA; duplicado d1 se retira; d2 intacto; sin PATCH",
    arcs.some((a) => a.startsWith("1|CAMA REASIGNADA")) && calls.some((c) => c.m === "DELETE" && c.u.includes("id=eq.a1"))
    && calls.some((c) => c.m === "DELETE" && c.u.includes("id=eq.d1")) && !calls.some((c) => c.u.includes("d2") && (c.m === "DELETE" || c.m === "PATCH"))
    && !calls.some((c) => c.m === "PATCH"), JSON.stringify({ arcs, calls: calls.map((c) => c.m + " " + c.u) }));
}

// ── 6) Guardas: hoja <10 o >50% a borrar → solo upsert ───────────────────────────────────────────
{
  const cur = []; for (let i = 0; i < 20; i++) cur.push({ id: "x" + i, cama: "5-" + (10 + i), exp: String(500 + i), updated_by: "sheet-sync" });
  const sheetSmall = [row("3-101", "1")];
  const { sb: sb1, calls: c1 } = makeSandbox({ cur });
  sb1.syncPatients_("svc", sheetSmall);
  const sheetBig = []; for (let i = 0; i < 12; i++) sheetBig.push(row("6-" + (10 + i), String(600 + i)));
  const { sb: sb2, calls: c2 } = makeSandbox({ cur });
  sb2.syncPatients_("svc", sheetBig);
  check("T6 guardas: ni DELETE ni archive ni PATCH; solo upsert",
    !c1.some((c) => c.m !== "GET" && !c.u.startsWith("/rest/v1/patients?on_conflict=cama")) && !c2.some((c) => c.m !== "GET" && !c.u.startsWith("/rest/v1/patients?on_conflict=cama")));
}

// ── 7) sync_log con throttle de 6 h ──────────────────────────────────────────────────────────────
{
  const { sb, calls } = makeSandbox({});
  const q = [{ exp: "1", camas: "3-101, 3-102", nombres: "A | B", motivo: "exp_duplicado_nombres_distintos" }];
  const n1 = sb.logQuarantine_("svc", q);
  const n2 = sb.logQuarantine_("svc", q);
  const n3 = sb.logQuarantine_("svc", [{ exp: "2", camas: "3-103", nombres: "C", motivo: "cama_duplicada_en_hoja" }]);
  const posts = calls.filter((c) => c.m === "POST" && c.u.startsWith("/rest/v1/sync_log"));
  check("T7 sync_log: la misma cuarentena se inserta una vez; una distinta sí entra", n1 === 1 && n2 === 0 && n3 === 1 && posts.length === 2, JSON.stringify({ n1, n2, n3, posts: posts.length }));
}

// ── 8) Watchdog de labs ──────────────────────────────────────────────────────────────────────────
{
  const fresh = new Date(Date.now() - 5 * 36e5).toISOString();
  const { sb: s1, mails: m1 } = makeSandbox({ labs: [{ scraped_at: fresh }] });
  const r1 = s1.checkLabsFreshness();
  const stale = new Date(Date.now() - 40 * 36e5).toISOString();
  const { sb: s2, mails: m2, calls: c2 } = makeSandbox({ labs: [{ scraped_at: stale }], props: { ALERT_EMAIL: "jefe@hospital.mx" } });
  const r2 = s2.checkLabsFreshness();
  const r3 = s2.checkLabsFreshness();
  check("T8 labs frescos (5 h): ok, sin correo", r1.ok === true && m1.length === 0);
  check("T8b labs viejos (40 h): correo a ALERT_EMAIL con el enlace del workflow, registro en sync_log, segundo chequeo silenciado",
    r2.ok === false && r2.alerted === true && m2.length === 1 && m2[0].to === "jefe@hospital.mx" && /winlab-scraper\.yml/.test(m2[0].body)
    && c2.some((c) => c.u.startsWith("/rest/v1/sync_log") && /labs_stale/.test(JSON.stringify(c.body))) && r3.muted === true && m2.length === 1,
    JSON.stringify({ r2, r3, mails: m2.length }));
  const { sb: s3, mails: m3 } = makeSandbox({ labs: [] });
  const r4 = s3.checkLabsFreshness();
  check("T8c sin filas: alerta (nunca hubo scrape)", r4.ok === false && m3.length === 1);
}

// ── 9) Doc de indicaciones → indicaciones_doc (fila única), solo si el Doc cambió ────────────────
{
  const DOC = "💯 3-150\n\nINDICACIONES MÉDICAS DE PACIENTE UNO\nPACIENTE UNO 48 AÑOS | CAMA 3-150\n11/10/2026 8:00 am\nDIETA\nDIETA BLANDA\nMEDICAMENTOS\nPARACETAMOL 1 GR IV CADA 8 HORAS\n";
  const props = {};
  const mk = (updated) => {
    const st = { props, handler: (m, u) => (m === "POST" && u.startsWith("/rest/v1/indicaciones_doc") ? { code: 201, body: "" } : null) };
    const r = makeSandbox(st);
    r.sb.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k === "SUPABASE_KEY" ? "svc" : props[k] || null), setProperty: (k, v) => { props[k] = v; } }) };
    r.sb.DriveApp = { getFileById: () => ({ getLastUpdated: () => new Date(updated) }) };
    r.sb.DocumentApp = { openById: () => ({ getBody: () => ({ getText: () => DOC }) }) };
    r.sb.Utilities = { computeDigest: (a, s) => Array.from(Buffer.from(String(s))).slice(0, 16).map((b) => (b > 127 ? b - 256 : b)), DigestAlgorithm: { MD5: 1 }, Charset: { UTF_8: 1 }, formatDate: () => "" };
    return r;
  };
  const a = mk("2026-10-11T19:00:00Z");
  const r1 = a.sb.syncIndicaciones(false);
  const up = a.calls.find((c) => c.m === "POST" && c.u.startsWith("/rest/v1/indicaciones_doc?on_conflict=id"));
  check("T9 primera corrida: UPSERT de la fila id=1 con texto, hash y fecha del Doc; cuenta 1 bloque",
    r1.ok === true && r1.bloques === 1 && !!up && up.body.id === 1 && up.body.text === DOC && /^[0-9a-f]{32}$/.test(up.body.text_hash) && up.body.doc_updated === "2026-10-11T19:00:00.000Z",
    JSON.stringify({ r1, body: up && Object.keys(up.body) }));
  const b = mk("2026-10-11T19:00:00Z");
  const r2 = b.sb.syncIndicaciones(false);
  check("T9b mismo Doc (misma fecha de edición) → no vuelve a subir", r2.skipped === true && !b.calls.some((c) => c.u.startsWith("/rest/v1/indicaciones_doc")));
  const c = mk("2026-10-11T19:30:00Z");
  const r3 = c.sb.syncIndicaciones(false);
  check("T9c Doc editado después → vuelve a subir", r3.ok === true && !r3.skipped && c.calls.some((c2) => c2.u.startsWith("/rest/v1/indicaciones_doc")));
  const d = mk("2026-10-11T19:30:00Z");
  const r4 = d.sb.syncIndicaciones(true);
  check("T9d force=true sube aunque no haya cambios", r4.ok === true && !r4.skipped);
  // T9e (24 oct 2026): Doc con PESTAÑAS (una por día o por grupo de camas). getBody() solo trae la primera y las demás
  // camas no llegaban a la app; ahora se leen todas, también las subpestañas.
  const tab = (txt, hijas) => ({ asDocumentTab: () => ({ getBody: () => ({ getText: () => txt }) }), getChildTabs: () => hijas || [] });
  const DOC2 = "INDICACIONES MÉDICAS DE PACIENTE DOS\nPACIENTE DOS | CAMA 3-151\n", DOC3 = "INDICACIONES MÉDICAS DE PACIENTE TRES\nPACIENTE TRES | CAMA 3-152\n";
  const e = mk("2026-10-11T20:00:00Z");
  e.sb.DocumentApp = { openById: () => ({ getBody: () => ({ getText: () => DOC }), getTabs: () => [tab(DOC), tab(DOC2, [tab(DOC3)])] }) };
  const r5 = e.sb.syncIndicaciones(true);
  const up5 = e.calls.find((c2) => c2.m === "POST" && c2.u.startsWith("/rest/v1/indicaciones_doc"));
  check("T9e Doc con pestañas y subpestañas: sube el texto de TODAS (3 bloques, 3 camas), no solo la primera",
    r5.ok === true && r5.tabs === 3 && r5.bloques === 3 && up5 && /CAMA 3-150/.test(up5.body.text) && /CAMA 3-151/.test(up5.body.text) && /CAMA 3-152/.test(up5.body.text), JSON.stringify(r5));
}

// ── 10) Salas de otros servicios: se capta a NUESTRO paciente quirúrgico, no a los de ese servicio ─
{
  const H = ['CAMA', 'EXPEDIENTE', 'NOMBRE', 'EDAD', 'DIAGNOSTICO', 'ESPECIALIDAD', 'ADSCRITO', 'RESIDENTE', 'INGRESO', 'DIAS', 'ESTADO'];
  const pr = (cama, exp, esp) => [cama, exp, 'P ' + exp, '40', 'DX', esp, 'ADSC', 'RES', '14/10/2026', '1', 'ESTABLE'];
  const rows = [
    H,
    ['PISO'],
    pr('3-101', '26-0001', 'CG'),            // piso, nuestro
    pr('3-102', '26-0008', 'NCX'),           // piso, otro servicio quirúrgico que el piso sí lista
    ['GINECOLOGIA'],
    pr('2-092', '26-0002', 'CG'),            // embarazada de cirugía general en cama de gine → SE CAPTA
    pr('2-093', '26-0003', 'GO'),            // paciente de ginecología → NO
    pr('2-094', '26-0004', ''),              // sin especialidad en sala ajena → NO
    pr('2-095', '26-0009', 'CG/URO'),        // combinado con componente quirúrgico → SE CAPTA
    ['ONCOLOGIA'],
    pr('5-010', '26-0005', 'CG'),            // nuestro en onco → SE CAPTA
    pr('5-011', '26-0006', 'ONC'),           // oncología médica → NO
    ['ALTAS'],
    pr('3-109', '26-0007', 'CG'),            // alta, aunque sea CG → NO (sección administrativa)
  ];
  const { sb } = makeSandbox({});
  const parsed = sb.parseCenso_(rows);
  const byExp = {}; parsed.forEach((p) => { byExp[p.exp] = p; });
  const got = parsed.map((p) => p.exp + ':' + p.seccion + ':' + p.esp).sort();
  check('T10 gine/onco/hemato: se capta al paciente quirúrgico hospedado (CG en gine 2-092, CG/URO, CG en onco) con su sección; NO a los del servicio (GO, ONC, sin esp); ALTAS nunca entra aunque sea CG; el piso sigue igual (CG + NCX)',
    !!byExp['26-0001'] && !!byExp['26-0008']
    && !!byExp['26-0002'] && byExp['26-0002'].seccion === 'GINECOLOGIA' && byExp['26-0002'].cama === '2-092'
    && !byExp['26-0003'] && !byExp['26-0004'] && !!byExp['26-0009']
    && !!byExp['26-0005'] && byExp['26-0005'].seccion === 'ONCOLOGIA' && !byExp['26-0006']
    && !byExp['26-0007'] && parsed.length === 5, JSON.stringify(got));
  // helpers directos
  check('T10b isSurgicalService_: CG/CT/CV/CPR/NCX/URO/CG-URO sí; GO/GINE/ONC/HEM/vacío no',
    sb.isSurgicalService_('CG') && sb.isSurgicalService_('CT') && sb.isSurgicalService_('CV') && sb.isSurgicalService_('CPR')
    && sb.isSurgicalService_('NCX') && sb.isSurgicalService_('URO') && sb.isSurgicalService_('CG / URO')
    && !sb.isSurgicalService_('GO') && !sb.isSurgicalService_('GINE') && !sb.isSurgicalService_('ONC') && !sb.isSurgicalService_('HEM')
    && !sb.isSurgicalService_('CARD') && !sb.isSurgicalService_(''),
    JSON.stringify(['CG', 'GO', 'ONC', 'CARD', ''].map((e) => e + '=' + sb.isSurgicalService_(e))));
}

// ── 11) Cama cambiada desde la APP (cama_app_ts / cama_hoja_prev): la app gana hasta que la hoja cambie ─
{
  const TS = "2026-10-16T10:00:00Z";
  const fill = (sheet) => { for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i))); return sheet; };
  const upsertOf = (calls) => { const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")); return up && Array.isArray(up.body) ? up.body.map((p) => p.cama + ":" + p.exp) : null; };
  const patchesOf = (calls) => calls.filter((c) => c.m === "PATCH").map((c) => ({ id: c.u.match(/id=eq\.(\w+)/)[1], body: c.body }));
  const noDestroy = (calls) => !calls.some((c) => c.m === "DELETE" || c.u.startsWith("/rest/v1/archive"));
  // El residente movió a JUAN PEREZ LOPEZ (exp 7) de 3-101 a 3-105 desde la app; la hoja sigue diciendo 3-101.
  const p7 = (extra) => Object.assign({ id: "p7", cama: "3-105", exp: "7", nombre: "JUAN PEREZ LOPEZ", updated_by: "Dr. Residente", cama_app_ts: TS, cama_hoja_prev: null }, extra || {});

  // (1) primera divergencia → se anota cama_hoja_prev, la cama NO se toca, la fila 3-101 de exp 7 no va al upsert
  {
    const { sb, calls } = makeSandbox({ cur: [p7()], props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "7", { nombre: "JUAN PEREZ LOPEZ" })]));
    const ps = patchesOf(calls), up = upsertOf(calls);
    check("T11a app movió 3-101→3-105, hoja dice 3-101 (1ª vez): un solo PATCH {cama_hoja_prev:'3-101'} sin cama; sin DELETE/archive",
      ps.length === 1 && ps[0].id === "p7" && ps[0].body.cama === undefined && ps[0].body.cama_hoja_prev === "3-101" && Object.keys(ps[0].body).length === 1 && noDestroy(calls), JSON.stringify(ps));
    check("T11b el upsert NO lleva la fila 3-101 de exp 7 (evita el duplicado en la cama vieja) y sí las otras 12",
      !!up && !up.includes("3-101:7") && up.length === 12, JSON.stringify(up));
  }
  // (2) segunda corrida: prev='3-101' y la hoja sigue en 3-101 → nada se mueve, nada se parchea, sin duplicado
  {
    const { sb, calls, logs } = makeSandbox({ cur: [p7({ cama_hoja_prev: "3-101" })], props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "7", { nombre: "JUAN PEREZ LOPEZ" })]));
    const up = upsertOf(calls);
    check("T11c 2ª corrida (hoja sin cambios): sin PATCH, sin DELETE, la fila 3-101 sigue fuera del upsert y se loguea que la app gana",
      !calls.some((c) => c.m === "PATCH") && noDestroy(calls) && !!up && !up.includes("3-101:7") && up.length === 12
      && logs.some((l) => /fijada\(s\) desde la app/.test(l) && /3-101/.test(l)), JSON.stringify({ up, logs }));
  }
  // (3) la hoja alcanza a la app (3-105) → se limpian cama_app_ts/cama_hoja_prev; la cama no se toca; 3-105 entra al upsert
  {
    const { sb, calls } = makeSandbox({ cur: [p7({ cama_hoja_prev: "3-101" })], props: {} });
    sb.syncPatients_("svc", fill([row("3-105", "7", { nombre: "JUAN PEREZ LOPEZ" })]));
    const ps = patchesOf(calls), up = upsertOf(calls);
    check("T11d hoja ya dice 3-105: un PATCH que resuelve {cama_app_ts:null, cama_hoja_prev:'ok@<ts>'} sin mover; 3-105 va al upsert",
      ps.length === 1 && ps[0].id === "p7" && ps[0].body.cama === undefined && ps[0].body.cama_app_ts === null && ps[0].body.cama_hoja_prev === "ok@" + TS
      && noDestroy(calls) && !!up && up.includes("3-105:7") && up.length === 13, JSON.stringify({ ps, up }));
    // ya resuelto (ts null + marca) y la hoja sigue igual → ningún PATCH (no hay bucle de limpiezas cada 5 min)
    const { sb: sbR, calls: cR } = makeSandbox({ cur: [p7({ cama_app_ts: null, cama_hoja_prev: "ok@" + TS })], props: {} });
    sbR.syncPatients_("svc", fill([row("3-105", "7", { nombre: "JUAN PEREZ LOPEZ" })]));
    check("T11d2 resuelto y la hoja igual: sin PATCH en las corridas siguientes", !cR.some((c) => c.m === "PATCH"), JSON.stringify(cR.map((c) => c.m + " " + c.u)));
  }
  // (4) la hoja cambió a 3-120 (≠ prev 3-101) después del movimiento → manda la hoja: PATCH cama 3-120 + limpieza
  {
    const { sb, calls } = makeSandbox({ cur: [p7({ cama_hoja_prev: "3-101" })], props: {} });
    sb.syncPatients_("svc", fill([row("3-120", "7", { nombre: "JUAN PEREZ LOPEZ" })]));
    const ps = patchesOf(calls), up = upsertOf(calls);
    check("T11e hoja cambió a 3-120 ≠ prev: PATCH {cama:'3-120', cama_app_ts:null, cama_hoja_prev:'ok@<ts>', updated_by:'sheet-sync'}; 3-120 en el upsert; sin DELETE",
      ps.length === 1 && ps[0].id === "p7" && ps[0].body.cama === "3-120" && ps[0].body.cama_app_ts === null && ps[0].body.cama_hoja_prev === "ok@" + TS
      && ps[0].body.updated_by === "sheet-sync" && noDestroy(calls) && !!up && up.includes("3-120:7"), JSON.stringify({ ps, up }));
  }
  // (5) fila SIN cama_app_ts (movida por la hoja o por nadie) → comportamiento de siempre: la hoja manda
  {
    const { sb, calls } = makeSandbox({ cur: [p7({ cama_app_ts: null })], props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "7", { nombre: "JUAN PEREZ LOPEZ" })]));
    const ps = patchesOf(calls), up = upsertOf(calls);
    check("T11f sin cama_app_ts: PATCH de cama a 3-101 como siempre (sin columnas de control) y 3-101 en el upsert",
      ps.length === 1 && ps[0].id === "p7" && ps[0].body.cama === "3-101" && ps[0].body.cama_app_ts === undefined && !!up && up.includes("3-101:7"), JSON.stringify({ ps, up }));
  }
  // (6) en la cama vieja (3-101) la hoja ya puso a OTRA persona (exp 9) → esa fila sí va al upsert (reasignación normal)
  {
    // 6a: exp 7 ya aparece en 3-105 (coincide) → limpieza; 3-101:9 entra
    const { sb, calls } = makeSandbox({ cur: [p7({ cama_hoja_prev: "3-101" })], props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "9", { nombre: "MARIA RUIZ SOTO" }), row("3-105", "7", { nombre: "JUAN PEREZ LOPEZ" })]));
    const ps = patchesOf(calls), up = upsertOf(calls);
    check("T11g otra persona en la cama vieja + exp 7 ya en 3-105: la fila 3-101:9 SÍ va al upsert; p7 solo se limpia",
      !!up && up.includes("3-101:9") && up.includes("3-105:7") && ps.length === 1 && ps[0].body.cama_app_ts === null && ps[0].body.cama === undefined && noDestroy(calls), JSON.stringify({ ps, up }));
    // 6b: exp 7 ya no está en la hoja; 3-101 es de exp 9 → 3-101:9 entra; p7 (hecho en la app) no se retira ni se parchea
    const { sb: sb2, calls: c2 } = makeSandbox({ cur: [p7({ cama_hoja_prev: "3-101" })], props: {} });
    sb2.syncPatients_("svc", fill([row("3-101", "9", { nombre: "MARIA RUIZ SOTO" })]));
    const up2 = upsertOf(c2);
    check("T11h exp 7 fuera de la hoja y otra persona en 3-101: 3-101:9 al upsert; p7 sin PATCH ni DELETE en la 1ª corrida",
      !!up2 && up2.includes("3-101:9") && !c2.some((c) => c.m === "PATCH") && noDestroy(c2), JSON.stringify({ up2 }));
  }
  // (7) protección: la hoja pone a OTRO exp (8) en la cama que la app fijó (3-105) → esa fila NO se upsertea (pisaría a p7 y su
  //     nota quedaría bajo otro nombre) y la fila de exp 8 ni se mueve ahí (UNIQUE) ni se retira
  {
    const cur = [p7({ cama_hoja_prev: "3-101" }), { id: "p8", cama: "3-120", exp: "8", nombre: "PEDRO GOMEZ DIAZ", updated_by: "sheet-sync" }];
    const st = { cur, props: {} };
    const { sb, calls, logs } = makeSandbox(st);
    sb.syncPatients_("svc", fill([row("3-101", "7", { nombre: "JUAN PEREZ LOPEZ" }), row("3-105", "8", { nombre: "PEDRO GOMEZ DIAZ" })]));
    const up = upsertOf(calls);
    const since = JSON.parse(st.props.PL_MISSING_SINCE || "{}");
    check("T11i otro exp en la cama fijada: ni 3-101:7 ni 3-105:8 van al upsert; p8 no se mueve ni entra en gracia; sin DELETE; se loguea",
      !!up && !up.includes("3-101:7") && !up.includes("3-105:8") && up.length === 12 && !calls.some((c) => c.m === "PATCH" && c.u.includes("id=eq.p8"))
      && !since.p8 && noDestroy(calls) && logs.some((l) => /en espera/.test(l) && /3-120→3-105/.test(l)), JSON.stringify({ up, since, logs }));
  }
  // (8) duplicado viejo: antes de este arreglo el upsert ya había recreado a exp 7 en 3-101 (fila sheet-sync vacía) →
  //     p7 (app) se respeta y el duplicado p7b pasa a "fuera de la hoja": gracia y luego retiro normal
  {
    const dup = { id: "p7b", cama: "3-101", exp: "7", nombre: "JUAN PEREZ LOPEZ", updated_by: "sheet-sync" };
    const full = { p7b: { id: "p7b", cama: "3-101", exp: "7", nombre: "JUAN PEREZ LOPEZ", notes: [] } };
    const st = { cur: [p7({ cama_hoja_prev: "3-101" }), dup], full, props: {} };
    const { sb, calls } = makeSandbox(st);
    sb.syncPatients_("svc", fill([row("3-101", "7", { nombre: "JUAN PEREZ LOPEZ" })]));
    const since = JSON.parse(st.props.PL_MISSING_SINCE || "{}");
    check("T11j duplicado sheet-sync en la cama vieja: 1ª corrida entra en gracia (sin DELETE), p7 sin PATCH, 3-101 fuera del upsert",
      typeof since.p7b === "number" && noDestroy(calls) && !calls.some((c) => c.m === "PATCH") && !upsertOf(calls).includes("3-101:7"), JSON.stringify({ since, calls: calls.map((c) => c.m + " " + c.u) }));
    const st2 = { cur: [p7({ cama_hoja_prev: "3-101" }), dup], full, props: missingOld(["p7b"]) };
    const { sb: sb2, calls: c2 } = makeSandbox(st2);
    const r2 = sb2.syncPatients_("svc", fill([row("3-101", "7", { nombre: "JUAN PEREZ LOPEZ" })]));
    check("T11k ... y tras la gracia se archiva y borra SOLO p7b; p7 (la fila con la nota) intacta",
      r2 === 1 && c2.some((c) => c.m === "DELETE" && c.u.includes("id=eq.p7b")) && !c2.some((c) => c.u.includes("id=eq.p7&") || c.u.endsWith("id=eq.p7")) , JSON.stringify(c2.map((c) => c.m + " " + c.u)));
  }
}

// ── 12) Mismo expediente con NOMBRES distintos (error de captura): ya NO hay cuarentena, entran todos.
//        Caso real 17 oct 2026: 3-154 y 3-189 con el mismo exp → no entraba ninguno y el de la 3-189,
//        que ya estaba en la app, se retiraba a los 12 min. Las personas se distinguen por nombre.
{
  const fill = (sheet) => { for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i))); return sheet; };
  const upsertOf = (calls) => { const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")); return up && Array.isArray(up.body) ? up.body.map((p) => p.cama + ":" + p.exp + ":" + p.nombre) : null; };
  const noDestroy = (calls) => !calls.some((c) => c.m === "DELETE" || c.u.startsWith("/rest/v1/archive"));
  const A = "PEREZ RUIZ JUAN CARLOS", B = "LOPEZ SOTO MIGUEL ANGEL", C = "DIAZ MORA PEDRO";
  const { sb } = makeSandbox({});

  // dedup: dos personas con el mismo exp → las dos se quedan y queda un aviso
  const d1 = sb.dedupAndQuarantine_([{ cama: "3-154", exp: "X", nombre: A }, { cama: "3-189", exp: "X", nombre: B }]);
  check("T12a mismo exp, nombres distintos: se sincronizan LAS DOS y queda un aviso exp_repetido_sincronizado",
    d1.keep.length === 2 && d1.avisos.length === 1 && d1.avisos[0].motivo === "exp_repetido_sincronizado" && d1.avisos[0].camas === "3-154, 3-189", JSON.stringify(d1));
  // misma persona (nombres en otro orden) en dos camas → sigue siendo una sola (como antes)
  const d2 = sb.dedupAndQuarantine_([{ cama: "3-157", exp: "Y", nombre: "ANA LUISA PEREZ GOMEZ" }, { cama: "3-186", exp: "Y", nombre: "LUISA ANA PEREZ GOMEZ" }]);
  check("T12b misma persona en dos camas → una sola fila (sin cambio)", d2.keep.length === 1 && d2.keep[0].cama === "3-157" && d2.avisos[0].motivo === "dedup_misma_persona_multi_cama", JSON.stringify(d2));
  // mezcla: A en piso y en UCI + B con el mismo exp → A una vez (UCI gana) y B
  const d3 = sb.dedupAndQuarantine_([{ cama: "3-101", exp: "Z", nombre: A }, { cama: "UCI 2", exp: "Z", nombre: A }, { cama: "3-120", exp: "Z", nombre: B }]);
  check("T12c mezcla: A en 3-101 y UCI 2 + B → entran UCI 2 (A) y 3-120 (B)",
    d3.keep.length === 2 && d3.keep.some((p) => p.cama === "UCI 2") && d3.keep.some((p) => p.cama === "3-120") && d3.avisos.some((a) => a.motivo === "dedup_uci_gana_a_piso"), JSON.stringify(d3));

  // caso real: B estaba en la app en 3-189; la hoja agrega a A en 3-154 con el MISMO exp → nada se borra, entran los dos
  {
    const cur = [{ id: "b9", cama: "3-189", exp: "X", nombre: B, updated_by: "sheet-sync" }];
    const st = { cur, props: missingOld(["b9"]) };
    const { sb: s, calls } = makeSandbox(st);
    const r = s.syncPatients_("svc", fill([row("3-154", "X", { nombre: A }), row("3-189", "X", { nombre: B })]));
    const up = upsertOf(calls);
    check("T12d caso 3-154/3-189: sin archivo ni DELETE ni PATCH; el upsert lleva a 3-154 (A) y 3-189 (B); b9 sale del mapa de ausentes",
      r === 0 && noDestroy(calls) && !calls.some((c) => c.m === "PATCH") && !!up && up.includes("3-154:X:" + A) && up.includes("3-189:X:" + B)
      && !JSON.parse(st.props.PL_MISSING_SINCE || "{}").b9, JSON.stringify({ up, calls: calls.map((c) => c.m + " " + c.u) }));
  }
  // la persona correcta se mueve por NOMBRE: A estaba en 3-154; la hoja pone a B en 3-154 y a A en 3-170 (mismo exp)
  {
    const cur = [{ id: "a4", cama: "3-154", exp: "X", nombre: A, updated_by: "sheet-sync" }];
    const { sb: s, calls } = makeSandbox({ cur, props: {} });
    s.syncPatients_("svc", fill([row("3-154", "X", { nombre: B }), row("3-170", "X", { nombre: A })]));
    const ps = calls.filter((c) => c.m === "PATCH");
    const up = upsertOf(calls);
    check("T12e exp repetido: A se MUEVE a 3-170 (su nombre), no se queda en 3-154 con el nombre de B; B entra nuevo en 3-154; sin borrar",
      ps.length === 1 && ps[0].u.includes("id=eq.a4") && ps[0].body.cama === "3-170" && noDestroy(calls)
      && !!up && up.includes("3-154:X:" + B) && up.includes("3-170:X:" + A), JSON.stringify({ ps: ps.map((c) => c.u + " " + JSON.stringify(c.body)), up }));
    const iPatch = seq(calls, (c) => c.m === "PATCH"), iUp = seq(calls, (c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama"));
    check("T12e2 el PATCH de A ocurre antes del upsert (así 3-154 queda libre para B)", iPatch >= 0 && iUp > iPatch);
  }
  // A estaba en 3-154 y ya no está en la hoja; ahí ahora está B con el MISMO exp → A se archiva (su nota NO pasa a B)
  {
    const cur = [{ id: "a4", cama: "3-154", exp: "X", nombre: A, updated_by: "sheet-sync" }];
    const full = { a4: { id: "a4", cama: "3-154", exp: "X", nombre: A, notes: [{ patient_id: "a4", pendientes: "nota de A" }] } };
    const { sb: s, calls } = makeSandbox({ cur, full, props: {} });
    s.syncPatients_("svc", fill([row("3-154", "X", { nombre: B }), row("3-189", "X", { nombre: C })]));
    const arc = calls.find((c) => c.m === "POST" && c.u.startsWith("/rest/v1/archive"));
    const iDel = seq(calls, (c) => c.m === "DELETE" && c.u.includes("/patients?id=eq.a4")), iUp = seq(calls, (c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama"));
    check("T12f otra persona con el mismo exp en la cama: CAMA REASIGNADA (archivo con la nota de A + DELETE) ANTES del upsert de B",
      !!arc && arc.body.patient_data.nombre === A && /CAMA REASIGNADA/.test(arc.body.note_data._egreso) && iDel >= 0 && iUp > iDel
      && upsertOf(calls).includes("3-154:X:" + B), JSON.stringify(calls.map((c) => c.m + " " + c.u)));
  }
  // intercambio de camas entre dos personas con el mismo exp → dos movimientos por nombre (fase temporal), sin borrar
  {
    const cur = [{ id: "a4", cama: "3-154", exp: "X", nombre: A, updated_by: "sheet-sync" }, { id: "b9", cama: "3-189", exp: "X", nombre: B, updated_by: "sheet-sync" }];
    const { sb: s, calls } = makeSandbox({ cur, props: {} });
    s.syncPatients_("svc", fill([row("3-154", "X", { nombre: B }), row("3-189", "X", { nombre: A })]));
    const finals = calls.filter((c) => c.m === "PATCH" && !/#MV-/.test(c.body.cama)).map((c) => c.u.match(/id=eq\.(\w+)/)[1] + ":" + c.body.cama);
    check("T12g intercambio con exp repetido: a4→3-189 y b9→3-154 (por nombre), sin DELETE",
      finals.length === 2 && finals.includes("a4:3-189") && finals.includes("b9:3-154") && noDestroy(calls), JSON.stringify(finals));
  }
  // nombre que no coincide con ninguna de las filas del exp repetido → no se adivina a dónde moverlo
  {
    const cur = [{ id: "c1", cama: "3-110", exp: "X", nombre: C, updated_by: "sheet-sync" }];
    const st = { cur, props: {} };
    const { sb: s, calls } = makeSandbox(st);
    s.syncPatients_("svc", fill([row("3-154", "X", { nombre: A }), row("3-189", "X", { nombre: B })]));
    check("T12h exp repetido y ninguna fila es esa persona: no se mueve a la cama de otro; entra en gracia como ausente",
      !calls.some((c) => c.m === "PATCH") && noDestroy(calls) && typeof JSON.parse(st.props.PL_MISSING_SINCE || "{}").c1 === "number", JSON.stringify(calls.map((c) => c.m + " " + c.u)));
  }
  // exp único (lo normal): el cambio de cama sigue siendo por expediente aunque el nombre se haya corregido
  {
    const cur = [{ id: "d1", cama: "3-104", exp: "4", nombre: "GARCIA LOPZ JUAN", updated_by: "sheet-sync" }];
    const { sb: s, calls } = makeSandbox({ cur });
    s.syncPatients_("svc", fill([row("3-107", "4", { nombre: "GARCIA LOPEZ JUAN" })]));
    const ps = calls.filter((c) => c.m === "PATCH");
    check("T12i exp único: el movimiento sigue siendo por expediente (sin exigir el mismo nombre), como antes",
      ps.length === 1 && ps[0].u.includes("id=eq.d1") && ps[0].body.cama === "3-107", JSON.stringify(ps));
  }
  // cama fijada desde la app y la hoja pone ahí a OTRA persona con el MISMO exp → esa fila no pisa la cama fijada
  {
    const TS = "2026-10-16T10:00:00Z";
    const cur = [{ id: "p7", cama: "3-105", exp: "X", nombre: A, updated_by: "Dr. Residente", cama_app_ts: TS, cama_hoja_prev: "3-101" }];
    const { sb: s, calls } = makeSandbox({ cur, props: {} });
    s.syncPatients_("svc", fill([row("3-101", "X", { nombre: A }), row("3-105", "X", { nombre: B })]));
    const up = upsertOf(calls);
    check("T12j cama fijada desde la app con el mismo exp de otra persona: ni 3-101 (A, cama vieja) ni 3-105 (B) pisan la fila de A; sin borrar",
      !!up && !up.some((u) => u.startsWith("3-101:")) && !up.some((u) => u.startsWith("3-105:")) && noDestroy(calls) && !calls.some((c) => c.m === "PATCH" && c.body.cama), JSON.stringify({ up }));
  }
}

// ── 13) Revisión: el expediente sigue siendo ambiguo mientras Supabase tenga a las DOS personas, aunque la hoja
//        ya lo muestre una sola vez (alta de una, exp corregido, intercambio a medias) ─────────────────────────
{
  const fill = (sheet) => { for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i))); return sheet; };
  const upsertOf = (calls) => { const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")); return up && Array.isArray(up.body) ? up.body.map((p) => p.cama + ":" + p.exp + ":" + p.nombre) : []; };
  const A = "PEREZ RUIZ JUAN CARLOS", B = "LOPEZ SOTO MIGUEL ANGEL";
  const a4 = { id: "a4", cama: "3-154", exp: "X", nombre: A, updated_by: "sheet-sync" }, b9 = { id: "b9", cama: "3-189", exp: "X", nombre: B, updated_by: "sheet-sync" };
  const full = { a4: { ...a4, notes: [{ patient_id: "a4", pendientes: "nota de A" }] }, b9: { ...b9, notes: [{ patient_id: "b9", pendientes: "nota de B" }] } };
  const patches = (calls) => calls.filter((c) => c.m === "PATCH").map((c) => c.u.match(/id=eq\.(\w+)/)[1] + ":" + JSON.stringify(c.body));

  // (i) B se dio de alta y A pasó a la cama de B: la fila de B (con su nota) NO recibe el nombre de A
  {
    const { sb, calls } = makeSandbox({ cur: [a4, b9], full, props: {} });
    sb.syncPatients_("svc", fill([row("3-189", "X", { nombre: A })]));
    const arc = calls.filter((c) => c.u.startsWith("/rest/v1/archive")).map((c) => c.body.patient_data.nombre);
    const ps = patches(calls);
    check("T13a alta de B + A pasa a 3-189 (exp ya único en la hoja): b9 se archiva como cama reasignada y a4 se MUEVE a 3-189; nunca se le pone el nombre de A a b9",
      arc.includes(B) && !arc.includes(A) && ps.some((p) => p.startsWith("a4:") && p.includes('"cama":"3-189"')) && !ps.some((p) => p.startsWith("b9:"))
      && calls.some((c) => c.m === "DELETE" && c.u.includes("id=eq.b9")), JSON.stringify({ arc, ps, up: upsertOf(calls) }));
  }
  // (iii) a B le corrigen el exp a Z y A se mueve a 3-160, con b9 PRIMERO en la lista de Supabase
  {
    const { sb, calls } = makeSandbox({ cur: [b9, a4], full, props: {} });
    sb.syncPatients_("svc", fill([row("3-160", "X", { nombre: A }), row("3-189", "Z", { nombre: B })]));
    const ps = patches(calls);
    check("T13b exp de B corregido a Z + A a 3-160 (b9 primero): a4 se mueve a 3-160 por nombre; a b9 solo se le corrige el exp; nadie se archiva",
      ps.some((p) => p.startsWith("a4:") && p.includes('"cama":"3-160"')) && ps.some((p) => p.startsWith("b9:") && p.includes('"exp":"Z"')) && !ps.some((p) => p.startsWith("b9:") && p.includes('"cama"'))
      && !calls.some((c) => c.u.startsWith("/rest/v1/archive") || c.m === "DELETE"), JSON.stringify(ps));
  }
  // (iv) B ya no está en la hoja (gracia) y A pasa a una cama libre, b9 primero → b9 no se mueve a la cama de A
  {
    const st = { cur: [b9, a4], full, props: {} };
    const { sb, calls } = makeSandbox(st);
    sb.syncPatients_("svc", fill([row("3-170", "X", { nombre: A })]));
    const ps = patches(calls);
    check("T13c B fuera de la hoja + A a 3-170 (b9 primero): se mueve a4 (no b9); b9 queda en gracia",
      ps.length === 1 && ps[0].startsWith("a4:") && ps[0].includes('"cama":"3-170"') && typeof JSON.parse(st.props.PL_MISSING_SINCE || "{}").b9 === "number" && !calls.some((c) => c.m === "DELETE"), JSON.stringify(ps));
  }
  // (ii) intercambio a medias (dedupByCama dejó solo a A en 3-189): b9 no recibe el nombre de A
  {
    const { sb, calls } = makeSandbox({ cur: [a4, b9], full, props: {} });
    sb.syncPatients_("svc", fill([row("3-189", "X", { nombre: A })]));
    check("T13d intercambio a medias: el upsert de 3-189 (A) nunca cae sobre b9 sin archivarlo antes",
      !upsertOf(calls).includes("3-189:X:" + A) || seq(calls, (c) => c.m === "DELETE" && c.u.includes("id=eq.b9")) >= 0, JSON.stringify(upsertOf(calls)));
  }
  // S3: con exp ambiguo, un nombre CORREGIDO en la hoja (una letra / abreviatura) sigue siendo la misma persona
  {
    const a4b = { ...a4, nombre: "PERES RUIZ JUAN CARLOS" }, hd = { id: "h1", cama: "3-170", exp: "X", nombre: "HDZ MORA PEDRO", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [a4b, b9, hd], full, props: {} });
    sb.syncPatients_("svc", fill([row("3-154", "X", { nombre: A }), row("3-189", "X", { nombre: B }), row("3-170", "X", { nombre: "HERNANDEZ MORA PEDRO" })]));
    check("T13e exp ambiguo + nombre corregido en la hoja (PERES→PEREZ, HDZ→HERNANDEZ): misma persona, sin archivo ni fila nueva",
      !calls.some((c) => c.u.startsWith("/rest/v1/archive") || c.m === "DELETE") && !calls.some((c) => c.m === "PATCH"), JSON.stringify(calls.map((c) => c.m + " " + c.u)));
  }
  // ...pero si el nombre de la hoja es el de la OTRA persona, no se confunde
  {
    const { sb, calls } = makeSandbox({ cur: [a4, b9], full, props: {} });
    sb.syncPatients_("svc", fill([row("3-154", "X", { nombre: B }), row("3-189", "X", { nombre: A })]));
    const finals = calls.filter((c) => c.m === "PATCH" && c.body.cama && !/#MV-/.test(c.body.cama)).map((c) => c.u.match(/id=eq\.(\w+)/)[1] + ":" + c.body.cama);
    check("T13f intercambio completo con exp ambiguo: se mueven por nombre (a4→3-189, b9→3-154), sin archivar", finals.includes("a4:3-189") && finals.includes("b9:3-154") && !calls.some((c) => c.m === "DELETE"), JSON.stringify(finals));
  }
  // closeName_ / groupPeople_ directos
  {
    const { sb } = makeSandbox({});
    check("T13g closeName_: una letra (5+ letras) y abreviatura de apellido sí; nombres de pila parecidos (ANA/ADRIANA, JUAN/JULIAN, LUIS/LUISA, ROSA/ROSARIO), dos palabras distintas o distinto número de palabras no",
      sb.closeName_("PERES RUIZ JUAN", "PEREZ RUIZ JUAN") && sb.closeName_("HDZ MORA PEDRO", "HERNANDEZ MORA PEDRO") && sb.closeName_("HDEZ MORA PEDRO", "HERNANDEZ MORA PEDRO")
      && !sb.closeName_("PEREZ JUAN", "PEREZ RUIZ JUAN") && !sb.closeName_("PEREZ RUIZ JUAN", "LOPEZ SOTO MIGUEL") && !sb.closeName_("JUAN PEREZ", "MARIA PEREZ LOPEZ SOTO")
      && !sb.closeName_("HERNANDEZ ANA", "HERNANDEZ ADRIANA") && !sb.closeName_("PEREZ LOPEZ JUAN", "PEREZ LOPEZ JULIAN") && !sb.closeName_("SOTO LUIS", "SOTO LUISA")
      && !sb.closeName_("DIAZ ROSA", "DIAZ ROSARIO") && !sb.closeName_("PERES RUIS JUAN", "PEREZ RUIZ JUAN"));
    const g = sb.groupPeople_([{ nombre: "PEREZ RUIZ" }, { nombre: "PEREZ RUIZ JUAN CARLOS" }, { nombre: "PEREZ RUIZ MARIA ELENA" }]);
    const d = sb.dedupAndQuarantine_([{ cama: "3-101", exp: "X", nombre: "PEREZ RUIZ" }, { cama: "3-154", exp: "X", nombre: "PEREZ RUIZ JUAN CARLOS" }, { cama: "3-189", exp: "X", nombre: "PEREZ RUIZ MARIA ELENA" }]);
    check("T13h solo apellidos que encajan con dos personas: va aparte y no las junta; entran las 3 filas con aviso de exp repetido",
      g.length === 3 && d.keep.length === 3 && d.avisos.some((a) => a.motivo === "exp_repetido_sincronizado"), JSON.stringify({ g: g.length, keep: d.keep.map((p) => p.cama) }));
  }
}

// ── 14) Revisión: un movimiento que falla no deja que el upsert pise la fila que no se movió ─────────────────
{
  const fill = (sheet) => { for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i))); return sheet; };
  const cur = [{ id: "p1", cama: "3-101", exp: "1", nombre: "P 1", updated_by: "sheet-sync" }];
  const { sb, calls } = makeSandbox({ cur, props: {}, handler: (m, u) => (m === "PATCH" && u.includes("id=eq.p1") ? { code: 409, body: "duplicate key" } : null) });
  sb.syncPatients_("svc", fill([row("3-102", "1"), row("3-101", "3", { nombre: "R NUEVO" })]));
  const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama"));
  const camas = up && Array.isArray(up.body) ? up.body.map((p) => p.cama) : [];
  check("T14 PATCH de cama fallido: ni 3-101 (origen) ni 3-102 (destino) van al upsert esta corrida (la nota de p1 no recibe el nombre de R)",
    !!up && !camas.includes("3-101") && !camas.includes("3-102") && camas.length === 12, JSON.stringify(camas));
}

// ── 15) Segunda revisión: el "nombre casi igual" nunca le da la fila (y la nota) de alguien a otra persona ──────
{
  const fill = (sheet) => { for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i))); return sheet; };
  const upsertOf = (calls) => { const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")); return up && Array.isArray(up.body) ? up.body.map((p) => p.cama + ":" + p.nombre) : []; };
  const patches = (calls) => calls.filter((c) => c.m === "PATCH").map((c) => c.u.match(/id=eq\.(\w+)/)[1] + ":" + JSON.stringify(c.body));
  const MARIO = "LOPEZ GARCIA MARIO", MARIA = "LOPEZ GARCIA MARIA";
  // MARIO se mueve a 3-189 y en su cama entra MARIA (apellidos iguales, una letra en el nombre, exp copiado)
  for (const edades of [[40, 38], [40, 40]]) {
    const a4 = { id: "a4", cama: "3-154", exp: "X", nombre: MARIO, edad: String(edades[0]), updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [a4], props: {} });
    sb.syncPatients_("svc", fill([row("3-154", "X", { nombre: MARIA, edad: edades[1] }), row("3-189", "X", { nombre: MARIO, edad: edades[0] })]));
    const ps = patches(calls);
    check("T15a MARIO→3-189 y MARIA entra a 3-154 (edades " + edades.join("/") + "): a4 (MARIO, con su nota) se MUEVE a 3-189; MARIA entra nueva; nunca se renombra a4",
      ps.length === 1 && ps[0].startsWith("a4:") && ps[0].includes('"cama":"3-189"') && upsertOf(calls).includes("3-154:" + MARIA) && !calls.some((c) => c.m === "DELETE"), JSON.stringify({ ps, up: upsertOf(calls) }));
  }
  // MARIO ya no está; MARIA (otra edad) entra con su exp a una cama libre y una tercera persona también tiene X
  {
    const a4 = { id: "a4", cama: "3-154", exp: "X", nombre: MARIO, edad: "40", updated_by: "sheet-sync" }, t1 = { id: "t1", cama: "3-110", exp: "X", nombre: "DIAZ MORA PEDRO", edad: "60", updated_by: "sheet-sync" };
    const st = { cur: [a4, t1], props: {} };
    const { sb, calls } = makeSandbox(st);
    sb.syncPatients_("svc", fill([row("3-110", "X", { nombre: "DIAZ MORA PEDRO", edad: 60 }), row("3-170", "X", { nombre: MARIA, edad: 25 })]));
    check("T15b MARIO sale y MARIA (25 años) entra con su exp a 3-170: a4 NO se mueve a la cama de MARIA (queda en gracia); MARIA entra nueva",
      !patches(calls).some((p) => p.startsWith("a4:")) && typeof JSON.parse(st.props.PL_MISSING_SINCE || "{}").a4 === "number" && upsertOf(calls).includes("3-170:" + MARIA), JSON.stringify({ ps: patches(calls), up: upsertOf(calls) }));
  }
  // fila con solo apellidos + JUAN cambia de cama: se mueve JUAN (no se retira ni se recrea vacío)
  {
    const cur = [{ id: "s1", cama: "3-101", exp: "X", nombre: "PEREZ RUIZ", updated_by: "sheet-sync" }, { id: "j1", cama: "3-154", exp: "X", nombre: "PEREZ RUIZ JUAN CARLOS", updated_by: "sheet-sync" }, { id: "m1", cama: "3-189", exp: "X", nombre: "PEREZ RUIZ MARIA ELENA", updated_by: "sheet-sync" }];
    const { sb, calls } = makeSandbox({ cur, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "X", { nombre: "PEREZ RUIZ" }), row("3-160", "X", { nombre: "PEREZ RUIZ JUAN CARLOS" }), row("3-189", "X", { nombre: "PEREZ RUIZ MARIA ELENA" })]));
    const ps = patches(calls);
    check("T15c exp con una fila de solo apellidos: JUAN CARLOS pasa a 3-160 por PATCH (su nota viaja); s1 y m1 se quedan; nada se archiva",
      ps.length === 1 && ps[0].startsWith("j1:") && ps[0].includes('"cama":"3-160"') && !calls.some((c) => c.m === "DELETE" || c.u.startsWith("/rest/v1/archive")), JSON.stringify(ps));
  }
}

// ── 16) Caso real 18 oct: a la 3-189 le corrigen el exp y el viejo queda solo en la 3-154, de OTRA persona ──────
//        Antes: la fila de la 3-189 (con su nota) se movía a la 3-154 por expediente y recibía el otro nombre.
{
  const fill = (sheet) => { for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i))); return sheet; };
  const upsertOf = (calls) => { const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")); return up && Array.isArray(up.body) ? up.body.map((p) => p.cama + ":" + p.exp + ":" + p.nombre) : []; };
  const patches = (calls) => calls.filter((c) => c.m === "PATCH").map((c) => c.u.match(/id=eq\.(\w+)/)[1] + ":" + JSON.stringify(c.body));
  const A = "PEREZ RUIZ JUAN CARLOS", B = "LOPEZ SOTO MIGUEL ANGEL";
  {
    const b9 = { id: "b9", cama: "3-189", exp: "X", nombre: B, edad: "31", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [b9], props: {} });
    sb.syncPatients_("svc", fill([row("3-154", "X", { nombre: A, edad: 44 }), row("3-189", "Y", { nombre: B, edad: 31 })]));
    const ps = patches(calls), up = upsertOf(calls);
    check("T16a exp corregido en 3-189 y el viejo solo en 3-154 (otra persona): b9 se queda en 3-189 y solo se le corrige el exp; NUNCA se mueve a 3-154 ni recibe el otro nombre",
      ps.length === 1 && ps[0] === 'b9:{"exp":"Y","updated_by":"sheet-sync"}' && up.includes("3-154:X:" + A) && up.includes("3-189:Y:" + B)
      && !calls.some((c) => c.m === "DELETE" || c.u.startsWith("/rest/v1/archive")), JSON.stringify({ ps, up }));
  }
  // misma cama + mismo exp (único) pero OTRA persona (exp copiado a un ingreso nuevo): cama reasignada, no renombrar
  {
    const a1 = { id: "a1", cama: "3-101", exp: "X", nombre: A, edad: "44", updated_by: "sheet-sync" };
    const full = { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota de A" }] } };
    const { sb, calls } = makeSandbox({ cur: [a1], full, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "X", { nombre: B, edad: 31 })]));
    const arc = calls.find((c) => c.m === "POST" && c.u.startsWith("/rest/v1/archive"));
    const iDel = seq(calls, (c) => c.m === "DELETE" && c.u.includes("/patients?id=eq.a1")), iUp = seq(calls, (c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama"));
    check("T16b exp único copiado a otra persona en la misma cama: a1 (con su nota) se archiva como cama reasignada ANTES de insertar a la otra persona; no se renombra",
      !!arc && arc.body.patient_data.nombre === A && /CAMA REASIGNADA/.test(arc.body.note_data._egreso) && iDel >= 0 && iUp > iDel && upsertOf(calls).includes("3-101:X:" + B), JSON.stringify(calls.map((c) => c.m + " " + c.u)));
  }
  // flujo normal: nombre corregido en la hoja (abreviatura/una letra) con exp único → misma persona, sin archivar
  {
    const a1 = { id: "a1", cama: "3-101", exp: "X", nombre: "GARCIA LOPZ JUAN", edad: "50", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [a1], props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "X", { nombre: "GARCIA LOPEZ JUAN", edad: 50 })]));
    check("T16c exp único + nombre corregido (LOPZ→LOPEZ): sigue siendo la misma fila (sin archivo, sin PATCH)", !calls.some((c) => c.m === "DELETE" || c.m === "PATCH" || c.u.startsWith("/rest/v1/archive")));
    const { sb: sb2, calls: c2 } = makeSandbox({ cur: [{ ...a1, nombre: "JUAN GARCIA" }], props: {} });
    sb2.syncPatients_("svc", fill([row("3-107", "X", { nombre: "JUAN CARLOS GARCIA LOPEZ", edad: 50 })]));
    const ps = patches(c2);
    check("T16d exp único + cambio de cama con nombre más completo: se MUEVE por expediente como siempre", ps.length === 1 && ps[0].includes('"cama":"3-107"'), JSON.stringify(ps));
    const { sb: sb3, calls: c3 } = makeSandbox({ cur: [{ id: "a1", cama: "3-101", exp: "X", nombre: "", updated_by: "sheet-sync" }], props: {} });
    sb3.syncPatients_("svc", fill([row("3-107", "X", { nombre: B })]));
    check("T16e fila sin nombre en Supabase: se decide por expediente como antes", patches(c3).some((p) => p.includes('"cama":"3-107"')), JSON.stringify(patches(c3)));
  }
}

// ── 17) Revisión del #191: con exp único, una corrección NORMAL del nombre sigue siendo la misma fila (con su
//        nota); solo un nombre que prueba que es otra persona cuenta como cama reasignada o bloquea el movimiento.
{
  const fill = (sheet) => { for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i))); return sheet; };
  const upsertOf = (calls) => { const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")); return up && Array.isArray(up.body) ? up.body.map((p) => p.cama + ":" + p.exp + ":" + p.nombre) : []; };
  const patches = (calls) => calls.filter((c) => c.m === "PATCH").map((c) => c.u.match(/id=eq\.(\w+)/)[1] + ":" + JSON.stringify(c.body));
  const touched = (calls) => calls.some((c) => c.m === "DELETE" || c.u.startsWith("/rest/v1/archive"));
  // misma cama: [nombre en Supabase, edad, nombre en la hoja, edad]
  const fixes = [
    ["PEREZ DIAS JUAN", 40, "PEREZ DIAZ JUAN", 40], ["GOMEZ GRACIA LUIS", 40, "GOMEZ GARCIA LUIS", 40], ["GARCIA LOPEZ JUNA", 40, "GARCIA LOPEZ JUAN", 40],
    ["PERES RUIS JUAN", 40, "PEREZ RUIZ JUAN", 40], ["HERNADES RUIZ JUAN", 40, "HERNANDEZ RUIZ JUAN", 40],
    ["HDZ LOPEZ JUAN", 40, "HERNANDEZ LOPEZ JUAN CARLOS", 40], ["GARCIA LOPEZ J", 40, "GARCIA LOPEZ JUAN", 40],
    ["PEREZ DELACRUZ JUAN", 40, "PEREZ DE LA CRUZ JUAN", 40], ["DESCONOCIDO MASCULINO", "", "PEREZ LOPEZ JUAN", 40],
    ["PERES RUIZ JUAN", 45, "PEREZ RUIZ JUAN", 54]
  ];
  const kept = fixes.filter(([n1, e1, n2, e2]) => {
    const a1 = { id: "a1", cama: "3-101", exp: "X", nombre: n1, edad: String(e1), updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [a1], props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "X", { nombre: n2, edad: e2 })]));
    return !touched(calls) && !calls.some((c) => c.m === "PATCH") && upsertOf(calls).includes("3-101:X:" + n2);
  });
  check("T17a exp único, misma cama, nombre corregido (DIAS→DIAZ, GRACIA→GARCIA, JUNA→JUAN, dos letras, HDZ + 2º nombre, J→JUAN, DELACRUZ, DESCONOCIDO→nombre, edad corregida): misma fila, sin archivo",
    kept.length === fixes.length, JSON.stringify(fixes.filter((f) => !kept.includes(f)).map((f) => f[0] + "→" + f[2])));
  // cambio de cama + nombre corregido en la misma corrida → se MUEVE (la nota viaja)
  for (const [n1, n2, dest] of [["DIAS LOPEZ JUAN", "DIAZ LOPEZ JUAN", "3-162"], ["HDZ LOPEZ JUAN", "HERNANDEZ LOPEZ JUAN CARLOS", "UCI 3"]]) {
    const a1 = { id: "a1", cama: "3-150", exp: "X", nombre: n1, edad: "45", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [a1], props: {} });
    sb.syncPatients_("svc", fill([row(dest, "X", { nombre: n2, edad: 45 })]));
    const ps = patches(calls);
    check("T17b cambio de cama 3-150→" + dest + " + nombre corregido (" + n1 + "→" + n2 + "): PATCH de cama sobre a1, sin archivo",
      ps.length === 1 && ps[0].startsWith("a1:") && ps[0].includes('"cama":"' + dest + '"') && !touched(calls), JSON.stringify(ps));
  }
  // cama cambiada desde la app + nombre corregido en la app; la hoja sigue con la cama y la grafía viejas → pin
  {
    const a1 = { id: "a1", cama: "3-105", exp: "X", nombre: "DIAZ LOPEZ JUAN", edad: "45", updated_by: "residente", cama_app_ts: "2026-10-19T05:00:00Z", cama_hoja_prev: null };
    const { sb, calls } = makeSandbox({ cur: [a1], props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "X", { nombre: "DIAS LOPEZ JUAN", edad: 45 })]));
    const ps = patches(calls), up = upsertOf(calls);
    check("T17c Editar mueve a 3-105 y corrige DIAS→DIAZ; la hoja aún dice 3-101 con DIAS: se fija la cama (cama_hoja_prev=3-101), 3-101 no se duplica",
      ps.length === 1 && ps[0] === 'a1:{"cama_hoja_prev":"3-101"}' && !up.some((u) => u.startsWith("3-101:")) && !touched(calls), JSON.stringify({ ps, up }));
  }
  // el caso real con UN apellido en común y otra edad: nunca se mueve ni se renombra
  {
    const b9 = { id: "b9", cama: "3-189", exp: "X", nombre: "PEREZ SOTO MIGUEL", edad: "31", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [b9], props: {} });
    sb.syncPatients_("svc", fill([row("3-154", "X", { nombre: "PEREZ RUIZ JUAN CARLOS", edad: 44 }), row("3-189", "Y", { nombre: "PEREZ SOTO MIGUEL", edad: 31 })]));
    const ps = patches(calls);
    check("T17d exp corregido en 3-189 y el viejo en 3-154 con un apellido en común: b9 solo corrige su exp, no se mueve",
      ps.length === 1 && ps[0] === 'b9:{"exp":"Y","updated_by":"sheet-sync"}' && !touched(calls), JSON.stringify(ps));
  }
  // hermanos (mismos apellidos, otro nombre de pila, otra edad) con el exp copiado en la misma cama → cama reasignada
  {
    const a1 = { id: "a1", cama: "3-101", exp: "X", nombre: "PEREZ LOPEZ JUAN", edad: "31", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [a1], full: { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota de JUAN" }] } }, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "X", { nombre: "PEREZ LOPEZ MARIA", edad: 44 })]));
    const arc = calls.find((c) => c.m === "POST" && c.u.startsWith("/rest/v1/archive"));
    check("T17e mismos apellidos, otro nombre de pila y otra edad (exp copiado): a1 se archiva como cama reasignada, no se renombra",
      !!arc && arc.body.patient_data.nombre === "PEREZ LOPEZ JUAN" && /CAMA REASIGNADA/.test(arc.body.note_data._egreso), JSON.stringify(calls.map((c) => c.m + " " + c.u)));
  }
  // nombre parecido en la cama del exp, pero su nombre tal cual está en otra cama (con otro exp): ahí está su fila
  {
    const b9 = { id: "b9", cama: "3-189", exp: "X", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [b9], props: {} });
    sb.syncPatients_("svc", fill([row("3-154", "X", { nombre: "PEREZ LOPEZ MARIA", edad: 40 }), row("3-189", "Y", { nombre: "PEREZ LOPEZ JUAN", edad: 40 })]));
    const ps = patches(calls);
    check("T17f su nombre sigue en 3-189 con exp corregido: no se mueve a 3-154 aunque el nombre de ahí se parezca",
      ps.length === 1 && ps[0] === 'b9:{"exp":"Y","updated_by":"sheet-sync"}' && !touched(calls), JSON.stringify(ps));
  }
  // reglas directas
  {
    const { sb } = makeSandbox({});
    const P = (n, e) => ({ nombre: n, edad: e });
    check("T17g namesCompatible_: errores de dedo, abreviaturas, espacios y no identificados sí; un apellido en común o hermanos con otra edad no",
      sb.namesCompatible_(P("CRUS LOPEZ ANA", "40"), P("CRUZ LOPEZ ANA", 40)) && sb.namesCompatible_(P("GOMEZ MARIAJOSE", "40"), P("GOMEZ MARIA JOSE", 40))
      && sb.namesCompatible_(P("RN DE PEREZ", ""), P("GOMEZ PEREZ LUIS", 1)) && sb.namesCompatible_(P("HDZ LOPEZ FCO JAVIER", "40"), P("HERNANDEZ LOPEZ FRANCISCO JAVIER", 40))
      && !sb.namesCompatible_(P("PEREZ RUIZ JUAN CARLOS", "44"), P("PEREZ SOTO MIGUEL", 31)) && !sb.namesCompatible_(P("GARCIA ANA", "30"), P("LOPEZ ANA", 30))
      && !sb.namesCompatible_(P("PEREZ LOPEZ JUAN", "31"), P("PEREZ LOPEZ MARIA", 44)) && !sb.namesCompatible_(P("PEREZ", "40"), P("GOMEZ", 40)));
  }
}

// ── 18) Tercera revisión: la regla de exp único no depende de la edad ni de nombres de otras camas ───────────────
{
  const fill = (sheet) => { for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i), { nombre: "RELLENO " + "ABCDEFGHIJKL"[i] + " SOTO" })); return sheet; };
  const upsertOf = (calls) => { const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")); return up && Array.isArray(up.body) ? up.body.map((p) => p.cama + ":" + p.exp + ":" + p.nombre) : []; };
  const patches = (calls) => calls.filter((c) => c.m === "PATCH").map((c) => c.u.match(/id=eq\.(\w+)/)[1] + ":" + JSON.stringify(c.body));
  const touched = (calls) => calls.some((c) => c.m === "DELETE" || c.u.startsWith("/rest/v1/archive"));
  const sameBed = (n1, n2, extraSheet, e1, e2) => {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: n1, edad: String(e1 == null ? 40 : e1), updated_by: "sheet-sync" };
    const full = { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota de a1" }] } };
    const { sb, calls } = makeSandbox({ cur: [a1], full, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "77", { nombre: n2, edad: e2 == null ? 40 : e2 })].concat(extraSheet || [])));
    return calls;
  };
  // correcciones que la versión anterior archivaba
  const keep = [["PEREZ J", "PEREZ JUAN"], ["JUAN PEREZ", "J PEREZ"], ["J. PEREZ L.", "JUAN PEREZ LOPEZ"], ["DE LA CRUZ ANA", "DELACRUZ ANA MARIA"],
    ["DELACRUZ ANA", "DE LA CRUS ANA"], ["MONTESDEOCA ANA", "MONTES DE OCA ANA LUISA"], ["MARIA JOSE PEREZ", "MARIAJOSE PERES"], ["ALEJ PEREZ", "ALEJANDRO PEREZ"],
    ["BAEZ ANA", "VAES ANA"], ["FEMENINA", "PEREZ LOPEZ ANA"], ["NO IDENT.", "PEREZ ANA"], ["XX", "PEREZ JUAN"], ["SIN DATOS", "PEREZ JUAN"], ["DESCONOSIDO", "PEREZ JUAN"],
    ["N.N.", "PEREZ JUAN"], ["PEREZ LOPEZ J", "PEREZ LOPEZ JUAN", 40, 43]];
  const lost = keep.filter(([n1, n2, e1, e2]) => { const c = sameBed(n1, n2, [], e1, e2); return touched(c) || !upsertOf(c).includes("3-101:77:" + n2); });
  check("T18a exp único, misma cama: inicial J, partículas juntas/separadas, palabras pegadas, abreviatura ALEJ, mismo sonido (BAEZ/VAES), no identificados (FEMENINA, NO IDENT., XX, SIN DATOS, DESCONOSIDO, N.N.) y edad cambiada: misma fila, sin archivo",
    lost.length === 0, JSON.stringify(lost.map((f) => f[0] + "→" + f[1])));
  // un tocayo en otra cama (con otro exp) ya no hace que una corrección parezca otra persona
  const namesake = [["PEREZ JOSE", "PEREZ JOSUE", "PEREZ SOTO JOSE"], ["PEREZ DIAS", "PEREZ DIAZ", "PEREZ DIAS ROSA"], ["GARCIA ANA", "GARCIA ANNA", "GARCIA LOPEZ ANA"], ["LOPEZ MARIA", "LOPES MARIA ELENA", "LOPEZ RUIZ MARIA"]];
  const lost2 = namesake.filter(([n1, n2, other]) => touched(sameBed(n1, n2, [row("3-140", "55", { nombre: other, edad: 70 })])));
  check("T18b corrección con un tocayo en otra cama (PEREZ JOSE→JOSUE con PEREZ SOTO JOSE en 3-140, etc.): misma fila, sin archivo", lost2.length === 0, JSON.stringify(lost2.map((f) => f[0])));
  // cambio de cama + inicial completada
  {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: "PEREZ J", edad: "40", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [a1], props: {} });
    sb.syncPatients_("svc", fill([row("UCI 3", "77", { nombre: "PEREZ JUAN", edad: 40 })]));
    const ps = patches(calls);
    check("T18c cambio de cama + inicial completada (PEREZ J → PEREZ JUAN en UCI 3): PATCH de cama, la nota viaja", ps.length === 1 && ps[0].includes('"cama":"UCI 3"') && !touched(calls), JSON.stringify(ps));
  }
  // otra persona: exp copiado a un conocido → DESCONOCIDO, hermanos JUAN/JUANA y LUIS/LUISA con cualquier edad, dos nombres de pila iguales
  const other = [["HERNANDEZ LOPEZ MARIA ELENA", "DESCONOCIDO"], ["PEREZ LOPEZ JUAN", "PEREZ LOPEZ JUANA"], ["SOTO LUIS", "SOTO LUISA"], ["PEREZ LOPEZ MARIO", "PEREZ LOPEZ MARIA"],
    ["LOPEZ PEREZ MARIA GUADALUPE", "SANCHEZ RUIZ MARIA GUADALUPE"], ["TORRES NAVA JUAN CARLOS", "MENDEZ SOLIS JUAN CARLOS"], ["MARIA LOPEZ", "HIJO DE MARIA LOPEZ"]];
  const renamed = other.filter(([n1, n2]) => {
    const c = sameBed(n1, n2, [], 40, 40);   // misma edad a propósito: en la hoja suele quedarse la del ocupante anterior
    const arc = c.find((x) => x.m === "POST" && x.u.startsWith("/rest/v1/archive"));
    return !(arc && arc.body.patient_data.nombre === n1 && /CAMA REASIGNADA/.test(arc.body.note_data._egreso));
  });
  check("T18d exp copiado a OTRA persona en la misma cama, aun con la edad del ocupante anterior (DESCONOCIDO, JUANA, LUISA, MARIA, mismos nombres de pila y otros apellidos, HIJO DE…): cama reasignada, nunca se renombra la fila con su nota",
    renamed.length === 0, JSON.stringify(renamed.map((f) => f[0] + "→" + f[1])));
  // caso real con un DESCONOCIDO en la 3-189: no se mueve a la cama de la otra persona; solo se le corrige el exp
  {
    const b9 = { id: "b9", cama: "3-189", exp: "26-1500", nombre: "DESCONOCIDO", edad: "", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [b9], props: {} });
    sb.syncPatients_("svc", fill([row("3-154", "26-1500", { nombre: "TORRES NAVA RAUL", edad: 52 }), row("3-189", "26-1777", { nombre: "DESCONOCIDO" })]));
    const ps = patches(calls), up = upsertOf(calls);
    // La misma foto también es "lo identificaron, se fue a la 3-154 y en la 3-189 entró otro desconocido": sin fecha de
    // ingreso que lo aclare no se adivina (T19f): nada se mueve ni se archiva, las dos camas esperan y hay aviso.
    check("T18e exp corregido a un DESCONOCIDO en 3-189 y el viejo en 3-154 (otra persona con nombre): empate → b9 no se mueve ni se archiva; 3-154 y 3-189 esperan a que la hoja lo aclare",
      ps.length === 0 && !touched(calls) && !up.some((u) => u.startsWith("3-154:") || u.startsWith("3-189:")) && calls.some((c) => c.m === "POST" && c.u.startsWith("/rest/v1/sync_log") && JSON.stringify(c.body).includes("no_identificado_ambiguo")), JSON.stringify({ ps, up }));
    // ...pero un DESCONOCIDO que de verdad cambió de cama (su cama vieja quedó libre) sí se mueve por expediente
    const { sb: sb2, calls: c2 } = makeSandbox({ cur: [b9], props: {} });
    sb2.syncPatients_("svc", fill([row("3-154", "26-1500", { nombre: "DESCONOCIDO" })]));
    check("T18f DESCONOCIDO que cambia de cama (3-189 → 3-154): se mueve por expediente con su nota", patches(c2).some((p) => p.startsWith("b9:") && p.includes('"cama":"3-154"')) && !touched(c2), JSON.stringify(patches(c2)));
  }
  // turnover reescribiendo celdas: primero el exp (se corrige en la misma fila), luego el nombre de OTRA persona → cama reasignada
  {
    const a1 = { id: "a1", cama: "3-101", exp: "26-1111", nombre: "LOPEZ PEREZ MARIA GUADALUPE", edad: "67", updated_by: "sheet-sync" };
    const full = { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota de MARIA GUADALUPE" }] } };
    const { sb, calls } = makeSandbox({ cur: [{ ...a1, exp: "26-2222" }], full, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "26-2222", { nombre: "SANCHEZ RUIZ MARIA GUADALUPE", edad: 67 })]));
    const arc = calls.find((c) => c.m === "POST" && c.u.startsWith("/rest/v1/archive"));
    check("T18g cama que se reescribe celda por celda (exp ya corregido, luego el nombre de otra persona con la edad vieja): se archiva la anterior, no se renombra",
      !!arc && arc.body.patient_data.nombre === "LOPEZ PEREZ MARIA GUADALUPE" && upsertOf(calls).includes("3-101:26-2222:SANCHEZ RUIZ MARIA GUADALUPE"), JSON.stringify(calls.map((c) => c.m + " " + c.u)));
  }
}

// ── 19) Cuarta revisión: correcciones hechas en la app, apellidos con A/O, apodos, más no identificados, palabras de 3
//        letras, el empate del no identificado que se mueve y el caso real con nombres parecidos ────────────────────────
{
  const fill = (sheet) => { for (let i = 0; i < 12; i++) sheet.push(row("4-" + (10 + i), String(100 + i), { nombre: "RELLENO " + "ABCDEFGHIJKL"[i] + " SOTO" })); return sheet; };
  const upsertOf = (calls) => { const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")); return up && Array.isArray(up.body) ? up.body.map((p) => p.cama + ":" + p.exp + ":" + p.nombre) : []; };
  const patches = (calls) => calls.filter((c) => c.m === "PATCH").map((c) => c.u.match(/id=eq\.(\w+)/)[1] + ":" + JSON.stringify(c.body));
  const touched = (calls) => calls.some((c) => c.m === "DELETE" || c.u.startsWith("/rest/v1/archive"));
  const sameBed = (n1, n2, extra) => {
    const a1 = Object.assign({ id: "a1", cama: "3-101", exp: "77", nombre: n1, edad: "40", updated_by: "sheet-sync" }, extra || {});
    const { sb, calls } = makeSandbox({ cur: [a1], full: { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota de a1" }] } }, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "77", { nombre: n2, edad: 40 })]));
    return calls;
  };
  const moved = (n1, n2) => {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: n1, edad: "40", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [a1], props: {} });
    sb.syncPatients_("svc", fill([row("3-120", "77", { nombre: n2, edad: 40 })]));
    return patches(calls).some((p) => p.startsWith("a1:") && p.includes('"cama":"3-120"')) && !touched(calls);
  };
  // (a) fila escrita desde la APP (updated_by ≠ sheet-sync) con OTRO nombre en la hoja y el mismo exp: pudo ser que el
  //     residente identificó o corrigió el nombre y la hoja va atrasada, o que la hoja puso un ingreso nuevo encima con
  //     el exp copiado. No se adivina: ni Papelera (perdería la corrección) ni renombrar (la nota quedaría bajo otro
  //     nombre): la cama queda fuera del upsert, sin PATCH, y hay aviso nombre_app_vs_hoja en sync_log.
  const appHold = [["TORRES NAVA RAUL", "DESCONOCIDO MASCULINO"], ["PEREZ LOPEZ JUAN", "PEREZ LOPEZ JOSE"], ["PEREZ GOMEZ JUAN", "PEREZ LOPEZ JUAN"],
    ["PEREZ RUIZ JUAN CARLOS", "LOPEZ SOTO MIGUEL ANGEL"], ["PEREZ RUIZ JUAN CARLOS", "GOMEZ VEGA ANA LAURA"]];
  // La única escritura permitida mientras espera: la marca ok@hold (una vez) para que el retiro con gracia lo alcance.
  const MARK = 'a1:{"cama_hoja_prev":"ok@hold"}';
  const badHold = appHold.filter(([app, hoja]) => {
    const c = sameBed(app, hoja, { updated_by: "residente" }), up = upsertOf(c), ps = patches(c);
    const log = c.find((x) => x.m === "POST" && x.u.startsWith("/rest/v1/sync_log"));
    return touched(c) || ps.length !== 1 || ps[0] !== MARK || up.some((u) => u.startsWith("3-101:")) || up.length !== 12 || !log || !JSON.stringify(log.body).includes("nombre_app_vs_hoja");
  });
  check("T19a fila escrita desde la app con OTRO nombre en la hoja (identificación/corrección atrasada o ingreso nuevo con el exp copiado): ni Papelera ni renombrar; la cama espera fuera del upsert, hay aviso nombre_app_vs_hoja y solo se escribe la marca ok@hold", badHold.length === 0, JSON.stringify(badHold));
  {
    // ...y con la marca ya puesta no se vuelve a escribir nada; updated_by sigue siendo el del residente (la espera persiste)
    const c = sameBed("TORRES NAVA RAUL", "DESCONOCIDO MASCULINO", { updated_by: "residente", cama_hoja_prev: "ok@hold" });
    check("T19a-m con la marca ok@hold puesta, en espera no hay ningún PATCH más ni upsert de esa cama", patches(c).length === 0 && !touched(c) && !upsertOf(c).some((u) => u.startsWith("3-101:")), JSON.stringify(patches(c)));
  }
  // ...pero si el nombre de la hoja SÍ es compatible (la app solo cambió dx/estado, o la hoja completó el nombre), sigue igual
  const appSame = [["PEREZ RUIZ JUAN CARLOS", "PEREZ RUIZ JUAN CARLOS"], ["PEREZ LOPEZ JUAN", "PEREZ LOPEZ JUAN CARLOS"], ["DESCONOCIDO", "PEREZ LOPEZ JUAN"]];
  const badSame = appSame.filter(([app, hoja]) => { const c = sameBed(app, hoja, { updated_by: "residente" }); return touched(c) || patches(c).length || !upsertOf(c).includes("3-101:77:" + hoja); });
  check("T19a' fila escrita desde la app con nombre compatible en la hoja (solo cambió dx/estado, nombre completado, no identificado que la hoja identifica): sigue igual y se upsertea", badSame.length === 0, JSON.stringify(badSame));
  // ...y cuando la hoja ya cambió el exp de esa cama, es cama reasignada normal (se archiva con su nota, entra el nuevo)
  {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: "PEREZ RUIZ JUAN CARLOS", edad: "44", updated_by: "residente" };
    const { sb, calls } = makeSandbox({ cur: [a1], full: { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota de a1" }] } }, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "88", { nombre: "LOPEZ SOTO MIGUEL ANGEL", edad: 31 })]));
    const arc = calls.filter((c) => c.u.startsWith("/rest/v1/archive")).map((c) => c.body.patient_data.nombre);
    check("T19a'' fila escrita desde la app y la hoja ya puso OTRO exp y otro nombre en su cama: cama reasignada normal (se archiva con su nota y entra el nuevo)", arc.length === 1 && arc[0] === "PEREZ RUIZ JUAN CARLOS" && upsertOf(calls).includes("3-101:88:LOPEZ SOTO MIGUEL ANGEL"), JSON.stringify({ arc, up: upsertOf(calls).slice(0, 2) }));
  }
  // (h) la hoja MUEVE (cortar/pegar) al paciente que el residente identificó en la app, aún como no identificado:
  //     se mueve conservando su nombre (el PATCH no toca updated_by), la cama nueva no se upsertea y en la siguiente
  //     corrida espera ahí; cuando la hoja escribe el nombre, sigue igual. Si la hoja lo mueve con OTRO nombre, las dos
  //     camas esperan (ni se mueve, ni se archiva, ni entra el nuevo ocupante de la cama vieja sobre su fila).
  {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_hoja_prev: null };
    const full = { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota de JUAN" }] } };
    const { sb, calls } = makeSandbox({ cur: [a1], full, props: {} });
    sb.syncPatients_("svc", fill([row("3-105", "77", { nombre: "DESCONOCIDO", edad: 40 })]));
    const ps = patches(calls), up = upsertOf(calls);
    check("T19h la hoja mueve a 3-105 (aún DESCONOCIDO) al que la app identificó: se MUEVE con su nota conservando updated_by; 3-105 no se upsertea; sin archivo ni duplicado",
      ps.length === 1 && ps[0] === 'a1:{"cama":"3-105"}' && !touched(calls) && !up.some((u) => u.startsWith("3-105:")) && up.length === 12, JSON.stringify({ ps, up: up.filter((u) => /3-10/.test(u)) }));
    const a1m = { ...a1, cama: "3-105" };
    const { sb: sb2, calls: c2 } = makeSandbox({ cur: [a1m], full: { a1: { ...a1m, notes: [] } }, props: {} });
    sb2.syncPatients_("svc", fill([row("3-105", "77", { nombre: "DESCONOCIDO", edad: 40 })]));
    const log2 = c2.find((x) => x.m === "POST" && x.u.startsWith("/rest/v1/sync_log"));
    check("T19h' en la cama nueva sigue esperando (aviso nombre_app_vs_hoja, marca ok@hold, sin upsert de 3-105)", patches(c2).length === 1 && patches(c2)[0] === 'a1:{"cama_hoja_prev":"ok@hold"}' && !touched(c2) && !upsertOf(c2).some((u) => u.startsWith("3-105:")) && !!log2 && JSON.stringify(log2.body).includes("3-105"), JSON.stringify(patches(c2)));
    const { sb: sb3, calls: c3 } = makeSandbox({ cur: [{ ...a1m, cama_hoja_prev: "ok@hold" }], props: {} });
    sb3.syncPatients_("svc", fill([row("3-105", "77", { nombre: "PEREZ LOPEZ JUAN", edad: 40 })]));
    check("T19h'' la hoja escribe su nombre en 3-105: sigue igual y se upsertea", patches(c3).length === 0 && !touched(c3) && upsertOf(c3).includes("3-105:77:PEREZ LOPEZ JUAN"), JSON.stringify(upsertOf(c3).slice(0, 2)));
    // otro nombre en la cama nueva y un ingreso nuevo en la vieja: esperan las dos camas
    const { sb: sb4, calls: c4 } = makeSandbox({ cur: [a1], full, props: {} });
    sb4.syncPatients_("svc", fill([row("3-105", "77", { nombre: "LOPEZ SOTO MIGUEL ANGEL", edad: 31 }), row("3-101", "88", { nombre: "GOMEZ RUIZ ANA", edad: 60 })]));
    const up4 = upsertOf(c4), log4 = c4.find((x) => x.m === "POST" && x.u.startsWith("/rest/v1/sync_log"));
    check("T19h''' la hoja tiene su exp en 3-105 con OTRO nombre y a otra persona en 3-101: ni se mueve ni se archiva; 3-101 y 3-105 esperan fuera del upsert (la fila con su nota no recibe a nadie) y el aviso nombra las dos camas",
      patches(c4).length === 1 && patches(c4)[0] === 'a1:{"cama_hoja_prev":"ok@hold"}' && !touched(c4) && !up4.some((u) => u.startsWith("3-101:") || u.startsWith("3-105:")) && up4.length === 12 && !!log4 && JSON.stringify(log4.body).includes("3-101, 3-105"), JSON.stringify({ ps: patches(c4), up: up4.filter((u) => /3-10/.test(u)), log: log4 && log4.body }));
  }
  // (i) fila en espera que la hoja da de alta (la cama desaparece): con la marca ok@hold entra a la gracia y se retira
  {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_hoja_prev: "ok@hold" };
    const st = { cur: [a1], full: { a1: { ...a1, notes: [] } }, props: {} };
    const { sb, calls } = makeSandbox(st);
    sb.syncPatients_("svc", fill([]));
    const since = JSON.parse(st.props.PL_MISSING_SINCE || "{}");
    check("T19i fila en espera (marca ok@hold) cuya cama ya no está en la hoja: entra al periodo de gracia", !!since.a1 && !touched(calls), JSON.stringify(st.props));
    const { sb: sb2, calls: c2 } = makeSandbox({ cur: [a1], full: { a1: { ...a1, notes: [] } }, props: missingOld(["a1"]) });
    sb2.syncPatients_("svc", fill([]));
    const arc = c2.filter((c) => c.u.startsWith("/rest/v1/archive")).map((c) => c.body.patient_data.nombre);
    check("T19i' ...y tras la gracia se retira del censo (archivada con su nota)", arc.length === 1 && arc[0] === "PEREZ LOPEZ JUAN" && c2.some((c) => c.m === "DELETE" && c.u.includes("id=eq.a1")), JSON.stringify(arc));
  }
  // (j) exp corregido en la hoja en una fila que SIGUE como no identificado (el residente ya lo identificó en la app):
  //     espera en vez de archivarse; cuando la hoja escribe su nombre, corrección de exp sobre la misma fila
  {
    const a1 = { id: "a1", cama: "3-101", exp: "26-1500", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_hoja_prev: null };
    const full = { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota de JUAN" }] } };
    const { sb, calls } = makeSandbox({ cur: [a1], full, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "26-1050", { nombre: "DESCONOCIDO", edad: 40 })]));
    const log = calls.find((x) => x.m === "POST" && x.u.startsWith("/rest/v1/sync_log"));
    check("T19j exp corregido en la hoja con la fila aún DESCONOCIDO y la app ya con nombre: espera (sin archivo, solo la marca ok@hold, 3-101 fuera del upsert, aviso)", !touched(calls) && patches(calls).length === 1 && patches(calls)[0] === 'a1:{"cama_hoja_prev":"ok@hold"}' && !upsertOf(calls).some((u) => u.startsWith("3-101:")) && !!log && JSON.stringify(log.body).includes("nombre_app_vs_hoja"), JSON.stringify(patches(calls)));
    const { sb: sb2, calls: c2 } = makeSandbox({ cur: [{ ...a1, cama_hoja_prev: "ok@hold" }], full, props: {} });
    sb2.syncPatients_("svc", fill([row("3-101", "26-1050", { nombre: "PEREZ LOPEZ JUAN", edad: 40 })]));
    check("T19j' la hoja escribe su nombre: corrección de exp sobre la misma fila (la nota sigue), sin archivo", patches(c2).length === 1 && patches(c2)[0] === 'a1:{"exp":"26-1050","updated_by":"sheet-sync"}' && !touched(c2), JSON.stringify(patches(c2)));
    const { sb: sb3, calls: c3 } = makeSandbox({ cur: [{ ...a1, cama_hoja_prev: "ok@hold" }], full, props: {} });
    sb3.syncPatients_("svc", fill([row("3-101", "26-1050", { nombre: "GOMEZ RUIZ ANA", edad: 60 })]));
    const arc3 = c3.filter((c) => c.u.startsWith("/rest/v1/archive")).map((c) => c.body.patient_data.nombre);
    check("T19j'' la hoja escribe OTRO nombre con el exp nuevo: cama reasignada normal (se archiva con su nota, entra la nueva)", arc3.length === 1 && arc3[0] === "PEREZ LOPEZ JUAN" && upsertOf(c3).includes("3-101:26-1050:GOMEZ RUIZ ANA"), JSON.stringify(arc3));
  }
  // (l) fila escrita desde la app a la que la hoja le CORRIGIÓ el exp en su cama y el exp viejo quedó en otra cama (el
  //     caso real de la 3-189): manda la corrección de exp; ni se mueve ni espera, aunque en la otra cama haya un no identificado
  for (const other of ["TORRES NAVA RAUL", "DESCONOCIDO"]) {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_hoja_prev: null };
    const { sb, calls } = makeSandbox({ cur: [a1], full: { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota" }] } }, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "78", { nombre: "PEREZ LOPEZ JUAN", edad: 40 }), row("3-105", "77", { nombre: other, edad: 52 })]));
    const ps = patches(calls), up = upsertOf(calls);
    // (tras el PATCH del exp, el upsert de 3-101 cae sobre la misma fila a1 por cama: no es un duplicado)
    check("T19l (app) exp corregido en su cama y el viejo en 3-105 (" + other + "): solo PATCH del exp sobre a1 (sin mover ni esperar), la hoja de 3-101 cae sobre a1 y 3-105 entra como ingreso nuevo",
      ps.length === 1 && ps[0] === 'a1:{"exp":"78","updated_by":"sheet-sync"}' && !touched(calls) && up.includes("3-105:77:" + other) && up.includes("3-101:78:PEREZ LOPEZ JUAN"), JSON.stringify({ ps, up: up.filter((u) => /3-10/.test(u)) }));
  }
  // (m) appMove hacia una cama que en Supabase ocupa OTRO no identificado con otro exp (q), mientras la hoja ahí tiene
  //     el exp de r: dos filas reclaman la misma fila de la hoja. Decide la fecha de ingreso; sin ella, esperan.
  {
    const mk = (ingR, ingQ, ingS, extraSheet) => {
      const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_hoja_prev: null, ingreso: ingR };
      const q1 = { id: "q1", cama: "3-105", exp: "99", nombre: "DESCONOCIDO", edad: "", updated_by: "sheet-sync", ingreso: ingQ };
      const { sb, calls } = makeSandbox({ cur: [a1, q1], full: { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota de JUAN" }] }, q1: { ...q1, notes: [] } }, props: {} });
      sb.syncPatients_("svc", fill([row("3-105", "77", { nombre: "DESCONOCIDO", ingreso: ingS })].concat(extraSheet || [])));
      return { ps: patches(calls), up: upsertOf(calls), arc: calls.filter((c) => c.u.startsWith("/rest/v1/archive")).map((c) => c.body.patient_data.nombre + "@" + c.body.patient_data.cama), log: calls.find((x) => x.m === "POST" && x.u.startsWith("/rest/v1/sync_log")) };
    };
    const r1 = mk("2026-10-10", "2026-10-05", "2026-10-10");
    check("T19m la fecha de la fila de la hoja es la de r: q (3-105, otro exp) es cama reasignada (archivada) y r se mueve a 3-105 con su nombre y su nota", r1.arc.length === 1 && r1.arc[0] === "DESCONOCIDO@3-105" && r1.ps.length === 1 && r1.ps[0] === 'a1:{"cama":"3-105"}' && !r1.up.some((u) => u.startsWith("3-105:")), JSON.stringify(r1));
    const r2 = mk("2026-10-10", "2026-10-05", "2026-10-05");
    check("T19m' la fecha es la de q: q corrige su exp a 77 y r (ya no está en la hoja) entra a la gracia con la marca de censo, sin archivo", r2.arc.length === 0 && r2.ps.length === 2 && r2.ps.includes('q1:{"exp":"77","updated_by":"sheet-sync"}') && r2.ps.includes('a1:{"cama_hoja_prev":"ok@hold"}'), JSON.stringify(r2));
    const r2b = mk("2026-10-10", "2026-10-05", "2026-10-05", [row("3-101", "88", { nombre: "GOMEZ RUIZ ANA", edad: 60 })]);
    check("T19m'' la fecha es la de q y en la cama de r ya hay otra persona: q corrige su exp y r se archiva como cama reasignada (no se pisa su fila)", r2b.arc.length === 1 && r2b.arc[0] === "PEREZ LOPEZ JUAN@3-101" && r2b.ps.some((p) => p === 'q1:{"exp":"77","updated_by":"sheet-sync"}') && r2b.up.includes("3-101:88:GOMEZ RUIZ ANA"), JSON.stringify(r2b));
    const r3 = mk(null, null, null);
    check("T19m''' sin fecha que lo aclare: ni se mueve, ni se corrige el exp, ni se archiva; 3-105 espera fuera del upsert y hay aviso cama_en_disputa", r3.arc.length === 0 && r3.ps.length === 0 && !r3.up.some((u) => u.startsWith("3-105:")) && !!r3.log && JSON.stringify(r3.log.body).includes("cama_en_disputa"), JSON.stringify(r3));
  }
  // (n) fila movida desde la APP (cama_app_ts) a la que la hoja ya alcanzó en esa cama pero aún como no identificado: la
  //     espera no impide dar por resuelto el movimiento (marca ok@ts); así un movimiento posterior de la hoja no se toma
  //     como "primera divergencia" con la app ganando para siempre
  {
    const TS = "2026-10-18T10:00:00.000Z";
    const a1 = { id: "a1", cama: "3-120", exp: "77", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_app_ts: TS, cama_hoja_prev: null };
    const { sb, calls } = makeSandbox({ cur: [a1], props: {} });
    sb.syncPatients_("svc", fill([row("3-120", "77", { nombre: "DESCONOCIDO" })]));
    check("T19n en espera en la cama que fijó la app y la hoja ya la alcanzó: el movimiento de la app queda resuelto (cama_app_ts null, marca ok@ts) y la cama sigue fuera del upsert", patches(calls).length === 1 && patches(calls)[0] === 'a1:{"cama_app_ts":null,"cama_hoja_prev":"ok@' + TS + '"}' && !touched(calls) && !upsertOf(calls).some((u) => u.startsWith("3-120:")), JSON.stringify(patches(calls)));
    // ...y después la hoja lo mueve (aún DESCONOCIDO): se mueve con su nombre (appMove), no se fija la cama vieja
    const a1r = { ...a1, cama_app_ts: null, cama_hoja_prev: "ok@" + TS };
    const { sb: sb2, calls: c2 } = makeSandbox({ cur: [a1r], props: {} });
    sb2.syncPatients_("svc", fill([row("3-130", "77", { nombre: "DESCONOCIDO" })]));
    check("T19n' ...y si luego la hoja lo mueve a 3-130 aún como DESCONOCIDO: se mueve con su nombre (no queda fijado en 3-120)", patches(c2).length === 1 && patches(c2)[0] === 'a1:{"cama":"3-130"}' && !touched(c2), JSON.stringify(patches(c2)));
  }
  // (o) exp corregido con el exp nuevo repetido en otra cama (ambiguo): igual espera, no se archiva
  {
    const a1 = { id: "a1", cama: "3-101", exp: "26-1500", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_hoja_prev: null };
    const { sb, calls } = makeSandbox({ cur: [a1], full: { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota" }] } }, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "26-1050", { nombre: "DESCONOCIDO" }), row("3-110", "26-1050", { nombre: "DIAZ MORA PEDRO", edad: 50 })]));
    check("T19o exp corregido a un número que la hoja repite en otra cama, con la fila aún DESCONOCIDO: espera (sin archivo) y la otra cama entra normal", !touched(calls) && !upsertOf(calls).some((u) => u.startsWith("3-101:")) && upsertOf(calls).includes("3-110:26-1050:DIAZ MORA PEDRO"), JSON.stringify(upsertOf(calls).filter((u) => /3-1[01]/.test(u))));
  }
  // (p) dispositivo sin nombre de usuario (updated_by vacío): la fila también cuenta como escrita desde la app
  {
    const c = sameBed("TORRES NAVA RAUL", "DESCONOCIDO MASCULINO", { updated_by: "" });
    check("T19p updated_by vacío (dispositivo sin nombre) con otro nombre en la hoja: también espera, no se archiva", !touched(c) && !upsertOf(c).some((u) => u.startsWith("3-101:")), JSON.stringify(patches(c)));
  }
  // (q) exp corregido en su cama con el nombre compatible pero no igual (inicial, error de dedo, apodo) y el exp viejo
  //     en otra cama: a (d) no le basta y antes se archivaba con su nota; ahora espera hasta que la hoja escriba el nombre
  for (const sheetName of ["PEREZ LOPEZ J", "PERES LOPEZ JUAN", "PEREZ LOPEZ JUNA"]) {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_hoja_prev: null };
    const { sb, calls } = makeSandbox({ cur: [a1], full: { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota" }] } }, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "78", { nombre: sheetName, edad: 40 }), row("3-105", "77", { nombre: "DESCONOCIDO" })]));
    const up = upsertOf(calls), log = calls.find((x) => x.m === "POST" && x.u.startsWith("/rest/v1/sync_log"));
    check("T19q (app) exp corregido en su cama con nombre compatible pero no igual (" + sheetName + ") y el viejo en 3-105: ni archivo ni movimiento; espera con aviso", !touched(calls) && patches(calls).length === 1 && patches(calls)[0] === 'a1:{"cama_hoja_prev":"ok@hold"}' && !up.some((u) => u.startsWith("3-101:")) && !!log && JSON.stringify(log.body).includes("nombre_app_vs_hoja"), JSON.stringify({ ps: patches(calls), up: up.filter((u) => /3-10/.test(u)) }));
  }
  // (r) la hoja reescribe SU fila (exp nuevo, aún DESCONOCIDO) conservando su fecha de ingreso y su exp viejo aparece en
  //     otra cama con otro no identificado: la fecha dice que sigue en su cama → espera ahí, no se mueve
  {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_hoja_prev: null, ingreso: "2026-10-10" };
    const { sb, calls } = makeSandbox({ cur: [a1], full: { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota" }] } }, props: {} });
    sb.syncPatients_("svc", fill([row("3-101", "99", { nombre: "DESCONOCIDO", ingreso: "2026-10-10" }), row("3-105", "77", { nombre: "DESCONOCIDO", ingreso: "2026-10-18" })]));
    const up = upsertOf(calls);
    check("T19r su fecha sigue en su cama (fila reescrita con exp nuevo) y su exp viejo en 3-105 con otra fecha: no se mueve; 3-101 y 3-105 esperan", !touched(calls) && !patches(calls).some((p) => p.includes('"cama"')) && !up.some((u) => u.startsWith("3-101:") || u.startsWith("3-105:")), JSON.stringify({ ps: patches(calls), up: up.filter((u) => /3-10/.test(u)) }));
    const { sb: sb2, calls: c2 } = makeSandbox({ cur: [{ ...a1, cama_hoja_prev: "ok@hold" }], props: {} });
    sb2.syncPatients_("svc", fill([row("3-101", "99", { nombre: "PEREZ LOPEZ JUAN", ingreso: "2026-10-10" }), row("3-105", "77", { nombre: "TORRES NAVA RAUL", ingreso: "2026-10-18" })]));
    check("T19r' ...y cuando la hoja escribe los nombres: corrección de exp en su cama y 3-105 entra nuevo", patches(c2).some((p) => p === 'a1:{"exp":"99","updated_by":"sheet-sync"}') && !touched(c2) && upsertOf(c2).includes("3-105:77:TORRES NAVA RAUL"), JSON.stringify(patches(c2)));
  }
  // (s) en la disputa que gana q por fecha, r (ya fuera de la hoja) lleva la marca de censo para que la gracia termine
  {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_hoja_prev: null, ingreso: "2026-10-10" };
    const q1 = { id: "q1", cama: "3-105", exp: "99", nombre: "DESCONOCIDO", edad: "", updated_by: "sheet-sync", ingreso: "2026-10-05" };
    const { sb, calls } = makeSandbox({ cur: [a1, q1], props: {} });
    sb.syncPatients_("svc", fill([row("3-105", "77", { nombre: "DESCONOCIDO", ingreso: "2026-10-05" })]));
    check("T19s disputa que gana q por fecha: r entra a la gracia con la marca ok@hold", patches(calls).includes('a1:{"cama_hoja_prev":"ok@hold"}') && patches(calls).includes('q1:{"exp":"77","updated_by":"sheet-sync"}') && !touched(calls), JSON.stringify(patches(calls)));
    // corrida siguiente: q ya con exp 77 (ambiguo con r), r marcado, gracia vencida → r se retira
    const a1m = { ...a1, cama_hoja_prev: "ok@hold" }, q1f = { ...q1, exp: "77" };
    const { sb: sb2, calls: c2 } = makeSandbox({ cur: [a1m, q1f], full: { a1: { ...a1m, notes: [] }, q1: { ...q1f, notes: [] } }, props: missingOld(["a1"]) });
    sb2.syncPatients_("svc", fill([row("3-105", "77", { nombre: "DESCONOCIDO", ingreso: "2026-10-05" })]));
    const arc2 = c2.filter((c) => c.u.startsWith("/rest/v1/archive")).map((c) => c.body.patient_data.nombre);
    check("T19s' ...y tras la gracia r se retira (archivado con su nota) y q se queda", arc2.length === 1 && arc2[0] === "PEREZ LOPEZ JUAN" && c2.some((c) => c.m === "DELETE" && c.u.includes("id=eq.a1")), JSON.stringify(arc2));
  }
  // (t) appMove hacia una cama que otra fila escrita desde la app dejó en espera: no se intenta el PATCH (chocaría con
  //     UNIQUE en cada corrida y dejaba la cama de origen fuera del upsert sin aviso); esperan las dos con aviso
  {
    const a1 = { id: "a1", cama: "3-101", exp: "77", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "residente", cama_hoja_prev: null };
    const q1 = { id: "q1", cama: "3-105", exp: "99", nombre: "DIAZ MORA PEDRO", edad: "50", updated_by: "residente", cama_hoja_prev: null };
    const { sb, calls } = makeSandbox({ cur: [a1, q1], props: {} });
    sb.syncPatients_("svc", fill([row("3-105", "77", { nombre: "DESCONOCIDO" }), row("3-101", "88", { nombre: "GOMEZ RUIZ ANA", edad: 60 })]));
    const up = upsertOf(calls), logs = calls.filter((x) => x.m === "POST" && x.u.startsWith("/rest/v1/sync_log")).map((x) => JSON.stringify(x.body)).join(" ");
    check("T19t appMove hacia la cama que q (app) dejó en espera: sin PATCH de cama, sin archivo; 3-101 y 3-105 fuera del upsert y aviso cama_en_disputa que nombra 3-101", !patches(calls).some((p) => p.includes('"cama"')) && !touched(calls) && !up.some((u) => u.startsWith("3-101:") || u.startsWith("3-105:")) && logs.includes("cama_en_disputa") && logs.includes("3-101, 3-105"), JSON.stringify({ ps: patches(calls), up: up.filter((u) => /3-10/.test(u)), logs }));
  }
  // (k) no identificado que se movió en la hoja mientras su cama se reescribe para alguien CON nombre que conserva su
  //     fecha de ingreso: la fecha "rancia" no lo deja quieto (no puede ser corrección de exp con otro nombre) → EMPATE
  for (const ingDest of ["2026-10-12", null]) {
    const a1 = { id: "a1", cama: "3-150", exp: "26-1500", nombre: "DESCONOCIDO", edad: "", updated_by: "sheet-sync", ingreso: "2026-10-10" };
    const { sb, calls } = makeSandbox({ cur: [a1], full: { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota" }] } }, props: {} });
    sb.syncPatients_("svc", fill([row("3-150", "26-1777", { nombre: "GOMEZ RUIZ ANA", edad: 60, ingreso: "2026-10-10" }), row("3-160", "26-1500", { nombre: "TORRES NAVA RAUL", edad: 52, ingreso: ingDest })]));
    const up = upsertOf(calls), log = calls.find((x) => x.m === "POST" && x.u.startsWith("/rest/v1/sync_log"));
    check("T19k DESCONOCIDO con su exp en 3-160 (nombre, ingreso " + ingDest + ") y en 3-150 otra persona con nombre que conserva SU fecha: no se archiva; empate (3-150 y 3-160 esperan, aviso)",
      !touched(calls) && patches(calls).length === 0 && !up.some((u) => u.startsWith("3-150:") || u.startsWith("3-160:")) && !!log && JSON.stringify(log.body).includes("no_identificado_ambiguo"), JSON.stringify({ ps: patches(calls), up: up.filter((u) => /3-1[56]0/.test(u)) }));
  }
  // (b) apellidos con una A de más o de menos, o A/O: captura, no otra persona; los nombres de pila sí distinguen
  const surn = [["JUAN PEREZ GARCI", "JUAN PEREZ GARCIA"], ["MEDIN LUIS", "MEDINA LUIS"], ["OCHO ANA", "OCHOA ANA"], ["SOTA JUAN", "SOTO JUAN"], ["ZAMORO ANA", "ZAMORA ANA"], ["PEREZ LUN ANA", "PEREZ LUNA ANA"]];
  const lostSurn = surn.filter(([n1, n2]) => touched(sameBed(n1, n2)));
  check("T19b apellido con A de más/menos o A/O (GARCI/GARCIA, SOTA/SOTO, OCHO/OCHOA): misma fila; y se mueve con esa corrección", lostSurn.length === 0 && moved("JUAN PEREZ GARCI", "JUAN PEREZ GARCIA"), JSON.stringify(lostSurn));
  const sib = [["PEREZ LOPEZ JUAN", "PEREZ LOPEZ JUANA"], ["SOTO LUIS", "SOTO LUISA"], ["PEREZ LOPEZ MARIO", "PEREZ LOPEZ MARIA"], ["SOTO RUIZ PAULA", "SOTO RUIZ PAULO"], ["SOTO RUIZ JOSE", "SOTO RUIZ JOSEFA"],
    ["SOTO RUIZ EUGENIO", "SOTO RUIZ EUGENIA"], ["SOTO RUIZ GREGORIO", "SOTO RUIZ GREGORIA"], ["SOTO RUIZ NICOLAS", "SOTO RUIZ NICOLASA"], ["SOTO RUIZ PAULINA", "SOTO RUIZ PAULINO"], ["SOTO RUIZ GERARDO", "SOTO RUIZ GERARDA"],
    ["SOTO RUIZ IVAN", "SOTO RUIZ IVANA"], ["SOTO RUIZ FEDERICO", "SOTO RUIZ FEDERICA"]].filter(([n1, n2]) => !touched(sameBed(n1, n2)));
  check("T19b' JUAN/JUANA, LUIS/LUISA, MARIO/MARIA, PAULA/PAULO, JOSE/JOSEFA y los de 7+ letras (EUGENIO/EUGENIA, GREGORIO/GREGORIA, NICOLAS/NICOLASA…) siguen siendo otra persona (cama reasignada)", sib.length === 0, JSON.stringify(sib));
  // Un apellido largo con A/O al final SÍ se trata como otra persona (regla general de 7+ letras: antes era así en main)
  // pero los cortos (SOTA/SOTO, OCHO/OCHOA) y los nombres de pila de la lista no se confunden con captura.
  // (b'') palabras cortas de 3 letras que son nombres de pila distintos: otra persona (hermanos con los mismos apellidos)
  const sh3other = [["GARCIA LOPEZ LUZ", "GARCIA LOPEZ LUIS"], ["GARCIA LOPEZ LUZ", "GARCIA LOPEZ LIZ"], ["GARCIA LOPEZ EVA", "GARCIA LOPEZ IVA"], ["GARCIA LOPEZ IAN", "GARCIA LOPEZ IVAN"],
    ["GARCIA LOPEZ ELI", "GARCIA LOPEZ ELIA"], ["GARCIA LOPEZ NOE", "GARCIA LOPEZ NOEL"], ["GARCIA LOPEZ LIA", "GARCIA LOPEZ LILA"], ["GARCIA LOPEZ ANA", "GARCIA LOPEZ ADA"], ["GARCIA LOPEZ ANA", "GARCIA LOPEZ LANA"]].filter(([n1, n2]) => !touched(sameBed(n1, n2)));
  check("T19b'' LUZ/LUIS, LUZ/LIZ, EVA/IVA, IAN/IVAN, ELI/ELIA, NOE/NOEL, LIA/LILA, ANA/ADA, ANA/LANA: nombres de pila distintos → otra persona", sh3other.length === 0, JSON.stringify(sh3other));
  // (b''') una N suelta vale por el apellido que falta, pero las palabras reales sí tienen que encajar
  const nWild = [["PEREZ N JUAN", "PEREZ GOMEZ JUAN"], ["NAVA N JUAN", "NAVA LOPEZ JUAN"], ["JUAN N", "JUAN PEREZ LOPEZ"], ["N N", "PEREZ GOMEZ JUAN"]].filter(([n1, n2]) => touched(sameBed(n1, n2)));
  const nReal = [["PEREZ N JUAN", "GOMEZ RUIZ ANA"], ["NAVA N JUAN", "SOTO VEGA LUIS"], ["PEREZ X JUAN", "GOMEZ RUIZ ANA"]].filter(([n1, n2]) => !touched(sameBed(n1, n2)));
  check("T19b''' PEREZ N JUAN → PEREZ GOMEZ JUAN y JUAN N → JUAN PEREZ LOPEZ: misma fila; PEREZ N JUAN → GOMEZ RUIZ ANA: otra persona (la N no vuelve comodín al nombre)", nWild.length === 0 && nReal.length === 0, JSON.stringify({ nWild, nReal }));
  // (c) apodos
  const nick = [["LUPE PEREZ SOTO", "GUADALUPE PEREZ SOTO"], ["PACO LOPEZ RUIZ", "FRANCISCO LOPEZ RUIZ"], ["PEPE RUIZ MORA", "JOSE RUIZ MORA"], ["CHUY GARCIA VEGA", "JESUS GARCIA VEGA"]].filter(([n1, n2]) => touched(sameBed(n1, n2)));
  check("T19c apodo → nombre completo (LUPE, PACO, PEPE, CHUY): misma fila; y se mueve", nick.length === 0 && moved("LUPE PEREZ SOTO", "GUADALUPE PEREZ SOTO"), JSON.stringify(nick));
  // (d) más formas de no identificado
  const ph = [["S/N", "PEREZ JUAN"], ["SIN IDENTIFICAR", "PEREZ JUAN"], ["DECONOCIDO", "PEREZ JUAN"], ["NO IDENTIF.", "PEREZ JUAN"], ["JUAN N", "JUAN PEREZ LOPEZ"], ["N/I", "PEREZ ANA"], ["ANONIMO", "PEREZ ANA"], ["IGNORADO", "PEREZ ANA"]].filter(([n1, n2]) => touched(sameBed(n1, n2)));
  check("T19d no identificado escrito de otras formas (S/N, SIN IDENTIFICAR, DECONOCIDO, NO IDENTIF., JUAN N, N/I, ANONIMO): al identificarlo sigue su fila", ph.length === 0, JSON.stringify(ph));
  // (e) palabras de 3 letras con un error, si todo lo demás es igual
  const sh3 = [["GARCIA LOPEZ AMA", "GARCIA LOPEZ ANA"], ["PEREZ DIA JUAN", "PEREZ DIAZ JUAN"], ["PEREZ LOPEZ LUI", "PEREZ LOPEZ LUIS"]].filter(([n1, n2]) => touched(sameBed(n1, n2)));
  check("T19e palabra de 3 letras con un error (AMA/ANA, DIA/DIAZ, LUI/LUIS) y el resto igual: misma fila", sh3.length === 0, JSON.stringify(sh3));
  // (f) no identificado que se mueve mientras OTRO no identificado (otro exp) toma su cama: la foto admite dos lecturas
  const tie = (ingA1, ingOwn, ingDest) => {
    const a1 = { id: "a1", cama: "3-150", exp: "26-1500", nombre: "DESCONOCIDO", edad: "", updated_by: "sheet-sync", ingreso: ingA1 };
    const { sb, calls } = makeSandbox({ cur: [a1], props: {} });
    sb.syncPatients_("svc", fill([row("3-150", "26-1777", { nombre: "DESCONOCIDO", ingreso: ingOwn }), row("3-160", "26-1500", { nombre: "TORRES NAVA RAUL", edad: 52, ingreso: ingDest })]));
    return { ps: patches(calls), up: upsertOf(calls), touched: touched(calls), log: calls.find((c) => c.m === "POST" && c.u.startsWith("/rest/v1/sync_log")) };
  };
  const t0 = tie(null, null, null);
  check("T19f sin fecha de ingreso que lo aclare: EMPATE → ni se mueve, ni se le cambia el exp, ni se archiva; las dos camas quedan fuera del upsert y hay aviso en sync_log",
    t0.ps.length === 0 && !t0.touched && !t0.up.some((u) => u.startsWith("3-150:") || u.startsWith("3-160:")) && t0.up.length === 12 && !!t0.log && JSON.stringify(t0.log.body).includes("no_identificado_ambiguo"), JSON.stringify({ ps: t0.ps, up: t0.up.slice(0, 3), log: !!t0.log }));
  const t1 = tie("2026-10-10", "2026-10-18", "2026-10-10");
  check("T19f' su fecha de ingreso viajó a 3-160: se MUEVE con su nota (identificado y cambiado de cama) y 3-150 entra como ingreso nuevo", t1.ps.length === 1 && t1.ps[0].startsWith("a1:") && t1.ps[0].includes('"cama":"3-160"') && !t1.touched && t1.up.includes("3-150:26-1777:DESCONOCIDO"), JSON.stringify(t1.ps));
  const t2 = tie("2026-10-10", "2026-10-10", "2026-10-18");
  check("T19f'' su fecha de ingreso sigue en 3-150: le corrigieron el exp (se queda) y 3-160 entra nuevo", t2.ps.length === 1 && t2.ps[0] === 'a1:{"exp":"26-1777","updated_by":"sheet-sync"}' && !t2.touched && t2.up.includes("3-160:26-1500:TORRES NAVA RAUL"), JSON.stringify(t2.ps));
  // (f''') la fecha de ingreso de SU cama solo cuenta si el nombre de esa cama puede ser él: mientras se reescribe la fila
  //       para otra persona la hoja conserva la fecha anterior (como la edad) y con ella se le archivaba en vez de moverlo.
  for (const dest of [["PEREZ LOPEZ JUAN CARLOS", "2026-10-12"], ["PEREZ LOPEZ JUAN CARLOS", null], ["PEREZ LOPEZ J", "2026-10-12"], ["DIAZ LOPEZ JUAN", null]]) {
    const a1 = { id: "a1", cama: "3-189", exp: "X", nombre: dest[0] === "DIAZ LOPEZ JUAN" ? "DIAS LOPEZ JUAN" : "PEREZ LOPEZ JUAN", edad: "40", ingreso: "2026-10-10", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [a1], props: {} });
    sb.syncPatients_("svc", fill([row("3-154", "X", { nombre: dest[0], edad: 40, ingreso: dest[1] }), row("3-189", "Y", { nombre: "GOMEZ RUIZ ANA", edad: 60, ingreso: "2026-10-10" })]));
    const ps = patches(calls);
    check("T19f''' movido a 3-154 con el nombre completado (" + dest[0] + ", ingreso " + dest[1] + ") y en 3-189 otra persona cuya fila aún trae SU fecha de ingreso: se MUEVE con su nota, no se archiva", ps.length === 1 && ps[0].startsWith("a1:") && ps[0].includes('"cama":"3-154"') && !touched(calls), JSON.stringify(ps));
  }
  // (g) caso real con nombres PARECIDOS en la otra cama: su nombre exacto sigue en su cama → solo exp
  for (const other of ["PEREZ LOPEZ JUAN CARLOS", "FERNANDEZ LOPEZ JUAN", "PEREZ LOPEZ J"]) {
    const b9 = { id: "b9", cama: "3-189", exp: "X", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [b9], props: {} });
    sb.syncPatients_("svc", fill([row("3-154", "X", { nombre: other, edad: 40 }), row("3-189", "Y", { nombre: "PEREZ LOPEZ JUAN", edad: 40 })]));
    const ps = patches(calls);
    check("T19g exp corregido en 3-189 y el viejo en 3-154 con nombre parecido (" + other + "): b9 se queda y solo corrige su exp", ps.length === 1 && ps[0] === 'b9:{"exp":"Y","updated_by":"sheet-sync"}' && !touched(calls), JSON.stringify(ps));
  }
  // ...y al revés: su nombre exacto está en la cama destino y en su cama hay otro con otro exp → se mueve
  {
    const b9 = { id: "b9", cama: "3-189", exp: "X", nombre: "PEREZ LOPEZ JUAN", edad: "40", updated_by: "sheet-sync" };
    const { sb, calls } = makeSandbox({ cur: [b9], props: {} });
    sb.syncPatients_("svc", fill([row("3-154", "X", { nombre: "PEREZ LOPEZ JUAN", edad: 40 }), row("3-189", "Y", { nombre: "GOMEZ RUIZ ANA", edad: 60 })]));
    const ps = patches(calls);
    check("T19g' su nombre exacto está en 3-154 y en 3-189 ya hay otra persona: se MUEVE a 3-154", ps.length === 1 && ps[0].startsWith("b9:") && ps[0].includes('"cama":"3-154"') && !touched(calls), JSON.stringify(ps));
  }
}

// ── 20) Con la GUARDA puesta (hoja < 10 o > 50 % a borrar) el upsert no le pone a una fila vieja (con su nota)
//        el nombre de otra persona: camas reasignadas, cambios de cama y su destino quedan fuera hasta reconciliar ─
{
  const upsertCamas = (calls) => { const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama")); return up && Array.isArray(up.body) ? up.body.map((p) => p.cama) : []; };
  const onlyUpsert = (calls) => !calls.some((c) => c.m !== "GET" && !c.u.startsWith("/rest/v1/patients?on_conflict=cama") && !c.u.startsWith("/rest/v1/sync_log"));
  const guardLog = (calls) => calls.filter((c) => c.m === "POST" && c.u.startsWith("/rest/v1/sync_log")).flatMap((c) => c.body);
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  // Supabase: 26 pacientes en 5-10..5-35 (exp 500..525).
  const cur = range(0, 25).map((i) => ({ id: "x" + i, cama: "5-" + (10 + i), exp: String(500 + i), nombre: "P " + (500 + i), updated_by: "sheet-sync" }));
  const full = Object.fromEntries(cur.map((r) => [r.id, { ...r, notes: [{ patient_id: r.id, pendientes: "nota de " + r.id }] }]));
  // Hoja: 14 camas con gente nueva (5-10..5-23), intercambio 5-24↔5-25, 5-26 pasa a 7-50 (vacía en Supabase),
  // 5-27..5-30 igual, 3 ingresos en camas libres (6-10..6-12); 5-31..5-35 ya no están (gracia).
  const reasignadas = range(10, 23).map((n) => "5-" + n);
  const sheet = reasignadas.map((c, i) => row(c, String(900 + i)))
    .concat([row("5-24", "515"), row("5-25", "514"), row("7-50", "516")])
    .concat(range(27, 30).map((n) => row("5-" + n, String(490 + n))))
    .concat([row("6-10", "950"), row("6-11", "951"), row("6-12", "952")]);
  const retenidas = reasignadas.concat(["5-24", "5-25", "7-50"]);
  {
    const { sb, calls, logs } = makeSandbox({ cur, full, props: {} });
    const r = sb.syncPatients_("svc", sheet);
    const up = upsertCamas(calls);
    check("T20a recambio masivo (14 reasignadas de 26 → guarda >50 %): se loguea ABORTA y no hay DELETE/archive/PATCH",
      r === 0 && logs.some((l) => /ABORTA reconciliación, solo upsert/.test(l)) && onlyUpsert(calls), JSON.stringify(calls.map((c) => c.m + " " + c.u)));
    check("T20b guarda >50 %: ninguna cama REASIGNADA ni de un cambio de cama (origen 5-24/5-25, destino 7-50) va al upsert",
      retenidas.every((c) => !up.includes(c)), JSON.stringify(up));
    check("T20c guarda >50 %: las camas que no necesitan reconciliar (misma persona 5-27..5-30, ingresos en camas libres 6-10..6-12) SÍ entran",
      up.length === 7 && ["5-27", "5-28", "5-29", "5-30", "6-10", "6-11", "6-12"].every((c) => up.includes(c)), JSON.stringify(up));
    const sl = guardLog(calls);
    check("T20d guarda >50 %: aviso en sync_log (guarda_borrado_masivo) con las 17 camas retenidas y log con la lista",
      sl.length === 1 && sl[0].motivo === "guarda_borrado_masivo" && retenidas.every((c) => sl[0].camas.split(", ").includes(c)) && sl[0].camas.split(", ").length === 17
      && logs.some((l) => /retenida/.test(l) && /5-24/.test(l) && /7-50/.test(l)), JSON.stringify({ sl, logs }));
  }
  // Caso T16b (misma cama, mismo exp único, OTRA persona) en una hoja de 6 filas → guarda de hoja < 10
  {
    const A = "PEREZ RUIZ JUAN CARLOS", B = "LOPEZ SOTO MIGUEL ANGEL";
    const a1 = { id: "a1", cama: "3-101", exp: "X", nombre: A, edad: "44", updated_by: "sheet-sync" };
    const small = [row("3-101", "X", { nombre: B, edad: 31 })].concat(range(1, 5).map((i) => row("4-" + (10 + i), String(100 + i))));
    const { sb, calls, logs } = makeSandbox({ cur: [a1], full: { a1: { ...a1, notes: [{ patient_id: "a1", pendientes: "nota de A" }] } }, props: {} });
    sb.syncPatients_("svc", small);
    const up = calls.find((c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama"));
    const sl = guardLog(calls);
    check("T20e exp copiado a otra persona en hoja de 6 filas (guarda <10): la fila de A (con su nota) NO recibe el nombre de B; las 5 camas libres sí entran; aviso guarda_hoja_chica",
      !!up && !up.body.some((p) => p.cama === "3-101") && up.body.length === 5 && !up.body.some((p) => p.nombre === B) && onlyUpsert(calls)
      && sl.length === 1 && sl[0].motivo === "guarda_hoja_chica" && sl[0].camas === "3-101" && logs.some((l) => /solo 6 en la hoja/.test(l)), JSON.stringify({ up: up && up.body.map((p) => p.cama + ":" + p.nombre), sl }));
  }
  // Hoja < 10 con un cambio de cama hacia una cama LIBRE: el destino tampoco entra (crearía una copia vacía del paciente)
  {
    const d1 = { id: "d1", cama: "3-104", exp: "4", nombre: "P 4", updated_by: "sheet-sync" };
    const small = [row("3-107", "4")].concat(range(1, 4).map((i) => row("4-" + (10 + i), String(100 + i))));
    const { sb, calls } = makeSandbox({ cur: [d1], props: {} });
    sb.syncPatients_("svc", small);
    const up = upsertCamas(calls);
    check("T20f guarda <10 con cambio de cama 3-104→3-107 (libre): 3-107 fuera del upsert, sin PATCH; las otras 4 entran",
      !up.includes("3-107") && up.length === 4 && onlyUpsert(calls), JSON.stringify(up));
  }
  // Guarda sin camas retenidas (todo son camas libres o la misma persona): solo upsert, sin aviso en sync_log (T6 intacto)
  {
    const { sb, calls } = makeSandbox({ cur: [{ id: "k1", cama: "4-11", exp: "101", nombre: "P 101", updated_by: "sheet-sync" }], props: {} });
    sb.syncPatients_("svc", range(1, 5).map((i) => row("4-" + (10 + i), String(100 + i))));
    check("T20g guarda <10 sin nada que retener: las 5 camas al upsert y ningún POST a sync_log", upsertCamas(calls).length === 5 && guardLog(calls).length === 0);
  }
  // doSyncForce: salta UNA vez la guarda de >50 % (recambio masivo real) → archiva, mueve y luego upsert completo
  {
    const { sb, calls, logs } = makeSandbox({ cur, full, props: {} });
    const r = sb.syncPatients_("svc", sheet, { force: true });
    const arcs = calls.filter((c) => c.m === "POST" && c.u.startsWith("/rest/v1/archive")).map((c) => c.body.patient_data.cama + "|" + c.body.note_data._egreso);
    const finals = calls.filter((c) => c.m === "PATCH" && c.body.cama && !/#MV-/.test(c.body.cama)).map((c) => c.u.match(/id=eq\.(\w+)/)[1] + ":" + c.body.cama);
    const up = upsertCamas(calls);
    const iLastDel = calls.map((c) => c.m).lastIndexOf("DELETE"), iUp = seq(calls, (c) => c.u.startsWith("/rest/v1/patients?on_conflict=cama"));
    check("T20h force: las 14 reasignadas se archivan (CAMA REASIGNADA) ANTES del upsert; el intercambio y 5-26→7-50 se mueven por PATCH",
      r === 14 && arcs.length === 14 && reasignadas.every((c) => arcs.includes(c + "|CAMA REASIGNADA (hoja)")) && iUp > iLastDel
      && finals.includes("x14:5-25") && finals.includes("x15:5-24") && finals.includes("x16:7-50") && finals.length === 3, JSON.stringify({ r, arcs, finals }));
    check("T20i force: el upsert lleva las 24 camas de la hoja, ningún retiro en gracia se archiva y queda auditoría sync_forzado",
      up.length === 24 && !arcs.some((a) => /RETIRADO/.test(a)) && guardLog(calls).some((q) => q.motivo === "sync_forzado") && logs.some((l) => /doSyncForce/.test(l)), JSON.stringify({ up: up.length, sl: guardLog(calls) }));
    // force NO salta la guarda de hoja < 10 (eso huele a error de lectura, no a recambio)
    const { sb: sb2, calls: c2 } = makeSandbox({ cur, full, props: {} });
    sb2.syncPatients_("svc", sheet.slice(0, 6), { force: true });
    check("T20j force con hoja de 6 filas: sigue la guarda <10 (sin DELETE/archive/PATCH, camas reasignadas fuera)",
      onlyUpsert(c2) && upsertCamas(c2).length === 0, JSON.stringify(upsertCamas(c2)));
    // la entrada manual pasa force a doSync con el lock; las automáticas no
    const { sb: sb3 } = makeSandbox({});
    const seen = [];
    sb3.LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) };
    sb3.doSync = (o) => { seen.push(o); return {}; };
    sb3.doSyncForce(); sb3.doSyncScheduled();
    check("T20k doSyncForce llama doSync({force:true}); doSyncScheduled sin force", seen.length === 2 && seen[0] && seen[0].force === true && !(seen[1] && seen[1].force), JSON.stringify(seen));
  }
}

// ── 21) Selección de la pestaña: nunca leer a ciegas una portada u otro censo ──────────────────
{
  const header = [["CAMA", "EXPEDIENTE", "NOMBRE"], ["3-101", "26-10001", "PACIENTE DE PRUEBA"]];
  const sheet = (id, rows) => ({ getSheetId: () => id, getDataRange: () => ({ getValues: () => rows }) });
  const { sb, calls } = makeSandbox({});
  sb.SpreadsheetApp = { openById: () => ({ getSheets: () => [sheet(7, header), sheet(sb.CENSO_GID, header)] }) };
  check("T21 usa el gid configurado incluso con otros censos en el archivo", sb.readCensoRows_() === header);
  sb.SpreadsheetApp = { openById: () => ({ getSheets: () => [sheet(7, [["PORTADA"]]), sheet(8, header)] }) };
  check("T21b gid cambiado: encuentra censo aunque no sea la primera pestaña", sb.readCensoRows_() === header);
  sb.SpreadsheetApp = { openById: () => ({ getSheets: () => [sheet(7, header), sheet(8, header)] }) };
  let error = ""; try { sb.doSync(); } catch (e) { error = String(e); }
  check("T21c dos censos posibles: aborta sin escrituras", /encontradas: 2/.test(error) && !calls.length);
  sb.SpreadsheetApp = { openById: () => ({ getSheets: () => [sheet(7, [["PORTADA"]])] }) };
  error = ""; try { sb.doSync(); } catch (e) { error = String(e); }
  check("T21d sin pestaña censal: aborta sin escrituras", /encontradas: 0/.test(error) && !calls.length);
}

// ── 22) Reinstalación: Excel no bloquea el reloj ni elimina triggers de otros módulos ─────────
{
  const trigger = (handler) => ({ getHandlerFunction: () => handler });
  function installer(failAt) {
    const { sb } = makeSandbox({});
    const unrelated = trigger("registroScheduled"), old = trigger("doSyncScheduled");
    let active = [unrelated, old];
    sb.ScriptApp = {
      getProjectTriggers: () => active.slice(),
      deleteTrigger: (t) => { active = active.filter((q) => q !== t); },
      newTrigger: (handler) => {
        const builder = {
          timeBased: () => builder, everyMinutes: () => builder, everyHours: () => builder,
          forSpreadsheet: () => builder, onEdit: () => builder,
          create: () => {
            if (handler === failAt || handler === "onCensoEdit") throw new Error("Trigger rechazado");
            const t = trigger(handler); active.push(t); return t;
          }
        };
        return builder;
      }
    };
    sb.syncIndicaciones = () => {};
    return { sb, unrelated, old, active: () => active };
  }
  {
    const env = installer(); env.sb.createTriggers();
    const active = env.active();
    check("T22 Excel sin onEdit: tres relojes instalados; conserva registroScheduled", active.length === 4 && active.includes(env.unrelated) && !active.includes(env.old) && ["doSyncScheduled", "checkLabsFreshness", "syncIndicacionesScheduled"].every((h) => active.some((t) => t.getHandlerFunction() === h)));
    env.sb.createTriggers();
    check("T22b reinstalar no duplica triggers y conserva módulos ajenos", env.active().length === 4 && env.active().includes(env.unrelated));
  }
  {
    const env = installer("checkLabsFreshness");
    let error = ""; try { env.sb.createTriggers(); } catch (e) { error = String(e); }
    check("T22c falla reloj obligatorio: elimina solo nuevos y conserva todos los anteriores", /se conservaron los anteriores/.test(error) && env.active().length === 2 && env.active().includes(env.old) && env.active().includes(env.unrelated));
  }
}

// ── 23) No anunciar éxito si Supabase rechazó la lectura de identidad ─────────────────────────
{
  const { sb, calls, logs } = makeSandbox({ handler: (m, u) => m === "GET" && u.startsWith("/rest/v1/patients?") ? { code: 403, body: "Forbidden" } : null });
  sb.readCensoRows_ = () => [];
  sb.parseCenso_ = () => [row("3-101", "26-10001")];
  let error = ""; try { sb.doSync(); } catch (e) { error = String(e); }
  check("T23 GET 403: ejecución fallida visible, sin Sync OK y sin escrituras", /GET patients HTTP 403/.test(error) && calls.every((c) => c.m === "GET") && !logs.some((s) => /Sync OK/.test(s)), error);
}

// ── 24) Un censo idéntico no genera escrituras ni oculta cambios hechos desde la app ────────
{
  const original = row('3-101', '26-10001', { edad: '45', dx: 'DX', esp: 'CG', adscrito: 'A', residente: 'R', ingreso: '2026-10-20', dias: 4, estado: 'ESTABLE', seccion: 'PISO', updated_by: 'sheet-sync' });
  const { sb, calls } = makeSandbox({ cur: [Object.assign({ id: 'a1' }, original)] });
  sb.syncPatients_('svc', [Object.assign({}, original)]);
  check('T24 censo idéntico: cero POST de patients y una fila sin cambios', !calls.some(c => c.m === 'POST' && c.u.startsWith('/rest/v1/patients')) && sb._censoWriteStats_.unchanged === 1);
  calls.length = 0;
  sb.syncPatients_('svc', [Object.assign({}, original, { dx: 'DX CORREGIDO' })]);
  check('T24b corrección de captura: se envía solo la fila modificada', calls.some(c => c.m === 'POST' && c.body.length === 1 && c.body[0].dx === 'DX CORREGIDO'));
  calls.length = 0;
  sb.syncPatients_('svc', [Object.assign({}, original, { residente: '' })]);
  check('T24c vaciar una celda también es un cambio', calls.some(c => c.m === 'POST' && c.body[0].residente === ''));
  const env = makeSandbox({ cur: [Object.assign({ id: 'a1' }, original, { updated_by: 'residente' })] });
  env.sb.syncPatients_('svc', [Object.assign({}, original)]);
  check('T24d la propiedad censal sheet-sync se conserva aunque solo cambie updated_by', env.calls.some(c => c.m === 'POST' && c.body[0].updated_by === 'sheet-sync'));
  const fresh = makeSandbox({ cur: [] });
  fresh.sb.syncPatients_('svc', [Object.assign({}, original)]);
  check('T24e un ingreso nuevo nunca se omite por comparación', fresh.calls.some(c => c.m === 'POST' && c.body[0].exp === original.exp));
}

// ── 25) Una fecha imposible no bloquea el lote ni hereda la fecha de otra persona ──────────
{
  const { sb } = makeSandbox({});
  check('T25 calendario: rechaza día/mes inexistentes y año cero', ['31/02/2026', '29/02/2025', '31/04/26', '2026-13-01', '2026-00-10', '2026-01-00', '0000-01-01'].every(x => sb.toISODate_(x) === ''));
  check('T25b calendario: acepta bisiestos y años cortos', sb.toISODate_('29/02/2024') === '2024-02-29' && sb.toISODate_('24/10/26') === '2026-10-24' && sb.toISODate_('2000-02-29') === '2000-02-29' && sb.toISODate_('1900-02-29') === '');
  const header = ['CAMA', 'EXPEDIENTE', 'NOMBRE', 'INGRESO', 'ESPECIALIDAD'];
  const parsed = sb.parseCenso_([header, ['3-101', '26-10001', 'ANA LOPEZ', '31/02/2026', 'CG']]);
  const input = sb.toPatientRow_(parsed[0]);
  check('T25c fecha inválida queda marcada internamente y no se envía a Postgres', input.ingreso === null && input._invalidIngreso && !JSON.stringify(input).includes('_invalidIngreso'));
  const old = Object.assign({ id: 'a1' }, input, { ingreso: '2026-10-20' });
  const env = makeSandbox({ cur: [old] });
  env.sb.syncPatients_('svc', [input]);
  check('T25d paciente existente: conserva ingreso válido sin reescribir si nada más cambió', input.ingreso === '2026-10-20' && !env.calls.some(c => c.m === 'POST' && c.u.startsWith('/rest/v1/patients')));
  const newInput = sb.toPatientRow_(parsed[0]);
  const fresh = makeSandbox({ cur: [] });
  fresh.sb.syncPatients_('svc', [newInput]);
  check('T25e nuevo paciente: sincroniza con ingreso null, sin columnas internas', fresh.calls.some(c => c.m === 'POST' && c.body[0].ingreso === null && !('_invalidIngreso' in c.body[0])));
  const cleared = sb.toPatientRow_(sb.parseCenso_([header, ['3-101', '26-10001', 'ANA LOPEZ', '', 'CG']])[0]);
  const blank = makeSandbox({ cur: [old] });
  blank.sb.syncPatients_('svc', [cleared]);
  check('T25f celda vaciada voluntariamente se envía como null', blank.calls.some(c => c.m === 'POST' && c.body[0].ingreso === null));
  const fillers = Array.from({length:12}, (_,i)=>row('4-'+(101+i), String(20000+i)));
  const moved = sb.toPatientRow_(parsed[0]); moved.cama = '3-120';
  const moveEnv = makeSandbox({cur:[old]});
  moveEnv.sb.syncPatients_('svc', [moved].concat(fillers));
  check('T25g cambio de cama conserva ingreso del mismo id, aunque la celda sea inválida', moveEnv.calls.some(c=>c.m==='PATCH'&&c.body.cama==='3-120') && moveEnv.calls.some(c=>c.m==='POST'&&c.u.startsWith('/rest/v1/patients')&&c.body.some(p=>p.cama==='3-120'&&p.ingreso==='2026-10-20')));
  const other = Object.assign({},old,{exp:'26-99999',nombre:'PEDRO ANTERIOR'});
  const reassigned = makeSandbox({cur:[other],full:{a1:Object.assign({},other,{notes:[]})}});
  reassigned.sb.syncPatients_('svc', [sb.toPatientRow_(parsed[0])].concat(fillers));
  check('T25h cama reasignada nunca hereda ingreso del ocupante anterior', reassigned.calls.some(c=>c.m==='DELETE') && reassigned.calls.some(c=>c.m==='POST'&&c.u.startsWith('/rest/v1/patients')&&c.body.some(p=>p.cama==='3-101'&&p.ingreso===null)));
  sb.Session.getScriptTimeZone=()=> 'America/Mexico_City';
  sb.Utilities.formatDate=()=> '2026-10-24';
  check('T25i fecha nativa de Sheets sigue siendo válida', sb.toISODate_(new Date('2026-10-24T06:00:00Z'))==='2026-10-24');
}

// ── T26: versión instalada (27 oct 2026, hallazgo 58): se reporta una vez al día y nunca detiene el sync ──
{
  const st = { props: {}, handler: (m, u) => (u === '/rest/v1/rpc/pl_reportar_version' ? { code: 200, body: '"ok"' } : null) };
  const r = makeSandbox(st);
  r.sb.reportarVersion_('svc', 'censo-sync', r.sb.CENSO_SYNC_VERSION);
  r.sb.reportarVersion_('svc', 'censo-sync', r.sb.CENSO_SYNC_VERSION);   // misma corrida del día: no repite
  const rpc = r.calls.filter(c => c.u === '/rest/v1/rpc/pl_reportar_version');
  check('T26a versión: una sola llamada al día a pl_reportar_version con la constante del archivo',
    rpc.length === 1 && rpc[0].m === 'POST' && rpc[0].body.p_pieza === 'censo-sync' && /^\d{4}\.\d{2}\.\d{2}/.test(rpc[0].body.p_version) && rpc[0].body.p_version === r.sb.CENSO_SYNC_VERSION, JSON.stringify(rpc));
  const st2 = { props: {}, handler: (m, u) => (u === '/rest/v1/rpc/pl_reportar_version' ? { code: 404, body: 'no existe' } : null) };
  const r2 = makeSandbox(st2);
  let lanzo = false; try { r2.sb.reportarVersion_('svc', 'censo-sync', 'x'); } catch (_) { lanzo = true; }
  check('T26b si Supabase aún no tiene la función (404): no lanza, no marca el día (reintenta en la siguiente corrida)', !lanzo && !st2.props.VERSION_REPORTADA, JSON.stringify(st2.props));
}

// ── 27) Camas SIN número (EXT = quirófano/recuperación) (30 oct 2026): todos entran, cada uno con su cama única ─────
{
  const H = ['', 'CAMA', 'EXPEDIENTE', 'NOMBRE', 'EDAD', 'DIAGNÓSTICO', 'ESPECIALIDAD', 'ADSCRITO', 'RESIDENTE', 'INGRESO', 'DÍAS', 'ESTADO'];
  const pr = (cama, exp, nombre, esp) => ['', cama, exp, nombre, '50', 'DX FICTICIO', esp, 'ADSC', 'RES', '29/10/2026', '1', 'ESTABLE'];
  const piso = []; for (let i = 0; i < 12; i++) piso.push(pr('3-1' + (50 + i), '26-8' + (1000 + i), 'PACIENTE FICTICIO PISO ' + i, 'CG'));
  const rows = [['CENSO 30/10/2026'], H].concat(piso).concat([
    [' QUIRÓFANO / RECUPERACION'],
    pr('EXT', '26-90001', 'ANA FICTICIA UNO', 'URO '),
    pr('EXT', '26-900002', 'BETO FICTICIO DOS', 'NCX '),
    pr('EXT', '26-90003', 'CARLOS FICTICIO TRES', 'URO '),
    ['UCIA'],
    pr('UCI 1 ', '26-90004', 'DANIEL FICTICIO CUATRO', 'NCX '),
    pr('UCI AIS ', '26-90005', 'ELENA FICTICIA CINCO', 'NCX '),
    ['ALTAS'],
    pr('EXT', '26-90006', 'FIDEL FICTICIO ALTA', 'CG'),
  ]);
  const { sb } = makeSandbox({});
  const parsed = sb.parseCenso_(rows);
  const filas = sb.camasUnicas_(parsed.map(sb.toPatientRow_));
  const camas = filas.map((r) => r.cama);
  const dd = sb.dedupByCama_(filas, null);
  check('T27 EXT: los tres pacientes de quirófano/recuperación entran, cada uno en «EXT (expediente)»; UCI 1 y UCI AIS no cambian; ALTAS sigue fuera',
    ['EXT (26-90001)', 'EXT (26-900002)', 'EXT (26-90003)', 'UCI 1', 'UCI AIS'].every((c) => camas.includes(c)) && !camas.includes('EXT')
    && dd.dups === 0 && dd.rows.length === filas.length && filas.length === 17
    && filas.find((r) => r.cama === 'EXT (26-90001)').seccion === 'QUIROFANO / RECUPERACION', JSON.stringify(camas));
  check('T27b camaUnica_: idempotente y solo para camas sin número (RECU, PASILLO, EXT., vacía); con número o UCI/UTI igual que antes',
    sb.camaUnica_('EXT (26-90001)', '26-90001') === 'EXT (26-90001)' && sb.camaUnica_('RECU', '26-1') === 'RECU (26-1)' && sb.camaUnica_(' pasillo ', '26-2') === 'PASILLO (26-2)'
    && sb.camaUnica_('EXT.', '26-3') === 'EXT (26-3)' && sb.camaUnica_('', '26-4') === 'SIN CAMA (26-4)' && sb.camaUnica_('3.150', '26-5') === '3-150'
    && sb.camaUnica_('UTI AISL', '26-6') === 'UTI AISL' && sb.camaUnica_('UCI AIS', '26-7') === 'UCI AIS' && sb.camaUnica_('EXT', '') === 'EXT',
    JSON.stringify(['RECU', ' pasillo ', 'EXT.', '', '3.150', 'UTI AISL'].map((c) => sb.camaUnica_(c, '26-9'))));
  // Mismo expediente para dos personas (error de captura) en EXT: las dos entran, distinguidas por sus iniciales.
  const gem = sb.camasUnicas_([sb.toPatientRow_({ cama: 'EXT', exp: '26-9', nombre: 'ANA FICTICIA UNO' }), sb.toPatientRow_({ cama: 'EXT', exp: '26-9', nombre: 'BETO FICTICIO DOS' })]);
  check('T27c mismo expediente, dos personas en EXT: dos camas distintas (con iniciales)', gem[0].cama === 'EXT (26-9 AFU)' && gem[1].cama === 'EXT (26-9 BFD)', JSON.stringify(gem.map((r) => r.cama)));
  // Corrida completa: en Supabase había UNO en «EXT» (el último, el único que entraba). Ahora se MUEVE a su cama única
  // (PATCH, su nota sigue ligada) y los otros dos entran; nada se archiva ni se borra y ya no hay «cama duplicada».
  const cur = piso.map((r, i) => ({ id: 'p' + i, cama: r[1], exp: r[2], nombre: r[3], updated_by: 'sheet-sync' }))
    .concat([{ id: 'x3', cama: 'EXT', exp: '26-90003', nombre: 'CARLOS FICTICIO TRES', updated_by: 'sheet-sync' }]);
  const env = makeSandbox({ cur, props: {} });
  env.sb.readCensoRows_ = () => rows;
  env.sb.doSync();
  const patch = env.calls.filter((c) => c.m === 'PATCH' && c.u.includes('id=eq.x3'));
  const ups = [].concat(...env.calls.filter((c) => c.m === 'POST' && c.u.startsWith('/rest/v1/patients?on_conflict=cama')).map((c) => c.body));
  const logs = [].concat(...env.calls.filter((c) => c.m === 'POST' && c.u.startsWith('/rest/v1/sync_log')).map((c) => c.body));
  check('T27d corrida completa: el EXT que ya estaba se mueve a «EXT (26-90003)» sin perder su nota; los otros dos se suben; sin archivo, sin DELETE y sin «cama duplicada»',
    patch.length === 1 && patch[0].body.cama === 'EXT (26-90003)'
    && ups.some((r) => r.cama === 'EXT (26-90001)' && r.exp === '26-90001') && ups.some((r) => r.cama === 'EXT (26-900002)')
    && !env.calls.some((c) => c.m === 'DELETE' || (c.m !== 'GET' && c.u.startsWith('/rest/v1/archive'))) && !logs.some((l) => l.motivo === 'cama_duplicada_en_hoja'),   // 25 nov: la fila de ALTAS solo LEE archive (motivo del egreso)
    JSON.stringify({ patch: patch.map((c) => c.body), ups: ups.map((r) => r.cama), logs }));
  // Sale de recuperación a una cama con número: cambio de cama normal (PATCH), no retiro.
  const cur2 = cur.filter((r) => r.id !== 'x3').concat([{ id: 'x1', cama: 'EXT (26-90001)', exp: '26-90001', nombre: 'ANA FICTICIA UNO', updated_by: 'sheet-sync' }]);
  const sheet2 = piso.map((r) => sb.toPatientRow_({ cama: r[1], exp: r[2], nombre: r[3] })).concat([sb.toPatientRow_({ cama: '3-190', exp: '26-90001', nombre: 'ANA FICTICIA UNO' })]);
  const env2 = makeSandbox({ cur: cur2, props: {} });
  env2.sb.syncPatients_('svc', sheet2);
  const p2 = env2.calls.filter((c) => c.m === 'PATCH' && c.u.includes('id=eq.x1'));
  check('T27e de EXT a 3-190: la fila se mueve (PATCH de cama), sin archivo ni DELETE', p2.length === 1 && p2[0].body.cama === '3-190' && !env2.calls.some((c) => c.m === 'DELETE' || c.u.startsWith('/rest/v1/archive')), JSON.stringify(p2));
}

// ── 28) Ingresos pintados de azul en la hoja → patients.hoja_azul (12 nov 2026) ─────────────
{
  const { sb } = makeSandbox({});
  const AZ = '#c9daf8', BL = '#ffffff', MARINO = '#051643';
  check('T28 esAzulHoja_: el azul claro de la hoja y otros azules/celestes de relleno sí; blanco, grises, azul marino, verde, rojo, amarillo y morados no',
    ['#c9daf8', '#CFE2F3', 'c9daf8', '#00ffff', '#4a86e8', '#d0e0e3', '#a4c2f4', '#0000ff'].every((c) => sb.esAzulHoja_(c) === true)
    && ['#ffffff', '#051643', '#001746', '#0c1843', '#1c4587', '#d9ead3', '#ea9999', '#d9d2e9', '#fff2cc', '#ddcee4', '#f3f3f3', '#eaeef2', '#000000', '', null, undefined, 'red', '#12'].every((c) => sb.esAzulHoja_(c) === false));
  const header = ['46337', 'CAMA', 'EXPEDIENTE', 'NOMBRE', 'EDAD', 'DIAGNÓSTICO', 'ESPECIALIDAD', 'ADSCRITO', 'RESIDENTE', 'INGRESO', 'DÍAS', 'ESTADO'];
  const pr = (cama, exp, nombre, esp, ing) => ['', cama, exp, nombre, '40', 'DX FICTICIO', esp || 'CG', 'ADS', 'RES', ing || '', '', 'ESTABLE'];
  const bgFila = (modo) => {
    const b = new Array(12).fill(BL); b[0] = MARINO;                 // la columna de la izquierda siempre es azul marino
    if (modo === 'toda') for (let i = 1; i <= 10; i++) b[i] = AZ;
    if (modo === 'nombre') b[3] = AZ;
    if (modo === 'cama+exp') { b[1] = AZ; b[2] = AZ; }
    if (modo === 'cama') b[1] = AZ;
    if (modo === 'suelta') b[5] = AZ;                                 // una celda suelta (dx)
    return b;
  };
  const filas = [
    [pr('3-101', '26-80001', 'ANA FICTICIA UNO', 'CG', '11/11/2026'), 'toda'],
    [pr('3-102', '26-80002', 'BETO FICTICIO DOS', 'CG', '01/11/2026'), ''],
    [pr('3-103', '26-80003', 'CARLA FICTICIA TRES', 'NCX', ''), 'nombre'],
    [pr('3-104', '26-80004', 'DARIO FICTICIO CUATRO', 'CCR', ''), 'cama+exp'],
    [pr('3-105', '26-80005', 'ELSA FICTICIA CINCO', 'CG', ''), 'cama'],
    [pr('3-106', '26-80006', 'FIDEL FICTICIO SEIS', 'URO', ''), 'suelta'],
    [pr('3-107', '26-80007', 'GABY FICTICIA SIETE', 'CG', ''), ''],
    [pr('3-108', '26-80008', 'HUGO FICTICIO OCHO', 'CG', ''), ''],
    [pr('3-109', '26-80009', 'INES FICTICIA NUEVE', 'CG', ''), ''],
    [pr('3-110', '26-80010', 'JAIME FICTICIO DIEZ', 'CG', ''), ''],
    [pr('3-111', '26-80011', 'KARLA FICTICIA ONCE', 'CG', ''), ''],
    [pr('3-112', '26-80012', 'LEO FICTICIO DOCE', 'CG', ''), ''],
    [['ALTAS'], 'marino'],
    [pr('3-113', '26-80013', 'MARA FICTICIA ALTA', 'CG', '10/11/2026'), 'toda'],
  ];
  const conBg = (lista) => { const rows = [header].concat(lista.map((f) => f[0])); Object.defineProperty(rows, '_bg', { value: [new Array(12).fill(MARINO)].concat(lista.map((f) => bgFila(f[1]))) }); return rows; };
  const rows = conBg(filas);
  const parsed = sb.parseCenso_(rows);
  const az = Object.fromEntries(parsed.map((r) => [r.cama, r.azul]));
  check('T28b parseCenso_: fila toda azul, solo el nombre, o cama+expediente → azul; solo la cama, una celda suelta o sin pintar → no; la columna marina de la izquierda no cuenta; ALTAS sigue fuera',
    parsed.length === 12 && az['3-101'] === true && az['3-103'] === true && az['3-104'] === true && az['3-102'] === false && az['3-105'] === false && az['3-106'] === false
    && az['3-107'] === false && !('3-113' in az), JSON.stringify(az));
  const sinBg = sb.parseCenso_([header].concat(filas.map((f) => f[0])));
  check('T28c sin colores (programa leyendo solo valores): nadie sale marcado y el resto del parseo es idéntico',
    sinBg.length === 12 && sinBg.every((r) => r.azul === false) && JSON.stringify(sinBg.map((r) => Object.assign({}, r, { azul: 0 }))) === JSON.stringify(parsed.map((r) => Object.assign({}, r, { azul: 0 }))));
  const pay = parsed.map(sb.toPatientRow_);
  check('T28d toPatientRow_: hoja_azul va SIEMPRE (true/false) para que el lote tenga las mismas llaves',
    pay.every((r) => typeof r.hoja_azul === 'boolean' && Object.prototype.hasOwnProperty.call(r, 'hoja_azul')) && pay.find((r) => r.cama === '3-101').hoja_azul === true && pay.find((r) => r.cama === '3-102').hoja_azul === false
    && new Set(pay.map((r) => Object.keys(r).join(','))).size === 1);
  // Más de la mitad «azul» = diseño de la hoja, no ingresos: se ignora la marca.
  const bandas = conBg(filas.slice(0, 12).map((f, i) => [f[0], i < 7 ? 'toda' : '']));
  const envB = makeSandbox({});
  const pB = envB.sb.parseCenso_(bandas);
  check('T28e más de la mitad de las filas en azul: se toma como diseño de la hoja, nadie queda marcado y se avisa en la bitácora',
    pB.length === 12 && pB.every((r) => r.azul === false) && envB.logs.some((l) => /diseño de la hoja/.test(l)), JSON.stringify(envB.logs));
  // Lectura de la hoja: colores en rows._bg sin cambiar la matriz; si fallan o no cuadran, se sigue sin ellos.
  const vals = [header, pr('3-101', '26-80001', 'ANA FICTICIA UNO')];
  const hoja = (rng) => ({ openById: () => ({ getSheets: () => [{ getSheetId: () => sb.CENSO_GID, getDataRange: () => rng }] }) });
  sb.SpreadsheetApp = hoja({ getValues: () => vals, getBackgrounds: () => [new Array(12).fill(MARINO), bgFila('toda')] });
  const r1 = sb.readCensoRows_();
  sb.SpreadsheetApp = hoja({ getValues: () => [header, pr('3-101', '26-80001', 'ANA FICTICIA UNO')], getBackgrounds: () => { throw new Error('servicio no disponible'); } });
  let r2 = null, err2 = ''; try { r2 = sb.readCensoRows_(); } catch (e) { err2 = String(e); }
  sb.SpreadsheetApp = hoja({ getValues: () => [header, pr('3-101', '26-80001', 'ANA FICTICIA UNO')], getBackgrounds: () => [bgFila('toda')] });
  const r3 = sb.readCensoRows_();
  check('T28f readCensoRows_: devuelve la misma matriz de valores con los colores en _bg (no enumerable); si getBackgrounds falla o no cuadra, sigue sin colores y sin error',
    r1 === vals && Array.isArray(r1._bg) && r1._bg.length === 2 && Object.keys(r1).join(',') === '0,1' && sb.parseCenso_(r1)[0].azul === true
    && !err2 && r2 && r2._bg === undefined && sb.parseCenso_(r2)[0].azul === false && r3._bg === undefined, JSON.stringify({ err2, k: Object.keys(r1) }));
  // Corrida completa: solo se reescriben las filas cuya marca cambió.
  const base = sinBg.map(sb.toPatientRow_).map((r, i) => Object.assign({ id: 'h' + i }, r));
  base.find((r) => r.cama === '3-102').hoja_azul = true;            // ayer estaba azul; hoy la hoja ya no la pinta
  const env = makeSandbox({ cur: base, props: {} });
  env.sb.readCensoRows_ = () => rows;
  env.sb.doSync();
  const get = env.calls.find((c) => c.m === 'GET' && c.u.startsWith('/rest/v1/patients?select=id,cama'));
  const ups = [].concat(...env.calls.filter((c) => c.m === 'POST' && c.u.startsWith('/rest/v1/patients?on_conflict=cama')).map((c) => c.body));
  const porCama = Object.fromEntries(ups.map((r) => [r.cama, r.hoja_azul]));
  check('T28g corrida completa: el GET pide hoja_azul; se suben SOLO las camas cuya marca cambió (3 a true, 1 a false) y nada se archiva ni se borra',
    /[,=]hoja_azul(&|$)/.test(get.u) && ups.length === 4 && porCama['3-101'] === true && porCama['3-103'] === true && porCama['3-104'] === true && porCama['3-102'] === false
    && !env.calls.some((c) => c.m === 'DELETE' || c.m === 'PATCH' || (c.m !== 'GET' && c.u.startsWith('/rest/v1/archive'))), JSON.stringify({ porCama, get: get && get.u }));   // 25 nov: ALTAS solo LEE archive
  // Segunda corrida con la base ya al día: cero escrituras.
  const base2 = parsed.map(sb.toPatientRow_).map((r, i) => Object.assign({ id: 'h' + i }, r));
  const env2 = makeSandbox({ cur: base2, props: {} });
  env2.sb.readCensoRows_ = () => rows;
  env2.sb.doSync();
  check('T28h con la base al día no se reescribe ninguna fila', !env2.calls.some((c) => c.m === 'POST' && c.u.startsWith('/rest/v1/patients?on_conflict=cama')));
  // Base SIN la columna (programa nuevo pegado antes de crearla): el censo se sincroniza igual, sin mandar hoja_azul.
  const viejo = sinBg.map(sb.toPatientRow_).map((r, i) => { const o = Object.assign({ id: 'h' + i }, r); delete o.hoja_azul; return o; });
  viejo.find((r) => r.cama === '3-107').dx = 'OTRO DX';             // un cambio real para que haya upsert
  const env3 = makeSandbox({ cur: viejo, props: {}, handler: (m, u) => (m === 'GET' && u.startsWith('/rest/v1/patients?select=id,cama') && /hoja_azul/.test(u) ? { code: 400, body: { code: '42703', message: 'column patients.hoja_azul does not exist' } } : null) });
  env3.sb.readCensoRows_ = () => rows;
  let err3 = ''; try { env3.sb.doSync(); } catch (e) { err3 = String(e); }
  const gets3 = env3.calls.filter((c) => c.m === 'GET' && c.u.startsWith('/rest/v1/patients?select=id,cama'));
  const ups3 = [].concat(...env3.calls.filter((c) => c.m === 'POST' && c.u.startsWith('/rest/v1/patients?on_conflict=cama')).map((c) => c.body));
  check('T28i base sin la columna hoja_azul: no falla; repite el GET sin ella, sube solo el cambio real y sin la llave hoja_azul',
    !err3 && gets3.length === 2 && !/hoja_azul/.test(gets3[1].u) && ups3.length === 1 && ups3[0].cama === '3-107' && !('hoja_azul' in ups3[0]) && env3.logs.some((l) => /no tiene la columna/.test(l)),
    JSON.stringify({ err3, gets: gets3.map((c) => c.u.slice(-30)), ups3: ups3.map((r) => Object.keys(r).join(',')) }));
}

// ── 28j) Cama fijada desde la app: la marca de ingreso de la hoja también le llega (PATCH por id, solo esa columna) ──
{
  const { sb } = makeSandbox({});
  const header = ['46337', 'CAMA', 'EXPEDIENTE', 'NOMBRE', 'EDAD', 'DIAGNÓSTICO', 'ESPECIALIDAD', 'ADSCRITO', 'RESIDENTE', 'INGRESO', 'DÍAS', 'ESTADO'];
  const pr = (cama, exp, nombre) => ['', cama, exp, nombre, '40', 'DX FICTICIO', 'CG', 'ADS', 'RES', '', '', 'ESTABLE'];
  const filas = []; for (let i = 0; i < 13; i++) filas.push(pr('3-' + (101 + i), '26-8' + String(100 + i), 'PACIENTE FICTICIO ' + 'ABCDEFGHIJKLM'[i] + 'A'));
  const bgDe = (azules) => [new Array(12).fill('#051643')].concat(filas.map((f) => new Array(12).fill(azules.includes(f[1]) ? '#c9daf8' : '#ffffff')));
  const hoja = (azules) => { const rows = [header].concat(filas); Object.defineProperty(rows, '_bg', { value: bgDe(azules) }); return rows; };
  const base = (azulFijada) => sb.parseCenso_([header].concat(filas)).map(sb.toPatientRow_).map((r, i) => Object.assign({ id: 'f' + i }, r))
    .map((r) => (r.cama === '3-101' ? Object.assign(r, { cama: '3-160', cama_app_ts: '2026-11-11T20:00:00Z', cama_hoja_prev: '3-101', updated_by: 'Gerardo', hoja_azul: azulFijada }) : r));
  const correr = (azulFijada, azules, extra) => { const env = makeSandbox(Object.assign({ cur: base(azulFijada), props: {} }, extra || {})); env.sb.readCensoRows_ = () => hoja(azules); env.sb.doSync(); return env; };
  const lee = (env) => ({ patch: env.calls.filter((c) => c.m === 'PATCH').map((c) => ({ u: c.u, body: c.body })), ups: [].concat(...env.calls.filter((c) => c.m === 'POST' && c.u.startsWith('/rest/v1/patients?on_conflict=cama')).map((c) => c.body)),
    malo: env.calls.some((c) => c.m === 'DELETE' || c.u.startsWith('/rest/v1/archive')) });
  // La hoja despinta la fila (sigue diciendo la cama vieja 3-101): la fijada 3-160 pasa a false.
  const a = lee(correr(true, []));
  check('T28j cama fijada desde la app y la hoja despinta su fila: un solo PATCH por id con {hoja_azul:false}; no toca cama ni updated_by, no la sube por upsert y nada se archiva ni se borra',
    a.patch.length === 1 && a.patch[0].u.includes('id=eq.f0') && JSON.stringify(a.patch[0].body) === '{"hoja_azul":false}' && a.ups.length === 0 && !a.malo, JSON.stringify(a));
  // Al revés: la pintan después de fijada → true.
  const b = lee(correr(false, ['3-101']));
  check('T28k cama fijada y la hoja pinta su fila: PATCH {hoja_azul:true} a esa fila', b.patch.length === 1 && b.patch[0].u.includes('id=eq.f0') && JSON.stringify(b.patch[0].body) === '{"hoja_azul":true}' && b.ups.length === 0 && !b.malo, JSON.stringify(b));
  // Sin cambio de marca: ninguna escritura.
  const c = lee(correr(true, ['3-101']));
  check('T28l cama fijada con la marca ya al día: cero escrituras', c.patch.length === 0 && c.ups.length === 0 && !c.malo, JSON.stringify(c));
  // Base sin la columna: no se intenta el PATCH.
  const sinCol = (m, u) => (m === 'GET' && u.startsWith('/rest/v1/patients?select=id,cama') && /hoja_azul/.test(u) ? { code: 400, body: { message: 'column patients.hoja_azul does not exist' } } : null);
  const d = lee(correr(true, [], { handler: sinCol }));
  check('T28m cama fijada y base sin la columna: no se manda ningún PATCH de hoja_azul', !d.patch.some((x) => 'hoja_azul' in (x.body || {})) && !d.malo, JSON.stringify(d));
}

// ── 29) Motivo del egreso desde las secciones ALTAS / DEFUNCIONES de la hoja (25 nov 2026) ─────────────────────────
{
  const H = ['CAMA', 'EXPEDIENTE', 'NOMBRE', 'EDAD', 'DIAGNÓSTICO', 'ESPECIALIDAD', 'ADSCRITO', 'RESIDENTE', 'INGRESO', 'DÍAS', 'ESTADO'];
  const pr = (cama, exp, nombre) => [cama, exp, nombre, '50', 'DX FICTICIO', 'CG', 'ADSC FICTICIO', 'RES FICTICIO', '20/11/2026', '5', 'ESTABLE'];
  const piso = []; for (let i = 0; i < 12; i++) piso.push(pr('3-1' + (60 + i), '26-7' + (1000 + i), 'PACIENTE FICTICIO EGR ' + 'ABCDEFGHIJKL'[i]));
  // altas/defs: [[exp, nombre], …]
  const hoja = (altas, defs, extra) => [H, ['PISO']].concat(piso)
    .concat(altas ? [['ALTAS']].concat(altas.map((a, i) => pr('3-19' + i, a[0], a[1]))) : [])
    .concat(defs ? [['DEFUNCIONES']].concat(defs.map((a, i) => pr('UCI ' + (i + 1), a[0], a[1]))) : [])
    .concat(extra === false ? [] : [['PROCEDIMIENTOS'], pr('QX', '26-79901', 'PROCEDIMIENTO FICTICIO UNO'), ['MOVIMIENTOS DE CAMAS'], pr('3-170', '26-79902', 'MOVIMIENTO FICTICIO DOS'),
      ['INGRESOS'], pr('3-171', '26-79903', 'INGRESO FICTICIO TRES'), ['TPN'], pr('3-172', '26-79904', 'TPN FICTICIO CUATRO')]);
  const ALTA = ['26-79001', 'GOMEZ FICTICIO ANDRES'], DEF = ['26-79002', 'RUIZ FICTICIA BEATRIZ'];
  const hace = (min) => new Date(Date.now() - min * 60000).toISOString();
  const copia = (id, exp, nombre, tipo, min) => ({ id, archived_at: hace(min == null ? 60 : min), tipo: tipo == null ? null : tipo, exp, nombre });
  const expDe = (u) => { const m = decodeURIComponent(u).match(/patient_data->>exp=eq\.([^&]+)/); return m ? m[1] : null; };
  const cur0 = () => piso.map((r, i) => ({ id: 'e' + i, cama: r[0], exp: r[1], nombre: r[2], edad: '50', dx: 'DX FICTICIO', esp: 'CG', adscrito: 'ADSC FICTICIO', residente: 'RES FICTICIO',
    ingreso: '2026-11-20', dias: 5, estado: 'ESTABLE', seccion: 'PISO', es_mio: true, hoja_azul: false, updated_by: 'sheet-sync' }));
  // st.archive: {exp: [copias]}; st.fallo: 'get' | 'rpc' | 'throw'
  const correr = (rows, st) => {
    st.cur = st.cur || cur0(); st.props = st.props || {};
    st.handler = (m, u) => {
      if (m === 'GET' && u.startsWith('/rest/v1/archive?')) {
        if (st.fallo === 'throw') throw new Error('red caída (ficticio)');
        if (st.fallo === 'get') return { code: 503, body: 'no disponible' };
        return { code: 200, body: (st.archive || {})[expDe(u)] || [] };
      }
      // 25 nov 2026 (v2): la función atómica; st.rpcResp simula su respuesta ('ok' | 'ya-tenia' | 'no-encontrado').
      if (m === 'POST' && u === '/rest/v1/rpc/archive_set_egreso_si_vacio') return st.fallo === 'rpc' ? { code: 500, body: 'boom' } : { code: 200, body: JSON.stringify(st.rpcResp || 'ok') };
      return null;
    };
    const env = makeSandbox(st);
    env.sb.readCensoRows_ = () => rows;
    let res = null, err = '';
    try { res = env.sb.doSync(); } catch (e) { err = String(e); }
    const rpc = env.calls.filter((c) => c.m === 'POST' && c.u === '/rest/v1/rpc/archive_set_egreso_si_vacio').map((c) => c.body);
    const rpcVieja = env.calls.filter((c) => c.u === '/rest/v1/rpc/archive_set_egreso').length;
    const arcGet = env.calls.filter((c) => c.m === 'GET' && c.u.startsWith('/rest/v1/archive?'));
    const pac = env.calls.filter((c) => /\/rest\/v1\/(patients|notes)/.test(c.u) && !(c.m === 'GET' && c.u.startsWith('/rest/v1/patients?select=id,cama'))).map((c) => c.m + ' ' + c.u + ' ' + JSON.stringify(c.body));
    const pend = JSON.parse(st.props.PL_EGRESOS_PEND || '{}'), hechos = JSON.parse(st.props.PL_EGRESOS_HECHOS || '{}');
    const logEg = env.logs.filter((l) => /^Egresos del censo/.test(l));
    return { env, res, err, rpc, rpcVieja, arcGet, pac, pend, hechos, logEg, st };
  };

  // 29a parseCenso_: misma salida; las filas de ALTAS/DEFUNCIONES van aparte (no enumerable) y las demás administrativas no.
  {
    const { sb } = makeSandbox({});
    const con = sb.parseCenso_(hoja([ALTA], [DEF])), sin = sb.parseCenso_(hoja(null, null));
    const eg = con._egresos || [];
    check('T29a parseCenso_ con ALTAS y DEFUNCIONES: los pacientes devueltos son idénticos a la hoja sin esas secciones; _egresos (no enumerable) trae 1 alta y 1 defunción; PROCEDIMIENTOS/MOVIMIENTOS/INGRESOS/TPN no',
      JSON.stringify(con) === JSON.stringify(sin) && con.length === 12 && Object.keys(con).length === 12 && !Object.prototype.propertyIsEnumerable.call(con, '_egresos')
      && eg.length === 2 && eg[0].exp === ALTA[0] && eg[0].tipo === 'alta' && eg[0].nombre === ALTA[1] && eg[1].exp === DEF[0] && eg[1].tipo === 'defuncion',
      JSON.stringify({ n: con.length, eg }));
  }

  // 29b dos egresos con copia sin motivo → se aplican con el tipo y p_por correctos; los pacientes sincronizados no cambian.
  {
    const st = { archive: { [ALTA[0]]: [copia('a-alta', ALTA[0], ALTA[1])], [DEF[0]]: [copia('a-def', DEF[0], DEF[1])] } };
    const r = correr(hoja([ALTA], [DEF]), st);
    const base = correr(hoja(null, null, false), {});
    const url = r.arcGet.length ? decodeURIComponent(r.arcGet[0].u) : '';
    check('T29b ALTAS + DEFUNCIONES con copia sin motivo: dos archive_set_egreso con p_tipo/p_por correctos; el GET pide id/tipo/exp/nombre de los últimos 15 días, ordenado',
      !r.err && r.rpc.length === 2
      && r.rpc.some((b) => b.p_id === 'a-alta' && b.p_tipo === 'alta' && b.p_por === 'Censo (hoja · ALTAS)')
      && r.rpc.some((b) => b.p_id === 'a-def' && b.p_tipo === 'defuncion' && b.p_por === 'Censo (hoja · DEFUNCIONES)')
      && /select=id,archived_at,tipo:note_data->>_egreso_tipo,exp:patient_data->>exp,nombre:patient_data->>nombre/.test(url) && /archived_at=gte\.\d{4}-/.test(url) && /order=archived_at\.desc/.test(url)
      && !/[>:,]/.test(r.arcGet[0].u.split('?')[1]),   // codificada
      JSON.stringify({ rpc: r.rpc, url, err: r.err }));
    check('T29c los pacientes sincronizados (upsert/PATCH/DELETE) son exactamente los mismos que sin las secciones de egresos; doSync devuelve lo mismo',
      JSON.stringify(r.pac) === JSON.stringify(base.pac) && JSON.stringify(r.res) === JSON.stringify(base.res) && r.res && r.res.capturados === 12,
      JSON.stringify({ a: r.pac, b: base.pac, ra: r.res, rb: base.res }));
    check('T29d se recuerdan como resueltos (sin pendientes) y el log solo lleva conteos (ni nombres ni expedientes)',
      Object.keys(r.pend).length === 0 && r.hechos[ALTA[0]] && r.hechos[ALTA[0]].tipo === 'alta' && r.hechos[DEF[0]].tipo === 'defuncion'
      && r.logEg.length === 1 && /2 motivos aplicados/.test(r.logEg[0])
      && !r.env.logs.some((l) => /FICTICI|26-79/.test(l)), JSON.stringify({ hechos: r.hechos, logs: r.env.logs }));
    // Corrida siguiente (5 min después) con la misma hoja: cero peticiones a archive.
    const r2 = correr(hoja([ALTA], [DEF]), { archive: st.archive, props: st.props });
    check('T29e corrida siguiente con la misma hoja: ninguna petición a archive (ya resueltos)', r2.arcGet.length === 0 && r2.rpc.length === 0 && !r2.err, JSON.stringify(r2.arcGet.map((c) => c.u)));
  }

  // 29f copia con motivo ya elegido por una persona → no se toca; DEFUNCIONES vs «alta» en la copia → solo discrepancia.
  {
    const st = { archive: { [ALTA[0]]: [copia('a-alta', ALTA[0], ALTA[1], 'traslado')], [DEF[0]]: [copia('a-def', DEF[0], DEF[1], 'alta')] } };
    const r = correr(hoja([ALTA], [DEF]), st);
    check('T29f copia con motivo ya puesto: ningún archive_set_egreso; la defunción contra «alta» cuenta 1 discrepancia; ambos resueltos',
      !r.err && r.rpc.length === 0 && r.logEg.length === 1 && /1 discrepancias/.test(r.logEg[0]) && /1 ya tenían motivo/.test(r.logEg[0])
      && Object.keys(r.pend).length === 0 && !!r.hechos[ALTA[0]] && !!r.hechos[DEF[0]], JSON.stringify({ rpc: r.rpc, log: r.logEg }));
  }

  // 29g mismo expediente, nombre de OTRA persona en la copia → no se aplica (queda pendiente).
  {
    const st = { archive: { [ALTA[0]]: [copia('a-otro', ALTA[0], 'PEREZ FICTICIA CAROLINA')], [DEF[0]]: [copia('a-nn', DEF[0], 'DESCONOCIDO')] } };
    const r = correr(hoja([ALTA], [DEF]), st);
    check('T29g copia con el mismo expediente pero otro nombre (u otro no identificado): no se aplica nada y siguen pendientes',
      !r.err && r.arcGet.length === 2 && r.rpc.length === 0 && r.pend[ALTA[0]] && r.pend[DEF[0]] && !r.hechos[ALTA[0]], JSON.stringify({ rpc: r.rpc, pend: r.pend }));
    // Copia de un episodio VIEJO (archivada 5 días antes de que la hoja lo pusiera en ALTAS): no es este egreso.
    const r2 = correr(hoja([ALTA], null), { archive: { [ALTA[0]]: [copia('a-viejo', ALTA[0], ALTA[1], null, 5 * 1440)] } });
    check('T29g2 copia de un episodio anterior (archivada 5 días antes): no se aplica', r2.rpc.length === 0 && !!r2.pend[ALTA[0]], JSON.stringify(r2.rpc));
  }

  // 29h sin copia todavía → pendiente; en la corrida siguiente aparece la copia y se aplica.
  {
    const st = { archive: {} };
    const r1 = correr(hoja([ALTA], null), st);
    const p = r1.pend[ALTA[0]] || {};
    check('T29h sin copia en archive (sigue en la gracia): queda pendiente {tipo, n (huella del nombre, sin el nombre), visto, k=1} y sin archive_set_egreso',
      !r1.err && r1.rpc.length === 0 && p.tipo === 'alta' && p.n === r1.env.sb.egresoHuella_(ALTA[1]) && /^[0-9a-z]{1,7}$/.test(p.n) && p.k === 1
      && !/GOMEZ|FICTICIO|ANDRES/.test(st.props.PL_EGRESOS_PEND) && !isNaN(new Date(p.visto).getTime()), JSON.stringify(r1.pend));
    // 5 min después (el reintento está limitado a uno cada 4 min): ya hay copia.
    const pend = JSON.parse(st.props.PL_EGRESOS_PEND); pend[ALTA[0]].u = Date.now() - 5 * 60000; st.props.PL_EGRESOS_PEND = JSON.stringify(pend);
    const r2 = correr(hoja([ALTA], null), { archive: { [ALTA[0]]: [copia('a-nueva', ALTA[0], ALTA[1], null, 1)] }, props: st.props });
    check('T29i corrida siguiente con la copia ya archivada: se aplica (alta, p_por ALTAS) y sale de pendientes',
      r2.rpc.length === 1 && r2.rpc[0].p_id === 'a-nueva' && r2.rpc[0].p_tipo === 'alta' && r2.rpc[0].p_por === 'Censo (hoja · ALTAS)' && !r2.pend[ALTA[0]] && !!r2.hechos[ALTA[0]],
      JSON.stringify({ rpc: r2.rpc, pend: r2.pend }));
    // Reintento demasiado pronto (onEdit en cada tecla): no repite la petición.
    const st3 = { archive: {} }; correr(hoja([ALTA], null), st3);
    const r3 = correr(hoja([ALTA], null), { archive: {}, props: st3.props });
    check('T29j reintento antes de 4 min (onEdit): no se repite la petición', r3.arcGet.length === 0 && !!r3.pend[ALTA[0]], JSON.stringify(r3.arcGet.length));
    // El pendiente ya no está en la hoja (al día siguiente la sección ALTAS es otra): ya no se puede comprobar que la
    // copia sea de esa persona → se descarta sin pedir nada (25 nov 2026, revisión: antes bastaba la 1a palabra).
    const pend4 = { [ALTA[0]]: { tipo: 'alta', n: r1.env.sb.egresoHuella_(ALTA[1]), visto: hace(60 * 20) } };
    const r4 = correr(hoja(null, null), { archive: { [ALTA[0]]: [copia('a-dia', ALTA[0], ALTA[1], null, 60 * 19)] }, props: { PL_EGRESOS_PEND: JSON.stringify(pend4) } });
    check('T29k pendiente que ya salió de la hoja: se descarta sin peticiones ni archive_set_egreso', r4.rpc.length === 0 && r4.arcGet.length === 0 && !r4.pend[ALTA[0]] && /1 descartados/.test(r4.logEg[0] || ''), JSON.stringify({ rpc: r4.rpc, log: r4.logEg }));
  }

  // 29l a los 10 días el pendiente se descarta (sin peticiones).
  {
    const n10 = makeSandbox({}).sb.egresoHuella_('LARA FICTICIA ELENA');
    const pend = { '26-79009': { tipo: 'defuncion', n: 'FICTICIO', visto: hace(11 * 1440) }, '26-79010': { tipo: 'alta', n: n10, visto: hace(9 * 1440), u: Date.now(), k: 1 } };
    const r = correr(hoja([['26-79010', 'LARA FICTICIA ELENA']], null), { archive: {}, props: { PL_EGRESOS_PEND: JSON.stringify(pend) } });
    check('T29l pendiente de 11 días: se descarta sin pedir nada; el de 9 días sigue pendiente',
      !r.err && r.arcGet.length === 0 && !r.pend['26-79009'] && !!r.pend['26-79010'] && r.hechos['26-79009'] && r.hechos['26-79009'].x === 1 && /1 descartados/.test(r.logEg[0] || ''),
      JSON.stringify({ pend: r.pend, hechos: r.hechos, log: r.logEg }));
  }

  // 29m un error HTTP (o una excepción) no rompe la sincronización.
  {
    const base = correr(hoja(null, null, false), {});
    ['get', 'rpc', 'throw'].forEach((f) => {
      const r = correr(hoja([ALTA], [DEF]), { fallo: f, archive: { [ALTA[0]]: [copia('a-alta', ALTA[0], ALTA[1])], [DEF[0]]: [copia('a-def', DEF[0], DEF[1])] } });
      check('T29m-' + f + ' falla archive (' + f + '): doSync termina igual, mismos pacientes, el egreso sigue pendiente y el log no lleva datos del paciente',
        !r.err && r.res && JSON.stringify(r.pac) === JSON.stringify(base.pac) && r.logEg.length === 1 && (f === 'throw' ? /error/.test(r.logEg[0]) : /2 errores/.test(r.logEg[0]))
        && (f === 'throw' || (!!r.pend[ALTA[0]] && !!r.pend[DEF[0]])) && !r.env.logs.some((l) => /FICTICI|26-79/.test(l)),
        JSON.stringify({ err: r.err, log: r.logEg, pend: r.pend }));
    });
  }

  // 29n el expediente sigue en el censo activo (aún no egresó) → espera sin pedir nada; mismo exp en ALTAS y DEFUNCIONES → duda.
  {
    const r = correr(hoja([[piso[0][1], piso[0][2]]], [DEF]), { archive: { [piso[0][1]]: [copia('a-act', piso[0][1], piso[0][2])], [DEF[0]]: [copia('a-def', DEF[0], DEF[1])] } });
    check('T29n expediente que sigue en el censo activo: no se pide nada para él (queda pendiente); el otro sí se aplica',
      r.rpc.length === 1 && r.rpc[0].p_id === 'a-def' && !!r.pend[piso[0][1]] && r.arcGet.every((c) => expDe(c.u) !== piso[0][1]), JSON.stringify({ rpc: r.rpc, pend: r.pend }));
    const r2 = correr(hoja([DEF], [DEF]), { archive: { [DEF[0]]: [copia('a-def', DEF[0], DEF[1])] } });
    check('T29o mismo expediente en ALTAS y en DEFUNCIONES: duda, no se aplica nada', r2.rpc.length === 0 && r2.arcGet.length === 0 && /1 dudosos/.test(r2.logEg[0] || ''), JSON.stringify(r2.logEg));
  }

  // 29p tope de peticiones por corrida.
  {
    const muchas = []; for (let i = 0; i < 40; i++) muchas.push(['26-795' + (10 + i), 'FICTICIO TOPE ' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMN'[i]]);
    const archive = {}; muchas.forEach((a, i) => { archive[a[0]] = [copia('t' + i, a[0], a[1])]; });
    const r = correr(hoja(muchas, null), { archive });
    check('T29p 40 altas: como mucho 30 peticiones a archive en la corrida; el resto queda pendiente',
      r.arcGet.length + r.rpc.length <= 30 && r.rpc.length === 15 && Object.keys(r.pend).length === 25, JSON.stringify({ g: r.arcGet.length, p: r.rpc.length, pend: Object.keys(r.pend).length }));
  }

  // ── Revisión del 25 nov 2026 ──
  const pre = (cama, exp, nombre, estado) => { const f = pr(cama, exp, nombre); f[10] = estado; return f; };
  // 29q (hallazgo 1) un pendiente cuya fila salió de la hoja ya no se aplica a una copia del mismo exp con otro nombre
  //     que solo comparte el primer apellido.
  {
    const EXP = '26-79601';
    const conActivo = [H, ['PISO']].concat(piso, [pr('3-180', EXP, 'GARCIA FICTICIA LOPEZ MARIA')], [['ALTAS'], pr('3-190', EXP, 'GARCIA FICTICIA LOPEZ MARIA')]);
    const st = { archive: {} };
    const r1 = correr(conActivo, st);
    check('T29q1 en ALTAS pero aún en el censo activo: queda pendiente sin pedir nada', !!r1.pend[EXP] && r1.arcGet.length === 0, JSON.stringify(r1.pend));
    const pd = JSON.parse(st.props.PL_EGRESOS_PEND); pd[EXP].visto = hace(4 * 1440); st.props.PL_EGRESOS_PEND = JSON.stringify(pd);
    const r2 = correr(hoja(null, null), { props: st.props, archive: { [EXP]: [copia('otra', EXP, 'GARCIA FICTICIA PEREZ ROSA', null, 60)] } });
    check('T29q2 4 días después la fila ya no está en ALTAS y hay una copia del mismo exp de OTRA persona (mismo 1er apellido): nada se aplica, ni se pide; el pendiente se descarta',
      r2.rpc.length === 0 && r2.arcGet.length === 0 && !r2.pend[EXP], JSON.stringify({ rpc: r2.rpc, pend: r2.pend }));
    // La huella distingue nombres que comparten la primera palabra; la misma persona escrita igual da la misma huella.
    const sb = r1.env.sb;
    check('T29q3 egresoHuella_: distinta para GARCIA … MARIA y GARCIA … ROSA; igual con espacios/acentos distintos',
      sb.egresoHuella_('GARCIA FICTICIA LOPEZ MARIA') !== sb.egresoHuella_('GARCIA FICTICIA PEREZ ROSA')
      && sb.egresoHuella_('García  Ficticia López María') === sb.egresoHuella_('GARCIA FICTICIA LOPEZ MARIA') && sb.egresoHuella_('') === '', '');
  }

  // 29r (hallazgo 2) copia anterior del mismo paciente (retiro en falso de ayer) mientras la del egreso real sigue en la gracia.
  {
    const EXP = '26-79602', NOM = 'RAMOS FICTICIA ANA';
    const vieja = copia('falso-retiro-ayer', EXP, NOM, null, 20 * 60);
    const cur = cur0().concat([{ id: 'eD', cama: '3-185', exp: EXP, nombre: NOM, edad: '50', dx: 'DX FICTICIO', esp: 'CG', adscrito: 'ADSC FICTICIO', residente: 'RES FICTICIO',
      ingreso: '2026-11-20', dias: 5, estado: 'ESTABLE', seccion: 'PISO', es_mio: true, hoja_azul: false, updated_by: 'sheet-sync' }]);
    const st = { cur, archive: { [EXP]: [vieja] } };
    const r1 = correr(hoja(null, [[EXP, NOM]]), st);
    check('T29r1 recién pasado a DEFUNCIONES, sigue en el tablero (gracia): no se pide ni se aplica nada a la copia de ayer; queda pendiente',
      !r1.err && r1.rpc.length === 0 && r1.arcGet.length === 0 && !!r1.pend[EXP] && !r1.hechos[EXP] && !r1.pac.some((x) => /^DELETE/.test(x)), JSON.stringify({ rpc: r1.rpc, pend: r1.pend, pac: r1.pac }));
    // 13 min después: la gracia terminó, el sync lo archiva y la copia real (más reciente) aparece.
    const ms = JSON.parse(st.props.PL_MISSING_SINCE || '{}'); ms.eD = Date.now() - 13 * 60000; st.props.PL_MISSING_SINCE = JSON.stringify(ms);
    const r2 = correr(hoja(null, [[EXP, NOM]]), { cur, props: st.props, archive: { [EXP]: [vieja, copia('real', EXP, NOM, null, 0)] } });
    check('T29r2 tras la gracia: se aplica a la copia REAL (la más reciente, aunque la respuesta venga en otro orden), no a la de ayer',
      !r2.err && r2.rpc.length === 1 && r2.rpc[0].p_id === 'real' && r2.rpc[0].p_tipo === 'defuncion' && !!r2.hechos[EXP], JSON.stringify({ rpc: r2.rpc, pac: r2.pac }));
    // Si la más reciente es de otra persona, no se busca una más vieja del mismo nombre.
    const r3 = correr(hoja(null, [[EXP, NOM]]), { archive: { [EXP]: [copia('otra', EXP, 'PEREZ FICTICIO LUIS', null, 5), copia('ayer', EXP, NOM, null, 20 * 60)] } });
    check('T29r3 la copia más reciente es de otra persona: no se aplica a una anterior del mismo nombre', r3.rpc.length === 0 && !!r3.pend[EXP], JSON.stringify(r3.rpc));
    // Visto activo hace 30 min (p.act): una copia de hace 20 h no puede ser de este egreso aunque sea la más reciente.
    const sb = r3.env.sb;
    const pend = { [EXP]: { tipo: 'defuncion', n: sb.egresoHuella_(NOM), visto: hace(40), act: Date.now() - 30 * 60000 } };
    const r4 = correr(hoja(null, [[EXP, NOM]]), { props: { PL_EGRESOS_PEND: JSON.stringify(pend) }, archive: { [EXP]: [vieja] } });
    check('T29r4 copia anterior a la última vez que se vio activo: no se aplica', r4.rpc.length === 0 && !!r4.pend[EXP] && r4.arcGet.length === 1, JSON.stringify(r4.rpc));
    // La copia con motivo puesto por una persona antes de este egreso tampoco cierra el pendiente.
    const r5 = correr(hoja(null, [[EXP, NOM]]), { cur, archive: { [EXP]: [copia('ayer-con-motivo', EXP, NOM, 'alta', 20 * 60)] } });
    check('T29r5 en la gracia con una copia anterior que ya tenía motivo: no se da por resuelto', !r5.hechos[EXP] && !!r5.pend[EXP] && r5.arcGet.length === 0, JSON.stringify(r5.hechos));
  }

  // 29s (hallazgo 3) la columna ESTADO y las secciones que nombran las dos cosas.
  {
    const { sb } = makeSandbox({});
    const casos = [
      ['ALTAS Y DEFUNCIONES', 'DEFUNCION', 'defuncion'], ['ALTAS Y DEFUNCIONES', 'ALTA', 'alta'], ['ALTAS Y DEFUNCIONES', 'ESTABLE', 'duda'], ['ALTAS Y DEFUNCIONES', '', 'duda'],
      ['DEFUNCIONES Y ALTAS', 'ALTA', 'alta'], ['DEFUNCIONES Y ALTAS', 'FALLECIÓ', 'defuncion'],
      ['ALTAS', 'DEFUNCION', 'duda'], ['ALTAS', 'ESTABLE', 'alta'], ['ALTAS', '', 'alta'], ['ALTAS', 'ALTA', 'alta'], ['ALTAS', 'ALTA VOLUNTARIA', 'duda'],
      ['DEFUNCIONES', 'ALTA', 'duda'], ['DEFUNCIONES', 'FINADO', 'defuncion'], ['DEFUNCIONES', 'GRAVE', 'defuncion'],
      ['ALTA', '', 'alta'], ['ALTAS DEL DÍA', 'MEJORIA', 'alta'], ['EGRESOS', 'ALTA', 'alta'], ['EGRESOS', 'DEFUNCIÓN', 'defuncion'], ['EGRESOS', '', 'duda'],
      ['ALTAS VOLUNTARIAS', '', 'duda'], ['PROCEDIMIENTOS', 'DEFUNCION', ''], ['PISO', 'ALTA', '']];
    const malos = casos.filter((c) => sb.egresoTipoFila_(c[0], c[1]) !== c[2]).map((c) => c.join('|') + ' → ' + sb.egresoTipoFila_(c[0], c[1]));
    check('T29s1 egresoTipoFila_: sección + ESTADO (las dos de acuerdo; sección mixta o EGRESOS decide el ESTADO; contradicción o sin dato → duda)', malos.length === 0, JSON.stringify(malos));
    const rows = [H, ['PISO']].concat(piso, [['ALTAS Y DEFUNCIONES'], pre('3-191', '26-79611', 'UNO FICTICIO JUAN', 'DEFUNCION'), pre('3-192', '26-79612', 'DOS FICTICIA ANA', 'ALTA'),
      ['ALTAS'], pre('3-193', '26-79613', 'TRES FICTICIO LUIS', 'DEFUNCION')]);
    const eg = sb.parseCenso_(rows)._egresos;
    check('T29s2 parseCenso_: «ALTAS Y DEFUNCIONES» con ESTADO DEFUNCION → defuncion, con ALTA → alta; ALTAS con ESTADO DEFUNCION → duda',
      JSON.stringify(eg.map((e) => e.exp + ':' + e.tipo)) === JSON.stringify(['26-79611:defuncion', '26-79612:alta', '26-79613:duda']), JSON.stringify(eg));
    const archive = { '26-79611': [copia('c1', '26-79611', 'UNO FICTICIO JUAN')], '26-79612': [copia('c2', '26-79612', 'DOS FICTICIA ANA')], '26-79613': [copia('c3', '26-79613', 'TRES FICTICIO LUIS')] };
    const r = correr(rows, { archive });
    check('T29s3 doSync: la defunción de la sección mixta se registra como defuncion, el alta como alta y la fila en conflicto no se toca (1 dudoso)',
      r.rpc.length === 2 && r.rpc.some((b) => b.p_id === 'c1' && b.p_tipo === 'defuncion') && r.rpc.some((b) => b.p_id === 'c2' && b.p_tipo === 'alta')
      && r.arcGet.every((c) => expDe(c.u) !== '26-79613') && /1 dudosos/.test(r.logEg[0] || ''), JSON.stringify({ rpc: r.rpc, log: r.logEg }));
  }

  // 29t (hallazgo 6) secciones «ALTA» (singular) y «EGRESOS»: sus pacientes ya no se sincronizan como activos.
  {
    const { sb } = makeSandbox({});
    const base = sb.parseCenso_([H, ['PISO']].concat(piso));
    const rows = [H, ['PISO']].concat(piso, [['ALTA'], pre('3-194', '26-79621', 'CUATRO FICTICIO PEDRO', ''), ['EGRESOS'], pre('3-195', '26-79622', 'CINCO FICTICIO JOSE', 'ALTA'),
      ['ALTAS DEL DÍA'], pre('3-196', '26-79623', 'SEIS FICTICIA EVA', '')]);
    const con = sb.parseCenso_(rows);
    check('T29t ALTA / EGRESOS / ALTAS DEL DÍA: fuera del censo activo (mismos pacientes que sin ellas) y en _egresos como alta',
      JSON.stringify(con) === JSON.stringify(base) && JSON.stringify(con._egresos.map((e) => e.exp + ':' + e.tipo)) === JSON.stringify(['26-79621:alta', '26-79622:alta', '26-79623:alta']),
      JSON.stringify({ activos: con.map((p) => p.exp), eg: con._egresos }));
  }

  // 29u (hallazgo 4) los pendientes que nunca encuentran copia no frenan a los egresos nuevos; espera creciente.
  {
    const { sb } = makeSandbox({});
    check('T29u1 egresoEsperaMs_: 4, 8, 16 min… hasta 240', [1, 2, 3, 4, 10].map((k) => sb.egresoEsperaMs_(k) / 60000).join(',') === '4,8,16,32,240', '');
    const viejas = []; for (let i = 0; i < 40; i++) viejas.push(['26-797' + (10 + i), 'AJENO FICTICIO ' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMN'[i]]);
    const NUEVA = ['26-79801', 'NUEVO FICTICIO REAL'];
    const pend = {}; viejas.forEach((v, i) => { pend[v[0]] = { tipo: 'alta', n: sb.egresoHuella_(v[1]), visto: hace(2 * 1440 + i), u: Date.now() - 10 * 60000, k: 1 }; });
    const r = correr(hoja(viejas, [NUEVA]), { props: { PL_EGRESOS_PEND: JSON.stringify(pend) }, archive: { [NUEVA[0]]: [copia('nueva', NUEVA[0], NUEVA[1], null, 30)] } });
    check('T29u2 40 pendientes viejos sin copia (todos ya pueden reintentarse) y una defunción nueva: la nueva se consulta primero y se aplica en la misma corrida',
      r.rpc.length === 1 && r.rpc[0].p_id === 'nueva' && expDe(r.arcGet[0].u) === NUEVA[0] && r.arcGet.length + r.rpc.length <= 30, JSON.stringify({ g: r.arcGet.length, rpc: r.rpc }));
    // Durante una hora (corridas cada 5 min) los 40 sin copia piden mucho menos que una petición por corrida cada uno.
    let props = { PL_EGRESOS_PEND: JSON.stringify(pend) }, total = 0;
    for (let k = 0; k < 12; k++) {
      const pp = JSON.parse(props.PL_EGRESOS_PEND); Object.values(pp).forEach((v) => { if (v.u) v.u -= 5 * 60000; }); props.PL_EGRESOS_PEND = JSON.stringify(pp);
      const rk = correr(hoja(viejas, null), { props, archive: {} });
      total += rk.arcGet.length; props = rk.st.props;
    }
    check('T29u3 40 sin copia durante 1 h (12 corridas): ≤ 4 intentos cada uno (antes 29 peticiones por corrida, 348)', total <= 160 && total >= 40, String(total));
  }

  // 29v función atómica (25 nov 2026, v2): 'ya-tenia' = alguien lo eligió entre el GET y la llamada → resuelto, sin reintento.
  {
    const arch = { [ALTA[0]]: [copia('a-alta', ALTA[0], ALTA[1])] };
    const r = correr(hoja([ALTA], null), { archive: arch, rpcResp: 'ya-tenia' });
    check('T29v1 la RPC responde «ya-tenia»: una sola llamada a archive_set_egreso_si_vacio (nunca a archive_set_egreso), cuenta como «ya tenían motivo», se da por resuelto y sin pendientes',
      !r.err && r.rpc.length === 1 && r.rpcVieja === 0 && r.rpc[0].p_id === 'a-alta' && r.rpc[0].p_tipo === 'alta' && /0 motivos aplicados, 1 ya tenían motivo/.test(r.logEg[0] || '')
      && /0 errores/.test(r.logEg[0] || '') && !r.pend[ALTA[0]] && !!r.hechos[ALTA[0]], JSON.stringify({ rpc: r.rpc, log: r.logEg, pend: r.pend }));
    const r2 = correr(hoja([ALTA], null), { archive: arch, rpcResp: 'ok', props: r.st.props });
    check('T29v2 corrida siguiente tras «ya-tenia»: no se reintenta (ni GET ni RPC)', r2.rpc.length === 0 && r2.arcGet.length === 0, JSON.stringify(r2.arcGet.length));
    const r3 = correr(hoja([ALTA], null), { archive: arch, rpcResp: 'no-encontrado' });
    check('T29v3 la RPC responde «no-encontrado»: cuenta como error y el egreso sigue pendiente', r3.rpc.length === 1 && /1 errores/.test(r3.logEg[0] || '') && !!r3.pend[ALTA[0]] && !r3.hechos[ALTA[0]],
      JSON.stringify({ log: r3.logEg, pend: r3.pend }));
    const r4 = correr(hoja([ALTA], null), { archive: arch, rpcResp: 'ok' });
    check('T29v4 la RPC responde «ok»: motivo aplicado con p_por «Censo (hoja · ALTAS)», sin llamar a la función vieja', r4.rpc.length === 1 && r4.rpcVieja === 0 && r4.rpc[0].p_por === 'Censo (hoja · ALTAS)'
      && /1 motivos aplicados/.test(r4.logEg[0] || '') && !!r4.hechos[ALTA[0]], JSON.stringify(r4.logEg));
    const { sb } = makeSandbox({});
    check('T29v5 egresoRespuestaRpc_: entiende "ok"/ok/"ya-tenia"/"no-encontrado"; cualquier otra cosa es \'\'',
      ['"ok"', 'ok', ' "ya-tenia" ', '"no-encontrado"', '', 'null', '{"x":1}', '"okey"'].map(sb.egresoRespuestaRpc_).join('|') === 'ok|ok|ya-tenia|no-encontrado||||', '');
  }
}

// ── 30) Sección PROCEDIMIENTOS → censo_procedimientos (25 nov 2026, v2) ─────────────────────────────────────────────
{
  const H = ['2026-11-25', 'CAMA', 'EXPEDIENTE', 'NOMBRE', 'EDAD', 'DIAGNÓSTICO', 'ESPECIALIDAD', 'ADSCRITO', 'RESIDENTE', 'INGRESO', 'DÍAS', 'ESTADO'];
  const pr = (cama, exp, nombre, esp, dx) => ['', cama, exp, nombre, '50', dx || 'DX FICTICIO', esp || 'CG', 'ADSC FICTICIO', 'RES FICTICIO', '20/11/2026', '5', 'ESTABLE'];
  const prc = (cama, exp, nombre, esp, dx) => ['', cama, exp, nombre, '41', dx || 'COLECISTITIS FICTICIA', esp || 'CG', 'ADSC PROC FICTICIO', 'RES PROC FICTICIO', '', '', ''];
  const piso = []; for (let i = 0; i < 12; i++) piso.push(pr('3-1' + (60 + i), '26-6' + (1000 + i), 'PACIENTE FICTICIO PROC ' + 'ABCDEFGHIJKL'[i]));
  const PROCS = [
    prc('3-152', '26-60001', 'PÉREZ  FICTICIO   JUAN'),
    prc('EXT', '26-60002', 'LOPEZ FICTICIA MARIA', 'ENDOSCO', 'ERGE FICTICIA'),
    prc('QX', '26-60003', 'RUIZ FICTICIO PEDRO', 'CCR'),
    prc('UCIP', '26-60004', 'SOTO FICTICIA ANA', 'CT'),
    prc('EXT', '26-60001', 'GARCIA FICTICIA ROSA', 'CG'),            // mismo expediente, otra persona: otra fila
  ];
  const titulo = ['CENSO PLASCENCIA FICTICIO'];
  const hoja = (procs, a2, extra) => {
    const h = H.slice(); if (a2 !== undefined) h[0] = a2;
    return [titulo, h, ['PISO']].concat(piso).concat(procs === null ? [] : [['PROCEDIMIENTOS']].concat(procs || PROCS)
      .concat([['', 'R4 FICTICIO UNO', '', 'R3 FICTICIO DOS'], ['', 'EXT', '', 'SIN EXPEDIENTE FICTICIO', '30'], ['', '', '', 'OTRA SIN EXP FICTICIA']]))
      .concat([['MOVIMIENTOS DE CAMAS'], pr('3-180', '26-69902', 'MOVIMIENTO FICTICIO DOS'), ['INGRESOS'], pr('3-181', '26-69903', 'INGRESO FICTICIO TRES'), ['TPN'], pr('3-182', '26-69904', 'TPN FICTICIO CUATRO')])
      .concat(extra || []);
  };
  const cur0 = () => piso.map((r, i) => ({ id: 'q' + i, cama: r[1], exp: r[2], nombre: r[3], edad: '50', dx: 'DX FICTICIO', esp: 'CG', adscrito: 'ADSC FICTICIO', residente: 'RES FICTICIO',
    ingreso: '2026-11-20', dias: 5, estado: 'ESTABLE', seccion: 'PISO', es_mio: true, hoja_azul: false, updated_by: 'sheet-sync' }));
  const realFmt = (d, tz, f) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const correr = (rows, st) => {
    st.cur = st.cur || cur0(); st.props = st.props || {};
    const env = makeSandbox(st);
    env.sb.readCensoRows_ = () => rows;
    if (st.fmtReal) { env.sb.Utilities.formatDate = realFmt; env.sb.Session.getScriptTimeZone = () => 'America/Mexico_City'; }
    let res = null, err = '';
    try { res = env.sb.doSync(); } catch (e) { err = String(e); }
    const posts = env.calls.filter((c) => c.m === 'POST' && c.u.startsWith('/rest/v1/censo_procedimientos'));
    const pac = env.calls.filter((c) => /\/rest\/v1\/(patients|notes)/.test(c.u) && !(c.m === 'GET' && c.u.startsWith('/rest/v1/patients?select=id,cama'))).map((c) => c.m + ' ' + c.u + ' ' + JSON.stringify(c.body));
    return { env, res, err, posts, pac, prop: st.props.PL_PROC_CENSO ? JSON.parse(st.props.PL_PROC_CENSO) : null, st };
  };

  {
    const { sb } = makeSandbox({});
    const con = sb.parseCenso_(hoja()), sin = sb.parseCenso_(hoja(null));
    const pp = con._procedimientos || [];
    check('T30a parseCenso_: los pacientes del censo activo son idénticos con y sin la sección PROCEDIMIENTOS; _procedimientos (no enumerable) trae las 5 filas con expediente (EXT/ENDOSCO, QX, UCIP y el mismo exp con otro nombre) y ni la fila de residentes ni las sin expediente; _fechaCenso = A2',
      JSON.stringify(con) === JSON.stringify(sin) && con.length === 12 && !Object.prototype.propertyIsEnumerable.call(con, '_procedimientos')
      && pp.length === 5 && pp.map((p) => p.cama).join(',') === '3-152,EXT,QX,UCIP,EXT' && pp[1].esp === 'ENDOSCO' && pp[0].adscrito === 'ADSC PROC FICTICIO' && pp[0].residente === 'RES PROC FICTICIO'
      && !pp.some((p) => /R4|SIN EXP|MOVIMIENTO|INGRESO FICT|TPN/.test(p.nombre + p.cama)) && con._fechaCenso === '2026-11-25',
      JSON.stringify({ n: con.length, pp, f: con._fechaCenso }));
  }

  {
    const base = correr(hoja(null), {});
    const st = {};
    const r = correr(hoja(), st);
    const body = r.posts.length ? r.posts[0].body : [];
    const u = r.posts.length ? r.posts[0].u : '';
    const h = r.posts.length ? r.posts[0].h : {};
    check('T30b doSync guarda la sección PROCEDIMIENTOS: un UPSERT on_conflict=fecha,exp,nombre_norm con merge-duplicates/return=minimal; 5 filas con la fecha de A2 (2026-11-25)',
      !r.err && r.posts.length === 1 && u === '/rest/v1/censo_procedimientos?on_conflict=fecha,exp,nombre_norm' && /resolution=merge-duplicates/.test(h.Prefer || '') && /return=minimal/.test(h.Prefer || '')
      && body.length === 5 && body.every((b) => b.fecha === '2026-11-25'), JSON.stringify({ err: r.err, u, h, body }));
    const juan = body.find((b) => b.exp === '26-60001' && /JUAN/.test(b.nombre)) || {}, rosa = body.find((b) => b.exp === '26-60001' && /ROSA/.test(b.nombre));
    check('T30c nombre_norm sin acentos, en mayúsculas y con espacios simples; el mismo expediente con dos nombres son dos filas; ENDOSCO/EXT entran; sin visto_primero y con visto_ultimo = ahora',
      juan.nombre_norm === 'PEREZ FICTICIO JUAN' && !!rosa && rosa.nombre_norm === 'GARCIA FICTICIA ROSA' && body.some((b) => b.cama === 'EXT' && b.esp === 'ENDOSCO')
      && body.every((b) => !('visto_primero' in b) && Math.abs(new Date(b.visto_ultimo).getTime() - Date.now()) < 60000)
      && juan.edad === '41' && juan.dx === 'COLECISTITIS FICTICIA' && juan.esp === 'CG' && juan.adscrito === 'ADSC PROC FICTICIO' && juan.residente === 'RES PROC FICTICIO' && juan.cama === '3-152',
      JSON.stringify(body));
    check('T30d los pacientes sincronizados (patients/notes) y el resultado de doSync no cambian con la sección PROCEDIMIENTOS',
      JSON.stringify(r.pac) === JSON.stringify(base.pac) && JSON.stringify(r.res) === JSON.stringify(base.res) && r.res && r.res.capturados === 12 && base.posts.length === 0,
      JSON.stringify({ a: r.pac, b: base.pac }));
    check('T30e huella guardada en PL_PROC_CENSO {f, h, t} sin nombres ni expedientes; el log solo lleva conteos',
      r.prop && r.prop.f === '2026-11-25' && /^[0-9a-z]{1,7}$/.test(r.prop.h) && Math.abs(r.prop.t - Date.now()) < 60000 && !/FICTICI|26-6/.test(st.props.PL_PROC_CENSO)
      && !r.env.logs.some((l) => /FICTICI|26-6/.test(l)) && r.env.logs.some((l) => /Procedimientos del censo: 5 filas guardadas/.test(l)), JSON.stringify({ prop: r.prop, logs: r.env.logs }));
    // Segunda corrida (5 min después) con la misma hoja: no se escribe.
    const r2 = correr(hoja(), { props: st.props });
    check('T30f segunda corrida igual: no se escribe nada en censo_procedimientos', !r2.err && r2.posts.length === 0 && r2.prop.h === r.prop.h, JSON.stringify(r2.posts.length));
    // A los 60 min se reescribe (visto_ultimo al día).
    const p3 = JSON.parse(st.props.PL_PROC_CENSO); p3.t -= 60 * 60000; st.props.PL_PROC_CENSO = JSON.stringify(p3);
    const r3 = correr(hoja(), { props: st.props });
    check('T30g a los 60 min con la misma lista: reescribe las 5 filas con visto_ultimo nuevo y actualiza la marca de tiempo',
      r3.posts.length === 1 && r3.posts[0].body.length === 5 && Date.now() - r3.prop.t < 60000, JSON.stringify(r3.prop));
    const p4 = JSON.parse(st.props.PL_PROC_CENSO); p4.t -= 59 * 60000; st.props.PL_PROC_CENSO = JSON.stringify(p4);
    const r4 = correr(hoja(), { props: st.props });
    check('T30h a los 59 min con la misma lista: todavía no escribe', r4.posts.length === 0, '');
    // Cambia la lista (un procedimiento nuevo): se escribe en la misma corrida.
    const r5 = correr(hoja(PROCS.concat([prc('3-153', '26-60005', 'VEGA FICTICIO LUIS')])), { props: st.props });
    check('T30i la lista cambió (un procedimiento nuevo): escribe en la misma corrida (6 filas)', r5.posts.length === 1 && r5.posts[0].body.length === 6 && r5.prop.h !== r.prop.h, JSON.stringify(r5.posts.length));
  }

  // Error HTTP / excepción: la sync sigue igual y la huella no se guarda (se reintenta la próxima).
  {
    const base = correr(hoja(null), {});
    [['http', () => ({ code: 500, body: 'boom' })], ['throw', () => { throw new Error('red caída (ficticio)'); }]].forEach(([n, f]) => {
      const st = { handler: (m, u) => (m === 'POST' && u.startsWith('/rest/v1/censo_procedimientos') ? f() : null) };
      const r = correr(hoja(), st);
      check('T30j-' + n + ' falla censo_procedimientos (' + n + '): doSync termina igual, mismos pacientes, sin huella guardada y el log sin datos del paciente',
        !r.err && r.res && JSON.stringify(r.pac) === JSON.stringify(base.pac) && JSON.stringify(r.res) === JSON.stringify(base.res) && !r.prop
        && r.env.logs.some((l) => /^Procedimientos del censo: (HTTP 500|error)/.test(l)) && !r.env.logs.some((l) => /FICTICI|26-6/.test(l)),
        JSON.stringify({ err: r.err, logs: r.env.logs }));
    });
  }

  // Fecha del censo: Date, DD/MM/AAAA, AAAA-MM-DD; si no hay, hoy en la zona del script.
  {
    const r1 = correr(hoja(undefined, new Date(2026, 10, 24)), { fmtReal: true });
    const r2 = correr(hoja(undefined, '23/11/2026'), {});
    const r3 = correr(hoja(undefined, 'FECHA FICTICIA'), { fmtReal: true });
    const r4 = correr(hoja(undefined, '31/02/2026'), {});
    const hoy = realFmt(new Date());
    check('T30k fecha: A2 como Date → 2026-11-24; texto 23/11/2026 → 2026-11-23; texto no fecha → hoy (zona del script); fecha imposible → hoy',
      r1.posts[0].body[0].fecha === '2026-11-24' && r2.posts[0].body[0].fecha === '2026-11-23' && r3.posts[0].body[0].fecha === hoy && r4.posts[0].body[0].fecha === new Date().toISOString().slice(0, 10),
      JSON.stringify([r1, r2, r3, r4].map((r) => r.posts[0] && r.posts[0].body[0].fecha)));
    const { sb } = makeSandbox({});
    check('T30l fechaCenso_: A2 en una hoja cuya fila de encabezados es la 1 (rows[1] es un paciente) → toma la fila de encabezados si A2 no es fecha',
      sb.fechaCenso_([['2026-11-20', 'CAMA'], ['', 'x']], 0) === '2026-11-20' && sb.fechaCenso_([['x'], ['2026-11-21']], 1) === '2026-11-21', '');
  }

  // Cambio de fecha: se limpia la clave; tope de filas; duplicados exactos.
  {
    const st = { props: {} };
    correr(hoja(), st);
    const huellaAyer = JSON.parse(st.props.PL_PROC_CENSO).h;
    const r2 = correr(hoja(undefined, '2026-11-26'), { props: st.props });
    check('T30m cambia la fecha del censo: escribe con la fecha nueva aunque la lista sea igual y la clave queda con la fecha nueva',
      r2.posts.length === 1 && r2.posts[0].body.every((b) => b.fecha === '2026-11-26') && r2.prop.f === '2026-11-26' && r2.prop.h !== huellaAyer, JSON.stringify(r2.prop));
    const r3 = correr(hoja([], '2026-11-27'), { props: st.props });
    check('T30n día nuevo sin procedimientos: no escribe nada y se borra la clave del día anterior', r3.posts.length === 0 && !st.props.PL_PROC_CENSO, JSON.stringify(st.props.PL_PROC_CENSO));
    const muchos = []; for (let i = 0; i < 100; i++) muchos.push(prc('EXT', '26-61' + String(100 + i), 'PACIENTE FICTICIO NUM ' + 'ABCDEFGHIJ'[i % 10] + 'ABCDEFGHIJ'[Math.floor(i / 10)]));
    const r4 = correr(hoja(muchos), {});
    check('T30o 100 procedimientos: como mucho 80 filas por corrida', r4.posts.length === 1 && r4.posts[0].body.length === 80, String(r4.posts[0] && r4.posts[0].body.length));
    const r5 = correr(hoja([prc('3-152', '26-60001', 'PEREZ FICTICIO JUAN'), prc('QX', '26-60001', 'Pérez Ficticio  Juan')]), {});
    check('T30p mismo expediente y mismo nombre (normalizado) dos veces: una sola fila (gana la de más abajo)', r5.posts[0].body.length === 1 && r5.posts[0].body[0].cama === 'QX', JSON.stringify(r5.posts[0].body));
  }

  // 25 nov 2026 (revisión): A2 en otros formatos que la hoja usa; antes caían a «hoy».
  {
    const { sb } = makeSandbox({});
    const f = (a2) => sb.fechaCensoLeida_([['CENSO FICTICIO'], [a2, 'CAMA', 'EXPEDIENTE', 'NOMBRE']], 1);
    const buenos = ['25/11/26', '25-11-2026', '25.11.2026', 'MIÉRCOLES 25/11/2026', 'Miércoles 25 de noviembre de 2026', '25-NOV-2026', ' 2026-11-25 ', 'CENSO 2026-11-25 TURNO MATUTINO', '25 / 11 / 2026'];
    const malos = ['31.02.2026', 'FECHA FICTICIA', '3-152', '25 DE FICTICIO DE 2026', '125/11/2026', ''];
    check('T30q fechaCenso_: «25/11/26», «25-11-2026», «25.11.2026», «MIÉRCOLES 25/11/2026», «25 de noviembre de 2026», «25-NOV-2026» y texto alrededor → 2026-11-25; fecha imposible, cama o texto sin fecha → sin fecha (respaldo)',
      buenos.every((a) => f(a) === '2026-11-25') && malos.every((a) => f(a) === ''),
      JSON.stringify(buenos.concat(malos).map((a) => [a, f(a)])));
  }

  // 25 nov 2026 (revisión): con la fecha de respaldo (A2 sin fecha) la misma lista del día anterior no se vuelve a insertar
  // con la fecha nueva (la hoja no se tocó); una lista distinta sí se escribe; el log lo dice sin datos del paciente.
  {
    const st = { props: {}, fmtReal: true };
    const r1 = correr(hoja(undefined, 'FECHA FICTICIA'), st);
    const hoy = realFmt(new Date());
    const p = JSON.parse(st.props.PL_PROC_CENSO); p.f = '2026-11-01'; p.t -= 24 * 3600000; st.props.PL_PROC_CENSO = JSON.stringify(p);   // «ayer»
    const r2 = correr(hoja(undefined, 'FECHA FICTICIA'), { props: st.props, fmtReal: true });
    check('T30r fecha de respaldo: la primera vez escribe con hoy y lo dice en el log; al día siguiente con la misma lista no escribe nada ni borra la huella',
      r1.posts.length === 1 && r1.posts[0].body.every((b) => b.fecha === hoy) && r1.env.logs.some((l) => /5 filas guardadas con la fecha de hoy \(A2 no trae una fecha/.test(l))
      && r2.posts.length === 0 && JSON.parse(st.props.PL_PROC_CENSO).f === '2026-11-01' && r2.env.logs.some((l) => /la lista es la misma del día anterior/.test(l))
      && !r1.env.logs.concat(r2.env.logs).some((l) => /FICTICI|26-6/.test(l)), JSON.stringify({ a: r1.env.logs, b: r2.env.logs }));
    const r3 = correr(hoja(PROCS.concat([prc('3-153', '26-60005', 'VEGA FICTICIO LUIS')]), 'FECHA FICTICIA'), { props: st.props, fmtReal: true });
    const r4 = correr(hoja(undefined, '2026-11-02'), { props: Object.assign({}, st.props, { PL_PROC_CENSO: JSON.stringify(p) }) });
    check('T30s fecha de respaldo con una lista distinta: escribe las 6 filas con hoy; con A2 legible y la misma lista: escribe con la fecha de A2 (la regla solo aplica al respaldo)',
      r3.posts.length === 1 && r3.posts[0].body.length === 6 && r3.posts[0].body.every((b) => b.fecha === hoy) && JSON.parse(st.props.PL_PROC_CENSO).f === hoy
      && r4.posts.length === 1 && r4.posts[0].body.every((b) => b.fecha === '2026-11-02'), JSON.stringify([r3.posts.length, r4.posts.length]));
  }

  // 25 nov 2026 (revisión): un encabezado con contador o fecha al lado (3+ celdas) cierra PROCEDIMIENTOS.
  {
    const { sb } = makeSandbox({});
    const ing = prc('3-190', '26-69990', 'INGRESO FICTICIO CERRADO');
    const tres = sb.parseCenso_(hoja(PROCS.concat([['', 'INGRESOS', '', '5', '25/11/2026'], ing])));
    const mov = sb.parseCenso_(hoja(PROCS.concat([['', 'MOVIMIENTOS DE CAMAS', '', 'TOTAL: 2', '25/11/2026'], ing])));
    const alta = sb.parseCenso_(hoja(PROCS.concat([['', 'ALTAS', '', '3', '25.11.2026'], ing])));
    const sin = sb.parseCenso_(hoja(null));
    const nombres = (o) => o._procedimientos.map((x) => x.nombre);
    check('T30t encabezado de 3+ celdas (INGRESOS | 5 | fecha; MOVIMIENTOS | TOTAL: 2 | fecha; ALTAS | 3 | fecha) cierra PROCEDIMIENTOS: el paciente de abajo no entra como procedimiento y los pacientes sincronizados no cambian',
      [tres, mov, alta].every((o) => o._procedimientos.length === 5 && nombres(o).indexOf('INGRESO FICTICIO CERRADO') === -1 && JSON.stringify(o) === JSON.stringify(sin)),
      JSON.stringify([tres, mov, alta].map(nombres)));
    // Una fila sin expediente que es un paciente (nombre + dx + especialidad) o un encabezado con texto largo NO cierra la sección.
    const pac = sb.parseCenso_(hoja(PROCS.concat([['', '', '', 'ALTAMIRANO FICTICIO JUAN', '45', 'COLECISTITIS', 'CG'], ['', 'INGRESOS', '', 'PEREZ FICTICIO ANA', 'PENDIENTE CAMA'], ['', 'INGRESOS DE HOY FICTICIOS Y PENDIENTES DE CAMA EN URGENCIAS', '', '5', '25/11/2026'], ing])));
    check('T30u no cierran PROCEDIMIENTOS: un paciente sin expediente (nombre, edad, dx, especialidad), un «INGRESOS» con un nombre al lado, ni un texto largo; la fila de abajo sigue siendo procedimiento',
      pac._procedimientos.length === 6 && nombres(pac)[5] === 'INGRESO FICTICIO CERRADO' && JSON.stringify(pac) === JSON.stringify(sin), JSON.stringify(nombres(pac)));
    const ant = sb.parseCenso_([['CENSO FICTICIO'], H, ['PISO']].concat(piso).concat([['', 'INGRESOS', '', '5', '25/11/2026'], pr('3-191', '26-69991', 'INGRESO FICTICIO PISO')]));
    check('T30v fuera de PROCEDIMIENTOS un encabezado de 3+ celdas sigue sin cambiar la sección (los pacientes sincronizados no cambian respecto a antes)',
      ant.length === 13 && ant.some((x) => x.nombre === 'INGRESO FICTICIO PISO'), String(ant.length));
  }
}

// ── 31) Altas (.docx) del bucket «altas» → Google Drive (25 nov 2026, v3) ─────────────────────────
{
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  // Drive simulado: carpetas y archivos en memoria; registra cada carpeta creada.
  const makeDrive = () => {
    let n = 0;
    const d = { created: [], files: [], byId: {} };
    const iter = (arr) => { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; };
    const mkFolder = (name) => {
      const id = 'fold' + (++n);
      const f = {
        _name: name, _children: [], _files: [], getId: () => id, getName: () => name, isTrashed: () => false,
        getFoldersByName: (nm) => iter(f._children.filter((c) => c._name === nm)),
        getFilesByName: (nm) => iter(f._files.filter((x) => x._name === nm)),
        createFolder: (nm) => { const c = mkFolder(nm); f._children.push(c); d.created.push(nm); return c; },
        createFile: (blob) => {
          if (d.failCreate) throw Object.assign(new Error('cuota FICTICIA'), { name: 'Exception' });
          const fid = 'file' + (++n); let desc = '';
          const file = { _name: blob._name, _type: blob._type, _parent: name, getId: () => fid, getUrl: () => 'https://drive.google.com/file/d/' + fid + '/view',
            setDescription: (x) => { desc = x; return file; }, getDescription: () => desc };
          f._files.push(file); d.files.push(file); return file;
        }
      };
      d.byId[id] = f; return f;
    };
    d.root = mkFolder('Mi unidad');
    d.api = {
      getRootFolder: () => d.root,
      createFolder: (nm) => d.root.createFolder(nm),
      getFolderById: (id) => { if (!d.byId[id]) throw new Error('no existe'); return d.byId[id]; }
    };
    return d;
  };
  const blobResp = (code, bytes) => ({
    getResponseCode: () => code, getContentText: () => '',
    getBlob: () => { const b = { _name: '', _type: '', getBytes: () => bytes, setName: (x) => { b._name = x; return b; }, setContentType: (x) => { b._type = x; return b; } }; return b; }
  });
  const pid = (i) => '00000000-0000-4000-8000-0000000000' + String(10 + i);
  const fila = (i, extra) => Object.assign({ id: 'alta-' + i, patient_id: pid(i), exp: '26-7000' + i, nombre: 'Paciente Ficticio ' + i,
    fecha: '2026-11-21', storage_path: pid(i) + '/2026-11-21_26-7000' + i + '_17000000' + i + '.docx', error: null }, extra || {});
  const correr = (opts) => {
    const st = { props: opts.props || {} };
    const drive = opts.drive || makeDrive();
    const gets = [];
    st.handler = (m, u) => {
      if (m === 'GET' && u.startsWith('/rest/v1/altas_docs')) {
        gets.push(u);
        if (opts.colaFalla) return { code: 503, body: '' };
        const lim = Number((u.match(/limit=(\d+)/) || [])[1] || 0);
        const src = /error=is\.null/.test(u) ? (opts.nuevas || []) : (opts.fallidas || []);
        return { code: 200, body: src.slice(0, lim) };
      }
      return null;
    };
    const env = makeSandbox(st);
    const orig = env.sb.UrlFetchApp.fetch;
    env.sb.UrlFetchApp.fetch = (url, o) => {
      const u = url.replace(/^https?:\/\/[^/]+/, '');
      if (u.startsWith('/storage/v1/object/altas/')) {
        env.calls.push({ m: 'GET', u, h: (o && o.headers) || {} });
        const code = opts.descarga ? opts.descarga(u) : 200;
        return blobResp(code, code === 200 ? [80, 75, 3, 4] : []);
      }
      if (u.startsWith('/rest/v1/altas_docs') && ((o && o.method) || '').toUpperCase() === 'PATCH' && opts.patchFalla) {
        env.calls.push({ m: 'PATCH', u, body: JSON.parse(o.payload) });
        return { getResponseCode: () => 500, getContentText: () => '' };
      }
      return orig(url, o);
    };
    env.sb.DriveApp = drive.api;
    const r = env.sb.pasarAltasADrive_('svc');
    const patches = env.calls.filter((c) => c.m === 'PATCH' && c.u.startsWith('/rest/v1/altas_docs'));
    const descargas = env.calls.filter((c) => c.u.startsWith('/storage/v1/object/altas/'));
    return { r, st, drive, env, patches, descargas, gets };
  };

  // a) Dos altas del mismo mes: raíz y carpeta del mes se crean UNA vez; nombre; PATCH con drive_url; propiedad guardada.
  {
    const x = correr({ nuevas: [fila(1), fila(2)] });
    const f = x.drive.files;
    check('T31a dos altas del mismo mes: «Altas · Piso Libro» y «2026-11» se crean una sola vez, en la raíz de Mi unidad; ALTAS_FOLDER_ID queda guardado',
      JSON.stringify(x.drive.created) === JSON.stringify(['Altas · Piso Libro', '2026-11']) && x.drive.root._children.length === 1
      && x.st.props.ALTAS_FOLDER_ID === x.drive.root._children[0].getId() && f.length === 2 && f.every((y) => y._parent === '2026-11'),
      JSON.stringify({ created: x.drive.created, props: x.st.props }));
    check('T31b nombre del archivo «ALTA <exp> <NOMBRE> <AAAA-MM-DD>.docx», tipo docx y descripción = ruta del objeto',
      f[0]._name === 'ALTA 26-70001 PACIENTE FICTICIO 1 2026-11-21.docx' && f[0]._type === DOCX && f[0].getDescription() === fila(1).storage_path,
      JSON.stringify(f.map((y) => y._name)));
    const p = x.patches;
    check('T31c PATCH por id (solo si sigue sin drive_file_id) con drive_file_id, drive_url, drive_en y error=null; descarga con la service key',
      p.length === 2 && p[0].u.includes('id=eq.alta-1') && p[0].u.includes('drive_file_id=is.null') && p[0].body.drive_file_id === f[0].getId()
      && p[0].body.drive_url === f[0].getUrl() && /^\d{4}-\d{2}-\d{2}T/.test(p[0].body.drive_en) && p[0].body.error === null && 'error' in p[0].body
      && x.descargas.length === 2 && x.descargas[0].u === '/storage/v1/object/altas/' + fila(1).storage_path && x.descargas[0].h.Authorization === 'Bearer svc'
      && x.r.subidas === 2 && x.r.errores === 0, JSON.stringify(p));
    check('T31d el log solo lleva conteos (sin nombres ni expedientes)',
      x.env.logs.some((l) => /Altas a Drive: 2 subidas, 0 con error, de 2 pendientes/.test(l)) && !x.env.logs.some((l) => /FICTICIO|26-7000|alta-1/i.test(l)), JSON.stringify(x.env.logs));
    // Segunda corrida con la propiedad ya guardada: no crea la raíz otra vez; un mes nuevo crea solo su carpeta.
    const y = correr({ nuevas: [fila(3, { fecha: '2026-12-01' })], drive: x.drive, props: x.st.props });
    check('T31e segunda corrida: reusa la raíz por ALTAS_FOLDER_ID y solo crea «2026-12» (mes según la fecha del alta)',
      JSON.stringify(y.drive.created) === JSON.stringify(['Altas · Piso Libro', '2026-11', '2026-12']) && y.drive.files[2]._parent === '2026-12'
      && y.drive.files[2]._name === 'ALTA 26-70003 PACIENTE FICTICIO 3 2026-12-01.docx', JSON.stringify(y.drive.created));
  }

  // b) Fallos por fila: PATCH error corto y sigue con la siguiente.
  {
    const x = correr({ nuevas: [fila(1), fila(2)], descarga: (u) => (u.includes('_26-70001_') ? 404 : 200) });
    const e = x.patches.find((c) => c.u.includes('id=eq.alta-1'));
    const ok = x.patches.find((c) => c.u.includes('id=eq.alta-2'));
    check('T31f descarga 404 → PATCH error «descarga_http_404» (sin datos personales; error permanente: definitiva de una vez, intentos=99) y la siguiente sí sube',
      !!e && e.body.error === 'descarga_http_404' && e.body.intentos === 99 && /^\d{4}-\d{2}-\d{2}T/.test(e.body.ultimo_intento) && Object.keys(e.body).length === 3 && !!ok && !!ok.body.drive_url && x.drive.files.length === 1 && x.r.errores === 1 && x.r.subidas === 1,
      JSON.stringify(x.patches));
    const dr = makeDrive(); dr.failCreate = true;
    const z = correr({ nuevas: [fila(1), fila(2)], drive: dr });
    check('T31g Drive lanza error al crear el archivo → PATCH error «drive_Exception» en cada una, sin el mensaje (error pasajero: intentos + 1 y ultimo_intento)',
      z.patches.length === 2 && z.patches.every((c) => c.body.error === 'drive_Exception' && c.body.intentos === 1 && !!c.body.ultimo_intento && Object.keys(c.body).length === 3), JSON.stringify(z.patches));
    const r = correr({ nuevas: [fila(1, { storage_path: '../otro/x.docx' })] });
    check('T31h ruta rara (..) → error «ruta_invalida» sin descargar', r.descargas.length === 0 && r.patches.length === 1 && r.patches[0].body.error === 'ruta_invalida', JSON.stringify(r.patches));
    // Tope de reintentos (revisión 25 nov 2026): los errores permanentes llegan al tope de una vez; los pasajeros suman 1;
    // las fallidas solo se piden con intentos < 5. Sin esto una fila rota se descargaba cada 5 min para siempre.
    const w = correr({ nuevas: [fila(1), fila(2), fila(3)], descarga: (u) => (u.includes('_26-70001_') ? 400 : u.includes('_26-70002_') ? 503 : 401) });
    const by = (id) => (w.patches.find((c) => c.u.includes('id=eq.' + id)) || {}).body || {};
    const v = correr({ nuevas: [], fallidas: [fila(4, { id: 'f4', error: 'descarga_http_503', intentos: 3 })], descarga: () => 503 });
    check('T31p reintentos: descarga 400 (bucket/objeto inexistente) → definitiva (intentos=99, no se vuelve a pedir); 503 y 401 (pasajero o de la llave) → intentos=1; una fallida con 3 → 4; las fallidas se piden con intentos=lt.99 y select con intentos y ultimo_intento',
      by('alta-1').intentos === 99 && by('alta-2').intentos === 1 && by('alta-3').intentos === 1
      && v.gets.length === 2 && /error=not\.is\.null&intentos=lt\.99/.test(v.gets[1]) && /select=[^&]*intentos,ultimo_intento,creado_en/.test(v.gets[0]) && v.patches.length === 1 && v.patches[0].body.intentos === 4,
      JSON.stringify({ p: w.patches.map((c) => c.body), g: v.gets, v: v.patches.map((c) => c.body) }));
    // Revisión 25 nov 2026 (2.ª vuelta): los pasajeros (Drive, 5xx, 401/403 de la llave) ya no se abandonan por conteo
    // (antes 5 fallos = 25 min y la fila quedaba perdida): espera creciente desde ultimo_intento y tope de 72 h desde creado.
    const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
    // 6 corridas seguidas (cada 5 min) con Drive roto: la fila nunca queda definitiva y solo se reintenta cuando toca.
    const dr6 = makeDrive(); dr6.failCreate = true;
    let row = fila(1, { creado_en: ago(1) }), intentosHechos = 0, minuto = 0;
    for (let i = 0; i < 12; i++, minuto += 5) {
      // la fila como la vería la base en esa corrida (el reloj avanza 5 min por corrida)
      const corrida = correr({ nuevas: row.error ? [] : [row], fallidas: row.error ? [Object.assign({}, row, { ultimo_intento: row.ultimo_min == null ? null : ago(minuto - row.ultimo_min) })] : [], drive: dr6 });
      if (corrida.patches.length) { intentosHechos++; row = Object.assign({}, row, corrida.patches[0].body, { ultimo_min: minuto }); }
    }
    const toca = (r) => correr({ nuevas: [], fallidas: [r], drive: dr6 }).patches.length;
    const q1 = toca(fila(2, { error: 'drive_Exception', intentos: 4, ultimo_intento: ago(30), creado_en: ago(60) }));   // espera 40 min → aún no
    const q2 = toca(fila(2, { error: 'drive_Exception', intentos: 4, ultimo_intento: ago(41), creado_en: ago(60) }));   // ya toca
    const q3 = toca(fila(2, { error: 'drive_Exception', intentos: 30, ultimo_intento: ago(400), creado_en: ago(60) })); // tope de espera 6 h
    const vieja = correr({ nuevas: [], fallidas: [fila(3, { error: 'descarga_http_503', intentos: 8, ultimo_intento: ago(400), creado_en: ago(73 * 60) })], descarga: () => 503 });
    const nueva72 = correr({ nuevas: [fila(5, { creado_en: ago(80 * 60), intentos: 0 })], descarga: () => 401 });
    check('T31q pasajeros sin abandono por conteo: 12 corridas (1 h) con Drive caído → intentos < 99 y con espera creciente (5, 10, 20… min: 4 intentos, no 12); a los 40 min de espera no toca y a los 41 sí; tras 6 h siempre toca; con >72 h desde creado_en (y ≥3 intentos) queda definitiva; una fila vieja nunca intentada no muere al primer 401',
      row.intentos > 0 && row.intentos < 99 && intentosHechos === 4 && q1 === 0 && q2 === 1 && q3 === 1
      && vieja.patches.length === 1 && vieja.patches[0].body.intentos === 99 && nueva72.patches[0].body.intentos === 1,
      JSON.stringify({ row, intentosHechos, q1, q2, q3, v: vieja.patches.map((c) => c.body), n: nueva72.patches.map((c) => c.body) }));
  }

  // c) Tope de 10 por corrida, las más viejas primero; las que ya fallaron van después de las nuevas.
  {
    const muchas = []; for (let i = 0; i < 14; i++) muchas.push(fila(i));
    const x = correr({ nuevas: muchas, fallidas: [fila(9, { id: 'vieja', error: 'descarga_http_404' })] });
    check('T31i tope de 10: 14 nuevas en cola → 10 descargas y 10 PATCH; pide order=creado_en.asc&limit=10 y no consulta las fallidas',
      x.descargas.length === 10 && x.patches.length === 10 && x.gets.length === 1 && /drive_file_id=is\.null/.test(x.gets[0]) && /order=creado_en\.asc&limit=10/.test(x.gets[0]),
      JSON.stringify(x.gets));
    const y = correr({ nuevas: [fila(1), fila(2)], fallidas: [fila(5, { id: 'vieja', error: 'descarga_http_404' })] });
    check('T31j con 2 nuevas, completa con las que ya fallaron (las que llevan más sin intentarse primero, después de las nuevas) y una que se logra limpia el error',
      y.gets.length === 2 && /error=not\.is\.null/.test(y.gets[1]) && /order=ultimo_intento\.asc\.nullsfirst&limit=50/.test(y.gets[1]) && y.patches.length === 3 && y.patches[2].u.includes('id=eq.vieja') && y.patches[2].body.error === null,
      JSON.stringify(y.gets));
  }

  // d) Idempotencia: el archivo quedó en Drive pero el PATCH falló → la siguiente corrida lo reusa, no lo duplica.
  {
    const x = correr({ nuevas: [fila(1)], patchFalla: true });
    const y = correr({ nuevas: [fila(1)], drive: x.drive, props: x.st.props });
    check('T31k PATCH falló tras crear el archivo → error «registro_fallo»; la siguiente corrida reusa ese archivo (sin descargar ni duplicar) y lo registra',
      x.drive.files.length === 1 && x.patches.some((c) => c.body.error === 'registro_fallo')
      && y.descargas.length === 0 && y.drive.files.length === 1 && y.patches.length === 1 && y.patches[0].body.drive_file_id === x.drive.files[0].getId() && y.r.reusadas === 1,
      JSON.stringify({ a: x.patches, b: y.patches }));
  }

  // e) Nunca rompe la sincronización: cola caída, DriveApp roto o ausente, y doSync completo.
  {
    const x = correr({ colaFalla: true });
    check('T31l la cola no se puede leer (HTTP 503) → no lanza, no toca Drive, log sin datos', !!x.r && x.r.errores === 1 && x.drive.created.length === 0
      && x.env.logs.some((l) => /Altas a Drive: no se pudo leer la cola/.test(l)), JSON.stringify(x.env.logs));
    const roto = { getRootFolder: () => { throw new Error('sin permiso FICTICIO'); }, createFolder: () => { throw new Error('x'); }, getFolderById: () => { throw new Error('x'); } };
    let lanzo = false, r2 = null;
    try { r2 = correr({ nuevas: [fila(1)], drive: { api: roto, files: [], created: [] } }).r; } catch (_) { lanzo = true; }
    check('T31m DriveApp sin permiso → la fila se marca con error y la función no lanza', !lanzo && !!r2 && r2.errores === 1 && r2.subidas === 0, String(lanzo));
    const hojaMin = [['CENSO FICTICIO'], ['', 'CAMA', 'EXPEDIENTE', 'NOMBRE', 'EDAD', 'DIAGNÓSTICO', 'ESPECIALIDAD', 'ADSCRITO', 'RESIDENTE', 'INGRESO', 'DÍAS', 'ESTADO'], ['PISO']]
      .concat(Array.from({ length: 12 }, (_, i) => ['', '4-' + (10 + i), '26-8' + (1000 + i), 'NOMBRE FICTICIO ' + i, '40', 'DX', 'CG', 'A', 'R', '', '', 'ESTABLE']));
    const env = makeSandbox({ props: {}, handler: (m, u) => (m === 'GET' && u.startsWith('/rest/v1/altas_docs') ? { code: 200, body: [fila(1)] } : null) });
    env.sb.DriveApp = undefined;
    env.sb.readCensoRows_ = () => hojaMin;
    let llamada = false;
    const real = env.sb.pasarAltasADrive_;
    env.sb.pasarAltasADrive_ = (k) => { llamada = true; return real(k); };
    let err = '', out = null; try { out = env.sb.doSync(); } catch (e) { err = String(e); }
    check('T31n doSync completo llama pasarAltasADrive_ al final y termina bien aunque DriveApp no exista',
      !err && !!out && out.capturados === 12 && llamada, err || JSON.stringify(out));
    const env2 = makeSandbox({ props: {} });
    env2.sb.readCensoRows_ = () => hojaMin;
    env2.sb.pasarAltasADrive_ = () => { throw new Error('boom'); };
    let err2 = ''; try { env2.sb.doSync(); } catch (e) { err2 = String(e); }
    check('T31o aunque pasarAltasADrive_ lanzara, doSync no se rompe y aún reporta la versión', !err2 && env2.calls.some((c) => c.u.startsWith('/rest/v1/rpc/pl_reportar_version')), err2);
  }
}

{
  // Texto suelto en una fila no cambia el nombre de la sección (21 dic 2026; datos ficticios).
  const sb = makeSandbox({ cur: [] }).sb;
  const H = ['CAMA', 'EXPEDIENTE', 'NOMBRE', 'EDAD', 'ESPECIALIDAD'];
  const pr = (c, e, n, esp) => [c, e, n, '40', esp || 'CG'];
  const f = (t) => [t, '', '', '', ''];
  const L = (rows) => sb.parseCenso_([H].concat(rows)).map((p) => p.cama + ':' + p.seccion).join(' ');
  const a = L([pr('3-101', '26-10001', 'UNO FICTICIO'), f('PERSONA FICTICIA SUELTA'), pr('3-102', '26-10002', 'DOS FICTICIO'), f('#REF!'), pr('3-103', '26-10003', 'TRES FICTICIO'),
    f('UCIA'), pr('UCI 1', '26-10004', 'CUATRO FICTICIO'), f('ESTABLE'), pr('UCI 2', '26-10005', 'CINCO FICTICIO'), f('QUIROFANO / RECUPERACION'), pr('RECU 1', '26-10006', 'SEIS FICTICIO')]);
  check('T-SEC1 un nombre, «#REF!» o «ESTABLE» en una celda suelta no se vuelve la sección; las reales sí', a === '3-101:PISO 3-102:PISO 3-103:PISO UCI 1:UCIA UCI 2:UCIA RECU 1:QUIROFANO / RECUPERACION', a);
  const b = L([f('ONCOLOGIA / GINECOLOGIA'), pr('2-010', '26-10007', 'SIETE FICTICIO', 'GO'), pr('2-011', '26-10008', 'OCHO FICTICIO'), f('ALTAS'), pr('3-104', '26-10009', 'NUEVE FICTICIO'), f('TORRE NUEVA'), pr('3-105', '26-10010', 'DIEZ FICTICIO')]);
  check('T-SEC2 quién entra no cambia: otra sala solo nuestros pacientes, ALTAS fuera, y tras un encabezado desconocido los pacientes siguen entrando', b === '2-011:ONCOLOGIA / GINECOLOGIA 3-105:ONCOLOGIA / GINECOLOGIA', b);
  // 22 dic 2026: encabezados reales con otras palabras no heredan el nombre de la sección anterior.
  const malas = ['SEGUNDO PISO', 'TERCER PISO', 'PISO 2°', 'PISO 3ER', 'UNIDAD DE CUIDADOS INTENSIVOS', 'UNIDAD CORONARIA', 'CIRUGIA PEDIATRICA', 'Observación', 'CUIDADOS INTENSIVOS NEONATALES', 'CAMAS CENSABLES', 'CAMAS NO CENSABLES', 'PACIENTES EN URGENCIAS', 'CAMAS EXTRA', 'NEFROLOGIA / HEMODIALISIS']
    .map((t) => [t, L([f('UCIA'), pr('UCI 1', '26-10011', 'ONCE FICTICIO'), f(t), pr('2-101', '26-10012', 'DOCE FICTICIO')])])
    .filter(([t, r]) => r !== 'UCI 1:UCIA 2-101:' + sb.norm_(t));
  check('T-SEC3 «SEGUNDO PISO», «UNIDAD DE CUIDADOS INTENSIVOS», «CIRUGIA PEDIATRICA», «OBSERVACION»… sí son sección', malas.length === 0, JSON.stringify(malas));
  const sueltas = ['DE LA', 'Y', '12', 'PEDIR UNIDAD DE SANGRE', 'SEGUNDO TIEMPO QUIRURGICO', 'PASA A PISO', 'EN OBSERVACION POR FIEBRE'].filter((t) => L([f('UCIA'), f(t), pr('UCI 1', '26-10011', 'ONCE FICTICIO')]) !== 'UCI 1:UCIA');
  check('T-SEC4 las palabras nuevas dentro de una frase suelta no la vuelven sección', sueltas.length === 0, JSON.stringify(sueltas));
  const g = L([f('UCIA'), pr('UCI 1', '26-10015', 'QUINCE FICTICIO'), f('TORRE NUEVA'), pr('3-106', '26-10016', 'DIECISEIS FICTICIO'), pr('UCI 2', '26-10017', 'DIECISIETE FICTICIO')]);
  check('T-SEC5 una cama de piso bajo un título desconocido no hereda la terapia intensiva de arriba', g === 'UCI 1:UCIA 3-106:PISO UCI 2:UCIA', g);
}

console.log("RESULT CENSO-SYNC: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
