-- =====================================================================
--  FASES DEL PRESUPUESTO · Elaboración → Aprobación → Control → Cierre
-- ---------------------------------------------------------------------
--  Supabase → SQL Editor → pegar todo → Run.
--  No borra datos. Se puede ejecutar más de una vez.
--  Los presupuestos que ya existen quedan "En elaboración" (BORRADOR).
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. Estado y datos de cada fase en PRESUPUESTOS
-- ---------------------------------------------------------------------
alter table public.presupuestos
  add column if not exists estado                  varchar not null default 'BORRADOR',
  -- Aprobación
  add column if not exists aprobado_por            varchar,
  add column if not exists fecha_aprobacion        timestamptz,
  add column if not exists observacion_aprobacion  text,
  -- Control
  add column if not exists fecha_inicio_ejecucion  date,
  -- Cierre (recepción de obra y liquidación)
  add column if not exists fecha_recepcion         date,
  add column if not exists obra_conforme           boolean not null default false,
  add column if not exists observaciones_resueltas boolean not null default false,
  add column if not exists acta_recepcion          boolean not null default false,
  add column if not exists planos_as_built         boolean not null default false,
  add column if not exists costo_real_total        numeric,
  add column if not exists observacion_cierre      text,
  add column if not exists fecha_cierre            timestamptz,
  add column if not exists cerrado_por             varchar;

alter table public.presupuestos drop constraint if exists ck_presupuestos_estado;
alter table public.presupuestos add constraint ck_presupuestos_estado
  check (estado in ('BORRADOR', 'RECHAZADO', 'APROBADO', 'EN_EJECUCION', 'CERRADO'));

create index if not exists ix_presupuestos_estado on public.presupuestos (empresa, estado);

-- ---------------------------------------------------------------------
-- 2. CONTROL: partes de avance por rubro (cantidad ejecutada y costo real)
-- ---------------------------------------------------------------------
create table if not exists public.presupuesto_avances (
  id              bigint generated always as identity primary key,
  presupuesto_id  bigint  not null,
  item_id         bigint  not null references public.presupuesto_items (id) on delete cascade,
  fecha           date    not null default current_date,
  cantidad        numeric not null check (cantidad > 0),
  costo_real      numeric not null default 0 check (costo_real >= 0),
  observacion     text,
  usuario         varchar,
  creado_en       timestamptz not null default now(),
  empresa         varchar not null
);

create unique index if not exists uq_presupuestos_id_empresa on public.presupuestos (id, empresa);
alter table public.presupuesto_avances drop constraint if exists fk_presupuesto_avances_presupuesto;
alter table public.presupuesto_avances add constraint fk_presupuesto_avances_presupuesto
  foreign key (presupuesto_id, empresa) references public.presupuestos (id, empresa) on delete cascade;

-- Si existe la tabla maestra de empresas (sql/RELACIONES_FINAL.sql), se enlaza también
do $$
begin
  if to_regclass('public.empresas') is not null then
    alter table public.presupuesto_avances drop constraint if exists fk_presupuesto_avances_empresa;
    alter table public.presupuesto_avances add constraint fk_presupuesto_avances_empresa
      foreign key (empresa) references public.empresas (nombre) on update cascade on delete restrict;
  end if;
end $$;

create index if not exists ix_presupuesto_avances_presupuesto on public.presupuesto_avances (presupuesto_id, empresa, fecha);
create index if not exists ix_presupuesto_avances_item        on public.presupuesto_avances (item_id);

grant select, insert, update, delete on public.presupuesto_avances to anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Guardar / eliminar presupuesto respetando la fase
--    · Solo se modifica en BORRADOR o RECHAZADO (al corregir vuelve a BORRADOR)
--    · No se elimina una obra EN_EJECUCION o CERRADA
-- ---------------------------------------------------------------------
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
  v_estado   varchar;
begin
  v_empresa := nullif(trim(p_cabecera->>'empresa'), '');
  if v_empresa is null and p_id is not null then
    select empresa into v_empresa from presupuestos where id = p_id;
  end if;
  if v_empresa is null then
    raise exception 'No se indicó la empresa del presupuesto';
  end if;

  -- Fases: solo se modifica un presupuesto en elaboración o rechazado
  if p_id is not null then
    select estado into v_estado from presupuestos where id = p_id;
    if v_estado is not null and v_estado not in ('BORRADOR', 'RECHAZADO') then
      raise exception 'PRESUPUESTO_BLOQUEADO: El presupuesto está %; ya no se puede modificar. Para ajustarlo, cree una copia.',
        case v_estado when 'APROBADO' then 'APROBADO' when 'EN_EJECUCION' then 'EN EJECUCIÓN' else 'CERRADO' end;
    end if;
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
      costo_indirecto      = coalesce((p_cabecera->>'costo_indirecto')::numeric, 0),
      estado               = 'BORRADOR'          -- corregido: vuelve a quedar pendiente de aprobación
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
declare
  v_estado varchar;
begin
  select estado into v_estado from presupuestos where id = p_id;
  if v_estado in ('EN_EJECUCION', 'CERRADO') then
    raise exception 'PRESUPUESTO_BLOQUEADO: La obra está % y tiene avances registrados; no se puede eliminar.',
      case v_estado when 'EN_EJECUCION' then 'EN EJECUCIÓN' else 'CERRADA' end;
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

grant execute on function public.presupuesto_guardar(bigint, jsonb, jsonb, jsonb) to anon, authenticated;
grant execute on function public.presupuesto_eliminar(bigint) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. MENÚ: submenú Presupuesto con sus 4 fases
-- ---------------------------------------------------------------------
insert into public.opciones (codigo, nombre, modulo, ruta, icono, orden) values
  ('PROC_PRESUPUESTO',     'Elaboración', 'PROCESOS', '/presupuesto',            'edit_note',            42),
  ('PROC_PRES_APROBACION', 'Aprobación',  'PROCESOS', '/presupuesto/aprobacion', 'task_alt',             43),
  ('PROC_PRES_CONTROL',    'Control',     'PROCESOS', '/presupuesto/control',    'monitoring',           44),
  ('PROC_PRES_CIERRE',     'Cierre',      'PROCESOS', '/presupuesto/cierre',     'assignment_turned_in', 45)
on conflict (codigo) do update
   set nombre = excluded.nombre, modulo = excluded.modulo, ruta = excluded.ruta,
       icono = excluded.icono, orden = excluded.orden;

update public.opciones set orden = 46 where codigo = 'PROC_PREDICTIVO' and orden < 46;

-- Los roles que ya tenían "Presupuesto" reciben las 3 fases nuevas
-- (después se pueden quitar en Parametrización > Opciones x Rol, p. ej.
--  que solo el administrador apruebe o cierre).
insert into public.rol_opciones (rol_id, opcion_id)
select ro.rol_id, o.id
  from public.rol_opciones ro
  join public.opciones op on op.id = ro.opcion_id and op.codigo = 'PROC_PRESUPUESTO'
  join public.opciones o  on o.codigo in ('PROC_PRES_APROBACION', 'PROC_PRES_CONTROL', 'PROC_PRES_CIERRE')
on conflict do nothing;

commit;

notify pgrst, 'reload schema';

-- Verificación
select estado, count(*) as presupuestos from public.presupuestos group by estado order by 1;
