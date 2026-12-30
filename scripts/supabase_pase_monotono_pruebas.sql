-- Pruebas de pl_pase_monotono en un Postgres LOCAL y vacío (nunca en producción). Datos ficticios.
--   createdb t && psql -v ON_ERROR_STOP=1 t -f scripts/supabase_pase_monotono_pruebas.sql
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
create table public.notes (patient_id int primary key, pendientes text, checklist jsonb);
\ir supabase_pase_monotono.sql
do $$
declare
  hoy text := to_char(now() at time zone 'America/Mexico_City', 'YYYY-MM-DD'); ayer text := to_char((now() at time zone 'America/Mexico_City') - interval '1 day', 'YYYY-MM-DD');
  ant text := to_char((now() at time zone 'America/Mexico_City') - interval '2 day', 'YYYY-MM-DD'); c jsonb;
  base jsonb := jsonb_build_object('pm_fecha', hoy, 'pm_fc', '80', 'pm_ta', '120/80', 'dieta', 'BLANDA', 'dispositivos', '[{"id":"d1","gasto":"30"}]'::jsonb,
    'pm_hist', jsonb_build_array(jsonb_build_object('fecha', ant, 'fc', '70'), jsonb_build_object('fecha', ayer, 'fc', '111')));
begin
  insert into notes values (1, '', base);
  update notes set checklist = jsonb_build_object('pm_fecha', ayer, 'pm_fc', '111', 'pm_temp', '38', 'dieta', 'AYUNO', 'dispositivos', '[{"id":"d1","gasto":"200"},{"id":"d2","gasto":"5"}]'::jsonb,
    'pm_hist', jsonb_build_array(jsonb_build_object('fecha', ant, 'fc', '70'))) where patient_id = 1 returning checklist into c;
  assert c->>'pm_fecha' = hoy and c->>'pm_fc' = '80' and c->>'pm_ta' = '120/80' and c->>'pm_temp' = '', 'P1 copia vieja: signos de hoy a salvo ' || c::text;
  assert jsonb_array_length(c->'pm_hist') = 2 and c->'pm_hist'->1->>'fc' = '111', 'P2 el historial no pierde días ' || c::text;
  assert c->'dispositivos'->0->>'gasto' = '30' and c->'dispositivos'->1->>'id' = 'd2' and c->>'dieta' = 'AYUNO', 'P3 drenajes; lo demás del guardado sí entra ' || c::text;
  update notes set checklist = base || jsonb_build_object('pm_fecha', '', 'pm_fc', '') where patient_id = 1 returning checklist into c;
  assert c->>'pm_fecha' = hoy and c->>'pm_fc' = '80', 'P4 fecha vacía ' || c::text;
  update notes set checklist = base || '{"pm_fc":"","pm_hist":[]}' where patient_id = 1 returning checklist into c;
  assert c->>'pm_fc' = '' and jsonb_array_length(c->'pm_hist') = 2, 'P5 mismo día: borrar un signo sí se puede; el historial no se vacía ' || c::text;
  update notes set checklist = base || jsonb_build_object('pm_fecha', ayer, 'pm_fc', '111', '__pm_regreso', '2026-12-21T10:00:00Z', 'pm_hist', '[]'::jsonb) where patient_id = 1 returning checklist into c;
  assert c->>'pm_fecha' = ayer and jsonb_array_length(c->'pm_hist') = 0, 'P6 ↩ Regresar pasa tal cual ' || c::text;
  update notes set checklist = base || '{"__pm_regreso":"2026-12-21T10:00:00Z"}' where patient_id = 1 returning checklist into c;
  assert c->>'pm_fecha' = hoy, 'P7 día nuevo normal';
  update notes set checklist = base || jsonb_build_object('pm_fecha', ayer, 'pm_dxtx', '155', 'pm_hist', jsonb_build_array(jsonb_build_object('fecha', ant))) where patient_id = 1 returning checklist into c;
  assert c->>'pm_fecha' = hoy, 'P8 una marca de regreso vieja no vale ' || c::text;
  update notes set checklist = base || jsonb_build_object('pm_fecha', ayer, '__pm_regreso', '2026-12-20T10:00:00Z') where patient_id = 1 returning checklist into c;
  assert c->>'pm_fecha' = hoy and c->>'__pm_regreso' = '2026-12-21T10:00:00Z', 'P8b la marca no retrocede ' || c::text;
  update notes set checklist = base || jsonb_build_object('pm_fecha', ayer, '__pm_regreso', '2026-12-20T18:00:00Z') where patient_id = 1 returning checklist into c;
  assert c->>'pm_fecha' = hoy, 'P8c otra copia vieja con marca intermedia tampoco pasa ' || c::text;
  set local pl.entrega_libre = 'on';
  update notes set checklist = '{"pm_fecha":"2030-01-01","pm_fc":"1"}' where patient_id = 1;
  set local pl.entrega_libre = '';
  update notes set checklist = base where patient_id = 1 returning checklist into c;
  assert c->>'pm_fecha' = hoy, 'P9 fecha guardada en el futuro no atora ' || c::text;
  update notes set checklist = base || jsonb_build_object('pm_hist', (select jsonb_agg(jsonb_build_object('fecha', '2026-11-' || lpad(g::text, 2, '0'))) from generate_series(1, 14) g)) where patient_id = 1 returning checklist into c;
  assert jsonb_array_length(c->'pm_hist') = 16 and c->'pm_hist'->15->>'fecha' = ayer, 'P10 se unen los 14 días que llegan con los 2 guardados, sin perder ninguno ' || c::text;
  -- P10b estancia larga: un equipo con la versión anterior sube el historial recortado a 14 días y no se pierde ninguno
  set local pl.entrega_libre = 'on';
  update notes set checklist = base || jsonb_build_object('pm_hist', (select jsonb_agg(jsonb_build_object('fecha', to_char(ayer::date - (43 - g), 'YYYY-MM-DD'), 'fc', g::text) order by g) from generate_series(1, 43) g)) where patient_id = 1;
  set local pl.entrega_libre = '';
  update notes set checklist = checklist || jsonb_build_object('pm_ta', '110/70', 'pm_hist', (select jsonb_agg(x order by x->>'fecha') from (select x from jsonb_array_elements(checklist->'pm_hist') x order by x->>'fecha' desc limit 14) z)) where patient_id = 1 returning checklist into c;
  assert jsonb_array_length(c->'pm_hist') = 43 and c->'pm_hist'->0->>'fc' = '1' and c->>'pm_ta' = '110/70', 'P10b el recorte a 14 de una versión anterior no borra días ' || c::text;
  perform set_config('pl.modificado', '', true);
  update notes set checklist = checklist || '{"dieta":"X"}' where patient_id = 1;
  assert coalesce(current_setting('pl.modificado', true), '') = '', 'P11 un guardado normal no se marca';
  update notes set checklist = null where patient_id = 1; update notes set checklist = '[]' where patient_id = 1; update notes set checklist = '{"pm_hist":[null,"x",5]}' where patient_id = 1;
  update notes set checklist = '{"pm_fecha":5,"pm_hist":"x","dispositivos":{}}' where patient_id = 1;
  raise notice 'RESULT PASE-MONOTONO: 12 passed, 0 failed';
end $$;
