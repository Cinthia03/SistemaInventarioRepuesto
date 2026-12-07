-- =====================================================================
--  AJUSTE FINAL DE RELACIONES · BDConstruccion (Sistema J KASG S.A.)
-- ---------------------------------------------------------------------
--  Qué hace (sin borrar datos):
--   1. Crea la tabla maestra EMPRESAS y enlaza a ella la columna
--      "empresa" de todas las tablas (multiempresa con integridad real).
--   2. Rehace las llaves foráneas compuestas (id, empresa) con la regla
--      de borrado correcta para cada caso (CASCADE o RESTRICT).
--   3. Quita la columna apu_id de los detalles de APU (quedó huérfana
--      al eliminar las tablas *_apus_rubros; la app no la usa).
--   4. Agrega claves únicas de negocio (códigos por empresa, usuario
--      único) solo si los datos actuales lo permiten.
--   5. Crea índices para las llaves foráneas.
--
--  Supabase → SQL Editor → pegar todo → Run.  Todo va en una transacción:
--  si algo falla no queda nada a medias. Se puede volver a ejecutar.
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. EMPRESAS (tabla maestra)
-- ---------------------------------------------------------------------
create table if not exists public.empresas (
  nombre     varchar primary key,            -- el mismo texto que ya guardan las tablas
  ruc        varchar,
  direccion  text,
  telefono   varchar,
  activo     boolean not null default true,
  creado_en  timestamptz not null default now()
);
grant select, insert, update, delete on public.empresas to anon, authenticated;

-- Registrar todas las empresas que ya existen en los datos
do $$
declare t text;
begin
  foreach t in array array[
    'usuarios','auditoria','materiales','mano_obra','equipos','historial_inventario',
    'categorias','subcategorias','rubros','apu_detalles',
    'hidraulico_rubros','hidraulico_apu_detalles','electrico_rubros','electrico_apu_detalles',
    'acabados_rubros','acabados_apu_detalles','presupuestos','presupuesto_items','presupuesto_consumo']
  loop
    if to_regclass('public.' || t) is not null then
      execute format(
        'insert into public.empresas (nombre)
         select distinct empresa from public.%I where empresa is not null
         on conflict (nombre) do nothing', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 2. Unicidad (id, empresa) que exigen las llaves compuestas
-- ---------------------------------------------------------------------
create unique index if not exists uq_categorias_id_empresa        on public.categorias (id, empresa);
create unique index if not exists uq_subcategorias_id_empresa     on public.subcategorias (id, empresa);
create unique index if not exists uq_rubros_id_empresa            on public.rubros (id, empresa);
create unique index if not exists uq_hidraulico_rubros_id_empresa on public.hidraulico_rubros (id, empresa);
create unique index if not exists uq_electrico_rubros_id_empresa  on public.electrico_rubros (id, empresa);
create unique index if not exists uq_acabados_rubros_id_empresa   on public.acabados_rubros (id, empresa);
create unique index if not exists uq_presupuestos_id_empresa      on public.presupuestos (id, empresa);
create unique index if not exists uq_materiales_id_empresa        on public.materiales (id, empresa);

-- ---------------------------------------------------------------------
-- 3. Llaves foráneas (se quitan las anteriores y se crean limpias)
--    formato: tabla | nombre | columnas | tabla referida | columnas referidas | acción
-- ---------------------------------------------------------------------
do $$
declare
  spec  text[];
  r     record;
  specs text[][] := array[
    -- catálogo de rubros
    ['subcategorias','fk_subcategorias_categoria','categoria_id, empresa','categorias','id, empresa','on delete restrict'],
    ['rubros','fk_rubros_subcategoria','subcategoria_id, empresa','subcategorias','id, empresa','on delete restrict'],
    ['hidraulico_rubros','fk_hidraulico_rubros_subcategoria','subcategoria_id, empresa','subcategorias','id, empresa','on delete restrict'],
    ['electrico_rubros','fk_electrico_rubros_subcategoria','subcategoria_id, empresa','subcategorias','id, empresa','on delete restrict'],
    ['acabados_rubros','fk_acabados_rubros_subcategoria','subcategoria_id, empresa','subcategorias','id, empresa','on delete restrict'],
    -- detalle del APU: al eliminar un rubro se eliminan sus insumos
    ['apu_detalles','fk_apu_detalles_rubro','rubro_id, empresa','rubros','id, empresa','on delete cascade'],
    ['hidraulico_apu_detalles','fk_hidraulico_apu_detalles_rubro','rubro_id, empresa','hidraulico_rubros','id, empresa','on delete cascade'],
    ['electrico_apu_detalles','fk_electrico_apu_detalles_rubro','rubro_id, empresa','electrico_rubros','id, empresa','on delete cascade'],
    ['acabados_apu_detalles','fk_acabados_apu_detalles_rubro','rubro_id, empresa','acabados_rubros','id, empresa','on delete cascade'],
    -- presupuestos: sus ítems y consumo se eliminan con el presupuesto
    ['presupuesto_items','fk_presupuesto_items_presupuesto','presupuesto_id, empresa','presupuestos','id, empresa','on delete cascade'],
    ['presupuesto_consumo','fk_presupuesto_consumo_presupuesto','presupuesto_id, empresa','presupuestos','id, empresa','on delete cascade'],
    ['presupuesto_consumo','fk_presupuesto_consumo_material','material_id, empresa','materiales','id, empresa','on delete restrict'],
    -- seguridad
    ['usuarios','fk_usuarios_rol','rol','roles','codigo','on update cascade on delete restrict'],
    ['rol_opciones','fk_rol_opciones_rol','rol_id','roles','id','on delete cascade'],
    ['rol_opciones','fk_rol_opciones_opcion','opcion_id','opciones','id','on delete cascade']
  ];
begin
  foreach spec slice 1 in array specs loop
    -- quitar cualquier FK previa de esa tabla hacia la misma tabla referida
    for r in
      select c.conname from pg_constraint c
       where c.contype = 'f'
         and c.conrelid  = ('public.' || spec[1])::regclass
         and c.confrelid = ('public.' || spec[4])::regclass
    loop
      execute format('alter table public.%I drop constraint %I', spec[1], r.conname);
    end loop;
    execute format('alter table public.%I add constraint %I foreign key (%s) references public.%I (%s) %s',
                   spec[1], spec[2], spec[3], spec[4], spec[5], spec[6]);
  end loop;
end $$;

-- empresa → empresas(nombre) en todas las tablas multiempresa
do $$
declare t text; r record;
begin
  foreach t in array array[
    'usuarios','auditoria','materiales','mano_obra','equipos','historial_inventario',
    'categorias','subcategorias','rubros','apu_detalles',
    'hidraulico_rubros','hidraulico_apu_detalles','electrico_rubros','electrico_apu_detalles',
    'acabados_rubros','acabados_apu_detalles','presupuestos','presupuesto_items','presupuesto_consumo']
  loop
    for r in select conname from pg_constraint
              where contype = 'f' and conrelid = ('public.' || t)::regclass
                and confrelid = 'public.empresas'::regclass
    loop
      execute format('alter table public.%I drop constraint %I', t, r.conname);
    end loop;
    execute format('alter table public.%I add constraint %I foreign key (empresa)
                    references public.empresas (nombre) on update cascade on delete restrict',
                   t, 'fk_' || t || '_empresa');
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 4. Columna huérfana apu_id (sus tablas *_apus_rubros ya no existen)
-- ---------------------------------------------------------------------
alter table public.apu_detalles            drop column if exists apu_id;
alter table public.hidraulico_apu_detalles drop column if exists apu_id;
alter table public.electrico_apu_detalles  drop column if exists apu_id;
alter table public.acabados_apu_detalles   drop column if exists apu_id;

-- ---------------------------------------------------------------------
-- 5. Claves únicas de negocio (solo si no hay datos repetidos)
-- ---------------------------------------------------------------------
do $$
declare
  u text[];
  hay int;
  unicos text[][] := array[
    -- índice                          tabla                 columnas/expresión          condición de duplicado
    ['uq_usuarios_usuario',            'usuarios',           'lower(usuario)',           'lower(usuario)'],
    ['uq_materiales_codigo_empresa',   'materiales',         'codigo, empresa',          'codigo, empresa'],
    ['uq_equipos_codigo_empresa',      'equipos',            'codigo, empresa',          'codigo, empresa'],
    ['uq_mano_obra_codigo_empresa',    'mano_obra',          'codigo, empresa',          'codigo, empresa'],
    ['uq_categorias_nombre_empresa',   'categorias',         'nombre, empresa',          'nombre, empresa'],
    ['uq_rubros_codigo_empresa',       'rubros',             'codigo, empresa',          'codigo, empresa'],
    ['uq_hidraulico_rubros_codigo',    'hidraulico_rubros',  'codigo, empresa',          'codigo, empresa'],
    ['uq_electrico_rubros_codigo',     'electrico_rubros',   'codigo, empresa',          'codigo, empresa'],
    ['uq_acabados_rubros_codigo',      'acabados_rubros',    'codigo, empresa',          'codigo, empresa']
  ];
begin
  foreach u slice 1 in array unicos loop
    execute format('select count(*) from (select 1 from public.%I where %s is not null group by %s having count(*) > 1) x',
                   u[2], split_part(u[4], ',', 1), u[4]) into hay;
    if hay = 0 then
      execute format('create unique index if not exists %I on public.%I (%s)', u[1], u[2], u[3]);
    else
      raise notice 'No se creó %: % valor(es) repetido(s) en %', u[1], hay, u[2];
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 6. Índices para las llaves foráneas (consultas y borrados más rápidos)
-- ---------------------------------------------------------------------
create index if not exists ix_subcategorias_categoria        on public.subcategorias (categoria_id, empresa);
create index if not exists ix_rubros_subcategoria            on public.rubros (subcategoria_id, empresa);
create index if not exists ix_hidraulico_rubros_subcategoria on public.hidraulico_rubros (subcategoria_id, empresa);
create index if not exists ix_electrico_rubros_subcategoria  on public.electrico_rubros (subcategoria_id, empresa);
create index if not exists ix_acabados_rubros_subcategoria   on public.acabados_rubros (subcategoria_id, empresa);
create index if not exists ix_apu_detalles_rubro             on public.apu_detalles (rubro_id, empresa);
create index if not exists ix_hidraulico_apu_detalles_rubro  on public.hidraulico_apu_detalles (rubro_id, empresa);
create index if not exists ix_electrico_apu_detalles_rubro   on public.electrico_apu_detalles (rubro_id, empresa);
create index if not exists ix_acabados_apu_detalles_rubro    on public.acabados_apu_detalles (rubro_id, empresa);
create index if not exists ix_presupuesto_items_presupuesto  on public.presupuesto_items (presupuesto_id, empresa);
create index if not exists ix_presupuesto_consumo_presup     on public.presupuesto_consumo (presupuesto_id, empresa);
create index if not exists ix_presupuesto_consumo_material   on public.presupuesto_consumo (material_id, empresa);
create index if not exists ix_usuarios_rol                   on public.usuarios (rol);
create index if not exists ix_rol_opciones_opcion            on public.rol_opciones (opcion_id);
create index if not exists ix_historial_empresa_item         on public.historial_inventario (empresa, tipo, codigo, fecha);
create index if not exists ix_auditoria_empresa_fecha        on public.auditoria (empresa, fecha desc);

commit;

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN (solo lectura): una fila por cada relación
-- =====================================================================
select c.conrelid::regclass  as tabla,
       c.conname             as relacion,
       (select string_agg(a.attname, ', ' order by k.ord)
          from unnest(c.conkey) with ordinality k(n, ord)
          join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n)  as columnas,
       c.confrelid::regclass as referencia,
       case c.confdeltype when 'c' then 'CASCADE' when 'r' then 'RESTRICT'
            when 'n' then 'SET NULL' else 'NO ACTION' end as al_borrar
  from pg_constraint c
  join pg_namespace n on n.oid = c.connamespace
 where c.contype = 'f' and n.nspname = 'public'
 order by 4, 1;
