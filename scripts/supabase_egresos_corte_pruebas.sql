-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Pruebas de scripts/supabase_egresos_corte.sql (4 dic 2026). SOLO en PostgreSQL local, NUNCA en producción.
-- Datos ficticios (expedientes E-…, camas 9-9xx). Todo en una transacción con ROLLBACK.
-- Necesita: patients (exp, cama, nombre, created_at), archive, altas_docs (exp, creado_en), pl_name_norm,
-- pl_same_person y lo de supabase_egresos_corte.sql aplicado.
--   psql -v ON_ERROR_STOP=1 -f scripts/supabase_egresos_corte_pruebas.sql
-- ═══════════════════════════════════════════════════════════════════════════════════════
begin;

create function pg_temp.arch(p_exp text, p_nombre text, p_hace interval, p_estado text default 'ESTABLE',
                             p_etq text default 'RETIRADO DEL CENSO (hoja)', p_tipo text default null) returns uuid
language sql as $$
  insert into public.archive (patient_data, note_data, archived_at, archived_by)
  values (jsonb_build_object('exp', p_exp, 'cama', '9-901', 'nombre', p_nombre, 'estado', p_estado),
          jsonb_build_object('_egreso', p_etq) || case when p_tipo is null then '{}'::jsonb
               else jsonb_build_object('_egreso_tipo', p_tipo, '_egreso_tipo_por', 'Gerardo') end,
          now() - p_hace, 'sheet-sync') returning id $$;
create function pg_temp.tipo(p uuid) returns text language sql as $$ select coalesce(note_data->>'_egreso_tipo', '') from public.archive where id = p $$;
create function pg_temp.auto(p uuid) returns text language sql as $$ select coalesce(note_data->>'_egreso_auto', '') from public.archive where id = p $$;

do $t$
declare a1 uuid; a2 uuid; a3 uuid; a4 uuid; a5 uuid; a6 uuid; a7 uuid; a8 uuid; a9 uuid; a10 uuid; a11 uuid; a12 uuid; a13 uuid; a14 uuid;
        r jsonb; n int := 0; x text;
begin
  -- C1 sin ningún dato → alta presunta (automática)
  a1 := pg_temp.arch('E-001', 'LOPEZ RUIZ ANA', '10 hours');
  -- C2 regresó al censo con el mismo exp (cambio de cama) → no fue egreso
  insert into public.patients (exp, cama, nombre, created_at) values ('E-002', '9-950', 'SOTO MENA LUIS', now() - interval '9 hours');
  a2 := pg_temp.arch('E-002', 'SOTO MENA LUIS', '10 hours');
  -- C3 REINGRESO 3 días después (fila nueva creada después) → el egreso viejo sigue siendo egreso (alta presunta)
  insert into public.patients (exp, cama, nombre, created_at) values ('E-003', '9-951', 'CRUZ LEON EVA', now() - interval '1 day');
  a3 := pg_temp.arch('E-003', 'CRUZ LEON EVA', '4 days');
  -- C4 mismo exp pero OTRA persona viva → no es «regresó»
  insert into public.patients (exp, cama, nombre, created_at) values ('E-004', '9-952', 'MORA VEGA JUAN', now() - interval '20 days');
  a4 := pg_temp.arch('E-004', 'TAPIA GIL NORA', '10 hours');
  -- C5 estado del censo DEFUNCIÓN → defunción
  a5 := pg_temp.arch('E-005', 'RIOS PAZ OLGA', '10 hours', 'DEFUNCIÓN');
  -- C6 nota de egreso hecha en la app (altas_docs) → alta
  insert into public.altas_docs (exp, nombre, fecha, creado_en) values ('E-006', 'X', current_date, now() - interval '11 hours');
  a6 := pg_temp.arch('E-006', 'PONCE ARCE LIA', '10 hours');
  -- C7 copia técnica (rescate del iPad) → no se toca
  a7 := pg_temp.arch('E-007', 'SALAS REY ALMA', '10 hours', 'ESTABLE', 'CAMBIOS DE ESTE iPad SIN SUBIR (x)');
  -- C8 ya tenía motivo elegido por una persona → no se toca
  a8 := pg_temp.arch('E-008', 'MEZA ROA DORA', '10 hours', 'ESTABLE', 'RETIRADO DEL CENSO (hoja)', 'traslado');
  -- C9 archivada hace 20 min (puede ser una fila a medio reescribir) → espera al corte siguiente
  a9 := pg_temp.arch('E-009', 'OCHOA LIRA ANA', '20 minutes');
  -- C10 hace 20 días → fuera de la ventana de 14 días
  a10 := pg_temp.arch('E-010', 'FUENTES ALBA ROSA', '20 days');
  -- C11 estado UCI → cambio de servicio; C12 ALTA VOLUNTARIA; C13 estado «ALTA HOY»
  a11 := pg_temp.arch('E-011', 'VALDEZ SOL ELSA', '10 hours', 'GRAVE, PASA A UCI');
  a12 := pg_temp.arch('E-012', 'IBARRA COTA RAUL', '10 hours', 'ALTA VOLUNTARIA');
  a13 := pg_temp.arch('E-013', 'ESTRADA PINO OLGA', '10 hours', 'ALTA HOY');
  -- C14 sin exp, nombre igual vivo → no fue egreso
  insert into public.patients (exp, cama, nombre, created_at) values ('', '9-953', 'NUNEZ ORTA IVAN', now() - interval '12 hours');
  a14 := pg_temp.arch('', 'NUÑEZ ORTA IVAN', '10 hours');

  r := public.pl_egresos_corte();
  raise notice 'corte: %', r;
  assert pg_temp.tipo(a1) = 'alta' and pg_temp.auto(a1) = 'true', 'C1'; n := n + 1;
  assert (select note_data->>'_egreso_tipo_por' from public.archive where id = a1) = 'Censo (hoja · corte 06:00 · sin dato, presunta)', 'C1 por';
  assert (select note_data->>'_egreso_tipo_por' !~* 'ALTA|DEFUNCI' from public.archive where id = a1), 'C1 por sin palabras de sección';
  assert pg_temp.tipo(a2) = 'no_egreso', 'C2 regresó'; n := n + 1;
  assert pg_temp.tipo(a3) = 'alta', 'C3 reingreso días después: ' || pg_temp.tipo(a3); n := n + 1;
  assert pg_temp.tipo(a4) = 'alta', 'C4 otra persona con el exp: ' || pg_temp.tipo(a4); n := n + 1;
  assert pg_temp.tipo(a5) = 'defuncion', 'C5'; n := n + 1;
  assert pg_temp.tipo(a6) = 'alta' and (select note_data->>'_egreso_auto_motivo' from public.archive where id = a6) = 'nota de egreso en la app', 'C6'; n := n + 1;
  assert pg_temp.tipo(a7) = '', 'C7 técnica'; n := n + 1;
  assert pg_temp.tipo(a8) = 'traslado' and pg_temp.auto(a8) = '', 'C8 elegido'; n := n + 1;
  assert pg_temp.tipo(a9) = '', 'C9 reciente'; n := n + 1;
  assert pg_temp.tipo(a10) = '', 'C10 viejo'; n := n + 1;
  assert pg_temp.tipo(a11) = 'cambio_servicio', 'C11 UCI: ' || pg_temp.tipo(a11); n := n + 1;
  assert pg_temp.tipo(a12) = 'alta_voluntaria', 'C12'; n := n + 1;
  assert pg_temp.tipo(a13) = 'alta' and (select note_data->>'_egreso_auto_motivo' from public.archive where id = a13) = 'estado del censo', 'C13'; n := n + 1;
  assert pg_temp.tipo(a14) = 'no_egreso', 'C14 sin exp'; n := n + 1;
  assert (r->>'alta')::int = 5 and (r->>'no_egreso')::int = 2 and (r->>'defuncion')::int = 1, 'conteo ' || r::text; n := n + 1;

  -- C15 idempotente: un segundo corte no cambia nada
  r := public.pl_egresos_corte(); assert r = '{}'::jsonb, 'C15 ' || r::text; n := n + 1;

  -- C16 la hoja (censo-sync) dice DEFUNCIONES después: reemplaza la alta presunta y quita la marca automática
  x := public.archive_set_egreso_si_vacio(a1, 'defuncion', 'Censo (hoja · DEFUNCIONES)');
  assert x = 'ok' and pg_temp.tipo(a1) = 'defuncion' and pg_temp.auto(a1) = '', 'C16 ' || x; n := n + 1;
  -- C17 …pero NO reemplaza uno elegido por una persona
  x := public.archive_set_egreso_si_vacio(a8, 'alta', 'Censo (hoja · ALTAS)');
  assert x = 'ya-tenia' and pg_temp.tipo(a8) = 'traslado', 'C17 ' || x; n := n + 1;
  -- C18 ni uno que ya puso la hoja (sin marca automática)
  x := public.archive_set_egreso_si_vacio(a1, 'alta', 'Censo (hoja · ALTAS)');
  assert x = 'ya-tenia' and pg_temp.tipo(a1) = 'defuncion', 'C18 ' || x; n := n + 1;
  -- C19 una persona en la Papelera corrige el automático: queda el suyo y sin marca
  x := public.archive_set_egreso(a3, 'contrarreferencia', 'Diego');
  assert x = 'ok' and pg_temp.tipo(a3) = 'contrarreferencia' and pg_temp.auto(a3) = '' and
         (select note_data->>'_egreso_tipo_por' from public.archive where id = a3) = 'Diego', 'C19'; n := n + 1;
  -- C20 borrar el motivo (p_tipo '') quita también la marca
  x := public.archive_set_egreso(a6, '', 'Diego');
  assert x = 'ok' and pg_temp.tipo(a6) = '' and pg_temp.auto(a6) = '', 'C20'; n := n + 1;
  -- C21 la nota archivada no se pierde (solo se unen campos)
  assert (select note_data->>'_egreso' from public.archive where id = a2) = 'RETIRADO DEL CENSO (hoja)', 'C21'; n := n + 1;

  raise notice 'TODAS LAS PRUEBAS DEL CORTE PASARON (%)', n;
end $t$;

rollback;
