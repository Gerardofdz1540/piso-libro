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
  a11 := pg_temp.arch('E-011', 'VALDEZ SOL ELSA', '10 hours', 'GRAVE, PASA A UCI');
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

  r := public.pl_egresos_corte();
  raise notice 'corte: %', r;
  assert pg_temp.auto(b1) = 'no_egreso' and pg_temp.auto(b2) = 'alta', 'D1 ' || pg_temp.auto(b1); n := n + 1;
  assert pg_temp.auto(b3) = 'no_egreso' and pg_temp.auto(b4) = 'alta', 'D2 ' || pg_temp.auto(b3); n := n + 1;
  assert pg_temp.auto(b5) = 'no_egreso' and pg_temp.auto(b6) = '' and pg_temp.reg(b6) = 'alta', 'D3 ' || pg_temp.auto(b5); n := n + 1;
  assert pg_temp.auto(b7) = 'alta' and pg_temp.auto(b8) = 'alta' and pg_temp.auto(b9) = 'alta', 'D4 ' || pg_temp.auto(b7) || pg_temp.auto(b8) || pg_temp.auto(b9); n := n + 1;
  assert public.pl_fecha_iso('20/11/26') = '2026-11-20' and public.pl_fecha_iso('5/1/2027') = '2027-01-05'
     and public.pl_fecha_iso('2026-11-20T00:00:00') = '2026-11-20' and public.pl_fecha_iso('mañana') = '' and public.pl_fecha_iso(null) = '', 'D5 fechas'; n := n + 1;
  assert pg_temp.auto(a1) = 'alta' and pg_temp.mot(a1) = 'sin dato, presunta' and pg_temp.reg(a1) = '', 'C1'; n := n + 1;
  assert (select not (note_data ? '_egreso_tipo_ts') and not (note_data ? '_egreso_tipo_por') from public.archive where id = a1), 'C1 no toca el motivo registrado'; n := n + 1;
  assert pg_temp.auto(a2) = 'no_egreso', 'C2'; n := n + 1;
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

  raise notice 'TODAS LAS PRUEBAS DEL CORTE PASARON (%)', n;
end $t$;

rollback;
