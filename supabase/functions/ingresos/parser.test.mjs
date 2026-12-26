// Pacientes inventados. Correr: node --test supabase/functions/ingresos/parser.test.mjs
import test from "node:test"; import assert from "node:assert/strict";
import { partir, cruzar, negado, casi } from "./parser.mjs";
const nota = (cab, alerg = "INTERROGADOS Y NEGADOS", mas = "") => `NOTA DE INGRESO A CIRUGÍA GENERAL
${cab}
ACUDE POR DOLOR.
ANTECEDENTES PERSONALES PATOLÓGICOS:
- CRÓNICO DEGENERATIVOS: DIABETES TIPO 2 EN TRATAMIENTO CON METFORMINA
- QUIRÚRGICOS: INTERROGADOS Y NEGADOS
- ALÉRGICOS: ${alerg}
PADECIMIENTO ACTUAL: PACIENTE FEMENINO DE 50 AÑOS QUIEN INICIA HACE DOS DÍAS CON DOLOR EN FOSA ILIACA DERECHA, NÁUSEA Y VÓMITO EN TRES OCASIONES.
EXPLORACIÓN FÍSICA: PACIENTE CONSCIENTE Y ORIENTADA. ABDOMEN CON DOLOR A LA PALPACIÓN EN FOSA ILIACA DERECHA. ${mas}
IDX: APENDICITIS AGUDA
`;
const p = (o) => ({ cama: "9-901", nombre: "ANA PRUEBA FICTICIA", exp: "26-90001", edad: "50", esp: "CG", ingreso: "2026-12-25", ...o });
const cab = (o = {}) => `${o.n || "PRUEBA FICTICIA ANA"} | EDAD 50 AÑOS | FN: 01/02/1976 | EXP: ${o.e || "26-90001"} | FECHA: ${o.f || "25/12/2026"}`;
const uno = (pac, txt) => cruzar([].concat(pac), partir(txt))[0];
test("nombre volteado, mismo expediente y fecha: llena APP y PA", () => {
  const r = uno(p(), nota(cab()));
  assert.equal(r.estado, "ok"); assert.match(r.app, /^NIEGA ALERGIAS\nCRÓNICOS: DIABETES/); assert.doesNotMatch(r.app, /QX/);
  assert.match(r.pa, /^25\.12\.26: .*FOSA ILIACA DERECHA/); assert.match(r.pa, /EF: ABDOMEN CON DOLOR/);
});
test("la alergia va completa y primero", () => assert.match(uno(p(), nota(cab(), "PENICILINA, CON URTICARIA")).app, /^ALERGIAS: PENICILINA, CON URTICARIA/));
test("«negados excepto» no se toma como negado", () => assert.equal(negado("INTERROGADOS Y NEGADOS EXCEPTO SULFAS"), false));
test("expediente distinto: no llena, pide revisar", () => { const r = uno(p(), nota(cab({ e: "26-90002" }))); assert.equal(r.estado, "revisar"); assert.equal(r.pa, undefined); });
test("nota de otro internamiento: no llena", () => assert.equal(uno(p(), nota(cab({ f: "03/12/2026" }))).estado, "previa"));
test("de dos notas toma la más reciente", () => assert.equal(uno(p(), nota(cab({ f: "23/12/2026" })) + nota(cab())).nota.fecha, "2026-12-25"));
test("un homónimo parcial no cuenta", () => assert.equal(uno(p({ nombre: "ANA PRUEBA DISTINTA" }), nota(cab())).estado, "sin_nota"));
test("NCX y URO quedan fuera", () => assert.equal(cruzar([p({ esp: "NCX" }), p({ esp: "URO" })], partir(nota(cab()))).length, 0));
test("una nota no puede ser de dos pacientes", () => assert.ok(cruzar([p(), p({ cama: "9-902" })], partir(nota(cab()))).every((x) => x.estado === "revisar")));
test("casi: una letra de diferencia", () => { assert.ok(casi("FICTICIA", "FICTISIA")); assert.ok(!casi("LUIS", "LUZ")); });
