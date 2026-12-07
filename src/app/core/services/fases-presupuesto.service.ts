import { Injectable, inject } from '@angular/core';
import { SupabaseService } from './supabase.service';
import { AuditoriaService } from './auditoria.service';
import { usuarioActual } from './rol';
import { leerTodo } from '../../shared/utilidades/supabase-todo';
import { AvanceFase, EstadoPresupuesto, ItemFase, PresupuestoFase } from '../../presupuesto/fases/fases';
import { Capitulo, ItemCronograma, ProgramacionGuardada } from '../../presupuesto/fases/cronograma/cronograma-calculo';

const AVISO_CRONOGRAMA = 'Falta ejecutar sql/PRESUPUESTO_CRONOGRAMA.sql en Supabase (tabla del cronograma valorado).';
const AVISO_SQL = 'Falta ejecutar sql/PRESUPUESTO_FASES.sql en Supabase (estado del presupuesto y partes de avance).';

/** Traduce el error de Supabase a un mensaje entendible. */
export function mensajeFases(error: any): string {
  const msg: string = error?.message || String(error || '');
  // Columna o tabla inexistente: no se ejecutó el script de fases
  if (['42703', '42P01', 'PGRST204', 'PGRST205'].includes(error?.code)
      || (/estado|presupuesto_avances/.test(msg) && /does not exist|schema cache/.test(msg))) {
    return AVISO_SQL;
  }
  if (msg.startsWith('PRESUPUESTO_BLOQUEADO:')) return msg.replace('PRESUPUESTO_BLOQUEADO:', '').trim();
  return msg || 'Error desconocido';
}

/**
 * Fases del presupuesto: aprobación, control (partes de avance) y cierre.
 * Las consultas se filtran solas por la empresa del usuario (supabase.service).
 */
@Injectable({ providedIn: 'root' })
export class FasesPresupuestoService {
  private readonly db = inject(SupabaseService).supabase;
  private readonly auditoria = inject(AuditoriaService);

  async listar(estados?: EstadoPresupuesto[]): Promise<{ data: PresupuestoFase[]; error: string | null }> {
    let q = this.db.from('presupuestos').select('*').order('creado_en', { ascending: false });
    if (estados?.length) q = q.in('estado', estados);
    const { data, error } = await q;
    return { data: ((data ?? []) as any[]).map(p => ({ ...p, estado: p.estado || 'BORRADOR' })), error: error ? mensajeFases(error) : null };
  }

  async items(presupuestoId: number): Promise<ItemFase[]> {
    const { data } = await leerTodo<ItemFase>((d, h) => this.db.from('presupuesto_items')
      .select('id, presupuesto_id, categoria_nombre, subcategoria_nombre, rubro_codigo, rubro_descripcion, unidad_medida, costo_unitario, cantidad, total')
      .eq('presupuesto_id', presupuestoId).order('id').range(d, h));
    return data.sort((a, b) => a.rubro_codigo.localeCompare(b.rubro_codigo, undefined, { numeric: true }));
  }

  async avances(presupuestoId: number): Promise<{ data: AvanceFase[]; error: string | null }> {
    const { data, error } = await leerTodo<AvanceFase>((d, h) => this.db.from('presupuesto_avances')
      .select('*').eq('presupuesto_id', presupuestoId).order('fecha').order('id').range(d, h));
    return { data, error: error ? mensajeFases(error) : null };
  }

  // ── Aprobación ─────────────────────────────
  async aprobar(p: PresupuestoFase, observacion: string): Promise<string | null> {
    const { data, error } = await this.db.from('presupuestos').update({
      estado: 'APROBADO',
      aprobado_por: usuarioActual() || null,
      fecha_aprobacion: new Date().toISOString(),
      observacion_aprobacion: observacion || null
    }).eq('id', p.id).in('estado', ['BORRADOR', 'RECHAZADO']).select('id');
    if (error) return mensajeFases(error);
    if (!data?.length) return 'El presupuesto cambió de estado; actualice la lista.';
    this.auditoria.registrar('EDITAR', 'PRESUPUESTO', `Presupuesto "${p.nombre}" APROBADO${observacion ? ': ' + observacion : ''}`);
    return null;
  }

  async rechazar(p: PresupuestoFase, motivo: string): Promise<string | null> {
    const { data, error } = await this.db.from('presupuestos').update({
      estado: 'RECHAZADO',
      aprobado_por: usuarioActual() || null,
      fecha_aprobacion: new Date().toISOString(),
      observacion_aprobacion: motivo
    }).eq('id', p.id).in('estado', ['BORRADOR']).select('id');
    if (error) return mensajeFases(error);
    if (!data?.length) return 'El presupuesto cambió de estado; actualice la lista.';
    this.auditoria.registrar('EDITAR', 'PRESUPUESTO', `Presupuesto "${p.nombre}" RECHAZADO: ${motivo}`);
    return null;
  }

  /**
   * Un presupuesto aprobado no vuelve atrás: para ajustarlo se crea una COPIA
   * (nueva versión en elaboración) con sus rubros y cantidades. Devuelve el id nuevo.
   */
  async copiar(p: { id: number; nombre: string }): Promise<{ id: number | null; error: string | null }> {
    const { data, error } = await this.db.rpc('presupuesto_copiar', { p_id: p.id });
    if (error) {
      const sinFuncion = error.code === 'PGRST202' || error.code === '42883';
      return { id: null, error: sinFuncion ? 'Falta ejecutar sql/PRESUPUESTO_COPIAS.sql en Supabase (función presupuesto_copiar).' : mensajeFases(error) };
    }
    this.auditoria.registrar('CREAR', 'PRESUPUESTO', `Copia del presupuesto "${p.nombre}" para ajustar (nuevo #${data})`);
    return { id: Number(data), error: null };
  }

  // ── Control ────────────────────────────────
  async registrarAvance(p: PresupuestoFase, item: ItemFase, a: { fecha: string; cantidad: number; costo_real: number; observacion: string }): Promise<string | null> {
    const { error } = await this.db.from('presupuesto_avances').insert({
      presupuesto_id: p.id,
      item_id: item.id,
      fecha: a.fecha,
      cantidad: a.cantidad,
      costo_real: a.costo_real,
      observacion: a.observacion || null,
      usuario: usuarioActual() || null
    });
    if (error) return mensajeFases(error);
    if (p.estado === 'APROBADO') {
      await this.db.from('presupuestos')
        .update({ estado: 'EN_EJECUCION', fecha_inicio_ejecucion: a.fecha })
        .eq('id', p.id).eq('estado', 'APROBADO');
    }
    this.auditoria.registrar('CREAR', 'PRESUPUESTO',
      `Avance en "${p.nombre}": ${item.rubro_codigo} ${item.rubro_descripcion} · ${a.cantidad} ${item.unidad_medida || 'u'}`);
    return null;
  }

  async eliminarAvance(p: PresupuestoFase, avance: AvanceFase): Promise<string | null> {
    const { error } = await this.db.from('presupuesto_avances').delete().eq('id', avance.id);
    if (error) return mensajeFases(error);
    this.auditoria.registrar('ELIMINAR', 'PRESUPUESTO', `Avance eliminado en "${p.nombre}" (${avance.fecha})`);
    return null;
  }

  // ── Cierre ─────────────────────────────────
  async cerrar(p: PresupuestoFase, datos: {
    fecha_recepcion: string; obra_conforme: boolean; observaciones_resueltas: boolean;
    acta_recepcion: boolean; planos_as_built: boolean; observacion_cierre: string; costo_real_total: number;
  }): Promise<string | null> {
    const { data, error } = await this.db.from('presupuestos').update({
      ...datos,
      observacion_cierre: datos.observacion_cierre || null,
      estado: 'CERRADO',
      fecha_cierre: new Date().toISOString(),
      cerrado_por: usuarioActual() || null
    }).eq('id', p.id).in('estado', ['APROBADO', 'EN_EJECUCION']).select('id');
    if (error) return mensajeFases(error);
    if (!data?.length) return 'El presupuesto cambió de estado; actualice la lista.';
    this.auditoria.registrar('EDITAR', 'PRESUPUESTO', `Presupuesto "${p.nombre}" CERRADO (obra recibida y liquidada)`);
    return null;
  }

  // ── Cronograma valorado ────────────────────
  async datosCronograma(presupuestoId: number): Promise<{ items: ItemCronograma[]; programacion: ProgramacionGuardada[]; error: string | null }> {
    const [it, pr] = await Promise.all([
      leerTodo<ItemCronograma>((d, h) => this.db.from('presupuesto_items')
        .select('categoria_clave, categoria_nombre, categoria_codigo, subcategoria_nombre, subcategoria_codigo, rubro_codigo, rubro_descripcion, total')
        .eq('presupuesto_id', presupuestoId).order('id').range(d, h)),
      this.db.from('presupuesto_cronograma').select('grupo, semana_inicio, duracion').eq('presupuesto_id', presupuestoId)
    ]);
    const errPr = pr.error;
    const sinTabla = !!errPr && (['42P01', 'PGRST205', '42703', 'PGRST204'].includes(errPr.code) || /presupuesto_cronograma|cronograma_inicio/.test(errPr.message));
    return {
      items: it.data,
      programacion: (pr.data ?? []) as ProgramacionGuardada[],
      error: it.error ? mensajeFases(it.error) : errPr ? (sinTabla ? AVISO_CRONOGRAMA : mensajeFases(errPr)) : null
    };
  }

  async guardarCronograma(p: PresupuestoFase, inicio: string, capitulos: Capitulo[]): Promise<string | null> {
    const { error: e1 } = await this.db.from('presupuestos').update({ cronograma_inicio: inicio || null }).eq('id', p.id);
    if (e1) return /cronograma_inicio/.test(e1.message) ? AVISO_CRONOGRAMA : mensajeFases(e1);
    if (capitulos.length) {
      const filas = capitulos.map(c => ({
        presupuesto_id: p.id, grupo: c.grupo, semana_inicio: c.inicio, duracion: c.duracion, actualizado_en: new Date().toISOString()
      }));
      const { error } = await this.db.from('presupuesto_cronograma').upsert(filas, { onConflict: 'presupuesto_id,grupo' });
      if (error) return ['42P01', 'PGRST205'].includes(error.code) ? AVISO_CRONOGRAMA : mensajeFases(error);
    }
    this.auditoria.registrar('EDITAR', 'PRESUPUESTO', `Cronograma valorado de "${p.nombre}" guardado (${capitulos.length} capítulos)`);
    return null;
  }

}
