// Pacientes inventados. Correr: node --test supabase/functions/ingresos/parser.test.mjs
import test from "node:test"; import assert from "node:assert/strict";
import { partir, cruzar, negado, casi, alergia } from "./parser.mjs";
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
test("nombre volteado, mismo expediente y fecha: es su nota", () => { const r = uno(p(), nota(cab())); assert.equal(r.estado, "ok"); assert.equal(alergia(r.nota.cuerpo), "NIEGA ALERGIAS"); });
test("la alergia va completa", () => assert.equal(alergia(nota("X", "PENICILINA, CON URTICARIA")), "ALERGIAS: PENICILINA, CON URTICARIA"));
test("«refiere alergias» o «no interrogados» no es negar", () => { assert.equal(negado("REFIERE ALERGIAS"), false); assert.equal(negado("NO INTERROGADOS"), false); assert.equal(negado("NO NEGADAS"), false); });
test("«negados excepto» no se toma como negado", () => assert.equal(negado("INTERROGADOS Y NEGADOS EXCEPTO SULFAS"), false));
test("expediente distinto: no llena, pide revisar", () => { const r = uno(p(), nota(cab({ e: "26-90002" }))); assert.equal(r.estado, "revisar"); });
test("nota de otro internamiento: no llena", () => assert.equal(uno(p(), nota(cab({ f: "03/12/2026" }))).estado, "previa"));
test("de dos notas toma la más reciente", () => assert.equal(uno(p(), nota(cab({ f: "23/12/2026" })) + nota(cab())).nota.fecha, "2026-12-25"));
test("un homónimo parcial no cuenta", () => assert.equal(uno(p({ nombre: "ANA PRUEBA DISTINTA" }), nota(cab())).estado, "sin_nota"));
test("NCX y URO quedan fuera", () => assert.equal(cruzar([p({ esp: "NCX" }), p({ esp: "URO" })], partir(nota(cab()))).length, 0));
test("una nota no puede ser de dos pacientes", () => assert.ok(cruzar([p(), p({ cama: "9-902" })], partir(nota(cab()))).every((x) => x.estado === "revisar")));
test("casi: una letra de diferencia", () => { assert.ok(casi("FICTICIA", "FICTISIA")); assert.ok(!casi("LUIS", "LUZ")); });
test("la alergia no arrastra el tema siguiente y conserva la reacción", () => {
  assert.equal(alergia(nota("X", "PENICILINA. CON URTICARIA. TABAQUISMO POSITIVO.")), "ALERGIAS: PENICILINA. CON URTICARIA");
  assert.equal(alergia(nota("X", "NIEGA ACCIDENTES Y ALERGIAS")), "NIEGA ALERGIAS");
  assert.match(alergia(nota("X", "NIEGA FRACTURAS, PERO REFIERE ALERGIAS")), /REFIERE/);
});
test("sin fecha de ingreso en el censo cuenta el día en que apareció, en hora de México", () => {
  const s = (created_at, f) => uno(p({ ingreso: null, created_at }), nota(cab({ f }))).estado;
  assert.equal(s("2026-12-26T07:10:00Z", "25/12/2026"), "ok");
  assert.equal(s("2026-12-28T05:00:00Z", "29/12/2026"), "ok"); // aquí todavía es 27
  assert.equal(s("2026-12-27T05:00:00Z", "29/12/2026"), "previa"); // aquí todavía es 26
  assert.equal(s("2027-01-20T18:00:00Z", "25/12/2026"), "previa");
});
test("una fecha con guiones no es un expediente", () => {
  const c = "PRUEBA FICTICIA ANA | 50 AÑOS | FN 01/02/1976 | 25-12-2026  01:30 HRS";
  const r = uno(p(), nota(c)); assert.equal(r.estado, "ok"); assert.equal(r.nota.exp, ""); assert.equal(r.nota.fecha, "2026-12-25");
  assert.equal(uno(p({ edad: "30" }), nota(c)).estado, "revisar");
  assert.equal(uno(p(), nota("PRUEBA FICTICIA ANA | 50 AÑOS | 25-12-2026 | EXP: 26-90001")).nota.exp, "26-90001");
});
