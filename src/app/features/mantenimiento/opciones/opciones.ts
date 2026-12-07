import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { Opcion, SeguridadService } from '../../../core/services/seguridad.service';
import { AuditoriaService } from '../../../core/services/auditoria.service';
import { PermisosService } from '../../../core/services/permisos.service';
import { esSoloLectura } from '../../../core/services/rol';
import { CODIGOS_SISTEMA, MODULOS_MENU, OPCIONES_ADMIN } from '../../../core/menu/menu.config';
import { PaginadorComponent } from '../../../shared/components/paginador/paginador';
import { Paginacion } from '../../../shared/components/paginador/paginacion';
import { NotificacionService } from '../../../core/services/notificacion.service';
import { aSlug, codigoUnico } from '../../../shared/utilidades/codigos';

type FormOpcion = Omit<Opcion, 'id'>;

/** Prefijo del código de opción según el módulo del menú (igual que las opciones del sistema). */
const PREFIJO_MODULO: Record<string, string> = {
  INICIO: 'INICIO',
  MANTENIMIENTO: 'MANT',
  PARAMETRIZACION: 'PARAM',
  PROCESOS: 'PROC',
  REPORTES: 'REP'
};

/** Íconos sugeridos (Material Icons) para elegir rápido. */
const ICONOS_SUGERIDOS = [
  'home', 'group', 'badge', 'list_alt', 'rule', 'manage_accounts', 'inventory_2', 'calculate',
  'request_quote', 'query_stats', 'assignment', 'insights', 'policy', 'construction', 'engineering',
  'local_shipping', 'warehouse', 'description', 'folder', 'settings', 'bar_chart', 'event'
];

@Component({
  selector: 'app-opciones',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, PaginadorComponent],
  templateUrl: './opciones.html',
  styleUrls: ['../../../shared/estilos/pagina-admin.css', '../usuarios/usuarios.css', './opciones.css']
})
export class OpcionesComponent implements OnInit {
  private readonly notif = inject(NotificacionService);
  /** Paginación de la tabla (lado cliente). */
  readonly pag = new Paginacion();

  /** La app es zoneless: tras cada consulta a Supabase se pide repintar la vista. */
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly seguridad = inject(SeguridadService);
  private readonly auditoria = inject(AuditoriaService);
  private readonly permisos = inject(PermisosService);

  readonly modulos = MODULOS_MENU;
  readonly iconos = ICONOS_SUGERIDOS;
  readonly soloLectura = esSoloLectura();

  opciones: Opcion[] = [];
  rolesPorOpcion = new Map<number, number>();
  cargando = true;
  guardando = false;
  sinTabla = false;
  busqueda = '';
  filtroModulo = '';

  form: FormOpcion = this.vacio();
  editandoId: number | null = null;
  /** Formulario desplegable: oculto al entrar; se abre al hacer clic en su cabecera o al editar. */
  formAbierto = false;

  async ngOnInit() {
    await this.cargar();
  }

  /** Las opciones del sistema tienen pantalla propia: su código y ruta no se cambian. */
  esSistema(o: { codigo: string }): boolean {
    return CODIGOS_SISTEMA.has(o.codigo);
  }

  get editandoSistema(): boolean {
    return !!this.editandoId && this.esSistema(this.form);
  }

  /**
   * Código de la opción: lo genera el sistema con el prefijo del módulo y el nombre
   * (ej. Procesos + "Compras" → PROC_COMPRAS). Al editar se conserva el código original.
   */
  get codigoPrevio(): string {
    if (this.editandoId) return this.form.codigo;
    const nombre = aSlug(this.form.nombre, 30).toUpperCase();
    if (!nombre) return '';
    const prefijo = PREFIJO_MODULO[this.form.modulo] ?? aSlug(this.form.modulo, 8).toUpperCase();
    return codigoUnico(`${prefijo}_${nombre}`, this.opciones.map(o => o.codigo), 40);
  }

  nombreModulo(codigo: string): string {
    return this.modulos.find(m => m.codigo === codigo)?.nombre || codigo;
  }

  get filtradas(): Opcion[] {
    const q = this.busqueda.trim().toLowerCase();
    return this.opciones.filter(o =>
      (!this.filtroModulo || o.modulo === this.filtroModulo) &&
      (!q || o.codigo.toLowerCase().includes(q) || o.nombre.toLowerCase().includes(q) || o.ruta.toLowerCase().includes(q))
    );
  }

  async cargar() {
    try {
      this.cargando = true;
      const { data, error } = await this.seguridad.listarOpciones();
      if (error) { this.sinTabla = true; return; }
      this.opciones = ((data ?? []) as Opcion[]).sort((a, b) =>
        this.modulos.findIndex(m => m.codigo === a.modulo) - this.modulos.findIndex(m => m.codigo === b.modulo) || a.orden - b.orden);
      this.rolesPorOpcion = await this.seguridad.rolesPorOpcion();
    } finally {
      this.cargando = false;
      this.cdr.markForCheck();
    }
  }

  alternarForm() {
    if (this.formAbierto && this.editandoId) this.nuevo();   // cerrar cancela la edición
    else this.formAbierto = !this.formAbierto;
  }

  private irAlFormulario() {
    setTimeout(() => document.querySelector('.form-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  nuevo(limpiarMensaje = true) {
    this.formAbierto = false;
    this.editandoId = null;
    this.form = this.vacio();
  }

  editar(o: Opcion) {
    this.formAbierto = true;
    this.irAlFormulario();
    this.editandoId = o.id;
    const { id, ...resto } = o;
    this.form = { ...resto, icono: resto.icono || '' };
  }

  async guardar() {
    try {
      const f = this.form;
      f.nombre = (f.nombre || '').trim();
      f.codigo = this.codigoPrevio;
      f.ruta = (f.ruta || '').trim();
      if (f.ruta && !f.ruta.startsWith('/')) f.ruta = '/' + f.ruta;

      if (!f.codigo || !f.nombre || !f.modulo || !f.ruta) {
        this.mostrar('advertencia', 'Complete nombre, módulo y ruta.');
        return;
      }
      if (this.editandoId && OPCIONES_ADMIN.includes(f.codigo) && !f.activo) {
        this.mostrar('advertencia', 'Esta opción es necesaria para administrar el sistema y no se puede desactivar.');
        return;
      }

      const datos: FormOpcion = {
        codigo: f.codigo, nombre: f.nombre, modulo: f.modulo, ruta: f.ruta,
        icono: f.icono || null, orden: Number(f.orden) || 0, activo: f.activo
      };

      this.guardando = true;
      if (this.editandoId) {
        const { error } = await this.seguridad.actualizarOpcion(this.editandoId, datos);
        if (error) { this.mostrar('error', 'No se pudo actualizar: ' + error.message); return; }
        this.auditoria.registrar('EDITAR', 'OPCIONES', `Opción ${f.codigo} (${f.nombre})`);
        this.mostrar('ok', 'Opción actualizada.');
      } else {
        const { error } = await this.seguridad.crearOpcion(datos);
        if (error) { this.mostrar('error', 'No se pudo crear: ' + error.message); return; }
        this.auditoria.registrar('CREAR', 'OPCIONES', `Opción ${f.codigo} → ${f.ruta}`);
        this.mostrar('ok', `Opción creada con el código "${f.codigo}". Asígnela a los roles en Parametrización > Opciones x Rol.`);
      }
      this.nuevo(false);
      await this.cargar();
      await this.permisos.cargar(true); // refresca nombres/orden del menú
    } finally {
      this.guardando = false;
      this.cdr.markForCheck();
    }
  }

  async alternarActivo(o: Opcion) {
    try {
      if (OPCIONES_ADMIN.includes(o.codigo) && o.activo) {
        this.mostrar('advertencia', 'Esta opción es necesaria para administrar el sistema y no se puede desactivar.');
        return;
      }
      const { error } = await this.seguridad.actualizarOpcion(o.id, { activo: !o.activo });
      if (error) { this.mostrar('error', error.message); return; }
      o.activo = !o.activo;
      this.auditoria.registrar('EDITAR', 'OPCIONES', `Opción ${o.codigo} ${o.activo ? 'activada' : 'desactivada'}`);
      await this.permisos.cargar(true);
    } finally {
      this.cdr.markForCheck();
    }
  }

  async eliminar(o: Opcion) {
    try {
      if (this.esSistema(o)) {
        this.mostrar('advertencia', 'Las opciones del sistema no se eliminan; puede desactivarlas.');
        return;
      }
      if (!confirm(`¿Eliminar la opción "${o.nombre}"? Se quitará de todos los roles.`)) return;
      const { error } = await this.seguridad.eliminarOpcion(o.id);
      if (error) { this.mostrar('error', 'No se pudo eliminar: ' + error.message); return; }
      this.auditoria.registrar('ELIMINAR', 'OPCIONES', `Opción ${o.codigo}`);
      this.mostrar('ok', 'Opción eliminada.');
      if (this.editandoId === o.id) this.nuevo(false);
      await this.cargar();
      await this.permisos.cargar(true);
    } finally {
      this.cdr.markForCheck();
    }
  }

  private vacio(): FormOpcion {
    return { codigo: '', nombre: '', modulo: 'PROCESOS', ruta: '/', icono: '', orden: 0, activo: true };
  }

  private mostrar(tipo: 'ok' | 'error' | 'advertencia', texto: string) {
    if (tipo === 'ok') this.notif.exito(texto);
    else if (tipo === 'error') this.notif.error(texto);
    else this.notif.advertencia(texto);
  }
}
