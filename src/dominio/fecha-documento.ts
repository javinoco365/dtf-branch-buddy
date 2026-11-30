/**
 * La fecha con la que se emite el ticket o la factura de un pedido: la del
 * pedido, en hora de España. Siempre la del pedido, aunque la serie ya tenga
 * un documento posterior (decisión de Javier, 8-10-2026): la numeración sigue
 * correlativa, pero un número posterior puede llevar una fecha anterior.
 *
 * Un pedido de la tienda guarda el instante (timestamptz) y uno textil, el día.
 *
 * - Los creados en el CRM guardan el instante de verdad (UTC): se pasa a día
 *   en Europe/Madrid. Un pedido de las 00:30 del día 8 en Madrid son las 22:30
 *   del día 7 en UTC, y cortar la cadena le pondría el día anterior.
 * - Los de WooCommerce guardan `date_created`, que es la hora de la web sin
 *   zona: quedó grabada tal cual como si fuera UTC. Su día es el de la cadena;
 *   pasarla a Madrid le sumaría dos horas y un pedido de las 23:00 caería en el
 *   día siguiente.
 */

const ZONA = "Europe/Madrid";

// en-CA escribe las fechas como yyyy-mm-dd. Uno para todas las llamadas:
// crear un Intl.DateTimeFormat cuesta, y esto se llama por cada pedido de una
// lista (ver dia-pedido.ts).
const DIA_EN_ESPANA = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONA,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** El día ('yyyy-mm-dd') de un instante en hora de España. */
export function diaEnEspana(instante: Date): string {
  return DIA_EN_ESPANA.format(instante);
}

/**
 * El día del pedido. Acepta un día ('2026-10-07') o un instante
 * ('2026-10-07T22:30:00Z'); con cualquier otra cosa, `hoy`. `horaDeLaWeb`:
 * el instante es la hora local de WooCommerce guardada como UTC.
 */
export function fechaDocumentoDePedido(
  fechaPedido: string | null | undefined,
  { horaDeLaWeb = false, hoy = new Date() }: { horaDeLaWeb?: boolean; hoy?: Date } = {},
): string {
  const texto = String(fechaPedido ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto;
  const instante = new Date(texto);
  if (!texto || Number.isNaN(instante.getTime())) return diaEnEspana(hoy);
  return horaDeLaWeb ? instante.toISOString().slice(0, 10) : diaEnEspana(instante);
}

/** '2026-09-19' → '19/09/2026'. */
export function diaLegible(dia: string): string {
  const [a, m, d] = dia.slice(0, 10).split("-");
  return `${d}/${m}/${a}`;
}

/** Un día 'yyyy-mm-dd' que existe en el calendario. */
function esDiaValido(dia: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return false;
  const [a, m, d] = dia.split("-").map(Number);
  const f = new Date(Date.UTC(a, m - 1, d));
  return f.getUTCFullYear() === a && f.getUTCMonth() === m - 1 && f.getUTCDate() === d;
}

/**
 * La fecha con la que sale la factura de un pedido. Por defecto, la del
 * pedido; se puede cambiar en la vista previa (decisión de Javier, 30-11-2026:
 * antes, desde el 8-10-2026, era siempre la del pedido). Lo que se elige
 * tiene que ser un día de verdad y no puede ser posterior a hoy (en Madrid):
 * una factura no se fecha en el futuro.
 */
export function fechaFacturaElegida(
  elegida: string | null | undefined,
  delPedido: string,
  hoy: string,
): { ok: true; fecha: string } | { ok: false; error: string } {
  const dia = (elegida ?? "").trim();
  if (dia === "") return { ok: true, fecha: delPedido };
  if (!esDiaValido(dia)) return { ok: false, error: "La fecha de la factura no es válida" };
  if (dia > hoy) return { ok: false, error: "La fecha de la factura no puede ser posterior a hoy" };
  return { ok: true, fecha: dia };
}
