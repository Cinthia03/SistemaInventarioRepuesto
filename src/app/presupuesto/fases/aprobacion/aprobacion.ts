import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { Router } from '@angular/router';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { FasesPresupuestoService } from '../../../core/services/fases-presupuesto.service';
import { NotificacionService } from '../../../core/services/notificacion.service';
import { esSoloLectura } from '../../../core/services/rol';
import { PaginadorComponent } from '../../../shared/components/paginador/paginador';
import { Paginacion } from '../../../shared/components/paginador/paginacion';
import { MontoCortoPipe, exacto } from '../../../shared/utilidades/monto-corto.pipe';
import { FlujoFasesComponent } from '../flujo-fases';
import { EstadoPresupuesto, ItemFase, PresupuestoFase, infoEstado } from '../fases';

type Pestana = 'pendientes' | 'rechazados' | 'aprobados' | 'todos';

const ESTADOS_PESTANA: Record<Pestana, EstadoPresupuesto[] | null> = {
  pendientes: ['BORRADOR'],
  rechazados: ['RECHAZADO'],
  aprobados: ['APROBADO', 'EN_EJECUCION', 'CERRADO'],
  todos: null
};

/** Resumen de rubros de un presupuesto por sistema. */
interface ResumenSistema {
  sistema: string;
  rubros: number;
  total: number;
}

/**
 * FASE 2 · APROBACIÓN
 * Revisión del presupuesto elaborado: se aprueba (queda bloqueado para edición
 * y habilitado para Control) o se rechaza con un motivo (vuelve a Elaboración).
 */
@Component({
  selector: 'app-aprobacion-presupuesto',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, PaginadorComponent, MontoCortoPipe, FlujoFasesComponent],
  templateUrl: './aprobacion.html',
  styleUrls: ['../../../shared/estilos/pagina-admin.css', '../fases.css']
})
export class AprobacionPresupuesto implements OnInit {
  private readonly fases = inject(FasesPresupuestoService);
  private readonly notif = inject(NotificacionService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly router = inject(Router);

  readonly exacto = exacto;
  readonly infoEstado = infoEstado;
  readonly soloLectura = esSoloLectura();
  readonly pag = new Paginacion();

  presupuestos: PresupuestoFase[] = [];
  cargando = true;
  error = '';
  pestana: Pestana = 'pendientes';
  busqueda = '';

  seleccionado: PresupuestoFase | null = null;
  items: ItemFase[] = [];
  resumen: ResumenSistema[] = [];
  cargandoDetalle = false;
  observacion = '';
  procesando = false;

  async ngOnInit() {
    await this.cargar();
  }

  async cargar() {
    this.cargando = true;
    const { data, error } = await this.fases.listar();
    this.presupuestos = data;
    this.error = error ?? '';
    this.cargando = false;
    if (this.seleccionado) {
      this.seleccionado = this.presupuestos.find(p => p.id === this.seleccionado!.id) ?? null;
    }
    this.cdr.markForCheck();
  }

  contar(p: Pestana): number {
    const est = ESTADOS_PESTANA[p];
    return est ? this.presupuestos.filter(x => est.includes(x.estado)).length : this.presupuestos.length;
  }

  get filtrados(): PresupuestoFase[] {
    const est = ESTADOS_PESTANA[this.pestana];
    const q = this.busqueda.trim().toLowerCase();
    return this.presupuestos.filter(p =>
      (!est || est.includes(p.estado)) &&
      (!q || `${p.nombre} ${p.numero_tramite ?? ''}`.toLowerCase().includes(q)));
  }

  get montoPendiente(): number {
    return this.presupuestos.filter(p => p.estado === 'BORRADOR').reduce((s, p) => s + Number(p.total || 0), 0);
  }

  cambiarPestana(p: Pestana) {
    this.pestana = p;
    this.pag.reiniciar();
  }

  async ver(p: PresupuestoFase) {
    this.seleccionado = p;
    this.observacion = '';
    this.cargandoDetalle = true;
    this.cdr.markForCheck();
    this.items = await this.fases.items(p.id);
    const m = new Map<string, ResumenSistema>();
    for (const it of this.items) {
      const r = m.get(it.categoria_nombre) ?? { sistema: it.categoria_nombre, rubros: 0, total: 0 };
      r.rubros++;
      r.total += Number(it.total) || 0;
      m.set(it.categoria_nombre, r);
    }
    this.resumen = [...m.values()];
    this.cargandoDetalle = false;
    this.cdr.markForCheck();
    setTimeout(() => document.querySelector('.detalle-fase')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  cerrarDetalle() {
    this.seleccionado = null;
  }

  get puedeDecidir(): boolean {
    return !this.soloLectura && !!this.seleccionado && ['BORRADOR', 'RECHAZADO'].includes(this.seleccionado.estado);
  }

  async aprobar() {
    const p = this.seleccionado;
    if (!p) return;
    if (!this.items.length) { this.notif.advertencia('El presupuesto no tiene rubros: no se puede aprobar.'); return; }
    if (!confirm(`¿Aprobar el presupuesto "${p.nombre}" por ${exacto(Number(p.total), '$ ')}?\nUna vez aprobado no cambia de estado ni se edita; para ajustarlo se crea una copia.`)) return;
    await this.ejecutar(() => this.fases.aprobar(p, this.observacion.trim()), 'Presupuesto aprobado. Ya puede registrar avances en Control.');
  }

  async rechazar() {
    const p = this.seleccionado;
    if (!p) return;
    const motivo = this.observacion.trim();
    if (motivo.length < 5) { this.notif.advertencia('Escriba el motivo del rechazo en Observaciones (mínimo 5 caracteres).'); return; }
    await this.ejecutar(() => this.fases.rechazar(p, motivo), 'Presupuesto rechazado. Se puede corregir en Elaboración.');
  }

  /** Aprobado = documento cerrado: se ajusta creando una copia (nueva versión en elaboración). */
  get puedeCopiar(): boolean {
    return !this.soloLectura && !!this.seleccionado && ['APROBADO', 'EN_EJECUCION', 'CERRADO'].includes(this.seleccionado.estado);
  }

  async copiar() {
    const p = this.seleccionado;
    if (!p) return;
    if (!confirm(`Se creará una copia de "${p.nombre}" con sus rubros y cantidades, en estado "En elaboración".\nEl presupuesto aprobado no cambia. ¿Continuar?`)) return;
    this.procesando = true;
    this.cdr.markForCheck();
    const r = await this.fases.copiar(p);
    this.procesando = false;
    if (r.error || !r.id) { this.notif.error(r.error || 'No se pudo crear la copia.'); this.cdr.markForCheck(); return; }
    this.notif.exito('Copia creada. Ajústela en Elaboración y vuelva a enviarla a aprobación.');
    this.router.navigate(['/presupuesto'], { queryParams: { editar: r.id } });
  }

  /** "v2 · copia de #15" para identificar las versiones. */
  textoVersion(p: PresupuestoFase): string {
    return p.presupuesto_origen_id ? `Versión ${p.version ?? 2} · copia de #${p.presupuesto_origen_id}` : '';
  }

  private async ejecutar(accion: () => Promise<string | null>, ok: string) {
    this.procesando = true;
    this.cdr.markForCheck();
    const error = await accion();
    this.procesando = false;
    if (error) this.notif.error(error);
    else {
      this.notif.exito(ok);
      this.observacion = '';
      await this.cargar();
    }
    this.cdr.markForCheck();
  }

  costoM2(p: PresupuestoFase): number {
    return Number(p.area_construccion) > 0 ? Number(p.total) / Number(p.area_construccion) : 0;
  }
}
