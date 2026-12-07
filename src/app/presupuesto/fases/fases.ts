/**
 * Ciclo de gestión del presupuesto de obra:
 *
 *   1. ELABORACIÓN  → se arma con rubros, APU y cantidades           (BORRADOR)
 *   2. APROBACIÓN   → se revisa y se aprueba o rechaza               (APROBADO / RECHAZADO)
 *   3. CONTROL      → partes de avance: avance físico, costo real     (EN_EJECUCION)
 *   4. CIERRE       → recepción de obra y liquidación económica      (CERRADO)
 */
export type EstadoPresupuesto = 'BORRADOR' | 'RECHAZADO' | 'APROBADO' | 'EN_EJECUCION' | 'CERRADO';

export interface InfoEstado {
  etiqueta: string;
  chip: string;        // clase del chip (pagina-admin.css)
  icono: string;
  descripcion: string;
}

export const ESTADOS: Record<EstadoPresupuesto, InfoEstado> = {
  BORRADOR:     { etiqueta: 'En elaboración', chip: 'chip--info',    icono: 'edit_note',            descripcion: 'Pendiente de aprobación' },
  RECHAZADO:    { etiqueta: 'Rechazado',      chip: 'chip--peligro', icono: 'block',                descripcion: 'Debe corregirse en Elaboración' },
  APROBADO:     { etiqueta: 'Aprobado',       chip: 'chip--ok',      icono: 'task_alt',             descripcion: 'Listo para iniciar la obra' },
  EN_EJECUCION: { etiqueta: 'En ejecución',   chip: 'chip--acento',  icono: 'construction',         descripcion: 'Obra con avances registrados' },
  CERRADO:      { etiqueta: 'Cerrado',        chip: 'chip--alerta',  icono: 'assignment_turned_in', descripcion: 'Obra recibida y liquidada' }
};

export function infoEstado(estado: string | null | undefined): InfoEstado {
  return ESTADOS[(estado || 'BORRADOR') as EstadoPresupuesto] ?? ESTADOS.BORRADOR;
}

/** Pasos que se muestran en la barra de fases de cada pantalla. */
export const PASOS_FASES = [
  { codigo: 'PROC_PRESUPUESTO',     nombre: 'Elaboración', ruta: '/presupuesto',            icono: 'edit_note' },
  { codigo: 'PROC_PRES_APROBACION', nombre: 'Aprobación',  ruta: '/presupuesto/aprobacion', icono: 'task_alt' },
  { codigo: 'PROC_PRES_CONTROL',    nombre: 'Control',     ruta: '/presupuesto/control',    icono: 'monitoring' },
  { codigo: 'PROC_PRES_CIERRE',     nombre: 'Cierre',      ruta: '/presupuesto/cierre',     icono: 'assignment_turned_in' }
];

export interface PresupuestoFase {
  id: number;
  nombre: string;
  numero_tramite: string | null;
  fecha_presupuesto: string | null;
  area_construccion: number | null;
  porcentaje_indirecto: number;
  costo_directo: number;
  costo_indirecto: number;
  total: number;
  creado_en: string;
  estado: EstadoPresupuesto;
  aprobado_por: string | null;
  fecha_aprobacion: string | null;
  observacion_aprobacion: string | null;
  fecha_inicio_ejecucion: string | null;
  fecha_cierre: string | null;
  cerrado_por: string | null;
  observacion_cierre: string | null;
  fecha_recepcion: string | null;
  obra_conforme: boolean | null;
  observaciones_resueltas: boolean | null;
  acta_recepcion: boolean | null;
  planos_as_built: boolean | null;
  costo_real_total: number | null;
  /** Copias: presupuesto original del que proviene y número de versión. */
  presupuesto_origen_id: number | null;
  version: number | null;
  /** Fecha de inicio de obra del cronograma valorado. */
  cronograma_inicio?: string | null;
}

export interface ItemFase {
  id: number;
  presupuesto_id: number;
  categoria_nombre: string;
  subcategoria_nombre: string | null;
  rubro_codigo: string;
  rubro_descripcion: string;
  unidad_medida: string | null;
  costo_unitario: number;
  cantidad: number;
  total: number;
}

export interface AvanceFase {
  id: number;
  presupuesto_id: number;
  item_id: number;
  fecha: string;
  cantidad: number;
  costo_real: number;
  observacion: string | null;
  usuario: string | null;
  creado_en: string;
}

/** Resumen de ejecución por rubro (Control y Cierre). */
export interface EjecucionItem {
  item: ItemFase;
  cantidadEjecutada: number;
  costoReal: number;
  /** Valor presupuestado de lo ejecutado (valor ganado) = cantidad ejecutada × costo unitario. */
  valorGanado: number;
  /** % de avance físico del rubro (0–100, puede pasar de 100 si hay adicionales). */
  avance: number;
  /** costo real − valor ganado (positivo = sobrecosto). */
  desviacion: number;
}

export interface ResumenEjecucion {
  filas: EjecucionItem[];
  presupuestado: number;     // costo directo presupuestado (suma de rubros)
  valorGanado: number;
  costoReal: number;
  avanceFisico: number;      // % ponderado por valor
  avanceFinanciero: number;  // costo real / presupuestado
  desviacion: number;        // costo real − valor ganado
  desviacionPct: number;     // desviación / valor ganado
  rubrosIniciados: number;
  rubrosCompletos: number;
}

export function resumirEjecucion(items: ItemFase[], avances: AvanceFase[]): ResumenEjecucion {
  const porItem = new Map<number, { cantidad: number; costo: number }>();
  for (const a of avances) {
    const x = porItem.get(a.item_id) ?? { cantidad: 0, costo: 0 };
    x.cantidad += Number(a.cantidad) || 0;
    x.costo += Number(a.costo_real) || 0;
    porItem.set(a.item_id, x);
  }
  const filas: EjecucionItem[] = items.map(item => {
    const x = porItem.get(item.id) ?? { cantidad: 0, costo: 0 };
    const cant = Number(item.cantidad) || 0;
    const valorGanado = x.cantidad * (Number(item.costo_unitario) || 0);
    return {
      item,
      cantidadEjecutada: x.cantidad,
      costoReal: x.costo,
      valorGanado,
      avance: cant > 0 ? (x.cantidad / cant) * 100 : 0,
      desviacion: x.costo - valorGanado
    };
  });
  const presupuestado = items.reduce((s, i) => s + (Number(i.total) || 0), 0);
  const valorGanado = filas.reduce((s, f) => s + Math.min(f.valorGanado, Number(f.item.total) || 0), 0);
  const costoReal = filas.reduce((s, f) => s + f.costoReal, 0);
  const desviacion = costoReal - filas.reduce((s, f) => s + f.valorGanado, 0);
  const ganadoTotal = filas.reduce((s, f) => s + f.valorGanado, 0);
  return {
    filas,
    presupuestado,
    valorGanado,
    costoReal,
    avanceFisico: presupuestado > 0 ? (valorGanado / presupuestado) * 100 : 0,
    avanceFinanciero: presupuestado > 0 ? (costoReal / presupuestado) * 100 : 0,
    desviacion,
    desviacionPct: ganadoTotal > 0 ? (desviacion / ganadoTotal) * 100 : 0,
    rubrosIniciados: filas.filter(f => f.cantidadEjecutada > 0).length,
    rubrosCompletos: filas.filter(f => f.avance >= 100).length
  };
}

/** 'YYYY-MM-DD' de hoy en hora local (Ecuador). */
export function hoyISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
