import { Component, Input, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { PermisosService } from '../../core/services/permisos.service';
import { PASOS_FASES } from './fases';

/**
 * Barra con las 4 fases del presupuesto (Elaboración → Aprobación → Control → Cierre).
 * Se muestra arriba de cada pantalla del ciclo y permite saltar entre ellas.
 */
@Component({
  selector: 'app-flujo-fases',
  standalone: true,
  imports: [RouterLink, MatIconModule],
  template: `
    <nav class="flujo" aria-label="Fases del presupuesto">
      @for (p of pasos; track p.codigo; let i = $index) {
        @if (i > 0) { <span class="flujo__linea" [class.flujo__linea--hecha]="i <= indiceActual"></span> }
        @if (permitido(p.codigo) && p.codigo !== actual) {
          <a class="flujo__paso" [routerLink]="p.ruta" [class.flujo__paso--hecho]="i < indiceActual">
            <span class="flujo__numero">{{ i + 1 }}</span>
            <span class="flujo__nombre"><mat-icon>{{ p.icono }}</mat-icon>{{ p.nombre }}</span>
          </a>
        } @else {
          <span class="flujo__paso" [class.flujo__paso--actual]="p.codigo === actual"
                [class.flujo__paso--bloqueado]="!permitido(p.codigo)"
                [title]="permitido(p.codigo) ? '' : 'Su rol no tiene acceso a esta fase'">
            <span class="flujo__numero">{{ i + 1 }}</span>
            <span class="flujo__nombre"><mat-icon>{{ p.icono }}</mat-icon>{{ p.nombre }}</span>
          </span>
        }
      }
    </nav>
  `,
  styles: [`
    .flujo { display: flex; align-items: center; gap: 0; margin: 0 0 22px; padding: 14px 18px;
             background: var(--jk-card); border: 1px solid var(--jk-borde); border-radius: var(--jk-radio);
             box-shadow: var(--jk-sombra); overflow-x: auto; }
    .flujo__paso { display: inline-flex; align-items: center; gap: 9px; padding: 6px 12px 6px 6px; border-radius: 999px;
                   text-decoration: none; color: var(--jk-texto); font-size: 13px; font-weight: 600; white-space: nowrap;
                   transition: background .15s ease; }
    a.flujo__paso:hover { background: var(--jk-acento-suave); }
    .flujo__numero { width: 26px; height: 26px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;
                     font-size: 12px; font-weight: 700; border: 2px solid var(--jk-borde-fuerte); background: var(--jk-card); }
    .flujo__nombre { display: inline-flex; align-items: center; gap: 5px; }
    .flujo__nombre mat-icon { font-size: 17px; width: 17px; height: 17px; }
    .flujo__paso--hecho .flujo__numero { background: var(--jk-exito); border-color: var(--jk-exito); color: #fff; }
    .flujo__paso--actual { background: var(--jk-primario); color: #fff; }
    .flujo__paso--actual .flujo__numero { background: var(--jk-acento); border-color: var(--jk-acento); color: #fff; }
    .flujo__paso--bloqueado { opacity: .45; cursor: not-allowed; }
    .flujo__linea { flex: 1; min-width: 24px; height: 2px; margin: 0 6px; background: var(--jk-borde-fuerte); }
    .flujo__linea--hecha { background: var(--jk-exito); }
  `]
})
export class FlujoFasesComponent {
  private readonly permisos = inject(PermisosService);
  /** Código de la opción actual (PROC_PRESUPUESTO, PROC_PRES_APROBACION…). */
  @Input({ required: true }) actual = '';
  readonly pasos = PASOS_FASES;

  get indiceActual(): number {
    return this.pasos.findIndex(p => p.codigo === this.actual);
  }

  permitido(codigo: string): boolean {
    return this.permisos.sinParametrizar() || this.permisos.puede(codigo);
  }
}
