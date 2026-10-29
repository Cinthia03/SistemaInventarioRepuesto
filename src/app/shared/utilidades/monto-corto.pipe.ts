import { Pipe, PipeTransform } from '@angular/core';

export type ModoCorto = 'moneda' | 'cantidad';

/**
 * Abrevia cantidades largas y marca que son aproximadas (≈):
 *   125 430          -> "≈ 125.43 mil"
 *   1 234 567        -> "≈ 1.23 millones"
 *   196 265 275 694  -> "≈ 196.27 mil millones"
 *   2.5e12           -> "≈ 2.5 billones"
 * Por debajo de 100 000 se muestra el valor completo.
 *   modo 'moneda'   -> siempre 2 decimales (99,955.20)
 *   modo 'cantidad' -> hasta 2 decimales (1,250 · 12.5)
 * Use un title con el valor exacto junto al número abreviado.
 */
export function abreviar(valor: number | null | undefined, prefijo = '', modo: ModoCorto = 'moneda'): string {
  const n = Number(valor) || 0;
  const abs = Math.abs(n);
  const signo = n < 0 ? '-' : '';
  const fmt = (x: number) => x.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  if (abs >= 1e12) return `≈ ${signo}${prefijo}${fmt(abs / 1e12)} billones`;
  if (abs >= 1e9) return `≈ ${signo}${prefijo}${fmt(abs / 1e9)} mil millones`;
  if (abs >= 1e6) return `≈ ${signo}${prefijo}${fmt(abs / 1e6)} ${Math.round(abs / 1e4) === 100 ? 'millón' : 'millones'}`;
  if (abs >= 1e5) return `≈ ${signo}${prefijo}${fmt(abs / 1e3)} mil`;
  const dec = modo === 'moneda' ? 2 : 0;
  return `${signo}${prefijo}${abs.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: 2 })}`;
}

/** Valor exacto para el tooltip. */
export function exacto(valor: number | null | undefined, prefijo = '', modo: ModoCorto = 'moneda'): string {
  const dec = modo === 'moneda' ? 2 : 0;
  return prefijo + (Number(valor) || 0).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: 2 });
}

/**
 * Uso: {{ total | montoCorto:'$ ' }}   ·   {{ stock | montoCorto:'':'cantidad' }}
 */
@Pipe({ name: 'montoCorto', standalone: true })
export class MontoCortoPipe implements PipeTransform {
  transform(valor: number | null | undefined, prefijo = '', modo: ModoCorto = 'moneda'): string {
    return abreviar(valor, prefijo, modo);
  }
}
