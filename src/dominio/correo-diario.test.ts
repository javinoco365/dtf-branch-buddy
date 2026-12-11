import { describe, expect, it } from "vitest";
import {
  comprasPagadasEnDia,
  resumenCorreoDiario,
  autorizacionValida,
  motivoRechazo,
  cabeceraEnUtf8,
  diaDeLaLlamada,
  puntosClave,
  indicadores,
  variacion,
  type CompraCorreo,
  type EntradaCorreoDiario,
  type PedidoTiendaCorreo,
  type PedidoTextilCorreo,
} from "./correo-diario";

const DIA = "2026-12-11";

function pedido(p: Partial<PedidoTiendaCorreo> & { id: string }): PedidoTiendaCorreo {
  return {
    tienda_id: "t1",
    origen: "woocommerce",
    estado: "pendiente",
    fecha_pedido: `${DIA}T10:00:00+00:00`,
    realizado_en: null,
    // 10 m a 7 €/m + 5,99 de envío: base con envío 75,99, IVA 15,96.
    subtotal: 75.99,
    iva: 15.96,
    envio: 5.99,
    total: 91.95,
    metros_total: 10,
    metros_uv: 0,
    bruta_uv: 0,
    ...p,
  };
}

function textil(p: Partial<PedidoTextilCorreo> & { id: string }): PedidoTextilCorreo {
  return {
    fecha: DIA,
    estado: "pendiente",
    realizado_en: null,
    subtotal: 100,
    iva: 21,
    envio: 0,
    total: 121,
    ...p,
  };
}

function compra(c: Partial<CompraCorreo> & { id: string }): CompraCorreo {
  return {
    proveedor: "Tintas SL",
    categoria: "consumibles",
    estado: "registrada",
    estado_pago: "pagada",
    fecha_pago: DIA,
    borrada_en: null,
    tipo_documento: "factura",
    proforma_id: null,
    liquido: 121,
    total: 121,
    ...c,
  };
}

function entrada(e: Partial<EntradaCorreoDiario> = {}): EntradaCorreoDiario {
  return {
    dia: DIA,
    negocios: [
      { id: "t1", nombre: "DTF Culture" },
      { id: "t2", nombre: "DTI 24h" },
    ],
    pedidos: [],
    pedidosTextil: [],
    cobros: [],
    compras: [],
    caja: [],
    ...e,
  };
}

describe("resumenCorreoDiario · entrados", () => {
  it("cuenta los pedidos del día con sus metros y euros, por tienda y por canal", () => {
    const r = resumenCorreoDiario(
      entrada({
        pedidos: [
          pedido({ id: "a" }),
          pedido({
            id: "b",
            tienda_id: "t2",
            origen: "manual",
            metros_total: 2,
            subtotal: 14,
            iva: 2.94,
            envio: 0,
            total: 16.94,
          }),
          // De ayer: no entra hoy.
          pedido({ id: "c", fecha_pedido: "2026-12-10T10:00:00+00:00" }),
        ],
      }),
    );
    expect(r.entrados.total).toEqual({
      pedidos: 2,
      metrosDtf: 12,
      metrosUv: 0,
      total: 108.89,
      base: 84,
    });
    expect(r.entrados.web).toBe(1);
    expect(r.entrados.manual).toBe(1);
    expect(r.entrados.porNegocio.map((n) => [n.nombre, n.pedidos, n.total])).toEqual([
      ["DTF Culture", 1, 91.95],
      ["DTI 24h", 1, 16.94],
    ]);
  });

  it("un pedido web de las 23:30 de la web es de su día, no del siguiente", () => {
    // WooCommerce guarda la hora de la web como si fuera UTC.
    const r = resumenCorreoDiario(
      entrada({ pedidos: [pedido({ id: "a", fecha_pedido: `${DIA}T23:30:00+00:00` })] }),
    );
    expect(r.entrados.total.pedidos).toBe(1);
  });

  it("un pedido mixto cuenta en DTF y en UV y reparte su base con bruta_uv", () => {
    const r = resumenCorreoDiario(
      entrada({
        pedidos: [
          pedido({
            id: "m",
            metros_total: 10,
            metros_uv: 2,
            bruta_uv: 35,
            // 70 de DTF + 35 de UV + 5,99 de envío.
            subtotal: 110.99,
            iva: 23.31,
            envio: 5.99,
            total: 134.3,
          }),
        ],
      }),
    );
    expect(r.entrados.porTipo).toEqual([
      {
        tipo: "dtf",
        nombre: "DTF/DTI por metros",
        pedidos: 1,
        metros: 10,
        base: 70,
        precioMetro: 7,
      },
      {
        tipo: "uv",
        nombre: "DTF UV por metros",
        pedidos: 1,
        metros: 2,
        base: 35,
        precioMetro: 17.5,
      },
    ]);
    expect(r.entrados.total.pedidos).toBe(1);
  });

  it("los cancelados no suman y se cuentan aparte", () => {
    const r = resumenCorreoDiario(
      entrada({
        pedidos: [pedido({ id: "a" }), pedido({ id: "x", estado: "cancelado" })],
        pedidosTextil: [textil({ id: "tx", estado: "cancelado" })],
      }),
    );
    expect(r.entrados.total.pedidos).toBe(1);
    expect(r.cancelados).toBe(2);
  });

  it("el textil va en su propio negocio y tipo, sin metros", () => {
    const r = resumenCorreoDiario(entrada({ pedidosTextil: [textil({ id: "tx" })] }));
    expect(r.entrados.porTipo).toEqual([
      {
        tipo: "textil",
        nombre: "Personalización textil",
        pedidos: 1,
        metros: 0,
        base: 100,
        precioMetro: null,
      },
    ]);
    expect(r.entrados.porNegocio[0].nombre).toBe("Personalización textil");
    expect(r.entrados.web + r.entrados.manual).toBe(0);
  });

  it("no cuenta dos veces un pedido que llega por dos consultas", () => {
    const r = resumenCorreoDiario(entrada({ pedidos: [pedido({ id: "a" }), pedido({ id: "a" })] }));
    expect(r.entrados.total.pedidos).toBe(1);
  });
});

describe("resumenCorreoDiario · sacados y pendiente", () => {
  it("sacados son los realizados ese día en España, sean del día que sean", () => {
    const r = resumenCorreoDiario(
      entrada({
        pedidos: [
          // Pedido de ayer realizado hoy a las 00:30 de España (23:30 UTC de ayer).
          pedido({
            id: "a",
            estado: "enviado",
            fecha_pedido: "2026-12-10T09:00:00+00:00",
            realizado_en: "2026-12-10T23:30:00+00:00",
          }),
          // Realizado ayer: no.
          pedido({ id: "b", estado: "enviado", realizado_en: "2026-12-10T12:00:00+00:00" }),
        ],
        pedidosTextil: [
          textil({ id: "tx", estado: "entregado", realizado_en: `${DIA}T17:00:00+00:00` }),
        ],
      }),
    );
    expect(r.sacados.total.pedidos).toBe(2);
    expect(r.sacados.total.metrosDtf).toBe(10);
    expect(r.entrados.total.pedidos).toBe(2); // b y el textil son de hoy; a, de ayer
  });

  it("pendiente: lo abierto, con sus metros de DTF y UV", () => {
    const r = resumenCorreoDiario(
      entrada({
        pedidos: [
          pedido({ id: "a", estado: "imprimiendo", metros_uv: 1.5 }),
          pedido({ id: "b", estado: "enviado" }),
          pedido({ id: "c", estado: "listo", fecha_pedido: "2026-12-01T10:00:00+00:00" }),
        ],
        pedidosTextil: [textil({ id: "tx", estado: "en_produccion" })],
      }),
    );
    expect(r.pendiente).toEqual({ pedidos: 3, metros: 21.5 });
  });
});

describe("resumenCorreoDiario · cobrado, pagado y caja", () => {
  it("cobrado: los cobros del día por método y por negocio", () => {
    const r = resumenCorreoDiario(
      entrada({
        cobros: [
          { fecha: DIA, importe: 91.95, metodo: "web", negocio: "t1" },
          { fecha: DIA, importe: "50", metodo: "efectivo", negocio: "textil" },
          { fecha: "2026-12-10", importe: 999, metodo: "web", negocio: "t1" },
        ],
      }),
    );
    expect(r.cobrado.total).toBe(141.95);
    expect(r.cobrado.porMetodo.map((m) => [m.nombre, m.importe])).toEqual([
      ["Pago en la web", 91.95],
      ["Efectivo", 50],
    ]);
    expect(r.cobrado.porNegocio.map((m) => m.nombre)).toEqual([
      "DTF Culture",
      "Personalización textil",
    ]);
  });

  it("pagado: compras pagadas ese día, por su líquido, sin borradas ni pendientes", () => {
    const r = resumenCorreoDiario(
      entrada({
        compras: [
          compra({ id: "1", liquido: 100, total: 121 }),
          compra({
            id: "2",
            proveedor: "Mensajería",
            categoria: "envios",
            liquido: null,
            total: 20,
          }),
          compra({ id: "3", borrada_en: "2026-12-11T10:00:00Z" }),
          compra({ id: "4", estado_pago: "pendiente", fecha_pago: null }),
          compra({ id: "5", fecha_pago: "2026-12-10" }),
        ],
      }),
    );
    expect(r.pagado.total).toBe(120);
    expect(r.pagado.porCategoria.map((c) => [c.nombre, c.importe])).toEqual([
      ["Consumibles DTF (tinta, film, polvo)", 100],
      ["Mensajería y envíos", 20],
    ]);
  });

  it("una proforma casada con su factura no se paga dos veces", () => {
    const pagadas = comprasPagadasEnDia(
      [
        compra({ id: "pro", tipo_documento: "proforma" }),
        compra({ id: "fac", proforma_id: "pro" }),
      ],
      DIA,
    );
    expect(pagadas.map((c) => c.id)).toEqual(["fac"]);
  });

  it("caja: gastos e ingresos del día, aparte de lo pagado", () => {
    const r = resumenCorreoDiario(
      entrada({
        caja: [
          { fecha: DIA, categoria: "gasto", concepto: "Gasolina", importe: 40 },
          { fecha: DIA, categoria: "ingreso", concepto: "Venta mostrador", importe: 25 },
        ],
      }),
    );
    expect(r.caja).toEqual({
      gastos: 40,
      ingresos: 25,
      detalle: [{ nombre: "Gasolina", importe: 40, apuntes: 1 }],
    });
    expect(r.pagado.total).toBe(0);
  });

  it("un día sin nada es vacío", () => {
    expect(resumenCorreoDiario(entrada()).vacio).toBe(true);
    expect(resumenCorreoDiario(entrada({ pedidos: [pedido({ id: "a" })] })).vacio).toBe(false);
  });
});

describe("variacion", () => {
  it("da el porcentaje y nulo si no hay con qué comparar", () => {
    expect(variacion(150, 100)).toBe(50);
    expect(variacion(50, 100)).toBe(-50);
    expect(variacion(10, 0)).toBeNull();
  });
});

describe("autorizacionValida y diaDeLaLlamada", () => {
  const S = "un-secreto-largo-de-prueba";
  it("solo con el secreto exacto", () => {
    expect(autorizacionValida(`Bearer ${S}`, S)).toBe(true);
    expect(autorizacionValida(`Bearer ${S}x`, S)).toBe(false);
    expect(autorizacionValida(null, S)).toBe(false);
  });
  it("una clave con «ñ» o tildes coincide aunque la cabecera llegue en Latin-1", () => {
    const clave = "clave-de-prueba-con-eñe-y-tildé1";
    // Lo que entrega el servidor: cada byte UTF-8 como un carácter.
    const latin1 = String.fromCharCode(...new TextEncoder().encode(`Bearer ${clave}`));
    expect(latin1.length).toBeGreaterThan(`Bearer ${clave}`.length);
    expect(autorizacionValida(latin1, clave)).toBe(true);
    expect(cabeceraEnUtf8("Bearer solo-ascii")).toBe("Bearer solo-ascii");
  });
  it("tolera espacios y saltos de línea al pegar la clave", () => {
    expect(autorizacionValida(`Bearer ${S}\n`, ` ${S}\n`)).toBe(true);
  });
  it("dice por qué rechaza, sin dar pistas de la clave", () => {
    expect(motivoRechazo(`Bearer ${S}`, undefined)).toBe("sin_secreto_en_servidor");
    expect(motivoRechazo(`Bearer ${S}`, "corta")).toBe("secreto_corto");
    expect(motivoRechazo(null, S)).toBe("sin_clave");
    expect(motivoRechazo("Bearer otra-clave-de-prueba-xx", S)).toBe("no_coincide");
    expect(motivoRechazo(`Bearer ${S}`, S)).toBeNull();
  });
  it("sin secreto, o con uno corto, la ruta queda cerrada", () => {
    expect(autorizacionValida("Bearer ", "")).toBe(false);
    expect(autorizacionValida("Bearer corto", "corto")).toBe(false);
  });
  it("el día: hoy por defecto, y nulo si no es un día", () => {
    expect(diaDeLaLlamada(null, DIA)).toBe(DIA);
    expect(diaDeLaLlamada("2026-12-01", DIA)).toBe("2026-12-01");
    expect(diaDeLaLlamada("ayer", DIA)).toBeNull();
    expect(diaDeLaLlamada("2026-13-40", DIA)).toBeNull();
    expect(diaDeLaLlamada("2026-02-31", DIA)).toBeNull();
  });
});

describe("puntosClave", () => {
  it("venta con variación, producción con saldo de metros y dinero neto", () => {
    const hoy = resumenCorreoDiario(
      entrada({
        pedidos: [
          pedido({ id: "a" }),
          pedido({ id: "b", estado: "enviado", realizado_en: `${DIA}T15:00:00Z`, metros_total: 4 }),
        ],
        cobros: [{ fecha: DIA, importe: 100, metodo: "web", negocio: "t1" }],
        compras: [compra({ id: "1", liquido: 30, total: 30 })],
      }),
    );
    const antes = resumenCorreoDiario(
      entrada({
        dia: "2026-12-04",
        pedidos: [pedido({ id: "z", fecha_pedido: "2026-12-04T10:00:00Z" })],
      }),
    );
    const p = puntosClave(hoy, antes);
    expect(p[0]).toEqual({ tipo: "venta", pedidos: 2, metros: 14, total: 183.9, variacion: 100 });
    expect(p[1]).toMatchObject({
      tipo: "produccion",
      sacados: 1,
      metrosSacados: 4,
      saldoMetros: 10,
    });
    expect(p[2]).toEqual({ tipo: "dinero", cobrado: 100, pagado: 30, neto: 70, gastosCaja: 0 });
    expect(p.find((x) => x.tipo === "sin_cobros")).toBeUndefined();
  });

  it("avisa de pedidos sin ningún cobro y de qué tienda viene el grueso", () => {
    const r = resumenCorreoDiario(
      entrada({
        pedidos: [
          pedido({ id: "a" }),
          pedido({ id: "b", tienda_id: "t2", total: 10, subtotal: 8.26, iva: 1.74, envio: 0 }),
        ],
      }),
    );
    const p = puntosClave(r);
    expect(p).toContainEqual({
      tipo: "origen",
      nombre: "DTF Culture",
      porcentaje: 90,
      negocios: 2,
    });
    expect(p).toContainEqual({ tipo: "sin_cobros", pedidos: 2 });
  });
});

describe("indicadores", () => {
  it("ticket medio y € por metro de DTF/DTI", () => {
    const r = resumenCorreoDiario(entrada({ pedidos: [pedido({ id: "a" }), pedido({ id: "b" })] }));
    expect(indicadores(r)).toEqual({ ticketMedio: 91.95, precioMetroDtf: 7 });
    expect(indicadores(resumenCorreoDiario(entrada()))).toEqual({
      ticketMedio: null,
      precioMetroDtf: null,
    });
  });
});

describe("revisión: tipos, devoluciones y proformas", () => {
  it("un pedido sin metros (tarjeta regalo) va a «otros» y no infla el € por metro", () => {
    const r = resumenCorreoDiario(
      entrada({
        pedidos: [
          pedido({ id: "a" }),
          pedido({
            id: "tarjeta",
            metros_total: 0,
            subtotal: 50,
            iva: 10.5,
            envio: 0,
            total: 60.5,
          }),
        ],
      }),
    );
    expect(r.entrados.porTipo.map((t) => [t.tipo, t.pedidos, t.base, t.precioMetro])).toEqual([
      ["dtf", 1, 70, 7],
      ["otros", 1, 50, null],
    ]);
  });

  it("un pedido solo de UV sin importes guardados va entero al UV", () => {
    const r = resumenCorreoDiario(
      entrada({
        pedidos: [
          pedido({
            id: "uv",
            metros_total: 0,
            metros_uv: 2,
            bruta_uv: 0,
            subtotal: 40.99,
            iva: 8.61,
            envio: 5.99,
            total: 49.6,
          }),
        ],
      }),
    );
    expect(r.entrados.porTipo.map((t) => [t.tipo, t.metros, t.base])).toEqual([["uv", 2, 35]]);
  });

  it("la venta resta lo devuelto, como Gerencia", () => {
    const r = resumenCorreoDiario(
      entrada({
        pedidos: [
          pedido({ id: "a", total: 200, subtotal: 165.29, iva: 34.71, envio: 0, devuelto: 50 }),
        ],
      }),
    );
    expect(r.entrados.total.total).toBe(150);
    expect(r.entrados.total.base).toBe(123.97);
  });

  it("una factura casada con una proforma ya pagada solo cuenta la diferencia", () => {
    const r = resumenCorreoDiario(
      entrada({
        compras: [
          compra({
            id: "fac",
            liquido: 350,
            total: 350,
            casado_resumen: { pago: { proforma_pagada: true, liquido_proforma: 300 } },
          }),
        ],
      }),
    );
    expect(r.pagado.total).toBe(50);
  });
});

describe("corte de las 21:00 y lo de ayer", () => {
  it("el día cuenta hasta el corte y lo de después sale como «de ayer»", () => {
    const e = entrada({
      pedidos: [
        // Web: la hora de la web guardada como UTC.
        pedido({ id: "temprano", fecha_pedido: `${DIA}T10:00:00+00:00` }),
        pedido({ id: "tarde", fecha_pedido: `${DIA}T22:40:00+00:00` }),
        // Del CRM: instante real. 20:30 UTC son las 21:30 en España (invierno).
        pedido({ id: "crm", origen: "manual", fecha_pedido: `${DIA}T20:30:00+00:00` }),
      ],
      cobros: [
        { fecha: DIA, creado_en: `${DIA}T09:00:00Z`, importe: 10, metodo: "web", negocio: "t1" },
        { fecha: DIA, creado_en: `${DIA}T21:30:00Z`, importe: 20, metodo: "web", negocio: "t1" },
        // Apuntado al día siguiente con fecha de hoy: llega «tarde».
        {
          fecha: DIA,
          creado_en: "2026-12-12T00:10:00Z",
          importe: 40,
          metodo: "web",
          negocio: "t1",
        },
      ],
      compras: [compra({ id: "c" })],
    });
    const hasta = resumenCorreoDiario(e, { hasta: "21:00" });
    const despues = resumenCorreoDiario(e, { desde: "21:00" });
    expect(hasta.entrados.total.pedidos).toBe(1);
    expect(despues.entrados.total.pedidos).toBe(2);
    expect(hasta.cobrado.total).toBe(10);
    expect(despues.cobrado.total).toBe(60);
    // El pago de una compra no tiene hora: va entero al correo de su día.
    expect(hasta.pagado.total).toBe(121);
    expect(despues.pagado.total).toBe(0);
  });

  it("los puntos clave empiezan por lo de ayer", () => {
    const ayer = resumenCorreoDiario(
      entrada({
        dia: "2026-12-10",
        pedidos: [pedido({ id: "x", fecha_pedido: "2026-12-10T22:00:00+00:00" })],
      }),
      { desde: "21:00" },
    );
    const hoy = resumenCorreoDiario(entrada(), { hasta: "21:00" });
    expect(puntosClave(hoy, undefined, { resumen: ayer, desde: "21:00" })[0]).toMatchObject({
      tipo: "rezagados",
      pedidos: 1,
      metros: 10,
    });
  });
});
