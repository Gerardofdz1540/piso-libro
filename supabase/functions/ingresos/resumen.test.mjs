// Pacientes inventados. Correr: node --test supabase/functions/ingresos/resumen.test.mjs
import test from "node:test"; import assert from "node:assert/strict";
import { anonimo, revisar, cajas } from "./resumen.mjs";
const N = `ANTECEDENTES PERSONALES NO PATOLÓGICOS: ORIGINARIA Y RESIDENTE DE LEÓN, GUANAJUATO, CATÓLICA, TABAQUISMO POSITIVO 5 CIGARROS AL DÍA.
ALÉRGICOS: PENICILINA
PADECIMIENTO ACTUAL: ANA FICTICIA, FN 01/02/1976, EXP 26-90001, TEL 477 000 0000, INICIA HACE 2 DÍAS CON DOLOR. LEUCOCITOS 12,300. VALORADA POR DR INVENTADO.
DR INVENTADO MBCG | DRA PRUEBA R3CG`;
test("no sale nada que identifique y queda lo clínico", () => {
  const t = anonimo(N, "PRUEBA FICTICIA ANA");
  assert.doesNotMatch(t, /ANA\b|FICTICIA|1976|90001|477|INVENTADO|LEÓN|CATÓLICA/); assert.match(t, /TABAQUISMO POSITIVO 5 CIGARROS/); assert.match(t, /HACE 2 DÍAS CON DOLOR/); assert.match(t, /PENICILINA/);
});
const pa = "INICIA HACE 2 DÍAS CON DOLOR EN FOSA ILIACA DERECHA, SIN FIEBRE. LABS: LEUCOCITOS 12300.";
test("acepta cifras de la nota y rechaza las inventadas", () => {
  assert.deepEqual(revisar({ app: ["TOXICOMANÍAS: TABAQUISMO 5 CIGARROS AL DÍA"], pa }, N), []);
  assert.match(revisar({ app: [], pa: pa + " HB 7.1" }, N)[0], /7\.1/);
  assert.deepEqual(revisar({ app: [], pa: pa + " HCO3, PCO2 Y O2 NORMALES" }, N), []);
});
test("la alergia sale de la nota, no de la IA, y va primero", () => {
  const c = cajas({ app: ["NIEGA ALERGIAS", "Niega crónicos"], pa }, { cuerpo: N, fecha: "2026-12-25" });
  assert.equal(c.app, "ALERGIAS: PENICILINA\nNIEGA CRÓNICOS"); assert.match(c.pa, /^25\.12\.26: INICIA/);
});
test("un número escrito con letra o en romanos en la nota cuenta", () => {
  const n = "INICIA HACE TRES DÍAS CON DOLOR. COLANGITIS GRADO II.", x = "INICIA HACE 3 DÍAS CON DOLOR EN HIPOCONDRIO DERECHO. COLANGITIS GRADO 2.";
  assert.deepEqual(revisar({ app: [], pa: x }, n), []);
  assert.match(revisar({ app: [], pa: x + " FC 120" }, n)[0], /120 \(«.*FC 120/);
});
test("«.4» en la nota respalda 0.4; una suma no", () => {
  const n = "ÍNDICE DE CHOQUE DE.4. QUEMADURA 12% DERECHA Y 11% IZQUIERDA.", x = "QUEMADURA DE SEGUNDO GRADO 12% DERECHA Y 11% IZQUIERDA, ÍNDICE DE CHOQUE 0.4.";
  assert.deepEqual(revisar({ app: [], pa: x }, n), []);
  assert.match(revisar({ app: [], pa: x + " TOTAL 23%" }, n)[0], /23/);
});
