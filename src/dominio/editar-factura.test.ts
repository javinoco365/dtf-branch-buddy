import { describe, expect, it } from "vitest";
import {
  documentoConRecargo,
  fechaDeEdicion,
  impedimentoEdicion,
  lineasDeDocumento,
} from "./editar-factura";

describe("impedimentoEdicion", () => {
  const doc = { id: "a", tipo: "ordinaria", estado: "emitida" };

  it("una factura emitida o pagada se edita", () => {
    expect(impedimentoEdicion(doc, [])).toBeNull();
    expect(impedimentoEdicion({ ...doc, estado: "pagada" }, [])).toBeNull();
    expect(impedimentoEdicion({ ...doc, tipo: "simplificada", estado: "pagada" }, [])).toBeNull();
  });

  it("ni borradores, ni anuladas, ni rectificativas", () => {
    expect(impedimentoEdicion({ ...doc, estado: "borrador" }, [])).toMatch(/borrador/);
    expect(impedimentoEdicion({ ...doc, estado: "anulada" }, [])).toMatch(/anulada/);
    expect(impedimentoEdicion({ ...doc, tipo: "rectificativa" }, [])).toMatch(/rectificativa/);
  });

  it("ni lo rectificado ni el ticket canjeado", () => {
    expect(impedimentoEdicion(doc, [{ rectifica_a_id: "a" }])).toMatch(/rectificativa/);
    expect(impedimentoEdicion(doc, [{ sustituye_a_id: "a" }])).toMatch(/canjeó/);
    expect(impedimentoEdicion(doc, [{ rectifica_a_id: "b", sustituye_a_id: "c" }])).toBeNull();
  });
});

describe("fechaDeEdicion", () => {
  it("acepta un día del mismo año, no posterior a hoy", () => {
    expect(fechaDeEdicion("2026-03-10", 2026, "2026-12-07")).toEqual({
      ok: true,
      fecha: "2026-03-10",
    });
  });

  it("rechaza otro año, el futuro, un día imposible y el vacío", () => {
    expect(fechaDeEdicion("2025-12-31", 2026, "2026-12-07").ok).toBe(false);
    expect(fechaDeEdicion("2026-12-08", 2026, "2026-12-07").ok).toBe(false);
    expect(fechaDeEdicion("2026-02-30", 2026, "2026-12-07").ok).toBe(false);
    expect(fechaDeEdicion("", 2026, "2026-12-07").ok).toBe(false);
  });
});

describe("lineasDeDocumento", () => {
  it("convierte las líneas congeladas y conserva el recargo", () => {
    expect(
      lineasDeDocumento([
        { descripcion: "DTF", cantidad: "2", unidad: "m", precio_unitario: 10, iva_rate: 21 },
        { descripcion: "Envío", cantidad: 1, precio_unitario: 5, iva_rate: 21, recargo_rate: 5.2 },
      ]),
    ).toEqual([
      { descripcion: "DTF", cantidad: 2, unidad: "m", precio_unitario: 10, iva_rate: 21 },
      {
        descripcion: "Envío",
        cantidad: 1,
        unidad: "ud",
        precio_unitario: 5,
        iva_rate: 21,
        recargo_rate: 5.2,
      },
    ]);
  });

  it("sin líneas, ninguna", () => {
    expect(lineasDeDocumento(null)).toEqual([]);
  });
});

describe("documentoConRecargo", () => {
  it("por el total del recargo o por sus líneas", () => {
    expect(documentoConRecargo([], 0.67)).toBe(true);
    expect(documentoConRecargo([{ recargo_rate: 5.2 }], 0)).toBe(true);
    expect(documentoConRecargo([{ iva_rate: 21 }], 0)).toBe(false);
  });
});
