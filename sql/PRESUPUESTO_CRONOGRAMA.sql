-- =====================================================================
--  CRONOGRAMA VALORADO DEL PRESUPUESTO
-- ---------------------------------------------------------------------
--  Requiere haber ejecutado antes sql/PRESUPUESTO_FASES.sql y
--  sql/PRESUPUESTO_COPIAS.sql.
--  Supabase → SQL Editor → pegar todo → Run. No borra datos.
--
--  Qué hace:
--   1. presupuestos.cronograma_inicio : fecha en que arranca la obra
--      (de ahí salen los meses del cronograma: Mes 1 = abril 2024, etc.).
--   2. presupuesto_cronograma : por cada capítulo (subcategoría) del
--      presupuesto, en qué semana empieza y cuántas semanas dura.
--      El monto del capítulo se reparte en partes iguales en esas semanas.
--   3. Igual que los rubros, el cronograma de un presupuesto aprobado ya
--      no se modifica (se ajusta en una copia).
--   4. La copia de un presupuesto copia también su cronograma.
--   5. Opción de menú "Cronograma valorado" dentro de Presupuesto.
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. Fecha de inicio de la obra
-- ---------------------------------------------------------------------
alter table public.presupuestos add column if not exists cronograma_inicio date;

-- ---------------------------------------------------------------------
-- 2. Programación por capítulo
--    grupo = "<sistema>|<código de subcategoría>" (ej. "obra_gris|1.4")
-- ---------------------------------------------------------------------
create table if not exists public.presupuesto_cronograma (
  id              bigint generated always as identity primary key,
  presupuesto_id  bigint  not null,
  grupo           varchar not null,
  semana_inicio   integer not null default 1 check (semana_inicio >= 1),
  duracion        integer not null default 1 check (duracion >= 1),
  empresa         varchar not null,
  actualizado_en  timestamptz not null default now(),
  constraint uq_presupuesto_cronograma unique (presupuesto_id, grupo)
);

alter table public.presupuesto_cronograma drop constraint if exists fk_presupuesto_cronograma_presupuesto;
alter table public.presupuesto_cronograma add constraint fk_presupuesto_cronograma_presupuesto
  foreign key (presupuesto_id, empresa) references public.presupuestos (id, empresa) on delete cascade;

do $$
begin
  if to_regclass('public.empresas') is not null then
    alter table public.presupuesto_cronograma drop constraint if exists fk_presupuesto_cronograma_empresa;
    alter table public.presupuesto_cronograma add constraint fk_presupuesto_cronograma_empresa
      foreign key (empresa) references public.empresas (nombre) on update cascade on delete restrict;
  end if;
end $$;

create index if not exists ix_presupuesto_cronograma_presupuesto on public.presupuesto_cronograma (presupuesto_id, empresa);

grant select, insert, update, delete on public.presupuesto_cronograma to anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Presupuesto aprobado = cronograma fijo
-- ---------------------------------------------------------------------
create or replace function public.fn_presupuesto_cronograma_bloqueo()
returns trigger language plpgsql as $$
declare v_estado varchar;
begin
  select estado into v_estado from public.presupuestos
   where id = coalesce(new.presupuesto_id, old.presupuesto_id);
  if v_estado in ('APROBADO', 'EN_EJECUCION', 'CERRADO') then
    raise exception 'PRESUPUESTO_BLOQUEADO: El cronograma de un presupuesto % no se modifica. Cree una copia para ajustarlo.', v_estado;
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists trg_presupuesto_cronograma_bloqueo on public.presupuesto_cronograma;
create trigger trg_presupuesto_cronograma_bloqueo
  before insert or update or delete on public.presupuesto_cronograma
  for each row execute function public.fn_presupuesto_cronograma_bloqueo();

-- La fecha de inicio tampoco cambia una vez aprobado
create or replace function public.fn_presupuestos_cronograma_inicio()
returns trigger language plpgsql as $$
begin
  if old.estado in ('APROBADO', 'EN_EJECUCION', 'CERRADO')
     and new.cronograma_inicio is distinct from old.cronograma_inicio then
    raise exception 'PRESUPUESTO_BLOQUEADO: El presupuesto está % y su cronograma ya no se modifica. Cree una copia para ajustarlo.', old.estado;
  end if;
  return new;
end $$;

drop trigger if exists trg_presupuestos_cronograma_inicio on public.presupuestos;
create trigger trg_presupuestos_cronograma_inicio
  before update on public.presupuestos
  for each row execute function public.fn_presupuestos_cronograma_inicio();

-- El borrado de un presupuesto (presupuesto_eliminar) elimina su cronograma
-- por la clave foránea "on delete cascade".

-- ---------------------------------------------------------------------
-- 4. La copia incluye el cronograma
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

  v_raiz := coalesce(v_origen.presupuesto_origen_id, v_origen.id);
  select coalesce(max(version), 1) + 1 into v_version
    from presupuestos
   where id = v_raiz or presupuesto_origen_id = v_raiz;

  insert into presupuestos (
    nombre, numero_tramite, fecha_presupuesto, area_construccion, porcentaje_indirecto,
    costo_directo, costo_indirecto, total, empresa, estado, presupuesto_origen_id, version,
    cronograma_inicio
  ) values (
    coalesce(nullif(trim(p_nombre), ''), regexp_replace(v_origen.nombre, '\s*\(v\d+\)$', '') || ' (v' || v_version || ')'),
    v_origen.numero_tramite, current_date, v_origen.area_construccion, v_origen.porcentaje_indirecto,
    v_origen.costo_directo, v_origen.costo_indirecto, v_origen.total, v_origen.empresa,
    'BORRADOR', v_raiz, v_version, v_origen.cronograma_inicio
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

  insert into presupuesto_cronograma (presupuesto_id, grupo, semana_inicio, duracion, empresa)
  select v_nuevo, grupo, semana_inicio, duracion, empresa
    from presupuesto_cronograma
   where presupuesto_id = p_id;

  return v_nuevo;
end;
$$;

grant execute on function public.presupuesto_copiar(bigint, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 5. Menú: "Cronograma valorado" dentro del submenú Presupuesto
-- ---------------------------------------------------------------------
insert into public.opciones (codigo, nombre, modulo, ruta, icono, orden) values
  ('PROC_PRES_CRONOGRAMA', 'Cronograma valorado', 'PROCESOS', '/presupuesto/cronograma', 'calendar_month', 42)
on conflict (codigo) do update
   set nombre = excluded.nombre, modulo = excluded.modulo, ruta = excluded.ruta,
       icono = excluded.icono, orden = excluded.orden;

-- Los roles que ya tienen "Elaboración" reciben también el cronograma
insert into public.rol_opciones (rol_id, opcion_id)
select ro.rol_id, o.id
  from public.rol_opciones ro
  join public.opciones op on op.id = ro.opcion_id and op.codigo = 'PROC_PRESUPUESTO'
  join public.opciones o  on o.codigo = 'PROC_PRES_CRONOGRAMA'
on conflict do nothing;

commit;

notify pgrst, 'reload schema';

-- Verificación
select codigo, nombre, ruta, orden from public.opciones where codigo like 'PROC_PRES%' order by orden, codigo;
