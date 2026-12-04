-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Corte automático de egresos, todos los días a las 06:00 de León (4 dic 2026, pedido de Gera).
--
-- Antes la app preguntaba «🚪 Egreso sin motivo · ¿Cuál fue el motivo del egreso?» por cada paciente que salía del
-- censo sin estar en las secciones ALTAS / DEFUNCIONES de la hoja. Ya no se pregunta: a las 06:00 la base clasifica
-- sola cada copia de `archive` que siga sin motivo, con lo que dice el censo, en este orden:
--   1. el paciente SIGUE o REGRESÓ al censo en ≤ 1 día (mismo expediente y nombre compatible) → no_egreso (cambio de
--      cama, error de la hoja; un reingreso días después no cuenta);
--   2. el ESTADO del censo o la etiqueta del egreso dicen defunción / alta voluntaria / UCI (cambio de servicio) /
--      traslado / alta → ese tipo;
--   3. se hizo la nota de egreso en la app (altas_docs del mismo expediente, −5 a +2 días) → alta;
--   4. sin ningún dato → alta (presunta).
-- Solo copias de los últimos 14 días, archivadas hace ≥ 1 h (una fila a medio reescribir en la hoja que regresa en
-- minutos no se cuenta como egreso: espera al corte siguiente) y que no sean copias técnicas (rescates del iPad,
-- duplicados, cama dada a otra persona).
--
-- Queda marcado: _egreso_tipo_por = 'Censo (hoja · corte 06:00 · <motivo>)' (el registro de pacientes lo muestra como
-- «(censo)»; el texto evita las palabras ALTA/DEFUNCI para que no lo confunda con esas secciones), _egreso_auto = true y
-- _egreso_auto_motivo. Lo CORRIGEN después, sin preguntar:
--   · censo-sync.gs: si la hoja lo pone en ALTAS / DEFUNCIONES (archive_set_egreso_si_vacio ahora reemplaza un motivo
--     automático; uno elegido por una persona o por la hoja sigue sin tocarse);
--   · una persona en la Papelera (archive_set_egreso; borra la marca automática).
--
-- Se aplica completo (idempotente). Reversa al final (comentada).
-- ═══════════════════════════════════════════════════════════════════════════════════════

create or replace function public.pl_egresos_corte(p_dias int default 14, p_min_horas int default 1)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r record; v_tipo text; v_mot text; v_exp text; v_est text; v_et text; n int;
  ts text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  cuenta jsonb := '{}'::jsonb;
begin
  for r in
    select a.id, a.patient_data pd, a.note_data nd, a.archived_at
      from public.archive a
     where a.archived_at > now() - make_interval(days => greatest(p_dias, 1))
       and a.archived_at <= now() - make_interval(hours => greatest(p_min_horas, 0))
       and coalesce(a.note_data->>'_egreso_tipo', '') = ''
       and coalesce(a.note_data->>'_egreso', '') !~* 'CAMBIOS DE ESTE iPad|DUPLICADO|CAMA REASIGNADA \(otra persona'
       and (nullif(btrim(coalesce(a.patient_data->>'nombre', '')), '') is not null
            or nullif(btrim(coalesce(a.patient_data->>'exp', '')), '') is not null)
     order by a.archived_at
     for update of a skip locked
  loop
    v_exp := nullif(btrim(coalesce(r.pd->>'exp', '')), '');
    v_est := upper(translate(coalesce(r.pd->>'estado', ''), 'ÁÉÍÓÚÜáéíóúü', 'AEIOUUaeiouu'));
    v_et  := upper(translate(coalesce(r.nd->>'_egreso', ''), 'ÁÉÍÓÚÜáéíóúü', 'AEIOUUaeiouu'));
    if exists (select 1 from public.patients p
                where ((v_exp is not null and btrim(coalesce(p.exp, '')) = v_exp
                        and public.pl_same_person(p.nombre, r.pd->>'nombre'))
                    or (v_exp is null and public.pl_name_norm(r.pd->>'nombre') <> ''
                        and public.pl_name_norm(p.nombre) = public.pl_name_norm(r.pd->>'nombre')))
                  -- ya estaba o volvió en ≤ 1 día (cambio de cama, fila reescrita); un REINGRESO días después no borra el egreso
                  and coalesce(p.created_at, now()) < r.archived_at + interval '1 day') then
      v_tipo := 'no_egreso'; v_mot := 'regresó al censo';
    elsif v_est ~ 'DEFUNCI|FALLEC' or v_et ~ '^(DEFUNCI|FALLEC)' then
      v_tipo := 'defuncion'; v_mot := 'estado del censo';
    elsif v_est ~ 'VOLUNTARI' or v_et ~ '^ALTA VOLUNTARI' then
      v_tipo := 'alta_voluntaria'; v_mot := 'estado del censo';
    elsif v_est ~ '(^|[^A-Z])(UCI|UTI|UCIA|TERAPIA INTENSIVA)([^A-Z]|$)' then
      v_tipo := 'cambio_servicio'; v_mot := 'estado del censo';
    elsif v_est ~ 'TRASLAD' or v_et ~ '^TRASLAD' then
      v_tipo := 'traslado'; v_mot := 'estado del censo';
    elsif v_est ~ '^ALTA' or v_et ~ '^ALTA' then
      v_tipo := 'alta'; v_mot := 'estado del censo';
    elsif v_exp is not null and exists (select 1 from public.altas_docs d
                                         where btrim(coalesce(d.exp, '')) = v_exp
                                           and d.creado_en > r.archived_at - interval '5 days'
                                           and d.creado_en < r.archived_at + interval '2 days') then
      v_tipo := 'alta'; v_mot := 'nota de egreso en la app';
    else
      v_tipo := 'alta'; v_mot := 'sin dato, presunta';
    end if;
    update public.archive
       set note_data = coalesce(note_data, '{}'::jsonb)
           || jsonb_build_object('_egreso_tipo', v_tipo,
                                 '_egreso_tipo_por', left('Censo (hoja · corte 06:00 · ' || v_mot || ')', 80),
                                 '_egreso_tipo_ts', ts, '_egreso_auto', true, '_egreso_auto_motivo', v_mot)
     where id = r.id and coalesce(note_data->>'_egreso_tipo', '') = '';
    get diagnostics n = row_count;
    if n = 1 then
      cuenta := jsonb_set(cuenta, array[v_tipo], to_jsonb(coalesce((cuenta->>v_tipo)::int, 0) + 1));
    end if;
  end loop;
  return cuenta;
end $function$;
revoke all on function public.pl_egresos_corte(int, int) from public, anon, authenticated;

-- censo-sync (hoja ALTAS / DEFUNCIONES): ahora también reemplaza un motivo AUTOMÁTICO del corte (la hoja sabe más).
-- Uno elegido por una persona o por la hoja antes sigue intacto ('ya-tenia'). Misma firma y permisos.
create or replace function public.archive_set_egreso_si_vacio(p_id uuid, p_tipo text, p_por text default '')
 returns text
 language plpgsql
 security invoker
 set search_path to 'public'
as $function$
declare n int; ts text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
begin
  if p_tipo is null or p_tipo not in ('alta', 'defuncion', 'cambio_servicio', 'contrarreferencia', 'traslado',
                                      'alta_voluntaria', 'fuga', 'otro', 'no_egreso') then
    raise exception 'tipo de egreso no válido';
  end if;
  update public.archive set note_data = (coalesce(note_data, '{}'::jsonb) - '_egreso_auto' - '_egreso_auto_motivo')
      || jsonb_build_object('_egreso_tipo', p_tipo, '_egreso_tipo_por', left(coalesce(p_por, ''), 80), '_egreso_tipo_ts', ts)
  where id = p_id and (coalesce(note_data ->> '_egreso_tipo', '') = '' or coalesce(note_data ->> '_egreso_auto', '') = 'true');
  get diagnostics n = row_count;
  if n = 1 then return 'ok'; end if;
  perform 1 from public.archive where id = p_id;
  return case when found then 'ya-tenia' else 'no-encontrado' end;
end $function$;
revoke all on function public.archive_set_egreso_si_vacio(uuid, text, text) from public, anon, authenticated;
grant execute on function public.archive_set_egreso_si_vacio(uuid, text, text) to service_role;

-- Papelera de la app: lo que elige una persona borra la marca automática. Misma firma y permisos.
create or replace function public.archive_set_egreso(p_id uuid, p_tipo text, p_por text default '')
 returns text
 language plpgsql
 security invoker
 set search_path to 'public'
as $function$
declare n int; ts text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
begin
  if p_tipo is null or p_tipo not in ('', 'alta', 'defuncion', 'cambio_servicio', 'contrarreferencia', 'traslado',
                                      'alta_voluntaria', 'fuga', 'otro', 'no_egreso') then
    raise exception 'tipo de egreso no válido';
  end if;
  update public.archive set note_data = case
      when p_tipo = '' then (coalesce(note_data, '{}'::jsonb) - '_egreso_tipo' - '_egreso_tipo_por' - '_egreso_auto' - '_egreso_auto_motivo') || jsonb_build_object('_egreso_tipo_ts', ts)
      else (coalesce(note_data, '{}'::jsonb) - '_egreso_auto' - '_egreso_auto_motivo') || jsonb_build_object('_egreso_tipo', p_tipo, '_egreso_tipo_por', left(coalesce(p_por, ''), 80), '_egreso_tipo_ts', ts)
    end
  where id = p_id;
  get diagnostics n = row_count;
  return case when n = 1 then 'ok' else 'no-encontrado' end;
end $function$;
revoke all on function public.archive_set_egreso(uuid, text, text) from public, anon;
grant execute on function public.archive_set_egreso(uuid, text, text) to authenticated;

-- 06:00 de León = 12:00 UTC (México sin horario de verano desde 2022). Reprograma si ya existe.
do $c$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'egresos-corte-0600-leon';
    perform cron.schedule('egresos-corte-0600-leon', '0 12 * * *', 'select public.pl_egresos_corte()');
  end if;
end $c$;

-- ───────────────────────────────────────────────────────────────────────────────────────
-- REVERSA (comentada):
--   select cron.unschedule('egresos-corte-0600-leon');
--   drop function public.pl_egresos_corte(int, int);
--   y volver a aplicar archive_set_egreso / archive_set_egreso_si_vacio de scripts/supabase_archive_egreso.sql.
--   Para deshacer lo que clasificó el corte (solo lo automático, nada que eligió una persona o la hoja):
--   update public.archive set note_data = note_data - '_egreso_tipo' - '_egreso_tipo_por' - '_egreso_auto' - '_egreso_auto_motivo'
--    where note_data->>'_egreso_auto' = 'true';
-- ───────────────────────────────────────────────────────────────────────────────────────
