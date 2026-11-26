import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { PermisosService } from '../services/permisos.service';
import { SupabaseService } from '../services/supabase.service';
import { opcionDeRuta } from '../menu/menu.config';
import { usuarioActual } from '../services/rol';
import { empresaActual, guardarEmpresa } from '../services/empresa';

/**
 * Protege las pantallas del sistema:
 *  1. Sin sesión iniciada  -> vuelve al login.
 *  2. Sesión sin empresa (iniciada antes del cambio multiempresa) -> la recupera
 *     de la tabla usuarios; si no se puede, vuelve al login.
 *  3. Sin permiso para la opción (Opciones x Rol) -> vuelve a Inicio.
 */
export const accesoGuard: CanActivateFn = async (_route, state) => {
  const router = inject(Router);
  const permisos = inject(PermisosService);
  const db = inject(SupabaseService).supabase;

  const usuario = usuarioActual();
  if (!usuario) {
    return router.createUrlTree(['/login']);
  }

  if (!empresaActual()) {
    const { data } = await db.from('usuarios').select('empresa').eq('usuario', usuario).maybeSingle();
    if (!data?.empresa) {
      localStorage.removeItem('usuario');
      localStorage.removeItem('rol');
      return router.createUrlTree(['/login']);
    }
    guardarEmpresa(data.empresa);
  }

  await permisos.cargar();

  const codigo = opcionDeRuta(state.url);
  if (!codigo || permisos.puede(codigo)) return true;

  return router.createUrlTree(['/inicio'], { queryParams: { sinPermiso: 1 } });
};
