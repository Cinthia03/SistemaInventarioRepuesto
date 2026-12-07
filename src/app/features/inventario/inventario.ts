import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { SupabaseService } from '../../core/services/supabase.service';
import { empresaActual } from '../../core/services/empresa';
import { leerTodo } from '../../shared/utilidades/supabase-todo';
import { MontoCortoPipe, exacto } from '../../shared/utilidades/monto-corto.pipe';
import { AsistenteInventarioComponent } from '../../shared/components/asistente-inventario/asistente-inventario';

/** Stock por debajo del cual un material se considera en alerta (y crítico bajo la mitad). */
export const STOCK_MINIMO = 10;
const STOCK_CRITICO = 5;
/** Ventana de "Actividad reciente": últimos 7 días. */
const DIAS_ACTIVIDAD = 7;
/** Respaldo por si el tiempo real de Supabase no está habilitado: refresco cada 30 s. */
const REFRESCO_MS = 30 * 1000;

/** Módulos de la bitácora que son movimientos de inventario. */
const MODULOS_INVENTARIO: Record<string, { clase: string; etiqueta: string }> = {
  MATERIALES:  { clase: 'materiales', etiqueta: 'Materiales' },
  MANO_OBRA:   { clase: 'mano',       etiqueta: 'Mano de obra' },
  EQUIPOS:     { clase: 'equipos',    etiqueta: 'Equipos' },
  PRESUPUESTO: { clase: 'presupuesto', etiqueta: 'Presupuesto (movimiento de stock)' }
};

const ACCIONES: Record<string, string> = {
  CREAR: 'Registro', EDITAR: 'Actualización', ELIMINAR: 'Eliminación'
};

export interface Actividad {
  modulo: string;        // clase CSS: materiales | mano | equipos | presupuesto
  moduloLabel: string;
  nombre: string;        // detalle del movimiento
  accion: string;
  usuario: string;
  fecha: Date;
  tiempo: string;        // "hace 5 min", "ayer 14:20"…
}

@Component({
  selector: 'app-categorias-inventario',
  standalone: true,
  imports: [
    CommonModule,
    MatCardModule,
    MatIconModule,
    MontoCortoPipe,
    AsistenteInventarioComponent
  ],
  templateUrl: './inventario.html',
  styleUrls: ['./inventario.css']
})
export class InventarioComponent implements OnInit, OnDestroy {
  readonly exacto = exacto;
  readonly stockMinimo = STOCK_MINIMO;
  readonly diasActividad = DIAS_ACTIVIDAD;

  // TOTALES
  totalMateriales = 0;
  totalTrabajadores = 0;
  totalEquipos = 0;
  totalRegistros = 0;

  // KPIS
  porcentajeOptimo = 0;
  itemsStockBajo = 0;
  /** Movimientos de hoy (lo usa el asistente). */
  actualizadosHoy = 0;
  /** Movimientos de los últimos 7 días. */
  movimientosSemana = 0;

  // MATERIALES
  stockMateriales = 0;
  valorTotalMateriales = 0;
  categoriasMateriales = 0;

  // MANO DE OBRA
  porcentajeActivo = 0;
  tarifaPromedio = 0;
  categoriasMano = 0;

  // EQUIPOS
  disponibilidadEquipos = 0;
  tarifaEquipos = 0;
  equiposMantenimiento = 0;

  // PAGINAS
  paginaActualAct = 1;
  itemsPorPaginaAct = 5;

  paginaActualAle = 1;
  itemsPorPaginaAle = 5;

  // OTROS
  cargando = true;
  actividadReciente: Actividad[] = [];
  alertasStock: any[] = [];
  /** Sin la tabla auditoria no se puede mostrar la actividad. */
  sinBitacora = false;
  ultimaLectura: Date | null = null;

  private canal: any = null;
  private temporizador: ReturnType<typeof setInterval> | null = null;
  private recargaPendiente: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private router: Router,
    private cd: ChangeDetectorRef,
    private supabaseService: SupabaseService
  ) {}

  ngOnInit(): void {
    this.cargarDashboard();
    this.escucharCambios();
    this.temporizador = setInterval(() => this.cargarDashboard(true), REFRESCO_MS);
  }

  ngOnDestroy(): void {
    if (this.temporizador) clearInterval(this.temporizador);
    if (this.recargaPendiente) clearTimeout(this.recargaPendiente);
    if (this.canal) this.supabaseService.supabase.removeChannel(this.canal);
  }

  /**
   * Tiempo real: Supabase avisa cuando cambian materiales, mano de obra, equipos o la
   * bitácora de la empresa, y el panel se vuelve a leer. Si el tiempo real no está
   * habilitado en el proyecto, el refresco cada 30 s mantiene los datos al día.
   */
  private escucharCambios(): void {
    try {
      const empresa = empresaActual();
      const filtro = empresa ? { filter: `empresa=eq.${empresa}` } : {};
      let canal = this.supabaseService.supabase.channel(`inventario-${Date.now()}`);
      for (const table of ['materiales', 'mano_obra', 'equipos', 'auditoria']) {
        canal = canal.on('postgres_changes', { event: '*', schema: 'public', table, ...filtro }, () => this.programarRecarga());
      }
      this.canal = canal.subscribe();
    } catch {
      this.canal = null;   // sin tiempo real: queda el refresco periódico
    }
  }

  private programarRecarga(): void {
    if (this.recargaPendiente) clearTimeout(this.recargaPendiente);
    this.recargaPendiente = setTimeout(() => this.cargarDashboard(true), 800);
  }

  /** @param silencioso true en los refrescos automáticos (no muestra "Cargando…"). */
  async cargarDashboard(silencioso = false): Promise<void> {
    if (!silencioso) this.cargando = true;
    const db = this.supabaseService.supabase;

    try {
      const desde = new Date();
      desde.setDate(desde.getDate() - DIAS_ACTIVIDAD);

      const [mat, mano, eq, bit] = await Promise.all([
        leerTodo((d, h) => db.from('materiales').select('id, codigo, descripcion, categoria, unidad, precio, stock').order('id').range(d, h)),
        leerTodo((d, h) => db.from('mano_obra').select('id, codigo, descripcion, precio').order('id').range(d, h)),
        leerTodo((d, h) => db.from('equipos').select('id, codigo, descripcion, precio, stock').order('id').range(d, h)),
        db.from('auditoria')
          .select('id, fecha, usuario, accion, modulo, detalle')
          .in('modulo', Object.keys(MODULOS_INVENTARIO))
          .in('accion', Object.keys(ACCIONES))
          .gte('fecha', desde.toISOString())
          .order('fecha', { ascending: false })
          .limit(200)
      ]);

      const listaMateriales: any[] = mat.data;
      const listaManoObra: any[] = mano.data;
      const listaEquipos: any[] = eq.data;

      // ── Totales
      this.totalMateriales = listaMateriales.length;
      this.totalTrabajadores = listaManoObra.length;
      this.totalEquipos = listaEquipos.length;
      this.totalRegistros = this.totalMateriales + this.totalTrabajadores + this.totalEquipos;

      // ── Materiales
      this.valorTotalMateriales = listaMateriales.reduce(
        (s, m) => s + Number(m.stock || 0) * Number(m.precio || 0), 0);
      this.categoriasMateriales = new Set(
        listaMateriales.map(m => (m.categoria || '').trim().toUpperCase()).filter(Boolean)).size;

      const bajos = listaMateriales
        .filter(m => Number(m.stock || 0) < STOCK_MINIMO)
        .sort((a, b) => Number(a.stock || 0) - Number(b.stock || 0));
      this.itemsStockBajo = bajos.length;
      this.porcentajeOptimo = this.totalMateriales
        ? Math.round(((this.totalMateriales - bajos.length) / this.totalMateriales) * 100) : 0;
      this.stockMateriales = this.porcentajeOptimo;

      // ── Mano de obra
      this.porcentajeActivo = listaManoObra.length ? 100 : 0;
      this.tarifaPromedio = listaManoObra.length
        ? listaManoObra.reduce((s, m) => s + Number(m.precio || 0), 0) / listaManoObra.length : 0;
      this.categoriasMano = listaManoObra.length;

      // ── Equipos
      this.disponibilidadEquipos = listaEquipos.length ? 100 : 0;
      this.tarifaEquipos = listaEquipos.length
        ? listaEquipos.reduce((s, e) => s + Number(e.precio || 0), 0) / listaEquipos.length : 0;
      this.equiposMantenimiento = 0;

      // ── Alertas de stock bajo (en vivo, materiales con stock < STOCK_MINIMO)
      this.alertasStock = bajos.map(m => {
        const stock = Number(m.stock || 0);
        const critico = stock < STOCK_CRITICO;
        return {
          codigo: m.codigo,
          nombre: m.descripcion,
          modulo: 'Materiales',
          stock,
          unidad: m.unidad || '',
          icono: critico ? 'error' : 'warning_amber',
          nivel: critico ? 'critico' : 'bajo'
        };
      });
      if (this.paginaActualAle > this.totalPaginasAle()) this.paginaActualAle = 1;

      // ── Actividad reciente (bitácora de los últimos 7 días)
      this.sinBitacora = !!bit.error;
      const hoy = new Date().toDateString();
      this.actividadReciente = ((bit.data ?? []) as any[]).map(r => {
        const mod = MODULOS_INVENTARIO[r.modulo] ?? { clase: 'materiales', etiqueta: r.modulo };
        const fecha = new Date(r.fecha);
        return {
          modulo: mod.clase,
          moduloLabel: mod.etiqueta,
          nombre: r.detalle || '—',
          accion: ACCIONES[r.accion] ?? r.accion,
          usuario: r.usuario || '',
          fecha,
          tiempo: this.tiempoRelativo(fecha)
        };
      });
      this.movimientosSemana = this.actividadReciente.length;
      this.actualizadosHoy = this.actividadReciente.filter(a => a.fecha.toDateString() === hoy).length;
      if (this.paginaActualAct > this.totalPaginasAct()) this.paginaActualAct = 1;

      this.ultimaLectura = new Date();
    } catch (err) {
      console.error('Error cargando dashboard:', err);
    } finally {
      this.cargando = false;
      this.cd.markForCheck();
    }
  }

  /** "hace un momento", "hace 12 min", "hace 3 h", "ayer 14:20", "lun 09:05". */
  private tiempoRelativo(fecha: Date): string {
    const seg = Math.max(0, (Date.now() - fecha.getTime()) / 1000);
    if (seg < 60) return 'hace un momento';
    if (seg < 3600) return `hace ${Math.floor(seg / 60)} min`;
    if (seg < 6 * 3600) return `hace ${Math.floor(seg / 3600)} h`;
    const hora = fecha.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' });
    const ayer = new Date(); ayer.setDate(ayer.getDate() - 1);
    if (fecha.toDateString() === new Date().toDateString()) return `hoy ${hora}`;
    if (fecha.toDateString() === ayer.toDateString()) return `ayer ${hora}`;
    return `${fecha.toLocaleDateString('es-EC', { weekday: 'short', day: '2-digit', month: 'short' })} ${hora}`;
  }

  // ── Paginación actividad
  totalPaginasAct(): number {
    return Math.ceil(this.actividadReciente.length / this.itemsPorPaginaAct) || 1;
  }

  obtenerActividadPaginada(): Actividad[] {
    const inicio = (this.paginaActualAct - 1) * this.itemsPorPaginaAct;
    return this.actividadReciente.slice(inicio, inicio + this.itemsPorPaginaAct);
  }

  // ── Paginación alertas
  totalPaginasAle(): number {
    return Math.ceil(this.alertasStock.length / this.itemsPorPaginaAle) || 1;
  }

  obtenerAlertasPaginated(): any[] {
    const inicio = (this.paginaActualAle - 1) * this.itemsPorPaginaAle;
    return this.alertasStock.slice(inicio, inicio + this.itemsPorPaginaAle);
  }

  // ── Navegación
  abrirCategoriaMateriales() {
    this.router.navigate(['/materiales']).catch(err => console.error('Error navegación:', err));
  }

  abrirCategoriaManObra() {
    this.router.navigate(['/mano-de-obra']).catch(err => console.error('Error navegación:', err));
  }

  abrirCategoriaEquipos() {
    this.router.navigate(['/equipos']).catch(err => console.error('Error navegación:', err));
  }
}
