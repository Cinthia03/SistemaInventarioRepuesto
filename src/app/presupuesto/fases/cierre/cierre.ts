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
import { DefinicionReporte, exportarExcel, imprimirReporte } from '../../../shared/utilidades/reporte';
import { FlujoFasesComponent } from '../flujo-fases';
import { EjecucionItem, ItemFase, PresupuestoFase, ResumenEjecucion, hoyISO, infoEstado, resumirEjecucion } from '../fases';

/** Lista de verificación de la recepción de obra (punch list). */
interface PuntoCierre {
  clave: 'obra_conforme' | 'observaciones_resueltas' | 'acta_recepcion' | 'planos_as_built';
  titulo: string;
  ayuda: string;
  obligatorio: boolean;
}

const PUNTOS: PuntoCierre[] = [
  { clave: 'obra_conforme', titulo: 'Obra conforme a lo contratado', ayuda: 'Lo construido cumple el presupuesto y las especificaciones.', obligatorio: true },
  { clave: 'observaciones_resueltas', titulo: 'Observaciones resueltas (punch list)', ayuda: 'Los defectos o pendientes detectados en la inspección final están corregidos.', obligatorio: true },
  { clave: 'acta_recepcion', titulo: 'Acta de recepción firmada', ayuda: 'El cliente o propietario firmó la recepción de la obra.', obligatorio: true },
  { clave: 'planos_as_built', titulo: 'Planos as-built y manuales entregados', ayuda: 'Se entregaron los planos finales de lo construido y los manuales de uso.', obligatorio: false }
];

/**
 * FASE 4 · CIERRE
 * Liquidación económica (presupuestado frente a ejecutado por rubro, adicionales
 * y saldos) y recepción de la obra con su lista de verificación. Al cerrar, el
 * presupuesto queda en estado CERRADO y ya no admite avances.
 */
@Component({
  selector: 'app-cierre-presupuesto',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, PaginadorComponent, MontoCortoPipe, FlujoFasesComponent],
  templateUrl: './cierre.html',
  styleUrls: ['../../../shared/estilos/pagina-admin.css', '../fases.css']
})
export class CierrePresupuesto implements OnInit {
  private readonly fases = inject(FasesPresupuestoService);
  private readonly notif = inject(NotificacionService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly exacto = exacto;
  readonly infoEstado = infoEstado;
  readonly soloLectura = esSoloLectura();
  readonly puntos = PUNTOS;
  readonly pag = new Paginacion(10);

  presupuestos: PresupuestoFase[] = [];
  seleccionadoId: number | null = null;
  presupuesto: PresupuestoFase | null = null;
  items: ItemFase[] = [];
  resumen: ResumenEjecucion | null = null;
  cargando = true;
  cargandoDetalle = false;
  error = '';
  procesando = false;

  form = {
    fecha_recepcion: hoyISO(),
    obra_conforme: false,
    observaciones_resueltas: false,
    acta_recepcion: false,
    planos_as_built: false,
    observacion_cierre: ''
  };

  async ngOnInit() {
    const { data, error } = await this.fases.listar(['APROBADO', 'EN_EJECUCION', 'CERRADO']);
    this.presupuestos = data;
    this.error = error ?? '';
    this.cargando = false;
    const id = Number(this.route.snapshot.queryParamMap.get('id'));
    const inicial = this.presupuestos.find(p => p.id === id);
    if (inicial) await this.seleccionar(inicial.id);
    this.cdr.markForCheck();
  }

  get porCerrar(): PresupuestoFase[] { return this.presupuestos.filter(p => p.estado !== 'CERRADO'); }
  get cerrados(): PresupuestoFase[] { return this.presupuestos.filter(p => p.estado === 'CERRADO'); }

  async seleccionar(id: number | null) {
    this.seleccionadoId = id;
    this.presupuesto = this.presupuestos.find(p => p.id === id) ?? null;
    this.resumen = null;
    this.router.navigate([], { queryParams: { id: id ?? null }, replaceUrl: true });
    const p = this.presupuesto;
    if (!p) { this.cdr.markForCheck(); return; }
    this.cargandoDetalle = true;
    this.cdr.markForCheck();
    const [items, av] = await Promise.all([this.fases.items(p.id), this.fases.avances(p.id)]);
    this.items = items;
    if (av.error) this.error = av.error;
    this.resumen = resumirEjecucion(items, av.data);
    this.form = {
      fecha_recepcion: p.fecha_recepcion || hoyISO(),
      obra_conforme: !!p.obra_conforme,
      observaciones_resueltas: !!p.observaciones_resueltas,
      acta_recepcion: !!p.acta_recepcion,
      planos_as_built: !!p.planos_as_built,
      observacion_cierre: p.observacion_cierre || ''
    };
    this.cargandoDetalle = false;
    this.cdr.markForCheck();
  }

  get cerrado(): boolean { return this.presupuesto?.estado === 'CERRADO'; }

  /** Diferencia de cantidad: + adicional (se ejecutó más), − no ejecutado. */
  diferenciaCantidad(f: EjecucionItem): number {
    return f.cantidadEjecutada - (Number(f.item.cantidad) || 0);
  }

  /** Saldo económico del rubro: presupuestado − costo real. */
  saldo(f: EjecucionItem): number {
    return (Number(f.item.total) || 0) - f.costoReal;
  }

  get adicionales(): number {
    return (this.resumen?.filas ?? []).filter(f => this.diferenciaCantidad(f) > 0.0001).length;
  }

  get noEjecutados(): number {
    return (this.resumen?.filas ?? []).filter(f => f.cantidadEjecutada <= 0).length;
  }

  /** Valor final liquidado = costo real + indirectos con el % del presupuesto. */
  get liquidacionTotal(): number {
    const p = this.presupuesto;
    if (!p || !this.resumen) return 0;
    return this.resumen.costoReal * (1 + (Number(p.porcentaje_indirecto) || 0));
  }

  get diferenciaFinal(): number {
    return (Number(this.presupuesto?.total) || 0) - this.liquidacionTotal;
  }

  get faltanObligatorios(): string[] {
    return PUNTOS.filter(pt => pt.obligatorio && !this.form[pt.clave]).map(pt => pt.titulo);
  }

  async cerrar() {
    const p = this.presupuesto, r = this.resumen;
    if (!p || !r) return;
    if (this.faltanObligatorios.length) {
      this.notif.advertencia('Para cerrar falta: ' + this.faltanObligatorios.join(', ') + '.');
      return;
    }
    if (!this.form.fecha_recepcion) { this.notif.advertencia('Indique la fecha de recepción de la obra.'); return; }
    const aviso = r.avanceFisico < 99.5
      ? `\n\nAtención: el avance físico es ${r.avanceFisico.toFixed(1)} %. Los rubros no ejecutados quedarán como saldo a favor.` : '';
    if (!confirm(`¿Cerrar el presupuesto "${p.nombre}"?\nLiquidación: ${exacto(this.liquidacionTotal, '$ ')}${aviso}\n\nEl cierre es definitivo: ya no se podrán registrar avances ni reabrir.`)) return;

    this.procesando = true;
    this.cdr.markForCheck();
    const error = await this.fases.cerrar(p, { ...this.form, costo_real_total: Math.round(r.costoReal * 100) / 100 });
    this.procesando = false;
    if (error) { this.notif.error(error); this.cdr.markForCheck(); return; }
    this.notif.exito('Presupuesto cerrado: obra recibida y liquidada.');
    Object.assign(p, this.form, { estado: 'CERRADO', fecha_cierre: new Date().toISOString(), costo_real_total: r.costoReal });
    this.cdr.markForCheck();
  }

  // ── Liquidación: Excel e impresión ──
  private reporte(): DefinicionReporte<EjecucionItem> | null {
    const p = this.presupuesto, r = this.resumen;
    if (!p || !r) return null;
    return {
      titulo: 'Liquidación de obra',
      subtitulo: `${p.nombre}${p.numero_tramite ? ' · Trámite ' + p.numero_tramite : ''}`,
      archivo: `liquidacion_${p.nombre.replace(/[^\w]+/g, '_').toLowerCase()}`,
      filtros: [
        { etiqueta: 'Estado', valor: infoEstado(p.estado).etiqueta },
        { etiqueta: 'Recepción', valor: this.form.fecha_recepcion || '—' }
      ],
      resumen: [
        { etiqueta: 'Presupuesto total', valor: exacto(Number(p.total), '$ ') },
        { etiqueta: 'Costo real directo', valor: exacto(r.costoReal, '$ ') },
        { etiqueta: 'Liquidación (con indirectos)', valor: exacto(this.liquidacionTotal, '$ ') },
        { etiqueta: 'Avance físico', valor: r.avanceFisico.toFixed(1) + ' %' }
      ],
      columnas: [
        { titulo: 'Código', ancho: 10, valor: f => f.item.rubro_codigo },
        { titulo: 'Rubro', ancho: 40, valor: f => f.item.rubro_descripcion },
        { titulo: 'Unidad', ancho: 8, valor: f => f.item.unidad_medida || 'u' },
        { titulo: 'Cant. presupuestada', tipo: 'numero', ancho: 14, valor: f => Number(f.item.cantidad) },
        { titulo: 'Cant. ejecutada', tipo: 'numero', ancho: 14, valor: f => f.cantidadEjecutada },
        { titulo: 'Diferencia', tipo: 'numero', ancho: 12, valor: f => this.diferenciaCantidad(f) },
        { titulo: 'Valor presupuestado', tipo: 'moneda', ancho: 16, total: true, valor: f => Number(f.item.total) },
        { titulo: 'Costo real', tipo: 'moneda', ancho: 14, total: true, valor: f => f.costoReal },
        { titulo: 'Saldo', tipo: 'moneda', ancho: 14, total: true, valor: f => this.saldo(f) }
      ],
      filas: r.filas,
      horizontal: true
    };
  }

  exportar() { const d = this.reporte(); if (d) exportarExcel(d); }
  imprimir() { const d = this.reporte(); if (d) imprimirReporte(d); }
}
