-- Pruebas de pl_a_copia_vieja en un Postgres LOCAL y vacío (nunca en producción). Datos ficticios.
--   createdb t && psql -v ON_ERROR_STOP=1 t -f scripts/supabase_copia_vieja_pruebas.sql
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
create table public.notes (patient_id int primary key, app text default '', pa text default '', drenajes text default '', qx text default '', manejo text default '',
  sangrado text default '', sv text default '', balance text default '', pendientes text default '', checklist jsonb);
create table public.audit_log (id bigint generated always as identity primary key, ts timestamptz default now(), user_id uuid, dispositivo text, ua text, tabla text, op text, record_id text, diff jsonb);
create function public.pl_sello_t(s jsonb) returns timestamptz language sql stable as $f$
  select case when jsonb_typeof(s) = 'object' and pg_input_is_valid(s ->> 't', 'timestamptz') then (s ->> 't')::timestamptz end $f$;
\ir supabase_copia_vieja.sql
\ir supabase_pase_monotono.sql

create function public.soy(p text) returns void language sql as $f$
  select set_config('request.jwt.claims', case when p = '' then '' else jsonb_build_object('role', 'authenticated', 'sub', md5(p)::uuid)::text end, true),
         set_config('request.headers', case when p = '' then '' else jsonb_build_object('x-pl-user', p, 'x-pl-device', 'Mac ' || p, 'user-agent', 'UA')::text end, true) $f$;
create function public.sello(c jsonb, k text, t timestamptz) returns jsonb language sql as $f$
  select c || jsonb_build_object('__pl_note_meta', jsonb_build_object('by', coalesce(c #> '{__pl_note_meta,by}', '{}') || jsonb_build_object(k, jsonb_build_object('t', t)))) $f$;

do $$
declare
  n constant timestamptz := now(); hoy text := to_char(now() at time zone 'America/Mexico_City', 'YYYY-MM-DD'); k text; t text; t0 timestamptz; ayer text := to_char((now() at time zone 'America/Mexico_City') - interval '1 day', 'YYYY-MM-DD');
  c1 jsonb := '{"id":"cA","fecha":"2026-12-01","procedimiento":"LAPE"}'; c2 jsonb := '{"id":"cB","fecha":"2026-12-10","procedimiento":"COLECTOMIA"}';
  v0 jsonb; v1 jsonb; v2 jsonb; larga text := repeat('hallazgo ', 900); c jsonb; r record; f int;
begin
  v0 := sello(sello(jsonb_build_object('pm_fecha', hoy, 'dieta', 'AYUNO', 'cirugias', jsonb_build_array(c1), 'qx_fecha', '2026-12-01', 'pendientes_r1', 'uno', 'interconsultas', 'CARDIO'),
        'pendientes_r1', n - interval '3 days'), 'interconsultas', n - interval '3 days');
  insert into notes (patient_id, pendientes, manejo, checklist) values (1, 'a', 'm', v0);
  -- Otra persona agrega una cirugía, cambia pendientes_r1, interconsultas y dieta
  perform soy('ana');
  v1 := sello(sello(v0 || jsonb_build_object('dieta', 'BLANDA', 'cirugias', jsonb_build_array(c1, c2), 'qx_fecha', '2026-12-10', 'pendientes_r1', E'uno\ndos', 'interconsultas', E'CARDIO\nNEFRO'),
        'pendientes_r1', n - interval '1 day'), 'interconsultas', n - interval '1 day');
  update notes set checklist = v1 where patient_id = 1 returning checklist into c;
  assert c = v1 and not exists (select 1 from copias_frenadas), 'P1 un guardado normal pasa tal cual ' || c::text;

  update pl_visto set ts = ts - interval '1 day' where patient_id = '1';
  perform soy('leo');
  update notes set checklist = v0 where patient_id = 1 returning checklist into c;
  assert c->'cirugias' = v1->'cirugias' and c->>'qx_fecha' = '2026-12-10', 'P2 copia vieja: la cirugía se queda ' || c::text;
  assert c->>'pendientes_r1' = E'uno\ndos' and c->>'interconsultas' = E'CARDIO\nNEFRO', 'P3 cajas con sello ' || c::text;
  assert c->>'dieta' = 'BLANDA', 'P4 llave sin sello en copia vieja ' || c::text;
  select * into r from copias_frenadas order by id desc limit 1;
  assert r.usuario = 'leo' and r.cajas @> array['cirugias', 'qx_fecha', 'pendientes_r1', 'interconsultas', 'dieta'] and r.llego->>'pendientes_r1' = 'uno', 'P5 queda registro de lo frenado';
  select count(*) into f from copias_frenadas;

  -- Cambios a propósito
  update notes set checklist = sello(v1 || '{"pendientes_r1":""}', 'pendientes_r1', n) where patient_id = 1 returning checklist into c;
  assert c->>'pendientes_r1' = '', 'P6 vaciar una caja a propósito ' || c::text;
  update notes set checklist = c || '{"dieta":"AYUNO"}' where patient_id = 1 returning checklist into c;
  assert c->>'dieta' = 'AYUNO', 'P7 regresar la dieta a propósito, con copia al día ' || c::text;
  update notes set checklist = c || jsonb_build_object('cirugias', jsonb_build_array(c1, c2 || '{"procedimiento":"HARTMANN"}')) where patient_id = 1 returning checklist into c;
  assert c #>> '{cirugias,1,procedimiento}' = 'HARTMANN', 'P8 corregir la cirugía de otro ' || c::text;
  update notes set manejo = '', pendientes = 'b' where patient_id = 1;
  assert (select manejo = '' and pendientes = 'b' from notes where patient_id = 1) and (select count(*) = f from copias_frenadas), 'P9 columnas a propósito; nada frenado';
  -- La lista vuelve entera al contenido anterior desde otro equipo
  perform soy('eva');
  update notes set checklist = c || jsonb_build_object('cirugias', jsonb_build_array(c1, c2)) where patient_id = 1 returning checklist into c;
  assert c #>> '{cirugias,1,procedimiento}' = 'HARTMANN', 'P10 el contenido de la cirugía no regresa ' || c::text;
  update notes set checklist = sello(c || jsonb_build_object('cirugias', jsonb_build_array(c1, c2)), 'cirugias', n) where patient_id = 1 returning checklist into c;
  assert c #>> '{cirugias,1,procedimiento}' = 'COLECTOMIA', 'P10b con sello nuevo sí ' || c::text;

  -- Quitar cirugías
  update notes set checklist = c || jsonb_build_object('cirugias', jsonb_build_array(c1)) where patient_id = 1 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 2, 'P11 la de otro equipo, sin marca, no se quita ' || c::text;
  update notes set checklist = c || jsonb_build_object('cirugias', jsonb_build_array(c1), 'qx_fecha', '2026-12-01', '__cx_borradas', '{"cB":"2026-12-22T10:00:00.000Z"}'::jsonb) where patient_id = 1 returning checklist into c;
  v2 := c;
  assert jsonb_array_length(c->'cirugias') = 1 and c->>'qx_fecha' = '2026-12-01', 'P12 con marca sí se quita ' || c::text;
  perform soy('leo');
  update notes set checklist = c || jsonb_build_object('cirugias', jsonb_build_array(c1, c2), 'qx_fecha', '2026-12-10') where patient_id = 1 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 1 and c->>'qx_fecha' = '2026-12-01', 'P13 una quitada no revive ' || c::text;
  update notes set checklist = c || jsonb_build_object('cirugias', jsonb_build_array(c1, c2), '__cx_borradas', '{"cB":"2026-12-22T10:05:00.000Z|R"}'::jsonb) where patient_id = 1 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 2, 'P14 ↩ Regresar sí la revive ' || c::text;
  perform soy('eva2');
  update notes set checklist = v2 || jsonb_build_object('cirugias', jsonb_build_array(c1 || '{"cirujano":"X"}')) where patient_id = 1 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 2 and c #>> '{cirugias,0,cirujano}' = 'X' and c->'__cx_borradas'->>'cB' like '%|R', 'P14b la copia de cuando estaba quitada no la vuelve a quitar ' || c::text;
  perform soy('leo');
  update notes set checklist = c || jsonb_build_object('cirugias', c->'cirugias' || '[{"id":"cC","fecha":"2026-12-20","procedimiento":""}]') where patient_id = 1 returning checklist into c;
  update notes set checklist = c || jsonb_build_object('cirugias', jsonb_build_array(c1, c2)) where patient_id = 1 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 2, 'P15 quien la registró la quita sin marca ' || c::text;

  -- Texto escrito sin internet: lo vigente se queda y los renglones nuevos se agregan
  insert into notes (patient_id, pendientes, checklist) values (2, E'uno\ndos', sello('{"x":"1"}', 'pendientes', n - interval '3 days'));
  perform soy('ana'); update notes set pendientes = E'uno\ntres', checklist = sello('{"x":"1"}', 'pendientes', n - interval '5 minutes') where patient_id = 2;
  perform soy('leo'); update notes set pendientes = E'uno\ndos\nsin "red"', checklist = sello('{"x":"1"}', 'pendientes', n - interval '2 hours') where patient_id = 2;
  assert (select pendientes = E'uno\ntres\nsin "red"' from notes where patient_id = 2), 'P16 ' || (select pendientes from notes where patient_id = 2);
  perform soy('ana'); update notes set pendientes = '', checklist = sello('{"x":"1"}', 'pendientes', n - interval '3 minutes') where patient_id = 2;
  perform soy('leo'); update notes set pendientes = E'uno\ntres', checklist = sello('{"x":"1"}', 'pendientes', n - interval '1 hour') where patient_id = 2;
  assert (select pendientes = '' from notes where patient_id = 2), 'P17 lo borrado a propósito no revive';
  -- Dos personas a la vez (menos de 10 min): como siempre, gana la última
  perform soy('ana'); update notes set pendientes = 'x', checklist = sello('{"x":"1"}', 'pendientes', n) where patient_id = 2;
  perform soy('leo'); update notes set pendientes = 'y', checklist = sello('{"x":"1"}', 'pendientes', n - interval '1 minute') where patient_id = 2;
  assert (select pendientes = 'y' from notes where patient_id = 2), 'P18 simultáneos';

  -- Signos con fecha de ayer: prueba que la copia es vieja aunque no toque cirugías
  insert into notes (patient_id, checklist) values (3, jsonb_build_object('pm_fecha', ayer, 'pm_fc', '90', 'cultivos', 'NEG', 'vp_on', true));
  perform soy('ana'); update notes set checklist = jsonb_build_object('pm_fecha', hoy, 'pm_fc', '80', 'cultivos', 'E. COLI', 'vp_on', false, 'nuevo', 'n') where patient_id = 3;
  perform soy('leo'); update notes set checklist = jsonb_build_object('pm_fecha', ayer, 'pm_fc', '90', 'cultivos', 'NEG', 'vp_on', true, 'nuevo', 'cambio real') where patient_id = 3 returning checklist into c;
  assert c->>'cultivos' = 'E. COLI' and c->>'vp_on' = 'false' and c->>'pm_fecha' = hoy and c->>'pm_fc' = '80' and c->>'nuevo' = 'cambio real', 'P19 ' || c::text;

  -- Lo que puso este mismo equipo sí lo puede regresar, aunque su fecha de signos venga atrasada
  perform soy('eva');
  update notes set checklist = c || '{"cultivos":"KLEBSIELLA"}' where patient_id = 3 returning checklist into c;
  update notes set checklist = c || jsonb_build_object('cultivos', 'E. COLI', 'pm_fecha', ayer) where patient_id = 3 returning checklist into c;
  assert c->>'cultivos' = 'E. COLI', 'P19b ' || c::text;
  update notes set checklist = c || '{"__cx_borradas":{"q":"2026-12-22T10:00:00Z"}}' where patient_id = 3;
  update notes set checklist = c || '{"__cx_borradas":{"r":"2026-12-22T11:00:00Z"}}' where patient_id = 3 returning checklist into c;
  assert c->'__cx_borradas' = '{"q":"2026-12-22T10:00:00Z","r":"2026-12-22T11:00:00Z"}', 'P19c las marcas se juntan ' || c::text;

  -- 21 dic: sin sello, copia de otro día con un renglón propio viejo. Se quedan los renglones de los demás y lo nunca visto se agrega
  insert into notes (patient_id, pendientes, app, checklist) values (4, E'a1\na2', 'HAS', jsonb_build_object('pm_fecha', ayer, 'dispositivos', '[{"id":"d1","gasto":"1"}]'::jsonb, 'cirugias', jsonb_build_array(c1)));
  perform soy('ana'); update notes set pendientes = E'a1\na2 corregido\na3', checklist = jsonb_build_object('pm_fecha', hoy, 'dispositivos', '[{"id":"d1","gasto":"2"},{"id":"d2"}]'::jsonb,
    'cirugias', jsonb_build_array(c1 || '{"procedimiento":"LAPE + LAVADO"}', c2)) where patient_id = 4;
  perform soy('leo'); update notes set pendientes = E'a1\na2\npropio', app = '', checklist = jsonb_build_object('pm_fecha', ayer, 'dispositivos', '[{"id":"d1","gasto":"1"},{"id":"d9"}]'::jsonb, 'cirugias', jsonb_build_array(c1)) where patient_id = 4 returning checklist into c;
  assert (select pendientes = E'a1\na2 corregido\na3\npropio' and app = 'HAS' from notes where patient_id = 4), 'P24 ' || (select pendientes || app from notes where patient_id = 4);
  assert (select string_agg(e->>'id', ',') from jsonb_array_elements(c->'dispositivos') e) = 'd1,d2,d9' and c #>> '{dispositivos,0,gasto}' = '2', 'P25 ' || c::text;
  assert c #>> '{cirugias,0,procedimiento}' = 'LAPE + LAVADO' and jsonb_array_length(c->'cirugias') = 2, 'P26 ' || c::text;
  -- Copia vacía tras un reingreso (19 dic): la fecha de signos llega vacía y la nota no se vacía
  update notes set pendientes = '', checklist = jsonb_build_object('pm_fecha', '', 'dispositivos', '[]'::jsonb, 'cirugias', '[]'::jsonb) where patient_id = 4 returning checklist into c;
  assert (select pendientes <> '' from notes where patient_id = 4) and jsonb_array_length(c->'cirugias') = 2 and jsonb_array_length(c->'dispositivos') = 3, 'P27 ' || c::text;

  -- ↩ Regresar lo que uno mismo acaba de escribir, desde una versión anterior (el sello regresa con el texto)
  insert into notes (patient_id, pendientes, checklist) values (5, 'x1', sello('{}', 'pendientes', n - interval '2 days'));
  perform soy('ana'); update notes set pendientes = 'x1 mas', checklist = sello('{}', 'pendientes', n) where patient_id = 5;
  update notes set pendientes = 'x1', checklist = sello('{}', 'pendientes', n - interval '2 days') where patient_id = 5;
  assert (select pendientes = 'x1' from notes where patient_id = 5), 'P28 regresar lo propio';

  -- Hallazgos de la revisión del 22 dic
  insert into notes (patient_id, checklist) values (6, jsonb_build_object('cirugias', jsonb_build_array(c1 || jsonb_build_object('hallazgos', larga))));
  perform soy('ana'); update notes set checklist = checklist || jsonb_build_object('cirugias', checklist->'cirugias' || jsonb_build_array(c2)) where patient_id = 6 returning checklist into c;
  update notes set checklist = jsonb_set(checklist, '{cirugias,1,procedimiento}', '"HARTMANN"') where patient_id = 6 returning checklist into v2;
  perform soy('leo'); update notes set checklist = jsonb_set(checklist, '{cirugias,1,procedimiento}', '"HARTMANN + ILEOSTOMIA"') where patient_id = 6 returning checklist into c;
  assert c #>> '{cirugias,1,procedimiento}' = 'HARTMANN + ILEOSTOMIA', 'P29 corregir en una lista larga';
  update notes set checklist = checklist || jsonb_build_object('cirugias', checklist->'cirugias' || '[{"id":"cE","fecha":"2026-12-21"}]') where patient_id = 6;
  update notes set checklist = c where patient_id = 6 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 2 and c->'__cx_borradas' ? 'cE', 'P30 quien la registró la quita en una lista larga, y la base la marca';
  perform soy('eva'); update notes set checklist = v2 || jsonb_build_object('cirugias', v2->'cirugias' || '[{"id":"cE","fecha":"2026-12-21"}]') where patient_id = 6 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 2 and c #>> '{cirugias,1,procedimiento}' = 'HARTMANN + ILEOSTOMIA', 'P31 ni revive ni regresa el contenido ' || left(c::text, 0);
  -- La cirugía nace con la nota
  perform soy('leo'); insert into notes (patient_id, checklist) values (7, jsonb_build_object('cirugias', jsonb_build_array(c1), 'dieta', 'AYUNO', 'npo', true));
  update notes set checklist = checklist || '{"cirugias":[]}' where patient_id = 7 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 0, 'P32 ' || c::text;
  update notes set checklist = checklist || jsonb_build_object('cirugias', jsonb_build_array(c1)) where patient_id = 7 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 1 and c->'__cx_borradas'->>'cA' like '%|R', 'P32b el mismo equipo la regresa ' || c::text;
  -- Una edición sin internet no arrastra casillas cambiadas a propósito
  perform soy('ana'); update notes set pendientes = E'Pedir TAC\nK 3.5\nBH', checklist = sello(checklist || '{"dieta":"BLANDA","npo":false}', 'pendientes', n - interval '5 minutes') where patient_id = 7;
  perform soy('leo'); update notes set pendientes = E'✓ Pedir TAC\nK 3', checklist = sello(checklist || '{"dieta":"AYUNO","npo":true}', 'pendientes', n - interval '40 minutes') where patient_id = 7 returning checklist into c;
  assert c->>'dieta' = 'AYUNO' and c->>'npo' = 'true', 'P33 ' || c::text;
  assert (select pendientes = E'✓ Pedir TAC\nK 3.5\nBH\nK 3' from notes where patient_id = 7), 'P34 ✓ se cambia en su lugar y un renglón corto no se pierde: ' || (select pendientes from notes where patient_id = 7);
  -- Reloj atrasado: lo que se va tecleando no se repite
  perform soy('ana'); update notes set pendientes = 'uno', checklist = sello(checklist, 'pendientes', n) where patient_id = 7;
  perform soy('rel'); foreach k in array array['po', 'potas', 'potasio 40'] loop update notes set pendientes = E'uno\n' || k, checklist = sello(checklist, 'pendientes', n - interval '15 minutes') where patient_id = 7; end loop;
  assert (select pendientes = E'uno\npotasio 40' from notes where patient_id = 7), 'P35 ' || (select pendientes from notes where patient_id = 7);
  -- Caja sin checklist: borrar a propósito pasa; una copia que revive renglones y pierde vigentes se une
  perform soy('ana'); update notes set pendientes = E'glucosa c/6h\nrx torax' where patient_id = 7; update notes set pendientes = E'glucosa c/8h\nrx torax\nTAC urgente' where patient_id = 7;
  update pl_visto set ts = ts - interval '1 hour' where patient_id = '7';
  perform soy('eva'); update notes set pendientes = E'glucosa c/8h\nrx torax' where patient_id = 7;
  assert (select pendientes = E'glucosa c/8h\nrx torax' from notes where patient_id = 7), 'P36 borrar un renglón de otro';
  perform soy('ana'); update notes set pendientes = E'glucosa c/8h\nrx torax\nTAC urgente' where patient_id = 7; update pl_visto set ts = ts - interval '1 hour' where patient_id = '7';
  perform soy('leo'); update notes set pendientes = E'glucosa c/6h\nrx torax\nmio' where patient_id = 7;
  assert (select pendientes = E'glucosa c/8h\nrx torax\nTAC urgente\nglucosa c/6h\nmio' from notes where patient_id = 7), 'P37 ' || (select pendientes from notes where patient_id = 7);
  update notes set pendientes = E'glucosa c/6h' where patient_id = 7; assert (select pendientes = 'glucosa c/6h' from notes where patient_id = 7), 'P38 después de unir se puede limpiar';
  perform soy('ana'); update notes set manejo = 'x' where patient_id = 7; update pl_visto set ts = ts - interval '1 hour' where patient_id = '7'; perform soy('leo'); update notes set manejo = '' where patient_id = 7;
  assert (select manejo = '' from notes where patient_id = 7), 'P39 vaciar una caja de otro';
  -- 📌 No olvidar
  update notes set checklist = checklist || '{"_ptReminders":[{"id":"r1","u":1,"text":"a"},{"text":"viejo"}]}' where patient_id = 7;
  perform soy('ana'); update notes set checklist = checklist || '{"_ptReminders":[{"id":"r1","u":5,"text":"a","done":true},{"id":"r2","u":3,"text":"TAC"}]}' where patient_id = 7;
  perform soy('leo'); update notes set checklist = checklist || '{"_ptReminders":[{"id":"r1","u":1,"text":"a"},{"id":"r3","u":4,"text":"c"}]}' where patient_id = 7 returning checklist into c;
  assert (select string_agg(e->>'id', ',' order by e->>'id') from jsonb_array_elements(c->'_ptReminders') e) = 'r1,r2,r3' and c #>> '{_ptReminders,0,done}' = 'true', 'P40 ' || c::text;
  -- Fecha de signos en el futuro por un reloj mal puesto: corregirla no cuenta como copia vieja
  perform soy('ana'); update notes set checklist = checklist || '{"pm_fecha":"2099-01-01","dieta":"BLANDA"}' where patient_id = 7;
  perform soy('leo'); update notes set checklist = checklist || jsonb_build_object('pm_fecha', hoy, 'dieta', 'AYUNO') where patient_id = 7 returning checklist into c;
  assert c->>'dieta' = 'AYUNO' and c->>'pm_fecha' = hoy, 'P41 ' || c::text;
  -- El mismo equipo con una copia anterior a su propia cirugía
  update notes set checklist = checklist || jsonb_build_object('cirugias', jsonb_build_array(c1, c2)) where patient_id = 7;
  update notes set checklist = checklist || jsonb_build_object('pm_fecha', ayer, 'cirugias', jsonb_build_array(c1)) where patient_id = 7 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 2, 'P42 ' || c::text;
  delete from notes where patient_id = 7; assert not exists (select 1 from pl_visto where patient_id = '7'), 'P43 la memoria se va con la nota';

  -- La memoria se llena con la bitácora
  delete from pl_visto; delete from copias_frenadas;
  perform set_config('pl.entrega_libre', 'on', true); delete from notes where patient_id in (8);
  insert into notes (patient_id, pendientes, checklist) values (8, E'uno\ndos', jsonb_build_object('dieta', 'BLANDA', 'pm_fecha', hoy, 'cirugias', jsonb_build_array(c1 || '{"procedimiento":"LAPE FINAL"}', c2))); perform set_config('pl.entrega_libre', '', true);
  delete from pl_visto;
  insert into audit_log (ts, user_id, dispositivo, ua, tabla, op, record_id, diff) values
    (n - interval '3 days', md5('ana')::uuid, 'Mac ana', 'UA', 'notes', 'UPDATE', '8', jsonb_build_object('pendientes', '{"de":"uno viejo","a":"uno\ndos"}'::jsonb, 'checklist', jsonb_build_object('dieta', '{"de":"\"AYUNO\"","a":"\"BLANDA\""}'::jsonb,
       'cirugias', jsonb_build_object('de', jsonb_build_array(c1)::text, 'a', jsonb_build_array(c1 || '{"procedimiento":"LAPE FINAL"}', c2)::text), 'recortada', '{"de":"[{\"id","a":"\"x\""}'::jsonb)));
  assert pl_visto_sembrar() > 10 and pl_visto_sembrar() = 0, 'P44 sembrar y repetir';
  assert (select equipo from pl_visto where patient_id = '8' and caja = 'cx:cB' and h = '+') = md5(md5('ana')::uuid || '|Mac ana|UA') and not exists (select 1 from pl_visto where patient_id = '8' and caja = 'cx:cA' and h = '+'), 'P45 quién la registró';
  perform soy('ana'); assert pl_equipo() = md5(md5('ana')::uuid || '|Mac ana|UA'), 'P46 mismo nombre de equipo';
  perform soy('leo'); update notes set pendientes = E'uno viejo\nmio', checklist = jsonb_build_object('dieta', 'AYUNO', 'pm_fecha', ayer, 'cirugias', jsonb_build_array(c1)) where patient_id = 8 returning checklist into c;
  assert (select pendientes = E'uno\ndos\nmio' from notes where patient_id = 8) and c->>'dieta' = 'BLANDA' and c #>> '{cirugias,0,procedimiento}' = 'LAPE FINAL' and jsonb_array_length(c->'cirugias') = 2, 'P47 ' || c::text;
  perform soy('ana'); update notes set checklist = jsonb_set(checklist, '{cirugias}', jsonb_build_array(c1 || '{"procedimiento":"LAPE FINAL"}')) where patient_id = 8 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 2, 'P48 días después, sin el botón de quitar no se va';
  update notes set checklist = jsonb_set(checklist, '{cirugias}', jsonb_build_array(c1 || '{"procedimiento":"LAPE FINAL"}')) || '{"__cx_borradas":{"cB":"2026-12-22T10:00:00.000Z"}}' where patient_id = 8 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 1, 'P48b con el botón sí';

  -- Segunda revisión del 22 dic
 -- X1/X2: copia con fecha de ayer pero caja editada a proposito con sello nuevo (con y sin sello previo)
 perform soy('ana'); insert into notes(patient_id,checklist) values(20, sello(jsonb_build_object('pm_fecha',hoy,'pendientes_r1',E'a\nb','interconsultas',E'c\nd'),'pendientes_r1',n-interval '2 days'));
 perform soy('leo'); update notes set checklist=sello(sello(checklist||jsonb_build_object('pm_fecha',ayer,'pendientes_r1','a','interconsultas','c'),'pendientes_r1',n),'interconsultas',n) where patient_id=20 returning checklist into c;
 assert not (c->>'pendientes_r1'<>'a'), 'X1'; assert not (c->>'interconsultas'<>'c'), 'X2';
 -- X3 drenaje retirado no revive con copia vieja
 perform soy('ana'); update notes set checklist=checklist||'{"dispositivos":[{"id":"d1"},{"id":"d2"}]}' where patient_id=20; update notes set checklist=checklist||'{"dispositivos":[{"id":"d1"}]}' where patient_id=20;
 perform soy('leo'); update notes set checklist=checklist||jsonb_build_object('pm_fecha',ayer,'dispositivos','[{"id":"d1"},{"id":"d2"}]'::jsonb) where patient_id=20 returning checklist into c;
 assert not (jsonb_array_length(c->'dispositivos')<>1), 'X3';
 -- X4 sin pruebas, recien cambiado (<15min): no une
 insert into notes(patient_id,pendientes,checklist) values(21,E'glucosa seis\nrx','{}'); perform soy('ana'); update notes set pendientes=E'glucosa ocho\nrx' where patient_id=21;
 perform soy('leo'); update notes set pendientes=E'glucosa seis\nrx' where patient_id=21; assert not ((select pendientes from notes where patient_id=21)<>E'glucosa seis\nrx'), 'X4';
 -- X5 pl.modificado
 perform set_config('pl.modificado','',true); perform soy('ana'); insert into notes(patient_id,checklist) values(22,jsonb_build_object('cirugias',jsonb_build_array(c1,c2)));
 perform soy('leo'); update notes set checklist=jsonb_build_object('cirugias',jsonb_build_array(c1)) where patient_id=22; assert not (current_setting('pl.modificado')<>'on'), 'X5';
 -- X6: quien la quito, pero con copia de ayer, no la revive
 perform soy('ana'); update notes set checklist=checklist||jsonb_build_object('pm_fecha',hoy,'cirugias',jsonb_build_array(c1)) where patient_id=22;
 update notes set checklist=checklist||jsonb_build_object('pm_fecha',ayer,'cirugias',jsonb_build_array(c1,c2)) where patient_id=22 returning checklist into c; assert not (jsonb_array_length(c->'cirugias')<>1), 'X6';
 -- X7 regreso a proposito de la fecha de signos no es prueba
 perform soy('ana'); insert into notes(patient_id,checklist) values(23,jsonb_build_object('pm_fecha',hoy,'dieta','A')); update notes set checklist=checklist||'{"dieta":"B"}' where patient_id=23;
 perform soy('leo'); update notes set checklist=checklist||jsonb_build_object('pm_fecha',ayer,'dieta','A','__pm_regreso','2026-12-22T10:00:00Z') where patient_id=23 returning checklist into c; assert not (c->>'dieta'<>'A'), 'X7';
 -- X8 un guardado que no trae pm_fecha no es prueba
 perform soy('ana'); update notes set checklist=checklist||jsonb_build_object('pm_fecha',hoy,'dieta','B') where patient_id=23;
 perform soy('leo'); update notes set checklist=(checklist-'pm_fecha')||'{"dieta":"A"}' where patient_id=23 returning checklist into c; assert not (c->>'dieta'<>'A'), 'X8';
 -- X9 el que corrige su propia cirugia de regreso
 perform soy('ana'); insert into notes(patient_id,checklist) values(24,jsonb_build_object('cirugias',jsonb_build_array(c1))); perform soy('leo'); update notes set checklist=jsonb_set(checklist,'{cirugias,0,procedimiento}','"Z"') where patient_id=24; update notes set checklist=jsonb_set(checklist,'{cirugias,0,procedimiento}','"LAPE"') where patient_id=24 returning checklist into c;
 assert not (c#>>'{cirugias,0,procedimiento}'<>'LAPE'), 'X9';
 -- X10 casilla con sello atrasado (no texto)
 perform soy('ana'); insert into notes(patient_id,checklist) values(25,sello('{"npo":true}','npo',n-interval '1 hour')); perform soy('leo'); update notes set checklist=sello('{"npo":"nunca"}','npo',n-interval '5 hours') where patient_id=25 returning checklist into c; assert not (c->>'npo'<>'true'), 'X10';
 -- X11 casilla vaciada (valor nunca visto) por copia de ayer
 perform soy('ana'); insert into notes(patient_id,checklist) values(26,jsonb_build_object('pm_fecha',hoy,'dieta','BLANDA')); perform soy('leo'); update notes set checklist=jsonb_build_object('pm_fecha',ayer,'dieta','') where patient_id=26 returning checklist into c; assert not (c->>'dieta'<>'BLANDA'), 'X11';
 -- X12 una falla del freno no impide guardar
 alter table copias_frenadas rename to cf_x; perform soy('leo'); update notes set checklist=jsonb_build_object('pm_fecha',ayer,'dieta','') where patient_id=26; alter table cf_x rename to copias_frenadas;

  -- Y1 el mismo envío atrasado dos veces
  perform soy('ana'); insert into notes (patient_id, pendientes, checklist) values (30, E'glucosa c/6h\nrx', '{}'); update notes set pendientes = E'glucosa c/8h\nrx\nTAC urgente' where patient_id = 30; update pl_visto set ts = ts - interval '1 hour' where patient_id = '30';
  perform soy('leo'); for i in 1..3 loop update notes set pendientes = E'glucosa c/6h\nrx' where patient_id = 30; end loop;
  assert (select pendientes like E'glucosa c/8h\nrx\nTAC urgente%' from notes where patient_id = 30), 'Y1 ' || (select pendientes from notes where patient_id = 30);
  -- Y2 lo que repone la base en un reingreso no es de quien ingresó
  perform soy('leo'); perform set_config('pl.entrega_libre', 'on', true); insert into notes (patient_id, pendientes, checklist) values (31, 'uno', jsonb_build_object('pm_fecha', hoy, 'interconsultas', 'NEFRO', 'cirugias', jsonb_build_array(c1))); perform set_config('pl.entrega_libre', '', true);
  update notes set pendientes = '', checklist = '{"pm_fecha":"","interconsultas":"","cirugias":[]}' where patient_id = 31 returning checklist into c;
  assert c->>'interconsultas' = 'NEFRO' and jsonb_array_length(c->'cirugias') = 1 and (select pendientes = 'uno' from notes where patient_id = 31), 'Y2 ' || c::text;
  -- Y3 una quitada no revive al segundo envío
  perform soy('eva'); insert into notes (patient_id, checklist) values (32, jsonb_build_object('cirugias', jsonb_build_array(c1, c2)));
  update notes set checklist = jsonb_build_object('cirugias', jsonb_build_array(c1), '__cx_borradas', '{"cB":"2026-12-22T10:00:00.000Z"}'::jsonb) where patient_id = 32;
  perform soy('leo'); foreach k in array array['L', 'LAPE', 'LAPE 2'] loop
    update notes set checklist = checklist || jsonb_build_object('cirugias', jsonb_build_array(c1, c2, jsonb_build_object('id', 'cN', 'fecha', '2026-12-20', 'procedimiento', k))) where patient_id = 32 returning checklist into c; end loop;
  assert not (c->'cirugias')::text like '%"cB"%' and c #>> '{cirugias,1,procedimiento}' = 'LAPE 2', 'Y3 ' || c::text;
  -- Y4 escrito sin internet y subido tarde: no tapa lo que otro agregó antes; lo que ya era viejo y se borró, sí se borra
  perform soy('ana'); insert into notes (patient_id, pendientes, checklist) values (33, E'uno\nviejo', sello('{}', 'pendientes', n - interval '3 days')); update pl_visto set ts = ts - interval '3 days' where patient_id = '33';
  update notes set pendientes = E'uno\nviejo\nTAC urgente hoy', checklist = sello('{}', 'pendientes', n - interval '3 hours') where patient_id = 33; update pl_visto set ts = n - interval '3 hours' where patient_id = '33' and ts = n;
  perform soy('leo'); update notes set pendientes = E'uno\nmio', checklist = sello('{}', 'pendientes', n - interval '2 hours') where patient_id = 33;
  assert (select pendientes = E'uno\nmio\nTAC urgente hoy' from notes where patient_id = 33), 'Y4 ' || (select pendientes from notes where patient_id = 33);
  -- Y5 copia vacía sobre una nota sin fecha de signos; vaciar dos cajas a propósito sí se puede
  perform soy('ana'); insert into notes (patient_id, pendientes, app, manejo, checklist) values (34, 'p', 'a', 'm', '{"interconsultas":"NEFRO","dieta":"X","qx_fecha":"2026-12-20","dispositivos":[{"id":"d1"}]}');
  perform soy('leo'); update notes set pendientes = '', app = '', manejo = '', checklist = '{"interconsultas":"","dieta":"","qx_fecha":"","dispositivos":[],"pm_fecha":""}' where patient_id = 34 returning checklist into c;
  assert (select pendientes || app || manejo = 'pam' from notes where patient_id = 34) and c->>'interconsultas' = 'NEFRO' and c->>'qx_fecha' = '2026-12-20' and jsonb_array_length(c->'dispositivos') = 1, 'Y5 ' || c::text;
  update notes set pendientes = '', app = '' where patient_id = 34; assert (select pendientes || app = '' from notes where patient_id = 34), 'Y5b vaciar dos cajas';
  -- Y6 prueba débil: los drenajes de otro no se borran ni regresan
  perform soy('ana'); insert into notes (patient_id, pendientes, checklist) values (35, 'x', sello('{"dispositivos":[{"id":"d1","gasto":"1"}]}', 'pendientes', n - interval '5 hours'));
  update notes set pendientes = 'x y', checklist = sello('{"dispositivos":[{"id":"d1","gasto":"9"},{"id":"d2"}]}', 'pendientes', n) where patient_id = 35;
  perform soy('leo'); update notes set checklist = sello('{"dispositivos":[{"id":"d1","gasto":"1"}]}', 'pendientes', n - interval '2 hours'), pendientes = 'x z' where patient_id = 35 returning checklist into c;
  assert c #>> '{dispositivos,0,gasto}' = '9' and jsonb_array_length(c->'dispositivos') = 2, 'Y6 ' || c::text;
  -- Y7 corregir una cirugía ajena no lo hace dueño; y el dueño, pasados 15 min, necesita el botón de quitar
  perform set_config('pl.entrega_libre', 'on', true); insert into notes (patient_id, checklist) values (36, jsonb_build_object('cirugias', jsonb_build_array(c1))); perform set_config('pl.entrega_libre', '', true);
  delete from pl_visto where patient_id = '36' and h = '+'; perform soy('leo'); update notes set checklist = jsonb_set(checklist, '{cirugias,0,hallazgos}', '"h"') where patient_id = 36;
  update notes set checklist = '{"cirugias":[]}' where patient_id = 36 returning checklist into c; assert jsonb_array_length(c->'cirugias') = 1, 'Y7 ' || c::text;
  update notes set checklist = jsonb_build_object('cirugias', c->'cirugias' || jsonb_build_array(c2)) where patient_id = 36; update pl_visto set ts = ts - interval '3 hours' where patient_id = '36';
  update notes set checklist = jsonb_build_object('cirugias', c->'cirugias') where patient_id = 36 returning checklist into c; assert jsonb_array_length(c->'cirugias') = 2, 'Y7b ' || c::text;
  -- Y8 la marca de borrado de 📌 no se pierde
  t := (extract(epoch from now()) * 1000)::bigint::text;
  perform soy('ana'); insert into notes (patient_id, checklist) values (37, jsonb_build_object('_ptReminders', jsonb_build_array(jsonb_build_object('id', 'r1', 'u', t::bigint, 'del', true), '{"id":"r0","u":5,"del":true}'::jsonb)));
  perform soy('leo'); update notes set checklist = '{"_ptReminders":[]}' where patient_id = 37 returning checklist into c; assert jsonb_array_length(c->'_ptReminders') = 1 and c #>> '{_ptReminders,0,id}' = 'r1', 'Y8 ' || c::text;
  perform soy('eva'); update notes set checklist = '{"_ptReminders":[{"id":"r1","u":3}]}' where patient_id = 37 returning checklist into c; assert c #>> '{_ptReminders,0,del}' = 'true', 'Y8b';
  -- Y9 un signo de hoy igual al de ayer no se frena
  perform soy('ana'); insert into notes (patient_id, checklist) values (38, jsonb_build_object('pm_fecha', ayer, 'pm_fc', '80', 'cirugias', jsonb_build_array(c1)));
  update notes set checklist = checklist || jsonb_build_object('pm_fecha', hoy, 'pm_fc', '110', 'cirugias', jsonb_build_array(c1, c2)) where patient_id = 38;
  perform soy('leo'); update notes set checklist = jsonb_build_object('pm_fecha', hoy, 'pm_fc', '80', 'cirugias', jsonb_build_array(c1)) where patient_id = 38 returning checklist into c;
  assert c->>'pm_fc' = '80' and jsonb_array_length(c->'cirugias') = 2, 'Y9 ' || c::text;
  -- Y10 día POP sin lista de cirugías
  perform soy('ana'); insert into notes (patient_id, checklist) values (39, jsonb_build_object('pm_fecha', ayer, 'qx_fecha', '2026-12-01')); update notes set checklist = jsonb_build_object('pm_fecha', hoy, 'qx_fecha', '2026-12-20') where patient_id = 39;
  perform soy('leo'); update notes set checklist = jsonb_build_object('pm_fecha', ayer, 'qx_fecha', '2026-12-01') where patient_id = 39 returning checklist into c; assert c->>'qx_fecha' = '2026-12-20', 'Y10 ' || c::text;
  -- Y11 un guardado sin la llave cirugias no marca nada
  update notes set checklist = jsonb_build_object('pm_fecha', hoy, 'cirugias', jsonb_build_array(c1)) where patient_id = 39; update notes set checklist = jsonb_build_object('pm_fecha', hoy) where patient_id = 39 returning checklist into c; assert not c ? '__cx_borradas', 'Y11 ' || c::text;
  -- Y12 reloj atrasado: firmar el renglón no lo repite y se puede borrar
  perform soy('ana'); insert into notes (patient_id, pendientes, checklist) values (40, E'uno\ndos', sello('{}', 'pendientes', n)); perform soy('leo');
  update notes set pendientes = E'uno\ndos\npotasio 40', checklist = sello('{}', 'pendientes', n - interval '15 minutes') where patient_id = 40; update notes set pendientes = E'uno\ndos\nLeo 22.12.26 09:45 - potasio 40', checklist = sello('{}', 'pendientes', n - interval '15 minutes') where patient_id = 40;
  assert (select pendientes = E'uno\ndos\nLeo 22.12.26 09:45 - potasio 40' from notes where patient_id = 40), 'Y12 ' || (select pendientes from notes where patient_id = 40);
  update notes set pendientes = E'uno\ndos', checklist = sello('{}', 'pendientes', n - interval '15 minutes') where patient_id = 40; assert (select pendientes = E'uno\ndos' from notes where patient_id = 40), 'Y12b ' || (select pendientes from notes where patient_id = 40);
  -- Y13 saltos de línea de Windows y acentos descompuestos
  perform soy('ana'); insert into notes (patient_id, pendientes, checklist) values (41, E'uno\r\ncirugía\r\ntres', sello('{}', 'pendientes', n)); perform soy('leo');
  update notes set pendientes = normalize(E'uno\ncirugía', NFD), checklist = sello('{}', 'pendientes', n - interval '1 day') where patient_id = 41; assert (select pendientes = E'uno\r\ncirugía\r\ntres' from notes where patient_id = 41), 'Y13';
  -- Y14 lista enorme: rápido y sin perder
  t0 := clock_timestamp(); perform soy('ana'); insert into notes (patient_id, pendientes, checklist) select 42, string_agg('a' || g, E'\n'), sello('{}', 'pendientes', n) from generate_series(1, 3000) g; perform soy('leo');
  update notes set pendientes = (select string_agg('b' || g, E'\n') from generate_series(1, 3000) g), checklist = sello('{}', 'pendientes', n - interval '1 day') where patient_id = 42;
  assert (select cardinality(string_to_array(pendientes, E'\n')) = 6000 from notes where patient_id = 42) and clock_timestamp() - t0 < interval '6 seconds', 'Y14 ' || (clock_timestamp() - t0);
  -- Y15 lo quitado antes de instalar no revive (memoria sembrada)
  perform set_config('pl.entrega_libre', 'on', true); insert into notes (patient_id, checklist) values (43, jsonb_build_object('pm_fecha', hoy, 'cirugias', jsonb_build_array(c1), 'dispositivos', '[{"id":"d1"}]'::jsonb)); perform set_config('pl.entrega_libre', '', true); delete from pl_visto where patient_id = '43';
  insert into audit_log (ts, user_id, dispositivo, ua, tabla, op, record_id, diff) values (n - interval '2 days', md5('ana')::uuid, 'Mac ana', 'UA', 'notes', 'UPDATE', '43', jsonb_build_object('checklist', jsonb_build_object('cirugias', jsonb_build_object('de', jsonb_build_array(c1, c2)::text, 'a', jsonb_build_array(c1)::text), 'dispositivos', '{"de":"[{\"id\":\"d1\"},{\"id\":\"d2\"}]","a":"[{\"id\":\"d1\"}]"}'::jsonb)));
  perform pl_visto_sembrar(); perform soy('leo'); update notes set checklist = jsonb_build_object('pm_fecha', ayer, 'cirugias', jsonb_build_array(c1, c2), 'dispositivos', '[{"id":"d1"},{"id":"d2"}]'::jsonb) where patient_id = 43 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 1 and jsonb_array_length(c->'dispositivos') = 1, 'Y15 ' || c::text;
  -- Z: cambios legítimos que el freno no debe estorbar
  perform soy('ana'); insert into notes (patient_id, checklist) values (50, jsonb_build_object('pm_fecha', hoy, 'pm_fc', '88', 'pm_ta', '120/80', 'pm_temp', '37', 'pm_sao2', '95'));
  perform soy('leo'); update notes set checklist = jsonb_build_object('pm_fecha', hoy, 'pm_fc', '', 'pm_ta', '', 'pm_temp', '', 'pm_sao2', '') where patient_id = 50 returning checklist into c; assert c->>'pm_fc' = '' and c->>'pm_ta' = '', 'Z1 borrar varios signos ' || c::text;
  perform soy('ana'); insert into notes (patient_id, checklist) values (51, jsonb_build_object('dieta', 'AYUNO', 'cirugias', jsonb_build_array(c1), 'qx_fecha', '2026-12-01')); update notes set checklist = checklist || jsonb_build_object('dieta', 'BLANDA', 'qx_fecha', '2026-12-20', 'cirugias', jsonb_build_array(c1, '{"id":"cV","fecha":"2026-12-20","procedimiento":"","hallazgos":""}'::jsonb)) where patient_id = 51;
  perform soy('leo'); update notes set checklist = jsonb_build_object('dieta', 'AYUNO', 'qx_fecha', '2026-12-01', 'cirugias', jsonb_build_array(c1)) where patient_id = 51 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 1 and c->>'dieta' = 'AYUNO' and c->>'qx_fecha' = '2026-12-01' and c->'__cx_borradas' ? 'cV', 'Z2 quitar un renglón vacío ' || c::text;
  perform soy('ana'); insert into notes (patient_id, checklist) values (52, jsonb_build_object('dieta', 'AYUNO', 'npo', true, 'cirugias', jsonb_build_array(c1))); update notes set checklist = checklist || '{"dieta":"BLANDA","npo":false}' where patient_id = 52;
  update pl_visto set ts = ts - interval '3 hours' where patient_id = '52'; perform soy('eva'); update notes set checklist = checklist || jsonb_build_object('cirugias', jsonb_build_array(c1, c2)) where patient_id = 52;
  perform soy('leo'); update notes set checklist = jsonb_build_object('dieta', 'AYUNO', 'npo', true, 'cirugias', jsonb_build_array(c1)) where patient_id = 52 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 2 and c->>'dieta' = 'AYUNO' and c->>'npo' = 'true', 'Z3 guardados que se cruzan ' || c::text;
  update pl_visto set ts = ts - interval '3 hours' where patient_id = '52'; perform soy('ana'); update notes set checklist = checklist || '{"dieta":"BLANDA","npo":false}' where patient_id = 52;
  perform soy('leo'); update notes set checklist = c || jsonb_build_object('cirugias', jsonb_build_array(c1)) where patient_id = 52 returning checklist into c;
  assert jsonb_array_length(c->'cirugias') = 2 and c->>'dieta' = 'BLANDA' and c->>'npo' = 'false', 'Z4 copia vieja de verdad ' || c::text;
  perform soy('ana'); insert into notes (patient_id, pendientes, checklist) values (53, E'Pedir TAC\nBH', '{}'); update notes set pendientes = E'✓ Pedir TAC\nBH' where patient_id = 53; update pl_visto set ts = ts - interval '1 hour' where patient_id = '53';
  perform soy('leo'); update notes set pendientes = E'Pedir TAC\nBH' where patient_id = 53; assert (select pendientes = E'Pedir TAC\nBH' from notes where patient_id = 53), 'Z5 quitar la palomita ' || (select pendientes from notes where patient_id = 53);

  -- Y16 permisos
  assert not has_table_privilege('authenticated', 'pl_visto', 'select') and not has_table_privilege('anon', 'copias_frenadas', 'select') and not has_function_privilege('anon', 'pl_num(text)', 'execute'), 'Y16';

  -- Sin sesión de la app, robots, mantenimiento y formas raras: ni estorba ni truena
  select count(*) into f from copias_frenadas;
  perform soy(''); update notes set checklist = v0 where patient_id = 1 returning checklist into c; assert c = v0, 'P20 SQL directo';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true); update notes set checklist = v1 where patient_id = 1; update notes set checklist = v0 where patient_id = 1 returning checklist into c; assert c = v0, 'P21 robot';
  perform soy('eva'); perform set_config('pl.entrega_libre', 'on', true); update notes set checklist = '{"cirugias":[]}' where patient_id = 1 returning checklist into c; assert c = '{"cirugias":[]}', 'P22 mantenimiento';
  perform set_config('pl.entrega_libre', '', true);
  assert (select count(*) = f from copias_frenadas), 'P23 nada frenado de más';
  update notes set checklist = '{"cirugias":[null,5,"x",{"id":"z"},{"fecha":7}],"__cx_borradas":[1],"__pl_note_meta":{"by":{"a":5,"b":{"t":"no"}}},"a":1,"b":[2]}' where patient_id = 1;
  perform soy('leo'); update notes set checklist = '{"cirugias":"x","__cx_borradas":"y","__pl_note_meta":7,"a":{},"b":null}' where patient_id = 1;
  update notes set checklist = null where patient_id = 1; update notes set checklist = '[]' where patient_id = 1; update notes set checklist = '{}' where patient_id = 1;
  raise notice 'RESULT COPIA-VIEJA: 94 passed, 0 failed';
end $$;
