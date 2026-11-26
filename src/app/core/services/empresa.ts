/**
 * Empresa (multiempresa).
 *
 * Casi todas las tablas tienen la columna obligatoria `empresa`. Cada usuario
 * pertenece a una empresa (usuarios.empresa) y solo trabaja con los datos de ella.
 *
 * Al iniciar sesión se guarda la empresa del usuario en localStorage. A partir
 * de ahí, el cliente de Supabase (ver supabase.service.ts) la aplica sola a
 * TODAS las consultas de las tablas de esta lista:
 *   - Consultar / editar / eliminar  →  agrega el filtro  empresa = <empresa del usuario>
 *   - Insertar / upsert              →  agrega empresa a cada fila (si no la trae)
 * Así ningún formulario ni servicio tiene que acordarse de enviarla.
 *
 * Tablas SIN empresa (comunes a todo el sistema): roles, opciones, rol_opciones.
 */
export const TABLAS_CON_EMPRESA: ReadonlySet<string> = new Set([
  'usuarios',
  'auditoria',
  // Inventario
  'materiales',
  'mano_obra',
  'equipos',
  'historial_inventario',
  // Catálogo de rubros y APU
  'categorias',
  'subcategorias',
  'rubros',
  'apus_rubros',
  'apu_detalles',
  'hidraulico_rubros',
  'hidraulico_apus_rubros',
  'hidraulico_apu_detalles',
  'electrico_rubros',
  'electrico_apus_rubros',
  'electrico_apu_detalles',
  'acabados_rubros',
  'acabados_apus_rubros',
  'acabados_apu_detalles',
  // Presupuestos
  'presupuestos',
  'presupuesto_items',
  'presupuesto_consumo'
]);

const CLAVE = 'empresa';

/** Empresa del usuario conectado ('' si no hay sesión). */
export function empresaActual(): string {
  try {
    return (localStorage.getItem(CLAVE) || '').trim();
  } catch {
    return '';
  }
}

/** Guarda (o borra, con null / '') la empresa de la sesión. */
export function guardarEmpresa(empresa: string | null | undefined): void {
  try {
    const valor = (empresa || '').trim();
    if (valor) localStorage.setItem(CLAVE, valor);
    else localStorage.removeItem(CLAVE);
  } catch {
    /* sin storage */
  }
}

/**
 * Quita el filtro automático por empresa en UNA consulta.
 * Úsalo solo cuando de verdad haya que mirar todas las empresas, por ejemplo
 * para validar que un nombre de usuario no exista en ninguna (el login es global).
 *
 *   todasLasEmpresas(db.from('usuarios').select('id').ilike('usuario', x))
 *
 * Funciona porque la consulta ya lleva una condición sobre `empresa`
 * (empresa no es nula), y en ese caso el filtro automático no se agrega.
 */
export function todasLasEmpresas<T>(consulta: T): T {
  return (consulta as any).not('empresa', 'is', null) as T;
}
