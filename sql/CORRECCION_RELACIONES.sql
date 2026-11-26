-- =====================================================================
--  CORRECCIÓN DE RELACIONES ENTRE TABLAS · BDConstruccion
-- ---------------------------------------------------------------------
--  Cómo usarlo (Supabase → SQL Editor):
--    1. Ejecuta primero la PARTE 0 (solo consulta, no cambia nada) y revisa.
--    2. Ejecuta las partes 1 a 7 de una en una. Cada parte va dentro de
--       BEGIN/COMMIT: si algo falla, esa parte se deshace sola y no queda
--       nada a medias.
--    3. Al final ejecuta la PARTE 8 para verificar.
--  Todas las partes se pueden volver a ejecutar sin problema.
--  Recomendado: Database → Backups (o exportar) antes de empezar.
-- =====================================================================


-- =====================================================================
-- PARTE 0 · DIAGNÓSTICO (solo lectura)
-- =====================================================================

-- 0.1 Usuarios cuyo rol no existe en la tabla roles (se crearán en la parte 2)
select u.id, u.usuario, u.rol
  from public.usuarios u
 where coalesce(trim(u.rol), '') <> ''
   and not exists (select 1 from public.roles r where lower(r.codigo) = lower(trim(u.rol)));

-- 0.2 Detalles de APU con un tipo de insumo no reconocido (deberían ser 0 filas)
select 'hidraulico' as tabla, id, tipo_insumo from public.hidraulico_apu_detalles
 where tipo_insumo is not null and tipo_insumo not in ('EQUIPO','MANO_OBRA','MATERIAL','TRANSPORTE')
union all
select 'electrico', id, tipo_insumo from public.electrico_apu_detalles
 where tipo_insumo is not null and tipo_insumo not in ('EQUIPO','MANO_OBRA','MATERIAL','TRANSPORTE')
union all
select 'acabados', id, tipo_insumo from public.acabados_apu_detalles
 where tipo_insumo is not null and tipo_insumo not in ('EQUIPO','MANO_OBRA','MATERIAL','TRANSPORTE');

-- 0.3 Registros que quedaron con los valores por defecto erróneos ('50' / '100')
select 'usuarios' as tabla, count(*) filter (where nombre = '100' or usuario = '50' or rol = '50') as registros from public.usuarios
union all
select 'materiales', count(*) filter (where descripcion = '100' or unidad = '100' or categoria = '100') from public.materiales
union all
select 'equipos', count(*) filter (where descripcion = '100' or unidad = '20') from public.equipos
union all
select 'mano_obra', count(*) filter (where descripcion = '100' or unidad = '20') from public.mano_obra;


-- =====================================================================
-- PARTE 1 · Quitar valores por defecto erróneos
--   Las columnas tenían como DEFAULT el texto '50', '100' o '20'
--   (se confundió el largo del campo con su valor por defecto).
--   No modifica datos existentes, solo evita que se sigan creando.
-- =====================================================================
begin;

alter table public.usuarios
  alter column usuario  drop default,
  alter column password drop default,
  alter column nombre   drop default,
  alter column rol      drop default;

alter table public.materiales
  alter column descripcion drop default,
  alter column unidad      drop default,
  alter column categoria   drop default;

alter table public.equipos
  alter column descripcion drop default,
  alter column unidad      drop default;

alter table public.mano_obra
  alter column descripcion drop default,
  alter column unidad      drop default;

commit;


-- =====================================================================
-- PARTE 2 · usuarios.rol  →  roles.codigo
--   El sistema ya compara el rol en minúsculas, así que normalizarlo
--   no cambia ningún permiso. Un trigger mantiene el formato correcto
--   aunque desde la app se escriba con mayúsculas o espacios.
--   ON DELETE RESTRICT: no se podrá borrar un rol que tenga usuarios
--   (antes quedaban usuarios con un rol inexistente).
-- =====================================================================
begin;

-- 2.1 Crear los roles que usan los usuarios y aún no existen
insert into public.roles (codigo, nombre)
select distinct lower(trim(u.rol)), initcap(trim(u.rol))
  from public.usuarios u
 where coalesce(trim(u.rol), '') <> ''
   and not exists (select 1 from public.roles r where lower(r.codigo) = lower(trim(u.rol)))
on conflict (codigo) do nothing;

-- 2.2 Normalizar el rol de cada usuario al código exacto de la tabla roles
update public.usuarios u
   set rol = r.codigo
  from public.roles r
 where lower(r.codigo) = lower(trim(u.rol))
   and u.rol is distinct from r.codigo;

update public.usuarios set rol = null where trim(rol) = '';

-- 2.3 Trigger que normaliza el rol al guardar
create or replace function public.fn_usuarios_normalizar_rol()
returns trigger language plpgsql as $$
declare v_codigo varchar;
begin
  if coalesce(trim(new.rol), '') = '' then
    new.rol := null;
  else
    select r.codigo into v_codigo
      from public.roles r
     where lower(r.codigo) = lower(trim(new.rol))
     limit 1;
    new.rol := coalesce(v_codigo, lower(trim(new.rol)));
  end if;
  return new;
end $$;

drop trigger if exists trg_usuarios_normalizar_rol on public.usuarios;
create trigger trg_usuarios_normalizar_rol
  before insert or update of rol on public.usuarios
  for each row execute function public.fn_usuarios_normalizar_rol();

-- 2.4 Llave foránea
alter table public.usuarios drop constraint if exists fk_usuarios_rol;
alter table public.usuarios
  add constraint fk_usuarios_rol foreign key (rol)
  references public.roles (codigo)
  on update cascade on delete restrict;

create index if not exists idx_usuarios_rol on public.usuarios (rol);

commit;


-- =====================================================================
-- PARTE 3 · Validar tipo_insumo en los detalles de hidráulico,
--           eléctrico y acabados (igual que ya tiene apu_detalles)
--   Si hubiera filas antiguas con otro valor, la restricción se crea
--   como NOT VALID: protege los registros nuevos sin tocar los viejos.
-- =====================================================================
begin;

do $$
declare
  t text;
  malas int;
begin
  foreach t in array array['hidraulico_apu_detalles','electrico_apu_detalles','acabados_apu_detalles'] loop
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_tipo_insumo_check');

    execute format($q$select count(*) from public.%I
                      where tipo_insumo is not null
                        and tipo_insumo not in ('EQUIPO','MANO_OBRA','MATERIAL','TRANSPORTE')$q$, t)
      into malas;

    execute format($q$alter table public.%I add constraint %I
                      check (tipo_insumo in ('EQUIPO','MANO_OBRA','MATERIAL','TRANSPORTE')) %s$q$,
                   t, t || '_tipo_insumo_check', case when malas > 0 then 'not valid' else '' end);

    if malas > 0 then
      raise notice '%: % fila(s) antiguas con tipo_insumo no válido (restricción NOT VALID).', t, malas;
    end if;
  end loop;
end $$;

commit;


-- =====================================================================
-- PARTE 4 · apus_rubros: agregar rubro_id como en las otras 3 tablas
--   Se conserva la relación actual por código (la app la sigue usando)
--   y se añade la relación por id. Un trigger llena rubro_id solo,
--   así que la app no necesita cambios.
-- =====================================================================
begin;

alter table public.apus_rubros add column if not exists rubro_id bigint;

update public.apus_rubros a
   set rubro_id = r.id
  from public.rubros r
 where r.codigo  = a.rubro_codigo
   and r.empresa = a.empresa
   and a.rubro_id is distinct from r.id;

create or replace function public.fn_apus_rubros_rubro_id()
returns trigger language plpgsql as $$
begin
  select r.id into new.rubro_id
    from public.rubros r
   where r.codigo = new.rubro_codigo and r.empresa = new.empresa
   limit 1;
  return new;
end $$;

drop trigger if exists trg_apus_rubros_rubro_id on public.apus_rubros;
create trigger trg_apus_rubros_rubro_id
  before insert or update of rubro_codigo, empresa on public.apus_rubros
  for each row execute function public.fn_apus_rubros_rubro_id();

alter table public.apus_rubros drop constraint if exists fk_apus_rubros_rubro_id_empresa;
alter table public.apus_rubros
  add constraint fk_apus_rubros_rubro_id_empresa foreign key (rubro_id, empresa)
  references public.rubros (id, empresa);

create index if not exists idx_apus_rubros_rubro_id on public.apus_rubros (rubro_id, empresa);

commit;


-- =====================================================================
-- PARTE 5 · Borrado en cascada de los detalles de un presupuesto
--   Al eliminar un presupuesto se eliminan sus ítems y su consumo de
--   materiales. Si la app ya los borraba antes, sigue funcionando igual.
-- =====================================================================
begin;

alter table public.presupuesto_items drop constraint if exists fk_presupuesto_items_empresa;
alter table public.presupuesto_items
  add constraint fk_presupuesto_items_empresa foreign key (presupuesto_id, empresa)
  references public.presupuestos (id, empresa) on delete cascade;

alter table public.presupuesto_consumo drop constraint if exists fk_consumo_presupuesto_empresa;
alter table public.presupuesto_consumo
  add constraint fk_consumo_presupuesto_empresa foreign key (presupuesto_id, empresa)
  references public.presupuestos (id, empresa) on delete cascade;

-- Índices en las llaves foráneas (más rápido al consultar y borrar)
create index if not exists idx_presupuesto_items_presupuesto   on public.presupuesto_items   (presupuesto_id, empresa);
create index if not exists idx_presupuesto_consumo_presupuesto on public.presupuesto_consumo (presupuesto_id, empresa);
create index if not exists idx_presupuesto_consumo_material    on public.presupuesto_consumo (material_id, empresa);
create index if not exists idx_apu_detalles_apu                on public.apu_detalles            (apu_id, empresa);
create index if not exists idx_hidraulico_apu_detalles_apu     on public.hidraulico_apu_detalles (apu_id, empresa);
create index if not exists idx_electrico_apu_detalles_apu      on public.electrico_apu_detalles  (apu_id, empresa);
create index if not exists idx_acabados_apu_detalles_apu       on public.acabados_apu_detalles   (apu_id, empresa);

commit;


-- =====================================================================
-- PARTE 6 · id de materiales, equipos y mano_obra: smallint → bigint
--   smallint llega como máximo a 32.767 registros y no coincide con
--   presupuesto_consumo.material_id (bigint). La app no cambia: el id
--   se sigue recibiendo como número. Puede tardar unos segundos.
-- =====================================================================
begin;

alter table public.materiales alter column id type bigint;
alter table public.equipos    alter column id type bigint;
alter table public.mano_obra  alter column id type bigint;

commit;


-- =====================================================================
-- PARTE 7 · Sacar la tabla de respaldo del esquema público
--   materiales_20_09_2026 no tiene llave primaria ni empresa y la app
--   no la usa. Se MUEVE al esquema "respaldo" (no se borra).
-- =====================================================================
begin;

create schema if not exists respaldo;

do $$
begin
  if to_regclass('public.materiales_20_09_2026') is not null then
    alter table public.materiales_20_09_2026 set schema respaldo;
  end if;
end $$;

commit;


-- =====================================================================
-- PARTE 8 · VERIFICACIÓN: todas las llaves foráneas, una fila por llave
-- =====================================================================
select c.conrelid::regclass  as tabla,
       c.conname             as relacion,
       (select string_agg(a.attname, ', ' order by k.ord)
          from unnest(c.conkey) with ordinality k(n, ord)
          join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n)  as columnas,
       c.confrelid::regclass as tabla_referenciada,
       (select string_agg(a.attname, ', ' order by k.ord)
          from unnest(c.confkey) with ordinality k(n, ord)
          join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n) as columnas_referenciadas,
       case c.confdeltype when 'c' then 'CASCADE' when 'n' then 'SET NULL'
            when 'r' then 'RESTRICT' else 'NO ACTION' end as al_borrar,
       c.convalidated as validada
  from pg_constraint c
  join pg_namespace n on n.oid = c.connamespace
 where c.contype = 'f' and n.nspname = 'public'
 order by 1, 2;


-- =====================================================================
-- REVERSIÓN (solo si necesitas deshacer algo)
-- =====================================================================
-- Parte 2:
--   alter table public.usuarios drop constraint if exists fk_usuarios_rol;
--   drop trigger if exists trg_usuarios_normalizar_rol on public.usuarios;
-- Parte 3:
--   alter table public.hidraulico_apu_detalles drop constraint if exists hidraulico_apu_detalles_tipo_insumo_check;
--   alter table public.electrico_apu_detalles  drop constraint if exists electrico_apu_detalles_tipo_insumo_check;
--   alter table public.acabados_apu_detalles   drop constraint if exists acabados_apu_detalles_tipo_insumo_check;
-- Parte 4:
--   drop trigger if exists trg_apus_rubros_rubro_id on public.apus_rubros;
--   alter table public.apus_rubros drop constraint if exists fk_apus_rubros_rubro_id_empresa;
--   alter table public.apus_rubros drop column if exists rubro_id;
-- Parte 5 (volver a NO ACTION):
--   alter table public.presupuesto_items drop constraint fk_presupuesto_items_empresa;
--   alter table public.presupuesto_items add constraint fk_presupuesto_items_empresa
--     foreign key (presupuesto_id, empresa) references public.presupuestos (id, empresa);
--   (igual para presupuesto_consumo / fk_consumo_presupuesto_empresa)
-- Parte 7:
--   alter table respaldo.materiales_20_09_2026 set schema public;
