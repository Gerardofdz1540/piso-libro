-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Pruebas de scripts/supabase_restore_mismo_exp.sql (2 dic 2026). SOLO en PostgreSQL local, NUNCA en producción.
-- Datos ficticios (expedientes T-…, camas 9-9xx).
--
-- Necesita en la base local: patients (con edad text e ingreso date, como producción), archive, notes, pl_name_norm/pl_name_placeholder/pl_same_person, la función
-- restore_note_from_archive (de producción, con o sin la regla) y el trigger patients_restore_note_after_insert.
-- Detecta sola si la regla «mismo exp» está aplicada y ajusta lo esperado; así el mismo archivo se corre ANTES
-- (función de producción: el caso real NO restaura) y DESPUÉS (sí restaura; todo lo demás igual).
--
--   psql -v ON_ERROR_STOP=1 -f scripts/supabase_restore_mismo_exp_pruebas.sql
-- Todo va en una transacción que termina en ROLLBACK: no deja datos.
-- ═══════════════════════════════════════════════════════════════════════════════════════
begin;

-- Archiva una fila ficticia «hace» cierto tiempo, con una nota que solo tiene pendientes = 'nota <exp>'.
create function pg_temp.t_archivar(p_exp text, p_cama text, p_nombre text, p_by text, p_hace interval,
                                   p_supa uuid default gen_random_uuid(), p_edad text default '40',
                                   p_ingreso text default '2026-11-20') returns uuid
language sql as $$
  insert into public.archive (patient_data, note_data, archived_at, archived_by)
  values (jsonb_build_object('exp', p_exp, 'cama', p_cama, 'nombre', p_nombre, '_supa_id', p_supa::text,
                             'edad', p_edad, 'ingreso', p_ingreso),
          jsonb_build_object('pendientes', 'nota ' || btrim(p_exp), 'checklist', jsonb_build_object('dieta', 'blanda')),
          now() - p_hace, p_by)
  returning id
$$;

-- Ingresa el paciente (dispara patients_restore_note_after_insert, como el upsert del sync).
create function pg_temp.t_ingresar(p_exp text, p_cama text, p_nombre text, p_edad text default '40',
                                   p_ingreso date default '2026-11-20') returns uuid
language sql as $$
  insert into public.patients (exp, cama, nombre, edad, ingreso, updated_by)
  values (p_exp, p_cama, p_nombre, p_edad, p_ingreso, 'sheet-sync') returning id
$$;

-- ¿La nota del archivo p_aid quedó en el paciente p_pid (y marcada)? Si NO, se exige que una llamada directa
-- devuelva 'sin-archivo': así un error tragado por el trigger no pasa por un «no restauró» correcto.
create function pg_temp.t_restauro(p_pid uuid, p_aid uuid) returns boolean
language plpgsql as $$
declare ok boolean; r text;
begin
  select exists (select 1 from public.notes n join public.archive a on a.id = p_aid
                  where n.patient_id = p_pid and n.updated_by = 'db-restore' and n.restaurada_en is not null
                    and n.pendientes = a.note_data->>'pendientes' and n.checklist->>'dieta' = 'blanda'
                    and a.note_data->>'_restaurado_a' = p_pid::text and a.note_data ? '_restaurado_en')
    into ok;
  if not ok then
    r := public.restore_note_from_archive(p_pid);
    if r <> 'sin-archivo' then raise exception 'llamada directa devolvió % (se esperaba sin-archivo)', r; end if;
    if exists (select 1 from public.notes where patient_id = p_pid) then raise exception 'quedó una nota sin restaurar'; end if;
  end if;
  return ok;
end $$;

do $t$
declare
  nueva boolean := position('-- v2 2 dic 2026 (solo un apellido)' in pg_get_functiondef('public.restore_note_from_archive(uuid)'::regprocedure)) > 0;
  aid uuid; aid2 uuid; pid uuid; s uuid; ok boolean; n int := 0;
begin
  raise notice 'regla «mismo exp» aplicada: %', nueva;

  -- (a) CASO REAL: corrección de apellido; sheet-sync archivó hace segundos; misma cama y exp.
  aid := pg_temp.t_archivar('T-0001', '9-901', 'PEREZ RODRIGUEZ ANA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0001', '9-901', 'PEREZ DOMINGUEZ ANA');
  ok := pg_temp.t_restauro(pid, aid);
  assert ok = nueva, format('(a) caso real: restauró=%s, esperado=%s', ok, nueva); n := n + 1;
  raise notice '(a) caso real (otro apellido, hace 2 s, misma cama y exp): restauró=%', ok;

  -- (a2) igual, con espacios alrededor de exp y cama, y archivada hace 14 min
  aid := pg_temp.t_archivar(' T-0011 ', '9-911 ', 'LOPEZ HERNANDES JUAN', 'sheet-sync', '14 minutes');
  pid := pg_temp.t_ingresar('T-0011', ' 9-911', 'LOPEZ HERNANDEZ JUAN');
  ok := pg_temp.t_restauro(pid, aid);
  assert ok = nueva, format('(a2) btrim/14 min: restauró=%s, esperado=%s', ok, nueva); n := n + 1;
  raise notice '(a2) exp/cama con espacios, hace 14 min: restauró=%', ok;

  -- (a3) además la app guardó su copia del mismo paciente 1 s DESPUÉS (patrón visto el 30 oct): se usa la de sheet-sync
  s := gen_random_uuid();
  aid := pg_temp.t_archivar('T-0012', '9-912', 'SOTO MENDES LUIS', 'sheet-sync', '3 seconds', s);
  aid2 := pg_temp.t_archivar('T-0012', '9-912', 'SOTO MENDES LUIS', 'Diego', '2 seconds', s);
  pid := pg_temp.t_ingresar('T-0012', '9-912', 'SOTO MENDEZ LUIS');
  ok := pg_temp.t_restauro(pid, aid);
  assert ok = nueva, format('(a3) con copia de la app: restauró=%s, esperado=%s', ok, nueva); n := n + 1;
  assert (select note_data->>'_restaurado_a' from public.archive where id = aid2) is null, '(a3) la copia de la app no debe marcarse';
  raise notice '(a3) con copia de la app más reciente: restauró (la de sheet-sync)=%', ok;

  -- (b) OTRO EXPEDIENTE en la misma cama, hace segundos → no
  aid := pg_temp.t_archivar('T-0002', '9-902', 'GARCIA LUNA ROSA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0092', '9-902', 'GARCIA LUNA ROSA');
  ok := pg_temp.t_restauro(pid, aid);
  assert not ok, '(b) otro exp no debe restaurar'; n := n + 1;
  raise notice '(b) otro exp, misma cama: restauró=%', ok;

  -- (c) misma cama y exp, otro apellido, pero archivada hace 2 h → no
  aid := pg_temp.t_archivar('T-0003', '9-903', 'MORA VEGA LUZ', 'sheet-sync', '2 hours');
  pid := pg_temp.t_ingresar('T-0003', '9-903', 'MORA VERA LUZ');
  ok := pg_temp.t_restauro(pid, aid);
  assert not ok, '(c) hace 2 h con otro apellido no debe restaurar'; n := n + 1;
  raise notice '(c) hace 2 h, otro apellido: restauró=%', ok;

  -- (c2) hace 2 h pero el nombre SÍ es compatible (pl_same_person) → sí, como siempre
  aid := pg_temp.t_archivar('T-0013', '9-913', 'MORA VEGA LUZ', 'sheet-sync', '2 hours');
  pid := pg_temp.t_ingresar('T-0013', '9-913', 'MORA VEGA LUZ MARIA');
  ok := pg_temp.t_restauro(pid, aid);
  assert ok, '(c2) hace 2 h con nombre compatible debe restaurar'; n := n + 1;
  raise notice '(c2) hace 2 h, nombre compatible: restauró=%', ok;

  -- (c3) justo fuera de la ventana: hace 15 min 1 s → no
  aid := pg_temp.t_archivar('T-0023', '9-923', 'RIOS PAZ EVA', 'sheet-sync', '15 minutes 1 second');
  pid := pg_temp.t_ingresar('T-0023', '9-923', 'RIOS PAEZ EVA');
  ok := pg_temp.t_restauro(pid, aid);
  assert not ok, '(c3) hace 15 min 1 s no debe restaurar'; n := n + 1;
  raise notice '(c3) hace 15 min 1 s: restauró=%', ok;

  -- (d) el exp está en OTRA fila viva (gemelo / expediente repetido) → no
  perform pg_temp.t_ingresar('T-0004', '9-944', 'CRUZ LEON ANA');            -- la otra fila viva (sin archivo: no restaura)
  aid := pg_temp.t_archivar('T-0004', '9-904', 'CRUZ LEON PEDRO', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0004', '9-904', 'CRUZ LEAL PEDRO');
  ok := pg_temp.t_restauro(pid, aid);
  assert not ok, '(d) exp repetido en otra fila viva no debe restaurar'; n := n + 1;
  raise notice '(d) exp repetido en otra fila viva: restauró=%', ok;

  -- (d2) mismo caso con nombre compatible → sí (pl_same_person no cambia)
  perform pg_temp.t_ingresar('T-0014', '9-954', 'CRUZ LEON ANA');
  aid := pg_temp.t_archivar('T-0014', '9-914', 'CRUZ LEON PEDRO', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0014', '9-914', 'CRUZ LEON PEDRO');
  ok := pg_temp.t_restauro(pid, aid);
  assert ok, '(d2) exp repetido con nombre compatible debe restaurar'; n := n + 1;
  raise notice '(d2) exp repetido, nombre compatible: restauró=%', ok;

  -- (f) más negativos de la regla nueva
  -- f1: otra cama (mismo exp, hace segundos) → no
  aid := pg_temp.t_archivar('T-0005', '9-905', 'NUNEZ ORTA IVAN', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0005', '9-955', 'NUNEZ OTRA IVAN');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(f1) otra cama'; n := n + 1;
  raise notice '(f1) otra cama: restauró=%', ok;
  -- f2: la archivó la app/una persona, no sheet-sync → no
  aid := pg_temp.t_archivar('T-0006', '9-906', 'VALDEZ SOL ELSA', 'Gerardo', '2 seconds');
  pid := pg_temp.t_ingresar('T-0006', '9-906', 'VALDEZ SAL ELSA');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(f2) archivada por la app'; n := n + 1;
  raise notice '(f2) archivada por una persona: restauró=%', ok;
  -- f3: archivada DESPUÉS de la inserción (archived_at > created_at) → no
  pid := pg_temp.t_ingresar('T-0007', '9-907', 'IBARRA COTA RAUL');
  aid := pg_temp.t_archivar('T-0007', '9-907', 'IBARRA CORTA RAUL', 'sheet-sync', '-5 seconds');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(f3) archivada después'; n := n + 1;
  raise notice '(f3) archivada después de la inserción: restauró=%', ok;
  -- f4: cama vacía en las dos → no
  aid := pg_temp.t_archivar('T-0008', '', 'TAPIA GIL NORA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0008', '', 'TAPIA GIRON NORA');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(f4) cama vacía'; n := n + 1;
  raise notice '(f4) cama vacía: restauró=%', ok;
  -- f5: madre archivada y «HIJO DE …» en su cama con su exp → no (placeholder distinto)
  aid := pg_temp.t_archivar('T-0009', '9-909', 'LUNA SOTO MARIA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0009', '9-909', 'HIJO DE LUNA SOTO MARIA');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(f5) recién nacido'; n := n + 1;
  raise notice '(f5) HIJO DE … en la cama de la madre: restauró=%', ok;
  -- f6: ya restaurada antes (_restaurado_a) → no se reusa
  aid := pg_temp.t_archivar('T-0010', '9-910', 'ROJAS MAR TERE', 'sheet-sync', '2 seconds');
  update public.archive set note_data = note_data || '{"_restaurado_a":"00000000-0000-0000-0000-000000000001"}' where id = aid;
  pid := pg_temp.t_ingresar('T-0010', '9-910', 'ROJAS MAS TERE');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(f6) ya restaurada'; n := n + 1;
  raise notice '(f6) entrada ya restaurada: restauró=%', ok;

  -- (g) la regla exige que sea la MISMA PERSONA por sus datos (verificación 2 dic 2026)
  -- g1: ingreso nuevo con el exp copiado del ocupante anterior (la hoja conserva edad e ingreso viejos) → no
  aid := pg_temp.t_archivar('T-0031', '9-931', 'HERRERA SOLIS MARTA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0031', '9-931', 'CASTRO VIDAL JORGE');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(g1) otro nombre, exp copiado'; n := n + 1;
  raise notice '(g1) ingreso nuevo con exp copiado, 0 palabras en común: restauró=%', ok;
  -- g2: solo comparten un apellido (1 de 3 palabras) → no
  aid := pg_temp.t_archivar('T-0032', '9-932', 'HERRERA SOLIS MARTA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0032', '9-932', 'HERRERA VIDAL JORGE');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(g2) 1 de 3 palabras'; n := n + 1;
  raise notice '(g2) un apellido en común: restauró=%', ok;
  -- g3: apellido corregido pero OTRA fecha de ingreso → no
  aid := pg_temp.t_archivar('T-0033', '9-933', 'PEREZ RODRIGUEZ ANA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0033', '9-933', 'PEREZ DOMINGUEZ ANA', '40', '2026-12-01');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(g3) otro ingreso'; n := n + 1;
  raise notice '(g3) otro ingreso: restauró=%', ok;
  -- g4: apellido corregido pero OTRA edad → no
  aid := pg_temp.t_archivar('T-0034', '9-934', 'PEREZ RODRIGUEZ ANA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0034', '9-934', 'PEREZ DOMINGUEZ ANA', '67');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(g4) otra edad'; n := n + 1;
  raise notice '(g4) otra edad: restauró=%', ok;
  -- g5: sin edad o sin ingreso en el archivo → no (no se puede comprobar)
  aid := pg_temp.t_archivar('T-0035', '9-935', 'PEREZ RODRIGUEZ ANA', 'sheet-sync', '2 seconds', gen_random_uuid(), '', '2026-11-20');
  pid := pg_temp.t_ingresar('T-0035', '9-935', 'PEREZ DOMINGUEZ ANA', '');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(g5) sin edad'; n := n + 1;
  aid := pg_temp.t_archivar('T-0036', '9-936', 'PEREZ RODRIGUEZ ANA', 'sheet-sync', '2 seconds', gen_random_uuid(), '40', '');
  pid := pg_temp.t_ingresar('T-0036', '9-936', 'PEREZ DOMINGUEZ ANA', '40', null);
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(g5b) sin ingreso'; n := n + 1;
  raise notice '(g5) sin edad / sin ingreso: restauró=%', ok;
  -- g6: dos NO IDENTIFICADOS distintos en la misma cama y exp → no
  aid := pg_temp.t_archivar('T-0037', '9-937', 'DESCONOCIDO MASCULINO 1', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0037', '9-937', 'NN MASCULINO 2');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(g6) no identificados'; n := n + 1;
  raise notice '(g6) dos no identificados distintos: restauró=%', ok;
  -- g7: fila a medio escribir (solo un apellido) → no
  aid := pg_temp.t_archivar('T-0038', '9-938', 'HERRERA SOLIS MARTA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0038', '9-938', 'HERRERA');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(g7) a medio escribir'; n := n + 1;
  raise notice '(g7) nombre a medio escribir: restauró=%', ok;
  -- g8: nombre compuesto con apellido corregido (3 de 4, como la 3-174 real) → sí con la regla
  aid := pg_temp.t_archivar('T-0039', '9-939', 'ANA LUISA RODRIGUEZ PAZ', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0039', '9-939', 'ANA LUISA DOMINGUEZ PAZ');
  ok := pg_temp.t_restauro(pid, aid); assert ok = nueva, format('(g8) 3 de 4: restauró=%s, esperado=%s', ok, nueva); n := n + 1;
  raise notice '(g8) nombre-apellidos, 3.ª de 4 palabras corregida (como la 3-174): restauró=%', ok;

  -- (h) v2 (revisión 2 dic 2026): solo puede cambiar UN apellido; los nombres de pila iguales
  aid := pg_temp.t_archivar('T-0041', '9-941', 'GARCIA GARCIA MARTA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0041', '9-941', 'GARCIA LOPEZ JORGE');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(h1) apellido repetido + otro nombre'; n := n + 1;
  raise notice '(h1) GARCIA GARCIA MARTA → GARCIA LOPEZ JORGE: restauró=%', ok;
  aid := pg_temp.t_archivar('T-0042', '9-942', 'LOPEZ ANA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0042', '9-942', 'LOPEZ JUAN');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(h2) dos palabras'; n := n + 1;
  raise notice '(h2) LOPEZ ANA → LOPEZ JUAN: restauró=%', ok;
  aid := pg_temp.t_archivar('T-0043', '9-943', 'HERNANDEZ GARCIA ANA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0043', '9-943', 'HERNANDEZ GARCIA JUAN');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(h3) hermanos'; n := n + 1;
  raise notice '(h3) hermanos (mismos apellidos, otro nombre): restauró=%', ok;
  aid := pg_temp.t_archivar('T-0044', '9-944', 'HERRERA SOLIS MARTA ELENA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0044', '9-944', 'HERRERA SOLIS JORGE LUIS');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(h4) dos nombres de pila distintos'; n := n + 1;
  raise notice '(h4) HERRERA SOLIS MARTA ELENA → HERRERA SOLIS JORGE LUIS: restauró=%', ok;
  aid := pg_temp.t_archivar('T-0045', '9-945', 'RUIZ SOTO JOSE LUIS', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0045', '9-945', 'RUIZ SOTO JUAN LUIS');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(h5) primer nombre distinto'; n := n + 1;
  raise notice '(h5) JOSE LUIS → JUAN LUIS (nombre de pila): restauró=%', ok;
  aid := pg_temp.t_archivar('T-0046', '9-946', 'GARCIA GARCIA MARTA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0046', '9-946', 'GARCIA LOPEZ MARTA');
  ok := pg_temp.t_restauro(pid, aid); assert ok, '(h6) segundo apellido corregido (ya lo cubre pl_same_person)'; n := n + 1;
  raise notice '(h6) GARCIA GARCIA MARTA → GARCIA LOPEZ MARTA: restauró=%', ok;
  aid := pg_temp.t_archivar('T-0047', '9-947', 'PERES RODRIGUEZ ANA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0047', '9-947', 'PEREZ RODRIGUEZ ANA');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(h7) palabra de la orilla (no se sabe si es nombre de pila)'; n := n + 1;
  raise notice '(h7) PERES → PEREZ en la orilla: no se restaura (seguro; queda en la papelera): restauró=%', ok;
  aid := pg_temp.t_archivar('T-0048', '9-948', 'PEREZ RODRIGUEZ ANA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0048', '9-948', 'PERES RODRIGUES ANA');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(h8) los dos apellidos cambian'; n := n + 1;
  raise notice '(h8) los dos apellidos cambian: restauró=%', ok;
  aid := pg_temp.t_archivar('T-0049', '9-949', 'GARCIA LOPEZ MARIA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0049', '9-949', 'GARCIA LOPEZ MARTA');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(h9) hermanas MARIA/MARTA'; n := n + 1;
  raise notice '(h9) hermanas (MARIA → MARTA, orilla): restauró=%', ok;
  aid := pg_temp.t_archivar('T-0050', '9-950', 'PEREZ RODRIGUEZ ANA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0050', '9-950', 'PEREZ ANA RODRIGUEZ');
  ok := pg_temp.t_restauro(pid, aid); assert ok, '(h10) mismas palabras en otro orden (ya lo cubre pl_same_person)'; n := n + 1;
  aid := pg_temp.t_archivar('T-0051', '9-951', 'PEREZ RUIZ ANA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0051', '9-951', 'PEREZ DIAZ ANA');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(h11) apellido por otro que no se parece'; n := n + 1;
  raise notice '(h11) RUIZ → DIAZ (no se parecen): restauró=%', ok;

  -- (e) lo que YA restauraba sigue igual
  -- e1: mismo nombre, archivada por una persona hace 3 días, otra cama
  aid := pg_temp.t_archivar('T-0021', '9-921', 'ESTRADA PINO OLGA', 'Diego', '3 days');
  pid := pg_temp.t_ingresar('T-0021', '9-961', 'ESTRADA PINO OLGA');
  ok := pg_temp.t_restauro(pid, aid); assert ok, '(e1) mismo nombre'; n := n + 1;
  raise notice '(e1) mismo nombre, 3 días, otra cama: restauró=%', ok;
  -- e2: nombre en subconjunto (pl_same_person), sheet-sync, misma cama, hace segundos
  aid := pg_temp.t_archivar('T-0022', '9-922', 'FUENTES ALBA', 'sheet-sync', '2 seconds');
  pid := pg_temp.t_ingresar('T-0022', '9-922', 'FUENTES ALBA ROSA');
  ok := pg_temp.t_restauro(pid, aid); assert ok, '(e2) subconjunto'; n := n + 1;
  raise notice '(e2) nombre compatible por subconjunto: restauró=%', ok;
  -- e3: hace 11 días con el mismo nombre → no (ventana de 10 días sin cambio)
  aid := pg_temp.t_archivar('T-0024', '9-924', 'SALAS REY ALMA', 'Diego', '11 days');
  pid := pg_temp.t_ingresar('T-0024', '9-924', 'SALAS REY ALMA');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(e3) 11 días'; n := n + 1;
  raise notice '(e3) mismo nombre, hace 11 días: restauró=%', ok;
  -- e4: regla «cadena» (11 nov): A tenía nombre dañado y recibió la nota de R; ahora entra el nombre bueno
  s := gen_random_uuid();
  aid2 := pg_temp.t_archivar('T-0025', '9-925', 'MEZA ROA DORA', 'Diego', '2 days');                  -- R (origen)
  update public.archive set note_data = note_data || jsonb_build_object('_restaurado_a', s::text) where id = aid2;
  aid := pg_temp.t_archivar('T-0025', '9-925', 'POSTQX DE APENDICE', 'Diego', '1 day', s);           -- A (nombre dañado)
  pid := pg_temp.t_ingresar('T-0025', '9-965', 'MEZA ROA DORA');
  ok := pg_temp.t_restauro(pid, aid); assert ok, '(e4) cadena'; n := n + 1;
  raise notice '(e4) regla cadena: restauró=%', ok;
  -- e5: nombre distinto, hace 3 días por una persona → no (como antes)
  aid := pg_temp.t_archivar('T-0026', '9-926', 'OCHOA LIRA ANA', 'Gerardo', '3 days');
  pid := pg_temp.t_ingresar('T-0026', '9-926', 'OCHOA LARA ANA');
  ok := pg_temp.t_restauro(pid, aid); assert not ok, '(e5) otro nombre, 3 días'; n := n + 1;
  raise notice '(e5) otro nombre, 3 días: restauró=%', ok;
  -- e6: paciente con nota ya existente: se fusiona sin pisar (rama UPDATE, sin cambio)
  aid := pg_temp.t_archivar('T-0027', '9-927', 'PONCE ARCE LIA', 'Diego', '1 day');
  update public.archive set note_data = note_data || '{"app":"app archivada"}' where id = aid;
  update public.archive set note_data = note_data || '{"_restaurado_a":"00000000-0000-0000-0000-000000000002"}' where id = aid;
  pid := pg_temp.t_ingresar('T-0027', '9-927', 'PONCE ARCE LIA');                                    -- no restaura (marcada)
  update public.archive set note_data = note_data - '_restaurado_a' where id = aid;
  insert into public.notes (patient_id, app, pendientes) values (pid, '', 'mía');
  assert public.restore_note_from_archive(pid) = 'restaurado:' || aid, '(e6) fusión';
  assert (select app = 'app archivada' and pendientes = 'mía' and updated_by = 'db-restore' from public.notes where patient_id = pid), '(e6) contenido';
  n := n + 1;
  raise notice '(e6) fusión sobre nota existente: ok';

  raise notice 'TODAS LAS PRUEBAS PASARON (%), regla aplicada=%', n, nueva;
end $t$;

rollback;
