import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import {
  ModelosPredictivosService,
  NivelConfianza,
  NivelRiesgo,
  OPCIONES_MODELO_DEFECTO,
  OpcionesModelo,
  PrediccionItem,
  PuntoHistorico,
  SerieItem,
  TipoInventario,
  fechaLocalISO,
} from '../../../core/services/modelos-predictivos.service';
import { NotificacionService } from '../../../core/services/notificacion.service';
import { esSoloLectura } from '../../../core/services/rol';
import { PaginadorComponent } from '../../../shared/components/paginador/paginador';
import { Paginacion } from '../../../shared/components/paginador/paginacion';
import { descargarCsv, hoyIso } from '../../../shared/utilidades/exportar';

/** Gráfico SVG simple de una serie (historial + recta del modelo + proyección). */
interface Grafico {
  ancho: number;
  alto: number;
  puntos: { cx: number; cy: number; fecha: string; valor: number; esHoy: boolean }[];
  linea: string;
  recta: { x1: number; y1: number; x2: number; y2: number } | null;
  proyeccion: { x1: number; y1: number; x2: number; y2: number } | null;
  hoyX: number;
  ejeY: { y: number; etiqueta: string }[];
  ejeX: { x: number; etiqueta: string }[];
  ceroY: number | null;
}

const ORDEN_RIESGO: Record<NivelRiesgo, number> = { critico: 0, alto: 1, medio: 2, bajo: 3, 'sin-datos': 4 };
const CLAVE_OPCIONES = 'modelos-predictivos.opciones';

@Component({
  selector: 'app-modelos-predictivos',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, PaginadorComponent],
  templateUrl: './modelos-predictivos.html',
  styleUrls: ['./modelos-predictivos.css']
})
export class ModelosPredictivos implements OnInit {
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly service = inject(ModelosPredictivosService);
  private readonly notif = inject(NotificacionService);

  readonly soloLectura = esSoloLectura();
  readonly pag = new Paginacion();
  readonly horizontes = [15, 30, 60, 90];

  tipoActual: TipoInventario = 'materiales';
  cargando = true;
  generandoSnapshot = false;
  mostrarMetodologia = false;

  /** Parámetros del modelo (se recuerdan en este navegador). */
  opciones: OpcionesModelo = this.leerOpciones();

  // Datos crudos (para recalcular sin volver a consultar)
  private items: any[] = [];
  private historialPorCodigo = new Map<string, PuntoHistorico[]>();

  predicciones: PrediccionItem[] = [];
  filtradas: PrediccionItem[] = [];

  // Filtros
  busqueda = '';
  filtroRiesgo: '' | NivelRiesgo = '';
  filtroConfianza: '' | NivelConfianza = '';
  filtroCategoria = '';
  soloCompra = false;
  categorias: string[] = [];

  // KPIs
  totalCritico = 0;
  totalAlto = 0;
  totalConCompra = 0;
  totalConfiables = 0;
  tendenciaPrecioPromedio = 0;
  fechasHistorial = 0;
  ultimaFoto: string | null = null;
  diasDesdeUltimaFoto: number | null = null;
  valorCompraSugerida = 0;

  // Detalle de un ítem
  detalle: PrediccionItem | null = null;
  serieDetalle: SerieItem | null = null;
  graficoStock: Grafico | null = null;
  graficoPrecio: Grafico | null = null;
  puntoManual = { fecha: '', stock: null as number | null, precio: null as number | null };
  /** Formulario "Agregar dato histórico" desplegable (oculto al entrar). */
  puntoAbierto = false;
  guardandoPunto = false;

  ngOnInit(): void {
    this.cargarPredicciones();
  }

  // ======================
  // NAVEGACIÓN
  // ======================
  volverAInventario(): void {
    this.router.navigate(['/inventario']);
  }

  cambiarTipo(tipo: TipoInventario): void {
    if (this.tipoActual === tipo) return;
    this.tipoActual = tipo;
    this.filtroCategoria = '';
    this.cerrarDetalle();
    this.pag.reiniciar();
    this.cargarPredicciones();
  }

  // ======================
  // PARÁMETROS DEL MODELO
  // ======================
  private leerOpciones(): OpcionesModelo {
    try {
      const guardadas = JSON.parse(localStorage.getItem(CLAVE_OPCIONES) || 'null');
      return { ...OPCIONES_MODELO_DEFECTO, ...(guardadas || {}) };
    } catch {
      return { ...OPCIONES_MODELO_DEFECTO };
    }
  }

  cambiarOpciones(): void {
    const o = this.opciones;
    o.horizonte = Math.min(365, Math.max(1, Number(o.horizonte) || 30));
    o.tiempoEntrega = Math.min(180, Math.max(0, Number(o.tiempoEntrega) || 0));
    o.diasSeguridad = Math.min(180, Math.max(0, Number(o.diasSeguridad) || 0));
    o.stockMinimo = Math.max(0, Number(o.stockMinimo) || 0);
    try { localStorage.setItem(CLAVE_OPCIONES, JSON.stringify(o)); } catch { /* sin storage */ }
    this.calcular();
    if (this.detalle) this.abrirDetalle(this.predicciones.find(p => p.codigo === this.detalle!.codigo) ?? this.detalle);
  }

  restablecerOpciones(): void {
    this.opciones = { ...OPCIONES_MODELO_DEFECTO };
    this.cambiarOpciones();
  }

  // ======================
  // FOTOGRAFÍAS (SNAPSHOT)
  // ======================
  async registrarPuntoHoy(todos = false): Promise<void> {
    this.generandoSnapshot = true;
    const tipos: TipoInventario[] = todos ? ['materiales', 'equipos', 'mano_obra'] : [this.tipoActual];
    let total = 0;
    try {
      for (const tipo of tipos) {
        const res: any = await new Promise(resolve => this.service.registrarSnapshot(tipo).subscribe({
          next: resolve, error: (e: any) => resolve({ error: e })
        }));
        if (res?.error) throw res.error;
        total += res?.total ?? 0;
      }
      this.notif.exito(`Fotografía de hoy registrada: ${total} ítem(s)${todos ? ' de los tres catálogos' : ''}.`);
      await this.cargarPredicciones();
    } catch (err: any) {
      console.error(err);
      this.notif.error('No se pudo registrar la fotografía de hoy: ' + (err?.message || err));
    } finally {
      this.generandoSnapshot = false;
      this.cdr.markForCheck();
    }
  }

  // ======================
  // CARGA Y CÁLCULO
  // ======================
  async cargarPredicciones(): Promise<void> {
    this.cargando = true;
    this.cdr.markForCheck();
    try {
      const [cat, hist] = await Promise.all([
        this.service.listarCatalogo(this.tipoActual),
        this.service.leerHistorial(this.tipoActual)
      ]);
      if (cat.error) throw cat.error;
      if (hist.error) throw hist.error;

      this.items = (cat.data ?? []).filter((i: any) => i.codigo);
      this.historialPorCodigo = new Map();
      const fechas = new Set<string>();
      (hist.data ?? []).forEach(h => {
        const lista = this.historialPorCodigo.get(h.codigo) ?? [];
        lista.push({ fecha: h.fecha, stock: h.stock === null || h.stock === undefined ? null : Number(h.stock), precio: Number(h.precio) });
        this.historialPorCodigo.set(h.codigo, lista);
        fechas.add(String(h.fecha).slice(0, 10));
      });
      const ordenadas = [...fechas].sort();
      this.fechasHistorial = ordenadas.length;
      this.ultimaFoto = ordenadas.length ? ordenadas[ordenadas.length - 1] : null;
      this.diasDesdeUltimaFoto = this.ultimaFoto
        ? Math.round((new Date(fechaLocalISO() + 'T00:00:00').getTime() - new Date(this.ultimaFoto + 'T00:00:00').getTime()) / 86400000)
        : null;
      this.categorias = Array.from(new Set(this.items.map(i => i.categoria).filter(Boolean))).sort();
      this.calcular();
    } catch (err: any) {
      console.error('Error generando predicciones:', err);
      this.predicciones = [];
      this.filtradas = [];
      const msg = String(err?.message || err);
      this.notif.error(/historial_inventario/.test(msg)
        ? 'Falta la tabla historial_inventario: ejecute sql/HISTORIAL_INVENTARIO_MODELOS_PREDICTIVOS.sql en Supabase.'
        : 'Ocurrió un error generando las predicciones: ' + msg);
    } finally {
      this.cargando = false;
      this.cdr.markForCheck();
    }
  }

  /** Recalcula con los datos en memoria (al cambiar parámetros). */
  private calcular(): void {
    this.predicciones = this.items
      .map(item => ModelosPredictivosService.construirPrediccion(
        this.tipoActual,
        { codigo: item.codigo, descripcion: item.descripcion, categoria: item.categoria, unidad: item.unidad, stock: item.stock, precio: item.precio },
        this.historialPorCodigo.get(item.codigo) ?? [],
        this.opciones
      ))
      .sort((a, b) => ORDEN_RIESGO[a.riesgo] - ORDEN_RIESGO[b.riesgo]
        || (a.diasHastaAgotamiento ?? 99999) - (b.diasHastaAgotamiento ?? 99999)
        || a.codigo.localeCompare(b.codigo, undefined, { numeric: true }));

    const P = this.predicciones;
    this.totalCritico = P.filter(p => p.riesgo === 'critico').length;
    this.totalAlto = P.filter(p => p.riesgo === 'alto').length;
    this.totalConCompra = P.filter(p => (p.cantidadSugerida ?? 0) > 0).length;
    this.totalConfiables = P.filter(p => p.confianza === 'alta' || p.confianza === 'media').length;
    this.valorCompraSugerida = P.reduce((s, p) => s + (p.cantidadSugerida ?? 0) * p.precioActual, 0);
    const conTendencia = P.filter(p => p.tendenciaPrecioPorcentaje !== null);
    this.tendenciaPrecioPromedio = conTendencia.length
      ? conTendencia.reduce((s, p) => s + (p.tendenciaPrecioPorcentaje ?? 0), 0) / conTendencia.length
      : 0;
    this.aplicarFiltros();
  }

  aplicarFiltros(): void {
    const q = this.busqueda.trim().toLowerCase();
    this.filtradas = this.predicciones.filter(p =>
      (!q || p.codigo.toLowerCase().includes(q) || (p.descripcion || '').toLowerCase().includes(q)) &&
      (!this.filtroRiesgo || p.riesgo === this.filtroRiesgo) &&
      (!this.filtroConfianza || p.confianza === this.filtroConfianza) &&
      (!this.filtroCategoria || p.categoria === this.filtroCategoria) &&
      (!this.soloCompra || (p.cantidadSugerida ?? 0) > 0)
    );
    this.pag.reiniciar();
  }

  limpiarFiltros(): void {
    this.busqueda = '';
    this.filtroRiesgo = '';
    this.filtroConfianza = '';
    this.filtroCategoria = '';
    this.soloCompra = false;
    this.aplicarFiltros();
  }

  // ======================
  // DETALLE DE UN ÍTEM
  // ======================
  abrirDetalle(p: PrediccionItem): void {
    const item = this.items.find(i => i.codigo === p.codigo);
    if (!item) return;
    this.detalle = p;
    this.serieDetalle = ModelosPredictivosService.construirSerie(
      { codigo: item.codigo, descripcion: item.descripcion, stock: item.stock, precio: item.precio },
      this.historialPorCodigo.get(p.codigo) ?? []
    );
    this.graficoStock = this.manejaStock() ? this.construirGrafico(this.serieDetalle, 'stock') : null;
    this.graficoPrecio = this.construirGrafico(this.serieDetalle, 'precio');
    this.puntoManual = { fecha: '', stock: this.manejaStock() ? p.stockActual : null, precio: p.precioActual };
  }

  cerrarDetalle(): void {
    this.detalle = null;
    this.serieDetalle = null;
    this.graficoStock = null;
    this.graficoPrecio = null;
  }

  /** Puntos guardados en el historial (sin el punto "hoy" tomado del catálogo), del más reciente al más antiguo. */
  get puntosGuardados() {
    return (this.serieDetalle?.puntos ?? []).filter(p => !p.esHoy).slice().reverse();
  }

  async guardarPuntoManual(): Promise<void> {
    if (!this.detalle) return;
    const { fecha, stock, precio } = this.puntoManual;
    if (!fecha) { this.notif.advertencia('Seleccione la fecha del dato histórico.'); return; }
    if (fecha > fechaLocalISO()) { this.notif.advertencia('La fecha no puede ser futura.'); return; }
    if (!(Number(precio) >= 0) || precio === null) { this.notif.advertencia('Ingrese el precio de esa fecha.'); return; }
    if (this.manejaStock() && (stock === null || Number(stock) < 0)) { this.notif.advertencia('Ingrese el stock de esa fecha.'); return; }

    this.guardandoPunto = true;
    const d = this.detalle;
    const res: any = await new Promise(resolve => this.service.registrarPuntoManual(
      this.tipoActual, { codigo: d.codigo, descripcion: d.descripcion, categoria: d.categoria ?? null },
      fecha, this.manejaStock() ? Number(stock) : null, Number(precio)
    ).subscribe({ next: resolve, error: (e: any) => resolve({ error: e }) }));
    this.guardandoPunto = false;

    if (res?.error) {
      this.notif.error('No se pudo guardar el dato: ' + (res.error.message || res.error));
    } else {
      this.notif.exito(`Dato del ${fecha} guardado para ${d.codigo}.`);
      await this.recargarYMantenerDetalle(d.codigo);
    }
    this.cdr.markForCheck();
  }

  async eliminarPunto(fecha: string): Promise<void> {
    if (!this.detalle) return;
    const d = this.detalle;
    if (!confirm(`¿Eliminar la fotografía del ${fecha} de ${d.codigo}?`)) return;
    const res: any = await new Promise(resolve => this.service.eliminarPunto(this.tipoActual, d.codigo, fecha)
      .subscribe({ next: resolve, error: (e: any) => resolve({ error: e }) }));
    if (res?.error) {
      this.notif.error('No se pudo eliminar: ' + (res.error.message || res.error));
    } else {
      this.notif.exito('Fotografía eliminada.');
      await this.recargarYMantenerDetalle(d.codigo);
    }
    this.cdr.markForCheck();
  }

  private async recargarYMantenerDetalle(codigo: string): Promise<void> {
    await this.cargarPredicciones();
    const p = this.predicciones.find(x => x.codigo === codigo);
    if (p) this.abrirDetalle(p);
  }

  /** Arma un gráfico SVG de stock o precio con la recta del modelo y su proyección. */
  private construirGrafico(serie: SerieItem, campo: 'stock' | 'precio'): Grafico | null {
    const datos = serie.puntos
      .filter(p => campo === 'stock' ? p.stock !== null : p.precio > 0)
      .map(p => ({ x: p.x, y: Number(campo === 'stock' ? p.stock : p.precio), fecha: p.fecha, esHoy: p.esHoy }));
    if (!datos.length) return null;

    const reg = campo === 'stock' ? serie.regStock : serie.regPrecio;
    const H = this.opciones.horizonte;
    const xMax = serie.ultimoX + H;
    const proyFin = reg
      ? (campo === 'stock' && this.detalle?.stockActual !== null && this.detalle?.consumoDiario !== null
          ? Math.max(0, (this.detalle!.stockActual ?? 0) - (this.detalle!.consumoDiario ?? 0) * H)
          : Math.max(0, ModelosPredictivosService.proyectar(reg, xMax)))
      : null;
    const valores = [...datos.map(d => d.y), ...(proyFin !== null ? [proyFin] : [])];
    if (reg) valores.push(Math.max(0, ModelosPredictivosService.proyectar(reg, 0)));
    let yMin = Math.min(...valores, campo === 'stock' ? 0 : Infinity);
    let yMax = Math.max(...valores);
    if (yMax === yMin) { yMax = yMax + 1; yMin = Math.max(0, yMin - 1); }
    const pad = (yMax - yMin) * 0.1;
    yMax += pad;
    yMin = campo === 'stock' ? Math.max(0, yMin - pad) : yMin - pad;

    const ancho = 560, alto = 190, mI = 56, mD = 14, mA = 12, mB = 26;
    const sx = (x: number) => mI + (xMax === 0 ? 0 : (x / xMax) * (ancho - mI - mD));
    const sy = (y: number) => mA + (1 - (y - yMin) / (yMax - yMin)) * (alto - mA - mB);

    const puntos = datos.map(d => ({ cx: sx(d.x), cy: sy(d.y), fecha: d.fecha, valor: d.y, esHoy: d.esHoy }));
    const linea = puntos.map((p, i) => `${i ? 'L' : 'M'}${p.cx.toFixed(1)},${p.cy.toFixed(1)}`).join(' ');
    const recta = reg ? {
      x1: sx(0), y1: sy(ModelosPredictivosService.proyectar(reg, 0)),
      x2: sx(serie.ultimoX), y2: sy(ModelosPredictivosService.proyectar(reg, serie.ultimoX))
    } : null;
    const ultimo = datos[datos.length - 1];
    const proyeccion = proyFin !== null ? { x1: sx(ultimo.x), y1: sy(ultimo.y), x2: sx(xMax), y2: sy(proyFin) } : null;

    const fmt = (v: number) => campo === 'precio' ? '$' + v.toFixed(v < 10 ? 2 : 0) : Math.round(v).toLocaleString('en-US');
    const ejeY = [0, 0.5, 1].map(t => {
      const v = yMin + (yMax - yMin) * t;
      return { y: sy(v), etiqueta: fmt(v) };
    });
    const etiquetaFecha = (x: number) => {
      const [a, m, d] = serie.origen.split('-').map(Number);
      const f = new Date(a, m - 1, d + x);
      return f.toLocaleDateString('es-EC', { day: '2-digit', month: 'short' });
    };
    const ejeX = [0, serie.ultimoX, xMax]
      .filter((x, i, arr) => arr.indexOf(x) === i)
      .map(x => ({ x: sx(x), etiqueta: etiquetaFecha(x) }));

    return {
      ancho, alto, puntos, linea, recta, proyeccion, hoyX: sx(serie.ultimoX), ejeY, ejeX,
      ceroY: campo === 'stock' && yMin <= 0 ? sy(0) : null
    };
  }

  // ======================
  // EXPORTAR
  // ======================
  exportar(): void {
    const H = this.opciones.horizonte;
    const stock = this.manejaStock();
    descargarCsv(`modelos-predictivos-${this.tipoActual}-${hoyIso()}`, [
      { titulo: 'Código', valor: (p: PrediccionItem) => p.codigo },
      { titulo: 'Descripción', valor: p => p.descripcion },
      { titulo: 'Categoría', valor: p => p.categoria ?? '' },
      ...(stock ? [
        { titulo: 'Stock actual', valor: (p: PrediccionItem) => p.stockActual },
        { titulo: 'Consumo diario', valor: (p: PrediccionItem) => p.consumoDiario },
        { titulo: `Stock proyectado ${H} días`, valor: (p: PrediccionItem) => p.stockProyectado },
        { titulo: 'Días hasta agotarse', valor: (p: PrediccionItem) => p.diasHastaAgotamiento },
        { titulo: 'Fecha estimada de agotamiento', valor: (p: PrediccionItem) => p.fechaAgotamiento },
        { titulo: 'Punto de reorden', valor: (p: PrediccionItem) => p.puntoReorden },
        { titulo: 'Compra sugerida', valor: (p: PrediccionItem) => p.cantidadSugerida },
      ] : []),
      { titulo: 'Precio actual', valor: p => p.precioActual.toFixed(2) },
      { titulo: `Precio proyectado ${H} días`, valor: p => p.precioProyectado.toFixed(2) },
      { titulo: 'Tendencia precio %', valor: p => p.tendenciaPrecioPorcentaje === null ? '' : p.tendenciaPrecioPorcentaje.toFixed(2) },
      { titulo: 'Fotografías', valor: p => p.puntosHistoricos },
      { titulo: 'R² stock', valor: p => p.r2Stock === null ? '' : p.r2Stock.toFixed(2) },
      { titulo: 'R² precio', valor: p => p.r2Precio === null ? '' : p.r2Precio.toFixed(2) },
      { titulo: 'Confianza', valor: p => this.etiquetaConfianza(p.confianza) },
      { titulo: 'Riesgo', valor: p => this.etiquetaRiesgo(p.riesgo) },
      { titulo: 'Observación', valor: p => p.observacion },
    ], this.filtradas);
  }

  // ======================
  // AYUDAS PARA LA PLANTILLA
  // ======================
  manejaStock(): boolean {
    return this.tipoActual !== 'mano_obra';
  }

  etiquetaRiesgo(riesgo: string): string {
    switch (riesgo) {
      case 'critico': return 'Crítico';
      case 'alto': return 'Alto';
      case 'medio': return 'Medio';
      case 'bajo': return 'Bajo';
      default: return 'Sin datos';
    }
  }

  etiquetaConfianza(c: NivelConfianza): string {
    return { alta: 'Alta', media: 'Media', baja: 'Baja', 'sin-datos': 'Sin datos' }[c];
  }

  etiquetaTipo(tipo: TipoInventario): string {
    switch (tipo) {
      case 'materiales': return 'Materiales';
      case 'equipos': return 'Equipos';
      default: return 'Mano de Obra';
    }
  }

  fechaCorta(fecha: string | null): string {
    if (!fecha) return '—';
    const [a, m, d] = fecha.split('-').map(Number);
    return new Date(a, m - 1, d).toLocaleDateString('es-EC', { day: '2-digit', month: 'short', year: 'numeric' });
  }
}
