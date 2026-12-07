import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { exigeAdmin, exigeBorrar, exigeEscribir } from "./permisos-middleware";
import { leerMiNivel } from "./nivel-sesion";
import { puede } from "@/dominio/permisos";
import { emitirConMetodoPago, faltaLaTabla, llamarRpc, tabla } from "./rpc";
import { esMiembroTienda, exigirMiembroEmpresa, exigirMiembroTienda } from "./acceso";
import { leerTodas, trozos } from "./paginar";
import { leerPorIds } from "./leer-por-ids";
import { generarFacturaPDF, type FacturaPDFData } from "@/lib/pdf-factura";
import { estiloFactura } from "@/lib/pdf-factura-estilo";
import { referenciaFactura } from "@/lib/format";
import { CACHE_PDF, rutaPdfGuardada, rutaPdfTienda, rutaPdfVersion } from "@/lib/rutas-pdf";
// El dominio se importa aquí arriba y no con await import() dentro de cada
// función: un módulo que se carga de las dos formas obliga al empaquetador a
// generar un auxiliar que acabó en el arranque del servidor, en una
// importación circular que tiró el panel entero en producción («This page
// didn't load»). Son módulos puros y pequeños: no hay nada que ganar
// cargándolos a demanda.
import {
  direccionCompleta,
  lineasDeDevoluciones,
  lineasDescuentoPedido,
  lineasDesdePedido,
  receptorDesdePedido,
  totalDevuelto,
  type DevolucionParaDocumento,
} from "@/dominio/factura-desde-pedido";
import { diaEnEspana, fechaFacturaElegida } from "@/dominio/fecha-documento";
import { fechaDeEdicion } from "@/dominio/editar-factura";
import {
  diaDelPedido,
  ordenarPedidos,
  pedidoEnDias,
  tramoDeConsulta,
  type FechaPedido,
} from "@/dominio/dia-pedido";
import { calcularTotales } from "@/dominio/importes";
import { emisorParaVistaPrevia } from "@/lib/pdf-factura-estilo";
import {
  LIMITES_TICKET,
  clasificarParaTickets,
  decidirDocumento,
  documentoVigente,
  esTipoFiscal,
  estaCobrado,
  explicarDecision,
} from "@/dominio/tickets";

// El cliente de servicio, sin tipar de más: types.ts no conoce varias de estas tablas.
type Sb = any;

/**
 * Lo que hace falta para imprimir una factura o un ticket de tienda, sacado
 * de lo que se congeló al emitir. Comprueba antes que quien lo pide es de la
 * tienda.
 */
async function leerDatosPdfFactura(supabaseAdmin: Sb, facturaId: string, userId: string) {
  const data = { factura_id: facturaId };
  const { data: factura, error: fErr } = await tabla(supabaseAdmin, "facturas")
    .select(
      "id, tienda_id, estado, serie, numero, tipo, fecha, desglose_iva, receptor_snapshot, fecha_vencimiento, base_imponible, iva_total, total, notas, cliente_nombre, cliente_nif, cliente_direccion, emisor_nombre, emisor_cif, emisor_direccion, ejercicio, emisor_snapshot, pdf_url",
    )
    .eq("id", data.factura_id)
    .maybeSingle();
  if (fErr || !factura) throw new Error("Factura no encontrada");

  // Comprobar acceso a la tienda
  if (!(await esMiembroTienda(supabaseAdmin, userId, factura.tienda_id))) {
    throw new Error("Sin acceso a esta factura");
  }

  const { data: items } = await supabaseAdmin
    .from("factura_items")
    .select("descripcion, cantidad, unidad, precio_unitario, iva_rate, subtotal, iva, total")
    .eq("factura_id", factura.id);

  // Respaldo cuando la factura no tiene snapshot de emisor. Sale de empresas,
  // que es de donde emitir_factura() congela el emisor: leer de otro sitio es
  // arriesgarse a imprimir unos datos fiscales distintos de los emitidos.
  const { data: empresa } = await tabla(supabaseAdmin, "empresas")
    .select("razon_social, cif, direccion, codigo_postal, ciudad, provincia, pais")
    .eq("activa", true)
    .order("created_at")
    .limit(1)
    .maybeSingle();
  const empresaDireccion =
    [
      empresa?.direccion,
      [empresa?.codigo_postal, empresa?.ciudad].filter(Boolean).join(" "),
      empresa?.provincia,
      empresa?.pais,
    ]
      .map((s) => (typeof s === "string" ? s.trim() : ""))
      .filter(Boolean)
      .join(", ") || "";

  const emisorNombre =
    (factura.emisor_nombre && factura.emisor_nombre.trim()) || empresa?.razon_social || "";
  const emisorCif = (factura.emisor_cif && factura.emisor_cif.trim()) || empresa?.cif || "";
  const emisorDireccion =
    (factura.emisor_direccion && factura.emisor_direccion.trim()) || empresaDireccion;

  // La imagen (colores, logo, método de pago) es la de hoy, de la plantilla de
  // la tienda y de Ajustes > Empresa: así se pueden rehacer los PDF con el
  // diseño nuevo. Lo fiscal sigue saliendo de lo congelado. El logo congelado
  // en el emisor queda de respaldo si ni la plantilla ni la tienda tienen.
  const logoEmitido = (factura.emisor_snapshot as { logo_url?: string } | null)?.logo_url ?? null;
  const { data: tienda } = await tabla(supabaseAdmin, "tiendas")
    .select("nombre, logo_url, color")
    .eq("id", factura.tienda_id)
    .maybeSingle();
  const estilo = await estiloFactura(
    supabaseAdmin,
    { ambito: "tienda", tiendaId: factura.tienda_id },
    {
      nombre: tienda?.nombre ?? null,
      logo_url: tienda?.logo_url || logoEmitido,
      color: tienda?.color ?? null,
    },
  );

  // El método de pago elegido al emitir (20261106100000); si no hay, el de
  // Ajustes > Empresa que trae el estilo. Aparte: sin la migración la columna
  // no existe y no puede tirar la lectura de la factura.
  const { data: pago } = await tabla(supabaseAdmin, "facturas")
    .select("metodo_pago")
    .eq("id", factura.id)
    .maybeSingle();
  const metodoPagoFactura = (pago?.metodo_pago as string | null | undefined)?.trim() || null;

  // El recargo de equivalencia congelado al emitir (20261120100000). Aparte,
  // como el método de pago: sin la migración las columnas no existen.
  const { data: recargo } = await tabla(supabaseAdmin, "facturas")
    .select("recargo_total, desglose_recargo")
    .eq("id", factura.id)
    .maybeSingle();

  const pdfData: FacturaPDFData = {
    desglose: Array.isArray(factura.desglose_iva)
      ? (factura.desglose_iva as { tipo: number; base: number; cuota: number }[]).map((r) => ({
          tipo: Number(r.tipo),
          base: Number(r.base),
          cuota: Number(r.cuota),
        }))
      : null,
    referencia: referenciaFactura(factura.serie, factura.ejercicio, factura.numero),
    // Un ticket dice lo que es: factura simplificada (RD 1619/2012 art. 7.2).
    titulo: factura.tipo === "simplificada" ? "FACTURA SIMPLIFICADA" : undefined,
    // Y lleva las líneas sin IVA y la suma Base / IVA / TOTAL.
    simplificada: factura.tipo === "simplificada",
    ...estilo,
    metodo_pago: metodoPagoFactura ?? estilo.metodo_pago,
    fecha: factura.fecha ?? new Date().toISOString(),
    fecha_vencimiento: factura.fecha_vencimiento,
    emisor: {
      nombre: emisorNombre,
      cif: emisorCif,
      direccion: emisorDireccion,
    },
    cliente: {
      nombre: factura.cliente_nombre ?? "",
      nif: factura.cliente_nif,
      direccion: factura.cliente_direccion,
    },
    items: ((items ?? []) as any[]).map((it) => ({
      descripcion: it.descripcion ?? "",
      cantidad: Number(it.cantidad ?? 0),
      unidad: it.unidad ?? "u",
      precio_unitario: Number(it.precio_unitario ?? 0),
      iva_rate: Number(it.iva_rate ?? 0),
      subtotal: Number(it.subtotal ?? 0),
      iva: Number(it.iva ?? 0),
      total: Number(it.total ?? 0),
    })),
    base_imponible: Number(factura.base_imponible ?? 0),
    iva_total: Number(factura.iva_total ?? 0),
    recargo_total: Number(recargo?.recargo_total ?? 0),
    desglose_recargo: Array.isArray(recargo?.desglose_recargo)
      ? (recargo.desglose_recargo as { tipo: number; base: number; cuota: number }[]).map((r) => ({
          tipo: Number(r.tipo),
          base: Number(r.base),
          cuota: Number(r.cuota),
        }))
      : null,
    total: Number(factura.total ?? 0),
    notas: factura.notas,
  };

  return { factura, pdfData };
}

/**
 * ¿El error de Storage es «ese fichero ya existe»? (409, «The resource already
 * exists»). Solo ese: un «no existe» o cualquier otro fallo no puede pasar por
 * «ya estaba guardado», o la fila apuntaría a un fichero que no hay.
 */
const yaExiste = (e: { message?: string; statusCode?: string | number } | null) =>
  !!e && (String(e.statusCode) === "409" || /already exists|duplicate/i.test(e.message ?? ""));

/**
 * Guarda el PDF A4 de una factura o ticket de tienda, si todavía no lo tiene.
 *
 * El primero que se guarda es el que vale y no se sobrescribe, salvo con
 * `reemplazar` (rehacerPdfsTienda: el mismo documento, con el diseño de hoy;
 * las cifras y los datos fiscales salen igual de lo congelado). En `pdf_url` queda la RUTA del
 * fichero, no una URL firmada: la URL caducaba al año y el botón dejaba de
 * abrir el PDF. Para abrirlo se firma la ruta en el momento.
 *
 * `sb` es el cliente de servicio con el autor puesto (adminComoUsuario).
 */
async function guardarPdfTienda(
  sb: Sb,
  facturaId: string,
  userId: string,
  reemplazar = false,
): Promise<string> {
  const { factura, pdfData } = await leerDatosPdfFactura(sb, facturaId, userId);
  // Un borrador todavía cambia: su PDF no se guarda como el definitivo.
  if (factura.estado === "borrador") throw new Error("Es un borrador: emítelo antes");
  const fija = rutaPdfTienda(factura.tienda_id, factura.id);
  // Rehecho: con otro nombre, para que ninguna caché siga dando el anterior.
  const ruta = reemplazar ? rutaPdfVersion(fija, Date.now().toString(36)) : fija;
  const blob = await generarFacturaPDF(pdfData);
  const { error } = await sb.storage
    .from("facturas")
    .upload(ruta, new Uint8Array(await blob.arrayBuffer()), {
      contentType: "application/pdf",
      cacheControl: CACHE_PDF,
    });
  if (error && !yaExiste(error)) throw new Error(`No se pudo guardar el PDF: ${error.message}`);
  const { error: updErr } = await tabla(sb, "facturas")
    .update({ pdf_url: ruta })
    .eq("id", factura.id);
  if (updErr) throw new Error(updErr.message);
  // El que había, fuera: ya nadie lo apunta. Si falla, queda huérfano y no se ve.
  if (reemplazar) {
    const anterior = rutaPdfGuardada(factura.pdf_url, fija);
    if (anterior !== ruta) await sb.storage.from("facturas").remove([anterior]);
  }
  return ruta;
}

/**
 * Después de emitir: guarda el PDF, pero un fallo aquí no deshace nada. La
 * factura ya está emitida y numerada en la base; el PDF se puede generar
 * después con «Generar los que faltan».
 */
async function guardarPdfTrasEmitir(userId: string, facturaId: string): Promise<boolean> {
  try {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    await guardarPdfTienda(adminComoUsuario(userId), facturaId, userId);
    return true;
  } catch (e) {
    console.error("PDF de la factura", facturaId, e);
    return false;
  }
}

/**
 * La URL firmada (diez minutos) del PDF A4 de una factura o ticket de tienda.
 * Si no está guardado, lo genera y lo guarda antes; un borrador se imprime
 * aparte, tal como está ahora. Quien llama ya ha comprobado el acceso a la
 * tienda y que puede escribir (generar es guardar un fichero).
 *
 * `sb` es el cliente de servicio con el autor puesto (adminComoUsuario).
 */
async function pdfFacturaTienda(
  sb: any,
  factura: { id: string; tienda_id: string; estado: string; pdf_url: string | null },
  userId: string,
): Promise<{ ok: true; path: string; url: string }> {
  // Un borrador se imprime tal como está ahora, aparte, y no cuenta como su PDF.
  if (factura.estado === "borrador") {
    const { pdfData } = await leerDatosPdfFactura(sb, factura.id, userId);
    const blob = await generarFacturaPDF(pdfData);
    const rutaBorrador = `${factura.tienda_id}/borradores/${factura.id}.pdf`;
    const { error } = await sb.storage
      .from("facturas")
      .upload(rutaBorrador, new Uint8Array(await blob.arrayBuffer()), {
        contentType: "application/pdf",
        cacheControl: CACHE_PDF,
        upsert: true,
      });
    if (error) throw new Error(`No se pudo generar el PDF: ${error.message}`);
    const f = await sb.storage.from("facturas").createSignedUrl(rutaBorrador, 60 * 10);
    if (f.error || !f.data?.signedUrl) throw new Error("No se pudo abrir el PDF");
    return { ok: true, path: rutaBorrador, url: f.data.signedUrl as string };
  }

  let ruta = rutaPdfGuardada(factura.pdf_url, rutaPdfTienda(factura.tienda_id, factura.id));
  let firmada = await sb.storage.from("facturas").createSignedUrl(ruta, 60 * 10);
  if (firmada.error || !firmada.data?.signedUrl) {
    ruta = await guardarPdfTienda(sb, factura.id, userId);
    firmada = await sb.storage.from("facturas").createSignedUrl(ruta, 60 * 10);
  }
  if (firmada.error || !firmada.data?.signedUrl) throw new Error("No se pudo abrir el PDF");
  return { ok: true, path: ruta, url: firmada.data.signedUrl as string };
}

/**
 * Abre el PDF A4 de una factura o ticket de tienda: si no está guardado, lo
 * guarda; después devuelve una URL firmada de diez minutos. Para quien
 * escribe (al emitir). Para solo abrirlo, abrirFacturaPDF.
 */
export const generarYSubirFacturaPDF = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) => z.object({ factura_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const sb = adminComoUsuario(context.userId);
    const { data: factura } = await tabla(sb, "facturas")
      .select("id, tienda_id, estado, pdf_url")
      .eq("id", data.factura_id)
      .maybeSingle();
    if (!factura) throw new Error("Factura no encontrada");
    await comprobarAccesoTienda(sb, factura.tienda_id, context.userId);
    return pdfFacturaTienda(sb, factura, context.userId);
  });

/**
 * Abre el PDF de una factura o ticket de tienda, para cualquier nivel (el
 * visor también lo ve todo). La factura se lee con la sesión del usuario: si
 * la RLS no se la deja ver, no hay URL.
 *
 * Si el PDF ya está guardado, se firma y ya. Si no lo está (o es un
 * borrador), hay que generarlo y guardarlo, que es escribir: solo admin y
 * editor; a un visor se le dice por qué no sale.
 */
export const abrirFacturaPDF = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ factura_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: factura } = await tabla(context.supabase, "facturas")
      .select("id, tienda_id, estado, pdf_url")
      .eq("id", data.factura_id)
      .maybeSingle();
    if (!factura) throw new Error("Factura no encontrada");

    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const sb = adminComoUsuario(context.userId);

    if (factura.estado !== "borrador") {
      const ruta = rutaPdfGuardada(factura.pdf_url, rutaPdfTienda(factura.tienda_id, factura.id));
      const firmada = await sb.storage.from("facturas").createSignedUrl(ruta, 60 * 10);
      if (!firmada.error && firmada.data?.signedUrl) {
        return { ok: true as const, path: ruta, url: firmada.data.signedUrl as string };
      }
    }

    const nivel = await leerMiNivel(context.supabase, context.userId);
    if (!puede(nivel, "escribir")) {
      throw new Error(
        factura.estado === "borrador"
          ? "Un borrador no tiene PDF guardado: solo lo puede imprimir un editor o un administrador."
          : "El PDF de este documento todavía no está guardado. Se guarda la primera vez que lo abre un editor o un administrador.",
      );
    }
    await comprobarAccesoTienda(sb, factura.tienda_id, context.userId);
    return pdfFacturaTienda(sb, factura, context.userId);
  });

/**
 * Guarda el PDF de las facturas y tickets de tienda que todavía no lo tienen,
 * de pocos en pocos para no pasarse del tiempo de una función. Las de antes de
 * guardarse siempre el PDF, las de los tickets en bloque y cualquiera cuyo PDF
 * falló al emitir. La pantalla la llama hasta que no quedan.
 */
export const rellenarPdfsTienda = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid().optional(),
        ids: z.array(z.string().uuid()).max(10).optional(),
        /** Las que ya fallaron en esta tanda de tandas: no se reintentan. */
        excluir: z.array(z.string().uuid()).max(100).optional(),
        limite: z.number().int().min(1).max(10).default(5),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Con el cliente del usuario: la RLS deja ver solo las de sus tiendas.
    let consulta = tabla(context.supabase, "facturas")
      .select("id, serie, ejercicio, numero", { count: "exact" })
      .neq("estado", "borrador")
      .is("pdf_url", null)
      .order("fecha")
      .order("id")
      .limit(data.limite);
    if (data.tienda_id) consulta = consulta.eq("tienda_id", data.tienda_id);
    if (data.ids?.length) consulta = consulta.in("id", data.ids);
    if (data.excluir?.length) consulta = consulta.not("id", "in", `(${data.excluir.join(",")})`);
    const { data: filas, count, error } = await consulta;
    if (error) throw new Error(error.message);

    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const sb = adminComoUsuario(context.userId);
    let generados = 0;
    const fallidos: { id: string; referencia: string; motivo: string }[] = [];
    for (const f of filas ?? []) {
      try {
        await guardarPdfTienda(sb, f.id, context.userId);
        generados++;
      } catch (e) {
        fallidos.push({
          id: f.id,
          referencia: referenciaFactura(f.serie, f.ejercicio, f.numero),
          motivo: (e as Error).message,
        });
      }
    }
    return {
      generados,
      fallidos,
      quedan: Math.max(0, (count ?? 0) - generados - fallidos.length),
    };
  });

/* ==========================================================================
 * Emisión de facturas
 *
 * Todo pasa por funciones de base de datos. El navegador ya no puede insertar
 * ni modificar facturas: perdió el permiso en la migración
 * 20260902130000_motor_facturacion.sql.
 *
 * El número de factura se asigna dentro de la transacción de `emitir_factura`,
 * con la fila de la serie bloqueada. Nunca aquí, nunca en el cliente.
 *
 * NOTA SOBRE TIPOS: `src/integrations/supabase/types.ts` está generado y todavía
 * no conoce estas funciones. Hasta que se regenere después de aplicar las
 * migraciones, las llamadas van por `llamarRpc`, que hace el casting en un solo
 * sitio en lugar de esparcir `any` por cada llamada.
 * ========================================================================== */

const lineaSchema = z.object({
  descripcion: z.string().min(1, "Cada línea necesita descripción"),
  cantidad: z.number(),
  unidad: z.string().default("ud"),
  precio_unitario: z.number(),
  iva_rate: z.number().min(0).max(100),
  // Recargo de equivalencia (5,2 con el 21 %). Solo en pedidos que lo llevan.
  recargo_rate: z.number().min(0).max(100).optional(),
});

const receptorSchema = z.object({
  nombre: z.string().min(1, "El nombre del cliente es obligatorio"),
  nif: z.string().nullable().optional(),
  direccion: z.string().nullable().optional(),
  codigo_postal: z.string().nullable().optional(),
  ciudad: z.string().nullable().optional(),
  provincia: z.string().nullable().optional(),
  pais: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
});

/**
 * La fecha del documento de un pedido: la del pedido, siempre, aunque la serie
 * ya tenga uno posterior (decisión de Javier, 8-10-2026). Se lee aquí, del
 * pedido, y no se fía de la que mande el navegador. Quien llama comprueba
 * antes que el usuario es de la tienda.
 */
async function fechaDelPedido(sb: Sb, tiendaId: string, pedidoId: string): Promise<string> {
  const { data, error } = await tabla(sb, "pedidos")
    .select("fecha_pedido, origen")
    .eq("id", pedidoId)
    .eq("tienda_id", tiendaId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Pedido no encontrado en esta tienda");
  return diaDelPedido({
    fecha_pedido: data.fecha_pedido as string | null,
    origen: data.origen as string | null,
  });
}

/**
 * La fecha con la que se emite: la del pedido si es el documento de un
 * pedido; si no (una factura manual), la elegida o la de hoy.
 */
async function fechaDeEmision(
  sb: Sb,
  userId: string,
  d: { tienda_id: string; pedido_id?: string | null; fecha?: string },
): Promise<string> {
  if (!d.pedido_id) return d.fecha ?? diaEnEspana(new Date());
  // Antes de leer nada con el cliente de servicio, que el usuario sea de la tienda.
  await comprobarAccesoTienda(sb, d.tienda_id, userId);
  return fechaDelPedido(sb, d.tienda_id, d.pedido_id);
}

type ResultadoEmision = {
  id: string;
  serie: string;
  numero: number;
  ejercicio: number;
  /** 2026/0001. La compone la base, que es quien asigna el número. */
  referencia: string;
  tipo: "ordinaria" | "rectificativa" | "simplificada";
  base_imponible: number;
  iva_total: number;
  total: number;
};

/** Emite una factura ordinaria. El número lo pone la base, no esta función. */
export const emitirFactura = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid(),
        receptor: receptorSchema,
        lineas: z.array(lineaSchema).min(1, "Una factura sin líneas no se emite"),
        // Sin pedido_id, la de la factura (o hoy). Con pedido_id, la elegida en la
        // vista previa; si no se manda, la del pedido.
        fecha: z.string().optional(),
        fecha_vencimiento: z.string().nullable().optional(),
        cliente_id: z.string().uuid().nullable().optional(),
        pedido_id: z.string().uuid().nullable().optional(),
        notas: z.string().nullable().optional(),
        // Lo que sale bajo «Método de pago» en el PDF. Sin él, el de Ajustes > Empresa.
        metodo_pago: z.string().max(500).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let fecha = await fechaDeEmision(supabaseAdmin, context.userId, data);
    // La factura de un pedido sale por defecto con la fecha del pedido, pero se
    // puede cambiar en la vista previa (decisión de Javier, 30-11-2026).
    if (data.pedido_id) {
      const elegida = fechaFacturaElegida(data.fecha, fecha, diaEnEspana(new Date()));
      if (!elegida.ok) throw new Error(elegida.error);
      fecha = elegida.fecha;
    }
    const r = await emitirConMetodoPago<ResultadoEmision>(
      supabaseAdmin,
      "emitir_factura",
      {
        _usuario_id: context.userId,
        _tienda_id: data.tienda_id,
        _receptor: data.receptor,
        _lineas: data.lineas,
        _fecha: fecha,
        _fecha_vencimiento: data.fecha_vencimiento ?? null,
        _cliente_id: data.cliente_id ?? null,
        _pedido_id: data.pedido_id ?? null,
        _notas: data.notas ?? null,
        _rectifica_a_id: null,
        _motivo_rectificacion: null,
      },
      data.metodo_pago,
    );
    return {
      ...r,
      fecha,
      pdf_guardado: await guardarPdfTrasEmitir(context.userId, r.id),
    };
  });

/* ==========================================================================
 * Documento de un pedido: ticket o factura
 *
 * Qué toca lo decide `decidirDocumento()` (src/dominio/tickets.ts); que no se
 * pase del límite ni salgan dos documentos para el mismo pedido lo impide la
 * base, en emitir_factura(). Aquí solo se reúnen los datos y se llama.
 * ========================================================================== */

/** Miembro de la tienda o administrador. SECURITY DEFINER no mira la RLS, así que se mira aquí. */
async function comprobarAccesoTienda(sb: Sb, tiendaId: string, userId: string) {
  if (!(await esMiembroTienda(sb, userId, tiendaId))) throw new Error("Sin acceso a esta tienda");
}

/** Los límites del ticket de la empresa. Sin la migración de tickets, los de la ley. */
async function leerLimitesTicket(sb: Sb, empresaId: string | null) {
  if (!empresaId) return LIMITES_TICKET;
  const { data } = await tabla(sb, "empresas")
    .select("limite_simplificada, limite_simplificada_particular")
    .eq("id", empresaId)
    .maybeSingle();
  const general = Number(data?.limite_simplificada);
  const particular = Number(data?.limite_simplificada_particular);
  return general > 0 && particular > 0 ? { general, particular } : LIMITES_TICKET;
}

type DocumentoLeido = {
  id: string;
  serie: string;
  ejercicio: number;
  numero: number;
  tipo: "ordinaria" | "rectificativa" | "simplificada";
  estado: string | null;
  rectifica_a_id: string | null;
  pedido_id: string | null;
  /** Total con IVA del documento, para ver si sigue cuadrando con el pedido. */
  total?: number | string | null;
};

/** Los documentos de unos pedidos, con las rectificativas que los corrigen. */
async function leerDocumentosDePedidos(sb: Sb, pedidoIds: string[]) {
  if (pedidoIds.length === 0) return { docs: [] as DocumentoLeido[], rectificados: [] as string[] };
  const { data: docs, error } = await tabla(sb, "facturas")
    .select("id, serie, ejercicio, numero, tipo, estado, rectifica_a_id, pedido_id, total")
    .in("pedido_id", pedidoIds);
  if (error) throw new Error(error.message);
  const ids = (docs ?? []).map((d: DocumentoLeido) => d.id);
  const { data: rect } = ids.length
    ? await tabla(sb, "facturas").select("rectifica_a_id").in("rectifica_a_id", ids)
    : { data: [] };
  return {
    docs: (docs ?? []) as DocumentoLeido[],
    rectificados: (rect ?? []).map((r: { rectifica_a_id: string }) => r.rectifica_a_id),
  };
}

/**
 * Lee pedidos con `cliente_nif`, `necesita_factura` y `recargo_equivalencia`
 * si las columnas existen. Sin la migración 20261104100000 (NIF), la
 * 20261117100000 («Quiero factura») o la 20261120100000 (recargo de
 * equivalencia) no existen, y la lectura falla entera: se repite sin ellas
 * antes que dejar sin poder facturar.
 */
async function conNifDelPedido(
  leer: (columnas: string) => PromiseLike<{ data: any; error: { message: string } | null }>,
): Promise<{ data: any; error: { message: string } | null }> {
  let columnas = ["cliente_nif", "necesita_factura", "recargo_equivalencia"];
  let r = await leer(columnas.map((c) => `, ${c}`).join(""));
  while (r.error && columnas.some((c) => r.error!.message.includes(c))) {
    columnas = columnas.filter((c) => !r.error!.message.includes(c));
    r = await leer(columnas.map((c) => `, ${c}`).join(""));
  }
  return r;
}

/** Todo lo que hace falta para emitir el documento de un pedido. Solo lee. */
async function leerPedidoParaDocumento(sb: Sb, pedidoId: string, userId: string) {
  // tabla() y no .from(): direccion_facturacion no está en types.ts.
  const { data: pedido, error: pErr } = await conNifDelPedido((nif) =>
    tabla(sb, "pedidos")
      .select(
        `id, numero, empresa_id, tienda_id, cliente_id, cliente_nombre, cliente_email, direccion_facturacion, envio, subtotal, notas, fecha_pedido, origen${nif}`,
      )
      .eq("id", pedidoId)
      .maybeSingle(),
  );
  if (pErr || !pedido) throw new Error("Pedido no encontrado");
  await comprobarAccesoTienda(sb, pedido.tienda_id, userId);

  const { docs, rectificados } = await leerDocumentosDePedidos(sb, [pedidoId]);
  const vigente = documentoVigente(docs, rectificados);

  const [{ data: items }, clienteRes, devolucionesRes] = await Promise.all([
    sb
      .from("pedido_items")
      .select("descripcion, cantidad, unidad, precio_unitario, iva_rate")
      .eq("pedido_id", pedidoId),
    pedido.cliente_id
      ? tabla(sb, "clientes")
          .select(
            "nombre, nif, direccion, codigo_postal, ciudad, provincia, pais, email, tipo_fiscal",
          )
          .eq("id", pedido.cliente_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    tabla(sb, "pedido_devoluciones")
      .select("importe, motivo, woo_refund_id, fecha")
      .eq("pedido_id", pedidoId)
      .order("fecha"),
  ]);
  if (devolucionesRes.error) {
    throw new Error(
      `No se han podido leer las devoluciones del pedido: ${devolucionesRes.error.message}`,
    );
  }

  const receptorBase = receptorDesdePedido(
    clienteRes.data,
    pedido.direccion_facturacion,
    pedido.cliente_nombre,
    pedido.cliente_email,
    pedido.cliente_nif ?? null,
  );
  // En la factura, la dirección entera: calle, código postal, ciudad y
  // provincia (antes salía solo la calle).
  const receptor = { ...receptorBase, direccion: direccionCompleta(receptorBase) };
  const tipoFiscal = esTipoFiscal(clienteRes.data?.tipo_fiscal)
    ? clienteRes.data.tipo_fiscal
    : null;
  // Las del pedido y, debajo, una en negativo por cada devolución (reembolso
  // de la web o rebaja): el documento suma lo que el cliente pagó al final.
  const lineasDelPedido = lineasDesdePedido(items ?? [], Number(pedido.envio || 0), {
    recargo: pedido.recargo_equivalencia === true,
  });
  // El cupón de la web: WooCommerce guarda las líneas a precio sin descuento.
  // Una línea «Descuento» lleva el documento a lo que se cobró. Solo en los de
  // WooCommerce: en uno manual, las líneas son lo que vale.
  const lineasPedido =
    pedido.origen === "woocommerce"
      ? [...lineasDelPedido, ...lineasDescuentoPedido(lineasDelPedido, pedido.subtotal)]
      : lineasDelPedido;
  const devoluciones = (devolucionesRes.data ?? []) as DevolucionParaDocumento[];
  const lineas = [...lineasPedido, ...lineasDeDevoluciones(lineasPedido, devoluciones)];
  const devuelto = totalDevuelto(devoluciones);
  /** Devuelto entero (o más): no queda nada que documentar. */
  const devueltoEntero = devuelto > 0 && calcularTotales(lineas).total <= 0;

  return { pedido, vigente, receptor, lineas, tipoFiscal, devuelto, devueltoEntero };
}

/**
 * Reúne lo que hace falta para emitir el documento de un pedido con un botón:
 * el receptor, las líneas y qué toca, ticket o factura.
 *
 * No emite nada — no llama a `emitir_factura()`, no asigna número, no
 * escribe una fila. Solo lee. La emisión de verdad la hace quien llama esto,
 * con una segunda petición, después de que alguien haya visto lo que va a
 * salir y lo confirme.
 *
 * Si el pedido ya tiene su ticket o su factura vigente, no prepara otro: lo
 * devuelve. Para cambiarlo, se rectifica primero.
 */
export const prepararFacturaPedido = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ pedido_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const supabaseAdmin = adminComoUsuario(context.userId);

    const { pedido, vigente, receptor, lineas, tipoFiscal, devuelto, devueltoEntero } =
      await leerPedidoParaDocumento(supabaseAdmin, data.pedido_id, context.userId);

    if (vigente) {
      // ¿Sigue cuadrando? Si al cliente se le devolvió algo después de emitir
      // el documento (o se rebajó el importe), el documento suma de más y hay
      // que corregirlo: rectificativa que lo anula y documento nuevo.
      const real = calcularTotales(lineas).total;
      const facturado = vigente.total == null ? null : Number(vigente.total);
      const descuadre =
        facturado != null && Number.isFinite(facturado) && Math.abs(facturado - real) >= 0.01
          ? { facturado, real, devuelto, devuelto_entero: devueltoEntero, lineas }
          : null;
      return {
        ya_facturado: true as const,
        factura: {
          id: vigente.id,
          tipo: vigente.tipo,
          referencia: referenciaFactura(vigente.serie, vigente.ejercicio, vigente.numero),
        },
        descuadre,
      };
    }

    if (lineas.length === 0) {
      throw new Error("Este pedido no tiene líneas: no hay nada que documentar.");
    }
    if (devueltoEntero) {
      throw new Error("Este pedido está devuelto entero: no hay nada que facturar.");
    }

    const limites = await leerLimitesTicket(supabaseAdmin, pedido.empresa_id ?? null);
    const total = calcularTotales(lineas).total;
    const fechaPedido = diaDelPedido({
      fecha_pedido: pedido.fecha_pedido as string | null,
      origen: pedido.origen as string | null,
    });

    return {
      ya_facturado: false as const,
      // Para la vista previa de la factura: la sociedad y el método de pago de Ajustes.
      ...(await emisorParaVistaPrevia(supabaseAdmin)),
      tienda_id: pedido.tienda_id as string,
      cliente_id: (pedido.cliente_id as string | null) ?? null,
      receptor,
      lineas,
      sin_nif: !receptor.nif,
      notas: (pedido.notas as string | null) ?? null,
      // El documento sale con la fecha del pedido: no se cambia.
      fecha_pedido: fechaPedido,
      total,
      tipo_fiscal: tipoFiscal,
      limites,
      pide_factura: pedido.necesita_factura === true,
      recargo_equivalencia: pedido.recargo_equivalencia === true,
      decision: decidirDocumento(
        total,
        {
          nombre: receptor.nombre,
          nif: receptor.nif,
          tipo_fiscal: tipoFiscal,
          pide_factura: pedido.necesita_factura === true,
          recargo_equivalencia: pedido.recargo_equivalencia === true,
        },
        limites,
      ),
    };
  });

const tipoFiscalSchema = z.enum(["particular", "profesional"]).nullable().optional();

/**
 * Emite un ticket (factura simplificada). Sin NIF: si el cliente quiere
 * deducirse el IVA, lo que toca es factura.
 *
 * El límite lo comprueba la base con el tipo fiscal que se le diga aquí o, si
 * no, con el de la ficha del cliente.
 */
export const emitirTicket = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid(),
        lineas: z.array(lineaSchema).min(1, "Un ticket sin líneas no se emite"),
        fecha: z.string().optional(),
        cliente_id: z.string().uuid().nullable().optional(),
        pedido_id: z.string().uuid().nullable().optional(),
        nombre: z.string().nullable().optional(),
        tipo_fiscal: tipoFiscalSchema,
        notas: z.string().nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const receptor: Record<string, string> = {};
    if (data.nombre?.trim()) receptor.nombre = data.nombre.trim();
    if (data.tipo_fiscal) receptor.tipo_fiscal = data.tipo_fiscal;
    const fecha = await fechaDeEmision(supabaseAdmin, context.userId, data);
    const r = await llamarRpc<ResultadoEmision>(supabaseAdmin, "emitir_factura", {
      _usuario_id: context.userId,
      _tienda_id: data.tienda_id,
      _receptor: receptor,
      _lineas: data.lineas,
      _fecha: fecha,
      _cliente_id: data.cliente_id ?? null,
      _pedido_id: data.pedido_id ?? null,
      _notas: data.notas ?? null,
      _simplificada: true,
    });
    return {
      ...r,
      fecha,
      pdf_guardado: await guardarPdfTrasEmitir(context.userId, r.id),
    };
  });

/** Un pedido cobrado y sin documento, con lo que toca emitirle. */
export type PedidoParaTicket = {
  id: string;
  numero: string;
  /** El día del pedido ('yyyy-mm-dd'): el que llevará su ticket. */
  fecha: string;
  total: number;
  cliente_nombre: string | null;
  decision: import("@/dominio/tickets").DecisionDocumento;
};

/**
 * leerDocumentosDePedidos para muchos pedidos: por trozos de ids, para que la
 * lista no reviente la dirección de la petición.
 */
async function leerDocumentosPorTrozos(sb: Sb, pedidoIds: string[]) {
  const docs: DocumentoLeido[] = [];
  const rectificados: string[] = [];
  for (const trozo of trozos(pedidoIds)) {
    const r = await leerDocumentosDePedidos(sb, trozo);
    docs.push(...r.docs);
    rectificados.push(...r.rectificados);
  }
  return { docs, rectificados };
}

/**
 * Los pedidos de una tienda cobrados enteros y sin ticket ni factura, en un
 * periodo, y qué toca a cada uno. Solo lee: es la vista previa del botón de
 * emitir en bloque.
 *
 * El periodo no es un adorno: emitir hoy tickets de ventas de hace meses es
 * una decisión fiscal, y se toma mirando qué entra.
 */
export const pedidosSinDocumento = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        tienda_id: z.string().uuid(),
        desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        hasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const sb = adminComoUsuario(context.userId);
    await comprobarAccesoTienda(sb, data.tienda_id, context.userId);

    // Por el día del pedido, el que llevará su ticket, y no por el instante
    // guardado: un pedido web guarda su hora local como si fuera UTC y uno
    // del CRM el instante de verdad (ver dia-pedido.ts). Se pide un día más
    // por cada lado y se filtra aquí.
    //
    // Todos los del periodo, por páginas: antes se cortaba en 500 sin avisar
    // y los que pasaban de ahí no salían ni se emitían. Lo que cuelga de ellos
    // se lee por trozos de ids (ver leer-por-ids.ts).
    const tramo = tramoDeConsulta(data.desde, data.hasta);
    type Fila = {
      id: string;
      numero: string;
      empresa_id: string | null;
      fecha_pedido: string;
      origen: string | null;
      total: number;
      cliente_id: string | null;
      cliente_nombre: string | null;
      necesita_factura?: boolean;
      recargo_equivalencia?: boolean;
    };
    const leerPedidos = (extra: string) =>
      leerTodas<Fila>((a, b) =>
        tabla(sb, "pedidos")
          .select(
            `id, numero, empresa_id, fecha_pedido, origen, total, cliente_id, cliente_nombre${extra}`,
          )
          .eq("tienda_id", data.tienda_id)
          .is("cancelado_en", null)
          .gte("fecha_pedido", tramo.desde)
          .lt("fecha_pedido", tramo.hasta)
          .order("fecha_pedido")
          .order("id")
          .range(a, b),
      );
    // Sin la migración de «Quiero factura» (20261117100000) o la del recargo
    // de equivalencia (20261120100000) se lee sin ellas.
    let opcionales = ["necesita_factura", "recargo_equivalencia"];
    let lectura = await leerPedidos(opcionales.map((c) => `, ${c}`).join(""));
    while (lectura.error && opcionales.some((c) => lectura.error!.message.includes(c))) {
      opcionales = opcionales.filter((c) => !lectura.error!.message.includes(c));
      lectura = await leerPedidos(opcionales.map((c) => `, ${c}`).join(""));
    }
    const { data: pedidos, error } = lectura;
    if (error) throw new Error(error.message);
    // Del más antiguo al más reciente, como se emitirán. Una vez cada uno: si
    // entra un pedido mientras se leen las páginas, una fila puede repetirse.
    const lista = ordenarPedidos(
      [...new Map(pedidos.map((p) => [p.id, p])).values()].filter((p) =>
        pedidoEnDias(p, data.desde, data.hasta),
      ),
      "antiguo",
    );
    const limites = await leerLimitesTicket(sb, lista[0]?.empresa_id ?? null);
    if (lista.length === 0) return { tickets: [], facturas: [], revisar: [], limites };

    const ids = lista.map((p) => p.id);
    const clienteIds = [...new Set(lista.map((p) => p.cliente_id).filter(Boolean))] as string[];
    const [{ data: cobros, error: errCobros }, documentos, { data: clientes, error: errClientes }] =
      await Promise.all([
        leerPorIds<{ pedido_id: string; importe: number }>(ids, (trozo, a, b) =>
          tabla(sb, "cobros")
            .select("pedido_id, importe")
            .in("pedido_id", trozo)
            .order("id")
            .range(a, b),
        ),
        leerDocumentosPorTrozos(sb, ids),
        leerPorIds<{ id: string; nombre: string; nif: string | null; tipo_fiscal: string | null }>(
          clienteIds,
          (trozo, a, b) =>
            tabla(sb, "clientes")
              .select("id, nombre, nif, tipo_fiscal")
              .in("id", trozo)
              .order("id")
              .range(a, b),
        ),
      ]);

    // Leídos por trozos, un error a medias dejaría la lista a medias sin
    // decirlo: un pedido parecería sin cobrar, o un cliente con NIF iría a
    // ticket. Mejor que la pantalla diga que no ha podido leer.
    if (errCobros && !faltaLaTabla(errCobros)) throw new Error(errCobros.message);
    if (errClientes) throw new Error(errClientes.message);

    const cobrado = new Map<string, number>();
    for (const c of cobros) {
      cobrado.set(c.pedido_id, (cobrado.get(c.pedido_id) ?? 0) + Number(c.importe));
    }
    const docsPorPedido = new Map<string, DocumentoLeido[]>();
    for (const d of documentos.docs) {
      if (!d.pedido_id) continue;
      docsPorPedido.set(d.pedido_id, [...(docsPorPedido.get(d.pedido_id) ?? []), d]);
    }
    const fichas = new Map(
      (
        (clientes ?? []) as {
          id: string;
          nombre: string;
          nif: string | null;
          tipo_fiscal: string | null;
        }[]
      ).map((c) => [c.id, c]),
    );

    const candidatos = lista
      .filter((p) => estaCobrado(Number(p.total), cobrado.get(p.id) ?? 0))
      .filter((p) => !documentoVigente(docsPorPedido.get(p.id) ?? [], documentos.rectificados))
      .map((p) => {
        const ficha = p.cliente_id ? fichas.get(p.cliente_id) : undefined;
        return {
          id: p.id,
          numero: p.numero,
          fecha: diaDelPedido(p),
          total: Number(p.total),
          cliente_nombre: ficha?.nombre ?? p.cliente_nombre,
          cliente: ficha
            ? {
                nombre: ficha.nombre,
                nif: ficha.nif,
                tipo_fiscal: esTipoFiscal(ficha.tipo_fiscal) ? ficha.tipo_fiscal : null,
                pide_factura: p.necesita_factura === true,
                recargo_equivalencia: p.recargo_equivalencia === true,
              }
            : {
                nombre: p.cliente_nombre,
                nif: null,
                tipo_fiscal: null,
                pide_factura: p.necesita_factura === true,
                recargo_equivalencia: p.recargo_equivalencia === true,
              },
        };
      });

    const c = clasificarParaTickets(candidatos, limites);
    const fila = (p: (typeof candidatos)[number]): PedidoParaTicket => ({
      id: p.id,
      numero: p.numero,
      fecha: p.fecha,
      total: p.total,
      cliente_nombre: p.cliente_nombre,
      decision: { documento: "ticket", limite: limites.general },
    });
    return {
      tickets: c.tickets.map(fila),
      facturas: c.facturas.map((p) => ({
        ...fila(p),
        decision: { documento: "factura" as const },
      })),
      revisar: c.revisar.map((r) => ({ ...fila(r.pedido), decision: r.decision })),
      limites,
    };
  });

/** Un pedido en el diálogo «Facturar»: qué se le puede emitir y, si no, por qué. */
export type PedidoParaFacturar = {
  id: string;
  numero: string;
  tienda_id: string;
  /** El día con que saldría el documento ('yyyy-mm-dd'). */
  fecha: string;
  total: number;
  cobrado: number;
  cliente_nombre: string | null;
  nif: string | null;
  /** null si se puede; si no, por qué. */
  ticket: string | null;
  factura: string | null;
};

/**
 * Lo que el diálogo «Facturar» de Pedidos enseña de los pedidos que se
 * pueden marcar: si cada uno puede ir en ticket o en factura y, si no, por
 * qué. Solo lee; al emitir se vuelve a comprobar todo en el servidor.
 */
export const pedidosParaFacturar = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        pedido_ids: z.array(z.string().uuid()).min(1).max(500),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<PedidoParaFacturar[]> => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const sb = adminComoUsuario(context.userId);

    const { data: filas, error } = await conNifDelPedido((nif) =>
      tabla(sb, "pedidos")
        .select(
          `id, numero, empresa_id, tienda_id, fecha_pedido, origen, total, cancelado_en, cliente_id, cliente_nombre, cliente_email, direccion_facturacion${nif}`,
        )
        .in("id", data.pedido_ids),
    );
    if (error) throw new Error(error.message);
    const pedidos = (filas ?? []) as Record<string, any>[];
    for (const tiendaId of new Set(pedidos.map((p) => p.tienda_id as string))) {
      await comprobarAccesoTienda(sb, tiendaId, context.userId);
    }
    if (pedidos.length === 0) return [];

    const ids = pedidos.map((p) => p.id as string);
    const clienteIds = [...new Set(pedidos.map((p) => p.cliente_id).filter(Boolean))] as string[];
    const [{ data: cobros }, documentos, { data: clientes }, limites] = await Promise.all([
      tabla(sb, "cobros").select("pedido_id, importe").in("pedido_id", ids),
      leerDocumentosDePedidos(sb, ids),
      clienteIds.length
        ? tabla(sb, "clientes")
            .select(
              "id, nombre, nif, direccion, codigo_postal, ciudad, provincia, pais, email, tipo_fiscal",
            )
            .in("id", clienteIds)
        : Promise.resolve({ data: [] }),
      leerLimitesTicket(sb, (pedidos[0]?.empresa_id as string | null) ?? null),
    ]);

    const cobrado = new Map<string, number>();
    for (const c of (cobros ?? []) as { pedido_id: string; importe: number }[]) {
      cobrado.set(c.pedido_id, (cobrado.get(c.pedido_id) ?? 0) + Number(c.importe));
    }
    const docsPorPedido = new Map<string, DocumentoLeido[]>();
    for (const d of documentos.docs) {
      if (!d.pedido_id) continue;
      docsPorPedido.set(d.pedido_id, [...(docsPorPedido.get(d.pedido_id) ?? []), d]);
    }
    const fichas = new Map(((clientes ?? []) as Record<string, any>[]).map((c) => [c.id, c]));

    return pedidos
      .map((p): PedidoParaFacturar => {
        const ficha = p.cliente_id ? fichas.get(p.cliente_id) : null;
        const receptor = receptorDesdePedido(
          (ficha ?? null) as Parameters<typeof receptorDesdePedido>[0],
          p.direccion_facturacion,
          p.cliente_nombre,
          p.cliente_email,
          p.cliente_nif ?? null,
        );
        const tipoFiscal = esTipoFiscal(ficha?.tipo_fiscal) ? ficha.tipo_fiscal : null;
        const total = Number(p.total) || 0;
        const vigente = documentoVigente(docsPorPedido.get(p.id) ?? [], documentos.rectificados);
        const bloqueo = p.cancelado_en
          ? "está cancelado"
          : vigente
            ? `ya tiene ${referenciaFactura(vigente.serie, vigente.ejercicio, vigente.numero)}`
            : null;
        const decision = decidirDocumento(
          total,
          {
            nombre: receptor.nombre,
            nif: receptor.nif,
            tipo_fiscal: tipoFiscal,
            pide_factura: p.necesita_factura === true,
            recargo_equivalencia: p.recargo_equivalencia === true,
          },
          limites,
        );
        return {
          id: p.id,
          numero: p.numero ?? p.id,
          tienda_id: p.tienda_id,
          fecha: diaDelPedido(p as FechaPedido),
          total,
          cobrado: cobrado.get(p.id) ?? 0,
          cliente_nombre: receptor.nombre || null,
          nif: receptor.nif || null,
          ticket: bloqueo ?? (decision.documento === "ticket" ? null : explicarDecision(decision)),
          factura: bloqueo ?? (receptor.nombre?.trim() ? null : "falta el nombre del cliente"),
        };
      })
      .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.numero.localeCompare(b.numero));
  });

/**
 * Emite los tickets de varios pedidos, uno detrás de otro.
 *
 * Cada pedido se vuelve a leer y a decidir aquí, en el servidor: la lista que
 * llega del navegador solo dice cuáles intentar. Uno que ya tenga documento o
 * que no quepa en un ticket se salta y se cuenta por qué; los demás siguen.
 * La base, además, no deja emitir dos veces el mismo pedido, así que repetir
 * la petición no duplica nada.
 */
export const emitirTicketsPedidos = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        pedido_ids: z.array(z.string().uuid()).min(1).max(200),
      })
      .parse(d),
  )
  .handler(({ data, context }) => emitirEnBloque(context.userId, data.pedido_ids, "ticket"));

/**
 * Emite las facturas de varios pedidos, del más antiguo al más reciente. Lo
 * mismo que emitirTicketsPedidos, con factura completa: el receptor sale del
 * pedido y de la ficha del cliente, y sin nombre no se emite.
 */
export const emitirFacturasPedidos = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        pedido_ids: z.array(z.string().uuid()).min(1).max(200),
      })
      .parse(d),
  )
  .handler(({ data, context }) => emitirEnBloque(context.userId, data.pedido_ids, "factura"));

/**
 * Los tickets o las facturas de varios pedidos, uno detrás de otro y en
 * orden de fecha, del más antiguo al más nuevo: así los números siguen el
 * orden de los pedidos. Cada uno sale con la fecha de su pedido. Cada pedido
 * se vuelve a leer y a comprobar aquí.
 */
async function emitirEnBloque(
  userId: string,
  pedidoIds: string[],
  documento: "ticket" | "factura",
) {
  const { adminComoUsuario, supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const sb = adminComoUsuario(userId);

  const { data: fechas } = await tabla(sb, "pedidos")
    .select("id, fecha_pedido, origen")
    .in("id", pedidoIds);
  const fechaDe = new Map<string, string>(
    ((fechas ?? []) as (FechaPedido & { id: string })[]).map((p) => [p.id, diaDelPedido(p)]),
  );
  const hoy = diaEnEspana(new Date());
  const enOrden = [...pedidoIds].sort((a, b) =>
    (fechaDe.get(a) ?? "").localeCompare(fechaDe.get(b) ?? ""),
  );

  // Sin PDF aquí: son hasta 200. La pantalla los guarda después, por tandas
  // (rellenarPdfsTienda con estos ids).
  const emitidos: { pedido: string; referencia: string; id: string }[] = [];
  const omitidos: { pedido: string; motivo: string }[] = [];

  for (const id of enOrden) {
    let numero = id;
    try {
      const { pedido, vigente, receptor, lineas, tipoFiscal, devueltoEntero } =
        await leerPedidoParaDocumento(sb, id, userId);
      numero = pedido.numero ?? id;
      if (vigente) {
        omitidos.push({ pedido: numero, motivo: "ya tiene documento" });
        continue;
      }
      if (lineas.length === 0) {
        omitidos.push({ pedido: numero, motivo: "no tiene líneas" });
        continue;
      }
      if (devueltoEntero) {
        omitidos.push({ pedido: numero, motivo: "está devuelto entero" });
        continue;
      }
      if (documento === "ticket") {
        const limites = await leerLimitesTicket(sb, pedido.empresa_id ?? null);
        const decision = decidirDocumento(
          calcularTotales(lineas).total,
          {
            nombre: receptor.nombre,
            nif: receptor.nif,
            tipo_fiscal: tipoFiscal,
            pide_factura: pedido.necesita_factura === true,
            recargo_equivalencia: pedido.recargo_equivalencia === true,
          },
          limites,
        );
        if (decision.documento !== "ticket") {
          omitidos.push({ pedido: numero, motivo: "no va en ticket: revísalo en el pedido" });
          continue;
        }
      } else if (!receptor.nombre?.trim()) {
        omitidos.push({ pedido: numero, motivo: "falta el nombre del cliente" });
        continue;
      }
      // Con la fecha de su pedido, siempre.
      const comun = {
        _usuario_id: userId,
        _tienda_id: pedido.tienda_id,
        _lineas: lineas,
        _fecha: fechaDe.get(id) ?? hoy,
        _cliente_id: pedido.cliente_id ?? null,
        _pedido_id: id,
        _notas: null,
      };
      const r = await llamarRpc<ResultadoEmision>(
        supabaseAdmin,
        "emitir_factura",
        documento === "ticket"
          ? {
              ...comun,
              _receptor: receptor.nombre ? { nombre: receptor.nombre } : {},
              _simplificada: true,
            }
          : {
              ...comun,
              _receptor: receptor,
              _fecha_vencimiento: null,
              _rectifica_a_id: null,
              _motivo_rectificacion: null,
            },
      );
      emitidos.push({ pedido: numero, referencia: r.referencia, id: r.id });
    } catch (e) {
      omitidos.push({ pedido: numero, motivo: (e as Error).message || "error al emitir" });
    }
  }

  return { emitidos, omitidos };
}

/**
 * Anula una factura emitida.
 *
 * No la borra ni la modifica: emite una rectificativa con las mismas líneas en
 * negativo. Las dos quedan en el libro y suman cero.
 */
export const anularFactura = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        factura_id: z.string().uuid(),
        // Códigos de la normativa. R1 es el motivo general por error fundado
        // en derecho; los demás cubren los supuestos del artículo 80 de la Ley
        // del IVA.
        motivo: z.enum(["R1", "R2", "R3", "R4", "R5"]).default("R1"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Un ticket canjeado ya no es el documento de esa venta: lo es la factura
    // que lo sustituyó, y es esa la que se rectifica.
    const { data: canje } = await tabla(supabaseAdmin, "facturas")
      .select("serie, ejercicio, numero")
      .eq("sustituye_a_id", data.factura_id)
      .maybeSingle();
    if (canje) {
      throw new Error(
        `Este ticket se canjeó por la factura ${referenciaFactura(canje.serie, canje.ejercicio, canje.numero)}: rectifica esa.`,
      );
    }
    const r = await llamarRpc<ResultadoEmision>(supabaseAdmin, "anular_factura", {
      _usuario_id: context.userId,
      _factura_id: data.factura_id,
      _motivo: data.motivo,
    });
    return { ...r, pdf_guardado: await guardarPdfTrasEmitir(context.userId, r.id) };
  });

/**
 * Edita una factura o ticket de tienda ya emitido (decisión de Javier,
 * 7-12-2026: los documentos del CRM son el resumen para la gestoría y un error
 * se corrige en el propio documento). Cambian el cliente, las líneas (los
 * totales los recalcula la base), la fecha, el método de pago y las notas;
 * nunca el número ni la serie. Qué se puede editar lo decide la base, en
 * factura_editar().
 *
 * El PDF se rehace en el acto, con otro nombre: el pedido y la lista abren ya
 * el nuevo. Si rehacerlo falla, la factura queda sin PDF guardado y se rehace
 * la próxima vez que se abra; el viejo se borra antes, para que nadie lo vea.
 */
export const editarFactura = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        factura_id: z.string().uuid(),
        receptor: z.object({
          nombre: z.string(),
          nif: z.string().nullable().optional(),
          direccion: z.string().nullable().optional(),
        }),
        lineas: z.array(lineaSchema).min(1, "Una factura sin líneas no se guarda"),
        fecha: z.string(),
        notas: z.string().nullable().optional(),
        metodo_pago: z.string().max(500).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Con la sesión del usuario: si la RLS no se la deja ver, no existe.
    const { data: factura } = await tabla(context.supabase, "facturas")
      .select("id, tienda_id, ejercicio")
      .eq("id", data.factura_id)
      .maybeSingle();
    if (!factura) throw new Error("Factura no encontrada");
    await exigirMiembroTienda(context.supabase, context.userId, factura.tienda_id);
    const fecha = fechaDeEdicion(data.fecha, Number(factura.ejercicio), diaEnEspana(new Date()));
    if (!fecha.ok) throw new Error(fecha.error);

    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const sb = adminComoUsuario(context.userId);
    const r = await llamarRpc<{ id: string; referencia: string; pdf_anterior: string | null }>(
      sb,
      "factura_editar",
      {
        _usuario_id: context.userId,
        _factura_id: data.factura_id,
        _receptor: {
          nombre: data.receptor.nombre,
          nif: data.receptor.nif ?? "",
          direccion: data.receptor.direccion ?? "",
        },
        _lineas: data.lineas,
        _fecha: fecha.fecha,
        _notas: data.notas ?? null,
        _metodo_pago: data.metodo_pago ?? null,
      },
    );

    // El PDF viejo, fuera antes de nada: con la ruta vacía, abrir la factura
    // buscaría el de la ruta fija.
    const fija = rutaPdfTienda(factura.tienda_id, factura.id);
    const viejos = [...new Set([rutaPdfGuardada(r.pdf_anterior, fija), fija])];
    await sb.storage.from("facturas").remove(viejos);
    let pdf_guardado = true;
    try {
      await guardarPdfTienda(sb, factura.id, context.userId, true);
    } catch (e) {
      console.error("PDF de la factura editada", factura.id, e);
      pdf_guardado = false;
    }
    return { ok: true as const, referencia: r.referencia, pdf_guardado };
  });

/** Por dónde va cada serie: para saber qué factura es la última y se puede borrar. */
export const contadoresDeSerie = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await tabla(context.supabase, "series_facturacion").select(
      "serie, ejercicio, ultimo_numero",
    );
    if (error) throw new Error(error.message);
    return (data ?? []).map((c: any) => ({
      serie: String(c.serie ?? ""),
      ejercicio: Number(c.ejercicio),
      ultimo_numero: Number(c.ultimo_numero),
    }));
  });

/**
 * Borra del todo la última factura o ticket de su serie (o un borrador), con
 * sus líneas y su PDF, y su número lo coge la siguiente. La base comprueba
 * que es la última, que no la rectifica ni sustituye otra y que no está
 * conciliada; si no, lo dice. Queda en la auditoría.
 */
export const borrarUltimaFactura = createServerFn({ method: "POST" })
  .middleware([exigeBorrar])
  .inputValidator((d) =>
    z.object({ tipo: z.enum(["tienda", "textil"]), factura_id: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    // Dónde está su PDF, antes de que la fila desaparezca: si se rehízo, tiene
    // otro nombre (rutaPdfVersion).
    const { data: fila } = await tabla(
      context.supabase,
      data.tipo === "tienda" ? "facturas" : "textil_facturas",
    )
      .select(data.tipo === "tienda" ? "pdf_url" : "pdf_path")
      .eq("id", data.factura_id)
      .maybeSingle();
    const guardada: string | null = fila?.pdf_url ?? fila?.pdf_path ?? null;
    const r = await llamarRpc<{
      referencia: string | null;
      tienda_id: string | null;
      siguiente?: string;
    }>(context.supabase, "factura_borrar_ultima", { _tipo: data.tipo, _id: data.factura_id });

    // El PDF, después: el almacenamiento no se toca desde SQL. Si falla, la
    // factura ya no existe y el fichero queda huérfano, pero no se ve.
    const carpeta = data.tipo === "tienda" ? r.tienda_id : "textil";
    if (carpeta) {
      const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
      await adminComoUsuario(context.userId)
        .storage.from("facturas")
        .remove([
          rutaPdfGuardada(guardada, `${carpeta}/${data.factura_id}.pdf`),
          `${carpeta}/${data.factura_id}.pdf`,
          // El de 80 mm que se generaba antes, si lo hay.
          `${carpeta}/${data.factura_id}-80mm.pdf`,
          `${carpeta}/borradores/${data.factura_id}.pdf`,
        ]);
    }
    return r;
  });

/** Cambia el estado de cobro. No toca nada del documento fiscal. */
export const cambiarEstadoCobro = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        factura_id: z.string().uuid(),
        estado: z.enum(["emitida", "pagada", "vencida"]),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await llamarRpc<null>(supabaseAdmin, "factura_cambiar_estado_cobro", {
      _usuario_id: context.userId,
      _factura_id: data.factura_id,
      _estado: data.estado,
    });
    return { ok: true };
  });

/* ==========================================================================
 * Por dónde empieza la numeración
 *
 * Solo hace falta una vez: el día que la numeración venga de otro programa y
 * haya que continuarla en vez de empezar por el 1. En cuanto hay una factura
 * emitida en la serie, la base cierra la puerta y estas funciones dejan de
 * poder mover nada.
 * ========================================================================== */

export type EstadoSerie = {
  tipo: "ordinaria" | "rectificativa" | "simplificada";
  serie: string;
  ejercicio: number;
  numero_inicial: number;
  ultimo_numero: number;
  proximo_numero: number;
  emitidas: number;
  se_puede_fijar: boolean;
};

/** En qué punto va cada serie del ejercicio. Solo lectura. */
export const leerEstadoSeries = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        empresa_id: z.string().uuid(),
        ejercicio: z.number().int().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Con la sesión del usuario, no con la clave de servicio: serie_estado()
    // solo responde de las empresas de quien llama (hallazgo S1).
    await exigirMiembroEmpresa(context.supabase, context.userId, data.empresa_id);
    const series = await llamarRpc<EstadoSerie[]>(context.supabase, "serie_estado", {
      _empresa_id: data.empresa_id,
      _ejercicio: data.ejercicio ?? new Date().getFullYear(),
    });
    return { series: series ?? [] };
  });

/**
 * Fija el número de la próxima factura de una serie.
 *
 * La comprobación de que la serie está vacía la hace la base dentro del mismo
 * bloqueo que usa la emisión, no esta función: comprobarlo aquí dejaría una
 * rendija entre la comprobación y la escritura.
 */
export const fijarInicioSerie = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        empresa_id: z.string().uuid(),
        ejercicio: z.number().int(),
        tipo: z.enum(["ordinaria", "rectificativa", "simplificada"]),
        siguiente: z.number().int().min(1, "La próxima factura no puede ser la número 0"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return llamarRpc<{ serie: string; ejercicio: number; proximo_numero: number }>(
      supabaseAdmin,
      "serie_fijar_inicio",
      {
        _usuario_id: context.userId,
        _empresa_id: data.empresa_id,
        _ejercicio: data.ejercicio,
        _tipo: data.tipo,
        _siguiente: data.siguiente,
      },
    );
  });

/** Una línea congelada, lista para volver a emitirse igual. */
function lineasDeSnapshot(snapshot: unknown) {
  return ((Array.isArray(snapshot) ? snapshot : []) as any[]).map((l) => ({
    descripcion: String(l.descripcion ?? ""),
    cantidad: Number(l.cantidad ?? 0),
    unidad: String(l.unidad ?? "ud"),
    precio_unitario: Number(l.precio_unitario ?? 0),
    iva_rate: Number(l.iva_rate ?? 0),
    // El recargo de equivalencia congelado, si la línea lo llevaba.
    ...(Number(l.recargo_rate) > 0 ? { recargo_rate: Number(l.recargo_rate) } : {}),
  }));
}

/**
 * Canjea un ticket de tienda por una factura completa (en Verifactu, F3).
 *
 * La factura nueva lleva las mismas líneas que se congelaron en el ticket y
 * los datos fiscales que da ahora el cliente. El ticket no se toca. La base
 * comprueba que es un ticket, que no se canjeó ni rectificó antes y que la
 * factura suma lo mismo.
 *
 * Su fecha es la del pedido del ticket, como la de cualquier documento de un
 * pedido (decisión de Javier, 8-10-2026); si el ticket no es de un pedido, la
 * del ticket.
 */
export const canjearTicket = createServerFn({ method: "POST" })
  .middleware([exigeEscribir])
  .inputValidator((d) =>
    z
      .object({
        factura_id: z.string().uuid(),
        receptor: receptorSchema.extend({
          nif: z.string().trim().min(1, "El canje necesita el NIF del cliente"),
        }),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { adminComoUsuario, supabaseAdmin } =
      await import("@/integrations/supabase/client.server");
    const sb = adminComoUsuario(context.userId);
    const { data: ticket } = await tabla(sb, "facturas")
      .select("id, tienda_id, tipo, cliente_id, lineas_snapshot, pedido_id, fecha")
      .eq("id", data.factura_id)
      .maybeSingle();
    if (!ticket) throw new Error("El ticket no existe");
    await comprobarAccesoTienda(sb, ticket.tienda_id, context.userId);
    if (ticket.tipo !== "simplificada") throw new Error("Solo se canjean tickets");
    const fecha = ticket.pedido_id
      ? await fechaDelPedido(sb, ticket.tienda_id, ticket.pedido_id)
      : String(ticket.fecha).slice(0, 10);

    const r = await llamarRpc<ResultadoEmision>(supabaseAdmin, "emitir_factura", {
      _usuario_id: context.userId,
      _tienda_id: ticket.tienda_id,
      _receptor: data.receptor,
      _lineas: lineasDeSnapshot(ticket.lineas_snapshot),
      _fecha: fecha,
      _cliente_id: ticket.cliente_id ?? null,
      _notas: null,
      _sustituye_a_id: ticket.id,
    });
    return { ...r, pdf_guardado: await guardarPdfTrasEmitir(context.userId, r.id) };
  });

/**
 * Rehace el PDF de las facturas y tickets de tienda ya emitidos con el diseño
 * de hoy y reemplaza el guardado. Los importes, la numeración y los datos
 * fiscales salen de lo congelado al emitir: solo cambia cómo se ve. De pocos
 * en pocos (`desde` es la posición en la lista, por fecha); la pantalla la
 * llama hasta el final. Con `limite` 0 solo cuenta. Solo administradores.
 */
export const rehacerPdfsTienda = createServerFn({ method: "POST" })
  .middleware([exigeAdmin])
  .inputValidator((d) =>
    z
      .object({
        desde: z.number().int().min(0).default(0),
        limite: z.number().int().min(0).max(10).default(5),
      })
      .parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    const { adminComoUsuario } = await import("@/integrations/supabase/client.server");
    const sb = adminComoUsuario(context.userId);
    const {
      data: filas,
      count,
      error,
    } = await tabla(sb, "facturas")
      .select("id, serie, ejercicio, numero", { count: "exact" })
      .neq("estado", "borrador")
      .order("fecha")
      .order("id")
      .range(data.desde, data.desde + Math.max(data.limite, 1) - 1);
    if (error) throw new Error(error.message);
    const lista = data.limite === 0 ? [] : ((filas ?? []) as any[]);
    let hechos = 0;
    const fallidos: { id: string; referencia: string; motivo: string }[] = [];
    for (const f of lista) {
      try {
        await guardarPdfTienda(sb, f.id, context.userId, true);
        hechos++;
      } catch (e) {
        fallidos.push({
          id: f.id,
          referencia: referenciaFactura(f.serie, f.ejercicio, f.numero),
          motivo: (e as Error).message,
        });
      }
    }
    return { total: count ?? 0, hechos, fallidos, siguiente: data.desde + lista.length };
  });
