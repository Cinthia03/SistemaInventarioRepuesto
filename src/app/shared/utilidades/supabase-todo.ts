/**
 * Supabase devuelve como máximo 1000 filas por consulta.
 * Esta función lee TODAS las filas, en lotes, para que los reportes
 * no queden incompletos cuando hay muchos registros.
 *
 *   const { data, error } = await leerTodo((d, h) => db.from('materiales').select('*').order('id').range(d, h));
 */
export async function leerTodo<T = any>(
  consulta: (desde: number, hasta: number) => PromiseLike<{ data: T[] | null; error: any }>,
  lote = 1000
): Promise<{ data: T[]; error: any }> {
  const filas: T[] = [];
  for (let desde = 0; ; desde += lote) {
    const { data, error } = await consulta(desde, desde + lote - 1);
    if (error) return { data: filas, error };
    filas.push(...(data ?? []));
    if (!data || data.length < lote) break;
  }
  return { data: filas, error: null };
}
