import { Component, OnInit, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { SupabaseService } from '../../../core/services/supabase.service';
import { hoyIso } from '../../../shared/utilidades/exportar';
import { ColumnaReporte, DefinicionReporte, TipoColumna, exportarExcel, imprimirReporte } from '../../../shared/utilidades/reporte';
import { PaginadorComponent } from '../../../shared/components/paginador/paginador';
import { Paginacion } from '../../../shared/components/paginador/paginacion';
import { MontoCortoPipe, abreviar, exacto } from '../../../shared/utilidades/monto-corto.pipe';
import { leerTodo } from '../../../shared/utilidades/supabase-todo';

/**
 * REPORTES OPERACIONALES
 * Información del día a día para bodega y compras:
 *  - Existencias de materiales y equipos (estado de stock, valor)
 *  - Tarifas vigentes de mano de obra
 *  - Reposición: qué comprar y cuánto cuesta llegar al stock objetivo
 *  - Materiales comprometidos por los presupuestos
 *  - Presupuestos registrados (costo por m², rubros)
 */

type Pestana = 'materiales' | 'equipos' | 'mano_obra' | 'reposicion' | 'consumo' | 'presupuestos';
type Estado = 'agotado' | 'bajo' | 'normal';

interface ColumnaVista {
  clave: string;
  titulo: string;
  tipo: TipoColumna | 'estado';
  /** Abrevia valores grandes en pantalla (≈). */
  corto?: boolean;
  /** Suma en el pie de la tabla. */
  total?: boolean;
  ancho?: number;
}

interface Kpi {
  icono: string;
  clase: string;
  valor: string;
  exacto?: string;
  etiqueta: string;
}

/** Fila genérica de las tablas (cada pestaña usa campos distintos). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fila = any;

@Component({
  selector: 'app-reportes-operacionales',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, PaginadorComponent, MontoCortoPipe],
  templateUrl: './operacionales.html',
  styleUrls: ['../../../shared/estilos/pagina-admin.css', './operacionales.css']
})
export class ReportesOperacionalesComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly db = inject(SupabaseService).supabase;

  readonly pag = new Paginacion();
  readonly fechaReporte = new Date();

  readonly pestanas: { id: Pestana; nombre: string; icono: string; ayuda: string }[] = [
    { id: 'materiales', nombre: 'Materiales', icono: 'inventory', ayuda: 'Existencias, estado y valor de los materiales en bodega.' },
    { id: 'equipos', nombre: 'Equipos', icono: 'construction', ayuda: 'Existencias, estado y valor de equipos y herramientas.' },
    { id: 'mano_obra', nombre: 'Mano de obra', icono: 'engineering', ayuda: 'Tarifas vigentes por categoría laboral.' },
    { id: 'reposicion', nombre: 'Reposición', icono: 'shopping_cart', ayuda: 'Ítems bajo el stock mínimo: cantidad a comprar para llegar al stock objetivo y su costo estimado.' },
    { id: 'consumo', nombre: 'Comprometido en presupuestos', icono: 'assignment_turned_in', ayuda: 'Materiales que los presupuestos guardados descontaron del inventario.' },
    { id: 'presupuestos', nombre: 'Presupuestos', icono: 'request_quote', ayuda: 'Presupuestos registrados con su costo directo, indirecto, total y costo por m².' },
  ];

  pestana: Pestana = 'materiales';
  cargando = true;
  error = '';

  // Parámetros de stock
  stockMinimo = 10;
  stockObjetivo = 50;

  // Datos
  private materiales: Fila[] = [];
  private equipos: Fila[] = [];
  private manoObra: Fila[] = [];
  private consumo: Fila[] = [];
  private presupuestos: Fila[] = [];
  private conteos: Record<Pestana, number> = { materiales: 0, equipos: 0, mano_obra: 0, reposicion: 0, consumo: 0, presupuestos: 0 };

  // Vista
  columnas: ColumnaVista[] = [];
  base: Fila[] = [];
  filas: Fila[] = [];
  categorias: string[] = [];
  kpis: Kpi[] = [];
  porCategoria: { etiqueta: string; valor: number; cantidad: number }[] = [];

  busqueda = '';
  filtroCategoria = '';
  filtroEstado: '' | Estado = '';
  orden = { clave: '', asc: true };

  async ngOnInit() {
    await this.cargar();
  }

  async cargar() {
    this.cargando = true;
    this.error = '';
    this.cdr.markForCheck();
    try {
      const [m, e, o, c, p, it] = await Promise.all([
        leerTodo((d, h) => this.db.from('materiales').select('*').order('id').range(d, h)),
        leerTodo((d, h) => this.db.from('equipos').select('*').order('id').range(d, h)),
        leerTodo((d, h) => this.db.from('mano_obra').select('*').order('id').range(d, h)),
        leerTodo((d, h) => this.db.from('presupuesto_consumo').select('presupuesto_id, material_id, cantidad').order('id').range(d, h)),
        leerTodo((d, h) => this.db.from('presupuestos').select('*').order('id').range(d, h)),
        leerTodo((d, h) => this.db.from('presupuesto_items').select('presupuesto_id').order('id').range(d, h)),
      ]);
      const err = m.error || e.error || o.error;
      if (err) this.error = err.message;

      const item = (f: any, tipo: string, conStock: boolean): Fila => ({
        id: f.id,
        tipo,
        codigo: f.codigo ?? '',
        descripcion: f.descripcion ?? '',
        categoria: f.categoria ?? (tipo === 'Equipo' ? 'Equipos' : ''),
        unidad: f.unidad ?? '',
        precio: Number(f.precio || 0),
        stock: conStock ? Number(f.stock || 0) : null,
      });
      this.materiales = m.data.map(f => item(f, 'Material', true));
      this.equipos = e.data.map(f => item(f, 'Equipo', true));
      this.manoObra = o.data.map(f => item(f, 'Mano de obra', false));

      // Consumo comprometido por material
      const porMaterial = new Map<number, { cantidad: number; presupuestos: Set<number> }>();
      c.data.forEach((r: any) => {
        const x = porMaterial.get(Number(r.material_id)) ?? { cantidad: 0, presupuestos: new Set<number>() };
        x.cantidad += Number(r.cantidad || 0);
        x.presupuestos.add(Number(r.presupuesto_id));
        porMaterial.set(Number(r.material_id), x);
      });
      const matPorId = new Map(this.materiales.map(x => [Number(x.id), x]));
      this.consumo = [...porMaterial.entries()].map(([id, x]) => {
        const mat = matPorId.get(id);
        return {
          codigo: mat?.codigo ?? `#${id}`,
          descripcion: mat?.descripcion ?? 'Material eliminado del catálogo',
          categoria: mat?.categoria ?? '',
          unidad: mat?.unidad ?? '',
          cantidad: Math.round(x.cantidad * 100) / 100,
          presupuestos: x.presupuestos.size,
          stock: mat?.stock ?? 0,
          precio: mat?.precio ?? 0,
          valor: x.cantidad * (mat?.precio ?? 0),
        };
      });

      // Presupuestos
      const rubros = new Map<number, number>();
      it.data.forEach((r: any) => rubros.set(Number(r.presupuesto_id), (rubros.get(Number(r.presupuesto_id)) || 0) + 1));
      this.presupuestos = p.data.map((x: any) => {
        const area = Number(x.area_construccion) || 0;
        const total = Number(x.total || 0);
        return {
          descripcion: x.nombre ?? '',
          codigo: x.numero_tramite || '—',
          fecha: (x.fecha_presupuesto || x.creado_en || '').slice(0, 10),
          area: area || null,
          directo: Number(x.costo_directo || 0) || total,
          indirecto: Number(x.costo_indirecto || 0),
          total,
          m2: area > 0 ? total / area : null,
          rubros: rubros.get(Number(x.id)) || 0,
        };
      }).sort((a, b) => (b.fecha as string).localeCompare(a.fecha));

      this.prepararVista();
    } catch (e: any) {
      this.error = e?.message || String(e);
    } finally {
      this.cargando = false;
      this.cdr.markForCheck();
    }
  }

  // ── Reposición ───────────────────────────────
  private reposicion(): Fila[] {
    return [...this.materiales, ...this.equipos]
      .filter(i => (i.stock ?? 0) < this.stockMinimo)
      .map(i => {
        const faltante = Math.max(0, this.stockObjetivo - (i.stock ?? 0));
        return { ...i, minimo: this.stockMinimo, faltante, costo: faltante * i.precio, estado: this.estado(i) };
      });
  }

  estado(i: Fila): Estado {
    const s = Number(i.stock ?? 0);
    return s <= 0 ? 'agotado' : s < this.stockMinimo ? 'bajo' : 'normal';
  }

  etiquetaEstado(e: string): string {
    return e === 'agotado' ? 'Agotado' : e === 'bajo' ? 'Stock bajo' : 'Normal';
  }

  cambiarParametros() {
    this.stockMinimo = Math.max(0, Number(this.stockMinimo) || 0);
    this.stockObjetivo = Math.max(this.stockMinimo, Number(this.stockObjetivo) || 0);
    this.prepararVista(false);
  }

  // ── Vista por pestaña ────────────────────────
  cambiar(p: Pestana) {
    this.pestana = p;
    this.busqueda = '';
    this.filtroCategoria = '';
    this.filtroEstado = '';
    this.orden = { clave: '', asc: true };
    this.prepararVista();
  }

  get infoPestana() {
    return this.pestanas.find(p => p.id === this.pestana)!;
  }

  get tieneEstado(): boolean {
    return this.pestana === 'materiales' || this.pestana === 'equipos' || this.pestana === 'reposicion';
  }

  contador(p: Pestana): number {
    return this.conteos[p];
  }

  private prepararVista(reiniciarPagina = true) {
    const conEstado = (lista: Fila[]) => lista.map(i => ({ ...i, valor: (i.stock ?? 0) * i.precio, estado: this.estado(i) }));
    const rep = this.reposicion();
    this.conteos = {
      materiales: this.materiales.length, equipos: this.equipos.length, mano_obra: this.manoObra.length,
      reposicion: rep.length, consumo: this.consumo.length, presupuestos: this.presupuestos.length,
    };

    switch (this.pestana) {
      case 'materiales':
      case 'equipos':
        this.base = conEstado(this.pestana === 'materiales' ? this.materiales : this.equipos);
        this.columnas = [
          { clave: 'codigo', titulo: 'Código', tipo: 'texto', ancho: 12 },
          { clave: 'descripcion', titulo: 'Descripción', tipo: 'texto', ancho: 40 },
          { clave: 'categoria', titulo: 'Categoría', tipo: 'texto', ancho: 20 },
          { clave: 'unidad', titulo: 'Unidad', tipo: 'texto', ancho: 9 },
          { clave: 'precio', titulo: 'Precio unit.', tipo: 'moneda', corto: true },
          { clave: 'stock', titulo: 'Stock', tipo: 'numero', corto: true, total: true },
          { clave: 'valor', titulo: 'Valor en bodega', tipo: 'moneda', corto: true, total: true },
          { clave: 'estado', titulo: 'Estado', tipo: 'estado', ancho: 12 },
        ];
        break;
      case 'mano_obra':
        this.base = this.manoObra.map(i => ({ ...i, jornada: i.precio * 8 }));
        this.columnas = [
          { clave: 'codigo', titulo: 'Código', tipo: 'texto', ancho: 12 },
          { clave: 'descripcion', titulo: 'Categoría laboral', tipo: 'texto', ancho: 40 },
          { clave: 'unidad', titulo: 'Unidad', tipo: 'texto', ancho: 10 },
          { clave: 'precio', titulo: 'Tarifa', tipo: 'moneda' },
          { clave: 'jornada', titulo: 'Jornada (8 h)', tipo: 'moneda' },
        ];
        break;
      case 'reposicion':
        this.base = rep;
        this.columnas = [
          { clave: 'tipo', titulo: 'Tipo', tipo: 'texto', ancho: 11 },
          { clave: 'codigo', titulo: 'Código', tipo: 'texto', ancho: 12 },
          { clave: 'descripcion', titulo: 'Descripción', tipo: 'texto', ancho: 38 },
          { clave: 'unidad', titulo: 'Unidad', tipo: 'texto', ancho: 9 },
          { clave: 'stock', titulo: 'Stock', tipo: 'numero', corto: true },
          { clave: 'faltante', titulo: 'A comprar', tipo: 'numero', corto: true, total: true },
          { clave: 'precio', titulo: 'Precio unit.', tipo: 'moneda', corto: true },
          { clave: 'costo', titulo: 'Costo estimado', tipo: 'moneda', corto: true, total: true },
          { clave: 'estado', titulo: 'Estado', tipo: 'estado', ancho: 12 },
        ];
        break;
      case 'consumo':
        this.base = this.consumo.map(i => ({ ...i, cobertura: i.cantidad > 0 ? (i.stock / i.cantidad) * 100 : null }));
        this.columnas = [
          { clave: 'codigo', titulo: 'Código', tipo: 'texto', ancho: 12 },
          { clave: 'descripcion', titulo: 'Material', tipo: 'texto', ancho: 38 },
          { clave: 'unidad', titulo: 'Unidad', tipo: 'texto', ancho: 9 },
          { clave: 'presupuestos', titulo: 'Presupuestos', tipo: 'numero' },
          { clave: 'cantidad', titulo: 'Cantidad comprometida', tipo: 'numero', corto: true, total: true },
          { clave: 'stock', titulo: 'Stock disponible', tipo: 'numero', corto: true },
          { clave: 'valor', titulo: 'Valor comprometido', tipo: 'moneda', corto: true, total: true },
        ];
        break;
      case 'presupuestos':
        this.base = this.presupuestos;
        this.columnas = [
          { clave: 'fecha', titulo: 'Fecha', tipo: 'fecha', ancho: 12 },
          { clave: 'descripcion', titulo: 'Proyecto', tipo: 'texto', ancho: 36 },
          { clave: 'codigo', titulo: 'Nº trámite', tipo: 'texto', ancho: 14 },
          { clave: 'rubros', titulo: 'Rubros', tipo: 'numero' },
          { clave: 'area', titulo: 'Área m²', tipo: 'numero', corto: true },
          { clave: 'directo', titulo: 'Costo directo', tipo: 'moneda', corto: true, total: true },
          { clave: 'indirecto', titulo: 'Indirecto', tipo: 'moneda', corto: true, total: true },
          { clave: 'total', titulo: 'Total', tipo: 'moneda', corto: true, total: true },
          { clave: 'm2', titulo: 'Costo / m²', tipo: 'moneda', corto: true },
        ];
        break;
    }

    this.categorias = Array.from(new Set(this.base.map(i => i.categoria).filter(Boolean))).sort() as string[];
    this.kpis = this.calcularKpis();
    this.porCategoria = this.calcularPorCategoria();
    this.aplicarFiltros(reiniciarPagina);
  }

  aplicarFiltros(reiniciarPagina = true) {
    const q = this.busqueda.trim().toLowerCase();
    let lista = this.base.filter(i =>
      (!q || [i.codigo, i.descripcion, i.categoria].some(v => String(v ?? '').toLowerCase().includes(q))) &&
      (!this.filtroCategoria || i.categoria === this.filtroCategoria) &&
      (!this.filtroEstado || !this.tieneEstado || i.estado === this.filtroEstado));
    const { clave, asc } = this.orden;
    if (clave) {
      lista = [...lista].sort((a, b) => {
        const x = a[clave], y = b[clave];
        const r = typeof x === 'number' || typeof y === 'number'
          ? (Number(x ?? -Infinity) - Number(y ?? -Infinity))
          : String(x ?? '').localeCompare(String(y ?? ''), 'es', { numeric: true });
        return asc ? r : -r;
      });
    }
    this.filas = lista;
    if (reiniciarPagina) this.pag.reiniciar();
  }

  ordenarPor(c: ColumnaVista) {
    this.orden = this.orden.clave === c.clave ? { clave: c.clave, asc: !this.orden.asc } : { clave: c.clave, asc: c.tipo === 'texto' || c.tipo === 'fecha' };
    this.aplicarFiltros();
  }

  limpiar() {
    this.busqueda = '';
    this.filtroCategoria = '';
    this.filtroEstado = '';
    this.aplicarFiltros();
  }

  total(c: ColumnaVista): number {
    return this.filas.reduce((s, f) => s + (Number(f[c.clave]) || 0), 0);
  }

  get hayTotales(): boolean {
    return this.columnas.some(c => c.total);
  }

  // ── Formato en pantalla ──────────────────────
  mostrar(c: ColumnaVista, v: any): string {
    if (v === null || v === undefined || v === '') return '—';
    switch (c.tipo) {
      case 'moneda': return c.corto ? abreviar(v, '$ ') : exacto(v, '$ ');
      case 'numero': return c.corto ? abreviar(v, '', 'cantidad') : exacto(v, '', 'cantidad');
      case 'porcentaje': return `${Number(v).toFixed(1)} %`;
      case 'fecha': { const [a, m, d] = String(v).split('-'); return d ? `${d}/${m}/${a}` : String(v); }
      default: return String(v);
    }
  }

  titulo(c: ColumnaVista, v: any): string {
    if (v === null || v === undefined || v === '') return '';
    return c.tipo === 'moneda' ? exacto(v, '$ ') : c.tipo === 'numero' ? exacto(v, '', 'cantidad') : '';
  }

  esNumerica(c: ColumnaVista): boolean {
    return c.tipo === 'moneda' || c.tipo === 'numero' || c.tipo === 'porcentaje';
  }

  // ── KPIs ─────────────────────────────────────
  private calcularKpis(): Kpi[] {
    const B = this.base;
    const k = (icono: string, clase: string, valor: string, etiqueta: string, exactoTxt?: string): Kpi => ({ icono, clase, valor, etiqueta, exacto: exactoTxt });
    const suma = (clave: string) => B.reduce((s, f) => s + (Number(f[clave]) || 0), 0);
    switch (this.pestana) {
      case 'materiales':
      case 'equipos': {
        const valor = suma('valor');
        return [
          k('inventory_2', '', exacto(B.length, '', 'cantidad'), 'Ítems registrados'),
          k('paid', 'kpi__icono--acento', abreviar(valor, '$ '), 'Valor en bodega', exacto(valor, '$ ')),
          k('check_circle', 'kpi__icono--ok', String(B.filter(i => i.estado === 'normal').length), 'Stock normal'),
          k('trending_down', 'kpi__icono--info', String(B.filter(i => i.estado === 'bajo').length), `Stock bajo (< ${this.stockMinimo})`),
          k('remove_shopping_cart', 'kpi__icono--peligro', String(B.filter(i => i.estado === 'agotado').length), 'Agotados'),
        ];
      }
      case 'mano_obra': {
        const t = B.map(i => i.precio).filter(x => x > 0);
        const prom = t.length ? t.reduce((a, b) => a + b, 0) / t.length : 0;
        return [
          k('engineering', '', String(B.length), 'Categorías laborales'),
          k('functions', 'kpi__icono--acento', exacto(prom, '$ '), 'Tarifa promedio'),
          k('arrow_downward', 'kpi__icono--ok', exacto(t.length ? Math.min(...t) : 0, '$ '), 'Tarifa mínima'),
          k('arrow_upward', 'kpi__icono--info', exacto(t.length ? Math.max(...t) : 0, '$ '), 'Tarifa máxima'),
        ];
      }
      case 'reposicion': {
        const costo = suma('costo');
        return [
          k('shopping_cart', 'kpi__icono--acento', String(B.length), 'Ítems por reponer'),
          k('remove_shopping_cart', 'kpi__icono--peligro', String(B.filter(i => i.estado === 'agotado').length), 'Agotados'),
          k('inventory', '', String(B.filter(i => i.tipo === 'Material').length), 'Materiales'),
          k('construction', '', String(B.filter(i => i.tipo === 'Equipo').length), 'Equipos'),
          k('paid', 'kpi__icono--info', abreviar(costo, '$ '), 'Costo estimado de compra', exacto(costo, '$ ')),
        ];
      }
      case 'consumo': {
        const valor = suma('valor');
        const sinCobertura = B.filter(i => i.stock <= 0).length;
        return [
          k('inventory', '', String(B.length), 'Materiales comprometidos'),
          k('request_quote', 'kpi__icono--info', String(new Set(this.presupuestos.map(p => p.descripcion)).size), 'Presupuestos guardados'),
          k('paid', 'kpi__icono--acento', abreviar(valor, '$ '), 'Valor comprometido', exacto(valor, '$ ')),
          k('warning', 'kpi__icono--peligro', String(sinCobertura), 'Materiales ya sin stock'),
        ];
      }
      case 'presupuestos': {
        const total = suma('total');
        const conArea = B.filter(i => i.m2);
        const m2 = conArea.length ? conArea.reduce((s, i) => s + i.m2, 0) / conArea.length : 0;
        return [
          k('request_quote', '', String(B.length), 'Presupuestos registrados'),
          k('paid', 'kpi__icono--acento', abreviar(total, '$ '), 'Monto total', exacto(total, '$ ')),
          k('functions', 'kpi__icono--info', abreviar(B.length ? total / B.length : 0, '$ '), 'Promedio por presupuesto', exacto(B.length ? total / B.length : 0, '$ ')),
          k('square_foot', 'kpi__icono--ok', m2 ? abreviar(m2, '$ ') : '—', 'Costo promedio por m²', m2 ? exacto(m2, '$ ') : ''),
        ];
      }
      default:
        return [];
    }
  }

  private calcularPorCategoria() {
    if (this.pestana !== 'materiales' && this.pestana !== 'equipos') return [];
    const m = new Map<string, { valor: number; cantidad: number }>();
    this.base.forEach(i => {
      const c = i.categoria || 'Sin categoría';
      const x = m.get(c) ?? { valor: 0, cantidad: 0 };
      x.valor += i.valor;
      x.cantidad += 1;
      m.set(c, x);
    });
    return [...m.entries()].map(([etiqueta, x]) => ({ etiqueta, ...x })).sort((a, b) => b.valor - a.valor).slice(0, 8);
  }

  anchoBarra(v: number): number {
    const max = Math.max(1, ...this.porCategoria.map(c => c.valor));
    return Math.max(v > 0 ? 1.5 : 0, (v / max) * 100);
  }

  // ── Exportar / imprimir ──────────────────────
  private reporte(): DefinicionReporte<Fila> {
    const info = this.infoPestana;
    const columnas: ColumnaReporte<Fila>[] = this.columnas.map(c => ({
      titulo: c.titulo,
      tipo: c.tipo === 'estado' ? 'texto' : c.tipo,
      ancho: c.ancho,
      total: c.total,
      valor: (f: Fila) => c.tipo === 'estado' ? this.etiquetaEstado(f[c.clave])
        : c.tipo === 'fecha' ? this.mostrar(c, f[c.clave]) : f[c.clave],
    }));
    return {
      titulo: `Reporte operacional · ${info.nombre}`,
      subtitulo: info.ayuda,
      archivo: `reporte-operacional-${this.pestana}-${hoyIso()}`,
      filtros: [
        { etiqueta: 'Búsqueda', valor: this.busqueda },
        ...(this.categorias.length ? [{ etiqueta: 'Categoría', valor: this.filtroCategoria }] : []),
        ...(this.tieneEstado ? [
          { etiqueta: 'Estado', valor: this.filtroEstado ? this.etiquetaEstado(this.filtroEstado) : '' },
          { etiqueta: 'Stock mínimo', valor: String(this.stockMinimo) },
        ] : []),
        ...(this.pestana === 'reposicion' ? [{ etiqueta: 'Stock objetivo', valor: String(this.stockObjetivo) }] : []),
      ],
      resumen: this.kpis.map(k => ({ etiqueta: k.etiqueta, valor: k.valor })),
      columnas,
      filas: this.filas,
    };
  }

  exportar() {
    exportarExcel(this.reporte());
  }

  /** Imprime solo el reporte (no la pantalla), con todas las filas filtradas. */
  imprimir() {
    imprimirReporte(this.reporte());
  }
}
