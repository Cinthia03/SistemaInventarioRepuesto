import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { FasesPresupuestoService } from '../../../core/services/fases-presupuesto.service';
import { NotificacionService } from '../../../core/services/notificacion.service';
import { esSoloLectura } from '../../../core/services/rol';
import { MontoCortoPipe, exacto } from '../../../shared/utilidades/monto-corto.pipe';
import { PresupuestoFase, hoyISO, infoEstado } from '../fases';
import {
  Capitulo, Mes, SEMANAS_POR_MES, activa, calcularMeses, construirCapitulos, fechaFin,
  semanasObra, semanasVisibles, sugerir, valorSemanal
} from './cronograma-calculo';
import { exportarCronogramaExcel, imprimirCronograma } from './cronograma-reporte';

/**
 * CRONOGRAMA VALORADO
 * Programa en el tiempo los capítulos del presupuesto (semana de inicio y
 * duración) y reparte su monto por semanas; abajo resume el flujo de dinero
 * por mes (directo, indirectos, total, parcial y acumulado), igual que la hoja
 * CRONOGRAMA del Excel de la empresa.
 * Se edita mientras el presupuesto está en elaboración o rechazado; aprobado
 * queda de solo lectura (para cambiarlo se crea una copia).
 */
@Component({
  selector: 'app-cronograma-presupuesto',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, MontoCortoPipe],
  templateUrl: './cronograma.html',
  styleUrls: ['../../../shared/estilos/pagina-admin.css', '../fases.css', './cronograma.css']
})
export class CronogramaPresupuesto implements OnInit {
  private readonly fases = inject(FasesPresupuestoService);
  private readonly notif = inject(NotificacionService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly exacto = exacto;
  readonly infoEstado = infoEstado;
  readonly activa = activa;
  readonly valorSemanal = valorSemanal;
  readonly soloLectura = esSoloLectura();

  presupuestos: PresupuestoFase[] = [];
  seleccionadoId: number | null = null;
  presupuesto: PresupuestoFase | null = null;

  capitulos: Capitulo[] = [];
  meses: Mes[] = [];
  semanas: number[] = [];
  inicio = hoyISO();
  abiertos = new Set<string>();

  cargando = true;
  cargandoDetalle = false;
  guardando = false;
  cambios = false;
  /** El presupuesto aún no tenía cronograma guardado: se muestra una sugerencia. */
  esSugerido = false;
  error = '';

  async ngOnInit() {
    const { data, error } = await this.fases.listar();
    this.presupuestos = data;
    this.error = error ?? '';
    this.cargando = false;
    const id = Number(this.route.snapshot.queryParamMap.get('id'));
    const inicial = this.presupuestos.find(p => p.id === id);
    if (inicial) await this.seleccionar(inicial.id);
    this.cdr.markForCheck();
  }

  async seleccionar(id: number | null) {
    if (this.cambios && !confirm('Hay cambios sin guardar en el cronograma. ¿Descartarlos?')) {
      this.cdr.markForCheck();
      return;
    }
    this.seleccionadoId = id;
    this.presupuesto = this.presupuestos.find(p => p.id === id) ?? null;
    this.capitulos = [];
    this.cambios = false;
    this.abiertos.clear();
    this.router.navigate([], { queryParams: { id: id ?? null }, replaceUrl: true });
    const p = this.presupuesto;
    if (!p) { this.cdr.markForCheck(); return; }

    this.cargandoDetalle = true;
    this.cdr.markForCheck();
    const r = await this.fases.datosCronograma(p.id);
    this.error = r.error ?? '';
    this.capitulos = construirCapitulos(r.items, r.programacion);
    this.esSugerido = !r.programacion.length && this.capitulos.length > 0;
    this.inicio = p.cronograma_inicio || p.fecha_presupuesto || hoyISO();
    this.recalcular();
    this.cargandoDetalle = false;
    this.cdr.markForCheck();
  }

  /** Editable solo en elaboración o rechazado y con un rol que puede escribir. */
  get editable(): boolean {
    const e = this.presupuesto?.estado;
    return !this.soloLectura && (e === 'BORRADOR' || e === 'RECHAZADO');
  }

  recalcular() {
    this.semanas = Array.from({ length: semanasVisibles(this.capitulos) }, (_, i) => i + 1);
    this.meses = calcularMeses(this.capitulos, Number(this.presupuesto?.porcentaje_indirecto) || 0, this.inicio);
  }

  /** Valida y aplica un cambio de inicio o duración. */
  cambiar(c: Capitulo, campo: 'inicio' | 'duracion', valor: number) {
    const v = Math.max(1, Math.min(260, Math.round(Number(valor) || 1)));
    c[campo] = v;
    this.marcarCambio();
  }

  /** Clic en una semana: el capítulo empieza esa semana (conserva su duración). */
  empezarEn(c: Capitulo, semana: number) {
    if (!this.editable || c.inicio === semana) return;
    c.inicio = semana;
    this.marcarCambio();
  }

  cambiarInicioObra(v: string) {
    this.inicio = v;
    this.marcarCambio();
  }

  sugerirProgramacion() {
    if (!confirm('Se reemplazará la programación actual por una sugerida (capítulos escalonados de 4 semanas). ¿Continuar?')) return;
    sugerir(this.capitulos);
    this.marcarCambio();
  }

  private marcarCambio() {
    this.cambios = true;
    this.recalcular();
    this.cdr.markForCheck();
  }

  async guardar() {
    const p = this.presupuesto;
    if (!p || !this.editable) return;
    if (!this.inicio) { this.notif.advertencia('Indique la fecha de inicio de la obra.'); return; }
    this.guardando = true;
    this.cdr.markForCheck();
    const error = await this.fases.guardarCronograma(p, this.inicio, this.capitulos);
    this.guardando = false;
    if (error) { this.notif.error(error); this.cdr.markForCheck(); return; }
    p.cronograma_inicio = this.inicio;
    this.cambios = false;
    this.esSugerido = false;
    this.notif.exito('Cronograma guardado.');
    this.cdr.markForCheck();
  }

  alternar(c: Capitulo) {
    if (this.abiertos.has(c.grupo)) this.abiertos.delete(c.grupo);
    else this.abiertos.add(c.grupo);
  }

  desplegarTodos() { this.capitulos.forEach(c => this.abiertos.add(c.grupo)); }
  recogerTodos() { this.abiertos.clear(); }

  // ── Datos derivados para la vista ──
  get directoTotal(): number { return this.capitulos.reduce((s, c) => s + c.monto, 0); }
  get indirectoTotal(): number { return this.directoTotal * (Number(this.presupuesto?.porcentaje_indirecto) || 0); }
  get granTotal(): number { return this.directoTotal + this.indirectoTotal; }
  get duracionObra(): number { return semanasObra(this.capitulos); }
  get fechaFin(): string | null { return fechaFin(this.inicio, this.duracionObra); }
  get pctIndirecto(): number { return (Number(this.presupuesto?.porcentaje_indirecto) || 0) * 100; }

  /** Semana con la que empieza cada mes (para dibujar el borde entre meses). */
  inicioDeMes(semana: number): boolean { return semana % SEMANAS_POR_MES === 1; }
  semanaDelMes(semana: number): number { return ((semana - 1) % SEMANAS_POR_MES) + 1; }

  tituloCelda(c: Capitulo, semana: number): string {
    return activa(c, semana) ? `${c.nombre} · semana ${semana}: ${exacto(valorSemanal(c), '$ ')}` : (this.editable ? `Empezar en la semana ${semana}` : '');
  }

  // ── Exportar ──
  exportar() {
    if (this.presupuesto) exportarCronogramaExcel(this.presupuesto, this.capitulos, this.meses, this.inicio);
  }

  imprimir() {
    if (this.presupuesto) imprimirCronograma(this.presupuesto, this.capitulos, this.meses, this.inicio);
  }
}
