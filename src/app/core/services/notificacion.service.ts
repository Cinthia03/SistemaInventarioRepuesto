import { Injectable, signal } from '@angular/core';

export type TipoNotificacion = 'exito' | 'error' | 'advertencia' | 'info';

export interface Notificacion {
  id: number;
  tipo: TipoNotificacion;
  titulo: string;
  texto: string;
  /** Momento en que se cierra sola (ms desde epoch). */
  vence: number;
  /** Duración total en ms (para la barra de progreso). */
  duracion: number;
}

/** Tiempo que permanece visible cada notificación: 3 segundos. */
export const DURACION_NOTIFICACION_MS = 3 * 1000;

const TITULOS: Record<TipoNotificacion, string> = {
  exito: 'Operación exitosa',
  error: 'Ocurrió un error',
  advertencia: 'Atención',
  info: 'Información',
};

/**
 * Notificaciones flotantes del sistema (esquina superior derecha).
 *   inject(NotificacionService).exito('Usuario creado.')
 * Se muestran con <app-notificaciones /> (incluido en app.html).
 */
@Injectable({ providedIn: 'root' })
export class NotificacionService {
  private secuencia = 0;
  private readonly temporizadores = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly restante = new Map<number, number>();

  readonly lista = signal<Notificacion[]>([]);

  exito(texto: string, titulo?: string) { return this.mostrar('exito', texto, titulo); }
  error(texto: string, titulo?: string) { return this.mostrar('error', texto, titulo); }
  advertencia(texto: string, titulo?: string) { return this.mostrar('advertencia', texto, titulo); }
  info(texto: string, titulo?: string) { return this.mostrar('info', texto, titulo); }

  mostrar(tipo: TipoNotificacion, texto: string, titulo?: string, duracion = DURACION_NOTIFICACION_MS): number {
    // Evita apilar el mismo mensaje dos veces
    const repetida = this.lista().find(n => n.tipo === tipo && n.texto === texto);
    if (repetida) this.cerrar(repetida.id);

    const id = ++this.secuencia;
    const n: Notificacion = { id, tipo, texto, titulo: titulo || TITULOS[tipo], vence: Date.now() + duracion, duracion };
    // Máximo 5 visibles: se descarta la más antigua
    this.lista.update(l => [...l, n].slice(-5));
    this.temporizadores.set(id, setTimeout(() => this.cerrar(id), duracion));
    return id;
  }

  /** Pausa el cierre automático mientras el mouse está encima. */
  pausar(id: number): void {
    const n = this.lista().find(x => x.id === id);
    if (!n || !this.temporizadores.has(id)) return;
    clearTimeout(this.temporizadores.get(id));
    this.temporizadores.delete(id);
    this.restante.set(id, Math.max(1000, n.vence - Date.now()));
  }

  reanudar(id: number): void {
    const ms = this.restante.get(id);
    if (ms === undefined) return;
    this.restante.delete(id);
    this.lista.update(l => l.map(x => (x.id === id ? { ...x, vence: Date.now() + ms } : x)));
    this.temporizadores.set(id, setTimeout(() => this.cerrar(id), ms));
  }

  cerrar(id: number): void {
    this.restante.delete(id);
    clearTimeout(this.temporizadores.get(id));
    this.temporizadores.delete(id);
    this.lista.update(l => l.filter(n => n.id !== id));
  }

  cerrarTodas(): void {
    this.lista().forEach(n => this.cerrar(n.id));
  }
}
