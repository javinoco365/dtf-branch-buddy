import { describe, expect, it } from "vitest";
import {
  claveCliente,
  diaDeLaSemana,
  normalizarEmail,
  normalizarTelefono,
  ordenPorCliente,
} from "./cliente-contacto";

describe("normalizarTelefono", () => {
  it("deja solo las cifras y quita el prefijo de España", () => {
    expect(normalizarTelefono("+34 600 11 22 33")).toBe("600112233");
    expect(normalizarTelefono("0034600112233")).toBe("600112233");
    expect(normalizarTelefono("600-112-233")).toBe("600112233");
  });

  it("un teléfono de otro país conserva su prefijo", () => {
    expect(normalizarTelefono("+351 912 345 678")).toBe("351912345678");
  });

  it("sin cifras suficientes, nada", () => {
    expect(normalizarTelefono("")).toBeNull();
    expect(normalizarTelefono(null)).toBeNull();
    expect(normalizarTelefono("123")).toBeNull();
  });
});

describe("normalizarEmail", () => {
  it("minúsculas y sin espacios", () => {
    expect(normalizarEmail(" Juan@Ejemplo.ES ")).toBe("juan@ejemplo.es");
  });
  it("lo que no es un correo, nada", () => {
    expect(normalizarEmail("sin correo")).toBeNull();
    expect(normalizarEmail(undefined)).toBeNull();
  });
});

describe("claveCliente", () => {
  it("manda el correo; si no hay, el teléfono", () => {
    expect(claveCliente("A@b.es", "600112233")).toBe("email:a@b.es");
    expect(claveCliente("", "+34 600 112 233")).toBe("tel:600112233");
    expect(claveCliente(null, null)).toBeNull();
  });
});

describe("ordenPorCliente", () => {
  it("cuenta los pedidos de cada cliente en orden, sin los que no cuentan", () => {
    const pedidos = [
      { id: 1, k: "email:a", ok: true },
      { id: 2, k: "email:b", ok: true },
      { id: 3, k: "email:a", ok: false },
      { id: 4, k: "email:a", ok: true },
      { id: 5, k: null, ok: true },
    ];
    const orden = ordenPorCliente(
      pedidos,
      (p) => p.k,
      (p) => p.ok,
    );
    expect(pedidos.map((p) => orden.get(p))).toEqual([1, 1, null, 2, null]);
  });
});

describe("diaDeLaSemana", () => {
  it("da el día en español", () => {
    expect(diaDeLaSemana("2026-11-27")).toBe("viernes");
    expect(diaDeLaSemana("2026-11-29")).toBe("domingo");
  });
  it("sin día, nada", () => {
    expect(diaDeLaSemana("")).toBeNull();
    expect(diaDeLaSemana(null)).toBeNull();
  });
});
