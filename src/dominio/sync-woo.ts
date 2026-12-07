/**
 * Lo que decide la sincronización con WooCommerce cuando un pedido ya no
 * está donde estaba: borrado en la tienda, o devuelto en parte o del todo.
 *
 * Lógica pura: no importa nada de `routes/`, de Supabase ni hace ninguna
 * llamada de red, y se prueba sin ninguna de las dos.
 *
 * ## Por qué el borrado se limita a la fecha del pedido más antiguo de la página
 *
 * Para ver qué se ha borrado en WooCommerce, la sincronización pide los 100
 * pedidos más recientes por fecha de creación (solo id y fecha), no todos: los
 * pedidos en sí llegan por otro lado, por fecha de modificación (ver
 * cursor-woo.ts). Comparar «qué hay en el CRM» contra esos 100 sin más
 * borraría cualquier pedido antiguo que se haya quedado fuera —no porque lo
 * hayan borrado, sino porque hay más de 100 pedidos nuevos por delante—.
 *
 * La solución: solo se compara contra los pedidos del CRM cuya fecha cae
 * dentro del tramo que Woo acaba de traer. Un pedido de hace un año nunca
 * entra en esa comparación, así que nunca se borra por estar fuera de la
 * página. Uno de la semana pasada sí entra, y si no aparece en lo que Woo
 * acaba de devolver es que ha desaparecido de verdad.
 */

import { normalizarNif } from "./clientes";
import { fechaGmtWoo } from "./cursor-woo";

/** Lo mínimo de un pedido de WooCommerce que hace falta para estas cuentas. */
export type PedidoWooResumen = {
  id: number;
  date_created?: string | null;
  /** Los reembolsos vienen ya en la propia respuesta de `/orders`. */
  refunds?: { total?: string | number | null }[] | null;
};

/** Los ids de WooCommerce que ha traído esta página de la sincronización. */
export function idsVistosWoo(pedidos: readonly PedidoWooResumen[]): Set<number> {
  return new Set(pedidos.map((p) => p.id));
}

/**
 * La fecha del pedido más antiguo de la página, o `null` si viene vacía.
 *
 * La API los devuelve ordenados por fecha descendente, así que es el
 * último de la lista — pero no se confía en el orden: se calcula el mínimo
 * de verdad, por si algún día cambia el `orderby` de la consulta.
 */
export function fechaMasAntigua(pedidos: readonly PedidoWooResumen[]): string | null {
  const fechas = pedidos.map((p) => p.date_created).filter((f): f is string => !!f);
  if (fechas.length === 0) return null;
  return fechas.reduce((min, f) => (f < min ? f : min));
}

/** Un pedido del CRM, lo mínimo para decidir si sigue estando en Woo. */
export type PedidoCrmResumen = { id: string; woo_order_id: number };

/**
 * Los pedidos del CRM que ya no aparecen entre los que acaba de traer Woo.
 *
 * Quien llama es responsable de pasar solo candidatos dentro del tramo de
 * fechas que cubre `pedidosWoo` — ver el porqué arriba. Esta función no lo
 * comprueba: no tiene con qué, no conoce fechas del lado del CRM.
 */
export function pedidosDesaparecidos(
  candidatosCrm: readonly PedidoCrmResumen[],
  pedidosWoo: readonly PedidoWooResumen[],
): PedidoCrmResumen[] {
  const vistos = idsVistosWoo(pedidosWoo);
  return candidatosCrm.filter((p) => !vistos.has(p.woo_order_id));
}

/**
 * Lo que se ha devuelto de un pedido, sumando sus reembolsos.
 *
 * WooCommerce guarda el importe de un reembolso en negativo (es un ajuste a
 * la baja), así que se toma en valor absoluto. Un reembolso sin importe
 * numérico se ignora en vez de romper la cuenta de todos los demás.
 */
export function totalReembolsado(refunds: unknown): number {
  if (!Array.isArray(refunds)) return 0;
  return refunds.reduce((suma: number, rf) => {
    const n = Number((rf as { total?: unknown } | null)?.total);
    return Number.isFinite(n) ? suma + Math.abs(n) : suma;
  }, 0);
}

/** Un reembolso tal como viene dentro de un pedido de `/orders` (sin fecha). */
export type ReembolsoEmbebidoWoo = {
  id?: number | string | null;
  total?: string | number | null;
  reason?: string | null;
};

/** Un reembolso de `/orders/{id}/refunds`: este sí trae su fecha. */
export type ReembolsoDetalleWoo = {
  id?: number | string | null;
  date_created_gmt?: string | null;
};

/** Una fila de `pedido_devoluciones` lista para el upsert. */
export type FilaDevolucionWoo = {
  tienda_id: string;
  pedido_id: string;
  woo_refund_id: number;
  importe: number;
  motivo: string | null;
  /**
   * Cuándo se hizo el reembolso en WooCommerce, en UTC. Solo está si se
   * conoce: sin ella, el upsert no toca la fecha que ya hubiera (y una fila
   * nueva se queda con la de hoy, que es lo menos malo).
   */
  fecha?: string;
};

/**
 * Las filas de devolución de un pedido de WooCommerce.
 *
 * La lista de `/orders` trae los reembolsos sin fecha (solo id, motivo e
 * importe). La fecha sale de `/orders/{id}/refunds` (`date_created_gmt`), que
 * se pide aparte solo para los pedidos con reembolsos. La clave idempotente es
 * `(tienda_id, woo_refund_id)`: repetir la sincronización no duplica nada, y
 * como la fecha va en la fila, un reembolso guardado antes con la fecha de la
 * sincronización se corrige solo la próxima vez que se sincroniza su pedido.
 */
export function filasDevolucionWoo(
  tiendaId: string,
  pedidoId: string,
  embebidos: readonly ReembolsoEmbebidoWoo[] | null | undefined,
  detalle: readonly ReembolsoDetalleWoo[] | null | undefined,
): FilaDevolucionWoo[] {
  const fechaPorId = new Map<number, string>();
  for (const d of detalle ?? []) {
    const id = Number(d?.id);
    const fecha = fechaGmtWoo(d?.date_created_gmt);
    if (Number.isFinite(id) && fecha) fechaPorId.set(id, fecha);
  }
  const filas: FilaDevolucionWoo[] = [];
  for (const rf of embebidos ?? []) {
    if (rf?.id == null) continue;
    const id = Number(rf.id);
    if (!Number.isFinite(id)) continue;
    const fila: FilaDevolucionWoo = {
      tienda_id: tiendaId,
      pedido_id: pedidoId,
      woo_refund_id: id,
      importe: Math.abs(Number(rf.total || 0)) || 0,
      motivo: rf.reason || null,
    };
    const fecha = fechaPorId.get(id);
    if (fecha) fila.fecha = fecha;
    filas.push(fila);
  }
  return filas;
}

/** A cuánto hay que dejar `estado_pago`, o `null` si no hay nada que cambiar. */
export type EstadoPagoDevolucion = "reembolsado" | "parcial";

/**
 * Si lo devuelto cubre el pedido entero, parte de él, o nada.
 *
 * Un céntimo de margen (`EPSILON`) porque el total del pedido y la suma de
 * sus reembolsos son dos cálculos distintos en WooCommerce y un redondeo de
 * un céntimo no debe dejar un pedido devuelto del todo marcado como parcial
 * para siempre.
 */
const EPSILON = 0.01;

export function estadoPagoPorDevolucion(
  totalPedido: number,
  reembolsado: number,
): EstadoPagoDevolucion | null {
  if (!(reembolsado > 0)) return null;
  return reembolsado >= totalPedido - EPSILON ? "reembolsado" : "parcial";
}

/**
 * Qué clientes de invitado hay que dar de alta a partir de una tanda de
 * pedidos.
 *
 * ## El problema
 *
 * La sincronización solo traía fichas de cliente de `/wp-json/wc/v3/customers`,
 * que es la lista de cuentas registradas en WooCommerce. Un pedido de
 * invitado —sin cuenta, sin `customer_id`— nunca aparece ahí. El pedido en sí
 * se guardaba bien, con el nombre y el email congelados en sus propias
 * columnas, pero no dejaba ninguna ficha en Clientes: ese comprador
 * desaparecía de la base de clientes en cuanto se cerraba el pedido, y si
 * volvía a comprar, otra vez sin ficha.
 *
 * ## Por qué el correo es la clave, no el nombre
 *
 * Un invitado no tiene ningún identificador estable salvo lo que escribió en
 * el formulario. El correo es lo único de eso que de verdad identifica a la
 * misma persona entre dos pedidos —el nombre se teclea distinto de una vez a
 * otra, con o sin tilde, con o sin el segundo apellido—.
 */
export type PedidoWooBilling = {
  customer_id?: number | null;
  /** Ahí guarda el plugin del checkout el NIF/DNI: ver nifPedidoWoo. */
  meta_data?: readonly MetaPedidoWoo[] | null;
  billing?: {
    first_name?: string | null;
    last_name?: string | null;
    company?: string | null;
    email?: string | null;
    phone?: string | null;
    address_1?: string | null;
    address_2?: string | null;
    city?: string | null;
    state?: string | null;
    postcode?: string | null;
    country?: string | null;
  } | null;
};

/** Una ficha de cliente nueva, lista para insertar. */
export type ClienteInvitadoNuevo = {
  nombre: string;
  email: string;
  telefono: string | null;
  empresa: string | null;
  direccion: string | null;
  codigo_postal: string | null;
  ciudad: string | null;
  provincia: string | null;
  pais: string;
  nif: string | null;
};

function limpio(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/**
 * Los invitados de esta tanda que todavía no tienen ficha.
 *
 * `emailsConFicha` son los correos que ya existen como cliente en esta
 * tienda, en minúsculas: tanto los de cuentas registradas como los de un
 * invitado de una sincronización anterior. Un correo de ahí nunca genera una
 * ficha nueva, aunque el pedido sea de invitado.
 *
 * Dentro de la propia tanda, un correo repetido —dos pedidos de invitado del
 * mismo comprador el mismo día— solo genera una ficha: la segunda vez
 * chocaría al intentar insertar la misma fila dos veces en la misma
 * escritura.
 */
export function clientesInvitadosNuevos(
  orders: readonly PedidoWooBilling[],
  emailsConFicha: ReadonlySet<string>,
): ClienteInvitadoNuevo[] {
  const vistos = new Set<string>();
  const nuevos: ClienteInvitadoNuevo[] = [];

  for (const o of orders) {
    if (o.customer_id) continue;
    const b = o.billing;
    const emailOriginal = b?.email?.trim();
    if (!emailOriginal) continue;
    const email = emailOriginal.toLowerCase();
    if (vistos.has(email) || emailsConFicha.has(email)) continue;
    vistos.add(email);

    const nombre = [limpio(b?.first_name), limpio(b?.last_name)].filter(Boolean).join(" ");
    const direccion = [limpio(b?.address_1), limpio(b?.address_2)].filter(Boolean).join(" ");

    nuevos.push({
      nombre: nombre || emailOriginal,
      email: emailOriginal,
      telefono: limpio(b?.phone),
      empresa: limpio(b?.company),
      direccion: direccion || null,
      codigo_postal: limpio(b?.postcode),
      ciudad: limpio(b?.city),
      provincia: limpio(b?.state),
      pais: limpio(b?.country) ?? "ES",
      nif: nifPedidoWoo(o),
    });
  }

  return nuevos;
}

/** Un dato de `meta_data` de un pedido de WooCommerce. */
export type MetaPedidoWoo = { key?: string | null; value?: unknown };

/**
 * Dónde guarda el NIF/DNI de facturación el plugin del checkout.
 *
 * WooCommerce no tiene campo de NIF: lo añade un plugin y lo guarda en el
 * `meta_data` del pedido. En DTF Culture salen las dos claves,
 * `_billing_nif` y `billing_nif` (diagnóstico del 4-11-2026). Las de
 * `shipping_nif` no cuentan: son de quien recibe el paquete, que no tiene
 * por qué ser quien paga.
 */
export const CLAVES_NIF_WOO = ["_billing_nif", "billing_nif"] as const;

/** El NIF de facturación de un pedido, normalizado; `null` si no lo trae. */
export function nifPedidoWoo(o: { meta_data?: readonly MetaPedidoWoo[] | null }): string | null {
  const metas = Array.isArray(o.meta_data) ? o.meta_data : [];
  for (const clave of CLAVES_NIF_WOO) {
    const m = metas.find((x) => x?.key === clave);
    const v = m?.value;
    if (typeof v !== "string" && typeof v !== "number") continue;
    const nif = normalizarNif(String(v));
    if (nif) return nif;
  }
  return null;
}

/**
 * Qué NIF poner a cada cliente a partir de una tanda de pedidos.
 *
 * `clienteDe` dice a qué ficha va cada pedido (o `null` si a ninguna). Si un
 * cliente tiene varios pedidos con NIF distinto, gana el del pedido más
 * reciente por fecha de creación. Quien escribe aquí lo hace solo en fichas
 * sin NIF: uno puesto a mano no se pisa.
 */
export function nifsDeClientes<
  P extends { meta_data?: readonly MetaPedidoWoo[] | null; date_created?: string | null },
>(orders: readonly P[], clienteDe: (o: P) => string | null): Map<string, string> {
  const elegido = new Map<string, { nif: string; fecha: string }>();
  for (const o of orders) {
    const cliente = clienteDe(o);
    const nif = nifPedidoWoo(o);
    if (!cliente || !nif) continue;
    const fecha = o.date_created ?? "";
    const previo = elegido.get(cliente);
    if (!previo || fecha >= previo.fecha) elegido.set(cliente, { nif, fecha });
  }
  return new Map([...elegido].map(([cliente, { nif }]) => [cliente, nif]));
}

/**
 * La casilla «Quiero factura» del checkout. La guarda en el `meta_data` del
 * pedido con la clave `necesita_factura` (decisión de Javier, 14-11-2026).
 * Una casilla de WordPress puede llegar como "1", "yes", "on", "true", "sí" o
 * como booleano; sin marcar, falta la clave o llega vacía, "0" o "no".
 */
export const CLAVES_PIDE_FACTURA_WOO = ["necesita_factura", "_necesita_factura"] as const;

const MARCADA = new Set(["1", "yes", "si", "sí", "true", "on", "y", "s"]);

/** Si el cliente marcó «Quiero factura» en la web. */
export function pidioFacturaWoo(o: { meta_data?: readonly MetaPedidoWoo[] | null }): boolean {
  const metas = Array.isArray(o.meta_data) ? o.meta_data : [];
  for (const clave of CLAVES_PIDE_FACTURA_WOO) {
    const v = metas.find((x) => x?.key === clave)?.value;
    if (v === true || v === 1) return true;
    if (typeof v === "string" && MARCADA.has(v.trim().toLowerCase())) return true;
  }
  return false;
}

/** Un impuesto cobrado en un pedido de WooCommerce (`tax_lines`). */
export type ImpuestoPedidoWoo = {
  rate_id?: number | string | null;
  rate_code?: string | null;
  label?: string | null;
  rate_percent?: number | string | null;
  tax_total?: number | string | null;
  shipping_tax_total?: number | string | null;
};

/** Los tipos del recargo de equivalencia (5,2 con el 21 %, 1,4 con el 10 %, 0,5 con el 4 %). */
const TIPOS_RECARGO = [5.2, 1.4, 0.5];

/** «R.E», «RE», «R.E.», «Recargo de equivalencia»… en el nombre o el código del impuesto. */
const NOMBRE_RECARGO = /recargo|equivalencia|(^|[^a-z])r\.?\s?e\.?($|[^a-z])/i;

/**
 * ¿Es este impuesto el recargo de equivalencia? En la tienda es una tarifa de
 * la clase «RE General» que sale en el pedido como «R.E», al 5,2 %. Manda el
 * tipo: ningún IVA español es del 5,2, del 1,4 ni del 0,5 %, y el IVA de esa
 * misma clase (21 %) puede llevar «RE» en el nombre sin ser el recargo. Solo
 * si WooCommerce no da el tipo se mira el nombre.
 */
export function esImpuestoRecargo(t: ImpuestoPedidoWoo | null | undefined): boolean {
  if (!t) return false;
  const crudo = t.rate_percent;
  const tipo = crudo == null || crudo === "" ? NaN : Number(crudo);
  if (Number.isFinite(tipo)) return TIPOS_RECARGO.some((r) => Math.abs(r - tipo) < 1e-6);
  return (
    NOMBRE_RECARGO.test(String(t.label ?? "")) || NOMBRE_RECARGO.test(String(t.rate_code ?? ""))
  );
}

/**
 * Si el pedido lleva recargo de equivalencia: el cliente está en ese régimen
 * y la web se lo cobró como un impuesto más, al lado del IVA (decisión de
 * Javier, 18-11-2026). Con él, el pedido no admite ticket y su factura lo
 * lleva.
 */
export function pidioRecargoWoo(o: { tax_lines?: readonly ImpuestoPedidoWoo[] | null }): boolean {
  return recargoPedidoWoo(o) !== 0;
}

/**
 * Cuánto recargo de equivalencia cobró la web en el pedido: lo de los
 * artículos y lo del envío de cada impuesto «R.E». 0 si no lleva. Es la
 * parte del IVA de WooCommerce (`total_tax`) que no es IVA: en DCUL-172-2026,
 * 0,36 + 0,31 = 0,67 de 3,40.
 */
export function recargoPedidoWoo(o: { tax_lines?: readonly ImpuestoPedidoWoo[] | null }): number {
  const impuestos = Array.isArray(o.tax_lines) ? o.tax_lines : [];
  const total = impuestos
    .filter(esImpuestoRecargo)
    .reduce((s, t) => s + (Number(t.tax_total) || 0) + (Number(t.shipping_tax_total) || 0), 0);
  return Math.round(total * 100) / 100;
}

/** Una línea de envío de un pedido de WooCommerce (`shipping_lines`). */
export type EnvioPedidoWoo = {
  method_title?: string | null;
  method_id?: string | null;
};

/**
 * El método de envío que eligió el cliente, con el título que tenía en la
 * tienda ese día («Envío 24h», «Urgente 14h»…). Si el pedido lleva varias
 * líneas de envío, van todas, separadas por « + ». `null` si no lleva ninguna
 * con título: un pedido sin envío no tiene método.
 */
export function metodoEnvioWoo(o: {
  shipping_lines?: readonly EnvioPedidoWoo[] | null;
}): string | null {
  const lineas = Array.isArray(o.shipping_lines) ? o.shipping_lines : [];
  const titulos = lineas
    .map((l) => String(l?.method_title ?? "").trim())
    .filter((t, i, todos) => t !== "" && todos.indexOf(t) === i);
  return titulos.length ? titulos.join(" + ") : null;
}
