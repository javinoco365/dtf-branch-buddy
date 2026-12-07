/**
 * El método de envío de un pedido («Envío 24h», «Urgente 14h»…), tal como lo
 * trae WooCommerce (ver metodoEnvioWoo en sync-woo.ts).
 */

/** Valor del filtro para los pedidos que no tienen método de envío. */
export const SIN_METODO_ENVIO = "__sin__";

/** ¿Es un envío urgente? Lo dice su nombre: «Urgente 14h», «Envío urgente»… */
export function esEnvioUrgente(metodo: string | null | undefined): boolean {
  return /urgente|express/i.test(metodo ?? "");
}

/**
 * Los métodos de envío distintos que aparecen en unos pedidos, en orden
 * alfabético: las opciones del filtro. Sin inventar ninguno: si ningún pedido
 * lo trae, la lista sale vacía.
 */
export function metodosEnvioDe(pedidos: readonly { metodo_envio?: string | null }[]): string[] {
  const vistos = new Set<string>();
  for (const p of pedidos) {
    const m = (p.metodo_envio ?? "").trim();
    if (m) vistos.add(m);
  }
  return [...vistos].sort((a, b) => a.localeCompare(b, "es"));
}

/** ¿Pasa el pedido el filtro de método de envío? `"todos"` deja pasar todo. */
export function pasaFiltroEnvio(metodo: string | null | undefined, filtro: string): boolean {
  if (filtro === "todos") return true;
  const m = (metodo ?? "").trim();
  if (filtro === SIN_METODO_ENVIO) return m === "";
  return m === filtro;
}
