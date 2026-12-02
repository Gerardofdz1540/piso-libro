-- ═══════════════════════════════════════════════════════════════════════════════════════
-- Restauración de notas: corrección de nombre en el censo en la MISMA corrida del sync (2 dic 2026)
--
-- Caso real (26 nov 2026, cama 3-174, mismo expediente): en el censo se corrigió el apellido del paciente
-- (p. ej. RODRIGUEZ → DOMINGUEZ). apps-script/censo-sync.gs (archived_by 'sheet-sync') lo vio como otra persona:
-- archivó la fila con su nota y 1 s después insertó una fila nueva vacía en la misma cama. El trigger
-- patients_restore_note_after_insert → restore_note_from_archive(p_id) no repuso la nota porque exige
-- pl_same_person(nombre archivado, nombre nuevo) y un apellido distinto no pasa. Hubo que restaurarla a mano.
--
-- Arreglo SOLO en la base (el Apps Script no cambia; no hay que reinstalarlo): una condición ALTERNATIVA a
-- pl_same_person, muy estricta, que reconoce el «archivado-y-reinsertado en la misma corrida del sync»:
--   · mismo expediente (no vacío, con btrim) — ya lo exigía la búsqueda;
--   · misma cama (no vacía, con btrim) en la fila archivada y en la nueva;
--   · la entrada la archivó 'sheet-sync' (no la app ni una persona);
--   · archivada dentro de los 15 minutos ANTERIORES a la inserción del paciente nuevo (patients.created_at; si
--     faltara, now()). Nunca una archivada después de la inserción;
--   · ese expediente no está en OTRA fila viva de patients (gemelos o expediente repetido/mal tecleado: ahí el
--     expediente no identifica a una sola persona y se sigue exigiendo el nombre);
--   · los dos nombres son del mismo tipo (ambos identificados o ambos «no identificado», pl_name_placeholder), como
--     ya hace pl_same_person: la nota de la madre no pasa al «HIJO DE …» que entra a la misma cama con su expediente.
-- Todo lo demás de la función queda IDÉNTICO (ventana de 10 días, _restaurado_a, orden por archived_at desc,
-- _copia_base/R4, labs, checklist, restaurada_en/N5, marca _restaurado_a/_restaurado_en, permisos).
--
-- Cómo se aplica: igual que supabase_restore_cadena_20261111.sql, sobre la función VIVA con replace() de un solo
-- fragmento (el cierre de la regla «cadena»). Si el fragmento no aparece exactamente una vez, aborta sin cambiar
-- nada. Se puede volver a correr: si ya está aplicada, solo avisa. CREATE OR REPLACE conserva los permisos
-- (proacl: solo postgres y service_role). restore_note_from_archive_id (uso manual por id) no cambia.
--
-- Comprobación previa (definición de producción del 2 dic 2026, antes de aplicar):
--   select md5(pg_get_functiondef('public.restore_note_from_archive(uuid)'::regprocedure));
--   → 021752220803c9c70d60005b1d591382 (11618 caracteres)
-- APLICADA en producción el 2 dic 2026: v1 → md5 391197c274f1a68436a934f49b1d853d; v2 → md5 16a2596e6c5992e4c8be91a9ee282e9c (igual a la probada en local).
-- Pruebas: scripts/supabase_restore_mismo_exp_pruebas.sql (PostgreSQL local; nunca en producción).
-- Reversa: al final de este archivo (comentada).
-- ═══════════════════════════════════════════════════════════════════════════════════════

do $mig$
declare d text;
  old_frag text := $w$                        and public.pl_same_person(r.patient_data->>'nombre', p.nombre)))
   order by archived_at desc limit 1;$w$;
  new_frag text := $w$                        and public.pl_same_person(r.patient_data->>'nombre', p.nombre))
          -- 2 dic 2026 (mismo exp): corrección del nombre en el censo. sheet-sync archivó la fila y la volvió a insertar
          -- en la MISMA corrida: misma cama y exp, archivada ≤ 15 min antes de la inserción y exp único entre los vivos.
          or (archive.archived_by = 'sheet-sync'
              and nullif(btrim(coalesce(p.cama,'')),'') is not null
              and btrim(coalesce(archive.patient_data->>'cama','')) = btrim(p.cama)
              and archive.archived_at <= coalesce(p.created_at, now())
              and archive.archived_at > coalesce(p.created_at, now()) - interval '15 minutes'
              and not public.pl_name_placeholder(archive.patient_data->>'nombre') and not public.pl_name_placeholder(p.nombre)
              -- Misma PERSONA por sus datos (verificación 2 dic 2026, v2): un ingreso nuevo con el exp copiado del ocupante
              -- anterior también se archiva y reinserta en la misma corrida. Se exige misma edad, misma fecha de ingreso y
              -- que el nombre sea el MISMO salvo UNA palabra corregida: mismo número de palabras (≥ 3), una sola posición
              -- distinta, que no sea la primera ni la última (el censo escribe a veces nombre-apellidos y a veces
              -- apellidos-nombre: las orillas pueden ser nombre de pila) y la palabra vieja y la nueva se parecen
              -- (mismas 3 primeras o 3 últimas letras: RODRIGUEZ→DOMINGUEZ). Hermanos, «GARCIA GARCIA MARTA»→«GARCIA
              -- LOPEZ JORGE» o «LOPEZ ANA»→«LOPEZ JUAN» no pasan.
              -- v2 2 dic 2026 (solo un apellido)
              and nullif(btrim(coalesce(archive.patient_data->>'edad','')),'') is not null
              and btrim(archive.patient_data->>'edad') = btrim(coalesce(p.edad::text,''))
              and nullif(btrim(coalesce(archive.patient_data->>'ingreso','')),'') is not null
              and left(btrim(archive.patient_data->>'ingreso'),10) = left(btrim(coalesce(p.ingreso::text,'')),10)
              and coalesce((select x.nw >= 3 and x.nw = coalesce(array_length(x.wb, 1), 0)
                                   and (select count(*) from generate_series(1, x.nw) gs(ix) where x.wa[gs.ix] <> x.wb[gs.ix]) = 1
                                   and exists (select 1 from generate_series(2, x.nw - 1) gs(ix)
                                                where x.wa[gs.ix] <> x.wb[gs.ix] and length(x.wa[gs.ix]) >= 4 and length(x.wb[gs.ix]) >= 4
                                                  and (left(x.wa[gs.ix], 3) = left(x.wb[gs.ix], 3) or right(x.wa[gs.ix], 3) = right(x.wb[gs.ix], 3)))
                              from (select y.wa, y.wb, coalesce(array_length(y.wa, 1), 0) nw
                                      from (select regexp_split_to_array(public.pl_name_norm(archive.patient_data->>'nombre'), '\s+') wa,
                                                   regexp_split_to_array(public.pl_name_norm(p.nombre), '\s+') wb) y) x), false)
              and not exists (select 1 from patients o
                               where o.id <> p_id and btrim(coalesce(o.exp,'')) = btrim(p.exp))))
   order by archived_at desc limit 1;$w$;
begin
  d := pg_get_functiondef('public.restore_note_from_archive(uuid)'::regprocedure);
  if position('-- 2 dic 2026 (mismo exp)' in d) > 0 then
    raise notice 'restore_note_from_archive: la regla «mismo exp» ya estaba aplicada';
  elsif (length(d) - length(replace(d, old_frag, ''))) / length(old_frag) <> 1 then
    raise exception 'restore_note_from_archive: no se encontró (una sola vez) la condición esperada; no se cambió nada';
  else
    execute replace(d, old_frag, new_frag);
  end if;
end $mig$;

-- v2 (revisión 2 dic 2026): si ya estaba aplicada la v1 («la mitad de las palabras»), se cambia ese bloque por el de v2.
-- v1 aceptaba «GARCIA GARCIA MARTA»→«GARCIA LOPEZ JORGE» (palabra repetida contada dos veces) y hermanos con los mismos
-- apellidos. Idempotente: si ya está la v2, no hace nada.
do $v2$
declare d text;
  v1 text := $w$              -- Misma PERSONA por sus datos (verificación 2 dic 2026): un ingreso nuevo con el exp copiado del ocupante
              -- anterior también se archiva y reinserta en la misma corrida. Se exige misma edad, misma fecha de ingreso y
              -- al menos la mitad de las palabras del nombre (3-174: 3 de 4, misma edad e ingreso).
              and nullif(btrim(coalesce(archive.patient_data->>'edad','')),'') is not null
              and btrim(archive.patient_data->>'edad') = btrim(coalesce(p.edad::text,''))
              and nullif(btrim(coalesce(archive.patient_data->>'ingreso','')),'') is not null
              and left(btrim(archive.patient_data->>'ingreso'),10) = left(btrim(coalesce(p.ingreso::text,'')),10)
              and 2 * (select count(*) from unnest(string_to_array(public.pl_name_norm(archive.patient_data->>'nombre'), ' ')) w
                        where length(w) >= 3 and w = any(string_to_array(public.pl_name_norm(p.nombre), ' ')))
                  >= greatest(coalesce(array_length(string_to_array(public.pl_name_norm(archive.patient_data->>'nombre'), ' '), 1), 0),
                              coalesce(array_length(string_to_array(public.pl_name_norm(p.nombre), ' '), 1), 0))
$w$;
  v2 text := $w$              -- Misma PERSONA por sus datos (verificación 2 dic 2026, v2): un ingreso nuevo con el exp copiado del ocupante
              -- anterior también se archiva y reinserta en la misma corrida. Se exige misma edad, misma fecha de ingreso y
              -- que el nombre sea el MISMO salvo UNA palabra corregida: mismo número de palabras (≥ 3), una sola posición
              -- distinta, que no sea la primera ni la última (el censo escribe a veces nombre-apellidos y a veces
              -- apellidos-nombre: las orillas pueden ser nombre de pila) y la palabra vieja y la nueva se parecen
              -- (mismas 3 primeras o 3 últimas letras: RODRIGUEZ→DOMINGUEZ). Hermanos, «GARCIA GARCIA MARTA»→«GARCIA
              -- LOPEZ JORGE» o «LOPEZ ANA»→«LOPEZ JUAN» no pasan.
              -- v2 2 dic 2026 (solo un apellido)
              and nullif(btrim(coalesce(archive.patient_data->>'edad','')),'') is not null
              and btrim(archive.patient_data->>'edad') = btrim(coalesce(p.edad::text,''))
              and nullif(btrim(coalesce(archive.patient_data->>'ingreso','')),'') is not null
              and left(btrim(archive.patient_data->>'ingreso'),10) = left(btrim(coalesce(p.ingreso::text,'')),10)
              and coalesce((select x.nw >= 3 and x.nw = coalesce(array_length(x.wb, 1), 0)
                                   and (select count(*) from generate_series(1, x.nw) gs(ix) where x.wa[gs.ix] <> x.wb[gs.ix]) = 1
                                   and exists (select 1 from generate_series(2, x.nw - 1) gs(ix)
                                                where x.wa[gs.ix] <> x.wb[gs.ix] and length(x.wa[gs.ix]) >= 4 and length(x.wb[gs.ix]) >= 4
                                                  and (left(x.wa[gs.ix], 3) = left(x.wb[gs.ix], 3) or right(x.wa[gs.ix], 3) = right(x.wb[gs.ix], 3)))
                              from (select y.wa, y.wb, coalesce(array_length(y.wa, 1), 0) nw
                                      from (select regexp_split_to_array(public.pl_name_norm(archive.patient_data->>'nombre'), '\s+') wa,
                                                   regexp_split_to_array(public.pl_name_norm(p.nombre), '\s+') wb) y) x), false)
$w$;
begin
  d := pg_get_functiondef('public.restore_note_from_archive(uuid)'::regprocedure);
  if position('-- v2 2 dic 2026 (solo un apellido)' in d) > 0 then
    raise notice 'restore_note_from_archive: la v2 ya estaba aplicada';
  elsif (length(d) - length(replace(d, v1, ''))) / length(v1) <> 1 then
    raise exception 'restore_note_from_archive: no se encontró (una sola vez) el bloque v1; no se cambió nada';
  else
    execute replace(d, v1, v2);
  end if;
end $v2$;

-- Igual que antes: nadie fuera de postgres/service_role la ejecuta (CREATE OR REPLACE ya los conserva).
revoke all on function public.restore_note_from_archive(uuid) from public, anon, authenticated;

-- ───────────────────────────────────────────────────────────────────────────────────────
-- REVERSA (deja la función exactamente como estaba el 2 dic 2026; md5 021752220803c9c70d60005b1d591382):
--
-- do $rev$
-- declare d text; i int; j int;
-- begin
--   d := pg_get_functiondef('public.restore_note_from_archive(uuid)'::regprocedure);
--   i := position(E'p.nombre))\n          -- 2 dic 2026 (mismo exp)' in d);
--   j := position(E'))))\n   order by archived_at desc limit 1;' in d);
--   if i = 0 or j = 0 or j < i then raise notice 'la regla «mismo exp» no está aplicada'; return; end if;
--   -- se quita desde el cierre de la cadena hasta los «))))» finales de la regla, y se repone el cierre original «)))»
--   execute substr(d, 1, i + length('p.nombre)') - 1) || '))' || substr(d, j + length('))))'));
-- end $rev$;
-- select md5(pg_get_functiondef('public.restore_note_from_archive(uuid)'::regprocedure));  -- 0217522208…
-- ───────────────────────────────────────────────────────────────────────────────────────
