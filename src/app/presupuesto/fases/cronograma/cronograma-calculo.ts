/**
 * CRONOGRAMA VALORADO · cálculos (sin Angular, para poder probarlos)
 *
 * Igual que la hoja CRONOGRAMA del Excel de la empresa:
 *  - Cada capítulo (subcategoría del presupuesto: 1.1 Instalaciones provisionales,
 *    1.4 Movimientos de tierra…) tiene una semana de inicio y una duración en semanas.
 *  - Su monto se reparte en partes iguales en las semanas que dura  (monto ÷ semanas).
 *  - Los meses son bloques de 4 semanas (MES 1 = semanas 1-4, MES 2 = 5-8…).
 *  - Por mes: costo directo, indirectos (% del presupuesto), total, porcentaje
 *    parcial, flujo acumulado y porcentaje acumulado.
 */

export interface ItemCronograma {
  categoria_clave: string | null;
  categoria_nombre: string;
  categoria_codigo: string | null;
  subcategoria_nombre: string | null;
  subcategoria_codigo: string | null;
  rubro_codigo: string;
  rubro_descripcion: string;
  total: number;
}

export interface ProgramacionGuardada {
  grupo: string;
  semana_inicio: number;
  duracion: number;
}

export interface Capitulo {
  grupo: string;
  codigo: string;
  nombre: string;
  sistema: string;
  monto: number;
  rubros: { codigo: string; descripcion: string; total: number }[];
  inicio: number;
  duracion: number;
}

export interface Mes {
  numero: number;          // 1, 2, 3…
  etiqueta: string;        // "Abril 2024"
  directo: number;
  indirecto: number;
  total: number;
  pctParcial: number;      // 0-100
  acumulado: number;
  pctAcumulado: number;    // 0-100
}

export const SEMANAS_POR_MES = 4;
const SEMANAS_MINIMAS = 16;
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

const comparaCodigo = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Clave estable del capítulo: no depende de los id de los rubros (que cambian al volver a guardar). */
export function claveGrupo(it: ItemCronograma): string {
  const sistema = it.categoria_clave || it.categoria_nombre || 'sin_sistema';
  const sub = it.subcategoria_codigo || it.subcategoria_nombre || it.categoria_codigo || 'general';
  return `${sistema}|${sub}`;
}

/**
 * Agrupa los rubros del presupuesto por capítulo y aplica la programación guardada.
 * Los capítulos sin programación reciben una sugerencia escalonada
 * (cada uno empieza una semana después del anterior y dura 4 semanas).
 */
export function construirCapitulos(items: ItemCronograma[], guardado: ProgramacionGuardada[]): Capitulo[] {
  const mapa = new Map<string, Capitulo>();
  for (const it of items) {
    const grupo = claveGrupo(it);
    let c = mapa.get(grupo);
    if (!c) {
      c = {
        grupo,
        codigo: it.subcategoria_codigo || it.categoria_codigo || '',
        nombre: (it.subcategoria_nombre || it.categoria_nombre || 'Sin capítulo').toUpperCase(),
        sistema: it.categoria_nombre,
        monto: 0, rubros: [], inicio: 1, duracion: SEMANAS_POR_MES
      };
      mapa.set(grupo, c);
    }
    const total = Number(it.total) || 0;
    c.monto += total;
    c.rubros.push({ codigo: it.rubro_codigo, descripcion: it.rubro_descripcion, total });
  }
  const lista = [...mapa.values()].sort((a, b) => comparaCodigo(a.codigo, b.codigo) || a.nombre.localeCompare(b.nombre));
  const prog = new Map(guardado.map(g => [g.grupo, g]));
  lista.forEach((c, i) => {
    c.rubros.sort((a, b) => comparaCodigo(a.codigo, b.codigo));
    c.monto = redondear(c.monto);
    const g = prog.get(c.grupo);
    c.inicio = g ? Math.max(1, Math.round(g.semana_inicio)) : i + 1;
    c.duracion = g ? Math.max(1, Math.round(g.duracion)) : SEMANAS_POR_MES;
  });
  return lista;
}

/** Programación sugerida: escalonada, 4 semanas cada capítulo. */
export function sugerir(capitulos: Capitulo[]): void {
  capitulos.forEach((c, i) => { c.inicio = i + 1; c.duracion = SEMANAS_POR_MES; });
}

export const fin = (c: Capitulo) => c.inicio + c.duracion - 1;
export const activa = (c: Capitulo, semana: number) => semana >= c.inicio && semana <= fin(c);
export const valorSemanal = (c: Capitulo) => c.duracion > 0 ? c.monto / c.duracion : 0;

/** Última semana con trabajo programado. */
export function semanasObra(capitulos: Capitulo[]): number {
  return capitulos.reduce((m, c) => Math.max(m, fin(c)), 0);
}

/** Semanas que se dibujan: meses completos y al menos 16 semanas. */
export function semanasVisibles(capitulos: Capitulo[]): number {
  const n = Math.max(SEMANAS_MINIMAS, semanasObra(capitulos));
  return Math.ceil(n / SEMANAS_POR_MES) * SEMANAS_POR_MES;
}

/** "Abril 2024" para el mes n (1 = mes de inicio de obra). */
export function etiquetaMes(inicioISO: string | null, numero: number): string {
  if (!inicioISO) return '';
  const [a, m] = inicioISO.split('-').map(Number);
  const d = new Date(a, (m - 1) + (numero - 1), 1);
  return `${MESES[d.getMonth()]} ${d.getFullYear()}`;
}

/** Fecha estimada de fin: inicio + semanas × 7 − 1 días. */
export function fechaFin(inicioISO: string | null, semanas: number): string | null {
  if (!inicioISO || semanas <= 0) return null;
  const [a, m, d] = inicioISO.split('-').map(Number);
  const f = new Date(a, m - 1, d + semanas * 7 - 1);
  return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
}

/** Totales por mes (flujo de caja planificado). `pctIndirecto` en tanto por uno (0.20 = 20 %). */
export function calcularMeses(capitulos: Capitulo[], pctIndirecto: number, inicioISO: string | null): Mes[] {
  const semanas = semanasVisibles(capitulos);
  const nMeses = semanas / SEMANAS_POR_MES;
  const directoTotal = capitulos.reduce((s, c) => s + c.monto, 0);
  const granTotal = directoTotal * (1 + pctIndirecto);
  const meses: Mes[] = [];
  let acumulado = 0;
  for (let n = 1; n <= nMeses; n++) {
    let directo = 0;
    for (let s = (n - 1) * SEMANAS_POR_MES + 1; s <= n * SEMANAS_POR_MES; s++) {
      for (const c of capitulos) if (activa(c, s)) directo += valorSemanal(c);
    }
    directo = redondear(directo);
    const indirecto = redondear(directo * pctIndirecto);
    const total = redondear(directo + indirecto);
    acumulado = redondear(acumulado + total);
    meses.push({
      numero: n,
      etiqueta: etiquetaMes(inicioISO, n),
      directo, indirecto, total,
      pctParcial: granTotal > 0 ? total / granTotal * 100 : 0,
      acumulado,
      pctAcumulado: granTotal > 0 ? acumulado / granTotal * 100 : 0
    });
  }
  return meses;
}

export function redondear(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}
