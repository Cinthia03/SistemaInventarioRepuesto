import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { Rol, SeguridadService } from '../../../core/services/seguridad.service';
import { AuditoriaService } from '../../../core/services/auditoria.service';
import { PermisosService } from '../../../core/services/permisos.service';
import { esSoloLectura, rolActual } from '../../../core/services/rol';
import { ROLES_ADMIN } from '../../../core/menu/menu.config';
import { PaginadorComponent } from '../../../shared/components/paginador/paginador';
import { Paginacion } from '../../../shared/components/paginador/paginacion';
import { NotificacionService } from '../../../core/services/notificacion.service';
import { aSlug, codigoUnico } from '../../../shared/utilidades/codigos';

@Component({
  selector: 'app-roles',
  standalone: true,
  imports: [CommonModule, FormsModule, MatIconModule, RouterLink, PaginadorComponent],
  templateUrl: './roles.html',
  styleUrls: ['../../../shared/estilos/pagina-admin.css', '../usuarios/usuarios.css']
})
export class RolesComponent implements OnInit {
  private readonly notif = inject(NotificacionService);
  /** Paginación de la tabla (lado cliente). */
  readonly pag = new Paginacion();

  /** La app es zoneless: tras cada consulta a Supabase se pide repintar la vista. */
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly seguridad = inject(SeguridadService);
  private readonly auditoria = inject(AuditoriaService);
  private readonly permisos = inject(PermisosService);

  roles: Rol[] = [];
  usuariosPorRol = new Map<string, number>();
  opcionesPorRol = new Map<number, number>();
  cargando = true;
  guardando = false;
  sinTabla = false;
  busqueda = '';

  form: Rol = this.vacio();
  editandoId: number | null = null;
  /** Formulario desplegable: oculto al entrar; se abre al hacer clic en su cabecera o al editar. */
  formAbierto = false;

  readonly soloLectura = esSoloLectura();

  async ngOnInit() {
    await this.cargar();
  }

  get filtrados(): Rol[] {
    const q = this.busqueda.trim().toLowerCase();
    return this.roles.filter(r => !q || r.codigo.includes(q) || r.nombre.toLowerCase().includes(q));
  }

  /**
   * Código del rol: lo genera el sistema a partir del nombre (ej. "Jefe de Bodega" → jefe_de_bodega).
   * Al editar se conserva el código original, porque es el que tienen guardado los usuarios.
   */
  get codigoPrevio(): string {
    if (this.editandoId) return this.form.codigo;
    const base = aSlug(this.form.nombre, 30);
    return base ? codigoUnico(base, this.roles.map(r => r.codigo), 30) : '';
  }

  esAdmin(r: Rol): boolean {
    return ROLES_ADMIN.includes(r.codigo);
  }

  async cargar() {
    try {
      this.cargando = true;
      const { data, error } = await this.seguridad.listarRoles();
      if (error) { this.sinTabla = true; return; }
      this.roles = (data ?? []) as Rol[];
      [this.usuariosPorRol, this.opcionesPorRol] = await Promise.all([
        this.seguridad.usuariosPorRol(), this.seguridad.opcionesPorRol()
      ]);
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

  editar(r: Rol) {
    this.formAbierto = true;
    this.irAlFormulario();
    this.editandoId = r.id ?? null;
    this.form = { ...r, descripcion: r.descripcion ?? '' };
  }

  async guardar() {
    try {
      const f = this.form;
      f.nombre = (f.nombre || '').trim();
      if (!f.nombre) { this.mostrar('advertencia', 'Ingrese el nombre del rol.'); return; }
      f.codigo = this.codigoPrevio;
      if (!f.codigo) { this.mostrar('advertencia', 'El nombre debe tener al menos una letra o número.'); return; }
      if (this.editandoId && this.esAdmin(f) && (!f.activo || f.solo_lectura)) {
        this.mostrar('advertencia', 'El rol administrador debe permanecer activo y con permisos de escritura.');
        return;
      }

      this.guardando = true;
      if (this.editandoId) {
        const { error } = await this.seguridad.actualizarRol(this.editandoId, {
          nombre: f.nombre, descripcion: f.descripcion || null, solo_lectura: f.solo_lectura, activo: f.activo
        });
        if (error) { this.mostrar('error', 'No se pudo actualizar: ' + error.message); return; }
        this.auditoria.registrar('EDITAR', 'ROLES', `Rol ${f.codigo}`);
        this.mostrar('ok', 'Rol actualizado.');
      } else {
        const { error } = await this.seguridad.crearRol({
          codigo: f.codigo, nombre: f.nombre, descripcion: f.descripcion || null, solo_lectura: f.solo_lectura, activo: f.activo
        });
        if (error) { this.mostrar('error', 'No se pudo crear: ' + error.message); return; }
        this.auditoria.registrar('CREAR', 'ROLES', `Rol ${f.codigo}`);
        this.mostrar('ok', `Rol creado con el código "${f.codigo}". Asigne sus opciones en Parametrización > Opciones x Rol.`);
      }
      if (f.codigo === rolActual()) await this.permisos.cargar(true);
      this.nuevo(false);
      await this.cargar();
    } finally {
      this.guardando = false;
      this.cdr.markForCheck();
    }
  }

  async eliminar(r: Rol) {
    try {
      if (this.esAdmin(r)) {
        this.mostrar('advertencia', 'El rol Administrador está protegido y no se puede eliminar: sin él nadie podría administrar usuarios, roles ni permisos. Puede editar su nombre y descripción.');
        return;
      }
      const usuarios = this.usuariosPorRol.get(r.codigo) || 0;
      if (usuarios > 0) {
        this.mostrar('advertencia', `No se puede eliminar: ${usuarios} usuario(s) tienen este rol. Reasígnelos en Usuarios x Rol.`);
        return;
      }
      if (!confirm(`¿Eliminar el rol "${r.nombre}"? También se quitarán sus permisos.`)) return;
      const { error } = await this.seguridad.eliminarRol(r.id!);
      if (error) { this.mostrar('error', 'No se pudo eliminar: ' + error.message); return; }
      this.auditoria.registrar('ELIMINAR', 'ROLES', `Rol ${r.codigo}`);
      this.mostrar('ok', 'Rol eliminado.');
      if (this.editandoId === r.id) this.nuevo(false);
      await this.cargar();
    } finally {
      this.cdr.markForCheck();
    }
  }

  private vacio(): Rol {
    return { codigo: '', nombre: '', descripcion: '', solo_lectura: false, activo: true };
  }

  private mostrar(tipo: 'ok' | 'error' | 'advertencia', texto: string) {
    if (tipo === 'ok') this.notif.exito(texto);
    else if (tipo === 'error') this.notif.error(texto);
    else this.notif.advertencia(texto);
  }
}
