-- =====================================================================
--  AJUSTES MULTIEMPRESA · BDConstruccion
-- ---------------------------------------------------------------------
--  Complementa el cambio de la app (cada usuario trabaja solo con los
--  datos de su empresa). Ejecutar en Supabase → SQL Editor, de una sola
--  vez o por partes. Es idempotente: se puede volver a ejecutar.
--
--  PARTE 1  Funciones de presupuesto (guardar / eliminar) con empresa
--  PARTE 2  Historial de inventario: un punto por ítem, día Y empresa
--  PARTE 3  Diagnóstico (solo lectura)
-- =====================================================================


-- =====================================================================
-- PARTE 1 · presupuesto_guardar / presupuesto_eliminar
--   La app envía la empresa dentro de p_cabecera ("empresa").
--   Se guarda en presupuestos, presupuesto_items y presupuesto_consumo,
--   y solo se pueden modificar presupuestos y materiales de esa empresa.
-- =====================================================================
create or replace function public.presupuesto_guardar(
  p_id        bigint,
  p_cabecera  jsonb,
  p_items     jsonb,
  p_consumo   jsonb
) returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id       bigint;
  v_empresa  varchar;
  v_falta    text;
  v_consumo  jsonb;
begin
  v_empresa := nullif(trim(p_cabecera->>'empresa'), '');
  if v_empresa is null and p_id is not null then
    select empresa into v_empresa from presupuestos where id = p_id;
  end if;
  if v_empresa is null then
    raise exception 'No se indicó la empresa del presupuesto';
  end if;

  -- Consumo nuevo agrupado por material (solo materiales de la empresa)
  select coalesce(jsonb_agg(jsonb_build_object('material_id', t.material_id, 'cantidad', t.cantidad)), '[]'::jsonb)
    into v_consumo
    from (
      select (e->>'material_id')::bigint as material_id, round(sum((e->>'cantidad')::numeric), 2) as cantidad
        from jsonb_array_elements(coalesce(p_consumo, '[]'::jsonb)) e
       where coalesce((e->>'cantidad')::numeric, 0) > 0
       group by 1
    ) t
    join materiales m on m.id = t.material_id and m.empresa = v_empresa;

  if p_id is null then
    insert into presupuestos (
      nombre, total, numero_tramite, fecha_presupuesto, area_construccion,
      porcentaje_indirecto, costo_directo, costo_indirecto, empresa
    ) values (
      p_cabecera->>'nombre',
      coalesce((p_cabecera->>'total')::numeric, 0),
      nullif(p_cabecera->>'numero_tramite', ''),
      coalesce(nullif(p_cabecera->>'fecha_presupuesto', '')::date, current_date),
      nullif(p_cabecera->>'area_construccion', '')::numeric,
      coalesce((p_cabecera->>'porcentaje_indirecto')::numeric, 0),
      coalesce((p_cabecera->>'costo_directo')::numeric, 0),
      coalesce((p_cabecera->>'costo_indirecto')::numeric, 0),
      v_empresa
    ) returning id into v_id;
  else
    v_id := p_id;

    update presupuestos set
      nombre               = p_cabecera->>'nombre',
      total                = coalesce((p_cabecera->>'total')::numeric, 0),
      numero_tramite       = nullif(p_cabecera->>'numero_tramite', ''),
      fecha_presupuesto    = coalesce(nullif(p_cabecera->>'fecha_presupuesto', '')::date, fecha_presupuesto),
      area_construccion    = nullif(p_cabecera->>'area_construccion', '')::numeric,
      porcentaje_indirecto = coalesce((p_cabecera->>'porcentaje_indirecto')::numeric, 0),
      costo_directo        = coalesce((p_cabecera->>'costo_directo')::numeric, 0),
      costo_indirecto      = coalesce((p_cabecera->>'costo_indirecto')::numeric, 0)
    where id = v_id and empresa = v_empresa;

    if not found then
      raise exception 'El presupuesto % no existe', v_id;
    end if;

    -- Devolver al inventario lo que este presupuesto había descontado
    perform 1 from materiales m
      where m.id in (select material_id from presupuesto_consumo where presupuesto_id = v_id)
      for update;

    update materiales m
       set stock = round(coalesce(m.stock, 0) + c.cantidad, 2)
      from (select material_id, sum(cantidad) as cantidad
              from presupuesto_consumo
             where presupuesto_id = v_id
             group by material_id) c
     where m.id = c.material_id;

    delete from presupuesto_consumo where presupuesto_id = v_id;
    delete from presupuesto_items   where presupuesto_id = v_id;
  end if;

  -- Rubros del presupuesto
  insert into presupuesto_items (
    presupuesto_id, categoria_clave, categoria_nombre, categoria_codigo,
    subcategoria_nombre, subcategoria_codigo, rubro_id, rubro_codigo,
    rubro_descripcion, unidad_medida, costo_unitario, cantidad, total, es_personalizado, empresa
  )
  select v_id, x.categoria_clave, x.categoria_nombre, x.categoria_codigo,
         x.subcategoria_nombre, x.subcategoria_codigo, x.rubro_id, x.rubro_codigo,
         x.rubro_descripcion, x.unidad_medida, coalesce(x.costo_unitario, 0),
         coalesce(x.cantidad, 0), coalesce(x.total, 0), coalesce(x.es_personalizado, false), v_empresa
    from jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) as x(
      categoria_clave text, categoria_nombre text, categoria_codigo text,
      subcategoria_nombre text, subcategoria_codigo text, rubro_id bigint,
      rubro_codigo text, rubro_descripcion text, unidad_medida text,
      costo_unitario numeric, cantidad numeric, total numeric, es_personalizado boolean
    );

  -- Bloquear las filas de esos materiales y validar disponibilidad
  perform 1 from materiales m
    where m.id in (select (e->>'material_id')::bigint from jsonb_array_elements(v_consumo) e)
    for update;

  select string_agg(
           format('%s %s (disponible %s %s, requerido %s %s)',
                  coalesce(m.codigo::text, ''), m.descripcion,
                  round(coalesce(m.stock, 0)::numeric, 2), coalesce(m.unidad, ''),
                  round((e->>'cantidad')::numeric, 2), coalesce(m.unidad, '')),
           '; ')
    into v_falta
    from jsonb_array_elements(v_consumo) e
    join materiales m on m.id = (e->>'material_id')::bigint
   where coalesce(m.stock, 0) < (e->>'cantidad')::numeric;

  if v_falta is not null then
    raise exception 'STOCK_INSUFICIENTE: %', v_falta;
  end if;

  update materiales m
     set stock = round(coalesce(m.stock, 0) - (e->>'cantidad')::numeric, 2)
    from jsonb_array_elements(v_consumo) e
   where m.id = (e->>'material_id')::bigint;

  insert into presupuesto_consumo (presupuesto_id, material_id, cantidad, empresa)
  select v_id, (e->>'material_id')::bigint, (e->>'cantidad')::numeric, v_empresa
    from jsonb_array_elements(v_consumo) e;

  return v_id;
end;
$$;

create or replace function public.presupuesto_eliminar(p_id bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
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

  delete from presupuesto_consumo where presupuesto_id = p_id;
  delete from presupuesto_items   where presupuesto_id = p_id;
  delete from presupuestos        where id = p_id;
end;
$$;

grant execute on function public.presupuesto_guardar(bigint, jsonb, jsonb, jsonb) to anon, authenticated;
grant execute on function public.presupuesto_eliminar(bigint) to anon, authenticated;


-- =====================================================================
-- PARTE 2 · historial_inventario: único por (tipo, código, fecha, empresa)
--   Antes era (tipo, código, fecha): dos empresas con el mismo código de
--   material se pisaban la fotografía del día. La app ya usa la nueva clave.
-- =====================================================================
alter table public.historial_inventario drop constraint if exists historial_inventario_unico;
alter table public.historial_inventario drop constraint if exists historial_inventario_unico_empresa;
alter table public.historial_inventario
  add constraint historial_inventario_unico_empresa unique (tipo, codigo, fecha, empresa);

create index if not exists idx_historial_inventario_empresa
  on public.historial_inventario (empresa, tipo, codigo, fecha);

-- Que la API (PostgREST) vea los cambios de inmediato
notify pgrst, 'reload schema';


-- =====================================================================
-- PARTE 3 · DIAGNÓSTICO (solo lectura)
-- =====================================================================

-- 3.1 Usuarios sin empresa (no podrán iniciar sesión)
select id, usuario, nombre from public.usuarios where coalesce(trim(empresa), '') = '';

-- 3.2 Nombres de usuario repetidos (el login es global: deben ser únicos)
select lower(usuario) as usuario, count(*) as veces, string_agg(empresa, ', ') as empresas
  from public.usuarios group by lower(usuario) having count(*) > 1;

-- 3.3 Restricciones UNIQUE que no incluyen empresa en tablas multiempresa.
--     Ej.: si materiales tiene UNIQUE (codigo), dos empresas no podrán usar
--     el mismo código. Revisar y, si corresponde, cambiar a (codigo, empresa).
select c.conrelid::regclass as tabla, c.conname as restriccion,
       pg_get_constraintdef(c.oid) as definicion
  from pg_constraint c
  join pg_namespace n on n.oid = c.connamespace
 where n.nspname = 'public' and c.contype = 'u'
   and exists (select 1 from pg_attribute a
                where a.attrelid = c.conrelid and a.attname = 'empresa' and not a.attisdropped)
   and not exists (select 1 from unnest(c.conkey) k(n)
                     join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n
                    where a.attname = 'empresa')
 order by 1, 2;

-- 3.4 Empresas registradas y cuántos datos tiene cada una
select empresa,
       (select count(*) from public.usuarios     x where x.empresa = e.empresa) as usuarios,
       (select count(*) from public.materiales   x where x.empresa = e.empresa) as materiales,
       (select count(*) from public.categorias   x where x.empresa = e.empresa) as categorias,
       (select count(*) from public.presupuestos x where x.empresa = e.empresa) as presupuestos
  from (select empresa from public.usuarios
        union select empresa from public.materiales
        union select empresa from public.categorias) e
 order by 1;
