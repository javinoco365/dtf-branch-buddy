import { describe, expect, it } from "vitest";
import {
  pidioFacturaWoo,
  pidioRecargoWoo,
  recargoPedidoWoo,
  esImpuestoRecargo,
  clientesInvitadosNuevos,
  nifPedidoWoo,
  nifsDeClientes,
  estadoPagoPorDevolucion,
  fechaMasAntigua,
  idsVistosWoo,
  pedidosDesaparecidos,
  totalReembolsado,
  filasDevolucionWoo,
  metodoEnvioWoo,
} from "./sync-woo";

describe("idsVistosWoo", () => {
  it("da el conjunto de ids que ha traído la página", () => {
    expect(idsVistosWoo([{ id: 432 }, { id: 430 }])).toEqual(new Set([432, 430]));
  });

  it("una página vacía da un conjunto vacío", () => {
    expect(idsVistosWoo([])).toEqual(new Set());
  });
});

describe("fechaMasAntigua", () => {
  it("coge la fecha mínima, sin fiarse del orden de la lista", () => {
    expect(
      fechaMasAntigua([
        { id: 1, date_created: "2026-09-05T10:00:00" },
        { id: 2, date_created: "2026-09-01T10:00:00" },
        { id: 3, date_created: "2026-09-03T10:00:00" },
      ]),
    ).toBe("2026-09-01T10:00:00");
  });

  it("ignora los pedidos sin fecha", () => {
    expect(fechaMasAntigua([{ id: 1, date_created: null }, { id: 2 }])).toBeNull();
  });

  it("una página vacía no tiene fecha más antigua", () => {
    expect(fechaMasAntigua([])).toBeNull();
  });
});

describe("pedidosDesaparecidos", () => {
  it("encuentra el pedido del CRM que Woo ya no trae", () => {
    // El caso que motiva la función: han borrado el 430 en WooCommerce.
    const crm = [
      { id: "a", woo_order_id: 432 },
      { id: "b", woo_order_id: 430 },
    ];
    const woo = [{ id: 432 }];
    expect(pedidosDesaparecidos(crm, woo)).toEqual([{ id: "b", woo_order_id: 430 }]);
  });

  it("no encuentra nada si todos siguen estando", () => {
    const crm = [{ id: "a", woo_order_id: 432 }];
    const woo = [{ id: 432 }, { id: 430 }];
    expect(pedidosDesaparecidos(crm, woo)).toEqual([]);
  });

  it("sin candidatos del CRM no hay nada que borrar", () => {
    expect(pedidosDesaparecidos([], [{ id: 432 }])).toEqual([]);
  });
});

describe("totalReembolsado", () => {
  it("suma los reembolsos, en positivo aunque Woo los guarde en negativo", () => {
    expect(totalReembolsado([{ total: "-3.96" }, { total: "-1.00" }])).toBeCloseTo(4.96);
  });

  it("sin reembolsos, cero", () => {
    expect(totalReembolsado([])).toBe(0);
    expect(totalReembolsado(null)).toBe(0);
    expect(totalReembolsado(undefined)).toBe(0);
  });

  it("ignora un reembolso sin importe numérico en vez de romper la suma", () => {
    expect(
      totalReembolsado([{ total: "-3.96" }, { total: null }, { total: "no es un número" }]),
    ).toBeCloseTo(3.96);
  });

  it("no se rompe si lo que llega no es un array", () => {
    expect(totalReembolsado("nada de esto")).toBe(0);
    expect(totalReembolsado({ total: "-5" })).toBe(0);
  });
});

describe("estadoPagoPorDevolucion", () => {
  it("marca reembolsado cuando lo devuelto cubre el pedido entero", () => {
    expect(estadoPagoPorDevolucion(60.5, 60.5)).toBe("reembolsado");
  });

  it("un céntimo de diferencia por redondeo no cuenta como parcial", () => {
    expect(estadoPagoPorDevolucion(60.5, 60.49)).toBe("reembolsado");
  });

  it("marca parcial cuando se ha devuelto una parte", () => {
    expect(estadoPagoPorDevolucion(100, 30)).toBe("parcial");
  });

  it("sin nada devuelto, no hay nada que cambiar", () => {
    expect(estadoPagoPorDevolucion(100, 0)).toBeNull();
  });
});

describe("clientesInvitadosNuevos", () => {
  it("da de alta al invitado que no tiene ficha todavía", () => {
    expect(
      clientesInvitadosNuevos(
        [
          {
            billing: {
              first_name: "Ana",
              last_name: "Ejemplo",
              email: "ana@example.com",
              phone: "600123456",
              city: "Huelva",
            },
          },
        ],
        new Set(),
      ),
    ).toEqual([
      {
        nombre: "Ana Ejemplo",
        email: "ana@example.com",
        telefono: "600123456",
        empresa: null,
        direccion: null,
        codigo_postal: null,
        ciudad: "Huelva",
        provincia: null,
        pais: "ES",
        nif: null,
      },
    ]);
  });

  it("un pedido con customer_id no es un invitado, aunque venga con billing", () => {
    // Ese pedido ya se resuelve por /customers; duplicarlo aquí sería la
    // misma persona con dos fichas.
    expect(
      clientesInvitadosNuevos(
        [{ customer_id: 42, billing: { email: "registrado@example.com" } }],
        new Set(),
      ),
    ).toEqual([]);
  });

  it("no da de alta a un correo que ya tiene ficha", () => {
    expect(
      clientesInvitadosNuevos(
        [{ billing: { email: "ya@example.com" } }],
        new Set(["ya@example.com"]),
      ),
    ).toEqual([]);
  });

  it("la comparación con las fichas existentes ignora mayúsculas", () => {
    expect(
      clientesInvitadosNuevos(
        [{ billing: { email: "Mayus@Example.com" } }],
        new Set(["mayus@example.com"]),
      ),
    ).toEqual([]);
  });

  it("dos pedidos de invitado con el mismo correo en la misma tanda dan una sola ficha", () => {
    // Si no, la segunda fila chocaría al insertar las dos en la misma escritura.
    const resultado = clientesInvitadosNuevos(
      [
        { billing: { first_name: "Ana", email: "ana@example.com" } },
        { billing: { first_name: "Ana", email: "ANA@EXAMPLE.COM" } },
      ],
      new Set(),
    );
    expect(resultado).toHaveLength(1);
  });

  it("sin correo, no hay con qué identificar al invitado: se ignora", () => {
    expect(clientesInvitadosNuevos([{ billing: { first_name: "Ana" } }], new Set())).toEqual([]);
    expect(clientesInvitadosNuevos([{}], new Set())).toEqual([]);
  });

  it("sin nombre, usa el correo tal cual, no lo deja en blanco", () => {
    expect(
      clientesInvitadosNuevos([{ billing: { email: "sinnombre@example.com" } }], new Set())[0]
        .nombre,
    ).toBe("sinnombre@example.com");
  });

  it("sin país, cae en España: es lo que asume el resto de la sincronización", () => {
    expect(
      clientesInvitadosNuevos([{ billing: { email: "ana@example.com" } }], new Set())[0].pais,
    ).toBe("ES");
  });
});

describe("pidioFacturaWoo", () => {
  const con = (value: unknown, key = "necesita_factura") => ({ meta_data: [{ key, value }] });

  it("entiende la casilla marcada de cualquier forma", () => {
    for (const v of ["1", "yes", "Sí", "si", "true", "on", " YES ", true, 1]) {
      expect([v, pidioFacturaWoo(con(v))]).toEqual([v, true]);
    }
    expect(pidioFacturaWoo(con("1", "_necesita_factura"))).toBe(true);
  });

  it("sin marcar o sin la clave, no", () => {
    for (const v of ["", "0", "no", "false", "off", null, undefined, 0, false]) {
      expect([v, pidioFacturaWoo(con(v))]).toEqual([v, false]);
    }
    expect(pidioFacturaWoo({})).toBe(false);
    expect(pidioFacturaWoo({ meta_data: null })).toBe(false);
    expect(pidioFacturaWoo(con("1", "otra_clave"))).toBe(false);
  });
});

describe("pidioRecargoWoo", () => {
  // Como llega el pedido DCUL-172-2026: IVA y R.E de la clase «RE General».
  const iva = {
    rate_id: 7,
    rate_code: "ES-IVA-1",
    label: "IVA",
    rate_percent: 21,
    tax_total: "1.47",
    shipping_tax_total: "1.26",
  };
  const re = {
    rate_id: 8,
    rate_code: "ES-R.E-2",
    label: "R.E",
    rate_percent: 5.2,
    tax_total: "0.36",
    shipping_tax_total: "0.31",
  };

  it("lo reconoce cuando la web cobró el recargo", () => {
    expect(pidioRecargoWoo({ tax_lines: [iva, re] })).toBe(true);
  });

  it("sin recargo, no", () => {
    expect(pidioRecargoWoo({ tax_lines: [iva] })).toBe(false);
    expect(pidioRecargoWoo({ tax_lines: [] })).toBe(false);
    expect(pidioRecargoWoo({})).toBe(false);
    expect(pidioRecargoWoo({ tax_lines: null })).toBe(false);
  });

  it("un recargo a cero no cuenta", () => {
    expect(
      pidioRecargoWoo({ tax_lines: [iva, { ...re, tax_total: "0", shipping_tax_total: "0" }] }),
    ).toBe(false);
  });

  it("cuánto recargo cobró: artículos y envío", () => {
    expect(recargoPedidoWoo({ tax_lines: [iva, re] })).toBe(0.67);
    expect(recargoPedidoWoo({ tax_lines: [iva] })).toBe(0);
    expect(recargoPedidoWoo({})).toBe(0);
  });

  it("manda el tipo: un IVA del 21 % con «RE» en el nombre no es el recargo", () => {
    expect(esImpuestoRecargo({ label: "IVA RE", rate_percent: 21 })).toBe(false);
    expect(esImpuestoRecargo({ label: "Impuesto", rate_percent: "5.2000" })).toBe(true);
    expect(esImpuestoRecargo({ rate_percent: 1.4 })).toBe(true);
    expect(esImpuestoRecargo({ rate_percent: 0.5 })).toBe(true);
  });

  it("sin tipo, por el nombre", () => {
    for (const label of ["R.E", "RE", "R.E.", "R. E.", "Recargo de equivalencia"]) {
      expect([label, esImpuestoRecargo({ label })]).toEqual([label, true]);
    }
    for (const label of ["IVA", "Tarifa", "Precio"]) {
      expect([label, esImpuestoRecargo({ label })]).toEqual([label, false]);
    }
  });
});

describe("nifPedidoWoo", () => {
  it("lee el NIF de facturación del meta_data del pedido, normalizado", () => {
    expect(nifPedidoWoo({ meta_data: [{ key: "_billing_nif", value: " 12.345.678-z " }] })).toBe(
      "12345678Z",
    );
    expect(nifPedidoWoo({ meta_data: [{ key: "billing_nif", value: "B21000000" }] })).toBe(
      "B21000000",
    );
  });

  it("si la primera clave viene vacía, prueba la otra", () => {
    expect(
      nifPedidoWoo({
        meta_data: [
          { key: "_billing_nif", value: "" },
          { key: "billing_nif", value: "B21000000" },
        ],
      }),
    ).toBe("B21000000");
  });

  it("el NIF de envío no cuenta: es de quien recibe, no de quien paga", () => {
    expect(nifPedidoWoo({ meta_data: [{ key: "_shipping_nif", value: "B21000000" }] })).toBeNull();
  });

  it("sin meta_data o sin NIF, null", () => {
    expect(nifPedidoWoo({})).toBeNull();
    expect(nifPedidoWoo({ meta_data: [{ key: "_billing_nif", value: { raro: 1 } }] })).toBeNull();
  });
});

describe("nifsDeClientes", () => {
  const pedido = (cliente: string | null, nif: string, fecha: string) => ({
    cliente,
    date_created: fecha,
    meta_data: [{ key: "_billing_nif", value: nif }],
  });

  it("con varios pedidos del mismo cliente, gana el NIF del más reciente", () => {
    const r = nifsDeClientes(
      [pedido("c1", "B2", "2026-11-02T10:00:00"), pedido("c1", "B1", "2026-10-01T10:00:00")],
      (o) => o.cliente,
    );
    expect(r.get("c1")).toBe("B2");
  });

  it("un pedido sin ficha de cliente o sin NIF no aporta nada", () => {
    const r = nifsDeClientes(
      [pedido(null, "B1", "2026-11-01"), pedido("c2", "", "2026-11-01")],
      (o) => o.cliente,
    );
    expect(r.size).toBe(0);
  });
});

describe("filasDevolucionWoo", () => {
  const embebidos = [
    { id: 901, total: "-12.10", reason: "Defecto" },
    { id: 902, total: "-5", reason: "" },
  ];

  it("guarda la fecha real del reembolso, en UTC", () => {
    const filas = filasDevolucionWoo("t1", "p1", embebidos, [
      { id: 901, date_created_gmt: "2026-09-03T22:30:00" },
      { id: 902, date_created_gmt: "2026-10-01T08:00:00" },
    ]);
    expect(filas).toEqual([
      {
        tienda_id: "t1",
        pedido_id: "p1",
        woo_refund_id: 901,
        importe: 12.1,
        motivo: "Defecto",
        fecha: "2026-09-03T22:30:00.000Z",
      },
      {
        tienda_id: "t1",
        pedido_id: "p1",
        woo_refund_id: 902,
        importe: 5,
        motivo: null,
        fecha: "2026-10-01T08:00:00.000Z",
      },
    ]);
  });

  it("sin el detalle no lleva fecha: el upsert no pisa la que hubiera", () => {
    const filas = filasDevolucionWoo("t1", "p1", embebidos, null);
    expect(filas.map((f) => "fecha" in f)).toEqual([false, false]);
    expect(filas.map((f) => f.woo_refund_id)).toEqual([901, 902]);
  });

  it("la clave idempotente sale de los reembolsos del pedido, no del detalle", () => {
    // Un reembolso del detalle que no está en el pedido no crea fila.
    const filas = filasDevolucionWoo(
      "t1",
      "p1",
      [embebidos[0]],
      [
        { id: 901, date_created_gmt: "2026-09-03T22:30:00" },
        { id: 999, date_created_gmt: "2026-09-04T00:00:00" },
      ],
    );
    expect(filas).toHaveLength(1);
    expect(filas[0].woo_refund_id).toBe(901);
  });

  it("repetir con el mismo pedido da las mismas filas (idempotente)", () => {
    const detalle = [{ id: 901, date_created_gmt: "2026-09-03T22:30:00" }];
    expect(filasDevolucionWoo("t1", "p1", embebidos, detalle)).toEqual(
      filasDevolucionWoo("t1", "p1", embebidos, detalle),
    );
  });

  it("ignora reembolsos sin id y fechas que no lo son", () => {
    const filas = filasDevolucionWoo(
      "t1",
      "p1",
      [{ total: "-3" }, { id: 7, total: "-3" }],
      [{ id: 7, date_created_gmt: "no es fecha" }],
    );
    expect(filas).toHaveLength(1);
    expect(filas[0].fecha).toBeUndefined();
  });
});

describe("metodoEnvioWoo", () => {
  it("da el título del método de envío tal como está en la tienda", () => {
    expect(
      metodoEnvioWoo({ shipping_lines: [{ method_id: "flat_rate", method_title: "Urgente 14h" }] }),
    ).toBe("Urgente 14h");
  });

  it("junta varias líneas de envío sin repetir", () => {
    expect(
      metodoEnvioWoo({
        shipping_lines: [
          { method_title: " Envío 24h " },
          { method_title: "Envío 24h" },
          { method_title: "Urgente 14h" },
        ],
      }),
    ).toBe("Envío 24h + Urgente 14h");
  });

  it("sin envío, o sin título, no hay método", () => {
    expect(metodoEnvioWoo({})).toBeNull();
    expect(metodoEnvioWoo({ shipping_lines: null })).toBeNull();
    expect(metodoEnvioWoo({ shipping_lines: [{ method_title: "  " }] })).toBeNull();
  });
});
