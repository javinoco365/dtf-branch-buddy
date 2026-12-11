/**
 * El texto del cierre del día: asunto, frases de gerente, cuerpo del correo
 * (HTML y texto plano). El detalle va en el PDF adjunto (pdf-cierre-diario.ts).
 *
 * Las cifras y qué decir salen de src/dominio/correo-diario.ts; aquí solo se
 * redactan y se pintan. El HTML lleva los estilos en línea y tablas, que es lo
 * que respetan Gmail y Outlook. Colores de la casa: azul noche y azul cielo.
 */

import {
  indicadores,
  puntosClave,
  variacion,
  type PuntoClave,
  type ResumenCorreoDiario,
} from "@/dominio/correo-diario";
import { diaLargo, eur, eurConSigno, fechaCorta, metros, numero } from "@/lib/format";

const NOCHE = "#181341";
const CIELO = "#00A8E4";
const NARANJA = "#FB8300";
const GRIS = "#5B6075";
const FONDO = "#F7F9FC";

const escapar = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const pedidosTxt = (n: number) => `${n} ${n === 1 ? "pedido" : "pedidos"}`;

/** «+12,5 %» o «−8,0 %»; «—» sin comparación. */
export function cambio(actual: number, anterior: number | undefined): string {
  if (anterior === undefined) return "—";
  const v = variacion(actual, anterior);
  if (v === null) return "—";
  return `${v >= 0 ? "+" : "−"}${numero(Math.abs(v), 1)}\u00A0%`;
}

/** El día de la semana pasada, en minúscula: «el viernes pasado». */
function diaPasado(dia: string): string {
  const semana = diaLargo(dia).split(",")[0]!.toLowerCase();
  return `el ${semana} pasado`;
}

export function asuntoCorreoDiario(r: ResumenCorreoDiario): string {
  const e = r.entrados.total;
  return `Cierre ${fechaCorta(r.dia)} · ${pedidosTxt(e.pedidos)} · ${eur(e.total)} · cobrado ${eur(r.cobrado.total)}`;
}

export type Frase = { texto: string; aviso: boolean };

/** Cada punto clave en una frase, como la diría un gerente. Las de aviso llevan `aviso`. */
export function frasesGerente(r: ResumenCorreoDiario, anterior?: ResumenCorreoDiario): Frase[] {
  const frase = (p: PuntoClave): Frase => {
    switch (p.tipo) {
      case "venta": {
        if (p.pedidos === 0) return { texto: "Hoy no ha entrado ningún pedido.", aviso: true };
        const comp =
          p.variacion === null || !anterior
            ? ""
            : p.variacion === 0
              ? `, lo mismo que ${diaPasado(anterior.dia)}`
              : `, un ${numero(Math.abs(p.variacion), 0)}\u00A0% ${p.variacion > 0 ? "más" : "menos"} que ${diaPasado(anterior.dia)}`;
        return {
          texto: `Han entrado ${pedidosTxt(p.pedidos)}${p.metros > 0 ? ` (${metros(p.metros)})` : ""} por ${eur(p.total)} con IVA${comp}.`,
          aviso: false,
        };
      }
      case "produccion": {
        const sacado =
          p.sacados === 0
            ? "No se ha sacado ningún pedido"
            : `Se han sacado ${pedidosTxt(p.sacados)}${p.metrosSacados > 0 ? ` (${metros(p.metrosSacados)})` : ""}`;
        if (p.pendientePedidos === 0)
          return { texto: `${sacado}. Producción al día: no queda nada en curso.`, aviso: false };
        const cola =
          p.saldoMetros > 0
            ? `la cola crece ${metros(p.saldoMetros)}`
            : p.saldoMetros < 0
              ? `la cola baja ${metros(-p.saldoMetros)}`
              : "la cola se mantiene";
        return {
          texto: `${sacado}; ${cola}. Quedan ${pedidosTxt(p.pendientePedidos)} en curso${p.pendienteMetros > 0 ? ` (${metros(p.pendienteMetros)})` : ""}.`,
          aviso: p.saldoMetros > 0,
        };
      }
      case "dinero": {
        if (p.cobrado === 0 && p.pagado === 0)
          return { texto: "No hay cobros ni pagos apuntados hoy.", aviso: false };
        const caja = p.gastosCaja > 0 ? ` Aparte, ${eur(p.gastosCaja)} de gastos de caja.` : "";
        return {
          texto: `Cobrado ${eur(p.cobrado)} y pagado ${eur(p.pagado)}: el día deja ${eurConSigno(p.neto)}.${caja}`,
          aviso: p.neto < 0,
        };
      }
      case "origen":
        return {
          texto: `El ${numero(p.porcentaje, 0)}\u00A0% de la venta viene de ${p.nombre}.`,
          aviso: false,
        };
      case "cancelados":
        return {
          texto: `Ojo: ${pedidosTxt(p.pedidos)} del día ${p.pedidos === 1 ? "está cancelado" : "están cancelados"}.`,
          aviso: true,
        };
      case "sin_cobros":
        return {
          texto: `Ojo: han entrado ${pedidosTxt(p.pedidos)} y no consta ningún cobro con fecha de hoy.`,
          aviso: true,
        };
    }
  };
  return puntosClave(r, anterior).map(frase);
}

export type CifraClave = { titulo: string; valor: string; cambio: string };

/** Las ocho cifras clave, con su variación frente a hace siete días. */
export function cifrasClave(r: ResumenCorreoDiario, a?: ResumenCorreoDiario): CifraClave[] {
  const e = r.entrados.total;
  const s = r.sacados.total;
  const i = indicadores(r);
  const ia = a ? indicadores(a) : undefined;
  const m = (t: { metrosDtf: number; metrosUv: number }) => t.metrosDtf + t.metrosUv;
  return [
    {
      titulo: "Pedidos entrados",
      valor: String(e.pedidos),
      cambio: cambio(e.pedidos, a?.entrados.total.pedidos),
    },
    {
      titulo: "Metros entrados",
      valor: metros(m(e)),
      cambio: cambio(m(e), a && m(a.entrados.total)),
    },
    {
      titulo: "Venta (con IVA)",
      valor: eur(e.total),
      cambio: cambio(e.total, a?.entrados.total.total),
    },
    {
      titulo: "Ticket medio",
      valor: i.ticketMedio === null ? "—" : eur(i.ticketMedio),
      cambio: i.ticketMedio === null ? "—" : cambio(i.ticketMedio, ia?.ticketMedio ?? undefined),
    },
    {
      titulo: "Pedidos sacados",
      valor: String(s.pedidos),
      cambio: cambio(s.pedidos, a?.sacados.total.pedidos),
    },
    {
      titulo: "Metros sacados",
      valor: metros(m(s)),
      cambio: cambio(m(s), a && m(a.sacados.total)),
    },
    {
      titulo: "Cobrado",
      valor: eur(r.cobrado.total),
      cambio: cambio(r.cobrado.total, a?.cobrado.total),
    },
    {
      titulo: "Pagado",
      valor: eur(r.pagado.total),
      cambio: cambio(r.pagado.total, a?.pagado.total),
    },
  ];
}

// ---------------------------------------------------------------------------
// Cuerpo del correo (HTML): el resumen de gerente. El detalle, en el PDF.
// ---------------------------------------------------------------------------

function tarjeta(titulo: string, valor: string, nota: string): string {
  return `<td style="width:25%;padding:5px;vertical-align:top">
  <div style="background:${FONDO};border:1px solid #E3E7EF;border-radius:10px;padding:10px">
    <div style="font-size:11px;color:${GRIS};text-transform:uppercase;letter-spacing:.4px">${escapar(titulo)}</div>
    <div style="font-size:19px;font-weight:700;color:${NOCHE};margin-top:3px">${escapar(valor)}</div>
    <div style="font-size:11px;color:${GRIS};margin-top:2px">${escapar(nota)}</div>
  </div>
</td>`;
}

export function htmlCorreoDiario(
  r: ResumenCorreoDiario,
  anterior?: ResumenCorreoDiario,
  enlacePanel?: string,
): string {
  const cifras = cifrasClave(r, anterior);
  const filas = [cifras.slice(0, 4), cifras.slice(4, 8)]
    .map(
      (f) =>
        `<tr>${f.map((c) => tarjeta(c.titulo, c.valor, `${c.cambio} vs. hace 7 días`)).join("")}</tr>`,
    )
    .join("");
  const lista = r.vacio
    ? `<p style="font-size:15px;color:${NOCHE}">Hoy no hay ningún movimiento: ni pedidos, ni cobros, ni pagos.</p>`
    : `<ul style="margin:0;padding-left:18px">${frasesGerente(r, anterior)
        .map(
          (f) =>
            `<li style="font-size:15px;line-height:1.45;color:${f.aviso ? NARANJA : NOCHE};margin:0 0 6px">${escapar(f.texto)}</li>`,
        )
        .join("")}</ul>`;
  const h2 = (t: string) =>
    `<h2 style="font-size:15px;color:${NOCHE};margin:18px 0 8px;border-bottom:2px solid ${CIELO};padding-bottom:4px">${t}</h2>`;

  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#FFFFFF;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:680px;margin:0 auto;padding:16px">
<div style="background:${NOCHE};color:#FFFFFF;border-radius:12px;padding:16px 18px">
  <div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:${CIELO}">Cierre del día · DTI</div>
  <div style="font-size:20px;font-weight:700;margin-top:4px">${escapar(diaLargo(r.dia))}</div>
</div>
${h2("En 30 segundos")}
${lista}
${h2("Cifras clave")}
<table role="presentation" style="width:100%;border-collapse:collapse">${filas}</table>
<p style="font-size:13px;color:${GRIS};margin:16px 0 0">El detalle (por tipo de producto, por tienda, cobros y pagos) va en el PDF adjunto.${
    enlacePanel
      ? ` <a href="${escapar(enlacePanel)}" style="color:${CIELO}">Abrir Gerencia</a>.`
      : ""
  }</p>
</div></body></html>`;
}

export function textoCorreoDiario(r: ResumenCorreoDiario, anterior?: ResumenCorreoDiario): string {
  const l: string[] = [`CIERRE DEL DÍA · ${diaLargo(r.dia)}`, ""];
  if (r.vacio) {
    l.push("Hoy no hay ningún movimiento: ni pedidos, ni cobros, ni pagos.");
    return l.join("\n");
  }
  l.push("EN 30 SEGUNDOS");
  l.push(...frasesGerente(r, anterior).map((f) => `- ${f.texto}`));
  l.push("", "CIFRAS CLAVE (variación frente a hace 7 días)");
  l.push(...cifrasClave(r, anterior).map((c) => `- ${c.titulo}: ${c.valor} (${c.cambio})`));
  l.push("", "El detalle va en el PDF adjunto.");
  return l.join("\n");
}
