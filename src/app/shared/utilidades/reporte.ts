import { CeldaXlsx, EstiloCelda, generarXlsx, letraColumna } from '../../presupuesto/xlsx-writer';
import { usuarioActual } from '../../core/services/rol';

/**
 * REPORTES CORPORATIVOS (Excel con formato + impresión)
 * Un mismo "reporte" se exporta a Excel (.xlsx con encabezado de la empresa,
 * filtros, resumen y tabla con estilos) o se imprime como documento limpio
 * (solo el reporte, no la pantalla). Así lo que se imprime es lo mismo que
 * se exporta.
 */

export type TipoColumna = 'texto' | 'numero' | 'moneda' | 'porcentaje' | 'fecha';

export interface ColumnaReporte<T> {
  titulo: string;
  valor: (fila: T) => string | number | null | undefined;
  tipo?: TipoColumna;
  /** Ancho en Excel (caracteres). */
  ancho?: number;
  /** Suma la columna en la fila de totales. */
  total?: boolean;
}

export interface DefinicionReporte<T> {
  titulo: string;
  subtitulo?: string;
  /** Nombre del archivo sin extensión. */
  archivo: string;
  filtros?: { etiqueta: string; valor: string }[];
  resumen?: { etiqueta: string; valor: string | number }[];
  columnas: ColumnaReporte<T>[];
  filas: T[];
  horizontal?: boolean;
}

const EMPRESA = 'J KASG S.A';
const SISTEMA = 'Sistema de Inventario y Presupuestos de Obra';

// Paleta corporativa (mismos tonos que styles.css)
const C = {
  carbon: '1C1F22', grafito: '2C3136', grafito2: '3D444B', ocre: 'B8862F',
  arena: 'F4EAD6', fila: 'F9F8F6', borde: 'CDC7BD', texto: '23272B', suave: '6E6A63', blanco: 'FFFFFF',
};

const ahoraTexto = () => new Date().toLocaleString('es-EC', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
});

const numero = (v: unknown) => (typeof v === 'number' ? v : Number(v));

function formatear(v: string | number | null | undefined, tipo: TipoColumna = 'texto'): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = numero(v);
  switch (tipo) {
    case 'moneda': return isFinite(n) ? '$ ' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(v);
    case 'numero': return isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v);
    case 'porcentaje': return isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' %' : String(v);
    default: return String(v);
  }
}

function totales<T>(def: DefinicionReporte<T>): (number | null)[] | null {
  if (!def.columnas.some(c => c.total)) return null;
  return def.columnas.map(c => c.total
    ? def.filas.reduce((s, f) => s + (Number(c.valor(f)) || 0), 0)
    : null);
}

// ============================================================
// EXCEL
// ============================================================
export function exportarExcel<T>(def: DefinicionReporte<T>): void {
  const nCol = def.columnas.length;
  const ultima = letraColumna(nCol - 1);
  const filas: (CeldaXlsx | null)[][] = [];
  const combinadas: string[] = [];
  const altos: Record<number, number> = {};

  const banda = (texto: string, estilo: EstiloCelda, alto?: number) => {
    const r = filas.length + 1;
    filas.push([{ valor: texto, estilo }, ...Array.from({ length: nCol - 1 }, () => ({ estilo }))]);
    if (nCol > 1) combinadas.push(`A${r}:${ultima}${r}`);
    if (alto) altos[r] = alto;
  };

  banda(EMPRESA, { bold: true, size: 16, color: C.blanco, fill: C.carbon, v: 'center' }, 26);
  banda(def.titulo.toUpperCase(), { bold: true, size: 12, color: C.blanco, fill: C.grafito, v: 'center' }, 20);
  banda(`${def.subtitulo ? def.subtitulo + ' · ' : ''}Generado el ${ahoraTexto()}${usuarioActual() ? ' por ' + usuarioActual() : ''}`,
    { italic: true, color: C.suave, fill: C.arena, bordes: { b: 'medium' } });
  if (def.filtros?.length) {
    banda('Filtros: ' + def.filtros.map(f => `${f.etiqueta}: ${f.valor || 'Todos'}`).join('   ·   '), { color: C.texto, wrap: true });
  }
  if (def.resumen?.length) {
    banda('Resumen: ' + def.resumen.map(r => `${r.etiqueta}: ${typeof r.valor === 'number' ? r.valor.toLocaleString('en-US') : r.valor}`).join('   ·   '),
      { bold: true, color: C.texto });
  }
  filas.push([]);

  // Encabezado de la tabla
  const filaEncabezado = filas.length + 1;
  const bordeEnc = { l: 'thin' as const, r: 'thin' as const, t: 'thin' as const, b: 'medium' as const };
  filas.push(def.columnas.map(c => ({
    valor: c.titulo,
    estilo: { bold: true, color: C.blanco, fill: C.grafito2, bordes: bordeEnc, h: c.tipo && c.tipo !== 'texto' && c.tipo !== 'fecha' ? 'right' : 'left', v: 'center', wrap: true } as EstiloCelda
  })));
  altos[filaEncabezado] = 22;

  // Datos
  const borde = { l: 'thin' as const, r: 'thin' as const, t: 'thin' as const, b: 'thin' as const };
  def.filas.forEach((f, i) => {
    const fondo = i % 2 ? C.fila : undefined;
    filas.push(def.columnas.map(c => {
      const v = c.valor(f);
      const esNum = c.tipo === 'numero' || c.tipo === 'moneda' || c.tipo === 'porcentaje';
      const n = numero(v);
      const estilo: EstiloCelda = {
        bordes: borde, fill: fondo, v: 'top', wrap: !esNum,
        h: esNum ? 'right' : 'left',
        numFmt: c.tipo === 'moneda' ? '"$"#,##0.00' : c.tipo === 'numero' ? '#,##0.##' : c.tipo === 'porcentaje' ? '0.00"%"' : undefined,
      };
      return { valor: esNum && v !== null && v !== undefined && v !== '' && isFinite(n) ? n : (v ?? ''), estilo };
    }));
  });

  // Totales
  const t = totales(def);
  const estiloTotal: EstiloCelda = { bold: true, fill: C.arena, bordes: { l: 'thin', r: 'thin', t: 'medium', b: 'medium' } };
  if (t) {
    filas.push(def.columnas.map((c, j) => j === 0
      ? { valor: 'TOTAL', estilo: estiloTotal }
      : t[j] !== null
        ? { valor: Math.round(t[j]! * 100) / 100, estilo: { ...estiloTotal, h: 'right', numFmt: c.tipo === 'moneda' ? '"$"#,##0.00' : '#,##0.##' } }
        : { estilo: estiloTotal }));
  }
  filas.push([]);
  filas.push([{ valor: `Total de registros: ${def.filas.length}   ·   ${EMPRESA} — ${SISTEMA}`, estilo: { italic: true, color: C.suave } }]);

  const bytes = generarXlsx({
    nombre: def.titulo.slice(0, 31),
    anchos: def.columnas.map(c => c.ancho ?? (c.tipo && c.tipo !== 'texto' ? 16 : 26)),
    filas,
    altos,
    combinadas,
    filasTitulo: [filaEncabezado, filaEncabezado],
    horizontal: def.horizontal ?? nCol > 6,
    inmovilizarFilas: filaEncabezado,
  });
  const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${def.archivo}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================
// IMPRESIÓN (solo el reporte, en un iframe oculto)
// ============================================================
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function imprimirReporte<T>(def: DefinicionReporte<T>): void {
  const t = totales(def);
  const num = (c: ColumnaReporte<T>) => c.tipo === 'numero' || c.tipo === 'moneda' || c.tipo === 'porcentaje';

  const filtros = def.filtros?.length
    ? `<div class="filtros">${def.filtros.map(f => `<span><b>${esc(f.etiqueta)}:</b> ${esc(f.valor || 'Todos')}</span>`).join('')}</div>` : '';
  const resumen = def.resumen?.length
    ? `<div class="resumen">${def.resumen.map(r => `<div><small>${esc(r.etiqueta)}</small><strong>${esc(typeof r.valor === 'number' ? r.valor.toLocaleString('en-US') : r.valor)}</strong></div>`).join('')}</div>` : '';

  const cabecera = def.columnas.map(c => `<th class="${num(c) ? 'n' : ''}">${esc(c.titulo)}</th>`).join('');
  const cuerpo = def.filas.length
    ? def.filas.map(f => `<tr>${def.columnas.map(c => `<td class="${num(c) ? 'n' : ''}">${esc(formatear(c.valor(f), c.tipo))}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${def.columnas.length}" class="vacio">Sin registros para los filtros seleccionados.</td></tr>`;
  const pie = t
    ? `<tfoot><tr>${def.columnas.map((c, j) => `<td class="${num(c) ? 'n' : ''}">${j === 0 ? 'TOTAL' : t[j] !== null ? esc(formatear(t[j], c.tipo)) : ''}</td>`).join('')}</tr></tfoot>` : '';

  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(def.titulo)} · ${EMPRESA}</title>
<style>
  @page { size: A4 ${def.horizontal ?? def.columnas.length > 6 ? 'landscape' : 'portrait'}; margin: 14mm 12mm 16mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Segoe UI', Arial, sans-serif; color: #${C.texto}; font-size: 10.5px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .cab { display: flex; justify-content: space-between; align-items: flex-end; padding: 12px 16px; background: #${C.carbon}; color: #fff; border-bottom: 4px solid #${C.ocre}; }
  .cab .emp { font-size: 18px; font-weight: 700; letter-spacing: 2px; }
  .cab .sis { font-size: 9px; letter-spacing: 1px; text-transform: uppercase; color: #c9c4bb; }
  .cab .meta { text-align: right; font-size: 9.5px; color: #e3c58c; }
  h1 { margin: 14px 0 2px; font-size: 16px; letter-spacing: 1px; text-transform: uppercase; color: #${C.grafito}; }
  .sub { margin: 0 0 10px; color: #${C.suave}; }
  .filtros { display: flex; flex-wrap: wrap; gap: 6px 14px; padding: 7px 10px; margin-bottom: 10px; background: #${C.arena}; border-left: 3px solid #${C.ocre}; font-size: 9.5px; }
  .resumen { display: flex; gap: 8px; margin-bottom: 12px; }
  .resumen div { flex: 1; padding: 7px 10px; border: 1px solid #${C.borde}; border-radius: 4px; }
  .resumen small { display: block; font-size: 8.5px; text-transform: uppercase; letter-spacing: .5px; color: #${C.suave}; }
  .resumen strong { font-size: 14px; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  th { background: #${C.grafito2}; color: #fff; text-align: left; padding: 6px 7px; font-size: 9px; text-transform: uppercase; letter-spacing: .4px; border: 1px solid #${C.grafito2}; }
  td { padding: 5px 7px; border: 1px solid #${C.borde}; vertical-align: top; }
  tbody tr:nth-child(even) td { background: #${C.fila}; }
  tr { page-break-inside: avoid; }
  .n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  tfoot td { font-weight: 700; background: #${C.arena}; border-top: 2px solid #${C.grafito}; }
  .vacio { text-align: center; color: #${C.suave}; padding: 18px; }
  .pie { margin-top: 10px; display: flex; justify-content: space-between; font-size: 9px; color: #${C.suave}; border-top: 1px solid #${C.borde}; padding-top: 6px; }
</style></head><body>
  <div class="cab">
    <div><div class="emp">${EMPRESA}</div><div class="sis">${SISTEMA}</div></div>
    <div class="meta">Generado el ${esc(ahoraTexto())}${usuarioActual() ? '<br>por ' + esc(usuarioActual()) : ''}</div>
  </div>
  <h1>${esc(def.titulo)}</h1>
  ${def.subtitulo ? `<p class="sub">${esc(def.subtitulo)}</p>` : ''}
  ${filtros}
  ${resumen}
  <table><thead><tr>${cabecera}</tr></thead><tbody>${cuerpo}</tbody>${pie}</table>
  <div class="pie"><span>Total de registros: ${def.filas.length}</span><span>${EMPRESA} — documento generado por el sistema</span></div>
</body></html>`;

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  Object.assign(iframe.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0', visibility: 'hidden' });
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  const ventana = iframe.contentWindow!;
  const imprimir = () => {
    ventana.focus();
    ventana.print();
    setTimeout(() => iframe.remove(), 1500);
  };
  if (doc.readyState === 'complete') setTimeout(imprimir, 150);
  else iframe.onload = () => setTimeout(imprimir, 150);
}

/** Fecha 'YYYY-MM-DD' -> 'dd/mm/aaaa' para mostrar en filtros. */
export function fechaFiltro(iso: string): string {
  if (!iso) return '';
  const [a, m, d] = iso.split('-');
  return `${d}/${m}/${a}`;
}
