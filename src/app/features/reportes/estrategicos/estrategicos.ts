import { Component, OnInit, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { SupabaseService } from '../../../core/services/supabase.service';
import { ModelosPredictivosService } from '../../../core/services/modelos-predictivos.service';
import { hoyIso } from '../../../shared/utilidades/exportar';
import { DefinicionReporte, exportarExcel, imprimirReporte } from '../../../shared/utilidades/reporte';
import { MontoCortoPipe, abreviar, exacto } from '../../../shared/utilidades/monto-corto.pipe';
import { leerTodo } from '../../../shared/utilidades/supabase-todo';
import { TendenciaMercado, calcularTendencia } from '../../../presupuesto/escenarios';

/**
 * REPORTES ESTRATÉGICOS
 * Indicadores para la gerencia y la toma de decisiones:
 *  - Evolución y crecimiento del monto presupuestado (período vs. período anterior)
 *  - Costo promedio por m² y distribución del presupuesto por sistema
 *  - Análisis ABC (Pareto) del inventario y concentración del valor
 *  - Materiales más demandados por los presupuestos
 *  - Tendencia de precios (historial de inventario)
 *  - Hallazgos y recomendaciones generados automáticamente
 */

export interface Barra {
  etiqueta: string;
  valor: number;
  detalle?: string;
  pct?: number;
  cantidad?: number;
}

interface Kpi {
  icono: string;
  clase: string;
  valor: string;
  exacto?: string;
  etiqueta: string;
  variacion?: number | null;
}

interface ClaseAbc {
  clase: 'A' | 'B' | 'C';
  descripcion: string;
  items: number;
  pctItems: number;
  valor: number;
  pctValor: number;
}

interface Hallazgo {
  icono: string;
  tono: 'ok' | 'alerta' | 'info';
  texto: string;
}

/** El costo directo del APU se guarda en cada rubro (costo_directo_total). */
const SISTEMAS = [
  { tabla: 'rubros', nombre: 'Obra gris' },
  { tabla: 'acabados_rubros', nombre: 'Acabados' },
  { tabla: 'hidraulico_rubros', nombre: 'Hidráulico sanitario' },
  { tabla: 'electrico_rubros', nombre: 'Instalaciones eléctricas' }
];

const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

@Component({
  selector: 'app-reportes-estrategicos',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, MontoCortoPipe],
  templateUrl: './estrategicos.html',
  styleUrls: ['../../../shared/estilos/pagina-admin.css', './estrategicos.css']
})
export class ReportesEstrategicosComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly db = inject(SupabaseService).supabase;
  private readonly predictivos = inject(ModelosPredictivosService);

  readonly abreviar = abreviar;
  readonly exacto = exacto;
  readonly periodos = [3, 6, 12, 24];

  cargando = true;
  error = '';
  readonly fechaReporte = new Date();
  meses = 12;

  // Datos crudos
  private materiales: any[] = [];
  private equipos: any[] = [];
  private presupuestos: any[] = [];
  private items: any[] = [];
  private consumo: any[] = [];
  private apus: any[][] = [];
  tendencia: TendenciaMercado | null = null;

  // Indicadores
  kpis: Kpi[] = [];
  valorMateriales = 0;
  valorEquipos = 0;
  pctStockSaludable = 0;
  rubrosConApu = 0;

  // Período
  presupuestosPeriodo: any[] = [];
  montoPeriodo = 0;
  montoAnterior = 0;
  costoM2 = 0;

  // Secciones
  presupuestosPorMes: Barra[] = [];
  porSistema: Barra[] = [];
  topProyectos: Barra[] = [];
  abc: ClaseAbc[] = [];
  concentracionTop10 = 0;
  inventarioPorCategoria: Barra[] = [];
  apuPorSistema: Barra[] = [];
  masDemandados: Barra[] = [];
  topMateriales: Barra[] = [];
  hallazgos: Hallazgo[] = [];

  async ngOnInit() {
    await this.cargar();
  }

  async cargar() {
    this.cargando = true;
    this.error = '';
    this.cdr.markForCheck();
    try {
      const [mat, eq, pres, it, con, ...apus] = await Promise.all([
        leerTodo((d, h) => this.db.from('materiales').select('id, codigo, descripcion, categoria, unidad, precio, stock').order('id').range(d, h)),
        leerTodo((d, h) => this.db.from('equipos').select('id, descripcion, precio, stock').order('id').range(d, h)),
        leerTodo((d, h) => this.db.from('presupuestos').select('*').order('id').range(d, h)),
        leerTodo((d, h) => this.db.from('presupuesto_items').select('presupuesto_id, categoria_nombre, total').order('id').range(d, h)),
        leerTodo((d, h) => this.db.from('presupuesto_consumo').select('presupuesto_id, material_id, cantidad').order('id').range(d, h)),
        ...SISTEMAS.map(s => leerTodo((d, h) => this.db.from(s.tabla).select('costo_directo_total').order('id').range(d, h)))
      ]);
      if (mat.error) this.error = mat.error.message;
      this.materiales = mat.data.map(m => ({ ...m, valor: Number(m.stock || 0) * Number(m.precio || 0) }));
      this.equipos = eq.data;
      this.presupuestos = pres.data.map(p => ({ ...p, fecha: new Date((p.fecha_presupuesto || p.creado_en || '').slice(0, 10) + 'T00:00:00') }));
      this.items = it.data;
      this.consumo = con.data;
      // Solo cuentan los rubros que ya tienen APU calculado (costo directo mayor a 0)
      this.apus = apus.map(a => (a.data ?? []).filter((r: any) => Number(r.costo_directo_total) > 0));

      // Tendencia de precios (historial de inventario); si falla, el reporte sigue
      try {
        const [hm, ho, he] = await Promise.all([
          this.predictivos.leerHistorial('materiales'), this.predictivos.leerHistorial('mano_obra'), this.predictivos.leerHistorial('equipos')
        ]);
        this.tendencia = calcularTendencia({ materiales: hm.data ?? [], mano_obra: ho.data ?? [], equipos: he.data ?? [] });
      } catch {
        this.tendencia = null;
      }

      this.calcularInventario();
      this.calcularPeriodo();
    } catch (e: any) {
      this.error = e?.message || String(e);
    } finally {
      this.cargando = false;
      this.cdr.markForCheck();
    }
  }

  cambiarPeriodo() {
    this.calcularPeriodo();
  }

  // ── Inventario (no depende del período) ─────
  private calcularInventario() {
    const M = this.materiales;
    this.valorMateriales = M.reduce((s, m) => s + m.valor, 0);
    this.valorEquipos = this.equipos.reduce((s, e) => s + Number(e.stock || 0) * Number(e.precio || 0), 0);
    this.pctStockSaludable = M.length ? Math.round(M.filter(m => Number(m.stock || 0) >= 10).length * 1000 / M.length) / 10 : 0;

    const orden = [...M].sort((a, b) => b.valor - a.valor);
    const total = this.valorMateriales || 1;
    this.topMateriales = orden.slice(0, 10).map(m => ({
      etiqueta: m.descripcion, valor: m.valor, pct: (m.valor / total) * 100,
      detalle: `${abreviar(Number(m.stock || 0), '', 'cantidad')} ${m.unidad || 'u'} × ${exacto(Number(m.precio || 0), '$ ')}`
    }));
    this.concentracionTop10 = this.topMateriales.reduce((s, b) => s + (b.pct || 0), 0);

    // Análisis ABC (Pareto): A = 80 % del valor, B = siguiente 15 %, C = último 5 %
    const grupos: Record<'A' | 'B' | 'C', { items: number; valor: number }> = { A: { items: 0, valor: 0 }, B: { items: 0, valor: 0 }, C: { items: 0, valor: 0 } };
    let acumulado = 0;
    orden.forEach(m => {
      const pctAntes = (acumulado / total) * 100;
      const clase = pctAntes < 80 ? 'A' : pctAntes < 95 ? 'B' : 'C';
      grupos[clase].items++;
      grupos[clase].valor += m.valor;
      acumulado += m.valor;
    });
    const desc = { A: 'Alto valor: control estricto y compras planificadas', B: 'Valor medio: control periódico', C: 'Bajo valor: control simple, compras por lote' };
    this.abc = (['A', 'B', 'C'] as const).map(c => ({
      clase: c, descripcion: desc[c], items: grupos[c].items,
      pctItems: M.length ? (grupos[c].items / M.length) * 100 : 0,
      valor: grupos[c].valor, pctValor: (grupos[c].valor / total) * 100,
    }));

    const porCat = new Map<string, { valor: number; cantidad: number }>();
    M.forEach(m => {
      const c = m.categoria || 'Sin categoría';
      const x = porCat.get(c) ?? { valor: 0, cantidad: 0 };
      x.valor += m.valor; x.cantidad++;
      porCat.set(c, x);
    });
    const cats = [...porCat.entries()].map(([etiqueta, x]) => ({ etiqueta, valor: x.valor, cantidad: x.cantidad, pct: (x.valor / total) * 100 }))
      .sort((a, b) => b.valor - a.valor);
    const otras = cats.slice(8);
    this.inventarioPorCategoria = [
      ...cats.slice(0, 8),
      ...(otras.length ? [{ etiqueta: `Otras (${otras.length} categorías)`, valor: otras.reduce((s, c) => s + c.valor, 0), cantidad: otras.reduce((s, c) => s + c.cantidad, 0), pct: otras.reduce((s, c) => s + c.pct, 0) }] : []),
    ];

    this.apuPorSistema = SISTEMAS.map((s, i) => {
      const filas = this.apus[i] ?? [];
      const t = filas.reduce((acc: number, f: any) => acc + Number(f.costo_directo_total || 0), 0);
      return { etiqueta: s.nombre, valor: filas.length ? t / filas.length : 0, cantidad: filas.length, detalle: `${filas.length} rubro(s) con APU` };
    });
    this.rubrosConApu = this.apuPorSistema.reduce((s, b) => s + (b.cantidad || 0), 0);

    // Materiales más demandados por los presupuestos (por valor comprometido)
    const porId = new Map(M.map(m => [Number(m.id), m]));
    const dem = new Map<number, { cantidad: number; presupuestos: Set<number> }>();
    this.consumo.forEach(c => {
      const x = dem.get(Number(c.material_id)) ?? { cantidad: 0, presupuestos: new Set<number>() };
      x.cantidad += Number(c.cantidad || 0);
      x.presupuestos.add(Number(c.presupuesto_id));
      dem.set(Number(c.material_id), x);
    });
    this.masDemandados = [...dem.entries()].map(([id, x]) => {
      const m = porId.get(id);
      return {
        etiqueta: m?.descripcion ?? `Material #${id}`,
        valor: x.cantidad * Number(m?.precio || 0),
        cantidad: x.presupuestos.size,
        detalle: `${abreviar(x.cantidad, '', 'cantidad')} ${m?.unidad || 'u'} en ${x.presupuestos.size} presupuesto(s)`
      };
    }).sort((a, b) => b.valor - a.valor).slice(0, 8);
  }

  // ── Presupuestos (dependen del período) ─────
  private calcularPeriodo() {
    const hoy = new Date();
    const inicio = new Date(hoy.getFullYear(), hoy.getMonth() - this.meses + 1, 1);
    const inicioAnterior = new Date(hoy.getFullYear(), hoy.getMonth() - 2 * this.meses + 1, 1);
    const P = this.presupuestos;

    this.presupuestosPeriodo = P.filter(p => p.fecha >= inicio);
    const anteriores = P.filter(p => p.fecha >= inicioAnterior && p.fecha < inicio);
    this.montoPeriodo = this.presupuestosPeriodo.reduce((s, p) => s + Number(p.total || 0), 0);
    this.montoAnterior = anteriores.reduce((s, p) => s + Number(p.total || 0), 0);
    const conArea = this.presupuestosPeriodo.filter(p => Number(p.area_construccion) > 0);
    this.costoM2 = conArea.length
      ? conArea.reduce((s, p) => s + Number(p.total || 0), 0) / conArea.reduce((s, p) => s + Number(p.area_construccion), 0)
      : 0;

    const meses: Barra[] = [];
    for (let i = this.meses - 1; i >= 0; i--) {
      const d = new Date(hoy.getFullYear(), hoy.getMonth() - i, 1);
      const delMes = this.presupuestosPeriodo.filter(p => p.fecha.getFullYear() === d.getFullYear() && p.fecha.getMonth() === d.getMonth());
      meses.push({
        etiqueta: `${MESES[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`,
        valor: delMes.reduce((s, p) => s + Number(p.total || 0), 0),
        cantidad: delMes.length,
        detalle: `${delMes.length} presupuesto(s)`
      });
    }
    this.presupuestosPorMes = meses;

    const ids = new Set(this.presupuestosPeriodo.map(p => Number(p.id)));
    const sis = new Map<string, number>();
    this.items.filter(i => ids.has(Number(i.presupuesto_id))).forEach(i => {
      const c = this.nombreSistema(i.categoria_nombre);
      sis.set(c, (sis.get(c) || 0) + Number(i.total || 0));
    });
    const totalSis = [...sis.values()].reduce((a, b) => a + b, 0) || 1;
    this.porSistema = [...sis.entries()].map(([etiqueta, valor]) => ({ etiqueta, valor, pct: (valor / totalSis) * 100 }))
      .sort((a, b) => b.valor - a.valor);

    this.topProyectos = [...this.presupuestosPeriodo].sort((a, b) => Number(b.total || 0) - Number(a.total || 0)).slice(0, 5)
      .map(p => ({
        etiqueta: p.nombre || 'Sin nombre',
        valor: Number(p.total || 0),
        pct: this.montoPeriodo ? (Number(p.total || 0) / this.montoPeriodo) * 100 : 0,
        detalle: [p.numero_tramite ? `Trámite ${p.numero_tramite}` : '', p.fecha.toLocaleDateString('es-EC'),
          Number(p.area_construccion) > 0 ? `${abreviar(Number(p.total || 0) / Number(p.area_construccion), '$ ')}/m²` : ''].filter(Boolean).join(' · ')
      }));

    this.kpis = this.calcularKpis();
    this.hallazgos = this.calcularHallazgos();
  }

  private nombreSistema(n: string): string {
    const t = (n || '').toUpperCase();
    if (t.includes('GRIS')) return 'Obra gris';
    if (t.includes('ACABADO')) return 'Acabados';
    if (t.includes('HIDR')) return 'Hidráulico sanitario';
    if (t.includes('ELECT')) return 'Instalaciones eléctricas';
    if (t.includes('PERSONAL')) return 'Rubros personalizados';
    return n || 'Otros';
  }

  get variacionPeriodo(): number | null {
    return this.montoAnterior > 0 ? ((this.montoPeriodo - this.montoAnterior) / this.montoAnterior) * 100 : null;
  }

  get valorInventario(): number {
    return this.valorMateriales + this.valorEquipos;
  }

  private calcularKpis(): Kpi[] {
    const n = this.presupuestosPeriodo.length;
    const tm = this.tendencia?.materiales ?? null;
    return [
      { icono: 'warehouse', clase: 'kpi__icono--acento', valor: abreviar(this.valorInventario, '$ '), exacto: exacto(this.valorInventario, '$ '), etiqueta: 'Valor del inventario (materiales + equipos)' },
      { icono: 'request_quote', clase: '', valor: abreviar(this.montoPeriodo, '$ '), exacto: exacto(this.montoPeriodo, '$ '), etiqueta: `Presupuestado en ${this.meses} meses`, variacion: this.variacionPeriodo },
      { icono: 'functions', clase: 'kpi__icono--info', valor: abreviar(n ? this.montoPeriodo / n : 0, '$ '), exacto: exacto(n ? this.montoPeriodo / n : 0, '$ '), etiqueta: `Promedio por presupuesto · ${n} presupuesto(s)` },
      { icono: 'square_foot', clase: 'kpi__icono--ok', valor: this.costoM2 ? abreviar(this.costoM2, '$ ') : '—', exacto: this.costoM2 ? exacto(this.costoM2, '$ ') : '', etiqueta: 'Costo promedio por m² construido' },
      { icono: 'verified', clase: 'kpi__icono--ok', valor: `${this.pctStockSaludable} %`, etiqueta: 'Materiales con stock saludable' },
      { icono: tm !== null && tm < 0 ? 'trending_down' : 'trending_up', clase: tm !== null && tm > 0.5 ? 'kpi__icono--peligro' : 'kpi__icono--info',
        valor: tm === null ? '—' : `${tm > 0 ? '+' : ''}${tm.toFixed(2)} %`, etiqueta: 'Tendencia mensual de precios de materiales' },
    ];
  }

  private calcularHallazgos(): Hallazgo[] {
    const h: Hallazgo[] = [];
    const v = this.variacionPeriodo;
    if (v !== null) {
      h.push(v >= 0
        ? { icono: 'trending_up', tono: 'ok', texto: `El monto presupuestado creció ${v.toFixed(1)} % frente a los ${this.meses} meses anteriores.` }
        : { icono: 'trending_down', tono: 'alerta', texto: `El monto presupuestado bajó ${Math.abs(v).toFixed(1)} % frente a los ${this.meses} meses anteriores.` });
    } else if (this.presupuestosPeriodo.length === 0) {
      h.push({ icono: 'info', tono: 'info', texto: `No hay presupuestos registrados en los últimos ${this.meses} meses.` });
    }
    const a = this.abc.find(x => x.clase === 'A');
    if (a && a.items) {
      h.push({ icono: 'pie_chart', tono: 'info', texto: `El ${a.pctItems.toFixed(1)} % de los materiales (${a.items} ítems, clase A) concentra el ${a.pctValor.toFixed(1)} % del valor del inventario: priorice su control y negociación con proveedores.` });
    }
    if (this.concentracionTop10 >= 50) {
      h.push({ icono: 'priority_high', tono: 'alerta', texto: `Los 10 materiales de mayor valor representan el ${this.concentracionTop10.toFixed(1)} % del inventario: alta concentración del capital en pocos ítems.` });
    }
    if (this.pctStockSaludable < 80) {
      h.push({ icono: 'inventory', tono: 'alerta', texto: `Solo el ${this.pctStockSaludable} % de los materiales tiene stock saludable. Revise Reportes operacionales › Reposición.` });
    } else {
      h.push({ icono: 'check_circle', tono: 'ok', texto: `El ${this.pctStockSaludable} % de los materiales tiene stock saludable.` });
    }
    const s = this.porSistema[0];
    if (s) h.push({ icono: 'account_tree', tono: 'info', texto: `${s.etiqueta} es el sistema con mayor peso en los presupuestos (${(s.pct ?? 0).toFixed(1)} % del monto).` });
    const tm = this.tendencia?.materiales;
    if (tm !== null && tm !== undefined) {
      h.push(tm > 0.5
        ? { icono: 'warning', tono: 'alerta', texto: `Los precios de materiales suben ${tm.toFixed(2)} % al mes según el historial: considere actualizar APU y precios de los presupuestos vigentes.` }
        : tm < -0.5
          ? { icono: 'savings', tono: 'ok', texto: `Los precios de materiales bajan ${Math.abs(tm).toFixed(2)} % al mes: buen momento para compras por volumen.` }
          : { icono: 'horizontal_rule', tono: 'info', texto: 'Los precios de materiales se mantienen estables según el historial.' });
    } else {
      h.push({ icono: 'query_stats', tono: 'info', texto: 'Aún no hay historial de precios suficiente; registre fotografías en Modelos predictivos para medir la tendencia.' });
    }
    return h;
  }

  // ── Gráficos ─────────────────────────────────
  maximo(barras: Barra[]): number {
    return Math.max(1, ...barras.map(b => b.valor));
  }

  ancho(b: Barra, barras: Barra[]): number {
    return Math.max(b.valor > 0 ? 1.5 : 0, (b.valor / this.maximo(barras)) * 100);
  }

  // ── Exportar / imprimir ──────────────────────
  private reporte(): DefinicionReporte<{ seccion: string; concepto: string; valor: number | string; detalle?: string }> {
    const fila = (seccion: string, concepto: string, valor: number | string, detalle = '') => ({ seccion, concepto, valor, detalle });
    const pct = (x?: number) => (x === undefined ? '' : `${x.toFixed(1)} %`);
    const filas = [
      ...this.kpis.map(k => fila('Indicadores clave', k.etiqueta, k.exacto || k.valor,
        k.variacion !== undefined && k.variacion !== null ? `${k.variacion >= 0 ? '+' : ''}${k.variacion.toFixed(1)} % vs. período anterior` : '')),
      ...this.presupuestosPorMes.map(b => fila('Monto presupuestado por mes', b.etiqueta, b.valor, b.detalle)),
      ...this.porSistema.map(b => fila('Distribución del presupuesto por sistema', b.etiqueta, b.valor, pct(b.pct))),
      ...this.topProyectos.map((b, i) => fila('Proyectos con mayor monto', `${i + 1}. ${b.etiqueta}`, b.valor, `${b.detalle} · ${pct(b.pct)} del período`)),
      ...this.abc.map(c => fila('Análisis ABC del inventario', `Clase ${c.clase} — ${c.descripcion}`, c.valor, `${c.items} ítems (${pct(c.pctItems)}) · ${pct(c.pctValor)} del valor`)),
      ...this.inventarioPorCategoria.map(b => fila('Valor de materiales por categoría', b.etiqueta, b.valor, `${b.cantidad} ítems · ${pct(b.pct)}`)),
      ...this.apuPorSistema.map(b => fila('Costo directo promedio por rubro (APU)', b.etiqueta, b.valor, b.detalle)),
      ...this.masDemandados.map(b => fila('Materiales más demandados por presupuestos', b.etiqueta, b.valor, b.detalle)),
      ...this.topMateriales.map((b, i) => fila('Materiales con mayor valor en inventario', `${i + 1}. ${b.etiqueta}`, b.valor, `${b.detalle} · ${pct(b.pct)}`)),
      ...this.hallazgos.map(x => fila('Hallazgos y recomendaciones', x.texto, '', '')),
    ];
    return {
      titulo: 'Reporte estratégico',
      subtitulo: `Indicadores para la toma de decisiones · período: últimos ${this.meses} meses`,
      archivo: `reporte-estrategico-${hoyIso()}`,
      filtros: [{ etiqueta: 'Período', valor: `Últimos ${this.meses} meses` }],
      resumen: this.kpis.slice(0, 4).map(k => ({ etiqueta: k.etiqueta, valor: k.valor })),
      columnas: [
        { titulo: 'Sección', ancho: 34, valor: f => f.seccion },
        { titulo: 'Concepto', ancho: 52, valor: f => f.concepto },
        { titulo: 'Valor', tipo: 'moneda', ancho: 20, valor: f => f.valor },
        { titulo: 'Detalle', ancho: 40, valor: f => f.detalle },
      ],
      filas,
      horizontal: true,
    };
  }

  exportar() {
    exportarExcel(this.reporte());
  }

  /** Imprime solo el reporte (no la pantalla). */
  imprimir() {
    imprimirReporte(this.reporte());
  }
}
