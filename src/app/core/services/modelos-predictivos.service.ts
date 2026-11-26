import { Injectable } from '@angular/core';
import { from } from 'rxjs';
import { SupabaseService } from './supabase.service';

// ============================================================
//  MODELOS PREDICTIVOS DE INVENTARIO
// ------------------------------------------------------------
//  1) Persiste "fotografías" (stock + precio) de cada ítem en la tabla
//     historial_inventario (sql/HISTORIAL_INVENTARIO_MODELOS_PREDICTIVOS.sql).
//     Cada fotografía es un punto más para el modelo.
//
//  2) Con esas fotografías calcula, por ítem, una regresión lineal simple
//     (mínimos cuadrados) para estimar:
//       - el consumo diario y el stock esperado al horizonte elegido,
//       - los días y la fecha en que el stock llegaría a 0,
//       - el punto de reorden y la cantidad sugerida de compra,
//       - la tendencia del precio al horizonte,
//       - la confianza del modelo (R² y cantidad de puntos).
//
//  El estado ACTUAL del catálogo se usa como punto de "hoy" si todavía no
//  se registró la fotografía del día, así la proyección siempre parte del
//  stock y precio vigentes.
//
//  Es un modelo estadístico simple e interpretable: con pocos datos lo
//  indica (confianza baja / sin datos) en vez de inventar una predicción.
// ============================================================

export type TipoInventario = 'materiales' | 'mano_obra' | 'equipos';

export type NivelRiesgo = 'critico' | 'alto' | 'medio' | 'bajo' | 'sin-datos';

export type NivelConfianza = 'alta' | 'media' | 'baja' | 'sin-datos';

export interface PuntoHistorico {
  fecha: string;            // 'YYYY-MM-DD'
  stock: number | null;     // null para ítems que no manejan stock (mano_obra)
  precio: number;
}

export interface ItemInventario {
  codigo: string;
  descripcion: string;
  categoria?: string;
  unidad?: string;
  stock?: number | null;
  precio: number;
}

export interface OpcionesModelo {
  /** Días hacia adelante que se proyectan (30, 60, 90…). */
  horizonte: number;
  /** Días que tarda el proveedor en entregar una compra. */
  tiempoEntrega: number;
  /** Días de consumo que se guardan como stock de seguridad. */
  diasSeguridad: number;
  /** Stock bajo el cual se considera "bajo" cuando no hay tendencia. */
  stockMinimo: number;
}

export const OPCIONES_MODELO_DEFECTO: OpcionesModelo = {
  horizonte: 30,
  tiempoEntrega: 7,
  diasSeguridad: 7,
  stockMinimo: 10,
};

interface RegresionLineal {
  pendiente: number;
  interseccion: number;
  puntos: number;
  r2: number;
}

export interface PrediccionItem {
  tipo: TipoInventario;
  codigo: string;
  descripcion: string;
  categoria?: string;
  unidad?: string;

  stockActual: number | null;
  precioActual: number;

  /** Fotografías usadas (incluye la de hoy si se tomó del catálogo). */
  puntosHistoricos: number;
  /** Días entre la primera y la última fotografía. */
  diasObservados: number;

  /** Unidades que se consumen por día (positivo = baja el stock). */
  consumoDiario: number | null;
  stockProyectado: number | null;
  diasHastaAgotamiento: number | null;
  fechaAgotamiento: string | null;
  /** Stock al que conviene volver a comprar. */
  puntoReorden: number | null;
  /** Cantidad a comprar para cubrir entrega + seguridad + horizonte. */
  cantidadSugerida: number | null;

  tendenciaPrecioPorcentaje: number | null;
  precioProyectado: number;

  r2Stock: number | null;
  r2Precio: number | null;
  confianza: NivelConfianza;
  riesgo: NivelRiesgo;
  /** Explicación corta del resultado, para mostrar en pantalla. */
  observacion: string;

  /** Compatibilidad con versiones anteriores (proyección a 30 días). */
  stockProyectado30: number | null;
  precioProyectado30: number;
}

/** Serie lista para graficar un ítem: historial + recta del modelo. */
export interface SerieItem {
  puntos: { fecha: string; x: number; stock: number | null; precio: number; esHoy: boolean }[];
  regStock: RegresionLineal | null;
  regPrecio: RegresionLineal | null;
  origen: string;
  ultimoX: number;
}

const UN_DIA_MS = 1000 * 60 * 60 * 24;
const TAMANO_LOTE = 1000;   // Supabase devuelve como máximo 1000 filas por consulta

/** Fecha local 'YYYY-MM-DD' (toISOString usa UTC y en Ecuador adelanta el día después de las 19:00). */
export function fechaLocalISO(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const aFechaMs = (fecha: string) => {
  const [a, m, d] = fecha.slice(0, 10).split('-').map(Number);
  return new Date(a, m - 1, d).getTime();
};

@Injectable({
  providedIn: 'root'
})
export class ModelosPredictivosService {

  /** Mínimo de fotografías en fechas distintas para calcular una tendencia. */
  static readonly PUNTOS_MINIMOS_PARA_TENDENCIA = 2;

  constructor(
    private supabaseService: SupabaseService
  ) {}

  // ============================================================
  //  LECTURA (sin el límite de 1000 filas de Supabase)
  // ============================================================

  /** Lee todas las filas de una consulta, en lotes de 1000. */
  private async leerTodo<T>(consulta: (desde: number, hasta: number) => PromiseLike<{ data: T[] | null; error: any }>) {
    const filas: T[] = [];
    for (let desde = 0; ; desde += TAMANO_LOTE) {
      const { data, error } = await consulta(desde, desde + TAMANO_LOTE - 1);
      if (error) return { data: null as T[] | null, error };
      filas.push(...(data ?? []));
      if (!data || data.length < TAMANO_LOTE) break;
    }
    return { data: filas, error: null };
  }

  /** Ítems actuales de un catálogo. */
  async listarCatalogo(tipo: TipoInventario) {
    return this.leerTodo<any>((d, h) =>
      this.supabaseService.supabase.from(tipo).select('*').order('codigo').range(d, h));
  }

  /** Historial completo (todos los ítems) de un catálogo, ordenado por fecha. */
  async leerHistorial(tipo: TipoInventario) {
    return this.leerTodo<{ codigo: string; fecha: string; stock: number | null; precio: number }>((d, h) =>
      this.supabaseService.supabase
        .from('historial_inventario')
        .select('codigo,fecha,stock,precio')
        .eq('tipo', tipo)
        .order('fecha', { ascending: true })
        .order('codigo', { ascending: true })
        .range(d, h));
  }

  /** Versión Observable de leerHistorial (la usa el asistente de presupuestos). */
  obtenerHistorialCompleto(tipo: TipoInventario) {
    return from(this.leerHistorial(tipo));
  }

  // ============================================================
  //  PERSISTENCIA DEL HISTORIAL
  // ============================================================

  /**
   * Guarda una fotografía de hoy (stock y precio) de cada ítem del catálogo.
   * Si ya existe la de hoy para un ítem, la reemplaza (upsert).
   */
  registrarSnapshot(tipo: TipoInventario) {
    return from(this.registrarSnapshotAsync(tipo));
  }

  private async registrarSnapshotAsync(tipo: TipoInventario) {
    const { data, error } = await this.listarCatalogo(tipo);
    if (error) return { data: null, error, total: 0 };

    const items = (data ?? []).filter((i: any) => i.codigo);
    if (items.length === 0) return { data: [], error: null, total: 0 };

    const hoy = fechaLocalISO();
    const filas = items.map((item: any) => ({
      tipo,
      codigo: item.codigo,
      descripcion: item.descripcion ?? '',
      categoria: item.categoria ?? null,
      stock: tipo === 'mano_obra' ? null : (item.stock ?? null),
      precio: Number(item.precio ?? 0),
      fecha: hoy
    }));

    // En lotes, para no exceder el tamaño de una petición
    for (let i = 0; i < filas.length; i += 500) {
      const { error: e } = await this.supabaseService.supabase
        .from('historial_inventario')
        .upsert(filas.slice(i, i + 500), { onConflict: 'tipo,codigo,fecha,empresa' });
      if (e) return { data: null, error: e, total: 0 };
    }
    return { data: filas, error: null, total: filas.length };
  }

  /**
   * Completa el historial con un dato de una fecha pasada (por ejemplo, de
   * una factura o un kardex antiguo) para que el modelo tenga más puntos.
   */
  registrarPuntoManual(
    tipo: TipoInventario,
    item: { codigo: string; descripcion: string; categoria?: string | null },
    fecha: string,
    stock: number | null,
    precio: number
  ) {
    return from(
      this.supabaseService.supabase
        .from('historial_inventario')
        .upsert(
          [{ tipo, codigo: item.codigo, descripcion: item.descripcion, categoria: item.categoria ?? null, stock, precio, fecha }],
          { onConflict: 'tipo,codigo,fecha,empresa' }
        )
    );
  }

  /** Elimina un punto del historial (para corregir datos mal ingresados). */
  eliminarPunto(tipo: TipoInventario, codigo: string, fecha: string) {
    return from(
      this.supabaseService.supabase
        .from('historial_inventario')
        .delete()
        .eq('tipo', tipo)
        .eq('codigo', codigo)
        .eq('fecha', fecha)
    );
  }

  // ============================================================
  //  MODELO: REGRESIÓN LINEAL SIMPLE (MÍNIMOS CUADRADOS)
  // ============================================================

  static regresionLineal(puntos: { x: number; y: number }[]): RegresionLineal | null {
    const n = puntos.length;
    if (n < ModelosPredictivosService.PUNTOS_MINIMOS_PARA_TENDENCIA) return null;

    const sumaX = puntos.reduce((s, p) => s + p.x, 0);
    const sumaY = puntos.reduce((s, p) => s + p.y, 0);
    const sumaXY = puntos.reduce((s, p) => s + p.x * p.y, 0);
    const sumaX2 = puntos.reduce((s, p) => s + p.x * p.x, 0);

    const denominador = n * sumaX2 - sumaX * sumaX;
    if (denominador === 0) return null;   // todas las fotos en la misma fecha

    const pendiente = (n * sumaXY - sumaX * sumaY) / denominador;
    const interseccion = (sumaY - pendiente * sumaX) / n;

    // Coeficiente de determinación R² (qué tan bien la recta explica los datos)
    const media = sumaY / n;
    const ssTot = puntos.reduce((s, p) => s + (p.y - media) ** 2, 0);
    const ssRes = puntos.reduce((s, p) => s + (p.y - (pendiente * p.x + interseccion)) ** 2, 0);
    const r2 = ssTot === 0 ? 1 : Math.max(0, 1 - ssRes / ssTot);

    return { pendiente, interseccion, puntos: n, r2 };
  }

  static proyectar(regresion: RegresionLineal, x: number): number {
    return regresion.pendiente * x + regresion.interseccion;
  }

  /**
   * Prepara la serie de un ítem: historial ordenado + el estado actual como
   * punto de hoy (si no existe ya la fotografía de hoy) + rectas del modelo.
   */
  static construirSerie(item: ItemInventario, historial: PuntoHistorico[], hoy = fechaLocalISO()): SerieItem {
    const porFecha = new Map<string, PuntoHistorico>();
    historial.forEach(h => porFecha.set(h.fecha.slice(0, 10), { ...h, fecha: h.fecha.slice(0, 10) }));

    let agregadoHoy = false;
    if (!porFecha.has(hoy)) {
      porFecha.set(hoy, {
        fecha: hoy,
        stock: item.stock === undefined || item.stock === null ? null : Number(item.stock),
        precio: Number(item.precio ?? 0)
      });
      agregadoHoy = true;
    }

    const ordenado = [...porFecha.values()].sort((a, b) => aFechaMs(a.fecha) - aFechaMs(b.fecha));
    const origen = ordenado[0].fecha;
    const origenMs = aFechaMs(origen);
    const puntos = ordenado.map(h => ({
      fecha: h.fecha,
      x: Math.round((aFechaMs(h.fecha) - origenMs) / UN_DIA_MS),
      stock: h.stock,
      precio: Number(h.precio),
      esHoy: h.fecha === hoy && agregadoHoy
    }));

    const regPrecio = ModelosPredictivosService.regresionLineal(
      puntos.filter(p => p.precio > 0).map(p => ({ x: p.x, y: p.precio })));
    const regStock = ModelosPredictivosService.regresionLineal(
      puntos.filter(p => p.stock !== null).map(p => ({ x: p.x, y: Number(p.stock) })));

    return { puntos, regStock, regPrecio, origen, ultimoX: puntos[puntos.length - 1].x };
  }

  // ============================================================
  //  PREDICCIÓN DE UN ÍTEM
  // ============================================================

  static construirPrediccion(
    tipo: TipoInventario,
    item: ItemInventario,
    historial: PuntoHistorico[],
    opciones: OpcionesModelo = OPCIONES_MODELO_DEFECTO
  ): PrediccionItem {
    const manejaStock = tipo !== 'mano_obra' && item.stock !== undefined && item.stock !== null;
    const stockActual = manejaStock ? Number(item.stock) : null;
    const precioActual = Number(item.precio ?? 0);
    const serie = ModelosPredictivosService.construirSerie(item, historial);
    const { regStock, regPrecio, ultimoX } = serie;
    const H = opciones.horizonte;

    const p: PrediccionItem = {
      tipo,
      codigo: item.codigo,
      descripcion: item.descripcion,
      categoria: item.categoria,
      unidad: item.unidad,
      stockActual,
      precioActual,
      puntosHistoricos: serie.puntos.length,
      diasObservados: ultimoX,
      consumoDiario: null,
      stockProyectado: null,
      diasHastaAgotamiento: null,
      fechaAgotamiento: null,
      puntoReorden: null,
      cantidadSugerida: null,
      tendenciaPrecioPorcentaje: null,
      precioProyectado: precioActual,
      r2Stock: regStock?.r2 ?? null,
      r2Precio: regPrecio?.r2 ?? null,
      confianza: 'sin-datos',
      riesgo: 'sin-datos',
      observacion: '',
      stockProyectado30: null,
      precioProyectado30: precioActual,
    };

    // ---------------- PRECIO ----------------
    if (regPrecio) {
      const proyectado = Math.max(0, ModelosPredictivosService.proyectar(regPrecio, ultimoX + H));
      p.precioProyectado = Math.round(proyectado * 100) / 100;
      p.tendenciaPrecioPorcentaje = precioActual > 0 ? ((proyectado - precioActual) / precioActual) * 100 : 0;
      p.precioProyectado30 = Math.max(0, ModelosPredictivosService.proyectar(regPrecio, ultimoX + 30));
    }

    // ---------------- STOCK ----------------
    if (manejaStock && regStock) {
      // consumo diario = lo que baja el stock por día según la recta
      const consumo = -regStock.pendiente;
      p.consumoDiario = Math.round(consumo * 1000) / 1000;
      // La proyección parte del stock actual y aplica el ritmo observado
      p.stockProyectado = Math.max(0, Math.round((stockActual! - consumo * H) * 100) / 100);
      p.stockProyectado30 = Math.max(0, Math.round(stockActual! - consumo * 30));

      if (consumo > 0) {
        const dias = Math.max(0, Math.floor(stockActual! / consumo));
        p.diasHastaAgotamiento = dias;
        const f = new Date();
        f.setDate(f.getDate() + dias);
        p.fechaAgotamiento = fechaLocalISO(f);
        p.puntoReorden = Math.ceil(consumo * (opciones.tiempoEntrega + opciones.diasSeguridad));
        const necesario = consumo * (opciones.tiempoEntrega + opciones.diasSeguridad + H);
        p.cantidadSugerida = Math.max(0, Math.ceil(necesario - stockActual!));
      } else {
        p.puntoReorden = 0;
        p.cantidadSugerida = 0;
      }
    }

    // ---------------- CONFIANZA ----------------
    const reg = manejaStock ? regStock : regPrecio;
    if (!reg) {
      p.confianza = 'sin-datos';
    } else if (reg.puntos >= 5 && reg.r2 >= 0.7 && ultimoX >= 14) {
      p.confianza = 'alta';
    } else if (reg.puntos >= 3 && reg.r2 >= 0.4) {
      p.confianza = 'media';
    } else {
      p.confianza = 'baja';
    }

    // ---------------- RIESGO ----------------
    if (manejaStock) {
      if (stockActual! <= 0) {
        p.riesgo = 'critico';
        p.observacion = 'Sin stock: se requiere compra inmediata.';
      } else if (p.diasHastaAgotamiento !== null) {
        const d = p.diasHastaAgotamiento;
        const margen = opciones.tiempoEntrega;
        p.riesgo = d <= margen ? 'critico' : d <= margen * 2 ? 'alto' : d <= H ? 'medio' : 'bajo';
        p.observacion = d <= margen
          ? `Se agota antes de que llegue una compra (entrega ${margen} días).`
          : d <= H
            ? `Se agotaría en ${d} días al ritmo actual.`
            : `Stock suficiente para el horizonte de ${H} días.`;
      } else if (regStock) {
        p.riesgo = stockActual! < opciones.stockMinimo ? 'medio' : 'bajo';
        p.observacion = 'Sin consumo en el periodo observado.';
      } else {
        p.riesgo = stockActual! < opciones.stockMinimo ? 'medio' : 'sin-datos';
        p.observacion = stockActual! < opciones.stockMinimo
          ? `Stock bajo (< ${opciones.stockMinimo}); faltan datos para proyectar.`
          : 'Faltan fotografías en fechas distintas para proyectar.';
      }
    } else if (regPrecio) {
      const t = p.tendenciaPrecioPorcentaje ?? 0;
      p.riesgo = t > 15 ? 'alto' : t > 5 ? 'medio' : 'bajo';
      p.observacion = t > 5
        ? `El precio subiría ${t.toFixed(1)} % en ${H} días.`
        : t < -5 ? `El precio bajaría ${Math.abs(t).toFixed(1)} % en ${H} días.` : 'Precio estable.';
    } else {
      p.observacion = 'Faltan fotografías en fechas distintas para proyectar.';
    }

    return p;
  }
}
