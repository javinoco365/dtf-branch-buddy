import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { exigeEscribir } from "./permisos-middleware";
import { puede } from "@/dominio/permisos";
import { leerCredencialesWoo, autorizacionWoo } from "./woo-credenciales";
import { faltaLaColumna, faltaLaFuncion, faltaLaTabla, llamarRpcConError, tabla } from "./rpc";
import { esAdminActivo, esMiembroTienda, exigirMiembroTienda } from "./acceso";
import { leerTodas } from "./paginar";
import { numero } from "./format";
import { importesPedidoWoo, numeroPedidoWoo } from "@/dominio/pedido-woo";
import {
  lineaPedidoWoo,
  medirLineaWoo,
  importesUvWoo,
  metrosPedidoWooPorLinea,
  opcionesDeLineaWoo,
  type LineaWoo,
  type MetaWoo,
  type ProductoDelCatalogo,
} from "@/dominio/metros-woo";
import { lineaDeProductoWoo } from "@/dominio/linea-producto";
import { describirMetaWoo } from "@/dominio/diagnostico-lineas-woo";
import { AJUSTES_POR_DEFECTO } from "@/dominio/gerencia";
import {
  clientesInvitadosNuevos,
  nifPedidoWoo,
  pidioFacturaWoo,
  pidioRecargoWoo,
  recargoPedidoWoo,
  metodoEnvioWoo,
  type EnvioPedidoWoo,
  nifsDeClientes,
  estadoPagoPorDevolucion,
  fechaMasAntigua,
  filasDevolucionWoo,
  type FilaDevolucionWoo,
  type ImpuestoPedidoWoo,
  type ReembolsoDetalleWoo,
  pedidosDesaparecidos,
  totalReembolsado,
} from "@/dominio/sync-woo";
import {
  ARRENDAMIENTO_WOO_SEGUNDOS,
  PAGINA_MAXIMA_WOO,
  POR_PAGINA_WOO,
  avanzarCursor,
  columnasEstadoWoo,
  continuacionPendiente,
  cursorDesdeUltimoPedido,
  estadoDeFilaWoo,
  fechaGmtWoo,
  filtroDeFechaIgnorado,
  otraPaginaDePedidos,
  otraPaginaEnEstaTanda,
  parametrosPaginaWoo,
  parametrosPasadaClientes,
  parametrosUltimosWoo,
  quedanTrasPagina,
  reanudableTrasTanda,
  siguientePasadaClientes,
  sinGuardarTodavia,
  totalDeCabecera,
  type CambioEstadoWoo,
  type ContinuacionWoo,
  type CursorWoo,
  type EstadoGuardadoWoo,
  type PasadaClientesWoo,
} from "@/dominio/cursor-woo";

/**
 * La empresa de una tienda. Los clientes son de la empresa, y con la clave de
 * servicio —que ve todas— hay que acotar a mano lo que la RLS acotaría sola.
 */
async function empresaDeTienda(supabaseAdmin: unknown, tiendaId: string): Promise<string> {
  const { data } = await tabla(supabaseAdmin, "tiendas")
    .select("empresa_id")
    .eq("id", tiendaId)
    .maybeSingle();
  if (!data?.empresa_id) throw new Error("La tienda no tiene empresa asignada");
  return data.empresa_id as string;
}

/**
 * El precio por metro (sin IVA) de Ajustes de Gerencia. Sin la tabla o sin la
 * columna, el de por defecto: no se para una sincronización por esto.
 */
async function precioMetroDeEmpresa(supabaseAdmin: unknown, empresaId: string): Promise<number> {
  const { data, error } = await tabla(supabaseAdmin, "gerencia_ajustes")
    .select("precio_metro")
    .eq("empresa_id", empresaId)
    .maybeSingle();
  const precio = !error && data?.precio_metro != null ? Number(data.precio_metro) : NaN;
  return precio > 0 ? precio : AJUSTES_POR_DEFECTO.precio_metro;
}

/**
 * Convierte un bloque de dirección de WooCommerce al que guarda el pedido.
 *
 * Devuelve `null` cuando el bloque viene vacío, que es lo que hace Woo con
 * `shipping` cuando el envío coincide con la facturación. Un objeto lleno de
 * cadenas vacías no es una dirección y la pantalla lo pintaría como si lo
 * fuera.
 */
function direccionWoo(b: any): Record<string, string> | null {
  if (!b) return null;
  const calle = [b.address_1, b.address_2].filter(Boolean).join(" ").trim();
  const nombre = [b.first_name, b.last_name].filter(Boolean).join(" ").trim();
  const d = {
    nombre,
    empresa: (b.company ?? "").trim(),
    direccion: calle,
    codigo_postal: (b.postcode ?? "").trim(),
    ciudad: (b.city ?? "").trim(),
    provincia: (b.state ?? "").trim(),
    pais: (b.country ?? "").trim(),
    telefono: (b.phone ?? "").trim(),
    email: (b.email ?? "").trim(),
  };
  return Object.values(d).some(Boolean) ? d : null;
}

/**
 * Todas las páginas de un listado de WooCommerce, no solo la primera.
 *
 * Lo usa `sincronizarClientesWoo` para mirar TODOS los clientes y pedidos de
 * la tienda, una vez, a demanda. `sincronizarWoo` no lo usa: recorre por
 * tandas desde la última sincronización (ver src/dominio/cursor-woo.ts).
 *
 * `maxPaginas` corta un bucle que por lo que sea no acabara nunca: con
 * `per_page=100` son 500 páginas → 50.000 filas, muy por encima de lo que va
 * a tener esta tienda.
 */
async function fetchTodasLasPaginasWoo(
  url: string,
  headers: HeadersInit,
  maxPaginas = 500,
): Promise<any[]> {
  const items: any[] = [];
  const sep = url.includes("?") ? "&" : "?";
  for (let page = 1; page <= maxPaginas; page++) {
    const r = await fetch(`${url}${sep}per_page=100&page=${page}`, { headers });
    if (!r.ok) {
      if (page === 1) throw new Error(`WooCommerce respondió ${r.status}: ${await r.text()}`);
      break;
    }
    const pagina = (await r.json()) as any[];
    items.push(...pagina);
    if (pagina.length < 100) break;
  }
  return items;
}

/** La URL de un listado de la API de WooCommerce, con sus parámetros. */
function urlWoo(base: string, ruta: string, parametros: Record<string, string>): string {
  return `${base}/wp-json/wc/v3/${ruta}?${new URLSearchParams(parametros).toString()}`;
}

/**
 * Una página de un listado de WooCommerce y el total de la consulta
 * (`X-WP-Total`). Si WooCommerce responde con un error, se lanza diciendo qué
 * se estaba pidiendo: callarlo dejaría la sincronización a medias sin avisar.
 */
async function paginaWoo(
  url: string,
  headers: HeadersInit,
  que: string,
): Promise<{ items: any[]; total: number | null }> {
  const r = await fetch(url, { headers });
  if (!r.ok) {
    const texto = (await r.text()).slice(0, 300);
    throw new Error(`WooCommerce respondió ${r.status} al pedir ${que}: ${texto}`);
  }
  const items = (await r.json()) as unknown;
  if (!Array.isArray(items)) {
    throw new Error(`WooCommerce no ha devuelto una lista al pedir ${que}`);
  }
  return { items, total: totalDeCabecera(r.headers.get("X-WP-Total")) };
}

const VERSION_WOO_ANTIGUA =
  "WooCommerce no ha filtrado por fecha de modificación: hace falta WooCommerce 5.8 o " +
  "posterior.";

const SINCRONIZACION_EN_MARCHA =
  "Ya hay una sincronización en marcha para esta tienda. Espera a que termine (como mucho " +
  "un par de minutos) y vuelve a intentarlo.";

/**
 * Qué migraciones de la sincronización hay aplicadas:
 * - `sin_tabla`: ni 20261024100000 ni 20261024110000. No hay dónde guardar
 *   por dónde va: se hace lo de antes (los 100 últimos).
 * - `sin_bloqueo`: hay cursor (fechas), pero ni turno por tienda ni página ni
 *   pasada de clientes guardadas.
 * - `completo`: todo.
 */
type EsquemaSync = "sin_tabla" | "sin_bloqueo" | "completo";

/** Lo que la sincronización necesita de la tienda en cada paso. */
type ContextoSync = {
  /** El cliente de servicio, con el usuario puesto (adminComoUsuario). */
  sb: unknown;
  tiendaId: string;
  empresaId: string;
  precioMetro: number;
  base: string;
  headers: Record<string, string>;
  /**
   * Correo (en minúsculas) → id de cliente de la empresa. Se lee una vez por
   * llamada, la primera vez que un pedido de invitado lo necesita.
   */
  clientePorEmail: Map<string, string> | null;
  /**
   * Producto de WooCommerce → su línea (DTF o UV) y su precio, del catálogo
   * de la tienda. Se lee una vez por llamada, con la primera página de
   * pedidos.
   */
  catalogo: Map<number, ProductoDelCatalogo> | null;
  avisos: string[];
  esquema: EsquemaSync;
  /** El turno de esta llamada (woo_sincronizacion.bloqueo_id); `null` sin turno. */
  bloqueo: string | null;
  /** Lo último escrito en woo_sincronizacion, para no reescribir lo mismo. */
  escrito: Record<string, string | number | null>;
  /**
   * Si quien sincroniza puede borrar (admin). Un editor sincroniza, pero los
   * pedidos que ya no están en WooCommerce no los quita: lo dice en avisos.
   */
  puedeBorrar: boolean;
};

/** La sincronización perdió su turno: se para del todo, nada de seguir con otra parte. */
class TurnoPerdido extends Error {}

/**
 * Pide el turno de la tienda: una sincronización cada vez. Dos a la vez
 * procesaban la misma página en paralelo y, al borrar y volver a escribir las
 * líneas de los pedidos, podían dejarlas duplicadas.
 *
 * Es un arrendamiento con caducidad (woo_sincronizacion_tomar, migración
 * 20261024110000): si la función muere sin soltarlo, caduca solo. Sin esa
 * migración no hay turno y se dice qué falta.
 */
async function tomarTurno(sb: unknown, tiendaId: string): Promise<string | null> {
  const { data, error } = await llamarRpcConError<string>(sb, "woo_sincronizacion_tomar", {
    _tienda_id: tiendaId,
    _segundos: ARRENDAMIENTO_WOO_SEGUNDOS,
  });
  if (faltaLaFuncion(error)) return null;
  if (error) {
    throw new Error(`No se pudo comprobar si hay otra sincronización en marcha: ${error.message}`);
  }
  if (!data) throw new Error(SINCRONIZACION_EN_MARCHA);
  return data;
}

/**
 * Alarga el turno antes de guardar una página. Si ya no es nuestro (ha
 * caducado y otra sincronización lo ha cogido), se para sin guardar: seguir
 * sería justo lo que el turno evita.
 */
async function renovarTurno(ctx: ContextoSync): Promise<void> {
  if (!ctx.bloqueo) return;
  const { data, error } = await llamarRpcConError<boolean>(ctx.sb, "woo_sincronizacion_renovar", {
    _tienda_id: ctx.tiendaId,
    _bloqueo_id: ctx.bloqueo,
    _segundos: ARRENDAMIENTO_WOO_SEGUNDOS,
  });
  if (error)
    throw new TurnoPerdido(`No se pudo renovar el turno de la sincronización: ${error.message}`);
  if (data !== true) {
    throw new TurnoPerdido(
      "La sincronización ha tardado tanto que ha empezado otra: esta se ha parado sin guardar " +
        "la última página. Lo guardado antes se queda.",
    );
  }
}

/** Suelta el turno al terminar. Si falla, caduca solo en unos minutos. */
async function soltarTurno(ctx: ContextoSync): Promise<void> {
  if (!ctx.bloqueo) return;
  const { error } = await llamarRpcConError<boolean>(ctx.sb, "woo_sincronizacion_soltar", {
    _tienda_id: ctx.tiendaId,
    _bloqueo_id: ctx.bloqueo,
  });
  if (error) console.error("No se pudo soltar el turno de la sincronización", error.message);
}

/**
 * Lo guardado en woo_sincronizacion, o `null` si la tabla no existe (migración
 * 20261024100000 sin aplicar). `select("*")`: sin la migración 20261024110000
 * faltan columnas, y pedirlas por nombre daría error.
 */
async function leerEstadoGuardado(ctx: ContextoSync): Promise<EstadoGuardadoWoo | null> {
  const { data, error } = await tabla(ctx.sb, "woo_sincronizacion")
    .select("*")
    .eq("tienda_id", ctx.tiendaId)
    .maybeSingle();
  if (faltaLaTabla(error)) return null;
  if (error) throw new Error(`No se pudo leer por dónde iba la sincronización: ${error.message}`);
  return estadoDeFilaWoo(data as Record<string, unknown> | null);
}

/**
 * Deja guardado por dónde va cada parte. Si no se puede, no se para nada: la
 * siguiente sincronización empezará algo antes y lo repetido se guarda igual.
 *
 * Salvo `alEmpezar`: lo primero que se guarda, desde dónde empiezan los
 * pedidos y los clientes, antes de traer nada. Sin eso la siguiente lo
 * calcularía otra vez desde lo que haya aquí, ya con los 100 últimos dentro, y
 * se saltaría lo de entre medias. Si no se puede guardar, se para antes de
 * traer nada.
 */
async function guardarEstado(
  ctx: ContextoSync,
  cambio: CambioEstadoWoo,
  alEmpezar = false,
): Promise<void> {
  if (ctx.esquema === "sin_tabla") return;
  const columnas = columnasEstadoWoo(cambio, ctx.esquema === "completo");
  const nuevas = Object.entries(columnas).filter(([k, v]) => ctx.escrito[k] !== v);
  if (!nuevas.length) return;
  const { error } = await tabla(ctx.sb, "woo_sincronizacion").upsert(
    { tienda_id: ctx.tiendaId, empresa_id: ctx.empresaId, ...Object.fromEntries(nuevas) },
    { onConflict: "tienda_id" },
  );
  if (error && alEmpezar) {
    throw new Error(
      `No se pudo guardar desde dónde empieza la sincronización (${error.message}). No se ha ` +
        "traído nada, para no saltarse pedidos ni clientes.",
    );
  }
  if (error) {
    ctx.avisos.push(
      `No se pudo guardar por dónde va la sincronización (${error.message}). ` +
        "La próxima empezará algo antes; no se pierde nada.",
    );
    return;
  }
  for (const [k, v] of nuevas) ctx.escrito[k] = v;
}

/**
 * Desde dónde pedir los pedidos sin cursor guardado: un día antes del pedido
 * de WooCommerce más reciente que ya está aquí (ver cursorDesdeUltimoPedido).
 */
async function cursorDesdeLosPedidos(ctx: ContextoSync): Promise<string | null> {
  const { data, error } = await tabla(ctx.sb, "pedidos")
    .select("fecha_pedido")
    .eq("tienda_id", ctx.tiendaId)
    .not("woo_order_id", "is", null)
    .order("fecha_pedido", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`No se pudo leer el último pedido de la tienda: ${error.message}`);
  return cursorDesdeUltimoPedido(data?.fecha_pedido ?? null, new Date());
}

/**
 * El id de WooCommerce más alto de los clientes de esta tienda que ya están
 * aquí; `null` si no hay ninguno.
 */
async function ultimoClienteWoo(ctx: ContextoSync): Promise<number | null> {
  const { data, error } = await tabla(ctx.sb, "clientes")
    .select("woo_customer_id")
    .eq("tienda_id", ctx.tiendaId)
    .not("woo_customer_id", "is", null)
    .order("woo_customer_id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`No se pudo leer el último cliente de la tienda: ${error.message}`);
  return data?.woo_customer_id != null ? Number(data.woo_customer_id) : null;
}

/** La ficha de un cliente con cuenta en WooCommerce, como la guarda la sincronización. */
function filaClienteRegistrado(c: any, tiendaId: string) {
  return {
    tienda_id: tiendaId,
    woo_customer_id: c.id,
    nombre: `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.username || c.email,
    email: c.email || null,
    telefono: c.billing?.phone || null,
    empresa: c.billing?.company || null,
    direccion: [c.billing?.address_1, c.billing?.address_2].filter(Boolean).join(" ") || null,
    codigo_postal: c.billing?.postcode || null,
    ciudad: c.billing?.city || null,
    provincia: c.billing?.state || null,
    pais: c.billing?.country || "ES",
  };
}

/** Lo que hace falta de un cliente de WooCommerce (`_fields`). */
const CAMPOS_CLIENTE_WOO = "id,first_name,last_name,username,email,billing";

/** Lo que hace falta de un producto de WooCommerce (`_fields`). */
const CAMPOS_PRODUCTO_WOO =
  "id,sku,name,short_description,price,status,date_modified_gmt,date_created_gmt,categories";

/** Guarda una página de productos, en una sola escritura. */
async function guardarProductosWoo(ctx: ContextoSync, items: any[]): Promise<number> {
  if (!items.length) return 0;
  const filas = items.map((p) => ({
    tienda_id: ctx.tiendaId,
    woo_product_id: p.id,
    sku: p.sku || null,
    nombre: p.name,
    descripcion: p.short_description || null,
    precio_unitario: Number(p.price || 0),
    unidad: "m",
    iva_rate: 21,
    activo: p.status === "publish",
    // DTF o DTF UV, por su categoría de WooCommerce (ver linea-producto.ts).
    linea: lineaDeProductoWoo(p),
  }));
  const guardar = (f: Record<string, unknown>[]) =>
    tabla(ctx.sb, "productos").upsert(f, { onConflict: "tienda_id,woo_product_id" });
  let { error } = await guardar(filas);
  // Sin la migración 20261110100000 la columna no existe: sin la línea.
  if (faltaLaColumna(error)) {
    ({ error } = await guardar(
      filas.map((fila) => {
        const sinLinea: Record<string, unknown> = { ...fila };
        delete sinLinea.linea;
        return sinLinea;
      }),
    ));
  }
  if (error) throw new Error(`No se pudieron guardar los productos: ${error.message}`);
  return filas.length;
}

/**
 * Una página de productos modificados desde el cursor. Devuelve cuántos ha
 * guardado y por dónde seguir (`null` si ya no quedan).
 */
async function paginaDeProductos(
  ctx: ContextoSync,
  cursor: CursorWoo,
): Promise<{ guardados: number; siguiente: CursorWoo | null }> {
  const { items } = await paginaWoo(
    urlWoo(ctx.base, "products", { ...parametrosPaginaWoo(cursor), _fields: CAMPOS_PRODUCTO_WOO }),
    ctx.headers,
    "los productos",
  );
  if (filtroDeFechaIgnorado(cursor, items)) {
    ctx.avisos.push(`Productos sin sincronizar: ${VERSION_WOO_ANTIGUA}`);
    return { guardados: 0, siguiente: null };
  }
  await renovarTurno(ctx);
  const guardados = await guardarProductosWoo(ctx, items);
  const avance = avanzarCursor(cursor, items);
  if (!avance.fin && avance.siguiente.pagina > PAGINA_MAXIMA_WOO) {
    ctx.avisos.push(
      "WooCommerce tiene miles de productos modificados en el mismo segundo. La " +
        "sincronización de productos se ha parado ahí; avisa para revisarlo.",
    );
    return { guardados, siguiente: null };
  }
  await guardarEstado(ctx, { productos: avance.siguiente });
  return { guardados, siguiente: avance.fin ? null : avance.siguiente };
}

/**
 * Sin dónde guardar el cursor de productos: los 100 modificados más
 * recientemente. Antes se recorría el catálogo entero cada vez desde el
 * principio y, con más de 2.000 productos, los más recientes no llegaban.
 */
async function productosRecientes(ctx: ContextoSync): Promise<number> {
  const { items } = await paginaWoo(
    urlWoo(ctx.base, "products", {
      ...parametrosUltimosWoo("modified"),
      _fields: CAMPOS_PRODUCTO_WOO,
    }),
    ctx.headers,
    "los productos",
  );
  await renovarTurno(ctx);
  return guardarProductosWoo(ctx, items);
}

/**
 * Una petición de la pasada por los clientes que se han dado de alta en
 * WooCommerce desde la última vez (ver PasadaClientesWoo: la primera es la
 * página 1 por id; las siguientes, los 100 ids que siguen por debajo).
 *
 * Solo da de alta a los que no están aquí (`ignoreDuplicates`: ON CONFLICT
 * DO NOTHING). Una ficha que ya existe no se toca: puede haber entrado por su
 * pedido y haberse corregido aquí después (un teléfono, un nombre), y esta
 * pasada no es quién para pisarlo. Refrescar las fichas con lo de WooCommerce
 * es cosa de «Sincronizar clientes», como hasta ahora.
 */
async function paginaDeClientes(
  ctx: ContextoSync,
  pasada: PasadaClientesWoo,
): Promise<{ altas: number; siguiente: PasadaClientesWoo | null }> {
  const parametros = parametrosPasadaClientes(pasada);
  const items = parametros
    ? (
        await paginaWoo(
          urlWoo(ctx.base, "customers", { ...parametros, _fields: CAMPOS_CLIENTE_WOO }),
          ctx.headers,
          "los clientes",
        )
      ).items
    : [];
  await renovarTurno(ctx);
  const { nuevos, siguiente, estado, aviso } = siguientePasadaClientes(pasada, items);
  let altas = 0;
  if (nuevos.length) {
    const { data, error } = await tabla(ctx.sb, "clientes")
      .upsert(
        nuevos.map((c) => filaClienteRegistrado(c, ctx.tiendaId)),
        { onConflict: "tienda_id,woo_customer_id", ignoreDuplicates: true },
      )
      .select("id");
    if (error) throw new Error(`No se pudieron dar de alta los clientes: ${error.message}`);
    altas = data?.length ?? 0;
  }
  if (aviso === "limite") {
    ctx.avisos.push(
      `Hay más de ${numero(PAGINA_MAXIMA_WOO * POR_PAGINA_WOO, 0)} cuentas nuevas en ` +
        "WooCommerce desde la última vez: han llegado los clientes más recientes. Para traer " +
        "el resto, «Sincronizar clientes» en los ajustes de la tienda.",
    );
  } else if (aviso === "sin_filtro") {
    ctx.avisos.push(
      "WooCommerce no ha filtrado los clientes por id y la pasada de clientes nuevos se ha " +
        "parado. Para traer los que falten, «Sincronizar clientes» en los ajustes de la tienda.",
    );
  }
  await guardarEstado(ctx, { clientes: estado });
  return { altas, siguiente };
}

/**
 * Correo (en minúsculas) → id de los clientes de TODA la empresa, no solo de
 * esta tienda: el cliente es único, y quien ya compró en otra tienda o encargó
 * en el textil no es un cliente nuevo. Todas las filas: Supabase corta en
 * 1.000 sin avisar, y con más clientes se daban de alta invitados repetidos.
 */
async function correosDeClientes(sb: unknown, empresaId: string): Promise<Map<string, string>> {
  const { data, error } = await leerTodas<{ id: string; email: string | null }>((desde, hasta) =>
    tabla(sb, "clientes")
      .select("id, email")
      .eq("empresa_id", empresaId)
      .not("email", "is", null)
      .order("id")
      .range(desde, hasta),
  );
  if (error) throw new Error(`No se pudieron leer los clientes: ${error.message}`);
  const mapa = new Map<string, string>();
  for (const c of data) if (c.email) mapa.set(c.email.trim().toLowerCase(), c.id);
  return mapa;
}

/** Los correos de los clientes, leídos una vez por llamada. */
async function clientesPorEmail(ctx: ContextoSync): Promise<Map<string, string>> {
  if (!ctx.clientePorEmail) ctx.clientePorEmail = await correosDeClientes(ctx.sb, ctx.empresaId);
  return ctx.clientePorEmail;
}

/**
 * Los productos de WooCommerce de la tienda con su línea y su precio. Sin la
 * migración 20261110100000 (o si la lectura falla), vacío: entonces decide el
 * nombre de cada línea (ver opcionesDeLineaWoo).
 */
async function catalogoDeLaTienda(sb: unknown, tiendaId: string) {
  const catalogo = new Map<number, ProductoDelCatalogo>();
  const { data, error } = await leerTodas<{
    woo_product_id: number | string | null;
    linea: string | null;
    precio_unitario: number | string | null;
  }>((a, b) =>
    tabla(sb, "productos")
      .select("woo_product_id, linea, precio_unitario")
      .eq("tienda_id", tiendaId)
      .not("woo_product_id", "is", null)
      .order("id")
      .range(a, b),
  );
  if (error) return catalogo;
  for (const p of data) {
    catalogo.set(Number(p.woo_product_id), {
      linea: p.linea === "uv" || p.linea === "dtf" ? p.linea : null,
      precio: p.precio_unitario == null ? null : Number(p.precio_unitario),
    });
  }
  return catalogo;
}

async function catalogo(ctx: ContextoSync): Promise<Map<number, ProductoDelCatalogo>> {
  if (!ctx.catalogo) ctx.catalogo = await catalogoDeLaTienda(ctx.sb, ctx.tiendaId);
  return ctx.catalogo;
}

/**
 * Pone el NIF que trae WooCommerce a las fichas que no tienen ninguno. Una
 * ficha con NIF no se toca, aunque el del pedido sea otro: puede estar
 * corregido a mano. Devuelve cuántas fichas ha completado.
 */
async function completarNifClientes(sb: unknown, nifs: Map<string, string>): Promise<number> {
  let completados = 0;
  const pares = [...nifs];
  for (let i = 0; i < pares.length; i += 10) {
    const tanda = await Promise.all(
      pares
        .slice(i, i + 10)
        .map(([id, nif]) =>
          tabla(sb, "clientes").update({ nif }).eq("id", id).or("nif.is.null,nif.eq.").select("id"),
        ),
    );
    for (const r of tanda) {
      if (r.error) throw new Error(`No se pudo guardar el NIF de un cliente: ${r.error.message}`);
      completados += r.data?.length ?? 0;
    }
  }
  return completados;
}

const ESTADO_WOO: Record<string, string> = {
  pending: "pendiente",
  processing: "en_produccion",
  "on-hold": "pendiente",
  completed: "entregado",
  cancelled: "cancelado",
  refunded: "cancelado",
  failed: "cancelado",
};

/**
 * Guarda una página de pedidos de WooCommerce: sus clientes, los pedidos, sus
 * líneas y sus devoluciones. Todo en un puñado de idas y vueltas a la base en
 * vez de varias por cada pedido.
 *
 * Si algo de esto falla, lanza: el cursor solo avanza cuando la página entera
 * se ha guardado, y así la próxima sincronización la repite en vez de dejar
 * un pedido sin líneas para siempre.
 */
async function guardarPedidosWoo(
  ctx: ContextoSync,
  orders: any[],
): Promise<{ ids: number[]; clientes: number; devoluciones: number }> {
  const resultado = { ids: [] as number[], clientes: 0, devoluciones: 0 };
  if (!orders.length) return resultado;

  // El cliente de cada pedido, en una sola consulta: antes era un SELECT por
  // pedido solo para encontrar su cliente_id.
  const idsClientesWoo = [
    ...new Set(orders.map((o) => Number(o.customer_id)).filter((id) => id > 0)),
  ];
  const clientePorWooId = new Map<number, string>();
  if (idsClientesWoo.length) {
    const { data: clis, error } = await tabla(ctx.sb, "clientes")
      .select("id, woo_customer_id")
      .eq("tienda_id", ctx.tiendaId)
      .in("woo_customer_id", idsClientesWoo);
    if (error) throw new Error(`No se pudieron leer los clientes de los pedidos: ${error.message}`);
    for (const c of clis ?? []) {
      if (c.woo_customer_id != null) clientePorWooId.set(Number(c.woo_customer_id), c.id);
    }

    // Clientes con cuenta que nunca llegaron aquí: la sincronización solo
    // traía 100 clientes, así que en una tienda con más había compradores sin
    // ficha y sus pedidos se quedaban sin cliente. Se piden los que faltan,
    // por id, y se guardan igual que el resto.
    const faltan = idsClientesWoo.filter((id) => !clientePorWooId.has(id));
    if (faltan.length) {
      try {
        const { items } = await paginaWoo(
          urlWoo(ctx.base, "customers", {
            include: faltan.join(","),
            per_page: String(POR_PAGINA_WOO),
            _fields: CAMPOS_CLIENTE_WOO,
          }),
          ctx.headers,
          "los clientes de los pedidos",
        );
        if (items.length) {
          const { data: nuevos, error: e } = await tabla(ctx.sb, "clientes")
            .upsert(
              items.map((c) => filaClienteRegistrado(c, ctx.tiendaId)),
              { onConflict: "tienda_id,woo_customer_id" },
            )
            .select("id, woo_customer_id");
          if (e) throw new Error(e.message);
          for (const c of nuevos ?? []) clientePorWooId.set(Number(c.woo_customer_id), c.id);
          resultado.clientes += nuevos?.length ?? 0;
        }
      } catch (e) {
        ctx.avisos.push(
          `Algún pedido se ha guardado sin enlazar con su cliente: ${(e as Error).message}`,
        );
      }
    }
  }

  // Los pedidos de invitado —sin customer_id— no salen en /customers, así
  // que sin esto nunca dejaban ficha en Clientes: se guardaban bien en el
  // pedido, pero el comprador desaparecía de la base de clientes en cuanto
  // se cerraba el pedido. Se identifican por correo, en minúsculas para no
  // duplicar a quien escribe su email distinto cada vez.
  const hayInvitados = orders.some((o) => !o.customer_id && o.billing?.email?.trim());
  const clientePorEmail = hayInvitados ? await clientesPorEmail(ctx) : new Map<string, string>();
  if (hayInvitados) {
    const nuevos = clientesInvitadosNuevos(orders, new Set(clientePorEmail.keys()));
    if (nuevos.length) {
      const { data: creados, error } = await tabla(ctx.sb, "clientes")
        .insert(nuevos.map((c) => ({ tienda_id: ctx.tiendaId, woo_customer_id: null, ...c })))
        .select("id, email");
      if (error) {
        ctx.avisos.push(`No se pudieron dar de alta los clientes de invitado: ${error.message}`);
      } else {
        for (const c of creados ?? []) {
          if (c.email) clientePorEmail.set(c.email.trim().toLowerCase(), c.id);
        }
        resultado.clientes += creados?.length ?? 0;
      }
    }
  }

  // De qué línea es cada línea de pedido (DTF o UV): ver linea-producto.ts.
  const productos = await catalogo(ctx);
  const opcionesDe = (li: LineaWoo & { product_id?: unknown }) =>
    opcionesDeLineaWoo(li, productos.get(Number(li.product_id)));

  const filasPedidos = orders.map((o) => {
    // Los metros que mide el trabajo (montador), no la cantidad: ver
    // src/dominio/metros-woo.ts. Los del DTF propio y los del UV, aparte.
    const metros = metrosPedidoWooPorLinea(o.line_items, ctx.precioMetro, opcionesDe);
    // Las direcciones del PEDIDO, no las de la ficha del cliente. Un pedido de
    // invitado no trae customer_id y se quedaba sin nombre ni correo: es el
    // «—» de la columna Cliente. Estos datos sí vienen siempre, dentro de
    // billing.
    const facturacion = direccionWoo(o.billing);
    const envio = direccionWoo(o.shipping);
    return {
      tienda_id: ctx.tiendaId,
      woo_order_id: o.id,
      // El número que ve el cliente, no el id interno de WordPress. En una
      // tienda sin plugins son el mismo; con un plugin de numeración, no, y
      // entonces el número del correo del cliente no coincidía con el de aquí.
      numero: numeroPedidoWoo(o) || String(o.id),
      // Sin esto se quedaba en 'manual', que es el valor por defecto de la
      // columna. No era cosmético: updatePedidoEstado y el aviso de tracking
      // comprueban origen === 'woocommerce' antes de devolver el cambio a la
      // web, así que nunca lo devolvían.
      origen: "woocommerce",
      estado: (ESTADO_WOO[o.status] ?? "pendiente") as any,
      cliente_id: o.customer_id
        ? (clientePorWooId.get(Number(o.customer_id)) ?? null)
        : (clientePorEmail.get(o.billing?.email?.trim().toLowerCase() ?? "") ?? null),
      cliente_nombre: facturacion?.nombre || null,
      cliente_email: facturacion?.email || null,
      cliente_telefono: facturacion?.telefono || null,
      // El NIF que trajo el pedido (meta del plugin del checkout), congelado
      // aquí como el nombre y el correo: la factura lo usa si no hay ficha o
      // la ficha no tiene NIF.
      cliente_nif: nifPedidoWoo(o),
      // La casilla «Quiero factura» del checkout (meta `necesita_factura`).
      // Se reescribe en cada sincronización: si el cliente la quita en la web,
      // aquí también se quita.
      necesita_factura: pidioFacturaWoo(o),
      // El recargo de equivalencia: la web lo cobra como un impuesto más
      // (`tax_lines`, «R.E» al 5,2 %). Se reescribe en cada sincronización.
      recargo_equivalencia: pidioRecargoWoo(o),
      // Cuánto fue de recargo. Va también dentro de `iva` (el total_tax de
      // WooCommerce), que sigue siendo todos los impuestos: así la base
      // (total − iva) no cambia en ningún informe.
      recargo: recargoPedidoWoo(o),
      direccion_facturacion: facturacion,
      // Woo manda `shipping` vacío cuando el envío es igual que la
      // facturación. Guardar un objeto de huecos sería peor que no guardar
      // nada: la pantalla lo enseñaría como una dirección.
      direccion_envio: envio ?? facturacion,
      metros_total: metros.dtf,
      metros_uv: metros.uv,
      // Lo que es de DTF UV en el importe (ver por-linea.ts).
      ...importesUvWoo(o.line_items, opcionesDe),
      // Base con el envío dentro y el envío aparte (ver importesPedidoWoo).
      ...importesPedidoWoo(o),
      fecha_pedido: o.date_created,
      // Cuándo se completó en la web, en UTC. Sin fecha (no completado, o una
      // web que no la da) va vacío, y el trigger de la base no deja que un
      // vacío borre la fecha de un pedido que sigue realizado.
      realizado_en: fechaGmtWoo(o.date_completed_gmt),
      notas: o.customer_note || null,
      // Cómo pagó («Pago con tarjeta (Redsys)», «Bizum»…): la conciliación lo
      // usa para saber qué ventas puede traer una remesa de TPV o un Bizum.
      metodo_pago: o.payment_method_title || o.payment_method || null,
      // El método de envío elegido («Envío 24h», «Urgente 14h»…), con el
      // título de ese día. Se reescribe en cada sincronización.
      metodo_envio: metodoEnvioWoo(o),
    };
  });

  // El NIF no viene en billing: lo guarda el plugin del checkout en
  // meta_data (ver nifPedidoWoo). Se pasa a la ficha del cliente si no tiene.
  try {
    const clienteDelPedido = new Map(orders.map((o, i) => [o, filasPedidos[i].cliente_id]));
    await completarNifClientes(
      ctx.sb,
      nifsDeClientes(orders, (o) => clienteDelPedido.get(o) ?? null),
    );
  } catch (e) {
    ctx.avisos.push(`Algún NIF de cliente no se ha podido guardar: ${(e as Error).message}`);
  }

  // tabla() y no .from(): types.ts está generado y todavía no conoce las
  // columnas de dirección. Se quita cuando se regenere.
  type FilaPedidoGuardada = { id: string; woo_order_id: number; total: number };
  const guardar = (filas: Record<string, unknown>[]) =>
    tabla(ctx.sb, "pedidos")
      .upsert(filas, { onConflict: "tienda_id,woo_order_id" })
      .select("id, woo_order_id, total");
  let res = await guardar(filasPedidos);
  // Sin la migración de realizado_en (20261027100000) o la de cliente_nif
  // (20261104100000) la columna no existe: se guarda sin ella antes que dejar
  // la sincronización parada. Puede faltar más de una: se quitan de una en una.
  // Sin la del DTF UV (20261110100000), los metros de UV vuelven a sumarse
  // a metros_total, como antes de separarlos.
  // Sin la de «Quiero factura» (20261117100000), igual con necesita_factura.
  // Sin la del recargo de equivalencia (20261120100000) o la de su importe
  // (20261121100000), igual. recargo_equivalencia va antes que recargo: el
  // mensaje de la primera también contiene «recargo».
  // Sin la del método de envío (20261207100000), igual con metodo_envio.
  const opcionales = [
    "realizado_en",
    "cliente_nif",
    "bruta_uv",
    "iva_uv",
    "metros_uv",
    "necesita_factura",
    "recargo_equivalencia",
    "recargo",
    "metodo_envio",
  ];
  let filasAGuardar: Record<string, unknown>[] = filasPedidos;
  for (let intento = 0; intento < opcionales.length && res.error; intento++) {
    const mensaje = res.error.message;
    const falta = opcionales.find((c) => mensaje.includes(c));
    if (!falta) break;
    filasAGuardar = filasAGuardar.map((fila) => {
      const sinColumna: Record<string, unknown> = { ...fila };
      if (falta === "metros_uv") {
        sinColumna.metros_total = Number(fila.metros_total ?? 0) + Number(fila.metros_uv ?? 0);
      }
      delete sinColumna[falta];
      return sinColumna;
    });
    res = await guardar(filasAGuardar);
  }
  if (res.error) throw new Error(`No se pudieron guardar los pedidos: ${res.error.message}`);
  const pedidosGuardados = (res.data ?? []) as FilaPedidoGuardada[];
  if (!pedidosGuardados.length) return resultado;

  resultado.ids = pedidosGuardados.map((p) => Number(p.woo_order_id));
  const idPorWooId = new Map(pedidosGuardados.map((p) => [Number(p.woo_order_id), p.id]));
  const idsPedidos = pedidosGuardados.map((p) => p.id);

  // Las líneas de todos los pedidos de esta página, borradas y vueltas a
  // escribir de una vez en vez de un borrado y una escritura por pedido.
  const borrado = await tabla(ctx.sb, "pedido_items").delete().in("pedido_id", idsPedidos);
  if (borrado.error) {
    throw new Error(`No se pudieron rehacer las líneas de los pedidos: ${borrado.error.message}`);
  }
  const todasLasLineas = orders.flatMap((o) => {
    const pedido_id = idPorWooId.get(Number(o.id));
    if (!pedido_id) return [];
    return (o.line_items || []).map((li: any) => {
      const sub = Number(li.subtotal || 0);
      const ivaLi = Number(li.subtotal_tax || 0);
      // En metros si es un trabajo del montador (leídos o estimados) o DTF UV;
      // en unidades si no.
      const opciones = opcionesDe(li);
      const { cantidad, unidad, precio_unitario, metros_origen, precio_metro_usado } =
        lineaPedidoWoo(li, ctx.precioMetro, opciones);
      return {
        pedido_id,
        linea: opciones.linea,
        woo_product_id: Number(li.product_id) || null,
        sku: li.sku || null,
        descripcion: li.name,
        cantidad,
        unidad,
        precio_unitario,
        iva_rate: 21,
        subtotal: sub,
        iva: ivaLi,
        total: sub + ivaLi,
        metros_origen,
        precio_metro_usado,
      };
    });
  });
  if (todasLasLineas.length) {
    let r = await tabla(ctx.sb, "pedido_items").insert(todasLasLineas);
    // Sin la migración del DTF UV (20261110100000): sin la línea ni el
    // producto, y sin el origen «cantidad», que la base aún no admite.
    if (faltaLaColumna(r.error)) {
      const sinUv = todasLasLineas.map((linea) => {
        const copia: Record<string, unknown> = { ...linea };
        delete copia.linea;
        delete copia.woo_product_id;
        delete copia.sku;
        if (copia.metros_origen === "cantidad") copia.metros_origen = null;
        return copia;
      });
      r = await tabla(ctx.sb, "pedido_items").insert(sinUv);
    }
    // Sin la migración 20261020100000 no existen las columnas del origen: se
    // guardan las líneas sin ellas.
    if (faltaLaColumna(r.error)) {
      const sinOrigen = todasLasLineas.map((linea) => {
        const copia: Record<string, unknown> = { ...linea };
        delete copia.metros_origen;
        delete copia.precio_metro_usado;
        return copia;
      });
      r = await tabla(ctx.sb, "pedido_items").insert(sinOrigen);
    }
    if (r.error) {
      throw new Error(`No se pudieron guardar las líneas de los pedidos: ${r.error.message}`);
    }
  }

  // --- Devoluciones ---------------------------------------------------------
  // La respuesta de /orders trae los reembolsos de cada pedido (o.refunds),
  // pero sin fecha. La fecha real sale de /orders/{id}/refunds, que se pide
  // solo para los pedidos que traen alguno (ver filasDevolucionWoo).
  const filasDevoluciones: FilaDevolucionWoo[] = [];
  const idsReembolsados: string[] = [];
  const idsParciales: string[] = [];
  for (const o of orders) {
    const pedido_id = idPorWooId.get(Number(o.id));
    if (!pedido_id) continue;
    const refunds = Array.isArray(o.refunds) ? o.refunds : [];
    if (!refunds.length) continue;
    const detalle = await reembolsosConFecha(ctx, Number(o.id));
    filasDevoluciones.push(...filasDevolucionWoo(ctx.tiendaId, pedido_id, refunds, detalle));
    const reembolsado = totalReembolsado(refunds);
    const estado = estadoPagoPorDevolucion(Number(o.total || 0), reembolsado);
    if (estado === "reembolsado") idsReembolsados.push(pedido_id);
    else if (estado === "parcial") idsParciales.push(pedido_id);
  }
  // Dos tandas: con fecha y sin ella. Un upsert solo toca las columnas que
  // lleva, así que la de sin fecha no pisa la que ya hubiera guardada.
  const conFecha = filasDevoluciones.filter((f) => f.fecha);
  const sinFecha = filasDevoluciones.filter((f) => !f.fecha);
  for (const filas of [conFecha, sinFecha]) {
    if (!filas.length) continue;
    const { error } = await tabla(ctx.sb, "pedido_devoluciones").upsert(filas, {
      onConflict: "tienda_id,woo_refund_id",
    });
    if (error) throw new Error(`No se pudieron guardar las devoluciones: ${error.message}`);
  }
  for (const [estado_pago, ids] of [
    ["reembolsado", idsReembolsados],
    ["parcial", idsParciales],
  ] as const) {
    if (!ids.length) continue;
    const { error } = await tabla(ctx.sb, "pedidos").update({ estado_pago }).in("id", ids);
    if (error) throw new Error(`No se pudo marcar el pago de las devoluciones: ${error.message}`);
  }
  resultado.devoluciones = idsReembolsados.length + idsParciales.length;
  return resultado;
}

/**
 * Los reembolsos de un pedido con su fecha (`/orders/{id}/refunds`). Si
 * WooCommerce no responde, se sigue sin fecha y se avisa: el reembolso se
 * guarda igual y la fecha se completa en otra sincronización.
 */
async function reembolsosConFecha(
  ctx: ContextoSync,
  wooOrderId: number,
): Promise<ReembolsoDetalleWoo[]> {
  try {
    const r = await fetch(
      urlWoo(ctx.base, `orders/${wooOrderId}/refunds`, {
        per_page: "100",
        _fields: "id,date_created,date_created_gmt",
      }),
      { headers: ctx.headers },
    );
    if (!r.ok) throw new Error(`WooCommerce respondió ${r.status}`);
    const lista = (await r.json()) as unknown;
    return Array.isArray(lista) ? (lista as ReembolsoDetalleWoo[]) : [];
  } catch (e) {
    ctx.avisos.push(
      `No se pudo leer la fecha de los reembolsos del pedido ${wooOrderId} ` +
        `(${e instanceof Error ? e.message : String(e)}): se guardan sin cambiar su fecha.`,
    );
    return [];
  }
}

/**
 * Pedidos borrados en WooCommerce: se mira la ventana de los 100 más
 * recientes por fecha de creación, como siempre (ver src/dominio/sync-woo.ts).
 * La ventana es la misma lista que acaba de guardar `ultimosPedidosWoo`: no se
 * vuelve a pedir.
 *
 * Un pedido con una factura emitida no se borra nunca — la factura es
 * inmutable, pero el pedido que la originó desaparecería del CRM sin que
 * quedara ni rastro de a qué pedido corresponde.
 */
async function borrarPedidosDesaparecidos(
  ctx: ContextoSync,
  ventana: readonly { id: number; date_created?: string | null }[],
): Promise<{ pedidos_borrados: number; protegidos_por_factura: number }> {
  const r = { pedidos_borrados: 0, protegidos_por_factura: 0 };
  const desde = fechaMasAntigua(ventana);
  if (!desde) return r;

  const { data: candidatosCrm } = await tabla(ctx.sb, "pedidos")
    .select("id, woo_order_id")
    .eq("tienda_id", ctx.tiendaId)
    .eq("origen", "woocommerce")
    .not("woo_order_id", "is", null)
    .gte("fecha_pedido", desde);

  const desaparecidos = pedidosDesaparecidos(candidatosCrm ?? [], ventana);
  if (!desaparecidos.length) return r;

  const { data: facturados } = await tabla(ctx.sb, "facturas")
    .select("pedido_id")
    .in(
      "pedido_id",
      desaparecidos.map((p) => p.id),
    );
  const idsFacturados = new Set((facturados ?? []).map((f: any) => f.pedido_id));
  const aBorrar = desaparecidos.filter((p) => !idsFacturados.has(p.id));
  r.protegidos_por_factura = desaparecidos.length - aBorrar.length;

  if (aBorrar.length && !ctx.puedeBorrar) {
    ctx.avisos.push(
      `${aBorrar.length} pedido(s) ya no están en WooCommerce. Solo un administrador puede quitarlos: que sincronice un administrador.`,
    );
    return r;
  }
  if (aBorrar.length) {
    await tabla(ctx.sb, "pedidos")
      .delete()
      .in(
        "id",
        aBorrar.map((p) => p.id),
      );
    r.pedidos_borrados = aBorrar.length;
  }
  return r;
}

/**
 * Los 100 últimos pedidos por fecha de creación, completos, guardados como
 * cualquier otra página. Es lo que hacía la sincronización antes de tener
 * cursor, y se sigue haciendo al empezar cada una: en una tienda sin HPOS,
 * editar las líneas de un pedido sin cambiarle el estado no mueve su fecha de
 * modificación, y por el cursor ese cambio no llegaría nunca.
 */
async function ultimosPedidosWoo(ctx: ContextoSync): Promise<any[]> {
  const { items } = await paginaWoo(
    urlWoo(ctx.base, "orders", parametrosUltimosWoo("date")),
    ctx.headers,
    "los últimos pedidos",
  );
  return items;
}

/** Lo que la pantalla devuelve para seguir donde lo dejó la tanda anterior. */
const esquemaCursorWoo = z.object({
  desde: z.string().datetime({ offset: true }).nullable(),
  pagina: z.number().int().min(1).max(PAGINA_MAXIMA_WOO),
});
const esquemaContinuacionWoo = z.object({
  clientes: z
    .object({
      hasta_id: z.number().int().nonnegative(),
      tope_id: z.number().int().positive().nullable(),
      bajo_id: z.number().int().positive().nullable(),
    })
    .nullable(),
  pedidos: esquemaCursorWoo.nullable(),
  productos: esquemaCursorWoo.nullable(),
});

/** La fecha de un cursor que llega de la pantalla, en el formato de siempre. */
function cursorDePantalla(c: CursorWoo | null): CursorWoo | null {
  return c ? { desde: fechaGmtWoo(c.desde), pagina: c.pagina } : null;
}

/**
 * Sincronizar pedidos, clientes y productos desde WooCommerce.
 *
 * Al empezar trae siempre los 100 últimos pedidos por fecha (y mira con ellos
 * cuáles se han borrado en WooCommerce). Después, TODO lo que ha cambiado desde
 * la última sincronización: pedidos nuevos o modificados, clientes nuevos y
 * productos modificados (ver src/dominio/cursor-woo.ts). Cada llamada hace al
 * menos una página de pedidos cambiados.
 *
 * Por tandas, para no pasarse del tiempo de una función: si queda algo,
 * devuelve cuántos pedidos (`quedan`) y por dónde seguir (`siguiente`), y la
 * pantalla vuelve a llamar con `continuar`. Por dónde va se guarda además en
 * woo_sincronizacion después de cada página, así que una sincronización
 * cortada sigue después desde ahí (`reanudable`).
 *
 * Una sola a la vez por tienda (ver tomarTurno). Sin la migración
 * 20261024100000 hace solo lo de antes, los 100 últimos, y lo avisa.
 *
 * Las credenciales NUNCA viajan al navegador: se leen aquí en el servidor con
 * el cliente de servicio.
 */
export const sincronizarWoo = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid(),
        /** Sin esto es una sincronización nueva; con esto, la tanda siguiente. */
        continuar: esquemaContinuacionWoo.optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const inicio = Date.now();
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const supabaseAdmin = adminComoUsuario(context.userId);

    // Verificar pertenencia a la tienda. Las dos comprobaciones van a la vez;
    // nada más se lee con el cliente de servicio hasta que una de las dos pase.
    if (!(await esMiembroTienda(supabaseAdmin, context.userId, data.tienda_id))) {
      throw new Error("Sin acceso a esta tienda");
    }

    // Ya con acceso: tienda, credenciales y empresa a la vez. Los errores se
    // miran en el mismo orden que en serie (tienda, credenciales, empresa).
    const [rTienda, rCreds, rEmpresa] = await Promise.allSettled([
      supabaseAdmin
        .from("tiendas")
        .select("woo_url, sync_enabled, nombre")
        .eq("id", data.tienda_id)
        .maybeSingle(),
      leerCredencialesWoo(supabaseAdmin, data.tienda_id),
      empresaDeTienda(supabaseAdmin, data.tienda_id),
    ]);
    if (rTienda.status === "rejected") throw rTienda.reason;
    const { data: tienda } = rTienda.value;
    if (!tienda?.woo_url) throw new Error("La tienda no tiene URL de WooCommerce");
    if (!tienda.sync_enabled) throw new Error("La sincronización está desactivada");

    if (rCreds.status === "rejected") throw rCreds.reason;
    const creds = rCreds.value;
    if (!creds) throw new Error("Faltan credenciales de WooCommerce");
    if (rEmpresa.status === "rejected") throw rEmpresa.reason;
    const empresaId = rEmpresa.value;

    // El turno, antes de leer nada de por dónde iba: lo que se lea después ya
    // no lo cambia nadie más mientras dure esta llamada.
    const bloqueo = await tomarTurno(supabaseAdmin, data.tienda_id);

    const ctx: ContextoSync = {
      sb: supabaseAdmin,
      tiendaId: data.tienda_id,
      empresaId,
      // Se rellenan dentro del try: si algo falla, el turno se suelta igual.
      precioMetro: AJUSTES_POR_DEFECTO.precio_metro,
      base: tienda.woo_url.replace(/\/$/, ""),
      headers: { Authorization: autorizacionWoo(creds), Accept: "application/json" },
      clientePorEmail: null,
      catalogo: null,
      avisos: [],
      esquema: bloqueo ? "completo" : "sin_bloqueo",
      bloqueo,
      escrito: {},
      puedeBorrar: puede(context.nivel, "borrar"),
    };

    try {
      // El precio por metro de Ajustes de Gerencia: con él se estiman los
      // metros de una línea del montador que no trae su longitud (ver
      // metros-woo.ts).
      ctx.precioMetro = await precioMetroDeEmpresa(supabaseAdmin, empresaId);
      return await tandaWoo(ctx, data.continuar ?? null, inicio);
    } finally {
      await soltarTurno(ctx);
    }
  });

/**
 * Una tanda de la sincronización. Siempre, aunque se pasen de TANDA_WOO: los
 * 100 últimos pedidos (solo al empezar) y una página de pedidos cambiados. Con
 * lo que quede de TANDA_WOO: más pedidos cambiados, clientes nuevos y
 * productos cambiados, por ese orden.
 */
async function tandaWoo(ctx: ContextoSync, continuar: ContinuacionWoo | null, inicio: number) {
  const primera = !continuar;
  const estado = await leerEstadoGuardado(ctx);
  if (!estado) ctx.esquema = "sin_tabla";
  else {
    ctx.escrito = columnasEstadoWoo(
      {
        pedidos: estado.pedidos ?? undefined,
        productos: estado.productos ?? undefined,
        clientes: estado.clientes ?? undefined,
      },
      ctx.esquema === "completo",
    );
  }

  if (primera && ctx.esquema === "sin_tabla") {
    ctx.avisos.push(
      "Una mejora de la sincronización aún no está activada (avisa a Javier). Mientras tanto se " +
        "sincroniza como antes: los 100 últimos pedidos por fecha y los 100 productos cambiados " +
        "más recientes. Un pedido más antiguo que cambie en WooCommerce no se actualiza aquí.",
    );
  } else if (primera && ctx.esquema === "sin_bloqueo") {
    ctx.avisos.push(
      "Una protección de la sincronización aún no está activada (avisa a Javier). Sin ella nada impide que dos " +
        "sincronizaciones de esta tienda vayan a la vez (podrían duplicar líneas de pedido), ni " +
        "se guarda la página cuando cientos de pedidos cambian en el mismo segundo, ni por " +
        "dónde iban los clientes nuevos si una sincronización se corta.",
    );
  }

  // Por dónde va cada parte. Al empezar se calcula ANTES de guardar los 100
  // últimos: esos pedidos mueven el último pedido y dan de alta clientes, y
  // calcularlo después se saltaría lo que hay entre medias.
  let pendiente: ContinuacionWoo;
  if (continuar) {
    pendiente = {
      clientes: continuar.clientes,
      pedidos: cursorDePantalla(continuar.pedidos),
      productos: cursorDePantalla(continuar.productos),
    };
  } else {
    // Los clientes, desde donde se quedó la pasada anterior; la primera vez,
    // desde el último que hay aquí (0 si no hay ninguno: todos son nuevos).
    const clientes: PasadaClientesWoo = estado?.clientes ?? {
      hasta_id: (await ultimoClienteWoo(ctx)) ?? 0,
      tope_id: null,
      bajo_id: null,
    };
    const pedidos: CursorWoo | null = estado
      ? (estado.pedidos ?? { desde: await cursorDesdeLosPedidos(ctx), pagina: 1 })
      : null;
    pendiente = {
      clientes,
      pedidos,
      productos: estado ? (estado.productos ?? { desde: null, pagina: 1 }) : null,
    };
    // La primera vez, los dos puntos de partida se guardan desde ya, antes de
    // traer nada. Si esta llamada se quedara sin tiempo (o fallara) antes de
    // guardar una página de cada, la siguiente los calcularía otra vez, ya con
    // los 100 últimos y sus clientes aquí, y se saltaría lo de entre medias.
    const inicial: CambioEstadoWoo = {};
    if (!estado?.clientes) inicial.clientes = clientes;
    if (estado && !estado.pedidos && pedidos) inicial.pedidos = pedidos;
    await guardarEstado(ctx, inicial, true);
  }

  let paginas = 0;
  let sinTiempo = false;
  const otraPagina = () => {
    if (sinTiempo) return false;
    if (otraPaginaEnEstaTanda(paginas, Date.now() - inicio)) return true;
    sinTiempo = true;
    return false;
  };

  const pedidosVistos = new Set<number>();
  // Lo guardado en esta llamada, con su fecha de modificación: lo que el
  // cursor vuelva a traer igual no se escribe dos veces.
  const guardados = new Map<number, string | null>();
  let clientes = 0;
  let productos = 0;
  let devoluciones = 0;
  let quedan: number | null = null;
  let borrados = { pedidos_borrados: 0, protegidos_por_factura: 0 };

  const guardarPagina = async (orders: any[]) => {
    await renovarTurno(ctx);
    const g = await guardarPedidosWoo(ctx, sinGuardarTodavia(orders, guardados));
    const modificado = new Map(orders.map((o) => [Number(o.id), fechaGmtWoo(o.date_modified_gmt)]));
    for (const id of g.ids) {
      pedidosVistos.add(id);
      guardados.set(id, modificado.get(id) ?? null);
    }
    clientes += g.clientes;
    devoluciones += g.devoluciones;
  };

  // --- Los 100 últimos, y los borrados en WooCommerce ----------------------
  // Siempre, al empezar.
  if (primera) {
    const ultimos = await ultimosPedidosWoo(ctx);
    paginas++;
    await guardarPagina(ultimos);
    try {
      borrados = await borrarPedidosDesaparecidos(ctx, ultimos);
    } catch (e) {
      console.error("Woo pedidos borrados error", e);
      ctx.avisos.push("No se ha podido comprobar qué pedidos se han borrado en WooCommerce.");
    }
  }

  // --- Pedidos cambiados desde el cursor -----------------------------------
  // La primera página va siempre, aunque los 100 últimos hayan gastado el
  // presupuesto (ver otraPaginaDePedidos). Las siguientes, con lo que quede.
  let paginasDePedidos = 0;
  while (pendiente.pedidos && otraPaginaDePedidos(paginasDePedidos, paginas, Date.now() - inicio)) {
    const cursor = pendiente.pedidos;
    const { items: orders, total } = await paginaWoo(
      urlWoo(ctx.base, "orders", parametrosPaginaWoo(cursor)),
      ctx.headers,
      "los pedidos",
    );
    paginas++;
    paginasDePedidos++;
    if (filtroDeFechaIgnorado(cursor, orders)) {
      // Lo de antes (los 100 últimos) ya está hecho; esto no se puede.
      ctx.avisos.push(
        `${VERSION_WOO_ANTIGUA} Se han traído los 100 últimos pedidos, como antes, pero un ` +
          "pedido más antiguo que cambie en WooCommerce no se actualiza aquí.",
      );
      pendiente.pedidos = null;
      quedan = null;
      break;
    }

    await guardarPagina(orders);

    const avance = avanzarCursor(cursor, orders);
    quedan = quedanTrasPagina(total, cursor, orders.length, avance.fin);
    if (!avance.fin && avance.siguiente.pagina > PAGINA_MAXIMA_WOO) {
      // Miles de pedidos con el mismo segundo de modificación: no es normal.
      ctx.avisos.push(
        "WooCommerce tiene miles de pedidos modificados en el mismo segundo. La " +
          "sincronización se ha parado ahí para no dar vueltas sin fin; avisa para revisarlo.",
      );
      pendiente.pedidos = null;
      break;
    }
    await guardarEstado(ctx, { pedidos: avance.siguiente });
    pendiente.pedidos = avance.fin ? null : avance.siguiente;
  }

  // --- Clientes nuevos ------------------------------------------------------
  // Un fallo aquí no para lo demás, pero se avisa.
  while (pendiente.clientes && otraPagina()) {
    try {
      const r = await paginaDeClientes(ctx, pendiente.clientes);
      clientes += r.altas;
      pendiente.clientes = r.siguiente;
    } catch (e) {
      if (e instanceof TurnoPerdido) throw e;
      // Lo guardado se queda como estaba: la próxima vez se reintenta desde ahí.
      ctx.avisos.push(`Clientes nuevos sin sincronizar: ${(e as Error).message}`);
      pendiente.clientes = null;
    }
    paginas++;
  }

  // --- Productos ------------------------------------------------------------
  if (primera && ctx.esquema === "sin_tabla" && otraPagina()) {
    try {
      productos += await productosRecientes(ctx);
    } catch (e) {
      if (e instanceof TurnoPerdido) throw e;
      ctx.avisos.push(`Productos sin sincronizar: ${(e as Error).message}`);
    }
    paginas++;
  }
  while (pendiente.productos && otraPagina()) {
    try {
      const r = await paginaDeProductos(ctx, pendiente.productos);
      productos += r.guardados;
      pendiente.productos = r.siguiente;
    } catch (e) {
      if (e instanceof TurnoPerdido) throw e;
      ctx.avisos.push(`Productos sin sincronizar: ${(e as Error).message}`);
      pendiente.productos = null;
    }
    paginas++;
  }

  const siguiente = continuacionPendiente(pendiente);
  return {
    ok: true,
    pedidos: pedidosVistos.size,
    clientes,
    productos,
    ...borrados,
    devoluciones_actualizadas: devoluciones,
    /**
     * Pedidos que quedan por traer (aproximado): 0 si ya no queda ninguno,
     * `null` si WooCommerce no ha dicho cuántos son.
     */
    quedan: pendiente.pedidos ? quedan : 0,
    /** Para la tanda siguiente; `null` si ya no queda nada. */
    siguiente,
    /**
     * Si lo que queda lo retoma también una sincronización nueva (por ejemplo,
     * volver a pulsar el botón de Pedidos), porque está guardado. Sin la
     * migración 20261024110000 no se guardan ni la pasada de clientes nuevos
     * ni la página dentro de un mismo segundo (ver reanudableTrasTanda).
     */
    reanudable: reanudableTrasTanda(siguiente, ctx.esquema === "completo"),
    avisos: ctx.avisos,
  };
}

/**
 * Rellenar Clientes con quien la sincronización normal se ha dejado fuera.
 *
 * `sincronizarWoo` trae los clientes que se dan de alta desde la última vez y
 * los de los pedidos que sincroniza. Hasta octubre de 2026 solo traía 100
 * clientes y 100 pedidos, así que en una tienda con más historial puede haber
 * compradores —con cuenta o de invitado— que nunca han llegado a tener ficha.
 * Este botón es aparte, para no volver más lenta la sincronización de cada
 * día: recorre TODO lo que tenga la tienda en WooCommerce, una vez, a demanda.
 *
 * No toca pedidos ni productos — de eso ya se encarga `sincronizarWoo`.
 */
export const sincronizarClientesWoo = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) => z.object({ tienda_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const supabaseAdmin = adminComoUsuario(context.userId);

    if (!(await esMiembroTienda(supabaseAdmin, context.userId, data.tienda_id))) {
      throw new Error("Sin acceso a esta tienda");
    }

    const { data: tienda } = await supabaseAdmin
      .from("tiendas")
      .select("woo_url, sync_enabled")
      .eq("id", data.tienda_id)
      .maybeSingle();
    if (!tienda?.woo_url) throw new Error("La tienda no tiene URL de WooCommerce");
    if (!tienda.sync_enabled) throw new Error("La sincronización está desactivada");

    const creds = await leerCredencialesWoo(supabaseAdmin, data.tienda_id);
    if (!creds) throw new Error("Faltan credenciales de WooCommerce");

    const base = tienda.woo_url.replace(/\/$/, "");
    const headers = { Authorization: autorizacionWoo(creds), Accept: "application/json" };

    // --- Todos los clientes con cuenta ------------------------------------
    const customers = await fetchTodasLasPaginasWoo(
      `${base}/wp-json/wc/v3/customers?_fields=${CAMPOS_CLIENTE_WOO}`,
      headers,
    );
    let clientesRegistrados = 0;
    const clientePorWooId = new Map<number, string>();
    if (customers.length) {
      const filas = customers.map((c) => filaClienteRegistrado(c, data.tienda_id));
      const { data: guardados, error } = await supabaseAdmin
        .from("clientes")
        .upsert(filas, { onConflict: "tienda_id,woo_customer_id" })
        .select("id, woo_customer_id");
      if (error) throw new Error(`No se pudieron guardar los clientes: ${error.message}`);
      clientesRegistrados = filas.length;
      for (const c of guardados ?? []) {
        if (c.woo_customer_id != null) clientePorWooId.set(Number(c.woo_customer_id), c.id);
      }
    }

    // --- Todos los pedidos: invitados sin ficha y NIF de cada comprador --
    // status=any: un invitado que compró una vez y canceló sigue siendo un
    // comprador real. _fields reduce cada pedido a lo mínimo que hace falta
    // aquí (meta_data, por el NIF), nada de líneas ni totales: esto no toca pedidos.
    const orders = await fetchTodasLasPaginasWoo(
      `${base}/wp-json/wc/v3/orders?status=any&_fields=id,customer_id,billing,meta_data,date_created`,
      headers,
    );

    // En toda la empresa y todas las filas (ver correosDeClientes): sin
    // paginar, con más de 1.000 clientes los que pasaban de ahí no se veían y
    // se volvían a dar de alta como invitados.
    const emailsConFicha = new Set(
      (
        await correosDeClientes(supabaseAdmin, await empresaDeTienda(supabaseAdmin, data.tienda_id))
      ).keys(),
    );

    const nuevosInvitados = clientesInvitadosNuevos(orders, emailsConFicha);
    let clientesInvitados = 0;
    if (nuevosInvitados.length) {
      const { data: creados, error } = await supabaseAdmin
        .from("clientes")
        .insert(
          nuevosInvitados.map((c) => ({ tienda_id: data.tienda_id, woo_customer_id: null, ...c })),
        )
        .select("id");
      if (error) throw new Error(`No se pudieron dar de alta los invitados: ${error.message}`);
      clientesInvitados = creados?.length ?? 0;
    }

    // El NIF de cada comprador, sacado de sus pedidos (ver nifPedidoWoo), a
    // las fichas que aún no lo tienen.
    const clientePorEmail = await correosDeClientes(
      supabaseAdmin,
      await empresaDeTienda(supabaseAdmin, data.tienda_id),
    );
    const nifsCompletados = await completarNifClientes(
      supabaseAdmin,
      nifsDeClientes(orders, (o: any) =>
        o.customer_id
          ? (clientePorWooId.get(Number(o.customer_id)) ?? null)
          : (clientePorEmail.get(o.billing?.email?.trim().toLowerCase() ?? "") ?? null),
      ),
    );

    return {
      ok: true,
      clientes_registrados: clientesRegistrados,
      clientes_invitados: clientesInvitados,
      pedidos_revisados: orders.length,
      nifs_completados: nifsCompletados,
    };
  });

/**
 * De dónde sale el número de pedido en ESTA tienda.
 *
 * Existe porque adivinar dónde guarda el número un plugin de WooCommerce
 * cuesta una ronda entera cada vez: hay decenas de plugins de numeración y
 * cada uno usa su clave. Esto trae lo que devuelve la API de verdad, para
 * mirarlo en vez de suponerlo.
 *
 * ## Qué devuelve, y qué no
 *
 * De cada pedido: el `id`, el `number`, y las claves de `meta_data`. El VALOR
 * de un meta solo se devuelve si su clave parece de numeración; del resto se
 * devuelve únicamente el nombre de la clave.
 *
 * No es pudor: en `meta_data` hay NIF, teléfonos y direcciones, y volcarlo
 * entero a una pantalla —y de ahí a una conversación— sería sacar datos
 * personales de clientes sin ninguna necesidad. Para encontrar dónde vive el
 * número basta con ver la lista de claves.
 */
export const diagnosticoNumeroWoo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ tienda_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    // De la tienda o administrador, antes de tocar la clave de servicio: con
    // ella se leen las credenciales de WooCommerce de la tienda (hallazgo S1).
    await exigirMiembroTienda(context.supabase, context.userId, data.tienda_id);
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const supabaseAdmin = adminComoUsuario(context.userId);

    const { data: tienda } = await supabaseAdmin
      .from("tiendas")
      .select("woo_url")
      .eq("id", data.tienda_id)
      .maybeSingle();
    if (!tienda?.woo_url) throw new Error("Esta tienda no tiene URL de WooCommerce");

    const creds = await leerCredencialesWoo(supabaseAdmin, data.tienda_id);
    if (!creds) throw new Error("Esta tienda no tiene credenciales de WooCommerce guardadas");

    const base = tienda.woo_url.replace(/\/$/, "");
    const r = await fetch(`${base}/wp-json/wc/v3/orders?per_page=3&orderby=date&order=desc`, {
      headers: { Authorization: autorizacionWoo(creds) },
    });
    if (!r.ok) throw new Error(`WooCommerce respondió ${r.status}: ${await r.text()}`);
    const pedidos = (await r.json()) as Record<string, unknown>[];

    // Claves que pueden contener un número de pedido o de factura.
    const pareceNumero = /num|order|invoice|factur|serie|seq|folio/i;

    return {
      pedidos: pedidos.map((o) => {
        const metas = Array.isArray(o.meta_data) ? (o.meta_data as any[]) : [];
        return {
          id: String(o.id ?? ""),
          number: String(o.number ?? ""),
          // Lo que el CRM guardaría hoy con estos datos.
          numero_que_guardaria: numeroPedidoWoo(o as never) || String(o.id ?? ""),
          metas: metas.map((m) => {
            const clave = String(m?.key ?? "");
            const v = m?.value;
            const legible = typeof v === "string" || typeof v === "number" ? String(v) : null;
            const mostrar = pareceNumero.test(clave) && legible !== null;
            return { clave, valor: mostrar ? legible.slice(0, 80) : null };
          }),
        };
      }),
    };
  });

/**
 * Qué trae WooCommerce de verdad en las líneas de un pedido, y cuántos metros
 * sacaría el CRM de ellas.
 *
 * Existe porque el panel de WordPress enseña también lo que el montador de DTF
 * pinta con su propio HTML, y eso no llega por la API. Para saber dónde guarda
 * la longitud del trabajo hay que mirar la respuesta real.
 *
 * Solo pide a WooCommerce las líneas (`_fields`): ni nombres, ni direcciones,
 * ni notas del cliente. Y de cada dato de la línea devuelve su descripción
 * (ver describirMetaWoo), no su valor, salvo que sea una medida o un precio.
 */
export const diagnosticoLineasWoo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid(),
        numero: z.string().trim().min(1, "Escribe el número del pedido"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const supabaseAdmin = adminComoUsuario(context.userId);

    // La misma comprobación que la sincronización: de la tienda o administrador.
    if (!(await esMiembroTienda(supabaseAdmin, context.userId, data.tienda_id))) {
      throw new Error("Sin acceso a esta tienda");
    }

    const { data: tienda } = await supabaseAdmin
      .from("tiendas")
      .select("woo_url")
      .eq("id", data.tienda_id)
      .maybeSingle();
    if (!tienda?.woo_url) throw new Error("Esta tienda no tiene URL de WooCommerce");
    const creds = await leerCredencialesWoo(supabaseAdmin, data.tienda_id);
    if (!creds) throw new Error("Esta tienda no tiene credenciales de WooCommerce guardadas");

    const { data: pedido } = await tabla(supabaseAdmin, "pedidos")
      .select("id, woo_order_id")
      .eq("tienda_id", data.tienda_id)
      .eq("numero", data.numero)
      .maybeSingle();
    if (!pedido?.woo_order_id) {
      throw new Error(`No hay ningún pedido ${data.numero} de WooCommerce en esta tienda`);
    }

    const base = tienda.woo_url.replace(/\/$/, "");
    const r = await fetch(
      `${base}/wp-json/wc/v3/orders/${pedido.woo_order_id}?_fields=id,number,line_items`,
      { headers: { Authorization: autorizacionWoo(creds), Accept: "application/json" } },
    );
    if (!r.ok) throw new Error(`WooCommerce respondió ${r.status}`);
    const o = (await r.json()) as { number?: unknown; line_items?: any[] };

    const [precioMetro, productos] = await Promise.all([
      precioMetroDeEmpresa(supabaseAdmin, await empresaDeTienda(supabaseAdmin, data.tienda_id)),
      catalogoDeLaTienda(supabaseAdmin, data.tienda_id),
    ]);
    return {
      numero: String(o.number ?? data.numero),
      precio_metro: precioMetro,
      lineas: (o.line_items ?? []).map((li) => {
        const metas: MetaWoo[] = Array.isArray(li.meta_data) ? li.meta_data : [];
        return {
          nombre: String(li.name ?? ""),
          cantidad: Number(li.quantity ?? 0),
          subtotal: Number(li.subtotal ?? 0),
          metas: metas.map(describirMetaWoo),
          // Lo que guardaría hoy la sincronización.
          linea: opcionesDeLineaWoo(li, productos.get(Number(li.product_id))).linea,
          calculo: medirLineaWoo(
            li,
            precioMetro,
            opcionesDeLineaWoo(li, productos.get(Number(li.product_id))),
          ),
        };
      }),
    };
  });

/**
 * Recupera el envío de los pedidos de WooCommerce sincronizados antes de que
 * se guardara (F1, 7-10-2026): esos se quedaron con `envio` a 0 aunque el
 * cliente pagara portes, y el envío iba escondido dentro de la base. Sin él,
 * la facturación bruta de los meses viejos lleva los portes y la de los nuevos
 * no, y no se pueden comparar.
 *
 * Se hace de cien en cien (una llamada a WooCommerce cada vez) y la pantalla la
 * repite con `desde` hasta que no quedan. Solo toca pedidos con el envío a 0 y
 * solo les pone lo que dice WooCommerce: se puede repetir sin estropear nada.
 */
export const recuperarEnviosWoo = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid(),
        /** El último woo_order_id revisado: se sigue a partir de ahí. */
        desde: z.number().int().nonnegative().default(0),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const supabaseAdmin = adminComoUsuario(context.userId);

    // La misma comprobación que la sincronización: de la tienda o administrador.
    if (!(await esMiembroTienda(supabaseAdmin, context.userId, data.tienda_id))) {
      throw new Error("Sin acceso a esta tienda");
    }

    const { data: tienda } = await supabaseAdmin
      .from("tiendas")
      .select("woo_url")
      .eq("id", data.tienda_id)
      .maybeSingle();
    if (!tienda?.woo_url) throw new Error("Esta tienda no tiene URL de WooCommerce");
    const creds = await leerCredencialesWoo(supabaseAdmin, data.tienda_id);
    if (!creds) throw new Error("Esta tienda no tiene credenciales de WooCommerce guardadas");

    const { data: filas, error } = await tabla(supabaseAdmin, "pedidos")
      .select("id, woo_order_id")
      .eq("tienda_id", data.tienda_id)
      .eq("envio", 0)
      .not("woo_order_id", "is", null)
      .gt("woo_order_id", data.desde)
      .order("woo_order_id")
      .limit(100);
    if (error) throw new Error(error.message);
    const pedidos = (filas ?? []) as { id: string; woo_order_id: number }[];
    if (pedidos.length === 0) return { revisados: 0, actualizados: 0, siguiente: null };

    const base = tienda.woo_url.replace(/\/$/, "");
    const ids = pedidos.map((p) => p.woo_order_id).join(",");
    const r = await fetch(
      `${base}/wp-json/wc/v3/orders?include=${ids}&per_page=100&status=any&_fields=id,shipping_total`,
      { headers: { Authorization: autorizacionWoo(creds), Accept: "application/json" } },
    );
    if (!r.ok) throw new Error(`WooCommerce respondió ${r.status}`);
    const ordenes = (await r.json()) as { id: number; shipping_total?: string | number | null }[];
    const envioDe = new Map(ordenes.map((o) => [Number(o.id), importesPedidoWoo(o).envio]));

    let actualizados = 0;
    for (const p of pedidos) {
      const envio = envioDe.get(Number(p.woo_order_id)) ?? 0;
      if (envio <= 0) continue;
      const { error: uErr } = await tabla(supabaseAdmin, "pedidos")
        .update({ envio })
        .eq("id", p.id)
        .eq("envio", 0);
      if (uErr) throw new Error(uErr.message);
      actualizados++;
    }
    return {
      revisados: pedidos.length,
      actualizados,
      siguiente: pedidos.length === 100 ? pedidos[pedidos.length - 1].woo_order_id : null,
    };
  });

/**
 * Recupera el recargo de equivalencia de los pedidos de WooCommerce
 * sincronizados antes de que se leyera (18-11-2026): esos se quedaron sin la
 * etiqueta «R.E» y con el recargo mezclado en el IVA. La sincronización ya lo
 * pone cuando vuelve a traer un pedido, pero un pedido que no cambia en la web
 * no vuelve.
 *
 * Pide a WooCommerce solo los impuestos (`tax_lines`) de cien pedidos cada
 * vez; la pantalla la repite con `desde` hasta que `siguiente` vuelve nulo.
 * Solo escribe donde cambia algo, y pone lo que dice WooCommerce: repetirlo no
 * estropea nada. No toca líneas, importes ni documentos ya emitidos.
 */
export const recuperarRecargosWoo = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid(),
        /** El último woo_order_id revisado: se sigue a partir de ahí. */
        desde: z.number().int().nonnegative().default(0),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const supabaseAdmin = adminComoUsuario(context.userId);

    // La misma comprobación que la sincronización: de la tienda o administrador.
    if (!(await esMiembroTienda(supabaseAdmin, context.userId, data.tienda_id))) {
      throw new Error("Sin acceso a esta tienda");
    }

    const { data: tienda } = await supabaseAdmin
      .from("tiendas")
      .select("woo_url")
      .eq("id", data.tienda_id)
      .maybeSingle();
    if (!tienda?.woo_url) throw new Error("Esta tienda no tiene URL de WooCommerce");
    const creds = await leerCredencialesWoo(supabaseAdmin, data.tienda_id);
    if (!creds) throw new Error("Esta tienda no tiene credenciales de WooCommerce guardadas");

    const { data: filas, error } = await tabla(supabaseAdmin, "pedidos")
      .select("id, numero, woo_order_id, recargo_equivalencia, recargo")
      .eq("tienda_id", data.tienda_id)
      .not("woo_order_id", "is", null)
      .gt("woo_order_id", data.desde)
      .order("woo_order_id")
      .limit(100);
    if (error) {
      throw new Error(
        /recargo/.test(error.message)
          ? "Falta aplicar la migración del recargo de equivalencia en la base de datos"
          : error.message,
      );
    }
    const pedidos = (filas ?? []) as {
      id: string;
      numero: string | null;
      woo_order_id: number;
      recargo_equivalencia: boolean | null;
      recargo: number | string | null;
    }[];
    if (pedidos.length === 0) {
      return { revisados: 0, actualizados: 0, con_recargo: [] as string[], siguiente: null };
    }

    const base = tienda.woo_url.replace(/\/$/, "");
    const ids = pedidos.map((p) => p.woo_order_id).join(",");
    const r = await fetch(
      `${base}/wp-json/wc/v3/orders?include=${ids}&per_page=100&status=any&_fields=id,tax_lines`,
      { headers: { Authorization: autorizacionWoo(creds), Accept: "application/json" } },
    );
    if (!r.ok) throw new Error(`WooCommerce respondió ${r.status}`);
    const ordenes = (await r.json()) as { id: number; tax_lines?: ImpuestoPedidoWoo[] | null }[];
    const recargoDe = new Map(ordenes.map((o) => [Number(o.id), recargoPedidoWoo(o)]));

    let actualizados = 0;
    const conRecargo: string[] = [];
    for (const p of pedidos) {
      // Un pedido que ya no está en WooCommerce se deja como está.
      if (!recargoDe.has(Number(p.woo_order_id))) continue;
      const recargo = recargoDe.get(Number(p.woo_order_id)) ?? 0;
      const lleva = recargo !== 0;
      if (lleva) conRecargo.push(p.numero ?? String(p.woo_order_id));
      if (p.recargo_equivalencia === lleva && Number(p.recargo ?? 0) === recargo) continue;
      const { error: uErr } = await tabla(supabaseAdmin, "pedidos")
        .update({ recargo_equivalencia: lleva, recargo })
        .eq("id", p.id);
      if (uErr) throw new Error(uErr.message);
      actualizados++;
    }
    return {
      revisados: pedidos.length,
      actualizados,
      con_recargo: conRecargo,
      siguiente: pedidos.length === 100 ? pedidos[pedidos.length - 1].woo_order_id : null,
    };
  });

/**
 * Recupera el método de envío («Envío 24h», «Urgente 14h»…) de los pedidos de
 * WooCommerce sincronizados antes de que se guardara (7-12-2026). La
 * sincronización ya lo pone cuando vuelve a traer un pedido, pero un pedido
 * que no cambia en la web no vuelve.
 *
 * Pide a WooCommerce solo las líneas de envío (`shipping_lines`) de cien
 * pedidos cada vez; la pantalla la repite con `desde` hasta que `siguiente`
 * vuelve nulo. Solo escribe donde cambia algo y pone lo que dice WooCommerce:
 * repetirlo no estropea nada. No toca importes ni documentos.
 */
export const recuperarMetodosEnvioWoo = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid(),
        /** El último woo_order_id revisado: se sigue a partir de ahí. */
        desde: z.number().int().nonnegative().default(0),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const supabaseAdmin = adminComoUsuario(context.userId);

    // La misma comprobación que la sincronización: de la tienda o administrador.
    if (!(await esMiembroTienda(supabaseAdmin, context.userId, data.tienda_id))) {
      throw new Error("Sin acceso a esta tienda");
    }

    const { data: tienda } = await supabaseAdmin
      .from("tiendas")
      .select("woo_url")
      .eq("id", data.tienda_id)
      .maybeSingle();
    if (!tienda?.woo_url) throw new Error("Esta tienda no tiene URL de WooCommerce");
    const creds = await leerCredencialesWoo(supabaseAdmin, data.tienda_id);
    if (!creds) throw new Error("Esta tienda no tiene credenciales de WooCommerce guardadas");

    const { data: filas, error } = await tabla(supabaseAdmin, "pedidos")
      .select("id, woo_order_id, metodo_envio")
      .eq("tienda_id", data.tienda_id)
      .not("woo_order_id", "is", null)
      .gt("woo_order_id", data.desde)
      .order("woo_order_id")
      .limit(100);
    if (error) {
      throw new Error(
        /metodo_envio/.test(error.message)
          ? "Falta aplicar la migración del método de envío en la base de datos"
          : error.message,
      );
    }
    const pedidos = (filas ?? []) as {
      id: string;
      woo_order_id: number;
      metodo_envio: string | null;
    }[];
    if (pedidos.length === 0) return { revisados: 0, actualizados: 0, siguiente: null };

    const base = tienda.woo_url.replace(/\/$/, "");
    const ids = pedidos.map((p) => p.woo_order_id).join(",");
    const r = await fetch(
      `${base}/wp-json/wc/v3/orders?include=${ids}&per_page=100&status=any&_fields=id,shipping_lines`,
      { headers: { Authorization: autorizacionWoo(creds), Accept: "application/json" } },
    );
    if (!r.ok) throw new Error(`WooCommerce respondió ${r.status}`);
    const ordenes = (await r.json()) as {
      id: number;
      shipping_lines?: EnvioPedidoWoo[] | null;
    }[];
    const metodoDe = new Map(ordenes.map((o) => [Number(o.id), metodoEnvioWoo(o)]));

    let actualizados = 0;
    for (const p of pedidos) {
      // Un pedido que ya no está en WooCommerce se deja como está.
      if (!metodoDe.has(Number(p.woo_order_id))) continue;
      const metodo = metodoDe.get(Number(p.woo_order_id)) ?? null;
      if ((p.metodo_envio ?? null) === metodo) continue;
      const { error: uErr } = await tabla(supabaseAdmin, "pedidos")
        .update({ metodo_envio: metodo })
        .eq("id", p.id);
      if (uErr) throw new Error(uErr.message);
      actualizados++;
    }
    return {
      revisados: pedidos.length,
      actualizados,
      siguiente: pedidos.length === 100 ? pedidos[pedidos.length - 1].woo_order_id : null,
    };
  });

/**
 * Corrige la fecha de los reembolsos de WooCommerce guardados antes de leerla
 * (se quedaron con la de la sincronización). La sincronización ya la corrige
 * cuando vuelve a traer un pedido, pero un pedido que no cambia no vuelve:
 * esto la pide a WooCommerce para todos, de 30 reembolsos en 30 (la pantalla
 * llama con `desde` hasta que `siguiente` vuelve nulo). Repetirlo no cambia
 * nada: solo escribe la fecha si es distinta.
 */
export const recuperarFechasReembolsosWoo = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid(),
        /** El último woo_refund_id revisado: se sigue a partir de ahí. */
        desde: z.number().int().nonnegative().default(0),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const supabaseAdmin = adminComoUsuario(context.userId);

    // La misma comprobación que la sincronización: de la tienda o administrador.
    if (!(await esMiembroTienda(supabaseAdmin, context.userId, data.tienda_id))) {
      throw new Error("Sin acceso a esta tienda");
    }

    const { data: tienda } = await supabaseAdmin
      .from("tiendas")
      .select("woo_url")
      .eq("id", data.tienda_id)
      .maybeSingle();
    if (!tienda?.woo_url) throw new Error("Esta tienda no tiene URL de WooCommerce");
    const creds = await leerCredencialesWoo(supabaseAdmin, data.tienda_id);
    if (!creds) throw new Error("Esta tienda no tiene credenciales de WooCommerce guardadas");

    const POR_TANDA = 30;
    const { data: filas, error } = await tabla(supabaseAdmin, "pedido_devoluciones")
      .select("id, woo_refund_id, fecha, pedidos(woo_order_id)")
      .eq("tienda_id", data.tienda_id)
      .not("woo_refund_id", "is", null)
      .gt("woo_refund_id", data.desde)
      .order("woo_refund_id")
      .limit(POR_TANDA);
    if (error) throw new Error(error.message);
    const devoluciones = (filas ?? []) as {
      id: string;
      woo_refund_id: number;
      fecha: string | null;
      pedidos: { woo_order_id: number | null } | null;
    }[];
    if (devoluciones.length === 0) return { revisados: 0, actualizados: 0, siguiente: null };

    const base = tienda.woo_url.replace(/\/$/, "");
    const headers = { Authorization: autorizacionWoo(creds), Accept: "application/json" };
    const pedidosWoo = [
      ...new Set(
        devoluciones
          .map((d) => Number(d.pedidos?.woo_order_id))
          .filter((n) => Number.isFinite(n) && n > 0),
      ),
    ];
    const fechaDe = new Map<number, string>();
    for (const wooId of pedidosWoo) {
      const r = await fetch(
        urlWoo(base, `orders/${wooId}/refunds`, {
          per_page: "100",
          _fields: "id,date_created,date_created_gmt",
        }),
        { headers },
      );
      // Un pedido borrado en WooCommerce no tiene reembolsos que leer: se salta.
      if (r.status === 404) continue;
      if (!r.ok) throw new Error(`WooCommerce respondió ${r.status}`);
      const lista = (await r.json()) as ReembolsoDetalleWoo[];
      for (const rf of Array.isArray(lista) ? lista : []) {
        const f = fechaGmtWoo(rf?.date_created_gmt);
        if (rf?.id != null && f) fechaDe.set(Number(rf.id), f);
      }
    }

    let actualizados = 0;
    for (const d of devoluciones) {
      const fecha = fechaDe.get(Number(d.woo_refund_id));
      if (!fecha) continue;
      if (d.fecha && Date.parse(d.fecha) === Date.parse(fecha)) continue;
      const { error: uErr } = await tabla(supabaseAdmin, "pedido_devoluciones")
        .update({ fecha })
        .eq("id", d.id);
      if (uErr) throw new Error(uErr.message);
      actualizados++;
    }
    return {
      revisados: devoluciones.length,
      actualizados,
      siguiente:
        devoluciones.length === POR_TANDA
          ? devoluciones[devoluciones.length - 1].woo_refund_id
          : null,
    };
  });

/**
 * Recupera de WooCommerce la fecha de completado de los pedidos ya enviados o
 * entregados que no la tienen (los anteriores a guardar realizado_en). Va por
 * tandas de 100, como recuperarEnviosWoo: la pantalla llama con `desde` hasta
 * que `siguiente` vuelve nulo. Nunca pisa una fecha que ya haya: solo rellena
 * huecos, y la base no deja tocar una corregida a mano.
 */
export const recuperarRealizadoWoo = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid(),
        desde: z.number().int().nonnegative().default(0),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const supabaseAdmin = adminComoUsuario(context.userId);

    if (!(await esAdminActivo(supabaseAdmin, context.userId))) {
      throw new Error("Solo un administrador puede recuperar las fechas");
    }

    const { data: tienda } = await supabaseAdmin
      .from("tiendas")
      .select("woo_url")
      .eq("id", data.tienda_id)
      .maybeSingle();
    if (!tienda?.woo_url) return { revisados: 0, actualizados: 0, siguiente: null };
    const creds = await leerCredencialesWoo(supabaseAdmin, data.tienda_id);
    if (!creds) return { revisados: 0, actualizados: 0, siguiente: null };

    const { data: filas, error } = await tabla(supabaseAdmin, "pedidos")
      .select("id, woo_order_id")
      .eq("tienda_id", data.tienda_id)
      .in("estado", ["enviado", "entregado", "cancelado"])
      .is("realizado_en", null)
      .not("woo_order_id", "is", null)
      .gt("woo_order_id", data.desde)
      .order("woo_order_id")
      .limit(100);
    if (error) throw new Error(error.message);
    const pedidos = (filas ?? []) as { id: string; woo_order_id: number }[];
    if (pedidos.length === 0) return { revisados: 0, actualizados: 0, siguiente: null };

    const base = tienda.woo_url.replace(/\/$/, "");
    const ids = pedidos.map((p) => p.woo_order_id).join(",");
    const r = await fetch(
      `${base}/wp-json/wc/v3/orders?include=${ids}&per_page=100&status=any&_fields=id,date_completed_gmt`,
      { headers: { Authorization: autorizacionWoo(creds), Accept: "application/json" } },
    );
    if (!r.ok) throw new Error(`WooCommerce respondió ${r.status}`);
    const ordenes = (await r.json()) as { id: number; date_completed_gmt?: string | null }[];
    const fechaDe = new Map(ordenes.map((o) => [Number(o.id), fechaGmtWoo(o.date_completed_gmt)]));

    let actualizados = 0;
    for (const p of pedidos) {
      const realizado_en = fechaDe.get(Number(p.woo_order_id));
      if (!realizado_en) continue;
      const { error: uErr } = await tabla(supabaseAdmin, "pedidos")
        .update({ realizado_en })
        .eq("id", p.id)
        .is("realizado_en", null);
      if (uErr) throw new Error(uErr.message);
      actualizados++;
    }
    return {
      revisados: pedidos.length,
      actualizados,
      siguiente: pedidos.length === 100 ? pedidos[pedidos.length - 1].woo_order_id : null,
    };
  });
