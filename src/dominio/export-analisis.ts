/**
 * La exportación de pedidos para análisis: un fichero que se explica solo,
 * pensado para dárselo a Claude (o a cualquier analista) y que pueda comprobar
 * las cuentas sin abrir el CRM.
 *
 * Lleva, además de los pedidos con sus líneas, qué significa cada campo, cómo
 * se calcula y un resumen por mes y tienda. Cada pedido se calcula con las
 * reglas de las pantallas (baseConEnvio, parteVendida, costeProduccion,
 * resumenCobros, documentoVigente) y se redondea al céntimo; el resumen es la
 * suma de los pedidos, así que cuadra con ellos al céntimo. Con las pantallas
 * coincide salvo céntimos y lo que dice `diferencias_con_las_pantallas` del
 * LEEME.
 *
 * Lógica pura: recibe las filas ya leídas.
 */

import {
  ESTADO_CANCELADO,
  baseConEnvio,
  costeProduccion,
  parteVendida,
  type PedidoResumen,
} from "./kpis";
import { resumenCobros } from "./cobros";
import { diaDelPedido, momentoDelPedido } from "./dia-pedido";
import { claveCliente, diaDeLaSemana, ordenPorCliente } from "./cliente-contacto";
import { nombreProvincia } from "./provincias-es";
import { redondear } from "./importes";
import { esEstimado } from "./metros-woo";
import { documentoVigente } from "./tickets";
import { lineasDelPedido } from "./linea-producto";
import { partirPedido } from "./por-linea";

export const FORMATO_EXPORT_ANALISIS = "dtf-crm/analisis-pedidos/1";

const num = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export type PedidoExport = PedidoResumen & {
  id: string;
  numero?: string | null;
  cliente_id?: string | null;
  cliente_nombre?: string | null;
  cliente_email?: string | null;
  cliente_telefono?: string | null;
  direccion_envio?: DireccionExport | null;
  direccion_facturacion?: DireccionExport | null;
  metodo_envio?: string | null;
  estado_pago?: string | null;
  estado_produccion?: string | null;
  estado_envio?: string | null;
  metodo_pago?: string | null;
  cancelado_en?: string | null;
  motivo_cancelacion?: string | null;
};

/** Lo que se usa de una dirección del pedido (pedidos.direccion_*). */
export type DireccionExport = {
  codigo_postal?: string | null;
  provincia?: string | null;
  ciudad?: string | null;
  pais?: string | null;
};

export type LineaExport = {
  pedido_id: string;
  descripcion?: string | null;
  cantidad?: number | string | null;
  unidad?: string | null;
  precio_unitario?: number | string | null;
  iva_rate?: number | string | null;
  subtotal?: number | string | null;
  iva?: number | string | null;
  metros_origen?: string | null;
  precio_metro_usado?: number | string | null;
  coste_unit_snapshot?: number | string | null;
  /** 'dtf' o 'uv' (migración 20261110100000); sin ella, no viene. */
  linea?: string | null;
};

export type CobroExport = {
  pedido_id: string;
  fecha?: string | null;
  importe: number | string | null;
  propina?: number | string | null;
  metodo?: string | null;
};

export type DocumentoExport = {
  id: string;
  pedido_id: string;
  tipo?: string | null;
  referencia: string;
  fecha?: string | null;
  estado?: string | null;
  base_imponible?: number | string | null;
  iva_total?: number | string | null;
  total?: number | string | null;
  fecha_vencimiento?: string | null;
  rectifica_a_id?: string | null;
  sustituye_a_id?: string | null;
};

export type CostesMetro = { consumibles: number; packaging: number; electricidad: number };

/** Lo de Ajustes de Gerencia que cambia cómo se leen las cifras. */
export type AjustesExport = {
  /** Precio por metro sin IVA con el que se estiman los metros sin longitud. */
  precio_metro: number;
  /** true si no hay ajustes guardados y son los de fábrica. */
  de_fabrica: boolean;
};

/** La hora (hh:mm) del momento del pedido; null si solo se sabe el día. */
function horaDe(p: PedidoExport, momento: string | undefined): string | null {
  const texto = String(p.fecha_pedido ?? "").trim();
  if (!momento || texto.length <= 10) return null;
  return momento.slice(11, 16);
}

/** Adónde se envió: la dirección de envío o, si no hay, la de facturación. */
function envioA(p: PedidoExport) {
  const d =
    p.direccion_envio && Object.values(p.direccion_envio).some(Boolean)
      ? p.direccion_envio
      : (p.direccion_facturacion ?? null);
  const limpio = (v: string | null | undefined) => (v ?? "").trim() || null;
  const provincia = limpio(d?.provincia);
  return {
    codigo_postal: limpio(d?.codigo_postal),
    ciudad: limpio(d?.ciudad),
    provincia: provincia ? nombreProvincia(provincia) : null,
    pais: limpio(d?.pais),
    metodo: limpio(p.metodo_envio),
  };
}

/** Lo que el fichero explica de sí mismo. Se lee antes que los datos. */
export const LEEME_ANALISIS = {
  proposito:
    "Pedidos de DTF y de DTF UV (subcontratado) por metros de las tiendas de DTI S.L. (RONOCA DESARROLLOS S.L.), exportados del CRM para comprobaciones económicas: precio real del metro, márgenes, envíos, devoluciones, cobros y documentos fiscales. Todos los pedidos de todas las fechas del alcance indicado; no lleva el textil, las facturas de compra ni los gastos fijos.",
  moneda: "EUR. Importes redondeados al céntimo; metros con 3 decimales.",
  fechas:
    "`fecha` es el día del pedido: en los de WooCommerce, el de la hora de la web; en los manuales, el de la hora de España. `mes` (yyyy-mm) sale de esa fecha. Desde el 8-10-2026 el ticket o la factura se proponen con esta fecha; los anteriores, los canjes, las anulaciones, los que se cambiaron a mano y los tickets en bloque que no cabían en la serie llevan otra. Para periodos fiscales, usar documentos[].fecha.",
  definiciones: {
    origen:
      "'woocommerce' (pedido de la tienda online, sincronizado) o 'manual' (dado de alta en el CRM).",
    estado:
      "Columna antigua que el CRM mantiene a partir de los tres estados de abajo: pendiente, en_produccion, imprimiendo, listo, enviado, entregado, cancelado. En los pedidos web, 'pendiente' es el «pendiente de pago» o «en espera» de WooCommerce (ver web_sin_pagar); en los manuales, que no se ha empezado. 'cancelado' saca el pedido de las cifras; 'pendiente' en un pedido web lo marca como web_sin_pagar.",
    estado_pago:
      "pendiente, parcial, pagado o reembolsado. En los manuales, 'parcial' es un anticipo; en los web, un reembolso parcial, y 'reembolsado', uno total. Para el dinero mandan los cobros, no este campo.",
    estado_produccion: "sin_empezar, en_cola, imprimiendo o listo (impreso y empaquetado).",
    estado_envio: "sin_enviar, preparado, en_transito, entregado o devuelto.",
    cancelado:
      "Pedido cancelado (también los fallidos y los reembolsados enteros de WooCommerce). cancelado_en y motivo_cancelacion dicen cuándo y por qué, si consta.",
    web_sin_pagar:
      "Pedido web en estado 'pendiente': en WooCommerce, sin pagar o en espera (una transferencia que no ha llegado o un pago abandonado). Cuenta como venta y como pendiente de cobro, como en las pantallas, pero se da aparte en el resumen.",
    metodo_pago:
      "Lo que eligió el cliente en un pedido manual; en los web suele venir vacío. El medio real de cada cobro está en cobros.lista[].metodo.",
    base: "Base imponible del pedido, con el envío dentro. base + iva = total (si no, ver `descuadre`).",
    envio: "Envío cobrado al cliente, sin IVA. Va dentro de la base, no de la bruta.",
    hora: "Hora del pedido (hh:mm) en el reloj de España: en los web, la de la web; en los manuales, la de alta en el CRM (que puede no ser la hora en que el cliente lo pidió). null si solo se sabe el día. `dia_semana` es el de `fecha`.",
    cliente:
      "id y nombre del cliente; email y telefono, los del pedido. `clave` reconoce al mismo cliente entre pedidos sin depender del nombre: 'email:' + el correo en minúsculas o, si no hay correo, 'tel:' + el teléfono solo con cifras y sin +34. `pedido_n` es el número de pedido de ese cliente (1 = su primer pedido) contando, por orden de fecha y hora, solo los pedidos no cancelados de este fichero; `nuevo` = pedido_n es 1. Con filtro de tienda, cuenta solo esa tienda; un cliente con pedidos anteriores en otra tienda sale como nuevo. null en los cancelados y en los que no traen ni correo ni teléfono.",
    envio_a:
      "Adónde se envió: código postal, ciudad, provincia (nombre completo) y país de la dirección de envío; si el pedido no tiene, los de la de facturación. `metodo` es el método de envío elegido en la web («Envío 24h», «Urgente 14h»…), null si no lleva o no se ha recuperado.",
    bruta:
      "Lo vendido sin IVA y sin envío (base − envío), sin descontar devoluciones. Incluye lo que no va en metros (camisetas, diseños…) si el pedido lo lleva.",
    iva: "IVA repercutido del pedido.",
    total: "Lo que paga el cliente: base + IVA (envío incluido).",
    descuadre:
      "total − base − iva. Cero en un pedido sano; si no, el pedido se guardó con importes que no cuadran y conviene revisarlo.",
    devuelto:
      "Reembolsos de WooCommerce, con IVA, tal como los da la web. Un reembolso total convierte el pedido en cancelado.",
    parte_vendida:
      "Qué parte del pedido sigue vendida después de devoluciones: (total − devuelto) ÷ total, entre 0 y 1. WooCommerce no dice qué líneas se devolvieron, así que se reparte en proporción.",
    netos:
      "base_neta, envio_neto, iva_neto y total_neto son los importes × parte_vendida, redondeados por pedido; bruta_neta = base_neta − envio_neto. La «Facturación bruta» de las pantallas es la suma de bruta_neta. En los cancelados son 0: no cuentan como venta. base_neta + iva_neto puede diferir de total_neto en 0,01 por el redondeo.",
    metros:
      "Metros lineales de DTF del pedido (pedidos.metros_total); los de DTF UV van aparte, en metros_uv, y no se suman nunca. Los cancelados también lo traen, pero no suman en el resumen. Las devoluciones no los descuentan: lo impreso, impreso está. Ver `metros_de`.",
    metros_de:
      "De dónde salen los metros del pedido. 'sin_metros_dtf': no lleva metros de DTF (solo DTF UV, o nada en metros). 'lineas_medidas': pedido web cuyas líneas en metros (unidad 'm') dicen de dónde salen (metros_origen). 'lineas_en_metros': pedido manual hecho desde un presupuesto, que conserva la unidad de cada línea y solo suma las de 'm'. 'sin_origen': pedido web sincronizado antes del 7-10-2026 y no vuelto a sincronizar (o sin la migración de metros_origen): todas sus líneas van en 'm' con la cantidad de WooCommerce, que son unidades, no metros. 'suma_de_cantidades': pedido manual hecho con el formulario: todas sus líneas van en 'ud' aunque sean metros, y se suman las cantidades de TODAS. En 'sin_origen' y 'suma_de_cantidades', si el pedido lleva algo que no es metros, sus metros, su coste y su €/m están mal (ver metros_dudosos en el resumen).",
    metros_estimados:
      "true si alguna línea no trae la longitud del montador de DTFBuild y sus metros se estimaron como subtotal ÷ precio por metro (metros_origen 'precio_ajustes' o 'precio_linea'); metros_de_lineas_estimadas dice cuántos. En esas líneas el €/m es el precio usado por construcción, y la longitud del montador también se descarta y se estima si da un precio fuera de 0,5–1,5 veces el de Ajustes. Por eso los metros mal leídos aparecen como estimados, no como un €/m extremo.",
    metros_medidos:
      "true si el pedido tiene líneas en metros y todas traen la longitud leída del montador (metros_origen 'montador'). Solo estos entran en eur_metro_medido.",
    metros_origen:
      "En cada línea: 'montador' (longitud leída del montador), 'precio_linea' o 'precio_ajustes' (estimada), o null (sin dato: líneas que no van en metros o anteriores a guardar el origen; null no garantiza que se midiera).",
    venta_metros:
      "La parte de la bruta que corresponde a las líneas en metros de DTF: si el pedido lleva venta_uv, se reparte solo bruta − venta_uv entre sus líneas que no son de DTF UV (en proporción a los subtotales de las líneas, para repartir cupones). En los pedidos con metros pero sin líneas en 'm' (manuales del formulario), la bruta entera; en los que no tienen metros, 0 (y eur_metro null).",
    eur_metro:
      "Precio de venta del metro del pedido: venta_metros ÷ metros, sin IVA, sin envío y sin descontar devoluciones. null en los cancelados y en los que no tienen metros.",
    coste_metro:
      "Coste estándar de producción por metro (consumibles + embalaje + electricidad, configurado en Ajustes; no es un coste medido) que se guardó con el pedido. Los pedidos que ya estaban en el CRM antes del 7-10-2026 llevan el del día en que se aplicó esa migración, no el de su fecha. Si no hay ninguno guardado, el de hoy (coste_metro_es_actual = true).",
    linea:
      "Qué lleva el pedido: 'dtf', 'uv' (solo DTF UV), 'mixto' (los dos) o 'ninguna' (sin metros).",
    metros_uv:
      "Metros de DTF UV (pedidos.metros_uv): los imprime una subcontrata. No se suman a `metros`.",
    venta_uv:
      "La parte de la bruta que es de DTF UV (pedidos.bruta_uv; en un pedido solo de UV, la bruta entera), sin descontar devoluciones. venta_uv_neta, con ellas.",
    coste_uv:
      "Lo que cobra la subcontrata por el DTF UV: metros_uv × su coste congelado (15 €/m por defecto). Va incluido en coste_produccion; 0 en los cancelados.",
    coste_produccion:
      "metros × coste_metro, más coste_uv; 0 en los cancelados. No incluye el envío ni el coste de lo que no va en metros.",
    margen_estimado:
      "bruta_neta − coste_produccion. Estimación: no incluye gastos fijos, sueldos, comisiones de cobro, el coste de lo que no va en metros ni el de enviar por agencia un pedido sin cobrar envío (el CRM no lo conoce).",
    cobros:
      "Dinero recibido por el pedido. cobrado es la suma de los importes; pendiente = total_neto − cobrado (negativo si se cobró de más). La propina va aparte (propinas y lista[].propina): no es del pedido, pero llega al banco junto con el importe. En los cancelados el estado es 'cancelado' y el pendiente 0, aunque tengan cobros (dinero de un pedido que no se vendió).",
    "cobros.lista[].metodo":
      "efectivo, tarjeta, transferencia, web o sin_especificar. 'web' es el cobro automático de la tienda online: no dice si se pagó con tarjeta, Bizum o transferencia, ya va neto de reembolsos y lleva la fecha del pedido (en hora de España), no la del pago. 'sin_especificar' es el apunte que se creó al empezar a registrar cobros (29-9-2026) para los pedidos manuales que constaban pagados o con anticipo: por el TOTAL del pedido y con su fecha; no dice cuándo ni cuánto se cobró de verdad y no sirve para medir plazos de cobro ni tesorería anteriores.",
    documentos:
      "Tickets ('simplificada'), facturas ('ordinaria') y rectificativas ('rectificativa') del pedido. estado: emitida, pagada, vencida o anulada ('pagada' o 'vencida' no dicen nada del cobro: para eso, los cobros). Una rectificativa corrige a la que señala rectifica_a; la de una anulación lleva los importes en negativo. Un canje es una factura que sustituye a un ticket (sustituye_a) por el mismo importe: no se suman los dos. Los ids son los de esos documentos.",
    documento_vigente:
      "La referencia del documento que cuenta para el pedido, con la regla del CRM: la factura o el ticket que no esté anulado ni rectificado; en un canje, la factura (si se anula la factura del canje, vuelve a contar el ticket). null si no tiene ninguno.",
    lineas:
      "subtotal es sin IVA (en WooCommerce, antes de cupones; el pedido ya los descuenta). iva es el IVA real de la línea; iva_pct es el tipo guardado, que en los pedidos web siempre es 21 aunque el IVA real sea otro. coste_unit es el coste congelado por unidad de la línea (0 en las que no van en 'm'). linea: 'dtf' o 'uv' (null antes de la migración del DTF UV).",
    resumen_mensual:
      "Una fila por mes y tienda: sumas de los pedidos de ese mes (por la fecha del pedido) que no están cancelados, salvo los campos *_cancelados. Cuadra al céntimo con la suma de sus pedidos. `cobrado` son los cobros de los pedidos del mes, se cobraran cuando se cobraran; `cobrado_por_fecha_de_cobro` son los cobros con fecha en ese mes, de pedidos de cualquier mes (también cancelados), que es lo que enseñan las pantallas como «Cobrado». Precio del metro: `eur_metro` = Σ venta_metros ÷ Σ metros; `eur_metro_medido`, lo mismo solo con los pedidos web cuyas líneas en metros traen todas la longitud del montador (metros_origen 'montador'), que es el precio real más fiable (null si no hay ninguno); `metros_dudosos` y `pedidos_metros_dudosos`, los de metros_de 'sin_origen' o 'suma_de_cantidades'; `eur_metro_neto` = (bruta_neta − venta_uv_neta) ÷ metros de los pedidos con metros de DTF, la cifra «€/metro» de Gerencia; `metros_uv`, `venta_uv_neta` y `coste_uv`, el DTF UV aparte.",
    totales: "Lo mismo que una fila del resumen, para todo el fichero.",
    empresa:
      "coste_metro_hoy: coste estándar por metro de hoy, por partidas; es el que se usa en los pedidos sin coste guardado. ajustes.precio_metro: precio sin IVA con el que la sincronización estima los metros de las líneas sin longitud; no es una tarifa de venta. ajustes.de_fabrica: true si no hay Ajustes de Gerencia guardados; con false, precio_metro puede seguir siendo el 7 por defecto si nunca se cambió.",
  },
  reglas: [
    "Los pedidos cancelados no cuentan en ventas, metros, costes ni pendiente: van aparte (cancelados, importe_cancelados, devuelto_cancelados, cobrado_cancelados).",
    "Los importes y costes de cada pedido son los que se guardaron con él; no se recalculan con los precios de hoy. Excepción: cada sincronización vuelve a escribir los pedidos web que han cambiado en WooCommerce desde la anterior, y sus metros estimados se recalculan con el precio por metro de Ajustes de ese momento.",
    "Datos de contacto: cliente.email y cliente.telefono son los que trajo el pedido (los de la web, en los web), en claro. No lleva la dirección completa, solo envio_a (código postal, ciudad, provincia y país).",
  ],
  diferencias_con_las_pantallas: [
    "Las cifras usan las reglas de las pantallas (Dashboard, Facturación, Gerencia) y coinciden con ellas salvo céntimos: aquí se redondea cada pedido y se suma; allí se suma y se redondea.",
    "Mes: las pantallas (Pedidos, Dashboard, Facturación y Gerencia) cuentan cada pedido en su día, el mismo `fecha` de aquí, así que un pedido web de las últimas horas del último día del mes (de 22:00 a 24:00 en verano, de 23:00 a 24:00 en invierno) cuenta en su mes aquí y allí. Su cobro web, en cambio, se fechó pasando la hora de la web a la de España como si fuera UTC: cae en el día siguiente y, a fin de mes, en el mes siguiente, aquí (`cobrado_por_fecha_de_cobro`) y allí («Cobrado»).",
    "«Cobrado» de las pantallas va por la fecha del cobro: es `cobrado_por_fecha_de_cobro`, no `cobrado`.",
    "Gerencia con «Todas las tiendas» y «Todos los canales», y Facturación Consolidada con «Todas», suman también el textil, que este fichero no lleva. Para comparar, usar en Gerencia una tienda o los canales web y manual, o el Dashboard y la Facturación de cada tienda. El €/metro de Gerencia sí cuadra: el textil no tiene metros.",
    "Los pedidos web sin pagar no son venta: Gerencia, Inicio y la Cuenta de resultados los quitan siempre de las ventas; aquí sí están, y se dan aparte (pedidos_web_sin_pagar, total_neto_web_sin_pagar).",
  ],
  comprobaciones_sugeridas: [
    "Que en cada fila base_neta = bruta_neta + envios_netos, y que la suma de los pedidos de cada mes dé su fila.",
    "Precio real del metro (eur_metro_medido) por mes y tienda frente al precio de Ajustes (empresa.ajustes.precio_metro). eur_metro mezcla metros estimados, que valen el precio de Ajustes por construcción.",
    "Pedidos con eur_metro muy por encima o por debajo de la media, sobre todo los de metros dudosos (metros_de 'sin_origen' o 'suma_de_cantidades') con líneas que no son metros.",
    "Peso de los metros estimados (metros_de_lineas_estimadas ÷ metros): cuanto más alto, menos se sabe de lo impreso de verdad.",
    "Peso de los envíos y de las devoluciones (también las de los cancelados) sobre la venta.",
    "Margen estimado por mes, por tienda y por metro; pedidos con margen negativo.",
    "Pedidos sin documento_vigente (sobre todo si están cobrados); pedidos con cobro pendiente antiguo, apartando los web sin pagar; pedidos con descuadre distinto de 0.",
  ],
};

const esLineaEstimada = (l: LineaExport) => esEstimado(l.metros_origen);

const sumar = <T>(filas: readonly T[], valor: (f: T) => number) =>
  redondear(filas.reduce((s, f) => s + valor(f), 0));

const TIPOS_DOCUMENTO = new Set(["ordinaria", "rectificativa", "simplificada"]);

export type ExportAnalisis = ReturnType<typeof construirExportAnalisis>;

export function construirExportAnalisis(d: {
  generado: Date;
  /** Qué se exportó: «Tienda Uno» o «Todas las tiendas». */
  alcance: string;
  tiendas: readonly { id: string; nombre: string }[];
  pedidos: readonly PedidoExport[];
  lineas: readonly LineaExport[];
  cobros: readonly CobroExport[];
  documentos: readonly DocumentoExport[];
  /** Coste por metro de hoy (Ajustes › Datos de la empresa), por partidas. */
  costesMetro: CostesMetro;
  ajustes: AjustesExport;
  avisos?: readonly string[];
}) {
  const costeHoy = redondear(
    d.costesMetro.consumibles + d.costesMetro.packaging + d.costesMetro.electricidad,
    4,
  );
  const nombreTienda = new Map(d.tiendas.map((t) => [t.id, t.nombre]));
  const tiendaDe = (id: string) => nombreTienda.get(id) ?? id;
  const agrupar = <T extends { pedido_id: string }>(filas: readonly T[]) => {
    const m = new Map<string, T[]>();
    for (const f of filas) {
      const lista = m.get(f.pedido_id);
      if (lista) lista.push(f);
      else m.set(f.pedido_id, [f]);
    }
    return m;
  };
  const lineasDe = agrupar(d.lineas);
  const cobrosDe = agrupar(d.cobros);
  const documentosDe = agrupar(d.documentos);

  // El día del pedido, el de su ticket y el de las pantallas (ver dia-pedido.ts).
  const fechaDe = (p: PedidoExport) => diaDelPedido(p);

  // El orden de cada pedido entre los de su cliente, por fecha y hora reales.
  const claveDe = (p: PedidoExport) => claveCliente(p.cliente_email, p.cliente_telefono);
  const porMomento = [...d.pedidos]
    .map((p) => ({ p, momento: momentoDelPedido(p) }))
    .sort((a, b) => a.momento.localeCompare(b.momento) || a.p.id.localeCompare(b.p.id));
  const ordenCliente = ordenPorCliente(
    porMomento.map((x) => x.p),
    claveDe,
    (p) => p.estado !== ESTADO_CANCELADO,
  );
  const momentoDe = new Map(porMomento.map((x) => [x.p, x.momento]));

  const pedidos = [...d.pedidos]
    .map((p) => ({ p, fecha: fechaDe(p) }))
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.p.id.localeCompare(b.p.id))
    .map(({ p, fecha }) => {
      const cancelado = p.estado === ESTADO_CANCELADO;
      const web = p.origen === "woocommerce";
      const parte = parteVendida(p);
      // Lo que sigue vendido: nada en los cancelados.
      const queda = cancelado ? 0 : parte;
      const base = redondear(baseConEnvio(p));
      const envio = redondear(num(p.envio));
      const bruta = redondear(base - envio);
      const iva = redondear(num(p.iva));
      const total = redondear(num(p.total));
      const base_neta = redondear(base * queda);
      const envio_neto = redondear(envio * queda);
      const bruta_neta = redondear(base_neta - envio_neto);
      const total_neto = redondear(total * queda);

      const filas = lineasDe.get(p.id) ?? [];
      const lineas = filas.map((l) => ({
        descripcion: l.descripcion ?? "",
        cantidad: redondear(num(l.cantidad), 3),
        unidad: l.unidad ?? "",
        precio_unitario: redondear(num(l.precio_unitario), 4),
        subtotal: redondear(num(l.subtotal)),
        iva: redondear(num(l.iva)),
        iva_pct: num(l.iva_rate),
        metros_origen: l.metros_origen ?? null,
        precio_metro_usado: l.precio_metro_usado == null ? null : num(l.precio_metro_usado),
        coste_unit: l.coste_unit_snapshot == null ? null : redondear(num(l.coste_unit_snapshot), 4),
        linea: l.linea ?? null,
      }));

      // El DTF UV del pedido (por-linea.ts): su venta sin IVA ni envío y lo
      // que cobra la subcontrata. Sus metros van aparte, nunca en `metros`.
      const parteUv = partirPedido(p).uv;
      const metros_uv = redondear(num(p.metros_uv), 3);
      const venta_uv = redondear(num(parteUv.subtotal) - num(parteUv.envio));
      const coste_uv = cancelado ? 0 : redondear(costeProduccion([parteUv], costeHoy));

      // La parte de la bruta que es de metros de DTF: en proporción a los
      // subtotales de las líneas, que en WooCommerce van antes de cupones.
      // Las líneas de DTF UV no son metros de DTF.
      // Con `bruta_uv` (ya con su cupón), se reparte solo la bruta de DTF
      // entre las líneas que no son de UV; sin él (pedidos de antes), como
      // siempre, entre todas.
      const metros = redondear(num(p.metros_total), 3);
      const conImporteUv = num(p.bruta_uv) > 0;
      const repartibles = conImporteUv ? filas.filter((l) => l.linea !== "uv") : filas;
      const brutaReparto = conImporteUv ? redondear(bruta - venta_uv) : bruta;
      const enMetros = filas.filter((l) => l.unidad === "m" && l.linea !== "uv");
      const subLineas = repartibles.reduce((s, l) => s + num(l.subtotal), 0);
      const subMetros = enMetros.reduce((s, l) => s + num(l.subtotal), 0);
      const venta_metros =
        metros <= 0
          ? 0
          : subMetros > 0 && subLineas > 0
            ? redondear((brutaReparto * subMetros) / subLineas)
            : brutaReparto;
      // Medido: todas sus líneas en metros traen la longitud del montador.
      const medido = enMetros.length > 0 && enMetros.every((l) => l.metros_origen === "montador");
      const metros_de =
        metros <= 0
          ? "sin_metros_dtf"
          : web
            ? enMetros.some((l) => l.metros_origen == null)
              ? "sin_origen"
              : "lineas_medidas"
            : enMetros.length > 0
              ? "lineas_en_metros"
              : "suma_de_cantidades";
      const metrosEstimados = redondear(
        enMetros.filter(esLineaEstimada).reduce((s, l) => s + num(l.cantidad), 0),
        3,
      );

      const congelado = p.coste_metro_snapshot;
      const sinCongelar = congelado == null || congelado === "";
      const coste = cancelado ? 0 : redondear(costeProduccion([p], costeHoy));

      const cobros = cobrosDe.get(p.id) ?? [];
      const rc = resumenCobros(total_neto, cobros);

      const docs = documentosDe.get(p.id) ?? [];
      // En un canje cuenta la factura, mientras ella misma valga: si se anula
      // o se rectifica, el CRM vuelve a dar por bueno el ticket.
      const sustituidos = docs.flatMap((x) =>
        x.sustituye_a_id &&
        x.estado !== "anulada" &&
        x.estado !== "borrador" &&
        !docs.some((r) => r.rectifica_a_id === x.id)
          ? [x.sustituye_a_id]
          : [],
      );
      const vigente = documentoVigente(
        docs
          .filter((x) => TIPOS_DOCUMENTO.has(x.tipo ?? ""))
          .map((x) => ({
            ...x,
            tipo: x.tipo as "ordinaria" | "rectificativa" | "simplificada",
            estado: x.estado ?? null,
            rectifica_a_id: x.rectifica_a_id ?? null,
          })),
        sustituidos,
      );

      return {
        id: p.id,
        numero: p.numero ?? "",
        tienda: tiendaDe(p.tienda_id),
        fecha,
        hora: horaDe(p, momentoDe.get(p)),
        dia_semana: diaDeLaSemana(fecha),
        origen: p.origen ?? "",
        estado: p.estado,
        estado_pago: p.estado_pago ?? null,
        estado_produccion: p.estado_produccion ?? null,
        estado_envio: p.estado_envio ?? null,
        cancelado,
        cancelado_en: p.cancelado_en ?? null,
        motivo_cancelacion: p.motivo_cancelacion ?? null,
        web_sin_pagar: web && p.estado === "pendiente",
        cliente: {
          id: p.cliente_id ?? null,
          nombre: p.cliente_nombre ?? null,
          email: p.cliente_email?.trim() || null,
          telefono: p.cliente_telefono?.trim() || null,
          clave: claveDe(p),
          pedido_n: ordenCliente.get(p) ?? null,
          nuevo: ordenCliente.get(p) == null ? null : ordenCliente.get(p) === 1,
        },
        envio_a: envioA(p),
        metodo_pago: p.metodo_pago ?? null,
        importes: {
          base,
          envio,
          bruta,
          iva,
          total,
          descuadre: redondear(total - base - iva),
          devuelto: redondear(num(p.devuelto)),
          parte_vendida: redondear(parte, 4),
          base_neta,
          envio_neto,
          bruta_neta,
          iva_neto: redondear(iva * queda),
          total_neto,
        },
        metros,
        metros_de,
        metros_medidos: medido,
        metros_estimados: filas.some(esLineaEstimada),
        metros_de_lineas_estimadas: metrosEstimados,
        venta_metros,
        eur_metro: !cancelado && metros > 0 ? redondear(venta_metros / metros) : null,
        linea: lineasDelPedido(p),
        metros_uv,
        venta_uv,
        venta_uv_neta: redondear(venta_uv * queda),
        coste_uv,
        coste_metro: sinCongelar ? costeHoy : redondear(num(congelado), 4),
        coste_metro_es_actual: sinCongelar,
        coste_produccion: coste,
        margen_estimado: cancelado ? 0 : redondear(bruta_neta - coste),
        cobros: {
          cobrado: rc.cobrado,
          pendiente: cancelado ? 0 : rc.pendiente,
          estado: cancelado ? "cancelado" : rc.estado,
          propinas: sumar(cobros, (c) => num(c.propina)),
          lista: cobros.map((c) => ({
            fecha: c.fecha ?? null,
            importe: redondear(num(c.importe)),
            propina: redondear(num(c.propina)),
            metodo: c.metodo ?? null,
          })),
        },
        documento_vigente: vigente?.referencia ?? null,
        documentos: docs.map((x) => ({
          tipo: x.tipo ?? null,
          referencia: x.referencia,
          fecha: x.fecha ?? null,
          estado: x.estado ?? null,
          base_imponible: redondear(num(x.base_imponible)),
          iva_total: redondear(num(x.iva_total)),
          total: redondear(num(x.total)),
          fecha_vencimiento: x.fecha_vencimiento ?? null,
          rectifica_a: x.rectifica_a_id ?? null,
          sustituye_a: x.sustituye_a_id ?? null,
          id: x.id,
        })),
        lineas,
      };
    });
  type Fila = (typeof pedidos)[number];

  // Los cobros por la fecha del cobro, que es como los enseñan las pantallas.
  const pedidoDe = new Map(pedidos.map((p) => [p.id, p]));
  const cobrosPorFecha = d.cobros
    .filter((c) => pedidoDe.has(c.pedido_id))
    .map((c) => ({
      mes: (c.fecha ?? "").slice(0, 7),
      tienda: pedidoDe.get(c.pedido_id)!.tienda,
      importe: num(c.importe),
    }));

  /** Una fila del resumen: sumas de lo ya redondeado en cada pedido. */
  const fila = (lista: readonly Fila[], cobrosDelMes: readonly { importe: number }[]) => {
    const validos = lista.filter((p) => !p.cancelado);
    const cancelados = lista.filter((p) => p.cancelado);
    const conMetros = validos.filter((p) => p.metros > 0);
    const medidos = conMetros.filter((p) => p.metros_medidos);
    const dudosos = validos.filter(
      (p) => p.metros_de === "sin_origen" || p.metros_de === "suma_de_cantidades",
    );
    const sinPagar = validos.filter((p) => p.web_sin_pagar);
    const sinDocumento = validos.filter((p) => p.documento_vigente === null);
    const metrosDe = (l: readonly Fila[]) =>
      redondear(
        l.reduce((s, p) => s + p.metros, 0),
        3,
      );
    const precio = (l: readonly Fila[], importe: (p: Fila) => number) => {
      const m = metrosDe(l);
      return m > 0 ? redondear(sumar(l, importe) / m) : null;
    };
    const bruta_neta = sumar(validos, (p) => p.importes.bruta_neta);
    const coste = sumar(validos, (p) => p.coste_produccion);
    return {
      pedidos: validos.length,
      metros: metrosDe(validos),
      base_neta: sumar(validos, (p) => p.importes.base_neta),
      envios_netos: sumar(validos, (p) => p.importes.envio_neto),
      bruta_neta,
      iva_neto: sumar(validos, (p) => p.importes.iva_neto),
      total_neto: sumar(validos, (p) => p.importes.total_neto),
      devuelto: sumar(validos, (p) => p.importes.total - p.importes.total_neto),
      venta_metros: sumar(validos, (p) => p.venta_metros),
      eur_metro: precio(conMetros, (p) => p.venta_metros),
      eur_metro_medido: precio(medidos, (p) => p.venta_metros),
      eur_metro_neto: precio(conMetros, (p) => p.importes.bruta_neta - p.venta_uv_neta),
      metros_uv: redondear(
        validos.reduce((s, p) => s + p.metros_uv, 0),
        3,
      ),
      venta_uv_neta: sumar(validos, (p) => p.venta_uv_neta),
      coste_uv: sumar(validos, (p) => p.coste_uv),
      metros_de_lineas_estimadas: redondear(
        validos.reduce((s, p) => s + p.metros_de_lineas_estimadas, 0),
        3,
      ),
      pedidos_con_metros_estimados: validos.filter((p) => p.metros_estimados).length,
      pedidos_metros_dudosos: dudosos.length,
      metros_dudosos: metrosDe(dudosos),
      coste_produccion: coste,
      margen_estimado: redondear(bruta_neta - coste),
      cobrado: sumar(validos, (p) => p.cobros.cobrado),
      pendiente: sumar(validos, (p) => p.cobros.pendiente),
      propinas: sumar(validos, (p) => p.cobros.propinas),
      cobrado_por_fecha_de_cobro: sumar(cobrosDelMes, (c) => c.importe),
      pedidos_web_sin_pagar: sinPagar.length,
      total_neto_web_sin_pagar: sumar(sinPagar, (p) => p.importes.total_neto),
      pedidos_sin_documento: sinDocumento.length,
      total_neto_sin_documento: sumar(sinDocumento, (p) => p.importes.total_neto),
      cancelados: cancelados.length,
      importe_cancelados: sumar(cancelados, (p) => p.importes.total),
      devuelto_cancelados: sumar(cancelados, (p) => p.importes.devuelto),
      cobrado_cancelados: sumar(cancelados, (p) => p.cobros.cobrado),
    };
  };

  // Resumen por mes y tienda. Un mes sin pedidos pero con cobros también sale.
  const clave = (mes: string, tienda: string) => `${mes}|${tienda}`;
  const grupos = new Map<string, Fila[]>();
  for (const p of pedidos) {
    const k = clave(p.fecha.slice(0, 7), p.tienda);
    const lista = grupos.get(k);
    if (lista) lista.push(p);
    else grupos.set(k, [p]);
  }
  for (const c of cobrosPorFecha) {
    const k = clave(c.mes, c.tienda);
    if (!grupos.has(k)) grupos.set(k, []);
  }
  const resumen_mensual = [...grupos.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, lista]) => {
      const [mes, tienda] = k.split("|");
      return {
        mes,
        tienda,
        ...fila(
          lista,
          cobrosPorFecha.filter((c) => c.mes === mes && c.tienda === tienda),
        ),
      };
    });

  const descuadres = pedidos.filter((p) => Math.abs(p.importes.descuadre) >= 0.01).length;
  const sinOrigen = pedidos.filter((p) => p.metros_de === "sin_origen").length;
  const avisos = [...(d.avisos ?? [])];
  if (sinOrigen > 0) {
    avisos.push(
      `${sinOrigen} pedido(s) web con metros sin origen (metros_de 'sin_origen'): sus «metros» pueden ser unidades de WooCommerce. Quedan fuera de eur_metro_medido.`,
    );
  }
  if (descuadres > 0) {
    avisos.push(
      `${descuadres} pedido(s) en los que base + IVA no da el total: ver importes.descuadre.`,
    );
  }

  return {
    formato: FORMATO_EXPORT_ANALISIS,
    generado: d.generado.toISOString(),
    alcance: d.alcance,
    leeme: LEEME_ANALISIS,
    avisos,
    empresa: {
      coste_metro_hoy: { ...d.costesMetro, total: costeHoy },
      ajustes: d.ajustes,
    },
    tiendas: d.tiendas.map((t) => t.nombre),
    totales: fila(pedidos, cobrosPorFecha),
    resumen_mensual,
    pedidos,
  };
}

/**
 * El fichero en texto: la cabecera legible, con sangría, y cada pedido en una
 * línea (si no, miles de pedidos con sangría ocupan varias veces más).
 */
export function serializarExportAnalisis(e: ExportAnalisis): string {
  const { pedidos, ...cabecera } = e;
  const cab = JSON.stringify(cabecera, null, 2);
  const cuerpo = pedidos.map((p) => "    " + JSON.stringify(p)).join(",\n");
  return `${cab.slice(0, -2)},\n  "pedidos": [\n${cuerpo}\n  ]\n}\n`;
}
