import { CeldaXlsx, EstiloCelda, generarXlsx, letraColumna } from '../../xlsx-writer';
import { usuarioActual } from '../../../core/services/rol';
import { PresupuestoFase } from '../fases';
import { Capitulo, Mes, SEMANAS_POR_MES, activa, fechaFin, redondear, semanasObra, valorSemanal } from './cronograma-calculo';

/**
 * Exportación del cronograma valorado con el mismo formato de la hoja
 * CRONOGRAMA del Excel de la empresa: barras grises por capítulo, celeste
 * para los rubros y, abajo, el flujo por mes.
 */

const EMPRESA = 'J KASG S.A';
const C = { carbon: '1C1F22', grafito: '3D444B', barra: '808080', rubro: 'B8CCE4', arena: 'F4EAD6', borde: 'BFBFBF', blanco: 'FFFFFF' };
const DINERO = '#,##0.00';
const B = { l: 'thin', r: 'thin', t: 'thin', b: 'thin' } as const;

const archivoDe = (p: PresupuestoFase) => `cronograma_${p.nombre.replace(/[^\w]+/g, '_').toLowerCase()}`;
const fechaTexto = (iso: string | null) => iso ? iso.split('-').reverse().join('/') : '—';

export function exportarCronogramaExcel(p: PresupuestoFase, capitulos: Capitulo[], meses: Mes[], inicio: string): void {
  const nSem = meses.length * SEMANAS_POR_MES;
  const col0 = 5;                                   // A Cód · B Rubros · C Monto · D Inicio · E Semanas
  const nCol = col0 + nSem;
  const pct = Number(p.porcentaje_indirecto) || 0;
  const filas: (CeldaXlsx | null)[][] = [];
  const combinadas: string[] = [];
  const rango = (f: number, c1: number, c2: number) => `${letraColumna(c1)}${f}:${letraColumna(c2)}${f}`;
  const vacia = (estilo?: EstiloCelda): CeldaXlsx => ({ valor: null, estilo });

  // Encabezado
  const titulo = (texto: string, estilo: EstiloCelda) => { filas.push([{ valor: texto, estilo }]); combinadas.push(rango(filas.length, 0, Math.min(nCol - 1, 12))); };
  titulo(EMPRESA, { bold: true, size: 14 });
  titulo(`FORMATO PARA PRESUPUESTO · ${p.nombre}${p.numero_tramite ? ' · Trámite ' + p.numero_tramite : ''}`, { bold: true });
  titulo('CRONOGRAMA VALORADO', { bold: true, size: 12 });
  titulo(`Inicio de obra: ${fechaTexto(inicio)}   ·   Duración: ${semanasObra(capitulos)} semanas   ·   Fin estimado: ${fechaTexto(fechaFin(inicio, semanasObra(capitulos)))}`, { italic: true });
  filas.push([]);

  // Cabecera de la tabla (2 filas)
  const cab: EstiloCelda = { bold: true, fill: C.carbon, color: C.blanco, h: 'center', v: 'center', bordes: B, size: 9, wrap: true };
  const f1 = filas.length + 1;
  const fila1: CeldaXlsx[] = [
    { valor: 'Cód.', estilo: cab }, { valor: 'RUBROS', estilo: cab }, { valor: 'MONTO', estilo: cab },
    { valor: 'INICIO (sem.)', estilo: cab }, { valor: 'DURACIÓN (sem.)', estilo: cab }
  ];
  const fila2: CeldaXlsx[] = Array.from({ length: col0 }, () => vacia(cab));
  meses.forEach((m, i) => {
    const c = col0 + i * SEMANAS_POR_MES;
    fila1.push({ valor: `MES ${m.numero}${m.etiqueta ? ' · ' + m.etiqueta : ''}`, estilo: cab });
    for (let k = 1; k < SEMANAS_POR_MES; k++) fila1.push(vacia(cab));
    for (let k = 1; k <= SEMANAS_POR_MES; k++) fila2.push({ valor: k, estilo: cab });
    combinadas.push(rango(f1, c, c + SEMANAS_POR_MES - 1));
  });
  filas.push(fila1, fila2);
  for (let c = 0; c < col0; c++) combinadas.push(`${letraColumna(c)}${f1}:${letraColumna(c)}${f1 + 1}`);

  // Capítulos y rubros
  const txt: EstiloCelda = { bordes: B, size: 9 };
  for (const c of capitulos) {
    const fila: CeldaXlsx[] = [
      { valor: c.codigo, estilo: { ...txt, bold: true, h: 'center' } },
      { valor: c.nombre, estilo: { ...txt, bold: true } },
      { valor: c.monto, estilo: { ...txt, bold: true, numFmt: DINERO } },
      { valor: c.inicio, estilo: { ...txt, h: 'center' } },
      { valor: c.duracion, estilo: { ...txt, h: 'center' } }
    ];
    for (let s = 1; s <= nSem; s++) {
      fila.push(activa(c, s)
        ? { valor: Math.round(valorSemanal(c) * 100) / 100, estilo: { ...txt, fill: C.barra, color: C.blanco, numFmt: DINERO, size: 7 } }
        : vacia(txt));
    }
    filas.push(fila);
    for (const r of c.rubros) {
      const fr: CeldaXlsx[] = [vacia(txt), { valor: `   ${r.codigo} ${r.descripcion}`, estilo: txt }, { valor: r.total, estilo: { ...txt, numFmt: DINERO } }, vacia(txt), vacia(txt)];
      for (let s = 1; s <= nSem; s++) fr.push(vacia(activa(c, s) ? { ...txt, fill: C.rubro } : txt));
      filas.push(fr);
    }
  }

  // Flujo por mes
  const directo = capitulos.reduce((s, c) => s + c.monto, 0);
  const pie = (etiqueta: string, total: number | null, valor: (m: Mes) => number, fmt: string, fuerte = false) => {
    const e: EstiloCelda = { bordes: B, bold: true, size: 9, fill: fuerte ? C.arena : undefined };
    const f = filas.length + 1;
    const fila: CeldaXlsx[] = [{ valor: etiqueta, estilo: e }, vacia(e), { valor: total, estilo: { ...e, numFmt: fmt } }, vacia(e), vacia(e)];
    combinadas.push(rango(f, 0, 1));
    meses.forEach((m, i) => {
      const c = col0 + i * SEMANAS_POR_MES;
      fila.push({ valor: valor(m), estilo: { ...e, numFmt: fmt, h: 'center' } });
      for (let k = 1; k < SEMANAS_POR_MES; k++) fila.push(vacia(e));
      combinadas.push(rango(f, c, c + SEMANAS_POR_MES - 1));
    });
    filas.push(fila);
  };
  pie('COSTOS DIRECTOS', directo, m => m.directo, DINERO);
  pie(`COSTOS INDIRECTOS (${(pct * 100).toFixed(2)} %)`, redondear(directo * pct), m => m.indirecto, DINERO);
  pie('TOTAL COSTOS DIRECTOS + INDIRECTOS', redondear(directo * (1 + pct)), m => m.total, DINERO, true);
  pie('PORCENTAJE PARCIAL', 1, m => m.pctParcial / 100, '0.00%');
  pie('FLUJO ACUMULADO', null, m => m.acumulado, DINERO);
  pie('PORCENTAJE ACUMULADO', null, m => m.pctAcumulado / 100, '0.00%', true);

  const bytes = generarXlsx({
    nombre: 'CRONOGRAMA',
    anchos: [7, 46, 14, 8, 9, ...Array.from({ length: nSem }, () => 9)],
    filas,
    combinadas,
    altos: { [f1]: 30 },
    filasTitulo: [f1, f1 + 1],
    horizontal: true,
    inmovilizarFilas: f1 + 1
  });
  const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${archivoDe(p)}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const dinero = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function imprimirCronograma(p: PresupuestoFase, capitulos: Capitulo[], meses: Mes[], inicio: string): void {
  const nSem = meses.length * SEMANAS_POR_MES;
  const pct = Number(p.porcentaje_indirecto) || 0;
  const directo = capitulos.reduce((s, c) => s + c.monto, 0);
  const semanas = Array.from({ length: nSem }, (_, i) => i + 1);
  const borde = (s: number) => s % SEMANAS_POR_MES === 1 ? ' m' : '';

  const cab1 = meses.map(m => `<th colspan="4" class="m">MES ${m.numero}<br><small>${esc(m.etiqueta)}</small></th>`).join('');
  const cab2 = semanas.map(s => `<th class="s${borde(s)}">${((s - 1) % SEMANAS_POR_MES) + 1}</th>`).join('');
  const cuerpo = capitulos.map(c =>
    `<tr class="cap"><td>${esc(c.codigo)}</td><td>${esc(c.nombre)}</td><td class="n">${dinero(c.monto)}</td><td class="c">${c.duracion}</td>` +
    semanas.map(s => `<td class="s${borde(s)}${activa(c, s) ? ' a' : ''}"></td>`).join('') + '</tr>' +
    c.rubros.map(r => `<tr class="rub"><td></td><td>${esc(r.codigo)} ${esc(r.descripcion)}</td><td class="n">${dinero(r.total)}</td><td></td>` +
      semanas.map(s => `<td class="s${borde(s)}${activa(c, s) ? ' r' : ''}"></td>`).join('') + '</tr>').join('')
  ).join('');
  const pie = (etiqueta: string, total: string, valor: (m: Mes) => string, fuerte = false) =>
    `<tr class="pie${fuerte ? ' f' : ''}"><td colspan="2">${esc(etiqueta)}</td><td class="n">${total}</td><td></td>` +
    meses.map(m => `<td colspan="4" class="n m">${valor(m)}</td>`).join('') + '</tr>';

  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Cronograma valorado · ${esc(p.nombre)}</title>
<style>
  @page { size: A3 landscape; margin: 10mm; }
  body { margin: 0; font-family: 'Segoe UI', Arial, sans-serif; color: #23272b; font-size: 8.5px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .cab { display: flex; justify-content: space-between; align-items: flex-end; padding: 10px 14px; background: #${C.carbon}; color: #fff; border-bottom: 4px solid #b8862f; }
  .cab b { font-size: 16px; letter-spacing: 2px; } .cab span { font-size: 9px; color: #e3c58c; text-align: right; }
  h1 { margin: 10px 0 2px; font-size: 14px; text-transform: uppercase; letter-spacing: 1px; }
  .sub { margin: 0 0 8px; color: #555; }
  table { border-collapse: collapse; width: 100%; table-layout: fixed; }
  th, td { border: 1px solid #${C.borde}; padding: 2px 3px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  th { background: #${C.grafito}; color: #fff; font-size: 7.5px; }
  th small { font-weight: 400; color: #e3c58c; }
  .n { text-align: right; } .c { text-align: center; }
  .s { padding: 0; } .m { border-left: 2px solid #777; }
  td.a { background: #${C.barra}; } td.r { background: #${C.rubro}; }
  tr.cap td { font-weight: 700; } tr.rub td { color: #444; }
  tr.pie td { font-weight: 700; background: #f6f4f0; } tr.pie.f td { background: #${C.arena}; }
  tr { page-break-inside: avoid; } thead { display: table-header-group; }
</style></head><body>
  <div class="cab"><b>${EMPRESA}</b><span>Generado el ${new Date().toLocaleString('es-EC')}${usuarioActual() ? '<br>por ' + esc(usuarioActual()) : ''}</span></div>
  <h1>Cronograma valorado · ${esc(p.nombre)}</h1>
  <p class="sub">Inicio de obra: ${fechaTexto(inicio)} · Duración: ${semanasObra(capitulos)} semanas · Fin estimado: ${fechaTexto(fechaFin(inicio, semanasObra(capitulos)))}</p>
  <table>
    <colgroup><col style="width:28px"><col style="width:190px"><col style="width:62px"><col style="width:26px">${semanas.map(() => '<col>').join('')}</colgroup>
    <thead><tr><th rowspan="2">Cód.</th><th rowspan="2">Rubros</th><th rowspan="2">Monto</th><th rowspan="2">Sem.</th>${cab1}</tr><tr>${cab2}</tr></thead>
    <tbody>${cuerpo}</tbody>
    <tfoot>
      ${pie('Costos directos', dinero(directo), m => dinero(m.directo))}
      ${pie(`Costos indirectos (${(pct * 100).toFixed(2)} %)`, dinero(directo * pct), m => dinero(m.indirecto))}
      ${pie('Total directos + indirectos', dinero(directo * (1 + pct)), m => dinero(m.total), true)}
      ${pie('Porcentaje parcial', '100 %', m => m.pctParcial.toFixed(2) + ' %')}
      ${pie('Flujo acumulado', '', m => dinero(m.acumulado))}
      ${pie('Porcentaje acumulado', '', m => m.pctAcumulado.toFixed(2) + ' %', true)}
    </tfoot>
  </table>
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
  const imprimir = () => { ventana.focus(); ventana.print(); setTimeout(() => iframe.remove(), 1500); };
  if (doc.readyState === 'complete') setTimeout(imprimir, 150);
  else iframe.onload = () => setTimeout(imprimir, 150);
}
