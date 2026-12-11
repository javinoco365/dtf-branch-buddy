/**
 * El correo diario: cómo ha ido un día, en cifras.
 *
 * Lógica pura: recibe las filas ya leídas y devuelve las cifras. No consulta
 * nada y se prueba sin base de datos. La lectura está en
 * src/lib/correo-diario.server.ts y el texto del correo en
 * src/lib/correo-diario-textos.ts.
 *
 * Qué cuenta cada bloque:
 *
 * - **Entrados**: los pedidos cuyo día (diaDelPedido, el de su ticket) es el
 *   del correo. Los cancelados no suman: se cuentan aparte.
 * - **Sacados**: los pedidos realizados ese día (diaRealizado: el primer paso a
 *   «enviado» o «entregado», o la fecha que corrigió una persona), sean del día
 *   que sean. Un cancelado después de realizarse sigue contando: lo impreso,
 *   impreso está (ver 20261027100000_pedidos_realizado).
 * - **Pendiente**: lo que sigue abierto al leer (pendiente, en producción,
 *   imprimiendo o listo).
 * - **Cobrado**: los cobros con fecha de ese día, con IVA y sin propinas, como
 *   el Resumen de Gerencia.
 * - **Pagado**: las facturas de compra registradas, sin borrar, marcadas como
 *   pagadas con fecha de pago ese día, por su líquido (o el total, sin él). Una
 *   proforma casada con su factura no cuenta: el pago vive en la factura (ver
 *   pagos-proveedores.ts).
 * - **Gastos de caja**: los apuntes de gasto de Caja de ese día. Van aparte y no
 *   se suman a lo pagado: si una compra se pagó en efectivo y además se apuntó
 *   en Caja, saldría dos veces.
 *
 * Los tipos de producto son los que distingue la base: DTF propio (lo que sale
 * de la máquina, `metros_total`), DTF UV (subcontratado, `metros_uv` y
 * `bruta_uv`) y personalización textil (pedidos textil, sin metros). Un pedido
 * mixto cuenta en los dos tipos de impresión; su importe se reparte con
 * `bruta_uv` y el resto es DTF. Sin `bruta_uv` (pedidos de antes de guardarlo),
 * el importe va entero al DTF.
 */

import { desglosePedido } from "./desglose-pedido";
import { diaDelPedido } from "./dia-pedido";
import { redondear } from "./importes";
import { diaRealizado } from "./realizado";

type Numerico = number | string | null | undefined;
/** Los importes que lee desglosePedido: nunca `undefined`. */
type ImporteFila = number | string | null;

const num = (v: Numerico) => Number(v ?? 0) || 0;

/** Los estados de un pedido que sigue en curso. */
export const ESTADOS_ABIERTOS = ["pendiente", "en_produccion", "imprimiendo", "listo"] as const;

/** El negocio de la personalización textil, que no es una tienda. */
export const NEGOCIO_TEXTIL = "textil";

export type TipoProducto = "dtf" | "uv" | "textil";

export const NOMBRE_TIPO: Readonly<Record<TipoProducto, string>> = {
  dtf: "DTF/DTI por metros",
  uv: "DTF UV por metros",
  textil: "Personalización textil",
};

/** Un pedido de tienda con lo justo para el correo. */
export type PedidoTiendaCorreo = {
  id: string;
  tienda_id: string;
  /** `woocommerce` (web) o `manual` (creado en el CRM). */
  origen: string | null;
  estado: string;
  fecha_pedido: string;
  realizado_en: string | null;
  subtotal: ImporteFila;
  iva: ImporteFila;
  envio: ImporteFila;
  total: ImporteFila;
  metros_total: Numerico;
  metros_uv?: Numerico;
  bruta_uv?: Numerico;
};

/** Un pedido textil: solo guarda el día y no tiene metros. */
export type PedidoTextilCorreo = {
  id: string;
  /** 'yyyy-mm-dd'. */
  fecha: string;
  estado: string;
  realizado_en: string | null;
  subtotal: ImporteFila;
  iva: ImporteFila;
  envio: ImporteFila;
  total: ImporteFila;
};

export type CobroCorreo = {
  /** 'yyyy-mm-dd'. */
  fecha: string;
  importe: Numerico;
  metodo: string;
  /** La tienda del pedido, o NEGOCIO_TEXTIL. Nulo si no se sabe. */
  negocio: string | null;
};

export type CompraCorreo = {
  id: string;
  proveedor: string | null;
  categoria: string | null;
  estado: string | null;
  estado_pago: string | null;
  /** 'yyyy-mm-dd'. */
  fecha_pago: string | null;
  borrada_en: string | null;
  tipo_documento: string | null;
  /** La proforma con la que está casada esta factura, si la hay. */
  proforma_id: string | null;
  liquido: Numerico;
  total: ImporteFila;
};

export type GastoCajaCorreo = {
  /** 'yyyy-mm-dd'. */
  fecha: string;
  /** `ingreso` o `gasto`. */
  categoria: string;
  concepto: string;
  importe: Numerico;
};

export type EntradaCorreoDiario = {
  /** El día del correo, 'yyyy-mm-dd', en hora de España. */
  dia: string;
  negocios: readonly { id: string; nombre: string }[];
  /** Los pedidos de tienda leídos (de ese día, realizados ese día y abiertos). */
  pedidos: readonly PedidoTiendaCorreo[];
  pedidosTextil: readonly PedidoTextilCorreo[];
  cobros: readonly CobroCorreo[];
  compras: readonly CompraCorreo[];
  caja: readonly GastoCajaCorreo[];
};

/** Lo de un grupo de pedidos: cuántos, metros y euros. */
export type Cifras = {
  pedidos: number;
  metrosDtf: number;
  metrosUv: number;
  /** Con IVA y envío: lo que paga el cliente. */
  total: number;
  /** Productos sin IVA ni envío. */
  base: number;
};

export type CifrasTipo = {
  tipo: TipoProducto;
  nombre: string;
  pedidos: number;
  metros: number;
  base: number;
  /** € sin IVA por metro. Nulo en el textil o sin metros. */
  precioMetro: number | null;
};
export type CifrasNegocioCorreo = Cifras & { id: string; nombre: string };

export type BloquePedidos = {
  total: Cifras;
  porTipo: CifrasTipo[];
  porNegocio: CifrasNegocioCorreo[];
  /** Solo tiendas: los que entraron por la web y los creados a mano. */
  web: number;
  manual: number;
};

export type Importe = { nombre: string; importe: number; apuntes: number };

export type ResumenCorreoDiario = {
  dia: string;
  entrados: BloquePedidos;
  /** Los pedidos del día que ya están cancelados (no suman en entrados). */
  cancelados: number;
  sacados: BloquePedidos;
  /** Lo que sigue en curso al leer. */
  pendiente: { pedidos: number; metros: number };
  cobrado: { total: number; porMetodo: Importe[]; porNegocio: Importe[] };
  pagado: { total: number; porCategoria: Importe[]; porProveedor: Importe[] };
  caja: { gastos: number; ingresos: number; detalle: Importe[] };
  /** Si el día no tiene ni un movimiento. */
  vacio: boolean;
};

const ceros = (): Cifras => ({ pedidos: 0, metrosDtf: 0, metrosUv: 0, total: 0, base: 0 });

function sumar(c: Cifras, o: Omit<Cifras, "pedidos">): void {
  c.pedidos += 1;
  c.metrosDtf += o.metrosDtf;
  c.metrosUv += o.metrosUv;
  c.total += o.total;
  c.base += o.base;
}

function redondearCifras<T extends Cifras>(c: T): T {
  return {
    ...c,
    metrosDtf: redondear(c.metrosDtf),
    metrosUv: redondear(c.metrosUv),
    total: redondear(c.total),
    base: redondear(c.base),
  };
}

type Linea = {
  negocio: string;
  canal: "web" | "manual" | null;
  cifras: Omit<Cifras, "pedidos">;
  /** Base de cada tipo que lleva el pedido. */
  tipos: Partial<Record<TipoProducto, { metros: number; base: number }>>;
};

function lineaTienda(p: PedidoTiendaCorreo): Linea {
  const d = desglosePedido(p);
  const metrosDtf = num(p.metros_total);
  const metrosUv = num(p.metros_uv);
  const baseUv = Math.min(num(p.bruta_uv), d.productos);
  const tipos: Linea["tipos"] = {};
  const baseDtf = d.productos - baseUv;
  if (metrosDtf > 0 || baseDtf > 0.005 || (metrosUv === 0 && baseUv === 0)) {
    tipos.dtf = { metros: metrosDtf, base: baseDtf };
  }
  if (metrosUv > 0 || baseUv > 0) tipos.uv = { metros: metrosUv, base: baseUv };
  return {
    negocio: p.tienda_id,
    canal: p.origen === "woocommerce" ? "web" : "manual",
    cifras: { metrosDtf, metrosUv, total: d.total, base: d.productos },
    tipos,
  };
}

function lineaTextil(p: PedidoTextilCorreo): Linea {
  const d = desglosePedido(p);
  return {
    negocio: NEGOCIO_TEXTIL,
    canal: null,
    cifras: { metrosDtf: 0, metrosUv: 0, total: d.total, base: d.productos },
    tipos: { textil: { metros: 0, base: d.productos } },
  };
}

function bloque(lineas: readonly Linea[], nombres: ReadonlyMap<string, string>): BloquePedidos {
  const total = ceros();
  const porNegocio = new Map<string, Cifras>();
  const porTipo = new Map<TipoProducto, { pedidos: number; metros: number; base: number }>();
  let web = 0;
  let manual = 0;
  for (const l of lineas) {
    sumar(total, l.cifras);
    let n = porNegocio.get(l.negocio);
    if (!n) porNegocio.set(l.negocio, (n = ceros()));
    sumar(n, l.cifras);
    if (l.canal === "web") web += 1;
    if (l.canal === "manual") manual += 1;
    for (const [tipo, v] of Object.entries(l.tipos) as [
      TipoProducto,
      { metros: number; base: number },
    ][]) {
      let t = porTipo.get(tipo);
      if (!t) porTipo.set(tipo, (t = { pedidos: 0, metros: 0, base: 0 }));
      t.pedidos += 1;
      t.metros += v.metros;
      t.base += v.base;
    }
  }
  const orden: TipoProducto[] = ["dtf", "uv", "textil"];
  return {
    total: redondearCifras(total),
    porTipo: orden
      .filter((t) => porTipo.has(t))
      .map((t) => {
        const v = porTipo.get(t)!;
        return {
          tipo: t,
          nombre: NOMBRE_TIPO[t],
          pedidos: v.pedidos,
          metros: redondear(v.metros),
          base: redondear(v.base),
          precioMetro: t !== "textil" && v.metros > 0 ? redondear(v.base / v.metros) : null,
        };
      }),
    porNegocio: [...porNegocio.entries()]
      .map(([id, c]) => redondearCifras({ ...c, id, nombre: nombreNegocio(id, nombres) }))
      .sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, "es")),
    web,
    manual,
  };
}

function nombreNegocio(id: string | null, nombres: ReadonlyMap<string, string>): string {
  if (id === NEGOCIO_TEXTIL) return NOMBRE_TIPO.textil;
  if (!id) return "Sin tienda";
  return nombres.get(id) ?? "Tienda sin nombre";
}

/** Suma importes por una clave y los ordena de mayor a menor. */
function agrupar<T>(
  filas: readonly T[],
  clave: (f: T) => string,
  importe: (f: T) => number,
): Importe[] {
  const m = new Map<string, Importe>();
  for (const f of filas) {
    const k = clave(f);
    let g = m.get(k);
    if (!g) m.set(k, (g = { nombre: k, importe: 0, apuntes: 0 }));
    g.importe += importe(f);
    g.apuntes += 1;
  }
  return [...m.values()]
    .map((g) => ({ ...g, importe: redondear(g.importe) }))
    .sort((a, b) => b.importe - a.importe || a.nombre.localeCompare(b.nombre, "es"));
}

const NOMBRE_METODO: Readonly<Record<string, string>> = {
  web: "Pago en la web",
  tarjeta: "Tarjeta",
  transferencia: "Transferencia",
  efectivo: "Efectivo",
  sin_especificar: "Sin especificar",
};

export const nombreMetodo = (m: string) => NOMBRE_METODO[m] ?? m;

/** Las categorías de compra como se leen (ver 20261013100000_compras_generales). */
const NOMBRE_CATEGORIA: Readonly<Record<string, string>> = {
  textil: "Textil",
  consumibles: "Consumibles",
  envios: "Envíos",
  maquinaria: "Maquinaria",
  informatica: "Informática",
  publicidad: "Publicidad",
  material: "Material",
  reparaciones: "Reparaciones",
  suministros: "Suministros",
  servicios: "Servicios",
  otros: "Otros",
};

export const nombreCategoria = (c: string | null) =>
  NOMBRE_CATEGORIA[c ?? "otros"] ?? (c ? c[0]!.toUpperCase() + c.slice(1) : "Otros");

/** Las compras que cuentan como pagadas ese día (ver la cabecera). */
export function comprasPagadasEnDia(compras: readonly CompraCorreo[], dia: string): CompraCorreo[] {
  const casadas = new Set<string>();
  for (const c of compras) if (c.proforma_id) casadas.add(c.proforma_id);
  return compras.filter(
    (c) =>
      !c.borrada_en &&
      (c.estado == null || c.estado === "registrada") &&
      c.estado_pago === "pagada" &&
      (c.fecha_pago ?? "").slice(0, 10) === dia &&
      !(c.tipo_documento === "proforma" && casadas.has(c.id)),
  );
}

const importeCompra = (c: CompraCorreo) => num(c.liquido ?? c.total) || num(c.total);

export function resumenCorreoDiario(e: EntradaCorreoDiario): ResumenCorreoDiario {
  const { dia } = e;
  const nombres = new Map(e.negocios.map((n) => [n.id, n.nombre]));

  // Sin repetir: la lectura junta tres consultas que pueden traer el mismo pedido.
  const tienda = [...new Map(e.pedidos.map((p) => [p.id, p])).values()];
  const textil = [...new Map(e.pedidosTextil.map((p) => [p.id, p])).values()];

  const delDiaTienda = tienda.filter((p) => diaDelPedido(p) === dia);
  const delDiaTextil = textil.filter((p) => p.fecha.slice(0, 10) === dia);
  const vivo = (estado: string) => estado !== "cancelado";

  const entrados = bloque(
    [
      ...delDiaTienda.filter((p) => vivo(p.estado)).map(lineaTienda),
      ...delDiaTextil.filter((p) => vivo(p.estado)).map(lineaTextil),
    ],
    nombres,
  );
  const cancelados =
    delDiaTienda.filter((p) => !vivo(p.estado)).length +
    delDiaTextil.filter((p) => !vivo(p.estado)).length;

  const sacados = bloque(
    [
      ...tienda.filter((p) => diaRealizado(p.realizado_en) === dia).map(lineaTienda),
      ...textil.filter((p) => diaRealizado(p.realizado_en) === dia).map(lineaTextil),
    ],
    nombres,
  );

  const abiertos = (estado: string) => (ESTADOS_ABIERTOS as readonly string[]).includes(estado);
  const enCurso = [
    ...tienda.filter((p) => abiertos(p.estado)),
    ...textil.filter((p) => abiertos(p.estado)),
  ];
  const pendiente = {
    pedidos: enCurso.length,
    metros: redondear(
      tienda
        .filter((p) => abiertos(p.estado))
        .reduce((s, p) => s + num(p.metros_total) + num(p.metros_uv), 0),
    ),
  };

  const cobrosDia = e.cobros.filter((c) => c.fecha.slice(0, 10) === dia);
  const cobrado = {
    total: redondear(cobrosDia.reduce((s, c) => s + num(c.importe), 0)),
    porMetodo: agrupar(
      cobrosDia,
      (c) => nombreMetodo(c.metodo),
      (c) => num(c.importe),
    ),
    porNegocio: agrupar(
      cobrosDia,
      (c) => nombreNegocio(c.negocio, nombres),
      (c) => num(c.importe),
    ),
  };

  const pagadas = comprasPagadasEnDia(e.compras, dia);
  const pagado = {
    total: redondear(pagadas.reduce((s, c) => s + importeCompra(c), 0)),
    porCategoria: agrupar(pagadas, (c) => nombreCategoria(c.categoria), importeCompra),
    porProveedor: agrupar(
      pagadas,
      (c) => (c.proveedor ?? "").trim() || "Sin proveedor",
      importeCompra,
    ),
  };

  const cajaDia = e.caja.filter((m) => m.fecha.slice(0, 10) === dia);
  const gastosCaja = cajaDia.filter((m) => m.categoria === "gasto");
  const caja = {
    gastos: redondear(gastosCaja.reduce((s, m) => s + num(m.importe), 0)),
    ingresos: redondear(
      cajaDia.filter((m) => m.categoria === "ingreso").reduce((s, m) => s + num(m.importe), 0),
    ),
    detalle: agrupar(
      gastosCaja,
      (m) => m.concepto.trim() || "Sin concepto",
      (m) => num(m.importe),
    ),
  };

  return {
    dia,
    entrados,
    cancelados,
    sacados,
    pendiente,
    cobrado,
    pagado,
    caja,
    vacio:
      entrados.total.pedidos === 0 &&
      sacados.total.pedidos === 0 &&
      cancelados === 0 &&
      cobrosDia.length === 0 &&
      pagadas.length === 0 &&
      cajaDia.length === 0,
  };
}

/**
 * La variación de una cifra frente a la de otro día, en tanto por ciento (+25
 * es un 25 % más). Nula si el otro día fue 0: no hay porcentaje que dar.
 */
export function variacion(actual: number, anterior: number): number | null {
  if (!anterior) return null;
  return redondear(((actual - anterior) / Math.abs(anterior)) * 100, 1);
}

/**
 * Si la cabecera `Authorization` trae el secreto: `Bearer <secreto>`. Sin
 * secreto configurado no vale nada (la ruta queda cerrada). Compara entero,
 * carácter a carácter, para no dar pistas por el tiempo de respuesta.
 */
export function autorizacionValida(
  cabecera: string | null | undefined,
  secreto: string | null | undefined,
): boolean {
  if (!secreto || secreto.length < 16) return false;
  const esperado = `Bearer ${secreto}`;
  const dado = cabecera ?? "";
  let distinto = dado.length ^ esperado.length;
  for (let i = 0; i < esperado.length; i++) {
    distinto |= esperado.charCodeAt(i) ^ (dado.charCodeAt(i) || 0);
  }
  return distinto === 0;
}

const DIA = /^\d{4}-\d{2}-\d{2}$/;

/** El día pedido en la llamada ('yyyy-mm-dd'), o `hoy` si no viene. Nulo si no es un día. */
export function diaDeLaLlamada(valor: string | null | undefined, hoy: string): string | null {
  if (!valor) return hoy;
  if (!DIA.test(valor) || Number.isNaN(Date.parse(`${valor}T12:00:00Z`))) return null;
  return valor;
}

/**
 * Lo que un gerente tiene que leer primero, en orden: cómo ha ido la venta
 * frente a la semana pasada, si producción va al día, cuánto dinero ha
 * entrado y salido, de dónde viene la venta y lo que pide atención. El texto
 * lo pone correo-diario-textos.ts; aquí solo se decide qué decir.
 */
export type PuntoClave =
  | {
      tipo: "venta";
      pedidos: number;
      metros: number;
      total: number;
      /** % frente al mismo día de la semana anterior; nulo sin comparación. */
      variacion: number | null;
    }
  | {
      tipo: "produccion";
      sacados: number;
      metrosSacados: number;
      /** Metros entrados − metros sacados: >0 la cola crece, <0 baja. */
      saldoMetros: number;
      pendientePedidos: number;
      pendienteMetros: number;
    }
  | { tipo: "dinero"; cobrado: number; pagado: number; neto: number; gastosCaja: number }
  | { tipo: "origen"; nombre: string; porcentaje: number; negocios: number }
  | { tipo: "cancelados"; pedidos: number }
  | { tipo: "sin_cobros"; pedidos: number };

export function puntosClave(r: ResumenCorreoDiario, anterior?: ResumenCorreoDiario): PuntoClave[] {
  const e = r.entrados.total;
  const s = r.sacados.total;
  const metrosE = redondear(e.metrosDtf + e.metrosUv);
  const metrosS = redondear(s.metrosDtf + s.metrosUv);
  const puntos: PuntoClave[] = [
    {
      tipo: "venta",
      pedidos: e.pedidos,
      metros: metrosE,
      total: e.total,
      variacion: anterior ? variacion(e.total, anterior.entrados.total.total) : null,
    },
    {
      tipo: "produccion",
      sacados: s.pedidos,
      metrosSacados: metrosS,
      saldoMetros: redondear(metrosE - metrosS),
      pendientePedidos: r.pendiente.pedidos,
      pendienteMetros: r.pendiente.metros,
    },
    {
      tipo: "dinero",
      cobrado: r.cobrado.total,
      pagado: r.pagado.total,
      neto: redondear(r.cobrado.total - r.pagado.total),
      gastosCaja: r.caja.gastos,
    },
  ];
  const principal = r.entrados.porNegocio[0];
  if (principal && e.total > 0 && r.entrados.porNegocio.length > 1) {
    puntos.push({
      tipo: "origen",
      nombre: principal.nombre,
      porcentaje: redondear((principal.total / e.total) * 100, 0),
      negocios: r.entrados.porNegocio.length,
    });
  }
  if (r.cancelados > 0) puntos.push({ tipo: "cancelados", pedidos: r.cancelados });
  if (e.pedidos > 0 && r.cobrado.total === 0)
    puntos.push({ tipo: "sin_cobros", pedidos: e.pedidos });
  return puntos;
}

/** Dos cifras de gerente que salen de las demás. */
export type Indicadores = {
  /** Lo que deja de media cada pedido entrado, con IVA. Nulo sin pedidos. */
  ticketMedio: number | null;
  /** € sin IVA por metro de DTF/DTI entrado: si baja de la tarifa, hay descuentos. Nulo sin metros. */
  precioMetroDtf: number | null;
};

export function indicadores(r: ResumenCorreoDiario): Indicadores {
  const e = r.entrados.total;
  const dtf = r.entrados.porTipo.find((t) => t.tipo === "dtf");
  return {
    ticketMedio: e.pedidos > 0 ? redondear(e.total / e.pedidos) : null,
    precioMetroDtf: dtf?.precioMetro ?? null,
  };
}
