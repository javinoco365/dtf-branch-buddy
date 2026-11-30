import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AlertTriangle, ArrowLeft, FileText, Receipt, UserPlus } from "lucide-react";
import { eur, numeroJusto } from "@/lib/format";
import { invalidarTrasGuardar } from "@/lib/cache";
import { avisarError, mensajeDeError } from "@/lib/errores";
import { calcularTotales } from "@/dominio/importes";
import { diaEnEspana, diaLegible, fechaFacturaElegida } from "@/dominio/fecha-documento";
import {
  cabeEnTicket,
  decidirDocumento,
  explicarDecision,
  type LimitesTicket,
  type TipoFiscal,
} from "@/dominio/tickets";
import {
  conRecargo,
  lineaAEditable,
  lineasParaEmitir,
  type LineaEditable,
  type LineaEmision,
} from "@/dominio/factura-editable";
import { VistaPreviaFactura, type EmisorVista } from "./VistaPreviaFactura";
import {
  CorregirDocumento,
  type Descuadre,
  type PasoCorreccion,
  type ResultadoCorreccion,
} from "./CorregirDocumento";

/** El ticket o la factura que ya tiene el pedido. */
export type DocumentoEmitido = { id: string; tipo: string; referencia: string };

/** Lo que devuelve la preparación: el documento que ya hay, o lo necesario para emitir. */
export type DocumentoPreparado =
  | {
      ya_facturado: true;
      factura: DocumentoEmitido;
      /** El documento ya no cuadra (devolución después de emitirlo): se corrige guiado. */
      descuadre?: Descuadre | null;
    }
  | {
      ya_facturado: false;
      receptor: { nombre: string; nif: string | null; direccion: string | null };
      lineas: {
        descripcion: string;
        cantidad: number;
        unidad: string;
        precio_unitario: number;
        iva_rate: number;
        recargo_rate?: number;
      }[];
      total: number;
      tipo_fiscal: TipoFiscal | null;
      /** El día del pedido ('yyyy-mm-dd'): la fecha del documento, que no se cambia. */
      fecha_pedido?: string | null;
      limites: LimitesTicket;
      /** El cliente marcó «Quiero factura» en la web: no hay ticket. */
      pide_factura?: boolean;
      /** La web le cobró recargo de equivalencia: no hay ticket y la factura lo lleva. */
      recargo_equivalencia?: boolean;
      notas: string | null;
      /** La sociedad, para la vista previa de la factura (solo se enseña). */
      emisor?: EmisorVista;
      /** El método de pago de Ajustes › Empresa: el que se propone. */
      metodo_pago?: string | null;
    };

/**
 * Lo que se pide al emitir. Un ticket no lleva líneas: las pone quien emite,
 * desde el pedido. Una factura lleva las líneas y el método de pago que se
 * revisaron (y quizá editaron) en su vista previa: se emite con eso.
 */
export type PeticionDocumento = {
  documento: "ticket" | "factura";
  nombre: string;
  nif: string;
  direccion: string;
  tipo_fiscal: TipoFiscal | null;
  notas: string | null;
  lineas?: LineaEmision[];
  metodo_pago?: string | null;
  /** Solo factura: la fecha elegida en la vista previa ('yyyy-mm-dd'). */
  fecha?: string;
};

/**
 * Ticket o factura de un pedido, sea de tienda o de textil: la pantalla es la
 * misma y lo que cambia es de dónde se leen los datos y a qué función se
 * emite. Qué toca lo propone decidirDocumento() (src/dominio/tickets.ts).
 *
 * No emite al primer clic. Primero se preparan los datos (solo lectura) y se
 * enseñan; solo al confirmar se emite. «Emitir factura» abre antes la vista
 * previa de la factura, con todo editable salvo el número, la fecha y la
 * sociedad (decisión de Javier, 6-11-2026); lo que se escribe ahí es lo que
 * se emite. El ticket se emite directamente, como siempre. Un ticket o una factura no se pueden
 * editar ni borrar después, así que el hueco para revisar antes de emitir
 * importa más aquí que en casi cualquier otro sitio de la aplicación.
 */
export function DocumentoPedidoDialog({
  open,
  onOpenChange,
  numeroPedido,
  claveQuery,
  preparar,
  emitir,
  abrirPdf,
  alEmitir,
  corregir,
  reintentarEmision,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  numeroPedido: string;
  claveQuery: readonly unknown[];
  preparar: () => Promise<DocumentoPreparado>;
  /** El servidor emite con la fecha del pedido, siempre: no se le manda ninguna. */
  emitir: (p: PeticionDocumento) => Promise<{ id: string; referencia: string }>;
  /**
   * Genera el PDF y devuelve una URL para abrirlo, si la hay. Siempre en A4: un
   * ticket sale como factura simplificada.
   */
  abrirPdf: (id: string) => Promise<string | null>;
  alEmitir: () => void;
  /**
   * Corrige un documento que ya no cuadra: rectificativa que lo anula y
   * documento nuevo del mismo tipo (CorregirDocumento). Sin esto, el diálogo
   * solo dice que el pedido ya tiene documento.
   */
  corregir?: (
    documento: DocumentoEmitido,
    descuadre: Descuadre,
    alAvanzar: (paso: PasoCorreccion, rectificativa?: string) => void,
  ) => Promise<ResultadoCorreccion>;
  /** Solo el documento nuevo (si la rectificativa ya se emitió). */
  reintentarEmision?: (tipo: string) => Promise<{ id: string; referencia: string }>;
}) {
  const qc = useQueryClient();
  const [notas, setNotas] = useState("");
  const [nombre, setNombre] = useState("");
  const [nif, setNif] = useState("");
  const [direccion, setDireccion] = useState("");
  // Lo que se contesta cuando la regla pregunta si el cliente es particular.
  const [tipoElegido, setTipoElegido] = useState<TipoFiscal | null>(null);
  const [emitiendo, setEmitiendo] = useState(false);
  // La vista previa de la factura y lo que se edita en ella.
  const [vistaPrevia, setVistaPrevia] = useState(false);
  const [lineasEd, setLineasEd] = useState<LineaEditable[]>([]);
  const [metodoPago, setMetodoPago] = useState("");
  // La fecha de la factura: la del pedido por defecto; se puede cambiar.
  const [fechaFactura, setFechaFactura] = useState("");
  // Un ticket sale sin datos del cliente ni notas (decisión de Javier,
  // 18-11-2026). Con «Añadir datos del cliente» se enseñan y van en el ticket.
  const [datosTicket, setDatosTicket] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: claveQuery,
    queryFn: preparar,
    enabled: open,
  });

  // El formulario se rellena una vez por apertura: si los datos se vuelven a
  // leer (al volver a la pestaña), no se pisa lo que alguien ya haya escrito.
  const rellenado = useRef(false);
  useEffect(() => {
    if (!open) return;
    rellenado.current = false;
    setTipoElegido(null);
    setVistaPrevia(false);
    setDatosTicket(false);
  }, [open]);

  useEffect(() => {
    if (!data || data.ya_facturado || rellenado.current) return;
    rellenado.current = true;
    setNotas(data.notas ?? "");
    setNombre(data.receptor.nombre ?? "");
    setNif(data.receptor.nif ?? "");
    setDireccion(data.receptor.direccion ?? "");
    setLineasEd(data.lineas.map(lineaAEditable));
    setMetodoPago(data.metodo_pago ?? "");
    setFechaFactura(data.fecha_pedido ?? diaEnEspana(new Date()));
  }, [data]);

  // El documento que no cuadra, congelado al abrir: tras la rectificativa la
  // preparación ya no lo trae (el pedido se queda sin documento) y el
  // asistente no puede desaparecer a mitad de camino.
  const [aCorregir, setACorregir] = useState<{
    factura: DocumentoEmitido;
    descuadre: Descuadre;
  } | null>(null);
  useEffect(() => {
    if (!open) setACorregir(null);
  }, [open]);
  useEffect(() => {
    if (aCorregir || !data?.ya_facturado || !data.descuadre) return;
    setACorregir({ factura: data.factura, descuadre: data.descuadre });
  }, [data, aCorregir]);
  const corrigiendo = !!(aCorregir && corregir && reintentarEmision);
  // Corrigiendo, el formulario de emitir no se enseña aunque los datos se
  // refresquen tras la rectificativa: lo emite el asistente.
  const preparado = data && !data.ya_facturado && !corrigiendo ? data : null;
  // Si se corrigió algo, al cerrar se refresca lo leído (lista, Facturas,
  // pendientes, Gerencia) y se avisa a quien abrió el diálogo. No antes: el
  // aviso cierra el diálogo y el resultado tiene que verse.
  const corregido = useRef(false);
  const cambiarAbierto = (abierto: boolean) => {
    if (!abierto && corregido.current) {
      corregido.current = false;
      void invalidarTrasGuardar(qc);
      alEmitir();
    }
    onOpenChange(abierto);
  };
  const totales = preparado ? calcularTotales(preparado.lineas) : null;
  // Recargo de equivalencia: va solo, en todas las líneas, con el tipo que
  // corresponde a su IVA. No se escribe a mano.
  const recargo = preparado?.recargo_equivalencia === true;

  // Lo editado en la vista previa: las líneas que ya son válidas cuentan para
  // los totales mientras se escribe; para emitir tienen que serlo todas.
  const revision = useMemo(() => {
    const r = lineasParaEmitir(lineasEd);
    return r.ok ? { ...r, lineas: conRecargo(r.lineas, recargo) } : r;
  }, [lineasEd, recargo]);
  const totalesVista = useMemo(
    () =>
      calcularTotales(
        conRecargo(
          lineasEd.flatMap((l) => {
            const r = lineasParaEmitir([l]);
            return r.ok ? r.lineas : [];
          }),
          recargo,
        ),
      ),
    [lineasEd, recargo],
  );
  // La fecha del pedido, la de un ticket siempre. La factura sale con ella por
  // defecto y se puede cambiar en la vista previa, sin pasar de hoy.
  const hoy = diaEnEspana(new Date());
  const fecha = preparado?.fecha_pedido ?? hoy;
  const fechaElegida = fechaFacturaElegida(fechaFactura, fecha, hoy);
  const erroresVista = [
    ...(nombre.trim() === "" ? ["Falta el nombre del cliente"] : []),
    ...(revision.ok ? [] : revision.errores),
    ...(fechaElegida.ok ? [] : [fechaElegida.error]),
  ];
  const tipoFiscal = tipoElegido ?? preparado?.tipo_fiscal ?? null;

  // Se recalcula con lo que haya en los campos: si alguien escribe el NIF, pasa a factura.
  const decision = useMemo(
    () =>
      preparado
        ? decidirDocumento(
            preparado.total,
            {
              nombre,
              nif,
              tipo_fiscal: tipoFiscal,
              pide_factura: preparado.pide_factura,
              recargo_equivalencia: preparado.recargo_equivalencia,
            },
            preparado.limites,
          )
        : null,
    [preparado, nombre, nif, tipoFiscal],
  );

  // Con «Quiero factura» marcado en la web o con recargo de equivalencia no
  // hay ticket (la base tampoco lo deja).
  const puedeTicket =
    !!preparado &&
    !preparado.pide_factura &&
    !preparado.recargo_equivalencia &&
    cabeEnTicket(preparado.total, tipoFiscal, preparado.limites);
  const puedeFactura = nombre.trim() !== "";

  async function emitirDocumento(documento: "ticket" | "factura") {
    if (!preparado) return;
    if (documento === "factura" && !puedeFactura) {
      toast.error("Una factura necesita el nombre del cliente");
      return;
    }
    setEmitiendo(true);
    // La pestaña del PDF se abre ya, con el clic: al volver de la red el
    // navegador no deja abrir ventanas. Se le pone la dirección cuando llega.
    const ventana = window.open("", "_blank");
    try {
      const deLaVista = documento === "factura" && revision.ok;
      // Un ticket sin «Añadir datos del cliente» sale sin nombre ni notas.
      const sinDatos = documento === "ticket" && !datosTicket;
      const r = await emitir({
        documento,
        nombre: sinDatos ? "" : nombre.trim(),
        nif: nif.trim(),
        direccion: direccion.trim(),
        tipo_fiscal: tipoFiscal,
        notas: sinDatos ? null : notas.trim() || null,
        ...(deLaVista
          ? {
              lineas: revision.lineas,
              metodo_pago: metodoPago.trim() || null,
              ...(fechaElegida.ok ? { fecha: fechaElegida.fecha } : {}),
            }
          : {}),
      });
      // Emitido: todo lo leído pasa a viejo (Gerencia › Fiscal, pedidos sin
      // documento...), también si luego falla el PDF. emitir() no va por
      // useMutation y la invalidación central no lo ve.
      void invalidarTrasGuardar(qc);
      const emitido =
        documento === "ticket"
          ? `Ticket ${r.referencia} emitido`
          : `Factura ${r.referencia} emitida`;
      try {
        const url = await abrirPdf(r.id);
        if (url && ventana) ventana.location.href = url;
        else ventana?.close();
        toast.success(emitido);
      } catch (errPdf: any) {
        ventana?.close();
        toast.warning(
          `${emitido}, pero no se pudo generar el PDF: ${mensajeDeError(errPdf, "error desconocido")}`,
        );
      }
      alEmitir();
    } catch (e: unknown) {
      ventana?.close();
      avisarError(
        e,
        documento === "ticket" ? "No se pudo emitir el ticket" : "No se pudo emitir la factura",
      );
    } finally {
      setEmitiendo(false);
    }
  }
  const emitirComoTicket = () => emitirDocumento("ticket");
  // La factura pasa antes por su vista previa; se emite desde ahí.
  const emitirComoFactura = () => {
    if (!puedeFactura) {
      toast.error("Una factura necesita el nombre del cliente");
      return;
    }
    setVistaPrevia(true);
  };
  const confirmarFactura = () => {
    if (erroresVista.length > 0) {
      toast.error(erroresVista[0]);
      return;
    }
    void emitirDocumento("factura");
  };

  const principal = decision?.documento === "ticket" ? "ticket" : "factura";

  return (
    <Dialog open={open} onOpenChange={cambiarAbierto}>
      <DialogContent
        // Sin foco automático en el primer campo: en el iPhone ese foco no abre
        // el teclado y el primer toque en el campo no hacía nada (había que
        // tocar dos veces para poder escribir).
        onOpenAutoFocus={(e) => e.preventDefault()}
        className={
          vistaPrevia && preparado
            ? "max-w-4xl max-h-[95dvh] overflow-y-auto"
            : "max-w-2xl max-h-[95dvh] overflow-y-auto"
        }
      >
        {vistaPrevia && preparado ? (
          <>
            <DialogHeader>
              <DialogTitle>Revisa la factura · pedido {numeroPedido}</DialogTitle>
              <DialogDescription>
                Así saldrá. Puedes cambiar el cliente, las líneas, el método de pago y las notas: se
                emite con lo que haya aquí. El número se asigna al emitir.
                {recargo &&
                  " Lleva recargo de equivalencia: se suma solo a cada línea, con el tipo que va con su IVA."}
              </DialogDescription>
            </DialogHeader>
            <VistaPreviaFactura
              emisor={preparado.emisor ?? null}
              fecha={fechaFactura || fecha}
              fechaPedido={fecha}
              hoy={hoy}
              onFecha={setFechaFactura}
              nombre={nombre}
              nif={nif}
              direccion={direccion}
              lineas={lineasEd}
              metodoPago={metodoPago}
              notas={notas}
              totales={totalesVista}
              errores={erroresVista}
              onNombre={setNombre}
              onNif={setNif}
              onDireccion={setDireccion}
              onLineas={setLineasEd}
              onMetodoPago={setMetodoPago}
              onNotas={setNotas}
            />
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setVistaPrevia(false)} disabled={emitiendo}>
                <ArrowLeft className="mr-1 h-4 w-4" /> Volver
              </Button>
              <Button onClick={confirmarFactura} disabled={emitiendo || erroresVista.length > 0}>
                {emitiendo ? "Emitiendo…" : "Emitir factura"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            {corrigiendo ? (
              <DialogHeader>
                <DialogTitle>Corregir el documento · pedido {numeroPedido}</DialogTitle>
                <DialogDescription>
                  Hubo una devolución después de emitirlo. Te guiamos paso a paso.
                </DialogDescription>
              </DialogHeader>
            ) : (
              <DialogHeader>
                <DialogTitle>Ticket o factura · pedido {numeroPedido}</DialogTitle>
                <DialogDescription>
                  Las líneas salen del pedido. La aplicación propone qué documento toca; revísalo y
                  emite. La factura se revisa y se puede editar antes de emitirla.
                </DialogDescription>
              </DialogHeader>
            )}

            {isLoading && !corrigiendo && (
              <p className="py-6 text-center text-sm text-muted-foreground">Preparando…</p>
            )}

            {error && !corrigiendo && (
              <p className="py-6 text-center text-sm text-destructive">
                {mensajeDeError(error, "No se pudo preparar el documento")}
              </p>
            )}

            {corrigiendo && aCorregir && corregir && reintentarEmision && (
              <CorregirDocumento
                referencia={aCorregir.factura.referencia}
                tipo={aCorregir.factura.tipo}
                descuadre={aCorregir.descuadre}
                corregir={async (alAvanzar) => {
                  try {
                    return await corregir(aCorregir.factura, aCorregir.descuadre, alAvanzar);
                  } finally {
                    // Pase lo que pase, algo puede haber cambiado: se refresca al cerrar.
                    corregido.current = true;
                  }
                }}
                reintentarEmision={async () => {
                  try {
                    return await reintentarEmision(aCorregir.factura.tipo);
                  } finally {
                    corregido.current = true;
                  }
                }}
                abrirPdf={abrirPdf}
                onTerminar={() => cambiarAbierto(false)}
              />
            )}

            {data && data.ya_facturado && !corrigiendo && (
              <div className="py-6 text-center space-y-2">
                <FileText className="h-8 w-8 mx-auto text-muted-foreground" />
                <p className="text-sm">
                  Este pedido ya tiene{" "}
                  {data.factura.tipo === "simplificada" ? "el ticket" : "la factura"}{" "}
                  <strong>{data.factura.referencia}</strong>.
                </p>
                <p className="text-xs text-muted-foreground">
                  Para cambiarlo, rectifícalo desde Facturas; después se puede emitir otro.
                </p>
              </div>
            )}

            {preparado && decision && (
              <div className="space-y-4">
                <div
                  className={
                    decision.documento === "ticket" || decision.documento === "factura"
                      ? "rounded-md border p-3 text-sm"
                      : "rounded-md border border-status-pendiente/40 bg-status-pendiente/5 p-3 text-sm"
                  }
                >
                  <p className="flex items-center gap-2 font-medium">
                    {decision.documento === "ticket" ? (
                      <Receipt className="h-4 w-4 shrink-0" />
                    ) : decision.documento === "factura" ? (
                      <FileText className="h-4 w-4 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 shrink-0 text-status-pendiente" />
                    )}
                    {explicarDecision(decision)}
                  </p>
                  {decision.documento === "ticket" && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Límite del ticket para este cliente: {eur(decision.limite)}.
                    </p>
                  )}
                  {decision.documento === "preguntar_tipo" && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-xs text-muted-foreground">
                        Suma {eur(preparado.total)}: más de {eur(decision.limite)}, menos de{" "}
                        {eur(decision.limite_particular)}.
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setTipoElegido("particular")}
                      >
                        Es particular
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setTipoElegido("profesional")}
                      >
                        Es profesional o empresa
                      </Button>
                    </div>
                  )}
                  {decision.documento === "pedir_datos" &&
                    (decision.motivo === "pide_factura" || decision.motivo === "recargo" ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Rellena abajo el nombre y el NIF del cliente.
                      </p>
                    ) : (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Suma {eur(preparado.total)} y el límite es {eur(decision.limite)}. Rellena
                        abajo el nombre y el NIF.
                      </p>
                    ))}
                </div>

                {principal === "ticket" && !datosTicket ? (
                  <div className="space-y-1">
                    <Button variant="outline" size="sm" onClick={() => setDatosTicket(true)}>
                      <UserPlus className="mr-1 h-4 w-4" /> Añadir datos del cliente
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      El ticket sale sin nombre, dirección ni notas.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                      Cliente {principal === "ticket" && "(opcional en un ticket)"}
                    </Label>
                    <div className="grid gap-2 md:grid-cols-2">
                      <Input
                        placeholder="Nombre o razón social"
                        value={nombre}
                        onChange={(e) => setNombre(e.target.value)}
                        aria-label="Nombre del cliente"
                      />
                      <Input
                        placeholder="NIF"
                        value={nif}
                        onChange={(e) => setNif(e.target.value)}
                        aria-label="NIF del cliente"
                      />
                    </div>
                    <Input
                      placeholder="Dirección"
                      value={direccion}
                      onChange={(e) => setDireccion(e.target.value)}
                      aria-label="Dirección del cliente"
                    />
                    {principal === "ticket" && (
                      <p className="text-xs text-muted-foreground">
                        El ticket no lleva NIF. Si el cliente quiere factura, pulsa «Emitir
                        factura».
                      </p>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Fecha de emisión</Label>
                    <p className="flex h-10 items-center text-sm font-medium tabular-nums">
                      {diaLegible(fecha)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {principal === "ticket"
                        ? "La del pedido: no se cambia."
                        : "La del pedido; en la factura se puede cambiar al revisarla."}
                    </p>
                  </div>
                  {(principal !== "ticket" || datosTicket) && (
                    <div className="space-y-1.5">
                      <Label>Notas</Label>
                      <Input value={notas} onChange={(e) => setNotas(e.target.value)} />
                    </div>
                  )}
                </div>

                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Descripción</TableHead>
                      <TableHead className="text-right">Cantidad</TableHead>
                      <TableHead className="text-right">Precio</TableHead>
                      <TableHead className="text-right">IVA</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {preparado.lineas.map((l, i) => (
                      <TableRow key={i}>
                        <TableCell>{l.descripcion}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {numeroJusto(l.cantidad)} {l.unidad}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {eur(l.precio_unitario)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {numeroJusto(l.iva_rate, 2)}&nbsp;%
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>

                {totales && (
                  <div className="grid grid-cols-3 gap-3 text-sm pt-2 border-t">
                    <div>
                      Subtotal: <span className="font-medium">{eur(totales.base_imponible)}</span>
                    </div>
                    <div>
                      IVA: <span className="font-medium">{eur(totales.iva_total)}</span>
                    </div>
                    <div>
                      Total: <span className="font-semibold">{eur(totales.total)}</span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Corrigiendo, el asistente lleva sus propios botones. */}
            {!corrigiendo && (
              <DialogFooter className="gap-2">
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  Cancelar
                </Button>
                {preparado && decision && (
                  <>
                    {principal === "factura" && puedeTicket && (
                      <Button variant="outline" onClick={emitirComoTicket} disabled={emitiendo}>
                        Emitir ticket
                      </Button>
                    )}
                    {principal === "ticket" && (
                      <Button
                        variant="outline"
                        onClick={emitirComoFactura}
                        disabled={emitiendo || !puedeFactura}
                      >
                        Emitir factura
                      </Button>
                    )}
                    {principal === "ticket" ? (
                      <Button onClick={emitirComoTicket} disabled={emitiendo}>
                        {emitiendo ? "Emitiendo…" : "Emitir ticket"}
                      </Button>
                    ) : (
                      <Button
                        onClick={emitirComoFactura}
                        disabled={
                          emitiendo ||
                          !puedeFactura ||
                          decision.documento === "preguntar_tipo" ||
                          (decision.documento === "pedir_datos" && nif.trim() === "")
                        }
                      >
                        {emitiendo ? "Emitiendo…" : "Emitir factura"}
                      </Button>
                    )}
                  </>
                )}
              </DialogFooter>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
