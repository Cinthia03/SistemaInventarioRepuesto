import { ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, Output, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { ModelosPredictivosService } from '../../../core/services/modelos-predictivos.service';
import { descargarCsv, hoyIso } from '../../utilidades/exportar';
import {
  COMPONENTES,
  Componente,
  Escenario,
  LineaEscenario,
  ResultadoEscenario,
  ResultadoLinea,
  TendenciaMercado,
  calcularEscenario,
  calcularTendencia,
  composicionGlobal,
  escenarioBase,
  propuestasSugeridas,
  r2,
  signo,
} from '../../../presupuesto/escenarios';

type Pantalla = 'menu' | 'propuestas' | 'detalle' | 'personalizado' | 'analisis' | 'ayuda';

interface Recomendacion {
  icono: string;
  texto: string;
}

/**
 * Asistente virtual de Presupuestos.
 * Genera varias propuestas del presupuesto ante alzas o bajas de precios,
 * ajustes salariales, desperdicio, imprevistos o la tendencia del mercado,
 * las compara con el presupuesto actual y permite aplicar la elegida.
 * Todo el cálculo se hace en el navegador (ver presupuesto/escenarios.ts).
 */
@Component({
  selector: 'app-asistente-presupuesto',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule],
  templateUrl: './asistente-presupuesto.html',
  styleUrls: ['../asistente-inventario/asistente-inventario.css', './asistente-presupuesto.css']
})
export class AsistentePresupuestoComponent implements OnChanges {
  private readonly predictivos = inject(ModelosPredictivosService);
  private readonly cdr = inject(ChangeDetectorRef);

  /** Rubros incluidos en el presupuesto, con sus valores base. */
  @Input() lineas: LineaEscenario[] = [];
  /** % de indirectos del presupuesto base (20 = 20 %). */
  @Input() indirectos = 20;
  @Input() proyecto = '';
  /** Nombre de la propuesta aplicada en la pantalla (null = ninguna). */
  @Input() escenarioAplicado: string | null = null;

  @Output() aplicar = new EventEmitter<Escenario>();
  @Output() restaurar = new EventEmitter<void>();

  readonly componentes = COMPONENTES;
  readonly nombreAsistente = 'Sofía';
  readonly signo = signo;

  abierto = false;
  pantalla: Pantalla = 'menu';

  /** Plazo estimado de la obra, para proyectar la tendencia del mercado. */
  meses = 3;
  tendencia: TendenciaMercado | null = null;
  cargandoTendencia = false;
  private tendenciaCargada = false;

  propuestasPropias: Escenario[] = [];
  resultados: ResultadoEscenario[] = [];
  seleccionado: ResultadoEscenario | null = null;

  personal: Escenario = this.nuevoPersonal();
  private personalEditado = false;
  resPersonal: ResultadoEscenario | null = null;
  avisoAplicado = '';

  ngOnChanges(): void {
    this.recalcular();
  }

  // ── Abrir / navegar ──────────────────────────
  toggle(): void {
    this.abierto = !this.abierto;
    if (this.abierto) this.cargarTendencia();
  }

  cerrar(): void {
    this.abierto = false;
  }

  irA(p: Pantalla): void {
    this.pantalla = p;
    this.avisoAplicado = '';
    if (p === 'personalizado') {
      if (!this.personalEditado) this.reiniciarPersonal();
      else this.recalcularPersonal();
    }
  }

  verDetalle(r: ResultadoEscenario): void {
    this.seleccionado = r;
    this.pantalla = 'detalle';
    this.avisoAplicado = '';
  }

  get hayRubros(): boolean {
    return this.lineas.length > 0;
  }

  get base(): ResultadoEscenario | undefined {
    return this.resultados.find(r => r.escenario.id === 'base');
  }

  // ── Cálculos ─────────────────────────────────
  recalcular(): void {
    const escenarios = [
      ...propuestasSugeridas(this.indirectos, this.tendencia, this.meses),
      ...this.propuestasPropias.map(p => ({ ...p })),
    ];
    this.resultados = escenarios.map(e => calcularEscenario(this.lineas, e, this.indirectos));
    if (this.seleccionado) {
      this.seleccionado = this.resultados.find(r => r.escenario.id === this.seleccionado!.escenario.id) ?? null;
      if (!this.seleccionado && this.pantalla === 'detalle') this.pantalla = 'propuestas';
    }
    this.recalcularPersonal();
  }

  recalcularPersonal(): void {
    this.resPersonal = calcularEscenario(this.lineas, this.personal, this.indirectos);
  }

  cambiarMeses(valor: number): void {
    this.meses = Math.min(36, Math.max(1, Math.round(Number(valor) || 1)));
    this.recalcular();
  }

  /** Lee el historial de precios del inventario (una sola vez por sesión del componente). */
  private async cargarTendencia(): Promise<void> {
    if (this.tendenciaCargada || this.cargandoTendencia) return;
    this.cargandoTendencia = true;
    try {
      const [m, o, e] = await Promise.all([
        this.leer('materiales'), this.leer('mano_obra'), this.leer('equipos')
      ]);
      this.tendencia = calcularTendencia({ materiales: m, mano_obra: o, equipos: e });
      this.tendenciaCargada = true;
      this.recalcular();
    } catch {
      this.tendencia = null;
    } finally {
      this.cargandoTendencia = false;
      this.cdr.markForCheck();
    }
  }

  private leer(tipo: 'materiales' | 'mano_obra' | 'equipos'): Promise<{ codigo: string; fecha: string; precio: number }[]> {
    return new Promise(resolve => {
      this.predictivos.obtenerHistorialCompleto(tipo).subscribe({
        next: ({ data }: any) => resolve(data ?? []),
        error: () => resolve([])
      });
    });
  }

  get hayTendencia(): boolean {
    const t = this.tendencia;
    return !!t && (t.materiales !== null || t.manoObra !== null || t.equipos !== null);
  }

  // ── Comparativo ──────────────────────────────
  get maxTotal(): number {
    return Math.max(1, ...this.resultados.map(r => r.total));
  }

  ancho(total: number): number {
    return Math.max(2, (total / this.maxTotal) * 100);
  }

  get masEconomica(): ResultadoEscenario | null {
    return this.resultados.length ? this.resultados.reduce((a, b) => (b.total < a.total ? b : a)) : null;
  }

  get masCostosa(): ResultadoEscenario | null {
    return this.resultados.length ? this.resultados.reduce((a, b) => (b.total > a.total ? b : a)) : null;
  }

  /** Rubros cuyo total cambia más en la propuesta seleccionada. */
  rubrosAfectados(r: ResultadoEscenario): { linea: LineaEscenario; base: number; nuevo: number; dif: number }[] {
    const porKey = new Map(this.lineas.map(l => [l.key, l]));
    return r.lineas
      .map(x => ({ linea: porKey.get(x.key)!, base: x.totalBase, nuevo: x.total, dif: r2(x.total - x.totalBase) }))
      .filter(x => x.linea && x.dif !== 0)
      .sort((a, b) => Math.abs(b.dif) - Math.abs(a.dif))
      .slice(0, 6);
  }

  variacionesTexto(e: Escenario): string {
    const partes = COMPONENTES
      .filter(c => e.variaciones[c.clave])
      .map(c => `${c.nombre} ${signo(e.variaciones[c.clave])} %`);
    if (e.cantidades) partes.push(`Cantidades ${signo(e.cantidades)} %`);
    if (e.imprevistos) partes.push(`Imprevistos ${signo(e.imprevistos)} %`);
    if (e.indirectos !== this.indirectos) partes.push(`Indirectos ${e.indirectos} %`);
    return partes.join(' · ') || 'Sin variaciones';
  }

  // ── Análisis del presupuesto ─────────────────
  get composicion(): { clave: Componente; nombre: string; icono: string; valor: number; pct: number }[] {
    const comp = composicionGlobal(this.lineas);
    const total = COMPONENTES.reduce((s, c) => s + comp[c.clave], 0);
    return COMPONENTES.map(c => ({ ...c, valor: r2(comp[c.clave]), pct: total > 0 ? Math.round((comp[c.clave] / total) * 1000) / 10 : 0 }));
  }

  get rubrosSinDesglose(): number {
    return this.lineas.filter(l => !l.composicion).length;
  }

  get rubrosSinPrecio(): number {
    return this.lineas.filter(l => !(l.precioUnitario > 0)).length;
  }

  get rubrosPrincipales(): { linea: LineaEscenario; total: number; pct: number }[] {
    const base = this.base;
    const directo = base?.directo || 0;
    return this.lineas
      .map(l => ({ linea: l, total: r2(l.cantidad * l.precioUnitario) }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 5)
      .map(x => ({ ...x, pct: directo > 0 ? Math.round((x.total / directo) * 1000) / 10 : 0 }));
  }

  /** Cuánto sube el total con +1 % en cada componente. */
  get sensibilidad(): { nombre: string; icono: string; valor: number }[] {
    const base = escenarioBase(this.indirectos);
    const t0 = calcularEscenario(this.lineas, base, this.indirectos).total;
    return COMPONENTES.map(c => {
      const e: Escenario = { ...base, variaciones: { ...base.variaciones, [c.clave]: 1 } };
      return { nombre: c.nombre, icono: c.icono, valor: r2(calcularEscenario(this.lineas, e, this.indirectos).total - t0) };
    });
  }

  get recomendaciones(): Recomendacion[] {
    const recs: Recomendacion[] = [];
    const comp = this.composicion;
    const mat = comp.find(c => c.clave === 'materiales')!;
    const mo = comp.find(c => c.clave === 'manoObra')!;

    if (mat.pct >= 50) {
      recs.push({ icono: 'inventory', texto: `Los materiales representan el ${mat.pct} % del costo directo. Conviene cotizar con varios proveedores, comprar por volumen o asegurar precios antes de iniciar la obra.` });
    }
    if (mo.pct >= 35) {
      recs.push({ icono: 'engineering', texto: `La mano de obra pesa el ${mo.pct} %. Un ajuste salarial impacta mucho: revise la propuesta "Ajuste salarial" antes de cerrar el precio.` });
    }
    if (this.hayTendencia && (this.tendencia!.materiales ?? 0) > 0.5) {
      recs.push({ icono: 'trending_up', texto: `El historial muestra materiales al alza (${signo(this.tendencia!.materiales!)} % mensual). Para una obra de ${this.meses} meses considere la propuesta de tendencia del mercado o un margen de imprevistos.` });
    }
    if (this.hayTendencia && (this.tendencia!.materiales ?? 0) < -0.5) {
      recs.push({ icono: 'trending_down', texto: `Los materiales vienen bajando (${signo(this.tendencia!.materiales!)} % mensual): puede ser buen momento para negociar o fijar precios.` });
    }
    if (!this.hayTendencia) {
      recs.push({ icono: 'query_stats', texto: 'Aún no hay historial de precios suficiente. Registre puntos en Procesos > Modelos predictivos para que pueda proyectar la tendencia del mercado.' });
    }
    if (this.indirectos < 15) {
      recs.push({ icono: 'percent', texto: `Los indirectos están en ${this.indirectos} %, un valor bajo. Verifique que cubran administración, utilidad y gastos generales.` });
    } else if (this.indirectos > 30) {
      recs.push({ icono: 'percent', texto: `Los indirectos están en ${this.indirectos} %, un valor alto que puede restar competitividad a la oferta.` });
    }
    if (this.rubrosSinPrecio > 0) {
      recs.push({ icono: 'error_outline', texto: `${this.rubrosSinPrecio} rubro(s) tienen precio unitario 0: el total está subestimado. Calcule su APU o ingrese el precio.` });
    }
    if (this.rubrosSinDesglose > 0) {
      recs.push({ icono: 'info', texto: `${this.rubrosSinDesglose} rubro(s) no tienen desglose de APU; en las propuestas se ajustan con el promedio ponderado del presupuesto.` });
    }
    const top = this.rubrosPrincipales[0];
    if (top && top.pct >= 25) {
      recs.push({ icono: 'priority_high', texto: `"${top.linea.descripcion}" concentra el ${top.pct} % del costo directo: revise bien su cantidad y su APU.` });
    }
    return recs;
  }

  // ── Propuesta personalizada ──────────────────
  private nuevoPersonal(): Escenario {
    return {
      ...escenarioBase(this.indirectos),
      id: 'personal', nombre: 'Mi propuesta', icono: 'tune', tono: 'mixto',
      descripcion: 'Propuesta armada con tus propias variaciones.',
    };
  }

  reiniciarPersonal(): void {
    this.personal = this.nuevoPersonal();
    this.personalEditado = false;
    this.recalcularPersonal();
  }

  /** Cada cambio en el formulario actualiza la vista previa al instante. */
  editarPersonal(): void {
    this.personalEditado = true;
    this.recalcularPersonal();
  }

  guardarPersonal(): void {
    const nombre = (this.personal.nombre || '').trim() || `Propuesta ${this.propuestasPropias.length + 1}`;
    const e: Escenario = {
      ...this.personal,
      variaciones: { ...this.personal.variaciones },
      id: 'propia-' + Date.now(),
      nombre,
      descripcion: this.variacionesTexto(this.personal),
    };
    this.propuestasPropias = [...this.propuestasPropias, e];
    this.recalcular();
    this.reiniciarPersonal();
    this.pantalla = 'propuestas';
  }

  quitarPropia(r: ResultadoEscenario, ev: Event): void {
    ev.stopPropagation();
    this.propuestasPropias = this.propuestasPropias.filter(p => p.id !== r.escenario.id);
    this.recalcular();
  }

  esPropia(r: ResultadoEscenario): boolean {
    return r.escenario.id.startsWith('propia-');
  }

  // ── Acciones ─────────────────────────────────
  aplicarResultado(r: ResultadoEscenario): void {
    if (r.escenario.id === 'base') {
      this.restaurar.emit();
      this.avisoAplicado = 'Se restauraron los precios y cantidades originales.';
      return;
    }
    this.aplicar.emit(r.escenario);
    this.avisoAplicado = `Apliqué "${r.escenario.nombre}" al presupuesto. Revisa el total y guárdalo si te sirve.`;
  }

  aplicarPersonal(): void {
    if (!this.resPersonal) return;
    this.aplicar.emit({ ...this.personal, variaciones: { ...this.personal.variaciones }, id: 'personal' });
    this.avisoAplicado = `Apliqué "${this.personal.nombre || 'Mi propuesta'}" al presupuesto.`;
  }

  exportarComparativo(): void {
    descargarCsv(`propuestas-presupuesto-${hoyIso()}`, [
      { titulo: 'Propuesta', valor: (r: ResultadoEscenario) => r.escenario.nombre },
      { titulo: 'Materiales %', valor: r => r.escenario.variaciones.materiales },
      { titulo: 'Mano de obra %', valor: r => r.escenario.variaciones.manoObra },
      { titulo: 'Equipos %', valor: r => r.escenario.variaciones.equipos },
      { titulo: 'Transporte %', valor: r => r.escenario.variaciones.transporte },
      { titulo: 'Cantidades %', valor: r => r.escenario.cantidades },
      { titulo: 'Indirectos %', valor: r => r.escenario.indirectos },
      { titulo: 'Imprevistos %', valor: r => r.escenario.imprevistos },
      { titulo: 'Costo directo', valor: r => r.directo.toFixed(2) },
      { titulo: 'Costo indirecto', valor: r => r.indirecto.toFixed(2) },
      { titulo: 'Total', valor: r => r.total.toFixed(2) },
      { titulo: 'Diferencia vs actual', valor: r => r.diferencia.toFixed(2) },
      { titulo: 'Diferencia %', valor: r => r.diferenciaPct.toFixed(2) },
    ], this.resultados);
  }

  exportarDetalle(r: ResultadoEscenario): void {
    const porKey = new Map(this.lineas.map(l => [l.key, l]));
    descargarCsv(`propuesta-${r.escenario.id}-${hoyIso()}`, [
      { titulo: 'Código', valor: (x: ResultadoLinea) => porKey.get(x.key)?.codigo },
      { titulo: 'Descripción', valor: x => porKey.get(x.key)?.descripcion },
      { titulo: 'Unidad', valor: x => porKey.get(x.key)?.unidad },
      { titulo: 'Cantidad actual', valor: x => porKey.get(x.key)?.cantidad },
      { titulo: 'P.U. actual', valor: x => porKey.get(x.key)?.precioUnitario.toFixed(2) },
      { titulo: 'Cantidad propuesta', valor: x => x.cantidad },
      { titulo: 'P.U. propuesto', valor: x => x.precioUnitario.toFixed(2) },
      { titulo: 'Total actual', valor: x => x.totalBase.toFixed(2) },
      { titulo: 'Total propuesto', valor: x => x.total.toFixed(2) },
    ], r.lineas);
  }
}
