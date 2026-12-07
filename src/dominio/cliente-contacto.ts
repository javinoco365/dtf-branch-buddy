/**
 * Quién es el mismo cliente de un pedido a otro, sin depender del nombre.
 *
 * El nombre cambia de un pedido a otro («Juan», «Juan Pérez», «JUAN PEREZ
 * S.L.»); el correo casi nunca, y si falta, el teléfono. La clave es el
 * correo en minúsculas; si no hay correo, el teléfono sin espacios ni prefijo
 * de España; si no hay ninguno, no hay clave.
 *
 * Lógica pura: se prueba sin base de datos.
 */

/** El teléfono solo con cifras y sin el prefijo de España (+34 / 0034). */
export function normalizarTelefono(telefono: string | null | undefined): string | null {
  let cifras = String(telefono ?? "").replace(/\D/g, "");
  if (cifras.startsWith("0034")) cifras = cifras.slice(4);
  else if (cifras.length === 11 && cifras.startsWith("34")) cifras = cifras.slice(2);
  return cifras.length >= 6 ? cifras : null;
}

/** El correo en minúsculas y sin espacios, o null si no parece un correo. */
export function normalizarEmail(email: string | null | undefined): string | null {
  const e = String(email ?? "")
    .trim()
    .toLowerCase();
  return e.includes("@") ? e : null;
}

/** «email:…», «tel:…» o null: con qué se reconoce al cliente. */
export function claveCliente(
  email: string | null | undefined,
  telefono: string | null | undefined,
): string | null {
  const e = normalizarEmail(email);
  if (e) return `email:${e}`;
  const t = normalizarTelefono(telefono);
  return t ? `tel:${t}` : null;
}

/**
 * El número de pedido de cada cliente (1 = su primer pedido), contado por la
 * clave, en el orden en que llegan. Los que no cuentan (cancelados) o no
 * tienen clave, null.
 */
export function ordenPorCliente<P>(
  pedidos: readonly P[],
  clave: (p: P) => string | null,
  cuenta: (p: P) => boolean,
): Map<P, number | null> {
  const vistos = new Map<string, number>();
  const orden = new Map<P, number | null>();
  for (const p of pedidos) {
    const k = cuenta(p) ? clave(p) : null;
    if (!k) {
      orden.set(p, null);
      continue;
    }
    const n = (vistos.get(k) ?? 0) + 1;
    vistos.set(k, n);
    orden.set(p, n);
  }
  return orden;
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;

/** El día de la semana de un día 'yyyy-mm-dd' («viernes»), o null. */
export function diaDeLaSemana(dia: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dia ?? ""));
  if (!m) return null;
  const fecha = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return Number.isNaN(fecha.getTime()) ? null : DIAS[fecha.getUTCDay()];
}
