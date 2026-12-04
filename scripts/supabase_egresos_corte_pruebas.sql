-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Pruebas de scripts/supabase_egresos_corte.sql (4 dic 2026). SOLO en PostgreSQL local, NUNCA en producción.
-- Datos ficticios (expedientes E-…, camas 9-9xx). Todo en una transacción con ROLLBACK.
-- Necesita: patients (exp, cama, nombre, ingreso, created_at), archive, altas_docs (exp, creado_en), pl_name_norm,
-- pl_same_person, scripts/supabase_archive_egreso.sql y supabase_egresos_corte.sql aplicados.
--   psql -v ON_ERROR_STOP=1 -f scripts/supabase_egresos_corte_pruebas.sql
-- ═══════════════════════════════════════════════════════════════════════════════════════
begin;

create function pg_temp.arch(p_exp text, p_nombre text, p_hace interval, p_estado text default 'ESTABLE',
                             p_etq text default 'RETIRADO DEL CENSO (hoja)', p_tipo text default null,
                             p_ingreso text default '2026-11-20', p_cama text default '9-901') returns uuid
language sql as $$
  insert into public.archive (patient_data, note_data, archived_at, archived_by)
  values (jsonb_build_object('exp', p_exp, 'cama', p_cama, 'nombre', p_nombre, 'estado', p_estado, 'ingreso', p_ingreso),
          jsonb_build_object('_egreso', p_etq) || case when p_tipo is null then '{}'::jsonb
               else jsonb_build_object('_egreso_tipo', p_tipo, '_egreso_tipo_por', 'Gerardo', '_egreso_tipo_ts', '2026-12-01T10:00:00Z') end,
          now() - p_hace, 'sheet-sync') returning id $$;
create function pg_temp.vivo(p_exp text, p_nombre text, p_creado interval, p_ingreso date default '2026-11-20') returns void
language sql as $$ insert into public.patients (exp, cama, nombre, ingreso, created_at) values (p_exp, '9-950', p_nombre, p_ingreso, now() - p_creado) $$;
-- lo que decidió el corte / el motivo REGISTRADO (hoja o persona)
create function pg_temp.auto(p uuid) returns text language sql as $$ select coalesce(note_data->>'_egreso_auto_tipo', '') from public.archive where id = p $$;
create function pg_temp.reg(p uuid) returns text language sql as $$ select coalesce(note_data->>'_egreso_tipo', '') from public.archive where id = p $$;
create function pg_temp.mot(p uuid) returns text language sql as $$ select coalesce(note_data->>'_egreso_auto_motivo', '') from public.archive where id = p $$;

do $t$
declare a1 uuid; a2 uuid; a3 uuid; a4 uuid; a5 uuid; a6 uuid; a7 uuid; a8 uuid; a9 uuid; a10 uuid; a11 uuid; a12 uuid;
        a13 uuid; a14 uuid; a15 uuid; a16 uuid; a17 uuid; a18 uuid; a19 uuid; a20 uuid;
        b1 uuid; b2 uuid; b3 uuid; b4 uuid; b5 uuid; b6 uuid; b7 uuid; b8 uuid; b9 uuid;
        c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid; c7 uuid; c8 uuid; c9 uuid; c10 uuid; c11 uuid; c12 uuid; c13 uuid; c14 uuid; c15 uuid;
        r jsonb; n int := 0; x text;
begin
  -- C1 sin ningún dato → alta presunta (solo en los campos automáticos; el motivo registrado sigue vacío)
  a1 := pg_temp.arch('E-001', 'LOPEZ RUIZ ANA', '10 hours');
  -- C2 sigue en el censo con el mismo exp y la misma fecha de ingreso (cambio de cama) → no fue egreso
  perform pg_temp.vivo('E-002', 'SOTO MENA LUIS', '9 hours');
  a2 := pg_temp.arch('E-002', 'SOTO MENA LUIS', '10 hours');
  -- C3 REINGRESO: vivo con OTRA fecha de ingreso, fila creada 3 días después → el egreso viejo cuenta (alta presunta)
  perform pg_temp.vivo('E-003', 'CRUZ LEON EVA', '1 day', '2026-12-03');
  a3 := pg_temp.arch('E-003', 'CRUZ LEON EVA', '4 days');
  -- C4 mismo exp pero OTRA persona viva → no es «siguió en el censo»
  perform pg_temp.vivo('E-004', 'MORA VEGA JUAN', '20 days');
  a4 := pg_temp.arch('E-004', 'TAPIA GIL NORA', '10 hours');
  -- C5 estado DEFUNCIÓN → defunción
  a5 := pg_temp.arch('E-005', 'RIOS PAZ OLGA', '10 hours', 'DEFUNCIÓN');
  -- C6 nota de egreso hecha en la app (altas_docs) → alta
  insert into public.altas_docs (exp, nombre, fecha, creado_en) values ('E-006', 'X', current_date, now() - interval '11 hours');
  a6 := pg_temp.arch('E-006', 'PONCE ARCE LIA', '10 hours');
  -- C7 copia técnica (rescate del iPad) → no se toca
  a7 := pg_temp.arch('E-007', 'SALAS REY ALMA', '10 hours', 'ESTABLE', 'CAMBIOS DE ESTE iPad SIN SUBIR (x)');
  -- C8 ya tenía motivo elegido por una persona → no se toca
  a8 := pg_temp.arch('E-008', 'MEZA ROA DORA', '10 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', 'traslado');
  -- C9 archivada hace 20 min → espera al corte siguiente; C10 hace 20 días → fuera de la ventana
  a9 := pg_temp.arch('E-009', 'OCHOA LIRA ANA', '20 minutes');
  a10 := pg_temp.arch('E-010', 'FUENTES ALBA ROSA', '20 days');
  -- C11 UCI → cambio de servicio; C12 ALTA VOLUNTARIA; C13 «ALTA HOY»
  a11 := pg_temp.arch('E-011', 'VALDEZ SOL ELSA', '10 hours', 'PASA A UCI');
  a12 := pg_temp.arch('E-012', 'IBARRA COTA RAUL', '10 hours', 'ALTA VOLUNTARIA');
  a13 := pg_temp.arch('E-013', 'ESTRADA PINO OLGA', '10 hours', 'ALTA HOY');
  -- C14 sin exp, nombre igual vivo (fila del mismo día) → no fue egreso
  perform pg_temp.vivo('', 'NUNEZ ORTA IVAN', '12 hours');
  a14 := pg_temp.arch('', 'NUÑEZ ORTA IVAN', '10 hours');
  -- C15 cambio de cama y LUEGO alta antes del corte (ya no está viva): la primera copia no fue egreso, la segunda sí
  a15 := pg_temp.arch('E-015', 'HERRERA SOLIS MARTA', '23 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-20', '9-915');
  a16 := pg_temp.arch('E-015', 'HERRERA SOLIS MARTA', '15 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-20', '9-916');
  -- C16 dos hospitalizaciones distintas (otra fecha de ingreso): la primera SÍ fue egreso
  a17 := pg_temp.arch('E-017', 'CASTRO VIDAL JORGE', '10 days', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-15');
  a18 := pg_temp.arch('E-017', 'CASTRO VIDAL JORGE', '2 days', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  -- C17 una persona BORRÓ a propósito el motivo antes del corte (_egreso_tipo_ts sin tipo) → el corte no lo rellena
  a19 := pg_temp.arch('E-019', 'GARZA LUNA PEDRO', '10 hours');
  x := public.archive_set_egreso(a19, 'alta', 'Diego'); x := public.archive_set_egreso(a19, '', 'Diego');
  -- C18 REINGRESO en < 24 h: fila viva de la misma persona con OTRA fecha de ingreso → el egreso cuenta (alta presunta)
  perform pg_temp.vivo('E-020', 'PAZ RIOS LINO', '9 hours', '2026-12-04');
  a20 := pg_temp.arch('E-020', 'PAZ RIOS LINO', '10 hours');

  -- D1 sin expediente: cambio de cama y luego alta (dos copias, ya no está viva) → la primera no fue egreso
  b1 := pg_temp.arch('', 'QUIROGA LEAL ROSA', '23 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-20', '9-931');
  b2 := pg_temp.arch('', 'QUIROGA LEAL ROSA', '15 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-20', '9-932');
  -- D2 con exp pero SIN fecha de ingreso: dos copias con 8 h de diferencia → la primera no fue egreso (cercanía)
  b3 := pg_temp.arch('E-033', 'BRAVO SAENZ TERE', '23 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '');
  b4 := pg_temp.arch('E-033', 'BRAVO SAENZ TERE', '15 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '');
  -- D3 cambio de cama (copia de la hoja, ISO) y alta en la APP (copia con dd/mm/aa y motivo) → la primera no fue egreso
  b5 := pg_temp.arch('E-035', 'GODOY RUBIO ANA', '23 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-20');
  b6 := pg_temp.arch('E-035', 'GODOY RUBIO ANA', '15 hours', 'ESTABLE', 'EGRESO', 'alta', '20/11/26');
  -- D4 ESTADO dudoso o de procedencia → no se toma como motivo (alta presunta)
  b7 := pg_temp.arch('E-037', 'LARA MENA JOSE', '10 hours', 'GRAVE, PROBABLE DEFUNCIÓN');
  b8 := pg_temp.arch('E-038', 'LARA MENA JUAN', '10 hours', 'ESTABLE, PROCEDENTE DE UCI');
  b9 := pg_temp.arch('E-039', 'LARA MENA LUIS', '10 hours', 'TRASLADADO DE HGZ 4');

  -- F1 ESTADOS reales con palabras «de duda» que NO tocan al motivo → se respetan
  c1 := pg_temp.arch('E-051', 'ALBA ROCA UNO', '10 hours', 'DEFUNCIÓN 03:20 HRS PREVIO PARO');
  c2 := pg_temp.arch('E-052', 'ALBA ROCA DOS', '10 hours', 'DEFUNCION, PENDIENTE CERTIFICADO');
  c3 := pg_temp.arch('E-053', 'ALBA ROCA TRES', '10 hours', 'DEFUNCION DE UCI');
  c4 := pg_temp.arch('E-054', 'ALBA ROCA CUATRO', '10 hours', 'DEFUNCION ¿?');
  c5 := pg_temp.arch('E-055', 'ALBA ROCA CINCO', '10 hours', 'ALTA VOLUNTARIA PREVIA FIRMA');
  c6 := pg_temp.arch('E-056', 'ALBA ROCA SEIS', '10 hours', 'TRASLADO A HGZ 2, PENDIENTE AMBULANCIA');
  c7 := pg_temp.arch('E-057', 'ALBA ROCA SIETE', '10 hours', 'PASA A UCI (PROCEDENTE DE URG)');
  c8 := pg_temp.arch('E-058', 'ALBA ROCA OCHO', '10 hours', 'NO AMERITA UCI');
  c9 := pg_temp.arch('E-059', 'ALBA ROCA NUEVE', '10 hours', 'PENDIENTE ALTA');
  -- F2 «no identificados» sin expediente no se confunden entre sí: la defunción se queda
  perform pg_temp.vivo('', 'DESCONOCIDO', '3 days', null);
  c10 := pg_temp.arch('', 'DESCONOCIDO', '10 hours', 'DEFUNCION', 'RETIRADO DEL CENSO (hoja)', null, '');
  c11 := pg_temp.arch('', 'NN FEMENINO', '30 hours', 'DEFUNCION', 'RETIRADO DEL CENSO (hoja)', null, '');
  c12 := pg_temp.arch('', 'NN FEMENINO', '10 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '2026-12-03');
  -- F3 copia posterior con ESTADO viejo no esconde la defunción: la hospitalización cuenta UNA defunción (en la última copia)
  c13 := pg_temp.arch('E-063', 'GALA RUIZ PIA', '10 hours', 'DEFUNCION');
  c14 := pg_temp.arch('E-063', 'GALA RUIZ PIA', '8 hours', 'GRAVE', 'Eliminado (app)');
  -- F4 la primera copia con exp y la segunda sin exp: no se emparejan (solo con el mismo exp, o sin exp en las dos)
  c15 := pg_temp.arch('E-065', 'HUGO LARA PEPE', '20 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '');
  perform pg_temp.arch('', 'HUGO LARA PEPE', '10 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '');

  -- G1 la misma defunción en dos copias (borrada en la app y luego retirada por la hoja) → UNA defunción
  perform pg_temp.arch('E-071', 'CASTILLO AGUILAR PEDRO', '12 hours', 'DEFUNCIÓN', 'Eliminado (app)', null, '28/11/26');
  -- G2 ESTADO con «NO» dentro de otra palabra y riesgo en una alta voluntaria
  perform pg_temp.arch('E-073', 'RAMOS OLIVA SARA', '10 hours', 'DEFUNCION, TURNO NOCTURNO');
  perform pg_temp.arch('E-074', 'RAMOS OLIVA LUZ', '10 hours', 'ALTA VOLUNTARIA, SE EXPLICAN RIESGOS DE DEFUNCION');
  perform pg_temp.arch('E-071', 'CASTILLO AGUILAR PEDRO', '7 hours', 'DEFUNCIÓN', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');

  -- H1 otras formas de escribir la defunción al inicio del ESTADO
  perform pg_temp.arch('E-081', 'HERNANDEZ LOPEZ MARIA', '10 hours', 'FALLECE 03:20 HRS, SE AVISA A FAMILIAR');
  perform pg_temp.arch('E-082', 'GARCIA RAMIREZ JOSE', '10 hours', 'ALTA POR DEFUNCIÓN 04:10');
  perform pg_temp.arch('E-083', 'OCHOA RIOS LUZ', '10 hours', 'ÓBITO 04:00');
  perform pg_temp.arch('E-084', 'OCHOA RIOS PAZ', '10 hours', 'MURIÓ 04:00 HRS');

  r := public.pl_egresos_corte();
  raise notice 'corte: %', r;
  assert (select count(*) from public.archive where patient_data->>'exp' in ('E-081','E-082','E-083','E-084') and note_data->>'_egreso_auto_tipo' = 'defuncion') = 4, 'H1 defunciones'; n := n + 1;
  assert (select count(*) from public.archive where patient_data->>'exp' = 'E-071' and note_data->>'_egreso_auto_tipo' = 'defuncion') = 1
     and (select count(*) from public.archive where patient_data->>'exp' = 'E-071' and note_data->>'_egreso_auto_tipo' = 'no_egreso') = 1, 'G1 una defunción'; n := n + 1;
  assert (select note_data->>'_egreso_auto_tipo' from public.archive where patient_data->>'exp' = 'E-073') = 'defuncion'
     and (select note_data->>'_egreso_auto_tipo' from public.archive where patient_data->>'exp' = 'E-074') = 'alta_voluntaria', 'G2'; n := n + 1;
  assert pg_temp.auto(c1) = 'defuncion' and pg_temp.auto(c2) = 'defuncion' and pg_temp.auto(c3) = 'defuncion' and pg_temp.auto(c4) = 'defuncion',
    'F1 defunciones ' || pg_temp.auto(c1) || pg_temp.auto(c2) || pg_temp.auto(c3) || pg_temp.auto(c4); n := n + 1;
  assert pg_temp.auto(c5) = 'alta_voluntaria' and pg_temp.auto(c6) = 'traslado' and pg_temp.auto(c7) = 'cambio_servicio', 'F1b ' || pg_temp.auto(c5) || pg_temp.auto(c6) || pg_temp.auto(c7); n := n + 1;
  assert pg_temp.auto(c8) = 'alta' and pg_temp.mot(c8) = 'sin dato, presunta' and pg_temp.auto(c9) = 'alta' and pg_temp.mot(c9) = 'sin dato, presunta', 'F1c ' || pg_temp.mot(c8) || '/' || pg_temp.mot(c9); n := n + 1;
  assert pg_temp.auto(c10) = 'defuncion' and pg_temp.auto(c11) = 'defuncion' and pg_temp.auto(c12) = 'alta', 'F2 ' || pg_temp.auto(c10) || pg_temp.auto(c11) || pg_temp.auto(c12); n := n + 1;
  assert pg_temp.auto(c13) = 'no_egreso' and pg_temp.auto(c14) = 'defuncion', 'F3 una sola defunción en la última copia ' || pg_temp.auto(c13) || pg_temp.auto(c14); n := n + 1;
  -- (limitación documentada: exp en una copia y no en la otra no se empareja → cuenta las dos)
  assert pg_temp.auto(c15) = 'alta', 'F4 ' || pg_temp.auto(c15); n := n + 1;
  assert public.pl_fecha_iso('20.11.26') = '2026-11-20' and public.pl_fecha_iso('20-11-2026') = '2026-11-20' and public.pl_fecha_iso('31/02/26') = ''
     and public.pl_fecha_iso('05/03/26 10:30') = '2026-03-05' and public.pl_fecha_iso('2026-13-01') = '', 'F5 fechas'; n := n + 1;
  assert pg_temp.auto(b1) = 'no_egreso' and pg_temp.auto(b2) = 'alta', 'D1 ' || pg_temp.auto(b1); n := n + 1;
  assert pg_temp.auto(b3) = 'no_egreso' and pg_temp.auto(b4) = 'alta', 'D2 ' || pg_temp.auto(b3); n := n + 1;
  assert pg_temp.auto(b5) = 'no_egreso' and pg_temp.auto(b6) = '' and pg_temp.reg(b6) = 'alta', 'D3 ' || pg_temp.auto(b5); n := n + 1;
  assert pg_temp.auto(b7) = 'alta' and pg_temp.auto(b8) = 'alta' and pg_temp.auto(b9) = 'alta', 'D4 ' || pg_temp.auto(b7) || pg_temp.auto(b8) || pg_temp.auto(b9); n := n + 1;
  assert public.pl_fecha_iso('20/11/26') = '2026-11-20' and public.pl_fecha_iso('5/1/2027') = '2027-01-05'
     and public.pl_fecha_iso('2026-11-20T00:00:00') = '2026-11-20' and public.pl_fecha_iso('mañana') = '' and public.pl_fecha_iso(null) = '', 'D5 fechas'; n := n + 1;
  assert pg_temp.auto(a1) = 'alta' and pg_temp.mot(a1) = 'sin dato, presunta' and pg_temp.reg(a1) = '', 'C1'; n := n + 1;
  assert (select not (note_data ? '_egreso_tipo_ts') and not (note_data ? '_egreso_tipo_por') from public.archive where id = a1), 'C1 no toca el motivo registrado'; n := n + 1;
  assert pg_temp.auto(a2) = 'no_egreso' and pg_temp.mot(a2) = 'sigue en el censo', 'C2'; n := n + 1;
  assert pg_temp.auto(a3) = 'alta', 'C3 reingreso: ' || pg_temp.auto(a3); n := n + 1;
  assert pg_temp.auto(a4) = 'alta', 'C4: ' || pg_temp.auto(a4); n := n + 1;
  assert pg_temp.auto(a5) = 'defuncion', 'C5'; n := n + 1;
  assert pg_temp.auto(a6) = 'alta' and pg_temp.mot(a6) = 'nota de egreso en la app', 'C6'; n := n + 1;
  assert pg_temp.auto(a7) = '', 'C7'; n := n + 1;
  assert pg_temp.auto(a8) = '' and pg_temp.reg(a8) = 'traslado', 'C8'; n := n + 1;
  assert pg_temp.auto(a9) = '' and pg_temp.auto(a10) = '', 'C9/C10'; n := n + 1;
  assert pg_temp.auto(a11) = 'cambio_servicio' and pg_temp.auto(a12) = 'alta_voluntaria' and pg_temp.auto(a13) = 'alta', 'C11-13'; n := n + 1;
  assert pg_temp.auto(a14) = 'no_egreso', 'C14'; n := n + 1;
  assert pg_temp.auto(a15) = 'no_egreso' and pg_temp.auto(a16) = 'alta', 'C15 ' || pg_temp.auto(a15) || '/' || pg_temp.auto(a16); n := n + 1;
  assert pg_temp.auto(a17) = 'alta' and pg_temp.auto(a18) = 'alta', 'C16 ' || pg_temp.auto(a17); n := n + 1;
  assert pg_temp.auto(a19) = '' and pg_temp.reg(a19) = '', 'C17'; n := n + 1;
  assert pg_temp.auto(a20) = 'alta', 'C18 reingreso < 24 h: ' || pg_temp.auto(a20); n := n + 1;

  -- C19 idempotente: un segundo corte no cambia nada
  r := public.pl_egresos_corte(); assert r = '{}'::jsonb, 'C19 ' || r::text; n := n + 1;
  -- C20 la hoja (censo-sync, archive_set_egreso_si_vacio SIN cambios) pone DEFUNCIONES después del corte: queda registrado
  x := public.archive_set_egreso_si_vacio(a1, 'defuncion', 'Censo (hoja · DEFUNCIONES)');
  assert x = 'ok' and pg_temp.reg(a1) = 'defuncion', 'C20 ' || x; n := n + 1;
  -- C21 una persona elige en la Papelera: queda su motivo registrado (el automático solo era informativo)
  x := public.archive_set_egreso(a3, 'contrarreferencia', 'Diego');
  assert x = 'ok' and pg_temp.reg(a3) = 'contrarreferencia', 'C21'; n := n + 1;
  -- C22 la nota archivada no se pierde (solo se unen campos)
  assert (select note_data->>'_egreso' from public.archive where id = a2) = 'RETIRADO DEL CENSO (hoja)', 'C22'; n := n + 1;
  -- C23 backlog con ventana mayor (primera corrida): toma el de hace 20 días
  r := public.pl_egresos_corte(60); assert pg_temp.auto(a10) = 'alta', 'C23 ' || r::text; n := n + 1;

  -- H2 la quitaron de la hoja por error (un corte ya la clasificó) y regresó en la misma hospitalización; luego falleció:
  --    la copia vieja pasa a «no fue egreso» y la hospitalización cuenta UNA defunción
  a1 := pg_temp.arch('E-091', 'TORRES MEJIA ELENA', '3 days', 'GRAVE, POP LAPE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  r := public.pl_egresos_corte();
  assert pg_temp.auto(a1) = 'alta', 'H2a ' || pg_temp.auto(a1);
  a2 := pg_temp.arch('E-091', 'TORRES MEJIA ELENA', '2 hours', 'DEFUNCIÓN 01:40', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  r := public.pl_egresos_corte();
  assert pg_temp.auto(a2) = 'defuncion' and pg_temp.auto(a1) = 'no_egreso' and (r->>'reclasificadas')::int = 1, 'H2 ' || pg_temp.auto(a1) || '/' || pg_temp.auto(a2) || ' ' || r::text; n := n + 1;
  -- H3 …pero un motivo REGISTRADO en la copia vieja no se toca
  a3 := pg_temp.arch('E-092', 'TORRES MEJIA ROSA', '3 days', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', 'alta', '2026-11-28');
  a4 := pg_temp.arch('E-092', 'TORRES MEJIA ROSA', '2 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  r := public.pl_egresos_corte();
  -- …y la copia nueva no es otro egreso: la hospitalización ya tiene su alta registrada
  assert pg_temp.reg(a3) = 'alta' and pg_temp.auto(a3) = '' and pg_temp.auto(a4) = 'no_egreso', 'H3 ' || pg_temp.auto(a4); n := n + 1;

  -- J1/J2 la copia POSTERIOR duplicada la descartó una persona («no fue egreso» o borrada): la anterior es el egreso
  a1 := pg_temp.arch('E-101', 'HERNANDEZ CRUZ PEDRO', '30 hours', 'DEFUNCIÓN 04:10 HRS', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  a2 := pg_temp.arch('E-101', 'HERNANDEZ CRUZ PEDRO', '29 hours', 'DEFUNCIÓN 04:10 HRS', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  x := public.archive_set_egreso(a2, 'no_egreso', 'Diego');
  a3 := pg_temp.arch('E-102', 'HERNANDEZ CRUZ JUAN', '30 hours', 'DEFUNCIÓN 04:10 HRS', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  a4 := pg_temp.arch('E-102', 'HERNANDEZ CRUZ JUAN', '29 hours', 'DEFUNCIÓN 04:10 HRS', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  x := public.archive_set_egreso(a4, 'alta', 'Diego'); x := public.archive_set_egreso(a4, '', 'Diego');
  -- J3 la hoja YA registró la defunción en la copia anterior; la copia nueva (la volvieron a poner) no es otro egreso
  a5 := pg_temp.arch('E-103', 'RAMIREZ TORRES JOSE LUIS', '30 hours', 'DELICADO, PO LAPE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  x := public.archive_set_egreso_si_vacio(a5, 'defuncion', 'Censo (hoja · DEFUNCIONES)');
  a6 := pg_temp.arch('E-103', 'RAMIREZ TORRES JOSE LUIS', '20 hours', 'DELICADO, PO LAPE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  r := public.pl_egresos_corte();
  assert pg_temp.auto(a1) = 'defuncion' and pg_temp.auto(a2) = '' and pg_temp.reg(a2) = 'no_egreso', 'J1 ' || pg_temp.auto(a1); n := n + 1;
  assert pg_temp.auto(a3) = 'defuncion' and pg_temp.auto(a4) = '', 'J2 ' || pg_temp.auto(a3); n := n + 1;
  assert pg_temp.auto(a6) = 'no_egreso' and pg_temp.mot(a6) = 'egreso registrado en otra copia' and pg_temp.reg(a5) = 'defuncion', 'J3 ' || pg_temp.auto(a6); n := n + 1;
  -- J4 un corte ya dijo «alta» de la copia vieja; regresó, falleció y la hoja registró la defunción en la copia nueva
  a7 := pg_temp.arch('E-104', 'TORRES MEJIA ANA', '3 days', 'GRAVE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  r := public.pl_egresos_corte(); assert pg_temp.auto(a7) = 'alta', 'J4a';
  a8 := pg_temp.arch('E-104', 'TORRES MEJIA ANA', '30 minutes', 'GRAVE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  x := public.archive_set_egreso_si_vacio(a8, 'defuncion', 'Censo (hoja · DEFUNCIONES)');
  r := public.pl_egresos_corte();
  assert pg_temp.auto(a7) = 'no_egreso' and (r->>'reclasificadas')::int = 1, 'J4 ' || pg_temp.auto(a7) || ' ' || r::text; n := n + 1;
  -- J5 datos raros no rompen el corte
  insert into public.archive (patient_data, note_data, archived_at, archived_by) values ('null'::jsonb, null, now() - interval '5 hours', 'x'), ('"texto"'::jsonb, '{}'::jsonb, now() - interval '5 hours', 'x');
  r := public.pl_egresos_corte(); n := n + 1;

  -- K1 pasó a UCI (cambio de servicio REGISTRADO en esa copia), regresó a piso y falleció → la defunción cuenta
  a1 := pg_temp.arch('E-111', 'GOMEZ TORRES MARIA', '3 days', 'PASA A UCI', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-25');
  x := public.archive_set_egreso(a1, 'cambio_servicio', 'Diego');
  a2 := pg_temp.arch('E-111', 'GOMEZ TORRES MARIA', '10 hours', 'DEFUNCIÓN 03:20 HRS', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-25');
  -- K2 nombre corregido una letra entre copias (mismo exp y fecha de ingreso) → una sola hospitalización
  a3 := pg_temp.arch('E-112', 'GARCIA PERES JOSE', '30 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  a4 := pg_temp.arch('E-112', 'GARCIA PEREZ JOSE', '10 hours', 'DEFUNCIÓN 04:10', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-28');
  r := public.pl_egresos_corte();
  assert pg_temp.auto(a2) = 'defuncion' and pg_temp.reg(a1) = 'cambio_servicio', 'K1 ' || pg_temp.auto(a2); n := n + 1;
  assert pg_temp.auto(a3) = 'no_egreso' and pg_temp.auto(a4) = 'defuncion', 'K2 ' || pg_temp.auto(a3) || '/' || pg_temp.auto(a4); n := n + 1;

  -- L1 alta registrada en una copia anterior (se suspendió y regresó) y después DEFUNCIÓN → la defunción no se esconde
  a1 := pg_temp.arch('E-121', 'HERNANDEZ ORTIZ JOSE LUIS', '5 days', 'DELICADO', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-25');
  x := public.archive_set_egreso_si_vacio(a1, 'alta', 'Censo (hoja · ALTAS)');
  a2 := pg_temp.arch('E-121', 'HERNANDEZ ORTIZ JOSE LUIS', '10 hours', 'DEFUNCIÓN 03:20 HRS, CHOQUE SÉPTICO', 'RETIRADO DEL CENSO (hoja)', null, '2026-11-25');
  r := public.pl_egresos_corte();
  assert pg_temp.auto(a2) = 'defuncion' and pg_temp.reg(a1) = 'alta', 'L1 ' || pg_temp.auto(a2); n := n + 1;

  -- M1 sigue viva en otra cama, pero la copia trae el nombre mal escrito en la hoja («UAN» por «JUAN»): mismo exp e ingreso
  perform pg_temp.vivo('E-131', 'JUAN IGNACIO TORRES SERVIN', '1 hour', '2026-12-03');
  a1 := pg_temp.arch('E-131', 'UAN IGNACIO TORRES SERVIN', '2 hours', 'ESTABLE', 'CAMA REASIGNADA (hoja)', null, '2026-12-03');
  r := public.pl_egresos_corte();
  assert pg_temp.auto(a1) = 'no_egreso' and pg_temp.mot(a1) = 'sigue en el censo', 'M1 ' || pg_temp.auto(a1); n := n + 1;

  raise notice 'TODAS LAS PRUEBAS DEL CORTE PASARON (%)', n;
end $t$;

rollback;
