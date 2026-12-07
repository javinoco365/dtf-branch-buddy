/**
 * Editar una factura o un ticket ya emitidos (decisión de Javier,
 * 7-12-2026): los documentos del CRM son el resumen que se manda a la
 * gestoría, no las facturas que se declaran, y un error se corrige en el
 * propio documento. El número, la serie y el tipo no cambian nunca.
 *
 * Lógica pura: lo que la pantalla necesita para ofrecer «Editar» y lo que el
 * servidor comprueba antes de llamar a la base, que es quien decide de verdad
 * (factura_editar() y factura_textil_editar()).
 */
import type { LineaEmision } from "./factura-editable";
import { fechaFacturaElegida } from "./fecha-documento";

/** Lo justo de un documento para saber si se puede editar. */
export type DocumentoEditable = {
  id: string;
  tipo: string | null | undefined;
  estado: string | null | undefined;
};

/** Lo justo de los demás documentos: quién rectifica o sustituye a quién. */
export type EnlaceDocumento = {
  rectifica_a_id?: string | null;
  sustituye_a_id?: string | null;
};

/**
 * Por qué no se puede editar el documento, o null si se puede. Mismas reglas
 * que la base: ni borradores, ni anuladas, ni rectificativas, ni lo que ya
 * tiene una rectificativa, ni un ticket canjeado por factura.
 */
export function impedimentoEdicion(
  doc: DocumentoEditable,
  otros: readonly EnlaceDocumento[],
): string | null {
  if (doc.estado === "borrador") return "Un borrador no se edita: se emite o se descarta.";
  if (doc.estado === "anulada") return "Está anulada.";
  if (doc.tipo === "rectificativa") {
    return "Es una rectificativa: va emparejada con la que rectifica.";
  }
  if (otros.some((o) => o.rectifica_a_id === doc.id)) {
    return "Tiene una rectificativa: ya está corregida o anulada.";
  }
  if (otros.some((o) => o.sustituye_a_id === doc.id)) {
    return "Se canjeó por factura: edita la factura del canje.";
  }
  return null;
}

/**
 * La fecha de un documento editado: un día de verdad, no posterior a hoy (en
 * Madrid) y del mismo año que su número, porque el ejercicio va en la
 * numeración.
 */
export function fechaDeEdicion(
  elegida: string,
  ejercicio: number,
  hoy: string,
): { ok: true; fecha: string } | { ok: false; error: string } {
  if (elegida.trim() === "") return { ok: false, error: "La factura necesita fecha" };
  const r = fechaFacturaElegida(elegida, elegida, hoy);
  if (!r.ok) return r;
  if (Number(r.fecha.slice(0, 4)) !== ejercicio) {
    return {
      ok: false,
      error: `La factura es del ejercicio ${ejercicio}: su fecha tiene que ser de ese año`,
    };
  }
  return r;
}

/**
 * Las líneas congeladas de un documento emitido, como líneas para emitir:
 * para cargarlas en el formulario de edición o volver a emitirlas igual.
 */
export function lineasDeDocumento(snapshot: unknown): LineaEmision[] {
  const filas = Array.isArray(snapshot) ? (snapshot as Record<string, unknown>[]) : [];
  return filas.map((l) => ({
    descripcion: String(l.descripcion ?? ""),
    cantidad: Number(l.cantidad ?? 0),
    unidad: String(l.unidad ?? "ud"),
    precio_unitario: Number(l.precio_unitario ?? 0),
    iva_rate: Number(l.iva_rate ?? 0),
    // El recargo de equivalencia congelado, si la línea lo llevaba.
    ...(Number(l.recargo_rate) > 0 ? { recargo_rate: Number(l.recargo_rate) } : {}),
  }));
}

/** ¿Lleva el documento recargo de equivalencia? Se conserva al editarlo. */
export function documentoConRecargo(
  snapshot: unknown,
  recargoTotal?: number | string | null,
): boolean {
  if (Number(recargoTotal ?? 0) !== 0) return true;
  return lineasDeDocumento(snapshot).some((l) => (l.recargo_rate ?? 0) > 0);
}
