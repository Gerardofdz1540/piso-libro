-- 🧱 Freno de copias viejas (22 dic 2026). Un equipo atrasado mezcla su copia con la nota vigente y manda valores viejos como si
-- fueran cambios suyos: borraba cirugías, interconsultas y pendientes de los demás (bitácora 69934, 70583, 70732, 70733). La base
-- lo detecta y conserva lo vigente, sin depender de la versión que tenga el equipo.
--   · public.pl_visto: memoria exacta de lo que ha tenido cada nota (huellas de renglones, valores y cirugías) y qué equipo lo puso.
--     La llena el trigger pl_visto_notes. La bitácora no sirve para esto: recorta a 6000 letras y junta ediciones seguidas.
--   · Pruebas de que un guardado viene de una copia vieja: FUERTE = la fecha de los signos retrocede, o le falta una cirugía que
--     registró otro equipo; DÉBIL = una caja trae un sello (__pl_note_meta.by.<caja>.t) más viejo que el guardado (> 10 min).
--   · Cirugías: solo las quita su marca nueva en checklist.__cx_borradas {id: hora} o el equipo que la registró. Una quitada no revive
--     salvo con ↩ Regresar («hora|R») o si la regresa el mismo equipo que la quitó. Una cirugía no vuelve a un contenido anterior
--     que otro equipo ya cambió, salvo con sello nuevo.
--   · Textos sin sello nuevo, en una copia vieja: queda lo vigente más los renglones que nunca habían estado (escritos sin internet).
--     Sin pruebas, si el texto revive renglones ya quitados y además le faltan vigentes, se unen los dos.
--   · Casillas, drenajes y demás: con prueba fuerte no vuelven a un valor anterior que otro equipo ya cambió.
--   · 📌 _ptReminders: se unen por id (gana el cambio más reciente); borrar uno deja su marca, nunca lo quita.
-- Nada se tira: lo frenado queda en public.copias_frenadas. Los signos (pm_*) los cuida además pl_pase_monotono; la entrega,
-- pl_entrega_protegida; los labs, notes_preserve_lab_history. Corre ANTES que pl_by_monotono (orden alfabético), que es quien iguala
-- los sellos. Sin sesión de la app (SQL, cron, robots) o con pl.entrega_libre no actúa. Se puede correr otra vez.
create table if not exists public.copias_frenadas (
  id bigint generated always as identity primary key,
  ts timestamptz not null default now(),
  patient_id text, equipo text, usuario text, dispositivo text, ua text,
  cajas text[], dudosa boolean not null default false, llego jsonb, quedo jsonb
);
alter table public.copias_frenadas add column if not exists equipo text, add column if not exists dudosa boolean not null default false;
create index if not exists copias_frenadas_patient_idx on public.copias_frenadas (patient_id);
alter table public.copias_frenadas enable row level security;
revoke all on public.copias_frenadas from anon, authenticated;

-- caja: «c:»columna, «k:»llave del checklist, «cx:»id de cirugía. h: «*» último equipo que la cambió, «+» quién la registró,
-- «l»+md5 renglón, «v»+md5 valor completo (en pm_*, con su día), «i»+id de drenaje,
-- «-» quién quitó la cirugía.
create table if not exists public.pl_visto (
  patient_id text not null, caja text not null, h text not null, equipo text, ts timestamptz not null default now(),
  primary key (patient_id, caja, h)
);
alter table public.pl_visto enable row level security;
revoke all on public.pl_visto from anon, authenticated;

create or replace function public.pl_num(t text) returns numeric language sql immutable as $fn$ select case when t ~ '^\d{1,20}(\.\d+)?$' then t::numeric else 0 end $fn$;
create or replace function public.pl_limpio(t text) returns text language sql immutable as $fn$ select btrim(normalize(t), E' \t\r') $fn$;

create or replace function public.pl_equipo() returns text language plpgsql stable set search_path = public, pg_temp as $fn$
declare cl jsonb; hdr jsonb;
begin
  begin cl := nullif(current_setting('request.jwt.claims', true), '')::jsonb; exception when others then cl := null; end;
  if cl is null then return 'sql'; elsif coalesce(cl->>'role', '') = 'service_role' then return 'robot'; end if;
  begin hdr := nullif(current_setting('request.headers', true), '')::jsonb; exception when others then hdr := null; end;
  return md5(coalesce(cl->>'sub', '') || '|' || coalesce(left(hdr->>'x-pl-device', 80), '') || '|' || coalesce(left(hdr->>'user-agent', 200), ''));
end $fn$;

-- lock_timeout: si algo tiene ocupada la memoria, el guardado no espera (se pierde esa huella, no el guardado)
create or replace function public.pl_visto_notes() returns trigger language plpgsql security definer set search_path = public, pg_temp set lock_timeout = '1s' as $fn$
declare
  cols constant text[] := array['app', 'pa', 'drenajes', 'qx', 'manejo', 'sangrado', 'sv', 'balance', 'pendientes'];
  oj jsonb := '{}'; nj jsonb; o jsonb := '{}'; n jsonb; eq text; pid text; c text; k text; v jsonb;
begin
  if tg_op = 'DELETE' then delete from public.pl_visto where patient_id = old.patient_id::text; return null; end if;
  -- Lo que repone la base (reingreso) no es de quien ingresó al paciente
  nj := to_jsonb(new); eq := case when nj->>'updated_by' = 'db-restore' or coalesce(current_setting('pl.entrega_libre', true), '') = 'on' then 'sql' else public.pl_equipo() end; pid := new.patient_id::text;
  n := case when jsonb_typeof(new.checklist) = 'object' then new.checklist else '{}'::jsonb end;
  if tg_op = 'UPDATE' then oj := to_jsonb(old); o := case when jsonb_typeof(old.checklist) = 'object' then old.checklist else '{}'::jsonb end; end if;
  for c, k, v in
    select 'c:' || x, x, nj->x from unnest(cols) x where nj->x is distinct from oj->x and (tg_op = 'UPDATE' or coalesce(nj->>x, '') <> '')
    union all
    select 'k:' || e.key, e.key, e.value from jsonb_each(n) e where e.value is distinct from o->e.key and left(e.key, 2) <> '__' and e.key not in ('_ptReminders', 'pm_hist')
  loop
    insert into public.pl_visto as p (patient_id, caja, h, equipo) values (pid, c, '*', eq) on conflict (patient_id, caja, h) do update set equipo = excluded.equipo, ts = now();
    insert into public.pl_visto (patient_id, caja, h, equipo) values (pid, c, 'v' || md5(case when left(k, 3) = 'pm_' then coalesce(n->>'pm_fecha', '') else '' end || v::text), eq) on conflict do nothing;
    if jsonb_typeof(v) = 'string' and left(k, 3) <> 'pm_' then
      insert into public.pl_visto (patient_id, caja, h, equipo) select distinct pid, c, 'l' || md5(public.pl_limpio(l)), eq from unnest(string_to_array(v #>> '{}', E'\n')) l where public.pl_limpio(l) <> '' on conflict do nothing;
    elsif k = 'dispositivos' and jsonb_typeof(v) = 'array' then
      insert into public.pl_visto (patient_id, caja, h, equipo) select distinct pid, c, 'i' || (e->>'id'), eq from jsonb_array_elements(v) e where coalesce(e->>'id', '') <> '' on conflict do nothing;
    elsif k = 'cirugias' and jsonb_typeof(v) = 'array' then
      insert into public.pl_visto as p (patient_id, caja, h, equipo)
        select distinct on (e->>'id', z.h) pid, 'cx:' || (e->>'id'), z.h, eq from jsonb_array_elements(v) e, lateral (values ('*'), ('+'), ('v' || md5(e::text))) z(h)
         where coalesce(e->>'id', '') <> '' and not (z.h = '+' and exists (select 1 from jsonb_array_elements(case when jsonb_typeof(o->'cirugias') = 'array' then o->'cirugias' else '[]'::jsonb end) y where y->>'id' = e->>'id')) and not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(o->'cirugias') = 'array' then o->'cirugias' else '[]'::jsonb end) y where y = e)
        on conflict (patient_id, caja, h) do update set equipo = excluded.equipo, ts = now() where p.h = '*';
      insert into public.pl_visto as p (patient_id, caja, h, equipo)   -- quién la quitó
        select distinct pid, 'cx:' || (y->>'id'), '-', eq from jsonb_array_elements(case when jsonb_typeof(o->'cirugias') = 'array' then o->'cirugias' else '[]'::jsonb end) y
         where coalesce(y->>'id', '') <> '' and not exists (select 1 from jsonb_array_elements(v) e where e->>'id' = y->>'id')
        on conflict (patient_id, caja, h) do update set equipo = excluded.equipo, ts = now();
    end if;
  end loop;
  return null;
exception when others then
  raise warning 'pl_visto_notes: % (%)', sqlerrm, sqlstate; return null;   -- nunca impide guardar
end $fn$;

create or replace function public.pl_a_copia_vieja() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  cols constant text[] := array['app', 'pa', 'drenajes', 'qx', 'manejo', 'sangrado', 'sv', 'balance', 'pendientes'];
  cajas constant text[] := array['c:app', 'c:pa', 'c:drenajes', 'c:qx', 'c:manejo', 'c:pendientes', 'k:pendientes_r1', 'k:pendientes_mips', 'k:pendientes_m', 'k:interconsultas', 'k:cultivos'];
  hoy text := to_char((now() at time zone 'America/Mexico_City') + interval '1 day', 'YYYY-MM-DD');
  oj jsonb; nj jsonb; o jsonb; n jsonb; r jsonb; cc jsonb := '{}'; ob jsonb; nb jsonb; hdr jsonb; pid text; eq text;
  c text; k text; ov jsonb; nv jsonb; x jsonb; e record; q text; qts timestamptz; os timestamptz; ns timestamptz; t text; s text;
  fuerte boolean := false; debil boolean := false; sellado boolean; atrasadas text[] := '{}'; dudosas text[] := '{}'; tardias text[] := '{}'; repite boolean;
  frenadas text[] := '{}'; dud boolean := true; llego jsonb := '{}'; quedo jsonb := '{}';
  bo jsonb; bn jsonb; bm jsonb; co jsonb; cn jsonb; cx jsonb; ol text[]; olc text[]; nl text[]; res text[]; i int;
begin
  if coalesce(current_setting('pl.entrega_libre', true), '') = 'on' then return new; end if;
  eq := public.pl_equipo(); if eq in ('sql', 'robot') then return new; end if;
  if jsonb_typeof(old.checklist) is distinct from 'object' or jsonb_typeof(new.checklist) is distinct from 'object' then return new; end if;
  o := old.checklist; n := new.checklist; r := n; oj := to_jsonb(old); nj := to_jsonb(new); pid := new.patient_id::text;
  ob := case when jsonb_typeof(o #> '{__pl_note_meta,by}') = 'object' then o #> '{__pl_note_meta,by}' else '{}'::jsonb end;
  nb := case when jsonb_typeof(n #> '{__pl_note_meta,by}') = 'object' then n #> '{__pl_note_meta,by}' else '{}'::jsonb end;

  -- 1) ¿Hay pruebas de copia vieja?
  if o->>'pm_fecha' ~ '^\d{4}-\d{2}-\d{2}$' and o->>'pm_fecha' <= hoy and n ? 'pm_fecha' and coalesce(n->>'pm_fecha', '') < o->>'pm_fecha'
     and coalesce(n->>'__pm_regreso', '') <= coalesce(o->>'__pm_regreso', '') then fuerte := true; end if;
  for c, k in
    select 'c:' || y, y from unnest(cols) y where oj->y is distinct from nj->y
    union all
    select 'k:' || z.key, z.key from jsonb_each(o) z
     where z.value is distinct from n->z.key and left(z.key, 2) <> '__' and z.key not in ('cirugias', 'qx_fecha', '_ptReminders', 'pm_fecha', 'pm_hist')
       and (left(z.key, 3) <> 'pm_' or n->'pm_fecha' is not distinct from o->'pm_fecha')
  loop
    os := public.pl_sello_t(ob->k); ns := public.pl_sello_t(nb->k);
    if ns is not null and (os is null or ns > os) then   -- sello nuevo: a propósito (escrito sin internet y subido tarde: ver «tardías»)
      if ns < now() - interval '10 minutes' then tardias := tardias || c; end if; continue;
    end if;
    if ns < os and os <= now() + interval '10 minutes' then
      if ns > now() - interval '10 minutes' then continue; end if;                                           -- dos a la vez: gana la última
      atrasadas := atrasadas || c; debil := true;
    else dudosas := dudosas || c; end if;
  end loop;

  -- Vaciar tres cajas o más de un golpe no es de una persona: es una copia vacía
  if (select count(*) from unnest(dudosas) d, lateral (select case when left(d, 2) = 'c:' then oj->substr(d, 3) else o->substr(d, 3) end a, case when left(d, 2) = 'c:' then nj->substr(d, 3) else n->substr(d, 3) end b) w
       where left(d, 5) <> 'k:pm_' and jsonb_typeof(w.a) in ('string', 'array', 'object') and w.a not in ('""', '[]', '{}') and (w.b is null or w.b in ('""', '[]', '{}', 'null'))) >= 3 then fuerte := true; end if;

  -- 2) Cirugías
  bo := case when jsonb_typeof(o->'__cx_borradas') = 'object' then o->'__cx_borradas' else '{}'::jsonb end;
  bn := case when jsonb_typeof(n->'__cx_borradas') = 'object' then n->'__cx_borradas' else '{}'::jsonb end;
  select coalesce(jsonb_object_agg(y, greatest(coalesce(bo->>y, '') collate "C", coalesce(bn->>y, '') collate "C")), '{}'::jsonb) into bm from (select jsonb_object_keys(bo) y union select jsonb_object_keys(bn)) z;
  if jsonb_typeof(o->'cirugias') = 'array' and n ? 'cirugias' and n->'cirugias' is distinct from o->'cirugias' then
    co := o->'cirugias'; cn := case when jsonb_typeof(n->'cirugias') = 'array' then n->'cirugias' else '[]'::jsonb end; cx := '[]';
    sellado := coalesce(public.pl_sello_t(nb->'cirugias') > coalesce(public.pl_sello_t(ob->'cirugias'), '-infinity'), false);
    -- Las que llegan
    for e in select y.v, y.v->>'id' id, (select w from jsonb_array_elements(co) w where w->>'id' = y.v->>'id' limit 1) ant from jsonb_array_elements(cn) with ordinality y(v, ord) order by ord loop
      x := e.v;
      if coalesce(e.id, '') <> '' then
        if e.ant is null then
          -- Ya se había quitado: no revive, salvo ↩ Regresar o el mismo equipo que la quitó
          if coalesce(bm->>e.id, '') <> '' and bm->>e.id not like '%|R' then
            select p.equipo into q from public.pl_visto p where p.patient_id = pid and p.caja = 'cx:' || e.id and p.h = '-';
            continue when fuerte or debil or q is distinct from eq or bn->>e.id is distinct from bo->>e.id;
            bm := bm || jsonb_build_object(e.id, to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z|R"'));
          elsif coalesce(bm->>e.id, '') = '' and not sellado and exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = 'cx:' || e.id and p.equipo is distinct from eq) then
            continue;   -- ya había estado y se quitó antes de que hubiera marcas
          end if;
        elsif e.ant <> e.v and not sellado then
          select p.equipo into q from public.pl_visto p where p.patient_id = pid and p.caja = 'cx:' || e.id and p.h = '*';
          if q is distinct from eq and exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = 'cx:' || e.id and p.h = 'v' || md5(e.v::text)) then x := e.ant; end if;
        end if;
      end if;
      cx := cx || jsonb_build_array(x);
    end loop;
    -- Las que faltan
    for e in select w v, w->>'id' id from jsonb_array_elements(co) w where coalesce(w->>'id', '') <> '' and not exists (select 1 from jsonb_array_elements(cn) y where y->>'id' = w->>'id') loop
      continue when coalesce(bn->>e.id, '') collate "C" > coalesce(bo->>e.id, '') collate "C" and bn->>e.id not like '%|R';   -- quitada a propósito
      q := null; select p.equipo into q from public.pl_visto p where p.patient_id = pid and p.caja = 'cx:' || e.id and p.h = '+' and p.ts > now() - interval '15 minutes';
      -- La quita el equipo que la acaba de registrar: la base le pone su marca. Después de 15 min hace falta el botón de quitar de la
      -- versión nueva: dos iPads iguales con la misma cuenta se ven como un solo equipo.
      if q = eq and not fuerte and not debil then
        bm := bm || jsonb_build_object(e.id, to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')); continue;
      end if;
      -- Un renglón vacío (➕ cirugía sin llenar) lo quita cualquiera
      if not fuerte and not debil and not exists (select 1 from jsonb_each(e.v) y where y.key not in ('id', 'fecha') and y.value not in ('""', 'null', 'false', '[]', '{}')) then
        bm := bm || jsonb_build_object(e.id, to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')); continue;
      end if;
      cx := cx || jsonb_build_array(e.v);
      -- Prueba de copia vieja, salvo que la acaben de registrar (dos guardados que se cruzan)
      continue when exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = 'cx:' || e.id and p.h = '+' and p.ts > now() - interval '2 minutes');
      fuerte := true;
    end loop;
    if cx is distinct from cn then
      if (select count(*) from jsonb_array_elements(cx) y where not co @> jsonb_build_array(y)) = 0 and jsonb_array_length(cx) = jsonb_array_length(co) then cx := co;
      else select coalesce(jsonb_agg(y order by case when y->>'fecha' ~ '^\d{4}-' then y->>'fecha' end nulls last, z), '[]'::jsonb) into cx from jsonb_array_elements(cx) with ordinality w(y, z); end if;
      t := case when cx = co then coalesce(o->>'qx_fecha', '') else coalesce((select max(y->>'fecha') from jsonb_array_elements(cx) y where y->>'fecha' ~ '^\d{4}-\d{2}-\d{2}$'), o->>'qx_fecha', '') end;
      r := r || jsonb_build_object('cirugias', cx); frenadas := frenadas || 'cirugias'::text; dud := false;
      llego := llego || jsonb_build_object('cirugias', n->'cirugias'); quedo := quedo || jsonb_build_object('cirugias', cx);
      if coalesce(n->>'qx_fecha', '') <> t then   -- la fecha POP sigue a la cirugía más reciente
        r := r || jsonb_build_object('qx_fecha', t); frenadas := frenadas || 'qx_fecha'::text;
        llego := llego || jsonb_build_object('qx_fecha', n->'qx_fecha'); quedo := quedo || jsonb_build_object('qx_fecha', t);
      end if;
    end if;
  end if;
  if fuerte and coalesce(o->>'qx_fecha', '') <> '' and not ('cirugias' = any (frenadas)) and n->'qx_fecha' is distinct from o->'qx_fecha' and n->'cirugias' is not distinct from o->'cirugias' then
    r := r || jsonb_build_object('qx_fecha', o->'qx_fecha'); frenadas := frenadas || 'qx_fecha'::text; dud := false;
    llego := llego || jsonb_build_object('qx_fecha', n->'qx_fecha'); quedo := quedo || jsonb_build_object('qx_fecha', o->'qx_fecha');
  end if;
  if bm is distinct from bn then r := r || jsonb_build_object('__cx_borradas', bm); end if;

  -- 3) 📌 No olvidar: unión por id
  if jsonb_typeof(o->'_ptReminders') = 'array' and n->'_ptReminders' is distinct from o->'_ptReminders' then
    nv := case when jsonb_typeof(n->'_ptReminders') = 'array' then n->'_ptReminders' else '[]'::jsonb end;
    select coalesce(jsonb_agg(case when y.previo is not null and public.pl_num(y.previo->>'u') > public.pl_num(w->>'u') then y.previo else w end order by z), '[]'::jsonb)
           || coalesce((select jsonb_agg(a) from jsonb_array_elements(o->'_ptReminders') a where coalesce(a->>'id', '') <> '' and (coalesce(a->>'del', '') not in ('true', '1') or public.pl_num(a->>'u') > extract(epoch from now() - interval '30 days') * 1000)
                and not exists (select 1 from jsonb_array_elements(nv) b where b->>'id' = a->>'id')), '[]'::jsonb)
      into x from jsonb_array_elements(nv) with ordinality g(w, z)
      left join lateral (select a as previo from jsonb_array_elements(o->'_ptReminders') a where coalesce(a->>'id', '') <> '' and a->>'id' = w->>'id' limit 1) y on true;
    if x is distinct from nv then
      r := r || jsonb_build_object('_ptReminders', x); frenadas := frenadas || '_ptReminders'::text; dud := false;
      llego := llego || jsonb_build_object('_ptReminders', nv); quedo := quedo || jsonb_build_object('_ptReminders', x);
    end if;
  end if;

  -- 4) Cajas y casillas
  foreach c in array atrasadas || dudosas || tardias loop
    k := substr(c, 3); ov := case when left(c, 2) = 'c:' then oj->k else o->k end; nv := case when left(c, 2) = 'c:' then nj->k else n->k end;
    q := null; select p.equipo, p.ts into q, qts from public.pl_visto p where p.patient_id = pid and p.caja = c and p.h = '*';
    if c = any (tardias) then
      -- Se escribió sin internet: vale lo suyo, más los renglones que otro equipo agregó en las 12 h previas y que no alcanzó a ver
      continue when q is not distinct from eq or jsonb_typeof(ov) is distinct from 'string' or jsonb_typeof(nv) is distinct from 'string' or left(k, 3) = 'pm_'
        or not (c = any (cajas) or position(E'\n' in (ov #>> '{}') || (nv #>> '{}')) > 0);
      select string_agg(g.l, E'\n' order by g.z) into s from unnest(string_to_array(ov #>> '{}', E'\n')) with ordinality g(l, z)
       where public.pl_limpio(g.l) ~ '[[:alnum:]]' and not exists (select 1 from unnest(string_to_array(nv #>> '{}', E'\n')) y where ltrim(public.pl_limpio(y), '✓✔☑ ') = ltrim(public.pl_limpio(g.l), '✓✔☑ '))
         and exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = c and p.h = 'l' || md5(public.pl_limpio(g.l)) and p.equipo is distinct from eq and p.ts > public.pl_sello_t(nb->k) - interval '12 hours');
      continue when s is null;
      x := to_jsonb(ltrim(rtrim(nv #>> '{}', E' \n') || E'\n' || s, E'\n')); dud := false;
      if left(c, 2) = 'c:' then cc := cc || jsonb_build_object(k, x); else r := r || jsonb_build_object(k, x); end if;
      frenadas := frenadas || k; llego := llego || jsonb_build_object(k, nv); quedo := quedo || jsonb_build_object(k, x);
      continue;
    end if;
    -- El mismo envío otra vez (la app reintenta si se perdió la respuesta): se queda lo que ya se había resuelto
    repite := exists (select 1 from public.copias_frenadas f where f.patient_id = pid and f.equipo = eq and f.dudosa and f.llego->k = nv and f.quedo->k = ov and f.ts > now() - interval '10 minutes');
    -- Lo último lo puso este mismo equipo hace poco (p. ej. ↩ Regresar): pasa, salvo que a esta caja ya se le haya frenado una copia vieja.
    continue when q = eq and not repite and qts > now() - case when fuerte then interval '15 minutes' when debil then interval '2 hours' else interval '100 years' end
      and not exists (select 1 from public.copias_frenadas f where f.patient_id = pid and not f.dudosa and k = any (f.cajas) and f.equipo = eq and f.ts > now() - interval '2 days');
    x := nv;
    if jsonb_typeof(ov) = 'string' and jsonb_typeof(nv) = 'string' and left(k, 3) <> 'pm_' and (c = any (cajas) or position(E'\n' in (ov #>> '{}') || (nv #>> '{}')) > 0) then
      ol := string_to_array(ov #>> '{}', E'\n'); select coalesce(array_agg(public.pl_limpio(l) order by z), '{}') into olc from unnest(ol) with ordinality g(l, z);
      select coalesce(array_agg(public.pl_limpio(l) order by z) filter (where public.pl_limpio(l) <> ''), '{}') into nl from unnest(string_to_array(nv #>> '{}', E'\n')) with ordinality g(l, z);
      if fuerte or debil then
        res := ol;
        if not fuerte and cardinality(nl) <= 500 and cardinality(ol) <= 500 then   -- lo que este equipo escribió hace poco y ahora no trae, lo borró
          select coalesce(array_agg(l order by z), '{}') into res from unnest(ol) with ordinality g(l, z) where public.pl_limpio(l) = '' or public.pl_limpio(l) = any (nl)
            or not exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = c and p.h = 'l' || md5(public.pl_limpio(l)) and p.equipo = eq and p.ts > now() - interval '30 minutes')
            or exists (select 1 from unnest(nl) m where position(public.pl_limpio(l) in m) > 0);
        end if;
        if cardinality(nl) > 500 then
          select res || coalesce(array_agg(l order by z), '{}') into res from unnest(nl) with ordinality g(l, z) where l ~ '[[:alnum:]]' and l not in (select unnest(olc))
            and ('l' || md5(l)) not in (select p.h from public.pl_visto p where p.patient_id = pid and p.caja = c);
          nl := '{}';
        end if;
        foreach t in array nl loop
          continue when t = any (select public.pl_limpio(l) from unnest(res) l) or t !~ '[[:alnum:]]'
            or exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = c and p.h = 'l' || md5(t));
          -- El mismo renglón ya marcado (✓), o el que este equipo sigue tecleando: se cambia, no se repite
          select min(g.z) into i from unnest(res) with ordinality g(l, z) where public.pl_limpio(l) <> '' and (ltrim(public.pl_limpio(l), '✓✔☑ ') = ltrim(t, '✓✔☑ ')
            or ((left(t, length(public.pl_limpio(l))) = public.pl_limpio(l) or right(t, length(public.pl_limpio(l)) + 3) = ' - ' || public.pl_limpio(l)) and exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = c and p.h = 'l' || md5(public.pl_limpio(l)) and p.equipo = eq and p.ts > now() - interval '30 minutes')));
          if i is not null then res[i] := t; else
            while cardinality(res) > 0 and public.pl_limpio(res[cardinality(res)]) = '' loop res := res[1:cardinality(res) - 1]; end loop;
            res := res || t;
          end if;
        end loop;
        x := case when res = ol then ov else to_jsonb(array_to_string(res, E'\n')) end; dud := false;
      elsif repite then x := ov;
      elsif q is not null and qts < now() - interval '15 minutes'
        and exists (select 1 from unnest(olc) l where l ~ '[[:alnum:]]' and not (ltrim(l, '✓✔☑ ') = any (select ltrim(m, '✓✔☑ ') from unnest(nl) m)))
        and exists (select 1 from unnest(nl) l where length(l) > 3 and not (ltrim(l, '✓✔☑ ') = any (select ltrim(m, '✓✔☑ ') from unnest(olc) m))
                     and exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = c and p.h = 'l' || md5(l))) then
        -- Sin pruebas, pero revive renglones quitados y le faltan vigentes: se unen los dos, sin perder nada
        select ov #>> '{}' into s; s := rtrim(s, E' \n');
        select s || coalesce(E'\n' || string_agg(l, E'\n' order by z), '') into s from unnest(nl) with ordinality g(l, z) where not (l = any (olc));
        x := to_jsonb(s);
      end if;
    elsif k = 'dispositivos' and jsonb_typeof(ov) = 'array' and jsonb_typeof(nv) = 'array' then
      if fuerte then
        select ov || coalesce(jsonb_agg(y order by z), '[]'::jsonb) into x from jsonb_array_elements(nv) with ordinality g(y, z)
         where coalesce(y->>'id', '') <> '' and not exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = c and p.h = 'i' || (y->>'id'));
        dud := false;
      elsif debil then
        if exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = c and p.h = 'v' || md5(nv::text)) then x := ov;
        else x := nv || coalesce((select jsonb_agg(y order by z) from jsonb_array_elements(ov) with ordinality g(y, z) where coalesce(y->>'id', '') <> '' and not exists (select 1 from jsonb_array_elements(nv) m where m->>'id' = y->>'id')), '[]'::jsonb); end if;
        dud := false;
      end if;
    elsif c = any (atrasadas) or (fuerte and (nv is null or nv in ('""', 'false', '[]', '{}') or exists (select 1 from public.pl_visto p where p.patient_id = pid and p.caja = c and p.h = 'v' || md5(case when left(k, 3) = 'pm_' then coalesce(n->>'pm_fecha', '') else '' end || nv::text)))) then
      x := ov; dud := false;
    end if;
    continue when x is not distinct from nv;
    if left(c, 2) = 'c:' then cc := cc || jsonb_build_object(k, x); else r := r || jsonb_build_object(k, x); end if;
    frenadas := frenadas || k; llego := llego || jsonb_build_object(k, nv); quedo := quedo || jsonb_build_object(k, x);
  end loop;

  if cardinality(frenadas) > 0 then
    begin hdr := nullif(current_setting('request.headers', true), '')::jsonb; exception when others then hdr := null; end;
    insert into public.copias_frenadas (patient_id, equipo, usuario, dispositivo, ua, cajas, dudosa, llego, quedo)
      values (pid, eq, left(hdr->>'x-pl-user', 80), left(hdr->>'x-pl-device', 80), left(hdr->>'user-agent', 200), frenadas, dud, llego, quedo);
    perform set_config('pl.modificado', 'on', true);   -- que el UPDATE no se suprima: así el equipo atrasado recibe lo vigente
  end if;
  if r is distinct from n then new.checklist := r; end if;
  if cc <> '{}'::jsonb then new := jsonb_populate_record(new, cc); end if;
  return new;
exception when others then
  raise warning 'pl_a_copia_vieja: % (%)', sqlerrm, sqlstate;   -- una falla del freno nunca impide guardar
  return new;
end $fn$;

-- Llena la memoria con la bitácora (y con lo que hay hoy en cada nota). Una sola vez, al instalar; se puede repetir: nunca pisa lo ya guardado.
create or replace function public.pl_visto_sembrar(hasta timestamptz default 'infinity') returns bigint language plpgsql security definer set search_path = public, pg_temp set client_min_messages = warning as $fn$
declare n0 bigint; n1 bigint;
begin
  select count(*) into n0 from public.pl_visto;
  create temp table if not exists _pls (id bigint, ts timestamptz, pid text, eq text, caja text, k text, de text, a text, v0 jsonb, v1 jsonb) on commit drop;
  truncate _pls;
  insert into _pls (id, ts, pid, eq, caja, k, de, a)
    select l.id, l.ts, l.record_id, case when l.user_id is null then 'sql' else md5(l.user_id::text || '|' || coalesce(l.dispositivo, '') || '|' || coalesce(left(l.ua, 200), '')) end, z.caja, z.k, z.de, z.a
      from public.audit_log l, lateral (
        select 'k:' || key caja, key k, value->>'de' de, value->>'a' a from jsonb_each(case when jsonb_typeof(l.diff->'checklist') = 'object' then l.diff->'checklist' else '{}'::jsonb end)
         where left(key, 1) <> '_' and key <> 'pm_hist' and jsonb_typeof(value) = 'object'
        union all
        select 'c:' || key, key, to_jsonb(coalesce(value->>'de', ''))::text, to_jsonb(coalesce(value->>'a', ''))::text from jsonb_each(l.diff)
         where key in ('app', 'pa', 'drenajes', 'qx', 'manejo', 'sangrado', 'sv', 'balance', 'pendientes') and jsonb_typeof(value) = 'object') z
     where l.tabla = 'notes' and l.op = 'UPDATE' and l.ts < hasta and jsonb_typeof(l.diff) = 'object' and exists (select 1 from public.notes t where t.patient_id::text = l.record_id);
  update _pls set v0 = case when de is json then de::jsonb end, v1 = case when a is json then a::jsonb end;   -- lo recortado a 6000 letras no se puede leer: se omite
  if hasta = 'infinity' then   -- lo vigente
    insert into _pls (id, ts, pid, caja, k, v1) select 9e18::bigint, now(), t.patient_id::text, z.caja, z.k, z.v from public.notes t, lateral (
      select 'k:' || key caja, key k, value v from jsonb_each(case when jsonb_typeof(t.checklist) = 'object' then t.checklist else '{}'::jsonb end) where left(key, 1) <> '_' and key <> 'pm_hist'
      union all select 'c:' || key, key, value from jsonb_each(to_jsonb(t)) where key in ('app', 'pa', 'drenajes', 'qx', 'manejo', 'sangrado', 'sv', 'balance', 'pendientes') and coalesce(value #>> '{}', '') <> '') z;
  end if;
  insert into public.pl_visto (patient_id, caja, h, equipo, ts) select distinct on (pid, caja) pid, caja, '*', eq, ts from _pls where eq is not null order by pid, caja, id desc on conflict do nothing;
  insert into public.pl_visto (patient_id, caja, h, equipo, ts) select distinct on (pid, caja, h) pid, caja, h, eq, ts from (
    select pid, caja, 'v' || md5(v1::text) h, eq, ts, id from _pls where v1 is not null and left(k, 3) <> 'pm_' union all select pid, caja, 'v' || md5(v0::text), null, ts, id - 1 from _pls where v0 is not null and left(k, 3) <> 'pm_'
    union all select pid, caja, 'l' || md5(public.pl_limpio(l)), eq, ts, id from _pls, unnest(string_to_array(v1 #>> '{}', E'\n')) l where jsonb_typeof(v1) = 'string' and left(k, 3) <> 'pm_' and public.pl_limpio(l) <> ''
    union all select pid, caja, 'l' || md5(public.pl_limpio(l)), null, ts, id - 1 from _pls, unnest(string_to_array(v0 #>> '{}', E'\n')) l where jsonb_typeof(v0) = 'string' and left(k, 3) <> 'pm_' and public.pl_limpio(l) <> ''
    union all select pid, caja, 'i' || (e->>'id'), null, ts, id - 1 from _pls, jsonb_array_elements(case when jsonb_typeof(v0) = 'array' then v0 else '[]'::jsonb end) e where k = 'dispositivos' and coalesce(e->>'id', '') <> ''
    union all select pid, caja, 'i' || (e->>'id'), eq, ts, id from _pls, jsonb_array_elements(case when jsonb_typeof(v1) = 'array' then v1 else '[]'::jsonb end) e where k = 'dispositivos' and coalesce(e->>'id', '') <> ''
  ) q order by pid, caja, h, id on conflict do nothing;
  -- Cirugías: contenidos vistos, quién la cambió al último y quién la registró
  create temp table if not exists _plc (id bigint, ts timestamptz, pid text, eq text, cid text, v1 jsonb, v0 jsonb, leido boolean) on commit drop;
  truncate _plc;
  insert into _plc select p.id, p.ts, p.pid, p.eq, e->>'id', e, (select w from jsonb_array_elements(case when jsonb_typeof(p.v0) = 'array' then p.v0 else '[]'::jsonb end) w where w->>'id' = e->>'id' limit 1), p.v0 is not null or coalesce(p.de, '') = ''
    from _pls p, jsonb_array_elements(case when jsonb_typeof(p.v1) = 'array' then p.v1 else '[]'::jsonb end) e where p.k = 'cirugias' and coalesce(e->>'id', '') <> '';
  insert into _plc select p.id, p.ts, p.pid, null, e->>'id', null, e, false from _pls p, jsonb_array_elements(case when jsonb_typeof(p.v0) = 'array' then p.v0 else '[]'::jsonb end) e where p.k = 'cirugias' and coalesce(e->>'id', '') <> '';
  insert into public.pl_visto (patient_id, caja, h, equipo, ts) select distinct on (pid, cid, h) pid, 'cx:' || cid, h, eq, ts from (
    select pid, cid, 'v' || md5(v1::text) h, eq, ts, id from _plc where v1 is not null union all select pid, cid, 'v' || md5(v0::text), null, ts, id - 1 from _plc where v0 is not null) q order by pid, cid, h, id on conflict do nothing;
  insert into public.pl_visto (patient_id, caja, h, equipo, ts) select distinct on (pid, cid) pid, 'cx:' || cid, '*', eq, ts from _plc where eq is not null and leido and v1 is distinct from v0 order by pid, cid, id desc on conflict do nothing;
  insert into public.pl_visto (patient_id, caja, h, equipo, ts) select distinct on (pid, cid) pid, 'cx:' || cid, '+', eq, ts from _plc where eq is not null and leido and v0 is null order by pid, cid, id on conflict do nothing;
  select count(*) into n1 from public.pl_visto; return n1 - n0;
end $fn$;

revoke all on function public.pl_a_copia_vieja(), public.pl_visto_notes(), public.pl_equipo(), public.pl_visto_sembrar(timestamptz), public.pl_num(text), public.pl_limpio(text) from public, anon, authenticated;
drop trigger if exists pl_visto_notes on public.notes;
create trigger pl_visto_notes after insert or update or delete on public.notes for each row execute function public.pl_visto_notes();
drop trigger if exists pl_a_copia_vieja on public.notes;
create trigger pl_a_copia_vieja before update on public.notes for each row execute function public.pl_a_copia_vieja();
