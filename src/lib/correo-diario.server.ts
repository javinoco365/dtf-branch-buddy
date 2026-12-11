/**
 * El correo diario: lee el día, calcula las cifras y lo manda.
 *
 * SOLO SERVIDOR. Lee con la clave de servicio (salta la RLS), así que solo se
 * llama desde la ruta /api/correo-diario, después de comprobar su secreto. No
 * escribe nada en la base: solo lee y envía.
 *
 * Configuración (variables de entorno del servidor):
 *   CORREO_DIARIO_SECRETO   obligatoria: la clave que tiene que traer la llamada.
 *   CORREO_DIARIO_PARA      a quién se manda; varias separadas por comas.
 *                           Sin ella, a PARA_POR_DEFECTO.
 *   CORREO_DIARIO_TIENDA_ID de qué tienda se toman el remitente y el servidor de
 *                           correo. Sin ella, la primera con remitente.
 *   CORREO_DIARIO_PANEL     enlace a Gerencia que se pone al pie (opcional).
 */

import { sumarDias } from "@/dominio/agenda";
import {
  ESTADOS_ABIERTOS,
  NEGOCIO_TEXTIL,
  resumenCorreoDiario,
  type CobroCorreo,
  type CompraCorreo,
  type EntradaCorreoDiario,
  type GastoCajaCorreo,
  type PedidoTextilCorreo,
  type PedidoTiendaCorreo,
  type ResumenCorreoDiario,
} from "@/dominio/correo-diario";
import { tramoDeConsulta } from "@/dominio/dia-pedido";
import { enParalelo, leerTodas, PETICIONES_A_LA_VEZ, trozos } from "@/lib/paginar";
import { tabla } from "@/lib/rpc";
import {
  asuntoCorreoDiario,
  htmlCorreoDiario,
  textoCorreoDiario,
} from "@/lib/correo-diario-textos";
import { generarPdfCierreDiario } from "@/lib/pdf-cierre-diario";

/** A quién va si no se dice otra cosa: Javier. */
export const PARA_POR_DEFECTO = "javiernovoacontreras@gmail.com";

const CAMPOS_PEDIDO =
  "id, tienda_id, origen, estado, fecha_pedido, realizado_en, subtotal, iva, envio, total, metros_total, metros_uv, bruta_uv";
const CAMPOS_TEXTIL = "id, fecha, estado, realizado_en, subtotal, iva, envio, total";
const CAMPOS_COMPRA =
  "id, proveedor, categoria, estado, estado_pago, fecha_pago, borrada_en, tipo_documento, proforma_id, liquido, total";

type Respuesta<T> = { data: T[] | null; error: { message: string } | null };

function comprobar<T>(r: Respuesta<T>, que: string): T[] {
  if (r.error) throw new Error(`No se ha podido leer ${que}: ${r.error.message}`);
  return r.data ?? [];
}

/** Junta varias lecturas de la misma tabla sin repetir filas. */
function unicos<T extends { id: string }>(...listas: T[][]): T[] {
  return [...new Map(listas.flat().map((f) => [f.id, f])).values()];
}

type Tienda = {
  id: string;
  nombre: string;
  correo_remitente_nombre: string | null;
  correo_remitente_email: string | null;
};

/** Todo lo que hace falta para el resumen de un día. */
export async function leerDia(
  cliente: unknown,
  dia: string,
  tiendas: Tienda[],
): Promise<EntradaCorreoDiario> {
  const tramo = tramoDeConsulta(dia, dia);
  const diaAntes = sumarDias(dia, -1);
  const diaDespues = sumarDias(dia, 1);

  const pedidos = () => tabla(cliente, "pedidos").select(CAMPOS_PEDIDO);
  const textil = () => tabla(cliente, "textil_pedidos").select(CAMPOS_TEXTIL);

  const [delDia, realizados, abiertos, textilDelDia, textilRealizados, textilAbiertos] =
    await Promise.all([
      leerTodas<PedidoTiendaCorreo>((a, b) =>
        pedidos()
          .gte("fecha_pedido", tramo.desde)
          .lt("fecha_pedido", tramo.hasta)
          .order("id")
          .range(a, b),
      ),
      leerTodas<PedidoTiendaCorreo>((a, b) =>
        pedidos()
          .gte("realizado_en", tramo.desde)
          .lt("realizado_en", tramo.hasta)
          .order("id")
          .range(a, b),
      ),
      leerTodas<PedidoTiendaCorreo>((a, b) =>
        pedidos().in("estado", ESTADOS_ABIERTOS).order("id").range(a, b),
      ),
      leerTodas<PedidoTextilCorreo>((a, b) =>
        textil().gte("fecha", diaAntes).lte("fecha", diaDespues).order("id").range(a, b),
      ),
      leerTodas<PedidoTextilCorreo>((a, b) =>
        textil()
          .gte("realizado_en", tramo.desde)
          .lt("realizado_en", tramo.hasta)
          .order("id")
          .range(a, b),
      ),
      leerTodas<PedidoTextilCorreo>((a, b) =>
        textil().in("estado", ESTADOS_ABIERTOS).order("id").range(a, b),
      ),
    ]);

  // Cobros: los del día, con la tienda de su pedido.
  type FilaCobro = {
    id: string;
    fecha: string;
    importe: number | string;
    metodo: string;
    pedido_id: string | null;
    textil_pedido_id: string | null;
  };
  const filasCobro = comprobar(
    await leerTodas<FilaCobro>((a, b) =>
      tabla(cliente, "cobros")
        .select("id, fecha, importe, metodo, pedido_id, textil_pedido_id")
        .eq("fecha", dia)
        .order("id")
        .range(a, b),
    ),
    "los cobros",
  );
  const tiendaDe = new Map<string, string>();
  const idsPedido = [
    ...new Set(filasCobro.map((c) => c.pedido_id).filter((x): x is string => !!x)),
  ];
  const lecturas = await enParalelo(
    trozos(idsPedido),
    PETICIONES_A_LA_VEZ,
    async (trozo) =>
      (await tabla(cliente, "pedidos").select("id, tienda_id").in("id", trozo)) as Respuesta<{
        id: string;
        tienda_id: string;
      }>,
  );
  for (const r of lecturas)
    for (const p of comprobar(r, "las tiendas de los cobros")) tiendaDe.set(p.id, p.tienda_id);
  const cobros: CobroCorreo[] = filasCobro.map((c) => ({
    fecha: c.fecha,
    importe: c.importe,
    metodo: c.metodo,
    negocio: c.textil_pedido_id
      ? NEGOCIO_TEXTIL
      : c.pedido_id
        ? (tiendaDe.get(c.pedido_id) ?? null)
        : null,
  }));

  // Compras pagadas ese día, y las facturas casadas con las proformas de entre
  // ellas (para no contar el mismo pago dos veces).
  const comprasDia = comprobar(
    await leerTodas<CompraCorreo>((a, b) =>
      tabla(cliente, "textil_compras")
        .select(CAMPOS_COMPRA)
        .eq("fecha_pago", dia)
        .order("id")
        .range(a, b),
    ),
    "las compras",
  );
  const proformas = comprasDia.filter((c) => c.tipo_documento === "proforma").map((c) => c.id);
  const casadas: CompraCorreo[] = [];
  if (proformas.length) {
    const r = await enParalelo(
      trozos(proformas),
      PETICIONES_A_LA_VEZ,
      async (trozo) =>
        (await tabla(cliente, "textil_compras")
          .select(CAMPOS_COMPRA)
          .in("proforma_id", trozo)) as Respuesta<CompraCorreo>,
    );
    for (const x of r) casadas.push(...comprobar(x, "las facturas casadas"));
  }

  const caja = comprobar(
    await leerTodas<{
      id: string;
      fecha: string;
      categoria: string;
      concepto_nombre: string;
      importe: number | string;
    }>((a, b) =>
      tabla(cliente, "caja_movimientos")
        .select("id, fecha, categoria, concepto_nombre, importe")
        .eq("fecha", dia)
        .order("id")
        .range(a, b),
    ),
    "la caja",
  ).map<GastoCajaCorreo>((m) => ({
    fecha: m.fecha,
    categoria: m.categoria,
    concepto: m.concepto_nombre,
    importe: m.importe,
  }));

  return {
    dia,
    negocios: tiendas.map((t) => ({ id: t.id, nombre: t.nombre })),
    pedidos: unicos(
      comprobar(delDia, "los pedidos del día"),
      comprobar(realizados, "los pedidos realizados"),
      comprobar(abiertos, "los pedidos en curso"),
    ),
    pedidosTextil: unicos(
      comprobar(textilDelDia, "los pedidos textil del día"),
      comprobar(textilRealizados, "los pedidos textil realizados"),
      comprobar(textilAbiertos, "los pedidos textil en curso"),
    ),
    cobros,
    // La factura casada vale solo para saber qué proforma ya tiene factura; si
    // su pago es de otro día, comprasPagadasEnDia la deja fuera por la fecha.
    compras: unicos(comprasDia, casadas),
    caja,
  };
}

export async function leerTiendas(cliente: unknown): Promise<Tienda[]> {
  const r = (await tabla(cliente, "tiendas")
    .select("id, nombre, correo_remitente_nombre, correo_remitente_email")
    .order("nombre")) as Respuesta<Tienda>;
  return comprobar(r, "las tiendas");
}

export type Calculo = { resumen: ResumenCorreoDiario; anterior: ResumenCorreoDiario };

/** El resumen del día y el del mismo día de la semana anterior, para comparar. */
export async function calcularCorreoDiario(
  cliente: unknown,
  dia: string,
): Promise<Calculo & { tiendas: Tienda[] }> {
  const tiendas = await leerTiendas(cliente);
  const [hoy, haceSiete] = await Promise.all([
    leerDia(cliente, dia, tiendas),
    leerDia(cliente, sumarDias(dia, -7), tiendas),
  ]);
  // Lo «en curso» de hace siete días es el de hoy (se lee el estado actual):
  // no se usa en la comparación.
  return { resumen: resumenCorreoDiario(hoy), anterior: resumenCorreoDiario(haceSiete), tiendas };
}

/** Para revisar sin mandar nada: el cuerpo del correo o el PDF. */
export async function vistaCorreoDiario(
  cliente: unknown,
  dia: string,
  que: "html" | "pdf",
): Promise<Response> {
  const { resumen, anterior } = await calcularCorreoDiario(cliente, dia);
  if (que === "pdf") {
    const pdf = await generarPdfCierreDiario(resumen, anterior);
    return new Response(new Blob([pdf as Uint8Array<ArrayBuffer>], { type: "application/pdf" }), {
      headers: { "content-type": "application/pdf", "cache-control": "no-store" },
    });
  }
  return new Response(
    htmlCorreoDiario(resumen, anterior, process.env.CORREO_DIARIO_PANEL?.trim() || undefined),
    {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    },
  );
}

export function destinatarios(): string[] {
  const lista = (process.env.CORREO_DIARIO_PARA ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return lista.length ? lista : [PARA_POR_DEFECTO];
}

export type ResultadoEnvio =
  | { estado: "enviado"; dia: string; para: string[]; asunto: string }
  | { estado: "fallido"; dia: string; motivo: string };

/** Calcula el día y lo manda. No lanza: devuelve el motivo si algo falla. */
export async function enviarCorreoDiario(cliente: unknown, dia: string): Promise<ResultadoEnvio> {
  try {
    const { resumen, anterior, tiendas } = await calcularCorreoDiario(cliente, dia);

    const idElegida = process.env.CORREO_DIARIO_TIENDA_ID?.trim();
    const tienda = idElegida
      ? tiendas.find((t) => t.id === idElegida)
      : tiendas.find((t) => t.correo_remitente_email);
    if (!tienda?.correo_remitente_email) {
      return {
        estado: "fallido",
        dia,
        motivo: "Ninguna tienda tiene remitente de correo. Ponlo en los Ajustes de la tienda.",
      };
    }
    // Dinámica, como en el resto: smtp-credenciales se importa así en todas partes.
    const { leerCredencialesSmtp } = await import("./smtp-credenciales");
    const credenciales = await leerCredencialesSmtp(cliente, tienda.id);

    const remitente = tienda.correo_remitente_nombre
      ? `${tienda.correo_remitente_nombre} <${tienda.correo_remitente_email}>`
      : tienda.correo_remitente_email;
    const para = destinatarios();
    const asunto = asuntoCorreoDiario(resumen);
    const panel = process.env.CORREO_DIARIO_PANEL?.trim() || undefined;

    const pdf = await generarPdfCierreDiario(resumen, anterior);

    const { enviarCorreo } = await import("./correo.server");
    const r = await enviarCorreo(
      {
        de: remitente,
        para: para.join(", "),
        asunto,
        texto: textoCorreoDiario(resumen, anterior),
        html: htmlCorreoDiario(resumen, anterior, panel),
        adjuntos: [
          { nombre: `Cierre del dia ${dia}.pdf`, contenido: pdf, tipo: "application/pdf" },
        ],
      },
      credenciales,
    );
    if (!r.ok) return { estado: "fallido", dia, motivo: r.error };
    return { estado: "enviado", dia, para, asunto };
  } catch (e) {
    return { estado: "fallido", dia, motivo: e instanceof Error ? e.message : String(e) };
  }
}
