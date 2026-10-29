import { Component, inject } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { NotificacionService, TipoNotificacion } from '../../../core/services/notificacion.service';

const ICONOS: Record<TipoNotificacion, string> = {
  exito: 'check_circle',
  error: 'error',
  advertencia: 'warning',
  info: 'info',
};

/** Pila de notificaciones flotantes (éxito, error, advertencia, información). */
@Component({
  selector: 'app-notificaciones',
  standalone: true,
  imports: [MatIconModule],
  templateUrl: './notificaciones.html',
  styleUrls: ['./notificaciones.css']
})
export class NotificacionesComponent {
  readonly servicio = inject(NotificacionService);

  icono(tipo: TipoNotificacion): string {
    return ICONOS[tipo];
  }
}
