import { Component, HostListener, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { filter } from 'rxjs';
import { MatIconModule } from '@angular/material/icon';
import { esSoloLectura, rolActual, usuarioActual } from '../../../core/services/rol';
import { empresaActual, guardarEmpresa } from '../../../core/services/empresa';
import { PermisosService } from '../../../core/services/permisos.service';
import { AuditoriaService } from '../../../core/services/auditoria.service';
import { GRUPOS_MENU, GrupoMenu, MENU, ModuloMenu, OpcionMenu, opcionDeRuta } from '../../../core/menu/menu.config';

/** Elemento del submenú: una opción suelta o un grupo de opciones (submenú). */
export interface EntradaMenu {
  codigo: string;
  opcion: OpcionMenu | null;     // opción suelta
  grupo: GrupoMenu | null;       // o grupo con sus opciones
  opciones: OpcionMenu[];
}

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [MatIconModule, RouterLink, RouterLinkActive],
  templateUrl: './header.html',
  styleUrls: ['./header.css']
})
export class HeaderComponent {
  private readonly router = inject(Router);
  private readonly auditoria = inject(AuditoriaService);
  readonly permisos = inject(PermisosService);

  /** Módulo cuyo submenú está abierto. */
  abierto: string | null = null;
  /** Menú móvil desplegado. */
  menuMovil = false;
  /** Submenú (grupo) desplegado dentro del módulo abierto. */
  grupoAbierto: string | null = null;
  private cacheEntradas = new Map<ModuloMenu, EntradaMenu[]>();
  /** Módulo al que pertenece la pantalla actual (para resaltarlo). */
  readonly moduloActivo = signal('');

  constructor() {
    this.permisos.cargar();
    this.actualizarActivo(this.router.url);
    this.router.events
      .pipe(filter(e => e instanceof NavigationEnd))
      .subscribe(e => {
        this.abierto = null;
        this.menuMovil = false;
        this.actualizarActivo((e as NavigationEnd).urlAfterRedirects);
      });
  }

  get menu(): ModuloMenu[] {
    return this.permisos.menu();
  }

  /** Opciones del módulo, agrupando las que pertenecen a un submenú (en la posición de la primera). */
  entradas(m: ModuloMenu): EntradaMenu[] {
    const guardadas = this.cacheEntradas.get(m);
    if (guardadas) return guardadas;
    const res: EntradaMenu[] = [];
    const grupos = new Map<string, EntradaMenu>();
    for (const o of m.opciones) {
      const g = o.grupo ? GRUPOS_MENU[o.grupo] : undefined;
      if (!o.grupo || !g) { res.push({ codigo: o.codigo, opcion: o, grupo: null, opciones: [] }); continue; }
      let entrada = grupos.get(o.grupo);
      if (!entrada) {
        entrada = { codigo: o.grupo, opcion: null, grupo: g, opciones: [] };
        grupos.set(o.grupo, entrada);
        res.push(entrada);
      }
      entrada.opciones.push(o);
    }
    this.cacheEntradas = new Map([[m, res]]);
    return res;
  }

  alternarGrupo(codigo: string, evento: Event) {
    evento.stopPropagation();
    this.grupoAbierto = this.grupoAbierto === codigo ? null : codigo;
  }

  /** El grupo contiene la pantalla actual (se resalta y se abre solo). */
  grupoActivo(e: { opciones: OpcionMenu[] }): boolean {
    const actual = opcionDeRuta(this.router.url);
    return e.opciones.some(o => o.codigo === actual);
  }

  get soloLectura(): boolean {
    return esSoloLectura();
  }

  get usuario(): string {
    return usuarioActual();
  }

  get rol(): string {
    return rolActual();
  }

  get empresa(): string {
    return empresaActual();
  }

  get inicial(): string {
    return (this.usuario || '?').charAt(0).toUpperCase();
  }

  /** Inicio es un enlace directo; los demás módulos abren su submenú. */
  esDirecto(m: ModuloMenu): boolean {
    return m.opciones.length === 1 && m.codigo === 'INICIO';
  }

  alternar(codigo: string, evento: Event) {
    evento.stopPropagation();
    this.abierto = this.abierto === codigo ? null : codigo;
    // Al abrir un módulo, el submenú de la pantalla actual aparece desplegado
    const m = this.menu.find(x => x.codigo === this.abierto);
    const activo = m ? this.entradas(m).find(e => !!e.grupo && this.grupoActivo(e)) : undefined;
    this.grupoAbierto = activo ? activo.codigo : null;
  }

  @HostListener('document:click')
  cerrarMenus() {
    this.abierto = null;
  }

  @HostListener('document:keydown.escape')
  cerrarConEscape() {
    this.abierto = null;
    this.menuMovil = false;
  }

  irInicio() {
    this.router.navigate(['/inicio']);
  }

  async irLogin() {
    await this.auditoria.registrar('SALIDA', 'SESION', 'Cierre de sesión');
    localStorage.removeItem('rol');
    localStorage.removeItem('usuario');
    guardarEmpresa(null);
    this.permisos.limpiar();
    this.router.navigate(['/login']);
  }

  private actualizarActivo(url: string) {
    const modulo = MENU.find(m => m.opciones.some(o => o.codigo === opcionDeRuta(url)));
    this.moduloActivo.set(modulo?.codigo ?? '');
  }
}
