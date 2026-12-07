import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { FasesPresupuestoService } from '../../../core/services/fases-presupuesto.service';
import { NotificacionService } from '../../../core/services/notificacion.service';
import { esSoloLectura } from '../../../core/services/rol';
import { PaginadorComponent } from '../../../shared/components/paginador/paginador';
import { Paginacion } from '../../../shared/components/paginador/paginacion';
import { MontoCortoPipe, exacto } from '../../../shared/utilidades/monto-corto.pipe';
import { FlujoFasesComponent } from '../flujo-fases';
import {
  AvanceFase, EjecucionItem, ItemFase, PresupuestoFase, ResumenEjecucion, hoyISO, infoEstado, resumirEjecucion
} from '../fases';

interface PuntoCurva { fecha: string; real: number; ganado: number; }

/**
 * FASE 3 · CONTROL
 * Partes de avance de la obra: por rubro se registra la cantidad ejecutada y el
 * costo real. Se calcula el avance físico, el avance financiero y la desviación
 * de costos (costo real frente al valor presupuestado de lo ejecutado), y se
 * dibuja la curva S del avance acumulado.
 */
@Component({
  selector: 'app-control-presupuesto',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, PaginadorComponent, MontoCortoPipe, FlujoFasesComponent],
  templateUrl: './control.html',
  styleUrls: ['../../../shared/estilos/pagina-admin.css', '../fases.css']
})
export class ControlPresupuesto implements OnInit {
  private readonly fases = inject(FasesPresupuestoService);
  private readonly notif = inject(NotificacionService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly exacto = exacto;
  readonly infoEstado = infoEstado;
  readonly soloLectura = esSoloLectura();
  readonly pagRubros = new Paginacion(10);
  readonly pagPartes = new Paginacion(5);

  presupuestos: PresupuestoFase[] = [];
  seleccionadoId: number | null = null;
  presupuesto: PresupuestoFase | null = null;
  items: ItemFase[] = [];
  avances: AvanceFase[] = [];
  resumen: ResumenEjecucion | null = null;
  curva: PuntoCurva[] = [];

  cargando = true;
  cargandoDetalle = false;
  error = '';
  busqueda = '';
  soloConAvance = false;

  // Formulario de parte de avance (desplegable)
  formAbierto = false;
  guardando = false;
  form = { itemId: null as number | null, fecha: hoyISO(), cantidad: null as number | null, costoReal: null as number | null, observacion: '' };

  async ngOnInit() {
    const { data, error } = await this.fases.listar(['APROBADO', 'EN_EJECUCION']);
    this.presupuestos = data;
    this.error = error ?? '';
    this.cargando = false;
    const id = Number(this.route.snapshot.queryParamMap.get('id'));
    const inicial = this.presupuestos.find(p => p.id === id) ?? (this.presupuestos.length === 1 ? this.presupuestos[0] : null);
    if (inicial) await this.seleccionar(inicial.id);
    this.cdr.markForCheck();
  }

  async seleccionar(id: number | null) {
    this.seleccionadoId = id;
    this.presupuesto = this.presupuestos.find(p => p.id === id) ?? null;
    this.items = []; this.avances = []; this.resumen = null; this.curva = [];
    this.formAbierto = false;
    this.router.navigate([], { queryParams: { id: id ?? null }, replaceUrl: true });
    if (!this.presupuesto) { this.cdr.markForCheck(); return; }
    this.cargandoDetalle = true;
    this.cdr.markForCheck();
    await this.recargarDetalle();
  }

  private async recargarDetalle() {
    const p = this.presupuesto;
    if (!p) return;
    const [items, av] = await Promise.all([this.fases.items(p.id), this.fases.avances(p.id)]);
    this.items = items;
    this.avances = av.data;
    if (av.error) this.error = av.error;
    this.resumen = resumirEjecucion(this.items, this.avances);
    this.curva = this.armarCurva();
    this.cargandoDetalle = false;
    this.cdr.markForCheck();
  }

  /** Avance acumulado por fecha (curva S): costo real y valor ganado. */
  private armarCurva(): PuntoCurva[] {
    const costoUnit = new Map(this.items.map(i => [i.id, Number(i.costo_unitario) || 0]));
    const porFecha = new Map<string, { real: number; ganado: number }>();
    for (const a of this.avances) {
      const x = porFecha.get(a.fecha) ?? { real: 0, ganado: 0 };
      x.real += Number(a.costo_real) || 0;
      x.ganado += (Number(a.cantidad) || 0) * (costoUnit.get(a.item_id) ?? 0);
      porFecha.set(a.fecha, x);
    }
    let real = 0, ganado = 0;
    return [...porFecha.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([fecha, x]) => {
      real += x.real; ganado += x.ganado;
      return { fecha, real, ganado };
    });
  }

  // ── Curva S (SVG) ──
  readonly ancho = 640;
  readonly alto = 220;
  private readonly margen = { izq: 52, der: 14, arr: 14, aba: 28 };

  private get maxCurva(): number {
    const tope = Math.max(this.resumen?.presupuestado ?? 0, ...this.curva.map(c => Math.max(c.real, c.ganado)));
    return tope > 0 ? tope : 1;
  }
  private x(i: number): number {
    const n = Math.max(1, this.curva.length - 1);
    return this.margen.izq + (this.curva.length === 1 ? (this.ancho - this.margen.izq - this.margen.der) / 2
      : (i / n) * (this.ancho - this.margen.izq - this.margen.der));
  }
  y(v: number): number {
    return this.alto - this.margen.aba - (v / this.maxCurva) * (this.alto - this.margen.arr - this.margen.aba);
  }
  linea(campo: 'real' | 'ganado'): string {
    return this.curva.map((c, i) => `${this.x(i).toFixed(1)},${this.y(c[campo]).toFixed(1)}`).join(' ');
  }
  puntos(campo: 'real' | 'ganado'): { cx: number; cy: number; titulo: string }[] {
    return this.curva.map((c, i) => ({ cx: this.x(i), cy: this.y(c[campo]), titulo: `${c.fecha}: ${exacto(c[campo], '$ ')}` }));
  }
  get etiquetasX(): { x: number; texto: string }[] {
    const paso = Math.max(1, Math.ceil(this.curva.length / 6));
    return this.curva.map((c, i) => ({ x: this.x(i), texto: c.fecha.slice(8, 10) + '/' + c.fecha.slice(5, 7) }))
      .filter((_, i) => i % paso === 0 || i === this.curva.length - 1);
  }
  get lineasY(): { y: number; texto: string }[] {
    return [0, 0.25, 0.5, 0.75, 1].map(f => ({ y: this.y(this.maxCurva * f), texto: this.corto(this.maxCurva * f) }));
  }
  get yPresupuesto(): number { return this.y(this.resumen?.presupuestado ?? 0); }
  get xInicio(): number { return this.margen.izq; }
  get xFin(): number { return this.ancho - this.margen.der; }
  private corto(v: number): string {
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(0) + 'k';
    return v.toFixed(0);
  }

  // ── Tabla de rubros ──
  get filasFiltradas(): EjecucionItem[] {
    const q = this.busqueda.trim().toLowerCase();
    return (this.resumen?.filas ?? []).filter(f =>
      (!this.soloConAvance || f.cantidadEjecutada > 0) &&
      (!q || `${f.item.rubro_codigo} ${f.item.rubro_descripcion}`.toLowerCase().includes(q)));
  }

  get avancesOrdenados(): AvanceFase[] {
    return [...this.avances].sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);
  }

  nombreItem(id: number): string {
    const it = this.items.find(i => i.id === id);
    return it ? `${it.rubro_codigo} · ${it.rubro_descripcion}` : `Rubro #${id}`;
  }

  unidadItem(id: number): string {
    return this.items.find(i => i.id === id)?.unidad_medida || 'u';
  }

  get itemForm(): ItemFase | undefined {
    return this.items.find(i => i.id === this.form.itemId);
  }

  get ejecutadoForm(): EjecucionItem | undefined {
    return this.resumen?.filas.find(f => f.item.id === this.form.itemId);
  }

  get puedeRegistrar(): boolean {
    return !this.soloLectura && !!this.presupuesto && ['APROBADO', 'EN_EJECUCION'].includes(this.presupuesto.estado);
  }

  alternarForm() {
    this.formAbierto = !this.formAbierto;
  }

  /** Abre el formulario con el rubro elegido desde la tabla. */
  registrarEn(f: EjecucionItem) {
    this.form = { itemId: f.item.id, fecha: hoyISO(), cantidad: null, costoReal: null, observacion: '' };
    this.formAbierto = true;
    setTimeout(() => document.querySelector('.form-avance')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  }

  /** Sugiere el costo real = cantidad × costo unitario del APU (editable). */
  sugerirCosto() {
    const it = this.itemForm;
    if (it && this.form.cantidad != null && this.form.cantidad > 0) {
      this.form.costoReal = Math.round(this.form.cantidad * Number(it.costo_unitario) * 100) / 100;
    }
  }

  async guardarAvance() {
    const p = this.presupuesto, it = this.itemForm, f = this.form;
    if (!p || !it) { this.notif.advertencia('Seleccione el rubro ejecutado.'); return; }
    if (!f.fecha) { this.notif.advertencia('Indique la fecha del parte de avance.'); return; }
    if (f.fecha > hoyISO()) { this.notif.advertencia('La fecha no puede ser futura.'); return; }
    const cantidad = Number(f.cantidad);
    const costo = Number(f.costoReal);
    if (!(cantidad > 0)) { this.notif.advertencia('La cantidad ejecutada debe ser mayor a 0.'); return; }
    if (isNaN(costo) || costo < 0) { this.notif.advertencia('El costo real no es válido.'); return; }

    const ej = this.ejecutadoForm;
    const nuevoTotal = (ej?.cantidadEjecutada ?? 0) + cantidad;
    if (nuevoTotal > Number(it.cantidad) &&
        !confirm(`Con este avance se ejecutan ${nuevoTotal} ${it.unidad_medida || 'u'} de ${it.cantidad} presupuestadas.\n¿Registrar el excedente como obra adicional?`)) {
      return;
    }

    this.guardando = true;
    this.cdr.markForCheck();
    const error = await this.fases.registrarAvance(p, it, { fecha: f.fecha, cantidad, costo_real: costo, observacion: f.observacion.trim() });
    this.guardando = false;
    if (error) { this.notif.error(error); this.cdr.markForCheck(); return; }
    this.notif.exito('Avance registrado.');
    if (p.estado === 'APROBADO') { p.estado = 'EN_EJECUCION'; p.fecha_inicio_ejecucion = f.fecha; }
    this.form = { itemId: f.itemId, fecha: f.fecha, cantidad: null, costoReal: null, observacion: '' };
    await this.recargarDetalle();
  }

  async eliminarAvance(a: AvanceFase) {
    const p = this.presupuesto;
    if (!p || !confirm(`¿Eliminar el parte del ${a.fecha} (${a.cantidad} ${this.unidadItem(a.item_id)})?`)) return;
    const error = await this.fases.eliminarAvance(p, a);
    if (error) { this.notif.error(error); return; }
    this.notif.exito('Parte de avance eliminado.');
    await this.recargarDetalle();
  }

  claseDesviacion(v: number): string {
    if (Math.abs(v) < 0.005) return 'chip--info';
    return v > 0 ? 'chip--peligro' : 'chip--ok';
  }

  irACierre() {
    if (this.presupuesto) this.router.navigate(['/presupuesto/cierre'], { queryParams: { id: this.presupuesto.id } });
  }
}
