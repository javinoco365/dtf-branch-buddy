import { describe, expect, it } from "vitest";
import { esEnvioUrgente, metodosEnvioDe, pasaFiltroEnvio, SIN_METODO_ENVIO } from "./metodo-envio";

describe("esEnvioUrgente", () => {
  it("reconoce el urgente por el nombre", () => {
    expect(esEnvioUrgente("Urgente 14h")).toBe(true);
    expect(esEnvioUrgente("Envío URGENTE")).toBe(true);
    expect(esEnvioUrgente("Envío 24h")).toBe(false);
    expect(esEnvioUrgente(null)).toBe(false);
  });
});

describe("metodosEnvioDe", () => {
  it("da los métodos distintos, ordenados, sin vacíos", () => {
    expect(
      metodosEnvioDe([
        { metodo_envio: "Urgente 14h" },
        { metodo_envio: "Envío 24h" },
        { metodo_envio: " Urgente 14h " },
        { metodo_envio: null },
        {},
      ]),
    ).toEqual(["Envío 24h", "Urgente 14h"]);
  });

  it("sin pedidos con método, ninguno", () => {
    expect(metodosEnvioDe([{ metodo_envio: "" }])).toEqual([]);
  });
});

describe("pasaFiltroEnvio", () => {
  it("todos deja pasar todo", () => {
    expect(pasaFiltroEnvio(null, "todos")).toBe(true);
    expect(pasaFiltroEnvio("Envío 24h", "todos")).toBe(true);
  });

  it("filtra por el método exacto", () => {
    expect(pasaFiltroEnvio("Urgente 14h", "Urgente 14h")).toBe(true);
    expect(pasaFiltroEnvio("Envío 24h", "Urgente 14h")).toBe(false);
  });

  it("«sin método» deja solo los que no tienen", () => {
    expect(pasaFiltroEnvio(null, SIN_METODO_ENVIO)).toBe(true);
    expect(pasaFiltroEnvio("  ", SIN_METODO_ENVIO)).toBe(true);
    expect(pasaFiltroEnvio("Envío 24h", SIN_METODO_ENVIO)).toBe(false);
  });
});
