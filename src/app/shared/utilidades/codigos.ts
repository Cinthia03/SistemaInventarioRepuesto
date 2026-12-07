/**
 * Generación automática de códigos.
 * El usuario no escribe códigos: el sistema los arma a partir del nombre
 * y garantiza que no se repitan.
 */

/** "Jefe de Bodega" → "jefe_de_bodega" (sin tildes, espacios ni símbolos). */
export function aSlug(texto: string, maximo = 30): string {
  return (texto || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maximo)
    .replace(/_+$/g, '');
}

/** Devuelve `base`, o `base_2`, `base_3`… si ya existe (sin distinguir mayúsculas). */
export function codigoUnico(base: string, existentes: Iterable<string>, maximo = 40): string {
  const usados = new Set(Array.from(existentes, c => (c || '').toLowerCase()));
  if (!usados.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const sufijo = `_${n}`;
    const candidato = base.slice(0, maximo - sufijo.length) + sufijo;
    if (!usados.has(candidato.toLowerCase())) return candidato;
  }
}
