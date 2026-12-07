-- =====================================================================
--  PRESUPUESTO APROBADO = DOCUMENTO CERRADO · COPIAS PARA AJUSTAR
-- ---------------------------------------------------------------------
--  Requiere haber ejecutado antes sql/PRESUPUESTO_FASES.sql.
--  Supabase → SQL Editor → pegar todo → Run. No borra datos.
--
--  Reglas:
--   · Un presupuesto APROBADO ya no vuelve a elaboración ni se modifica.
--     Solo avanza: APROBADO → EN_EJECUCION → CERRADO (o APROBADO → CERRADO).
--   · Para ajustarlo se crea una COPIA (nueva versión en elaboración) con
--     los mismos rubros y cantidades; la copia sigue el ciclo normal.
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. Trazabilidad de versiones
-- ---------------------------------------------------------------------
alter table public.presupuestos
  add column if not exists presupuesto_origen_id bigint,
  add column if not exists version               integer not null default 1;

alter table public.presupuestos drop constraint if exists fk_presupuestos_origen;
alter table public.presupuestos add constraint fk_presupuestos_origen
  foreign key (presupuesto_origen_id) references public.presupuestos (id) on delete set null;

create index if not exists ix_presupuestos_origen on public.presupuestos (presupuesto_origen_id);

-- ---------------------------------------------------------------------
-- 2. Regla de estados (se valida en la base, no solo en la pantalla)
-- ---------------------------------------------------------------------
create or replace function public.fn_presupuestos_regla_estado()
returns trigger language plpgsql as $$
begin
  if new.estado is distinct from old.estado then
    if not (
         (old.estado = 'BORRADOR'     and new.estado in ('APROBADO', 'RECHAZADO'))
      or (old.estado = 'RECHAZADO'    and new.estado in ('BORRADOR', 'APROBADO'))
      or (old.estado = 'APROBADO'     and new.estado in ('EN_EJECUCION', 'CERRADO'))
      or (old.estado = 'EN_EJECUCION' and new.estado = 'CERRADO')
    ) then
      raise exception 'PRESUPUESTO_BLOQUEADO: No se puede pasar de % a %. Un presupuesto aprobado no vuelve atrás; cree una copia para ajustarlo.',
        old.estado, new.estado;
    end if;
  end if;

  -- Aprobado, en ejecución o cerrado: el contenido del presupuesto queda fijo
  if old.estado in ('APROBADO', 'EN_EJECUCION', 'CERRADO') and (
       new.nombre               is distinct from old.nombre
    or new.numero_tramite       is distinct from old.numero_tramite
    or new.fecha_presupuesto    is distinct from old.fecha_presupuesto
    or new.area_construccion    is distinct from old.area_construccion
    or new.porcentaje_indirecto is distinct from old.porcentaje_indirecto
    or new.costo_directo        is distinct from old.costo_directo
    or new.costo_indirecto      is distinct from old.costo_indirecto
    or new.total                is distinct from old.total
    or new.aprobado_por         is distinct from old.aprobado_por
    or new.fecha_aprobacion     is distinct from old.fecha_aprobacion
    or new.observacion_aprobacion is distinct from old.observacion_aprobacion
  ) then
    raise exception 'PRESUPUESTO_BLOQUEADO: El presupuesto está % y su contenido ya no se modifica. Cree una copia para ajustarlo.', old.estado;
  end if;

  -- Cerrado: tampoco cambian los datos del cierre
  if old.estado = 'CERRADO' then
    raise exception 'PRESUPUESTO_BLOQUEADO: El presupuesto está CERRADO y no admite cambios.';
  end if;
  return new;
end $$;

drop trigger if exists trg_presupuestos_regla_estado on public.presupuestos;
create trigger trg_presupuestos_regla_estado
  before update on public.presupuestos
  for each row execute function public.fn_presupuestos_regla_estado();

-- Los rubros de un presupuesto aprobado tampoco se modifican
create or replace function public.fn_presupuesto_items_bloqueo()
returns trigger language plpgsql as $$
declare v_estado varchar;
begin
  select estado into v_estado from public.presupuestos
   where id = coalesce(new.presupuesto_id, old.presupuesto_id);
  if v_estado in ('APROBADO', 'EN_EJECUCION', 'CERRADO') then
    raise exception 'PRESUPUESTO_BLOQUEADO: Los rubros de un presupuesto % no se modifican. Cree una copia para ajustarlo.', v_estado;
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists trg_presupuesto_items_bloqueo on public.presupuesto_items;
create trigger trg_presupuesto_items_bloqueo
  before insert or update or delete on public.presupuesto_items
  for each row execute function public.fn_presupuesto_items_bloqueo();

-- ---------------------------------------------------------------------
-- 3. Eliminar: solo presupuestos en elaboración o rechazados
-- ---------------------------------------------------------------------
create or replace function public.presupuesto_eliminar(p_id bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_estado varchar;
begin
  select estado into v_estado from presupuestos where id = p_id;
  if v_estado in ('APROBADO', 'EN_EJECUCION', 'CERRADO') then
    raise exception 'PRESUPUESTO_BLOQUEADO: El presupuesto está % y no se puede eliminar.',
      case v_estado when 'APROBADO' then 'APROBADO' when 'EN_EJECUCION' then 'EN EJECUCIÓN' else 'CERRADO' end;
  end if;

  perform 1 from materiales m
    where m.id in (select material_id from presupuesto_consumo where presupuesto_id = p_id)
    for update;

  update materiales m
     set stock = round(coalesce(m.stock, 0) + c.cantidad, 2)
    from (select material_id, sum(cantidad) as cantidad
            from presupuesto_consumo
           where presupuesto_id = p_id
           group by material_id) c
   where m.id = c.material_id;

  delete from presupuesto_avances where presupuesto_id = p_id;
  delete from presupuesto_consumo where presupuesto_id = p_id;
  delete from presupuesto_items   where presupuesto_id = p_id;
  delete from presupuestos        where id = p_id;
end;
$$;

grant execute on function public.presupuesto_eliminar(bigint) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Copiar un presupuesto (nueva versión en elaboración)
--    Copia la cabecera y los rubros con sus cantidades.
--    NO copia avances ni mueve stock: el stock se descuenta cuando la
--    copia se guarda en Elaboración, como cualquier presupuesto.
-- ---------------------------------------------------------------------
create or replace function public.presupuesto_copiar(p_id bigint, p_nombre text default null)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_origen   presupuestos%rowtype;
  v_raiz     bigint;
  v_version  integer;
  v_nuevo    bigint;
begin
  select * into v_origen from presupuestos where id = p_id;
  if not found then
    raise exception 'El presupuesto % no existe', p_id;
  end if;

  -- Versión siguiente dentro de la misma familia (original y sus copias)
  v_raiz := coalesce(v_origen.presupuesto_origen_id, v_origen.id);
  select coalesce(max(version), 1) + 1 into v_version
    from presupuestos
   where id = v_raiz or presupuesto_origen_id = v_raiz;

  insert into presupuestos (
    nombre, numero_tramite, fecha_presupuesto, area_construccion, porcentaje_indirecto,
    costo_directo, costo_indirecto, total, empresa, estado, presupuesto_origen_id, version
  ) values (
    coalesce(nullif(trim(p_nombre), ''), regexp_replace(v_origen.nombre, '\s*\(v\d+\)$', '') || ' (v' || v_version || ')'),
    v_origen.numero_tramite, current_date, v_origen.area_construccion, v_origen.porcentaje_indirecto,
    v_origen.costo_directo, v_origen.costo_indirecto, v_origen.total, v_origen.empresa,
    'BORRADOR', v_raiz, v_version
  ) returning id into v_nuevo;

  insert into presupuesto_items (
    presupuesto_id, categoria_clave, categoria_nombre, categoria_codigo, subcategoria_nombre,
    subcategoria_codigo, rubro_id, rubro_codigo, rubro_descripcion, unidad_medida,
    costo_unitario, cantidad, total, es_personalizado, empresa
  )
  select v_nuevo, categoria_clave, categoria_nombre, categoria_codigo, subcategoria_nombre,
         subcategoria_codigo, rubro_id, rubro_codigo, rubro_descripcion, unidad_medida,
         costo_unitario, cantidad, total, es_personalizado, empresa
    from presupuesto_items
   where presupuesto_id = p_id
   order by id;

  return v_nuevo;
end;
$$;

grant execute on function public.presupuesto_copiar(bigint, text) to anon, authenticated;

commit;

notify pgrst, 'reload schema';

-- Verificación: presupuestos con su estado y versión
select id, nombre, estado, version, presupuesto_origen_id from public.presupuestos order by id;
