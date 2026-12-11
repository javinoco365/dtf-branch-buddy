import type { jsPDF } from "jspdf";
import { diaLargo, eur, fechaCorta, metros, numero } from "@/lib/format";
import { LETRA, registrarFuentesPdf } from "@/lib/fuentes-pdf";
import {
  cifrasClave,
  fraseAyer,
  frasesGerente,
  pedidosTxt,
  type Ayer,
} from "@/lib/correo-diario-textos";
import {
  BLANCO,
  CIELO,
  GRIS,
  MARINO,
  NARANJA,
  NOCHE,
  TINTA,
  type RGB,
} from "@/dominio/maqueta-presupuesto";
import {
  indicadores,
  type BloquePedidos,
  type Importe,
  type ResumenCorreoDiario,
} from "@/dominio/correo-diario";

/**
 * El cierre del día en PDF, para leerlo como un gerente.
 *
 * - Página 1, resumen: el día en cinco frases, las ocho cifras clave con su
 *   variación frente al mismo día de la semana anterior, de dónde viene la
 *   venta (barras por tienda) y cada tipo de producto con su € por metro.
 * - Página 2, detalle: entrados y sacados por tipo y por tienda, cobros por
 *   método y por origen, pagos por proveedor y por categoría, caja, y cómo se
 *   cuenta cada cosa.
 *
 * Con los colores y las letras de la casa (los del presupuesto y del informe
 * de los socios). Las cifras llegan hechas del dominio: aquí solo se colocan.
 * Se genera en el servidor, como el PDF de las facturas.
 */

type AutoTable = (typeof import("jspdf-autotable"))["default"];

const ANCHO = 210;
const M = 14;
const UTIL = ANCHO - 2 * M;
const FONDO: RGB = [247, 249, 252];
const LINEA: RGB = [227, 231, 239];

const finTabla = (doc: jsPDF) =>
  (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

function seccion(doc: jsPDF, y0: number, titulo: string, nota?: string): number {
  const y = y0 + 4;
  doc.setFont(LETRA.titular, "normal");
  doc.setFontSize(13);
  doc.setTextColor(...NOCHE);
  doc.text(titulo.toUpperCase(), M, y);
  if (nota) {
    doc.setFont(LETRA.texto, "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRIS);
    doc.text(nota, ANCHO - M, y, { align: "right" });
  }
  doc.setDrawColor(...CIELO);
  doc.setLineWidth(0.6);
  doc.line(M, y + 1.8, ANCHO - M, y + 1.8);
  return y + 6;
}

function cabecera(doc: jsPDF, r: ResumenCorreoDiario, subtitulo: string, corte = "") {
  doc.setFillColor(...NOCHE);
  doc.rect(0, 0, ANCHO, 30, "F");
  doc.setFont(LETRA.texto, "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...CIELO);
  doc.text(subtitulo.toUpperCase(), M, 11);
  doc.setFont(LETRA.titular, "normal");
  doc.setFontSize(20);
  doc.setTextColor(...BLANCO);
  doc.text(diaLargo(r.dia).toUpperCase(), M, 22);
  doc.setFont(LETRA.texto, "normal");
  doc.setFontSize(8);
  doc.setTextColor(200, 205, 225);
  doc.text(
    `Cierre del ${fechaCorta(r.dia)}${corte ? ` · hasta las ${corte.replace(/^0/, "")}` : ""}`,
    ANCHO - M,
    22,
    { align: "right" },
  );
}

/** El recuadro de lo que se quedó por detrás de ayer: naranja si hay algo. */
function recuadroAyer(doc: jsPDF, y: number, ayer: Ayer): number {
  const f = fraseAyer(ayer);
  doc.setFont(LETRA.texto, "normal");
  doc.setFontSize(10);
  const lineas = doc.splitTextToSize(f.texto, UTIL - 10) as string[];
  const alto = 10 + lineas.length * 4.8;
  doc.setFillColor(...(f.aviso ? ([255, 244, 232] as RGB) : FONDO));
  doc.setDrawColor(...(f.aviso ? NARANJA : LINEA));
  doc.setLineWidth(f.aviso ? 0.6 : 0.3);
  doc.roundedRect(M, y, UTIL, alto, 2.5, 2.5, "FD");
  doc.setFont(LETRA.texto, "bold");
  doc.setFontSize(7.5);
  doc.setTextColor(...(f.aviso ? NARANJA : GRIS));
  doc.text("AYER, DESPUÉS DEL CORREO", M + 5, y + 5.5);
  doc.setFont(LETRA.texto, "normal");
  doc.setFontSize(10);
  doc.setTextColor(...TINTA);
  doc.text(lineas, M + 5, y + 11);
  return y + alto + 4;
}

function pie(doc: jsPDF) {
  const total = doc.getNumberOfPages();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    doc.setFont(LETRA.texto, "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...GRIS);
    doc.text("DTI · Cierre del día · Generado por el CRM", M, 290);
    doc.text(`${i} / ${total}`, ANCHO - M, 290, { align: "right" });
  }
}

function frases(doc: jsPDF, y: number, r: ResumenCorreoDiario, a?: ResumenCorreoDiario): number {
  const lista = r.vacio
    ? [
        {
          texto: "Ese día no hubo ningún movimiento: ni pedidos, ni cobros, ni pagos.",
          aviso: false,
        },
      ]
    : frasesGerente(r, a);
  doc.setFont(LETRA.texto, "normal");
  doc.setFontSize(10.5);
  for (const f of lista) {
    const lineas = doc.splitTextToSize(f.texto, UTIL - 6) as string[];
    doc.setFillColor(...(f.aviso ? NARANJA : CIELO));
    doc.circle(M + 1.3, y - 1.2, 1, "F");
    doc.setTextColor(...(f.aviso ? NARANJA : TINTA));
    doc.text(lineas, M + 5, y);
    y += lineas.length * 5 + 1.8;
  }
  return y + 2;
}

function tarjetas(doc: jsPDF, y: number, r: ResumenCorreoDiario, a?: ResumenCorreoDiario): number {
  const cifras = cifrasClave(r, a);
  const ancho = (UTIL - 3 * 4) / 4;
  const alto = 22;
  cifras.forEach((c, i) => {
    const x = M + (i % 4) * (ancho + 4);
    const yy = y + Math.floor(i / 4) * (alto + 4);
    doc.setFillColor(...FONDO);
    doc.setDrawColor(...LINEA);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, yy, ancho, alto, 2.5, 2.5, "FD");
    doc.setFont(LETRA.texto, "normal");
    doc.setFontSize(7);
    doc.setTextColor(...GRIS);
    doc.text(c.titulo.toUpperCase(), x + 3, yy + 5.5);
    doc.setFont(LETRA.titular, "normal");
    doc.setFontSize(15);
    doc.setTextColor(...NOCHE);
    doc.text(c.valor, x + 3, yy + 13.5);
    doc.setFont(LETRA.cifras, "normal");
    doc.setFontSize(7.5);
    const negativo = c.cambio.startsWith("−");
    doc.setTextColor(...(c.cambio === "—" ? GRIS : negativo ? NARANJA : CIELO));
    doc.text(c.cambio === "—" ? "sin comparación" : `${c.cambio} vs. hace 7 días`, x + 3, yy + 19);
  });
  return y + 2 * alto + 4 + 6;
}

/** Barras horizontales: la venta con IVA de cada tienda, con su peso. */
function barras(doc: jsPDF, y: number, b: BloquePedidos): number {
  const total = b.total.total;
  if (b.porNegocio.length === 0 || total <= 0) {
    doc.setFont(LETRA.texto, "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(...GRIS);
    doc.text("No entró venta.", M, y);
    return y + 8;
  }
  const etiqueta = 52;
  const cifra = 44;
  const largo = UTIL - etiqueta - cifra;
  const max = Math.max(...b.porNegocio.map((n) => n.total));
  for (const n of b.porNegocio) {
    doc.setFont(LETRA.texto, "normal");
    doc.setFontSize(9);
    doc.setTextColor(...TINTA);
    doc.text(doc.splitTextToSize(n.nombre, etiqueta - 3)[0] as string, M, y + 3.6);
    doc.setFillColor(235, 238, 245);
    doc.roundedRect(M + etiqueta, y, largo, 5, 1.2, 1.2, "F");
    doc.setFillColor(...MARINO);
    doc.roundedRect(M + etiqueta, y, Math.max(1.5, (largo * n.total) / max), 5, 1.2, 1.2, "F");
    doc.setFont(LETRA.cifras, "normal");
    doc.setTextColor(...NOCHE);
    doc.text(`${eur(n.total)} · ${numero((n.total / total) * 100, 0)}\u00A0%`, ANCHO - M, y + 3.6, {
      align: "right",
    });
    y += 8;
  }
  return y + 2;
}

type Hueco = { x: number; ancho: number };
const ENTERO: Hueco = { x: M, ancho: UTIL };
const MITAD_IZQ: Hueco = { x: M, ancho: (UTIL - 6) / 2 };
const MITAD_DER: Hueco = { x: M + (UTIL - 6) / 2 + 6, ancho: (UTIL - 6) / 2 };

function tablaBase(
  doc: jsPDF,
  autoTable: AutoTable,
  y: number,
  head: string[],
  body: string[][],
  derecha: number[],
  hueco: Hueco = ENTERO,
) {
  // La primera columna, fija: así las tablas de la página quedan alineadas.
  const columnStyles: Record<number, { halign?: "right"; font?: string; cellWidth?: number }> = {
    0: { cellWidth: hueco.ancho === UTIL ? 62 : hueco.ancho * 0.5 },
  };
  for (const i of derecha) columnStyles[i] = { halign: "right", font: LETRA.cifras };
  autoTable(doc, {
    startY: y,
    margin: { left: hueco.x, right: ANCHO - hueco.x - hueco.ancho },
    head: [head],
    body,
    theme: "plain",
    styles: { font: LETRA.texto, fontSize: 8.6, textColor: TINTA, cellPadding: 1.8 },
    headStyles: {
      font: LETRA.texto,
      fontStyle: "bold",
      fillColor: NOCHE,
      textColor: BLANCO,
      fontSize: 7.6,
    },
    columnStyles,
    alternateRowStyles: { fillColor: FONDO },
    didParseCell: (h) => {
      if (h.section === "head" && derecha.includes(h.column.index)) h.cell.styles.halign = "right";
    },
  });
  return finTabla(doc) + 6;
}

function tablaTipos(doc: jsPDF, autoTable: AutoTable, y: number, b: BloquePedidos): number {
  return tablaBase(
    doc,
    autoTable,
    y,
    ["Tipo de producto", "Pedidos", "Metros", "€ sin IVA", "€ / metro"],
    b.porTipo.map((t) => [
      t.nombre,
      String(t.pedidos),
      t.tipo === "textil" || t.tipo === "otros" ? "—" : metros(t.metros),
      eur(t.base),
      t.precioMetro === null ? "—" : eur(t.precioMetro),
    ]),
    [1, 2, 3, 4],
  );
}

function tablaNegocios(doc: jsPDF, autoTable: AutoTable, y: number, b: BloquePedidos): number {
  return tablaBase(
    doc,
    autoTable,
    y,
    ["De dónde viene", "Pedidos", "Metros", "€ sin IVA", "€ con IVA"],
    b.porNegocio.map((n) => [
      n.nombre,
      String(n.pedidos),
      n.metrosDtf + n.metrosUv > 0 ? metros(n.metrosDtf + n.metrosUv) : "—",
      eur(n.base),
      eur(n.total),
    ]),
    [1, 2, 3, 4],
  );
}

function tablaImportes(
  doc: jsPDF,
  autoTable: AutoTable,
  y: number,
  cab: string,
  lista: Importe[],
  hueco: Hueco = ENTERO,
): number {
  return tablaBase(
    doc,
    autoTable,
    y,
    [cab, "Apuntes", "Importe"],
    lista.map((i) => [i.nombre, String(i.apuntes), eur(i.importe)]),
    [1, 2],
    hueco,
  );
}

/** Dos tablas de importes, una al lado de la otra, desde la misma página y altura. */
function dosTablas(
  doc: jsPDF,
  autoTable: AutoTable,
  y: number,
  izq: [string, Importe[]],
  der: [string, Importe[]],
): number {
  const pagina = doc.getNumberOfPages();
  const a = tablaImportes(doc, autoTable, y, izq[0], izq[1], MITAD_IZQ);
  const paginasIzq = doc.getNumberOfPages();
  doc.setPage(pagina);
  const b = tablaImportes(doc, autoTable, y, der[0], der[1], MITAD_DER);
  const paginasDer = doc.getNumberOfPages();
  if (paginasIzq === pagina && paginasDer === pagina) return Math.max(a, b);
  // Alguna saltó de página: se sigue en la última, tras la que acabó en ella.
  doc.setPage(paginasDer);
  return paginasIzq > paginasDer ? a : paginasDer > paginasIzq ? b : Math.max(a, b);
}

function nota(doc: jsPDF, y: number, texto: string): number {
  doc.setFont(LETRA.texto, "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...GRIS);
  const lineas = doc.splitTextToSize(texto, UTIL) as string[];
  doc.text(texto, M, y, { maxWidth: UTIL, align: "justify", lineHeightFactor: 1.35 });
  return y + lineas.length * 4.2 + 3;
}

/** Salta de página si lo que viene no cabe. */
function sitio(doc: jsPDF, y: number, hace: number, r: ResumenCorreoDiario, corte = ""): number {
  if (y + hace <= 280) return y;
  doc.addPage();
  cabecera(doc, r, "Cierre del día · detalle (sigue)", corte);
  return 38;
}

export async function generarPdfCierreDiario(
  r: ResumenCorreoDiario,
  anterior?: ResumenCorreoDiario,
  ayer?: Ayer,
  corte?: string,
): Promise<Uint8Array> {
  const [{ jsPDF }, autoTableMod] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const autoTable = autoTableMod.default;
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  await registrarFuentesPdf(doc);
  doc.setProperties({
    title: `Cierre del día · ${fechaCorta(r.dia)}`,
    subject: "Cierre del día",
    author: "DTI",
  });

  // Página 1: el resumen de gerente.
  cabecera(doc, r, "Cierre del día · resumen para gerencia", corte);
  let y = 38;
  if (ayer) y = recuadroAyer(doc, y, ayer);
  y = seccion(doc, y, "En 30 segundos");
  y = frases(doc, y + 1, r, anterior);
  y = seccion(
    doc,
    y + 2,
    "Cifras clave",
    anterior ? `Frente al ${fechaCorta(anterior.dia)}` : undefined,
  );
  y = tarjetas(doc, y, r, anterior);
  y = seccion(doc, y, "De dónde viene la venta", "Pedidos entrados, € con IVA");
  y = barras(doc, y, r.entrados);
  if (r.entrados.porTipo.length) {
    y = sitio(doc, y, 30, r, corte);
    const i = indicadores(r);
    y = seccion(
      doc,
      y + 2,
      "Por tipo de producto",
      i.precioMetroDtf !== null
        ? `DTF/DTI a ${eur(i.precioMetroDtf)} el metro de media`
        : undefined,
    );
    y = tablaTipos(doc, autoTable, y, r.entrados);
  }

  // Página 2: el detalle.
  doc.addPage();
  cabecera(doc, r, "Cierre del día · detalle", corte);
  y = 38;
  y = seccion(
    doc,
    y,
    `Pedidos entrados · ${pedidosTxt(r.entrados.total.pedidos)}`,
    `${r.entrados.web} web · ${r.entrados.manual} a mano`,
  );
  if (r.entrados.total.pedidos) y = tablaNegocios(doc, autoTable, y, r.entrados);
  else y = nota(doc, y, "No entró ningún pedido.");
  if (r.cancelados)
    y = nota(
      doc,
      y - 2,
      `Además, ${pedidosTxt(r.cancelados)} del día ${r.cancelados === 1 ? "está cancelado y no cuenta" : "están cancelados y no cuentan"}.`,
    );

  y = sitio(doc, y, 30, r, corte);
  y = seccion(
    doc,
    y,
    `Pedidos sacados · ${pedidosTxt(r.sacados.total.pedidos)}`,
    `En curso: ${pedidosTxt(r.pendiente.pedidos)}${r.pendiente.metros > 0 ? ` · ${metros(r.pendiente.metros)}` : ""}`,
  );
  if (r.sacados.total.pedidos) {
    y = tablaTipos(doc, autoTable, y, r.sacados);
    y = sitio(doc, y, 20, r, corte);
    y = tablaNegocios(doc, autoTable, y, r.sacados);
  } else y = nota(doc, y, "No se sacó ningún pedido.");

  y = sitio(doc, y, 30, r, corte);
  y = seccion(doc, y, `Cobrado · ${eur(r.cobrado.total)}`);
  if (r.cobrado.porMetodo.length) {
    y = dosTablas(
      doc,
      autoTable,
      y,
      ["Cómo", r.cobrado.porMetodo],
      ["De dónde viene", r.cobrado.porNegocio],
    );
  } else y = nota(doc, y, "No hay cobros apuntados ese día.");

  y = sitio(doc, y, 30, r, corte);
  y = seccion(doc, y, `Pagado · ${eur(r.pagado.total)}`);
  if (r.pagado.porProveedor.length) {
    y = dosTablas(
      doc,
      autoTable,
      y,
      ["Proveedor", r.pagado.porProveedor],
      ["Categoría", r.pagado.porCategoria],
    );
  } else y = nota(doc, y, "No hay facturas de compra pagadas ese día.");

  if (r.caja.gastos > 0 || r.caja.ingresos > 0) {
    y = sitio(doc, y, 30, r, corte);
    y = seccion(
      doc,
      y,
      `Caja · ${eur(r.caja.gastos)} de gastos · ${eur(r.caja.ingresos)} de ingresos`,
    );
    if (r.caja.detalle.length) y = tablaImportes(doc, autoTable, y, "Gasto", r.caja.detalle);
  }

  y = sitio(doc, y, 32, r, corte);
  y = seccion(doc, y + 2, "Cómo se cuenta");
  nota(
    doc,
    y,
    "Entrados: pedidos con fecha del día, sin los cancelados. Sacados: pedidos marcados ese día como enviados o entregados, sean del día que sean. " +
      "€ con IVA: lo que paga el cliente, con el envío y sin lo devuelto. € sin IVA: los productos, sin IVA ni envío. € / metro: € sin IVA entre metros. " +
      "Cobrado: cobros con fecha del día, sin propinas. Pagado: facturas de compra con fecha de pago de ese día, por su líquido (sin el anticipo de su proforma). " +
      "Los gastos de caja van aparte de lo pagado: si una compra en efectivo también se apuntó en Caja, saldría dos veces. " +
      "Las variaciones comparan con el mismo día de la semana anterior.",
  );

  pie(doc);
  return new Uint8Array(doc.output("arraybuffer"));
}
