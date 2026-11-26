import { Injectable } from '@angular/core';
import { createClient } from '@supabase/supabase-js';
import { environment } from '../../../environments/environment';
import { esSoloLectura, MENSAJE_SOLO_LECTURA, usuarioActual } from './rol';
import { empresaActual, TABLAS_CON_EMPRESA } from './empresa';

const METODOS_CON_FILTRO = ['GET', 'HEAD', 'PATCH', 'DELETE'];

function urlDe(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

/** Agrega la empresa a una fila (objeto) si todavía no la trae. */
function conEmpresa(fila: unknown, empresa: string): unknown {
  if (fila && typeof fila === 'object' && !Array.isArray(fila)) {
    const f = fila as Record<string, unknown>;
    if (f['empresa'] === undefined || f['empresa'] === null || f['empresa'] === '') {
      return { ...f, empresa };
    }
  }
  return fila;
}

/**
 * Multiempresa: aplica la empresa del usuario conectado a cada petición
 * a una tabla que tenga la columna `empresa` (ver empresa.ts).
 *   - GET / HEAD / PATCH / DELETE  →  ?empresa=eq.<empresa>
 *     (si la consulta ya trae una condición sobre empresa, no se toca)
 *   - POST (insert / upsert)       →  agrega "empresa" a cada fila del cuerpo
 * Sin sesión (pantalla de login) no se aplica nada.
 */
function aplicarEmpresa(input: RequestInfo | URL, init?: RequestInit): [RequestInfo | URL, RequestInit | undefined] {
  const empresa = empresaActual();
  if (!empresa || input instanceof Request) return [input, init];

  const url = new URL(urlDe(input));
  const coincidencia = url.pathname.match(/\/rest\/v1\/([^/]+)$/);   // las funciones (/rpc/...) no entran
  if (!coincidencia) return [input, init];
  const tabla = decodeURIComponent(coincidencia[1]);
  if (!TABLAS_CON_EMPRESA.has(tabla)) return [input, init];

  const metodo = (init?.method || 'GET').toUpperCase();

  if (METODOS_CON_FILTRO.includes(metodo)) {
    if (!url.searchParams.has('empresa')) url.searchParams.append('empresa', `eq.${empresa}`);
    return [url.toString(), init];
  }

  if (metodo === 'POST' && typeof init?.body === 'string') {
    try {
      const cuerpo = JSON.parse(init.body);
      const nuevo = Array.isArray(cuerpo) ? cuerpo.map(f => conEmpresa(f, empresa)) : conEmpresa(cuerpo, empresa);
      // En inserciones de varias filas supabase-js envía ?columns="a","b": empresa debe estar en la lista
      const columnas = url.searchParams.get('columns');
      if (columnas && !columnas.split(',').some(c => c.replace(/"/g, '').trim() === 'empresa')) {
        url.searchParams.set('columns', `${columnas},"empresa"`);
      }
      return [url.toString(), { ...init, body: JSON.stringify(nuevo) }];
    } catch {
      return [input, init];
    }
  }

  return [input, init];
}

/**
 * fetch que usa el cliente de Supabase.
 *  1. Aplica la empresa del usuario (aplicarEmpresa).
 *  2. Si el usuario es de solo consulta, cualquier escritura (POST / PATCH / PUT / DELETE:
 *     insertar, actualizar, eliminar o llamar funciones que modifican datos) se rechaza
 *     aquí mismo, antes de llegar a la base de datos. Las lecturas (GET) funcionan normal.
 */
const fetchSegunRol: typeof fetch = (entrada, opciones) => {
  const [input, init] = aplicarEmpresa(entrada, opciones);
  const metodo = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const url = urlDe(input);
  // La bitácora de auditoría (ingresos/salidas) se registra también para usuarios de consulta.
  const esAuditoria = metodo === 'POST' && url.includes('/rest/v1/auditoria');
  // "Mi perfil": cualquier usuario puede actualizar sus propios datos (nombre y contraseña).
  const esPerfilPropio = metodo === 'PATCH' && url.includes('/rest/v1/usuarios?')
    && new URL(url).searchParams.get('usuario') === `eq.${usuarioActual()}`;
  if (esSoloLectura() && !esAuditoria && !esPerfilPropio && metodo !== 'GET' && metodo !== 'HEAD' && metodo !== 'OPTIONS') {
    const cuerpo = JSON.stringify({ message: MENSAJE_SOLO_LECTURA, code: 'SOLO_LECTURA', details: null, hint: null });
    return Promise.resolve(new Response(cuerpo, { status: 403, headers: { 'Content-Type': 'application/json' } }));
  }
  return fetch(input, init);
};

@Injectable({
  providedIn: 'root'
})
export class SupabaseService {

  supabase = createClient(
    environment.supabaseUrl,
    environment.supabaseKey,
    { global: { fetch: fetchSegunRol } }
  );

}
