// Nota de ingreso (Google Doc de los R1) → cajas APP y PA de la ficha.
// Reglas fijas, sin IA: solo copia lo que la nota dice; quita relleno, nunca agrega datos.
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
export const expDe = (s) => { const m = plano(s).match(/\b(\d{2})\s?-\s?(\d{4,6})\b(?!\s*[-/])/); return m ? m[1] + "-" + m[2].replace(/^0+/, "") : ""; };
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
      r.push({ cab, cuerpo, exp: expDe(sinFn), expTxt: (sinFn.match(/\b\d{2}\s?-\s?\d{4,6}\b/) || [""])[0], edad: edad ? +edad[1] : null, fecha: fechas(sinFn).filter((f) => f > "2024")[0] || titulo });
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
// ¿El texto solo dice «interrogados y negados»? Si queda cualquier otra palabra, se conserva entero.
export const negado = (s) => !palabras(s).filter((w) => !/^(INTERROGAD[OA]S?|PREGUNTAD[OA]S?|NEGAD[OA]S?|NIEGA|REFIERE|REFERID[OA]S?|SIN|NO|NINGUN[OA]?|ANTECEDENTES?|PATOLOGICOS?|IMPORTANCIA|AL|MOMENTO|DEL|DE|LA|EL|SU|INTERROGATORIO|PACIENTE|POR|PARTE|PREVI[OA]S?|EN|NOTA|Y|O|A|DOCUMENTAD[OA]S?|CONOCID[OA]S?|ALERGIAS?|ALERGICOS?|TOXICOMANIAS?|TRANSFUSION(?:ES|AL|ALES)?|TRAUMATI(?:SMOS|COS)|QUIRURGICOS?|HOSPITALIZACION(?:ES)?|ENFERMEDADES|CRONICO|DEGENERATIV[OA]S?|CRONICAS?|TABAQUISMO|ALCOHOLISMO|ETILISMO|DROGAS|OTRAS|SUSTANCIAS|CONSUMO|RESTO)$/.test(w)).length;
const REPITE = /^(POR|SECUNDARIAS? A|RELACIONADAS? (CON|A)|DEBIDO A)?\s*(LOS |LAS )?(EVENTOS?|ANTECEDENTES?|PROCEDIMIENTOS?|MOTIVOS?|CIRUGIAS?)( QUIRURGICOS?)?( PREVIAMENTE| ANTES| YA)? (MENCIONAD|DESCRIT|COMENTAD|REFERID)[OA]S?( ANTERIORMENTE| PREVIAMENTE)?$/;

export function armarApp(S, cuerpo) {
  const r = [];
  let al = una(S.alerg);
  if (!al) al = frases(una([cuerpo])).flatMap((f) => f.split(/\s(?=[A-Z]{1,2}: )/)).filter((f) => /AL[EÉ]RGI/.test(f)).map((f) => f.replace(/^[A-Z]{1,2}: /, "").replace(/[.\s]+$/, ""))[0] || "";
  if (!al) r.push("ALERGIAS: LA NOTA NO LAS MENCIONA");
  else if (/DESCONOCID/.test(plano(al)) && palabras(al).length < 5) r.push("ALERGIAS: DESCONOCIDAS");
  else r.push(negado(al) ? "NIEGA ALERGIAS" : "ALERGIAS: " + al.replace(/^ALERGIAS?:?\s*/, ""));
  const pon = (k, et) => { const x = una(S[k]); if (x && !negado(x) && !REPITE.test(plano(x))) r.push(et + x); };
  const cr = una(S.cron);
  if (cr) r.push(negado(cr) ? "NIEGA CRÓNICOS" : "CRÓNICOS: " + cr);
  const suelto = una(S.app); if (suelto && !negado(suelto) && suelto.length > 12) r.push(suelto);
  pon("farm", "FÁRMACOS: "); pon("onco", "ONCOLÓGICOS: "); pon("qx", "QX: "); pon("hosp", "HOSPITALIZACIONES: "); pon("trauma", "TRAUMA: "); pon("transf", "TRANSFUSIONES: "); pon("go", "GO: ");
  const tx = una(S.tox);
  if (tx && !negado(tx)) r.push("TOXICOMANÍAS: " + tx);
  else {
    const f = frases(una(S.no)).filter((x) => /TABAQ|TABACO|ALCOHOL|ETILI|TOXICOM|CRISTAL|MARIHUANA|CIGARR/.test(plano(x)) && !negado(x));
    if (f.length) r.push("TOXICOMANÍAS: " + f.join(" ").replace(/[.\s]+$/, ""));
  }
  return r.join("\n");
}
const RELLENO = [
  /^(SE TRATA DE )?(UN |UNA )?PACIENTE (MASCULINO|FEMENIN[OA])( DE( LA)? [A-ZÁÉÍÓÚ0-9]+( [A-ZÁÉÍÓÚ]+)? D[ÉE]CADA DE LA VIDA| DE \d+ AÑOS( DE EDAD)?)?,?\s*/,
  /^(EL |LA )?(CUAL |QUIEN |QUE )?(REFIERE )?(INICIA|COMIENZA)( CON)? (SU )?(PADECIMIENTO|CUADRO)( ACTUAL)?( CL[ÍI]NICO)?,?\s*/, /^QUIEN\s+/,
];
const NORMAL = /^(PACIENTE )?(SE ENCUENTRA )?(CONSCIENTE|CONCIENTE|ALERTA|ORIENTAD|TRANQUIL|NEUROLOGICAMENTE INTEGR|NORMOCEFAL|CABEZA NORMO|CRANEO (NORMO|Y CUELLO SIN|SIN)|PUPILAS ISO|MUCOSAS (CON ADEC|HIDRAT|ORALES HID)|ADECUADA (COLORACION|HIDRAT)|CUELLO (CILIND|SIN|MOVIL|CENTRAL|CORTO SIN)|TORAX (ANTERIOR |POSTERIOR )?(CON (ADECUAD|MOVIMIENTOS|RUIDOS CARDIACOS RITM)|NORMOLINEO|SIN)|CAMPOS PULMONARES (BIEN|LIMPIOS|CON ADEC|SIN)|(PRECORDIO|RUIDOS CARDIACOS|AREA CARDIACA) (RITMIC|CON|SIN|DE ADEC)|EXTREMIDADES (INTEGRAS|SUPERIORES E INFERIORES (SIN|INTEG)|SIMETRICAS|SIN|TORACICAS Y PELVICAS (INTEG|SIN))|GENITALES (DIFERIDOS|DE ACUERDO|SIN)|TACTO RECTAL DIFERIDO)/;
const RARO = /(DISMINUID|AUMENTAD|AUSEN|DOLOR|HERIDA|LESION|EDEMA|ICTER|TAQUI|HIPO[A-Z]|CREPIT|ESTERTOR|SIBIL|SANGR|FRACTUR|PALID|SOMNOL|DESORIENT|DISNEA|NECRO|SECRE|SONDA|DRENAJE|CATETER|MASA|TUMOR|ENFISEMA|AMPUTA|ULCER|EQUIMO|ESCORIA|DEFORM|RETARD|GLASGOW 1[0-4]|\+\/)/;
export function exploracion(s) {
  return frases(s).filter((f) => { const p = plano(f); return !(NORMAL.test(p) && !RARO.test(p.replace(/(SIN|NO|NIEGA|NI)( [A-Z]+){0,3} (DOLOR|EDEMA|LESION|HERIDA|MASA|SANGR|DISNEA|ESTERTOR|SIBIL|CREPIT|FRACTUR|TUMOR|SECRE)[A-Z]*/g, ""))); }).join(" ");
}
const sinRelleno = (s) => { let x = s; for (const r of RELLENO) x = x.replace(r, ""); return x.length > 40 ? x : s; };
export function armarPa(S, fecha) {
  const f = fecha ? fecha.slice(8, 10) + "." + fecha.slice(5, 7) + "." + fecha.slice(2, 4) + ": " : "";
  const pa = una(S.pa) || una(S.motivo) || una([S.antes]);
  if (pa.length < 40) return "";
  const r = [f + sinRelleno(pa)];
  if (S.antqx) r.push("CIRUGÍA PREVIA AL INGRESO: " + una(S.antqx));
  const sv = una(S.sv), ef = exploracion(una(S.ef)), im = una(S.img);
  if (sv && /\d/.test(sv)) r.push("SV AL INGRESO: " + sv);
  if (ef) r.push("EF: " + ef);
  if (im && !negado(im) && !/^(PENDIENTES?|SIN (ESTUDIOS|REPORTE))/.test(im)) r.push("IMAGEN: " + im);
  return r.join("\n").trim();
}
const NO_VAN = /^(NCX|URO)/;
// Decide qué nota es de cada paciente. estado: ok | sin_nota | previa | revisar
export function cruzar(pacientes, notas) {
  const P = pacientes.filter((p) => p.nombre && !String(p.esp || "").split(/[/+, ]+/).some((e) => NO_VAN.test(plano(e))));
  const r = P.map((p) => {
    const c = notas.filter((n) => nombreEn(p.nombre, n.cab));
    if (!c.length) return { p, estado: "sin_nota" };
    const de = c.filter((n) => n.fecha && dias(n.fecha, p.ingreso) >= -4 && dias(n.fecha, p.ingreso) <= 2).sort((a, b) => a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : notas.indexOf(b) - notas.indexOf(a));
    if (!de.length) return { p, estado: "previa", nota: c[c.length - 1] };
    const n = de[0], ex = expDe(p.exp), ed = n.edad == null || !+p.edad || Math.abs(n.edad - +p.edad) <= 1;
    if (n.exp ? n.exp !== ex : !ed || n.edad == null) return { p, estado: "revisar", nota: n, porque: n.exp ? `expediente ${n.expTxt} en la nota y ${p.exp} en el censo` : "la nota no trae expediente y la edad no coincide" };
    return { p, estado: "ok", nota: n };
  });
  // Una misma nota no puede ser de dos pacientes.
  r.forEach((x) => { if (x.estado === "ok" && r.some((y) => y !== x && y.nota === x.nota)) { x.dup = true; } });
  r.forEach((x) => { if (x.dup) { x.estado = "revisar"; x.porque = "la nota encaja con dos pacientes"; delete x.dup; } });
  r.forEach((x) => { if (x.estado === "ok") { const S = secciones(x.nota.cuerpo); x.app = armarApp(S, x.nota.cuerpo); x.pa = armarPa(S, x.nota.fecha); } });
  return r;
}
