-- Nota de ingreso → APP y PA de la ficha. Función: supabase/functions/ingresos. Nace apagada (activo = false).
-- Encender:            update public.ingresos_config set activo = true where id = 1;
-- Documento nuevo:     update public.ingresos_config set docs = docs || 'ID_DEL_DOCUMENTO' where id = 1;
create table if not exists public.ingresos_config (
  id integer primary key default 1 check (id = 1),
  activo boolean not null default false,
  docs text[] not null,
  modelo text not null default 'claude-haiku-5-5',
  token text not null default encode(extensions.gen_random_bytes(32), 'hex')
);
create table if not exists public.ingresos_notas (
  patient_id uuid primary key references public.patients(id) on delete cascade,
  cama text, estado text not null, porque text, huella text, fecha_nota date, app text, pa text,
  intentos integer not null default 0, aplicada_en timestamptz, actualizada_en timestamptz not null default now()
);
alter table public.ingresos_config enable row level security;
alter table public.ingresos_notas enable row level security;
revoke all on public.ingresos_config, public.ingresos_notas from anon, authenticated;
grant select, insert, update on public.ingresos_config, public.ingresos_notas to service_role;

insert into public.ingresos_config (docs) values (array['10Yit2wuT6KVBcKwO5zpGM3Da4iC18f9M7lISEvBL-ow', '11IA22XboQPhV-h9oK419Z7Tq1avFEECHG5moCblRvrI']) on conflict (id) do nothing;

-- Único camino a la ficha: con la fila bloqueada, solo cajas vacías, con copia previa y firma «Nota de ingreso».
create or replace function public.ingresos_aplicar(p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v public.ingresos_notas; n public.notes; ck jsonb; meta jsonb; por jsonb; sello jsonb; va_app boolean; va_pa boolean;
begin
  if not (select activo from public.ingresos_config where id = 1) then return 'apagado'; end if;
  select * into v from public.ingresos_notas where patient_id = p_id and estado = 'propuesta' and aplicada_en is null;
  if not found then return 'sin_propuesta'; end if;
  if not exists (select 1 from public.patients where id = p_id and upper(coalesce(esp, '')) !~ '(^|[/+, ])(NCX|URO)') then return 'excluido'; end if;
  insert into public.notes (patient_id) values (p_id) on conflict (patient_id) do nothing;
  select * into n from public.notes where patient_id = p_id for update;
  va_app := btrim(coalesce(n.app, ''), E' \n\t\r') = '' and coalesce(v.app, '') <> '';
  va_pa  := btrim(coalesce(n.pa,  ''), E' \n\t\r') = '' and coalesce(v.pa,  '') <> '';
  if va_app or va_pa then
    insert into public.restauraciones_respaldo (patient_id, cama, motivo, note) values (p_id, v.cama, 'antes de llenar con la nota de ingreso', to_jsonb(n));
    sello := jsonb_build_object('u', 'Nota de ingreso', 'i', 'NI', 't', to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
    ck := coalesce(n.checklist, '{}'::jsonb);
    meta := coalesce(ck -> '__pl_note_meta', '{}'::jsonb);
    por := coalesce(meta -> 'by', '{}'::jsonb);
    if va_app then por := por || jsonb_build_object('app', sello); end if;
    if va_pa  then por := por || jsonb_build_object('pa',  sello); end if;
    update public.notes set app = case when va_app then v.app else app end, pa = case when va_pa then v.pa else pa end,
      checklist = ck || jsonb_build_object('__pl_note_meta', meta || jsonb_build_object('by', por)), updated_by = 'Nota de ingreso'
    where patient_id = p_id;
  end if;
  update public.ingresos_notas set aplicada_en = now(), actualizada_en = now() where patient_id = p_id;
  return concat_ws('+', case when va_app then 'app' end, case when va_pa then 'pa' end);
end $$;

-- Llama a la función solo si hay un ingreso de los últimos 10 días con APP o PA vacío y sin llenar todavía.
create or replace function public.ingresos_disparar(p_prueba boolean default false) returns bigint
language plpgsql security definer set search_path = '' as $$
declare rid bigint;
begin
  if not p_prueba and not exists (
    select 1 from public.patients p left join public.notes n on n.patient_id = p.id left join public.ingresos_notas i on i.patient_id = p.id
    where coalesce(p.ingreso, (p.created_at at time zone 'America/Mexico_City')::date) >= current_date - 10 and upper(coalesce(p.esp, '')) !~ '(^|[/+, ])(NCX|URO)' and i.aplicada_en is null
      and (btrim(coalesce(n.app, ''), E' \n\t\r') = '' or btrim(coalesce(n.pa, ''), E' \n\t\r') = '')) then return null; end if;
  select net.http_post(url := 'https://vkxplmrzyqlamxpbtmes.supabase.co/functions/v1/ingresos', body := jsonb_build_object('prueba', p_prueba),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-ingresos-token', (select token from public.ingresos_config where id = 1)), timeout_milliseconds := 140000) into rid;
  return rid;
end $$;
revoke execute on function public.ingresos_aplicar(uuid), public.ingresos_disparar(boolean) from public, anon, authenticated;
grant execute on function public.ingresos_aplicar(uuid) to service_role;

select cron.schedule('ingresos-nota', '6-59/10 * * * *', 'select public.ingresos_disparar()');
