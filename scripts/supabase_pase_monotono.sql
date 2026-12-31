-- 🫀 Los signos y gastos del pase no regresan a un día anterior (21 dic 2026).
-- Del 15 al 21 de diciembre, equipos con una copia vieja del checklist la subieron entera y pm_fecha volvió a un día
-- anterior: se perdían los signos de hoy y días del historial. La app ya no lo hace (2026.12.22-1); esto protege también
-- de los equipos que sigan con una versión anterior.
--   · Si el UPDATE trae pm_fecha vacía o anterior a la guardada: se quedan los signos guardados; lo que traía el equipo entra
--     al historial si ese día no estaba; los drenajes guardados no cambian y los que solo traía el equipo se agregan.
--   · pm_hist nunca pierde días (se une por fecha; hasta 180, igual que PM_HIST_MAX en index.html).
--   · ↩ Regresar en la app es a propósito: manda __pm_regreso (hora) nuevo y pasa tal cual.
--   · Una pm_fecha guardada en el futuro (reloj mal puesto) no se protege.
-- Mantenimiento por SQL: set local pl.entrega_libre = 'on'. Va después de pl_checklist_sin_perdidas y antes de pl_zz_sin_cambios.
-- Quitar: drop trigger pl_pase_monotono on public.notes; drop function public.pl_pase_monotono();
create or replace function public.pl_pase_monotono() returns trigger
language plpgsql set search_path to 'public', 'pg_temp' as $f$
declare
  dia constant text[] := array['pm_fc','pm_fr','pm_temp','pm_sao2','pm_o2l','pm_ta','pm_uresis','pm_uresis_h','pm_dxtx','pm_resc','pm_resc_h','pm_iu','pm_balance'];
  re constant text := '^\d{4}-\d{2}-\d{2}$';
  o jsonb := old.checklist; n jsonb := new.checklist; r jsonb;
  fo text; fn text; k text; snap jsonb := '{}'; hay boolean := false; atras boolean := false; ho jsonb; hn jsonb; h jsonb;
begin
  if coalesce(current_setting('pl.entrega_libre', true), '') = 'on' then return new; end if;
  if o is not distinct from n or jsonb_typeof(o) is distinct from 'object' or jsonb_typeof(n) is distinct from 'object' then return new; end if;
  if coalesce(n->>'__pm_regreso', '') > coalesce(o->>'__pm_regreso', '') then return new; end if;
  r := n; fo := coalesce(o->>'pm_fecha', ''); fn := coalesce(n->>'pm_fecha', '');
  if fn !~ re then fn := ''; end if;
  -- La marca de Regresar tampoco retrocede: una copia vieja la bajaba y otra copia vieja pasaba después como si fuera nueva.
  if coalesce(n->>'__pm_regreso', '') < coalesce(o->>'__pm_regreso', '') then r := r || jsonb_build_object('__pm_regreso', o->'__pm_regreso'); end if;
  if fo ~ re and fo <= to_char((now() at time zone 'America/Mexico_City') + interval '1 day', 'YYYY-MM-DD') and fn < fo then
    atras := true;
    foreach k in array dia loop
      snap := snap || jsonb_build_object(substr(k, 4), coalesce(n->>k, ''));
      if btrim(coalesce(n->>k, '')) <> '' then hay := true; end if;
      if o ? k then r := r || jsonb_build_object(k, o->k); elsif r ? k then r := r || jsonb_build_object(k, ''); end if;
    end loop;
    r := r || jsonb_build_object('pm_fecha', fo);
    if jsonb_typeof(o->'dispositivos') = 'array' and jsonb_typeof(n->'dispositivos') = 'array' then
      r := r || jsonb_build_object('dispositivos', (o->'dispositivos') || coalesce((
        select jsonb_agg(d order by i) from jsonb_array_elements(n->'dispositivos') with ordinality x(d, i)
        where coalesce(d->>'id', '') <> '' and not exists (select 1 from jsonb_array_elements(o->'dispositivos') y where y->>'id' = d->>'id')), '[]'::jsonb));
    end if;
  end if;
  ho := case when jsonb_typeof(o->'pm_hist') = 'array' then o->'pm_hist' else '[]'::jsonb end;
  hn := case when jsonb_typeof(n->'pm_hist') = 'array' then n->'pm_hist' else '[]'::jsonb end;
  if atras and hay and fn <> '' then hn := hn || jsonb_build_array(jsonb_build_object('fecha', fn) || snap); end if;
  -- Solo si falta algún día (o si el UPDATE venía atrasado): así un guardado normal no se toca.
  if atras or exists (select 1 from jsonb_array_elements(ho) x where x->>'fecha' ~ re
                        and not exists (select 1 from jsonb_array_elements(hn) y where y->>'fecha' = x->>'fecha')) then
    select coalesce(jsonb_agg(e order by e->>'fecha'), '[]'::jsonb) into h from (
      select e from (
        select distinct on (e->>'fecha') e from (
          select e, case when atras then 0 else 1 end p, i from jsonb_array_elements(ho) with ordinality a(e, i)
          union all select e, case when atras then 1 else 0 end, i from jsonb_array_elements(hn) with ordinality b(e, i)) t
        where e->>'fecha' ~ re order by e->>'fecha', p, i) u
      order by e->>'fecha' desc limit 180) v;   -- 30 dic 2026: eran 14 y borraba los días viejos de las estancias largas
    r := r || jsonb_build_object('pm_hist', h);
  end if;
  if r is distinct from n then
    new.checklist := r;
    perform set_config('pl.modificado', 'on', true);
  end if;
  return new;
end $f$;
revoke all on function public.pl_pase_monotono() from public, anon, authenticated;
drop trigger if exists pl_pase_monotono on public.notes;
create trigger pl_pase_monotono before update of checklist on public.notes for each row execute function public.pl_pase_monotono();
