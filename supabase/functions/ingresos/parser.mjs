// Nota de ingreso (Google Doc de los R1): partir el documento en notas, encontrar la de cada paciente y sacar la alergia.
// Reglas fijas, sin IA.
export const plano = (s) => String(s || "").toUpperCase().replace(/Ñ/g, "N").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const limpio = (s) => String(s || "").replace(/\r/g, "").replace(/[*_#\\]+/g, "").replace(/[\u00a0\t\u200b\ufeff]/g, " ");
const palabras = (s) => plano(s).replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);

// ¿Mismo apellido o nombre? Tolera una letra de diferencia en palabras de 5 o más.
export function casi(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
}
const VACIAS = new Set(["DE", "DEL", "LA", "LAS", "LOS", "XX", "MA", "M", "J", "Y"]);
export const nombreEn = (nombre, linea) => {
  const t = palabras(nombre).filter((x) => !VACIAS.has(x)), w = palabras(linea);
  return t.length >= 2 && t.every((x) => w.some((y) => casi(x, y)));
};
// «27-12-2026» es una fecha, no el expediente 12-2026.
const EXP = /(?<!\d\s?[-/.]\s?)\b(\d{2})\s?-\s?(\d{4,6})\b(?!\s*[-/])/;
export const expDe = (s) => { const m = plano(s).match(EXP); return m ? m[1] + "-" + m[2].replace(/^0+/, "") : ""; };
const FECHA = /\b(\d{1,2})\s?[./-]\s?(\d{1,2})\s?[./-]\s?(20\d{2}|\d{2})\b/g;
const MES = { ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8, SEP: 9, OCT: 10, NOV: 11, DIC: 12 };
const iso = (d, m, a) => { a = +a < 100 ? 2000 + +a : +a; const x = new Date(Date.UTC(a, m - 1, d)); return x.getUTCDate() === +d && x.getUTCMonth() === m - 1 ? x.toISOString().slice(0, 10) : ""; };
export const fechas = (s) => {
  const r = [];
  for (const m of s.matchAll(FECHA)) { const f = iso(m[1], m[2], m[3]); if (f) r.push(f); }
  for (const m of plano(s).matchAll(/\b(\d{1,2}) (?:DE )?(ENE|FEB|MAR|ABR|MAY|JUN|JUL|AGO|SEP|OCT|NOV|DIC)[A-Z]* (?:DE |DEL )?(20\d{2})\b/g)) { const f = iso(m[1], MES[m[2]], m[3]); if (f) r.push(f); }
  return r;
};
const dias = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);

const esCabeza = (l) => {
  if (l.length > 280) return false;
  const p = plano(l).trim();
  if (/^(PACIENTE )?NOMBRE( DEL PACIENTE)?\s*:/.test(p)) return true;
  if (/^(PACIENTE (MASC|FEM)|SE TRATA)/.test(p)) return false;
  const n = [/\bEDAD\b|\b\d{1,3}\s*(ANOS|A)\b/, /\bF\.?N\.?\b|NACIMIENTO/, /\bEXP|\bREG\b|REGISTRO/, /\bCURP\b/].filter((x) => x.test(p)).length;
  return n >= 2 || (n === 1 && /\||\sI\s/.test(l));
};
const esTitulo = (l) => /^\W*NOTA DE\s+INGRESO/.test(plano(l));

export function partir(texto) {
  const L = limpio(texto).split("\n"), r = [];
  let titulo = "";
  for (let i = 0; i < L.length; i++) {
    if (L[i].length < 40 && !/[A-Z]{4}/.test(plano(L[i]).replace(/DICIEMBRE|NOVIEMBRE|ENERO/, ""))) { const f = fechas(L[i]); if (f.length) titulo = f[0]; }
    if (!esCabeza(L[i])) continue;
    let j = i + 1;
    // El encabezado puede ocupar varios renglones (nombre, registro, fecha): son de la misma nota.
    while (j < L.length && j < i + 8 && (!L[j].trim() || (L[j].length < 140 && !/^\s*PACIENTE|ANTECEDENTE|MOTIVO/.test(plano(L[j])) && !esTitulo(L[j])))) j++;
    const ini = j;
    while (j < L.length && !esTitulo(L[j]) && !esCabeza(L[j])) j++;
    const cab = L.slice(i, ini).join(" | "), cuerpo = L.slice(ini, j).join("\n").trim();
    if (cuerpo.length > 300) {
      const sinFn = cab.replace(/(F\.?\s?N\.?|NACIMIENTO)\s*:?\s*\d{1,2}\s?[./-]\s?\d{1,2}\s?[./-]\s?\d{2,4}/gi, " ");
      const edad = plano(cab).match(/\b(\d{1,3})\s*(?:ANOS|A)\b/) || plano(cab).match(/EDAD\s*:?\s*(\d{1,3})/);
      r.push({ cab, cuerpo, exp: expDe(sinFn), expTxt: (sinFn.match(EXP) || [""])[0], edad: edad ? +edad[1] : null, fecha: fechas(sinFn).filter((f) => f > "2024")[0] || titulo });
    }
    i = j - 1;
  }
  return r;
}

// Etiquetas que abren sección, estén al inicio del renglón o a media línea.
const ETQ = [
  ["no", "ANTECEDENTES? (?:PERSONALES )?NO PATOLOGICOS|APNP"], ["fam", "ANTECEDENTES? HEREDO ?-?FAMILIARES|AHF"],
  ["app", "ANTECEDENTES? PERSONALES PATOLOGICOS|ANTECEDENTES DE IMPORTANCIA|APP"], ["cron", "CRONICO ?-? ?DEGENERATIV[OA]S|ENFERMEDADES CRONICAS|MEDICOS"],
  ["qx", "(?:ANTECEDENTES )?QUIRURGICOS"], ["onco", "ONCOLOGICOS"], ["hosp", "HOSPITALIZACION(?:ES)?(?: PREVIAS)?"], ["trauma", "TRAUMATOLOGICOS|TRAUMATICOS|TRAUMATISMOS"],
  ["transf", "(?:HEMO)?TRANSFUSION(?:AL)?(?:ES)?"], ["alerg", "ALERGIAS|ALERGICOS"], ["tox", "TOXICOMANIAS|TABAQUISMO, ALCOHOLISMO Y OTRAS SUSTANCIAS"], ["farm", "FARMACOS|MEDICAMENTOS"],
  ["go", "(?:ANTECEDENTES )?GINECO ?-?OBSTETRICOS|AGO"], ["motivo", "MOTIVO DE (?:CONSULTA|INGRESO|INTERCONSULTA)"], ["pa", "(?:EVOLUCION DEL )?PADECIMIENTO ACTUAL"],
  ["antqx", "ANTECEDENTE QUIRURGICO Y HALLAZGOS[^:\\n]{0,60}"], ["sv", "SIGNOS VITALES[^:\\n]{0,50}|SOMATOMETRIA"], ["ef", "EXPLORACION FISICA|EF"],
  ["labs", "LAB(?:ORATORIO|ORATORIALE)?S?(?: PREVIOS)?\\s?(?:[(]?[\\d][^:\\n]{0,40}|[(][^:\\n]{0,40}[)])?|BIOMETRIA HEMATICA|QUIMICA SANGUINEA|GASOMETRIA(?: ARTERIAL| VENOSA)?|(?:TIEMPOS DE )?COAGULACION|EXAMEN GENERAL DE ORINA|EGO"],
  ["img", "(?:ESTUDIOS DE )?(?:IMAGEN|IMAGENOLOGIA|GABINETE)|(?:USG|TAC|TC|RX|RADIOGRAFIA|ULTRASONIDO|TOMOGRAFIA|ANGIOTAC|DOPPLER)\\b[^:\\n]{0,90}"],
  ["dx", "IDX|(?:IMPRESION(?:ES)? DIAGNOSTICAS?|DIAGNOSTICOS?)(?: [(]?IDX[)]?)?"], ["plan", "(?:PLAN Y ANALISIS|ANALISIS Y PLAN|ANALISIS|PLAN|COMENTARIO ACADEMICO)"], ["pron", "PR?ONOSTICO|CONDICION"],
];
const RX = new RegExp("(^|\\n[ \\t•●\\-–oO]*|[.;,] ?[\\-•]? ?| {2,})(?:" + ETQ.map(([k, p]) => `(?<${k}>${p})`).join("|") + ")[ \\t]*:[ \\t]*", "g");

export function secciones(cuerpo) {
  const p = [...cuerpo].map((c) => plano(c).slice(0, 1) || " ").join(""), t = [...cuerpo], H = [], S = {};
  for (const m of p.matchAll(RX)) {
    const fin = m.index + m[0].length;
    const k = Object.keys(m.groups).find((x) => m.groups[x] !== undefined);
    const et = t.slice(m.index + m[1].length, fin).join("").replace(/[:\s]+$/, "").trim();
    H.push({ k, et, ini: m.index + m[1].length, fin });
  }
  H.forEach((h, i) => {
    const x = t.slice(h.fin, H[i + 1] ? H[i + 1].ini : t.length).join("").replace(/\s*[-•●]\s*$/, "").trim();
    if (x) (S[h.k] = S[h.k] || []).push(h.k === "img" && !/^(ESTUDIOS|IMAGEN|GABINETE)/i.test(plano(h.et)) ? h.et + ": " + x : x);
  });
  S.antes = H.length ? t.slice(0, H[0].ini).join("").trim() : "";
  return S;
}
const una = (a) => (a || []).join(" ").replace(/^\s*[-•●]\s*/gm, "").replace(/\s+/g, " ").replace(/ ([.,;])/g, "$1").replace(/[\s.,;:-]+$/, "").trim().toUpperCase();
const frases = (s) => s.split(/(?<=[^\d\s]{2}[.;])\s+|(?<=\d[.;])\s+(?=[A-ZÁÉÍÓÚÑ])/).map((x) => x.trim()).filter(Boolean);
// ¿El texto solo dice «interrogados y negados»? Tiene que negar con todas sus letras y no traer ninguna otra palabra.
export const negado = (s) => /NEGAD|NIEGA|NINGUN/.test(plano(s)) && !/\bNO (NIEGA|NEGAD)/.test(plano(s)) && !palabras(s).filter((w) => !/^(INTERROGAD[OA]S?|PREGUNTAD[OA]S?|NEGAD[OA]S?|NIEGA|REFIERE|REFERID[OA]S?|SIN|NO|NINGUN[OA]?|ANTECEDENTES?|PATOLOGICOS?|IMPORTANCIA|AL|MOMENTO|DEL|DE|LA|EL|SU|INTERROGATORIO|PACIENTE|POR|PARTE|PREVI[OA]S?|EN|NOTA|Y|O|A|DOCUMENTAD[OA]S?|CONOCID[OA]S?|ALERGIAS?|ALERGICOS?|TOXICOMANIAS?|TRANSFUSION(?:ES|AL|ALES)?|TRAUMATI(?:SMOS|COS)|QUIRURGICOS?|HOSPITALIZACION(?:ES)?|ENFERMEDADES|CRONICO|DEGENERATIV[OA]S?|CRONICAS?|TABAQUISMO|ALCOHOLISMO|ETILISMO|DROGAS|OTRAS|SUSTANCIAS|CONSUMO|RESTO|MEDICAMENTOSAS?|PREVIAMENTE)$/.test(w)).length;
// Renglón de alergias, por regla fija. Ante la duda copia lo que dice la nota; nunca supone que las niega.
export function alergia(cuerpo) {
  let al = una(secciones(cuerpo).alerg);
  if (!al) al = frases(una([cuerpo])).flatMap((f) => f.split(/\s(?=[A-Z]{1,2}: )/)).filter((f) => /AL[EÉ]RGI/.test(f)).map((f) => f.replace(/^[A-Z]{1,2}: /, "").replace(/[.\s]+$/, ""))[0] || "";
  if (!al) return "ALERGIAS: LA NOTA NO LAS MENCIONA";
  // Lo que sigue en el renglón (tabaquismo, padecimiento…) ya es otro tema; la reacción sí se conserva.
  const fr = frases(al), otro = fr.findIndex((x, i) => i && /^(PACIENTE|PADECIMIENTO|TABAQ|ALCOHOL|TOXICO|CONSUMO|TRAUMA|TRANSF|QUIRUR|GRUPO|CARDIO|RESTO|HOSPITAL)/.test(plano(x)));
  if (otro > 0) al = fr.slice(0, otro).join(" ").replace(/[.\s]+$/, "");
  if (/^NIEGA [^.;:]*\bALERGIAS( MEDICAMENTOSAS)?( CONOCIDAS)?$/.test(plano(al)) && !/EXCEPTO|SALVO|PERO|REFIERE|POSITIV/.test(plano(al))) return "NIEGA ALERGIAS";
  if (/(NO DOCUMENTAD[OA]S|SIN ESPECIFICACION[A-Z ]*)$/.test(plano(al))) return "ALERGIAS: NO DOCUMENTADAS";
  if (/DESCONOCID/.test(plano(al)) && palabras(al).length < 5) return "ALERGIAS: DESCONOCIDAS";
  return negado(al) ? "NIEGA ALERGIAS" : "ALERGIAS: " + al.replace(/^ALERGIAS?:?\s*/, "");
}
const NO_VAN = /^(NCX|URO)/;
// Decide qué nota es de cada paciente. estado: ok | sin_nota | previa | revisar
// Sin fecha de ingreso en el censo cuenta el día (hora de México) en que el paciente apareció en la app.
const entrada = (p) => p.ingreso || (p.created_at ? new Date(Date.parse(p.created_at) - 6 * 36e5).toISOString().slice(0, 10) : null);
export function cruzar(pacientes, notas) {
  const P = pacientes.filter((p) => p.nombre && !String(p.esp || "").split(/[/+, ]+/).some((e) => NO_VAN.test(plano(e))));
  const r = P.map((p) => {
    const c = notas.filter((n) => nombreEn(p.nombre, n.cab));
    if (!c.length) return { p, estado: "sin_nota" };
    const de = c.filter((n) => n.fecha && dias(n.fecha, entrada(p)) >= -4 && dias(n.fecha, entrada(p)) <= 2).sort((a, b) => a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : notas.indexOf(b) - notas.indexOf(a));
    if (!de.length) return { p, estado: "previa", nota: c[c.length - 1] };
    const n = de[0], ex = expDe(p.exp), ed = n.edad == null || !+p.edad || Math.abs(n.edad - +p.edad) <= 1;
    if (n.exp ? n.exp !== ex : !ed || n.edad == null) return { p, estado: "revisar", nota: n, porque: n.exp ? `expediente ${n.expTxt} en la nota y ${p.exp} en el censo` : "la nota no trae expediente y la edad no coincide" };
    return { p, estado: "ok", nota: n };
  });
  // Una misma nota no puede ser de dos pacientes.
  r.forEach((x) => { if (x.estado === "ok" && r.some((y) => y !== x && y.nota === x.nota)) { x.dup = true; } });
  r.forEach((x) => { if (x.dup) { x.estado = "revisar"; x.porque = "la nota encaja con dos pacientes"; delete x.dup; } });
  return r;
}
