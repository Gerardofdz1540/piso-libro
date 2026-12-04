-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Corte automático de egresos, todos los días a las 06:00 de León (4 dic 2026, pedido de Gera).
--
-- Antes la app preguntaba «🚪 Egreso sin motivo · ¿Cuál fue el motivo del egreso?» por cada paciente que salía del
-- censo sin estar en las secciones ALTAS / DEFUNCIONES de la hoja. Ya no se pregunta: a las 06:00 la base clasifica
-- sola cada copia de `archive` que siga sin motivo, con lo que dice el censo, en este orden:
--   1. SIGUE en el censo: la misma persona (mismo expediente y nombre compatible; si ninguno tiene expediente, el
--      MISMO nombre, nunca un «no identificado») está viva en patients en la MISMA hospitalización (misma fecha de
--      ingreso —dd/mm/aa de la app = ISO de la hoja—; si falta la fecha, fila creada ≤ 1 día después) → no fue egreso;
--   2. hay una copia POSTERIOR suya de la misma hospitalización (cambio de cama, fila reescrita, copia repetida; sin
--      fecha, ≤ 2 días) → esta no fue egreso. Solo la ÚLTIMA copia de cada hospitalización es el egreso. Fechas de
--      ingreso distintas = reingreso: cuentan por separado;
--   3. DEFUNCIÓN (DEFUNCIÓN, FALLECE/FALLECIÓ, FINADO, ÓBITO, MURIÓ, MUERTE, ALTA POR DEFUNCIÓN) en esta copia o en una
--      ANTERIOR de la misma hospitalización → defunción, una sola vez. Si un corte anterior ya había clasificado una
--      copia anterior como egreso (la quitaron de la hoja por error y regresó), esa pasa a «no fue egreso»;
--   4. el ESTADO EMPIEZA con alta voluntaria / (pasa a) UCI → cambio de servicio / traslado a… / alta → ese tipo.
--      El ESTADO es texto libre: solo se lee cómo empieza («DEFUNCIÓN 03:20…», «ALTA VOLUNTARIA, RIESGOS…»); lo que
--      dice en medio («GRAVE, PROBABLE DEFUNCIÓN», «NO AMERITA UCI») no se interpreta → pasa a 5/6;
--   5. se hizo la nota de egreso en la app (altas_docs del mismo expediente, −5 a +2 días) → alta;
--   6. sin ningún dato → alta (presunta).
-- Límite conocido: si la fila se volvió a poner SIN fecha de ingreso y entre las dos copias pasaron más de 2 días, se
-- toman como dos hospitalizaciones (puede quedar una alta presunta de más; nunca esconde una defunción).
-- Solo copias de los últimos 14 días (p_dias), archivadas hace ≥ 1 h (una fila a medio reescribir espera al corte
-- siguiente), que no sean copias técnicas (rescates del iPad, duplicados, cama dada a otra persona) y en las que nadie
-- haya tocado el motivo (_egreso_tipo_ts: una persona o la hoja lo eligió o lo borró a propósito).
--
-- Revisión (4 dic 2026): el corte NO escribe _egreso_tipo (el motivo REGISTRADO: hoja ALTAS/DEFUNCIONES o una persona).
-- Escribe aparte _egreso_auto_tipo, _egreso_auto_motivo y _egreso_auto_ts. Así:
--   · censo-sync sigue viendo la copia «sin motivo» y aplica sin cambios lo que diga la hoja después (una DEFUNCIÓN
--     anotada en la hoja a las 08:00 queda como defunción);
--   · el registro de pacientes no cuenta una alta PRESUNTA como motivo registrado (no baja la mortalidad);
--   · lo que elija una persona en la Papelera (archive_set_egreso) manda; archive_set_egreso y
--     archive_set_egreso_si_vacio NO cambian.
-- La app muestra el automático en la Papelera, marcado «(automático)», mientras no haya motivo registrado.
--
-- Se aplica completo (idempotente). Reversa al final (comentada).
-- APLICADA en producción el 4 dic 2026 (migraciones egresos_corte_0600_20261204 y _v2); primera corrida con p_dias = 60:
-- 280 alta presunta, 87 no fue egreso. pg_cron «egresos-corte-0600-leon» (0 12 * * * UTC) activo.
-- ═══════════════════════════════════════════════════════════════════════════════════════

-- Fecha de ingreso → 'YYYY-MM-DD' ('' si no se entiende o no existe, p. ej. 31/02). La hoja (censo-sync) guarda ISO;
-- la app guarda dd/mm/aa (también acepta dd.mm.aa y dd-mm-aaaa, con hora al final o sin ella).
create or replace function public.pl_fecha_iso(t text)
 returns text
 language plpgsql
 immutable
 set search_path to 'public'
as $function$
declare m text[]; y int;
begin
  m := regexp_match(btrim(coalesce(t, '')), '^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$');
  if m is not null then
    return to_char(make_date(m[1]::int, m[2]::int, m[3]::int), 'YYYY-MM-DD');
  end if;
  m := regexp_match(btrim(coalesce(t, '')), '^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s.*)?$');
  if m is not null then
    y := m[3]::int; if y < 100 then y := 2000 + y; end if;
    return to_char(make_date(y, m[2]::int, m[1]::int), 'YYYY-MM-DD');
  end if;
  return '';
exception when others then
  return '';
end $function$;

-- Búsqueda de las otras copias del mismo expediente (el corte la hace por cada copia candidata).
create index if not exists archive_exp_btrim_idx on public.archive ((btrim(coalesce(patient_data->>'exp', ''))));

-- ¿Comparten al menos 2 palabras del nombre? (con el mismo exp y la misma fecha de ingreso basta: PERES→PEREZ, UAN→JUAN)
create or replace function public.pl_nombre_2p(a text, b text)
 returns boolean
 language sql
 stable
 set search_path to 'public'
as $function$
  select (select count(distinct w) from unnest(regexp_split_to_array(public.pl_name_norm(a), '\s+')) w
           where length(w) >= 2 and w = any(regexp_split_to_array(public.pl_name_norm(b), '\s+'))) >= 2
$function$;

-- ¿Las dos copias (patient_data + archived_at) son la MISMA hospitalización de la MISMA persona?
-- Persona: mismo exp y nombre compatible (con la misma fecha de ingreso, 2 palabras en común); si ninguna tiene exp, el MISMO nombre y nunca un «no identificado» (si solo una
-- tiene exp no se emparejan). Hospitalización: misma fecha de ingreso; si falta en alguna, ≤ 2 días entre copias.
create or replace function public.pl_misma_hosp(a jsonb, a_at timestamptz, b jsonb, b_at timestamptz)
 returns boolean
 language plpgsql
 stable
 set search_path to 'public'
as $function$
declare ea text := btrim(coalesce(a->>'exp', '')); eb text := btrim(coalesce(b->>'exp', ''));
        ia text; ib text; na text;
begin
  ia := public.pl_fecha_iso(a->>'ingreso'); ib := public.pl_fecha_iso(b->>'ingreso');
  if ea <> '' then
    if eb <> ea then return false; end if;
    -- nombre compatible; con la MISMA fecha de ingreso basta compartir 2 palabras (PERES→PEREZ, MA.→MARIA)
    if not public.pl_same_person(a->>'nombre', b->>'nombre')
       and not (ia <> '' and ia = ib and public.pl_nombre_2p(a->>'nombre', b->>'nombre')) then
      return false;
    end if;
  else
    na := public.pl_name_norm(a->>'nombre');
    if eb <> '' or na = '' or public.pl_name_placeholder(a->>'nombre') or public.pl_name_norm(b->>'nombre') <> na then return false; end if;
  end if;
  if ia <> '' and ib <> '' then return ia = ib; end if;
  return abs(extract(epoch from b_at - a_at)) < 2 * 86400;
end $function$;

create or replace function public.pl_egresos_corte(p_dias int default 14, p_min_horas int default 1)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  r record; v_tipo text; v_mot text; v_exp text; v_ing text; v_nom text; v_est text; v_et text; n int;
  v_vivo boolean; v_reg boolean; v_despues boolean; v_murio boolean; v_mia boolean; v_antes uuid[];
  ts text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  cuenta jsonb := '{}'::jsonb;
begin
  for r in
    select a.id, a.patient_data pd, a.note_data nd, a.archived_at
      from public.archive a
     where a.archived_at > now() - make_interval(days => greatest(p_dias, 1))
       and a.archived_at <= now() - make_interval(hours => greatest(p_min_horas, 0))
       and jsonb_typeof(a.patient_data) = 'object'
       and coalesce(a.note_data->>'_egreso_tipo', '') = ''
       and coalesce(a.note_data->>'_egreso_auto_tipo', '') = ''
       and not (coalesce(a.note_data, '{}'::jsonb) ? '_egreso_tipo_ts')
       and coalesce(a.note_data->>'_egreso', '') !~* 'CAMBIOS DE ESTE iPad|DUPLICADO|CAMA REASIGNADA \(otra persona'
       and (nullif(btrim(coalesce(a.patient_data->>'nombre', '')), '') is not null
            or nullif(btrim(coalesce(a.patient_data->>'exp', '')), '') is not null)
     order by a.archived_at
     for update of a skip locked
  loop
    v_exp := btrim(coalesce(r.pd->>'exp', ''));
    v_est := btrim(upper(translate(coalesce(r.pd->>'estado', ''), 'ÁÉÍÓÚÜáéíóúü', 'AEIOUUaeiouu')));
    v_et  := btrim(upper(translate(coalesce(r.nd->>'_egreso', ''), 'ÁÉÍÓÚÜáéíóúü', 'AEIOUUaeiouu')));
    v_ing := public.pl_fecha_iso(r.pd->>'ingreso');
    v_nom := public.pl_name_norm(r.pd->>'nombre');
    -- (1) ¿sigue viva en el censo, en la misma hospitalización? (fila creada ≤ 1 día después si falta la fecha)
    v_vivo := exists (select 1 from public.patients p
                       where btrim(coalesce(p.exp, '')) = v_exp
                         and (case when v_exp <> '' then public.pl_same_person(p.nombre, r.pd->>'nombre')
                                                         or (v_ing <> '' and public.pl_fecha_iso(p.ingreso::text) = v_ing and public.pl_nombre_2p(p.nombre, r.pd->>'nombre'))
                                   else v_nom <> '' and not public.pl_name_placeholder(r.pd->>'nombre') and public.pl_name_norm(p.nombre) = v_nom end)
                         and case when v_ing <> '' and public.pl_fecha_iso(p.ingreso::text) <> ''
                                  then public.pl_fecha_iso(p.ingreso::text) = v_ing
                                  else coalesce(p.created_at, now()) < r.archived_at + interval '1 day' end);
    -- Las otras copias de la misma hospitalización:
    --   v_reg     una POSTERIOR tiene motivo registrado (hoja o persona), o una ANTERIOR tiene uno FINAL (no «cambio de
    --             servicio»: de UCI puede regresar a piso y salir después) → el egreso ya está decidido en esa;
    --   v_despues hay una POSTERIOR que no se descartó a mano («no fue egreso» o borrada) → esta no es la última;
    --   v_murio   una ANTERIOR dice defunción (una posterior puede traer el ESTADO viejo).
    select coalesce(bool_or(case when b.archived_at > r.archived_at then coalesce(b.note_data->>'_egreso_tipo', '') not in ('', 'no_egreso')
                                 else coalesce(b.note_data->>'_egreso_tipo', '') not in ('', 'no_egreso', 'cambio_servicio') end), false),
           coalesce(bool_or(b.archived_at > r.archived_at and coalesce(b.note_data->>'_egreso_tipo', '') <> 'no_egreso'
                            and not (coalesce(b.note_data->>'_egreso_tipo', '') = '' and coalesce(b.note_data, '{}'::jsonb) ? '_egreso_tipo_ts')), false),
           coalesce(bool_or(b.archived_at < r.archived_at
                            and (btrim(upper(translate(coalesce(b.patient_data->>'estado', ''), 'ÁÉÍÓÚÜáéíóúü', 'AEIOUUaeiouu'))) ~ '^(DEFUNCI|FALLEC|FINAD|OBITO|MURIO|MUERT|ALTA POR (DEFUNCI|FALLEC|OBITO|MUERT))'
                                 or btrim(upper(translate(coalesce(b.note_data->>'_egreso', ''), 'ÁÉÍÓÚÜáéíóúü', 'AEIOUUaeiouu'))) ~ '^(DEFUNCI|FALLEC|FINAD|OBITO|MURIO|MUERT|ALTA POR (DEFUNCI|FALLEC|OBITO|MUERT))')), false),
           coalesce(array_agg(b.id) filter (where b.archived_at < r.archived_at), '{}')
      into v_reg, v_despues, v_murio, v_antes
      from public.archive b
     where b.id <> r.id and btrim(coalesce(b.patient_data->>'exp', '')) = v_exp
       and jsonb_typeof(b.patient_data) = 'object'
       and coalesce(b.note_data->>'_egreso', '') !~* 'CAMBIOS DE ESTE iPad|DUPLICADO|CAMA REASIGNADA \(otra persona'
       and public.pl_misma_hosp(r.pd, r.archived_at, b.patient_data, b.archived_at);
    if v_vivo then
      v_tipo := 'no_egreso'; v_mot := 'sigue en el censo';
    -- Una DEFUNCIÓN escrita en ESTA copia nunca se esconde (ni por un motivo registrado en una copia anterior: la alta
    -- se suspendió y regresó). Si además hay una copia posterior duplicada, esa queda como «no fue egreso» (2.ª pasada).
    elsif (v_est ~ '^(DEFUNCI|FALLEC|FINAD|OBITO|MURIO|MUERT|ALTA POR (DEFUNCI|FALLEC|OBITO|MUERT))' or v_et ~ '^(DEFUNCI|FALLEC|FINAD|OBITO|MURIO|MUERT|ALTA POR (DEFUNCI|FALLEC|OBITO|MUERT))') and not v_despues then
      v_tipo := 'defuncion'; v_mot := 'estado del censo';
    elsif v_reg then
      v_tipo := 'no_egreso'; v_mot := 'egreso registrado en otra copia';
    elsif v_despues then
      v_tipo := 'no_egreso'; v_mot := 'siguió en el censo';
    -- (3) DEFUNCIÓN en esta copia o en una anterior. El ESTADO se lee solo por cómo EMPIEZA.
    elsif v_murio or v_est ~ '^(DEFUNCI|FALLEC|FINAD|OBITO|MURIO|MUERT|ALTA POR (DEFUNCI|FALLEC|OBITO|MUERT))' or v_et ~ '^(DEFUNCI|FALLEC|FINAD|OBITO|MURIO|MUERT|ALTA POR (DEFUNCI|FALLEC|OBITO|MUERT))' then
      v_tipo := 'defuncion'; v_mot := 'estado del censo';
    elsif v_est ~ '^ALTA VOLUNTARI' or v_et ~ '^ALTA VOLUNTARI' then
      v_tipo := 'alta_voluntaria'; v_mot := 'estado del censo';
    elsif v_est ~ '^((PASA|INGRESA|SE TRASLADA|TRASLADO|TRASLADAD[OA]) A (LA )?)?(UCI|UTI|UCIA|TERAPIA INTENSIVA)([^A-Z]|$)' then
      v_tipo := 'cambio_servicio'; v_mot := 'estado del censo';
    elsif v_est ~ '^(TRASLADO|TRASLADAD[OA]|SE TRASLADA) A ' or v_et ~ '^TRASLAD' then
      v_tipo := 'traslado'; v_mot := 'estado del censo';
    elsif v_est ~ '^ALTA([^A-Z]|$)' or v_et ~ '^ALTA([^A-Z]|$)' then
      v_tipo := 'alta'; v_mot := 'estado del censo';
    elsif v_exp <> '' and exists (select 1 from public.altas_docs d
                                   where btrim(coalesce(d.exp, '')) = v_exp
                                     and d.creado_en > r.archived_at - interval '5 days'
                                     and d.creado_en < r.archived_at + interval '2 days') then
      v_tipo := 'alta'; v_mot := 'nota de egreso en la app';
    else
      v_tipo := 'alta'; v_mot := 'sin dato, presunta';
    end if;
    update public.archive
       set note_data = coalesce(note_data, '{}'::jsonb)
           || jsonb_build_object('_egreso_auto_tipo', v_tipo, '_egreso_auto_motivo', v_mot, '_egreso_auto_ts', ts)
     where id = r.id and coalesce(note_data->>'_egreso_tipo', '') = '' and coalesce(note_data->>'_egreso_auto_tipo', '') = '';
    get diagnostics n = row_count;
    if n = 1 then
      cuenta := jsonb_set(cuenta, array[v_tipo], to_jsonb(coalesce((cuenta->>v_tipo)::int, 0) + 1));
    end if;
  end loop;
  -- Segunda pasada: una copia que un corte ANTERIOR clasificó como egreso deja de serlo si su hospitalización ya tiene el
  -- egreso en otra copia: con motivo REGISTRADO (hoja o persona), o automático en una copia POSTERIOR (la quitaron de la
  -- hoja por error y regresó). Nunca toca un motivo registrado ni uno borrado a propósito.
  for r in
    select a.id, a.patient_data pd, a.note_data nd, a.archived_at
      from public.archive a
     where a.archived_at > now() - make_interval(days => greatest(p_dias, 1) + 60)
       and jsonb_typeof(a.patient_data) = 'object'
       and coalesce(a.note_data->>'_egreso_tipo', '') = ''
       and not (coalesce(a.note_data, '{}'::jsonb) ? '_egreso_tipo_ts')
       and coalesce(a.note_data->>'_egreso_auto_tipo', '') not in ('', 'no_egreso')
     for update of a skip locked
  loop
    v_mia := btrim(upper(translate(coalesce(r.pd->>'estado', ''), 'ÁÉÍÓÚÜáéíóúü', 'AEIOUUaeiouu'))) ~ '^(DEFUNCI|FALLEC|FINAD|OBITO|MURIO|MUERT|ALTA POR (DEFUNCI|FALLEC|OBITO|MUERT))'
          or btrim(upper(translate(coalesce(r.nd->>'_egreso', ''), 'ÁÉÍÓÚÜáéíóúü', 'AEIOUUaeiouu'))) ~ '^(DEFUNCI|FALLEC|FINAD|OBITO|MURIO|MUERT|ALTA POR (DEFUNCI|FALLEC|OBITO|MUERT))';
    if exists (select 1 from public.archive b
                where b.id <> r.id and btrim(coalesce(b.patient_data->>'exp', '')) = btrim(coalesce(r.pd->>'exp', ''))
                  and jsonb_typeof(b.patient_data) = 'object'
                  and coalesce(b.note_data->>'_egreso', '') !~* 'CAMBIOS DE ESTE iPad|DUPLICADO|CAMA REASIGNADA \(otra persona'
                  and ((b.archived_at > r.archived_at and coalesce(b.note_data->>'_egreso_tipo', '') not in ('', 'no_egreso'))
                       or (b.archived_at < r.archived_at and coalesce(b.note_data->>'_egreso_tipo', '') not in ('', 'no_egreso', 'cambio_servicio')
                           and not v_mia)   -- una DEFUNCIÓN escrita en esta copia no la quita un motivo de una copia anterior
                       or (b.archived_at > r.archived_at and coalesce(b.note_data->>'_egreso_tipo', '') = ''
                           and coalesce(b.note_data->>'_egreso_auto_tipo', '') not in ('', 'no_egreso')))
                  and public.pl_misma_hosp(r.pd, r.archived_at, b.patient_data, b.archived_at)) then
      update public.archive
         set note_data = note_data || jsonb_build_object('_egreso_auto_tipo', 'no_egreso', '_egreso_auto_motivo', 'egreso en otra copia', '_egreso_auto_ts', ts)
       where id = r.id;
      cuenta := jsonb_set(cuenta, array['reclasificadas'], to_jsonb(coalesce((cuenta->>'reclasificadas')::int, 0) + 1));
    end if;
  end loop;
  return cuenta;
end $function$;
revoke all on function public.pl_egresos_corte(int, int) from public, anon, authenticated;
revoke all on function public.pl_fecha_iso(text) from public, anon, authenticated;
revoke all on function public.pl_misma_hosp(jsonb, timestamptz, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public.pl_nombre_2p(text, text) from public, anon, authenticated;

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
--   drop function public.pl_egresos_corte(int, int); drop function public.pl_fecha_iso(text);
--   drop function public.pl_misma_hosp(jsonb, timestamptz, jsonb, timestamptz); drop function public.pl_nombre_2p(text, text);
--   drop index if exists public.archive_exp_btrim_idx;
--   Para quitar lo que clasificó el corte (no toca ningún motivo registrado por la hoja o una persona):
--   update public.archive set note_data = note_data - '_egreso_auto_tipo' - '_egreso_auto_motivo' - '_egreso_auto_ts'
--    where note_data ? '_egreso_auto_tipo';
-- ───────────────────────────────────────────────────────────────────────────────────────
