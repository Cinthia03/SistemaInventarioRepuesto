/**
 * ESCENARIOS DE PRESUPUESTO
 * Lógica pura (sin Angular) que usan el asistente virtual de presupuestos y
 * la pantalla de Presupuesto para calcular "qué pasaría si…": alzas o bajas de
 * materiales, mano de obra, equipos y transporte, desperdicio en cantidades,
 * imprevistos e indirectos.
 *
 * El precio unitario de cada rubro con APU se ajusta según la composición de
 * su análisis de precios:
 *   P.U.' = P.U. × (mat·fMat + mo·fMo + eq·fEq + tr·fTr) / (mat + mo + eq + tr)
 * Los rubros sin desglose de APU se ajustan con el promedio ponderado de todo el
 * presupuesto (o con el factor de materiales si ningún rubro tiene desglose).
 */

export type Componente = 'materiales' | 'manoObra' | 'equipos' | 'transporte';

export const COMPONENTES: { clave: Componente; nombre: string; icono: string }[] = [
  { clave: 'materiales', nombre: 'Materiales', icono: 'inventory' },
  { clave: 'manoObra', nombre: 'Mano de obra', icono: 'engineering' },
  { clave: 'equipos', nombre: 'Equipos', icono: 'construction' },
  { clave: 'transporte', nombre: 'Transporte', icono: 'local_shipping' },
];

/** Un rubro incluido en el presupuesto, con valores BASE (sin escenario aplicado). */
export interface LineaEscenario {
  key: string;
  codigo: string;
  descripcion: string;
  unidad: string;
  categoria: string;
  cantidad: number;
  precioUnitario: number;
  /** Composición del P.U. según su APU (por unidad del rubro). null = sin desglose. */
  composicion: Record<Componente, number> | null;
}

/** Variaciones de un escenario. Los porcentajes se expresan como 10 = +10 %, -5 = -5 %. */
export interface Escenario {
  id: string;
  nombre: string;
  descripcion: string;
  icono: string;
  tono: 'base' | 'alza' | 'baja' | 'mixto' | 'mercado';
  variaciones: Record<Componente, number>;
  /** % adicional sobre las cantidades (desperdicio, ampliación). */
  cantidades: number;
  /** % de costos indirectos (20 = 20 %). */
  indirectos: number;
  /** % de imprevistos que se suma a los indirectos. */
  imprevistos: number;
}

export interface ResultadoLinea {
  key: string;
  precioUnitario: number;
  cantidad: number;
  total: number;
  totalBase: number;
}

export interface ResultadoEscenario {
  escenario: Escenario;
  directo: number;
  indirecto: number;
  total: number;
  /** Diferencia contra el presupuesto base. */
  diferencia: number;
  diferenciaPct: number;
  porComponente: Record<Componente, number>;
  porCategoria: { categoria: string; base: number; escenario: number }[];
  lineas: ResultadoLinea[];
}

export const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

const factor = (pct: number) => 1 + (Number(pct) || 0) / 100;

const ceroComp = (): Record<Componente, number> => ({ materiales: 0, manoObra: 0, equipos: 0, transporte: 0 });

/** Peso de cada componente en el costo directo de los rubros con desglose. */
export function composicionGlobal(lineas: LineaEscenario[]): Record<Componente, number> {
  const tot = ceroComp();
  lineas.forEach(l => {
    if (!l.composicion) return;
    const suma = COMPONENTES.reduce((s, c) => s + l.composicion![c.clave], 0);
    if (suma <= 0) return;
    COMPONENTES.forEach(c => (tot[c.clave] += (l.composicion![c.clave] / suma) * l.precioUnitario * l.cantidad));
  });
  return tot;
}

/** Calcula un escenario sobre las líneas base. */
export function calcularEscenario(lineas: LineaEscenario[], e: Escenario, indirectosBase: number): ResultadoEscenario {
  const comp = composicionGlobal(lineas);
  const sumaComp = COMPONENTES.reduce((s, c) => s + comp[c.clave], 0);
  const factorMezcla = sumaComp > 0
    ? COMPONENTES.reduce((s, c) => s + comp[c.clave] * factor(e.variaciones[c.clave]), 0) / sumaComp
    : factor(e.variaciones.materiales);

  const porComponente = ceroComp();
  const porCat = new Map<string, { base: number; escenario: number }>();
  let directoBase = 0;

  const res: ResultadoLinea[] = lineas.map(l => {
    const suma = l.composicion ? COMPONENTES.reduce((s, c) => s + l.composicion![c.clave], 0) : 0;
    let pu: number;
    if (l.composicion && suma > 0) {
      const ponderado = COMPONENTES.reduce((s, c) => s + l.composicion![c.clave] * factor(e.variaciones[c.clave]), 0);
      pu = l.precioUnitario * ponderado / suma;
    } else {
      pu = l.precioUnitario * factorMezcla;
    }
    pu = r2(pu);
    const cantidad = Math.round(l.cantidad * factor(e.cantidades) * 10000) / 10000;
    const total = r2(cantidad * pu);
    const totalBase = r2(l.cantidad * r2(l.precioUnitario));
    directoBase += totalBase;

    // Reparto del total entre componentes (para el análisis)
    if (l.composicion && suma > 0) {
      const pond = COMPONENTES.reduce((s, c) => s + l.composicion![c.clave] * factor(e.variaciones[c.clave]), 0);
      COMPONENTES.forEach(c => (porComponente[c.clave] += total * (l.composicion![c.clave] * factor(e.variaciones[c.clave])) / pond));
    } else if (sumaComp > 0) {
      COMPONENTES.forEach(c => (porComponente[c.clave] += total * (comp[c.clave] * factor(e.variaciones[c.clave])) / (sumaComp * factorMezcla)));
    } else {
      porComponente.materiales += total;
    }

    const pc = porCat.get(l.categoria) ?? { base: 0, escenario: 0 };
    pc.base += totalBase;
    pc.escenario += total;
    porCat.set(l.categoria, pc);

    return { key: l.key, precioUnitario: pu, cantidad, total, totalBase };
  });

  const directo = r2(res.reduce((s, x) => s + x.total, 0));
  const indirecto = r2(directo * ((Number(e.indirectos) || 0) + (Number(e.imprevistos) || 0)) / 100);
  const total = r2(directo + indirecto);
  const totalBase = r2(r2(directoBase) + r2(r2(directoBase) * indirectosBase / 100));

  COMPONENTES.forEach(c => (porComponente[c.clave] = r2(porComponente[c.clave])));

  return {
    escenario: e,
    directo,
    indirecto,
    total,
    diferencia: r2(total - totalBase),
    diferenciaPct: totalBase > 0 ? Math.round(((total - totalBase) / totalBase) * 10000) / 100 : 0,
    porComponente,
    porCategoria: [...porCat.entries()].map(([categoria, v]) => ({ categoria, base: r2(v.base), escenario: r2(v.escenario) })),
    lineas: res,
  };
}

/** Escenario sin variaciones (el presupuesto tal como está). */
export function escenarioBase(indirectos: number): Escenario {
  return {
    id: 'base', nombre: 'Presupuesto actual', icono: 'request_quote', tono: 'base',
    descripcion: 'Los precios y cantidades tal como están ahora.',
    variaciones: { materiales: 0, manoObra: 0, equipos: 0, transporte: 0 },
    cantidades: 0, indirectos, imprevistos: 0,
  };
}

/** Tendencia mensual de precios (%) por catálogo, calculada con el historial de inventario. */
export interface TendenciaMercado {
  materiales: number | null;
  manoObra: number | null;
  equipos: number | null;
  items: number;
}

/**
 * Propuestas que el asistente genera automáticamente.
 * `meses` es el plazo estimado de la obra (para proyectar la tendencia del mercado).
 */
export function propuestasSugeridas(indirectos: number, tendencia: TendenciaMercado | null, meses: number): Escenario[] {
  const base = escenarioBase(indirectos);
  const lista: Escenario[] = [
    base,
    {
      ...base, id: 'ahorro', nombre: 'Propuesta de ahorro', icono: 'savings', tono: 'baja',
      descripcion: 'Negociación con proveedores: materiales −5 %, equipos −5 % y transporte −3 %.',
      variaciones: { materiales: -5, manoObra: 0, equipos: -5, transporte: -3 },
    },
    {
      ...base, id: 'alza-materiales', nombre: 'Alza de materiales', icono: 'trending_up', tono: 'alza',
      descripcion: 'Suben los precios de materiales (+10 %) y con ellos el transporte (+5 %).',
      variaciones: { materiales: 10, manoObra: 0, equipos: 0, transporte: 5 },
    },
    {
      ...base, id: 'salarial', nombre: 'Ajuste salarial', icono: 'groups', tono: 'alza',
      descripcion: 'Incremento de la mano de obra (+8 %) por ajuste de salarios o jornales.',
      variaciones: { materiales: 0, manoObra: 8, equipos: 0, transporte: 0 },
    },
    {
      ...base, id: 'conservador', nombre: 'Escenario conservador', icono: 'shield', tono: 'mixto',
      descripcion: 'Previsión ante riesgos: materiales +8 %, mano de obra +5 %, equipos +5 %, 3 % de desperdicio y 5 % de imprevistos.',
      variaciones: { materiales: 8, manoObra: 5, equipos: 5, transporte: 5 },
      cantidades: 3, imprevistos: 5,
    },
  ];

  if (tendencia && (tendencia.materiales !== null || tendencia.manoObra !== null || tendencia.equipos !== null)) {
    const proy = (m: number | null) => (m === null ? 0 : Math.round(m * meses * 10) / 10);
    const mat = proy(tendencia.materiales);
    lista.splice(1, 0, {
      ...base, id: 'mercado', nombre: `Tendencia del mercado (${meses} ${meses === 1 ? 'mes' : 'meses'})`,
      icono: 'query_stats', tono: 'mercado',
      descripcion: `Proyección con el historial de precios del inventario (${tendencia.items} ítems): `
        + `materiales ${signo(mat)} %, mano de obra ${signo(proy(tendencia.manoObra))} %, equipos ${signo(proy(tendencia.equipos))} %.`,
      variaciones: { materiales: mat, manoObra: proy(tendencia.manoObra), equipos: proy(tendencia.equipos), transporte: Math.round(mat / 2 * 10) / 10 },
    });
  }
  return lista;
}

export function signo(n: number): string {
  return (n > 0 ? '+' : '') + (Math.round(n * 10) / 10).toString().replace('.', ',');
}

/**
 * Tendencia mensual de precios por catálogo a partir del historial (historial_inventario).
 * Por ítem: variación entre el primer y el último registro, llevada a 30 días.
 * Se toma la mediana de los ítems y se limita a ±15 % mensual para evitar datos atípicos.
 */
export function calcularTendencia(historial: Record<'materiales' | 'mano_obra' | 'equipos', { codigo: string; fecha: string; precio: number }[]>): TendenciaMercado {
  let items = 0;
  const porTipo = (filas: { codigo: string; fecha: string; precio: number }[]): number | null => {
    const grupos = new Map<string, { fecha: number; precio: number }[]>();
    filas.forEach(f => {
      const p = Number(f.precio);
      if (!(p > 0)) return;
      const lista = grupos.get(f.codigo) ?? [];
      lista.push({ fecha: new Date(f.fecha).getTime(), precio: p });
      grupos.set(f.codigo, lista);
    });
    const tasas: number[] = [];
    grupos.forEach(lista => {
      if (lista.length < 2) return;
      lista.sort((a, b) => a.fecha - b.fecha);
      const dias = (lista[lista.length - 1].fecha - lista[0].fecha) / 86400000;
      if (dias < 1) return;
      const variacion = (lista[lista.length - 1].precio - lista[0].precio) / lista[0].precio;
      tasas.push((variacion / dias) * 30 * 100);
    });
    if (!tasas.length) return null;
    items += tasas.length;
    tasas.sort((a, b) => a - b);
    const mitad = Math.floor(tasas.length / 2);
    const mediana = tasas.length % 2 ? tasas[mitad] : (tasas[mitad - 1] + tasas[mitad]) / 2;
    return Math.max(-15, Math.min(15, Math.round(mediana * 100) / 100));
  };
  return {
    materiales: porTipo(historial.materiales),
    manoObra: porTipo(historial.mano_obra),
    equipos: porTipo(historial.equipos),
    items,
  };
}
