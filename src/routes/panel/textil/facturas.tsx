import { createFileRoute } from "@tanstack/react-router";
import { infoEstado } from "@/dominio/estados";
import { EtiquetaEstado } from "@/components/EtiquetaEstado";
import { useFiltrosUrl, usePeriodoUrl } from "@/lib/filtros-url";
import { SelectorPeriodo } from "@/components/filtros/SelectorPeriodo";
import { enRango } from "@/dominio/periodos";
import {
  BarraFiltros,
  CampoBusqueda,
  QuitarFiltros,
  SelectFiltro,
} from "@/components/filtros/Filtros";
import { normalizarTexto } from "@/dominio/clientes";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Download, FileCheck2, FileText, Loader2, Pencil, Trash2, Undo2 } from "lucide-react";
import { EditarDocumentoDialog } from "@/components/documentos/EditarDocumentoDialog";
import { impedimentoEdicion } from "@/dominio/editar-factura";
import {
  listTextilFacturas,
  deleteTextilFactura,
  generarPdfFacturaTextil,
  urlFacturaTextil,
  rellenarPdfsTextil,
  canjearTicketTextil,
  anularTicketTextil,
} from "@/lib/textil.functions";
import { CanjearTicketDialog } from "@/components/documentos/CanjearTicketDialog";
import { PdfsPendientes } from "@/components/documentos/PdfsPendientes";
import { DescargarPdfs } from "@/components/archivo/DescargarPdfs";
import { deFacturaTextil, nombreZip } from "@/dominio/archivo";
import { situacionTicket, type SituacionTicket } from "@/dominio/tickets";
import { toast } from "sonner";
import { eur, fechaCorta } from "@/lib/format";
import { ConfirmarBorrado } from "@/components/ConfirmarBorrado";
import { contadoresDeSerie } from "@/lib/facturas.functions";
import { contadoresPorSerie, impedimentoBorrado } from "@/dominio/borrado-facturas";
import { totalesDocumentos } from "@/dominio/sumatorios";
import { SiPuede } from "@/components/SiPuede";
import { usePermisos } from "@/hooks/use-permisos";
import { avisarError } from "@/lib/errores";
import { ErrorCarga } from "@/components/ErrorCarga";
import { ConfirmarRectificativa } from "@/components/documentos/ConfirmarRectificativa";
import { CabeceraPantalla } from "@/components/CabeceraPantalla";

export const Route = createFileRoute("/panel/textil/facturas")({
  head: () => ({ meta: [{ title: "Facturas textil · DTF Culture" }] }),
  component: FacturasPage,
});

function FacturasPage() {
  const qc = useQueryClient();
  const listFn = useServerFn(listTextilFacturas);
  const [borrando, setBorrando] = useState<any>(null);
  const [anulando, setAnulando] = useState<any>(null);
  const [editandoId, setEditandoId] = useState<string | null>(null);
  const delFn = useServerFn(deleteTextilFactura);
  const {
    data = [],
    isLoading,
    error,
    refetch,
    isFetching,
  } = useQuery({ queryKey: ["textil-facturas"], queryFn: () => listFn() });
  // Por dónde va cada serie: solo la última se puede borrar.
  const contadoresFn = useServerFn(contadoresDeSerie);
  const { data: contadores = [] } = useQuery({
    queryKey: ["series-contadores"],
    queryFn: () => contadoresFn(),
  });
  const ultimos = useMemo(() => contadoresPorSerie(contadores), [contadores]);
  const impedimentoBorrando = borrando
    ? impedimentoBorrado(
        {
          estado: borrando.estado,
          serie: borrando.serie,
          ejercicio: borrando.ejercicio,
          numero: borrando.numero_serie,
        },
        ultimos,
        borrando.numero,
      )
    : null;
  // Los filtros viven en la dirección.
  const { valores: filtros, cambiar, quitar, hay } = useFiltrosUrl({ q: "", estado: "todos" });
  // Por defecto, todo: la lista se abre como siempre.
  const periodo = usePeriodoUrl("todo");
  const filtrados = useMemo(() => {
    const q = normalizarTexto(filtros.q);
    return (data as any[]).filter(
      (f) =>
        enRango(f.fecha, periodo.rango) &&
        (filtros.estado === "todos" || f.estado === filtros.estado) &&
        (!q ||
          normalizarTexto(f.numero).includes(q) ||
          normalizarTexto(f.cliente_nombre).includes(q) ||
          normalizarTexto(f.marca?.nombre).includes(q)),
    );
  }, [data, filtros.q, filtros.estado, periodo.rango]);
  // El pie suma lo filtrado: sin borradores, las rectificativas con su signo y,
  // si un ticket y la factura que lo canjeó están los dos, solo la factura.
  const totales = useMemo(
    () =>
      totalesDocumentos(
        (filtrados as any[]).map((f) => ({
          id: f.id as string,
          estado: f.estado as string,
          base: f.subtotal,
          iva: f.iva,
          total: f.total,
          sustituye_a_id: (f.sustituye_a_id as string | null) ?? null,
          rectifica_a_id: (f.rectifica_a_id as string | null) ?? null,
        })),
      ),
    [filtrados],
  );
  const del = useMutation({
    mutationFn: (id: string) => delFn({ data: { id } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["textil-facturas"] });
      qc.invalidateQueries({ queryKey: ["series-contadores"] });
      // El pedido vuelve a quedar sin documento: que el diálogo no lo recuerde.
      qc.invalidateQueries({ queryKey: ["textil-pedidos"] });
      qc.removeQueries({ queryKey: ["preparar-documento-textil"] });
      toast.success("Borrada. Su número lo cogerá la siguiente.");
    },
    onError: (e: any) => avisarError(e),
  });

  const [generando, setGenerando] = useState<string | null>(null);
  // El visor abre los PDF guardados, pero no genera, canjea ni anula.
  const { escribir } = usePermisos();
  const generarFn = useServerFn(generarPdfFacturaTextil);
  const urlFn = useServerFn(urlFacturaTextil);
  const rellenarFn = useServerFn(rellenarPdfsTextil);
  const canjearFn = useServerFn(canjearTicketTextil);
  const anularFn = useServerFn(anularTicketTextil);
  const [canjeando, setCanjeando] = useState<any>(null);

  // Qué le ha pasado a cada ticket: canjeado, anulado o intacto.
  const situaciones = useMemo(() => {
    const docs = (data as any[]).map((f) => ({
      id: f.id as string,
      referencia: f.numero as string,
      rectifica_a_id: (f.rectifica_a_id as string | null) ?? null,
      sustituye_a_id: (f.sustituye_a_id as string | null) ?? null,
    }));
    const mapa = new Map<string, SituacionTicket>();
    for (const f of data as any[]) {
      if (f.tipo === "simplificada") mapa.set(f.id, situacionTicket(f.id, docs));
    }
    return mapa;
  }, [data]);

  // Anular no borra ni modifica el ticket: emite su rectificativa, las mismas
  // líneas en negativo. Los dos quedan en el libro y suman cero.
  const anular = useMutation({
    mutationFn: (id: string) => anularFn({ data: { factura_id: id } }),
    onSuccess: (r: any) => {
      toast.success(`Ticket anulado con la rectificativa ${r.referencia}`);
      setAnulando(null);
      qc.invalidateQueries({ queryKey: ["textil-facturas"] });
    },
    onError: (e: any) => avisarError(e, "No se pudo anular"),
  });

  /**
   * Genera el PDF si hace falta y lo abre.
   *
   * La ventana se abre ANTES de la llamada, no después: un navegador solo
   * permite abrir pestañas mientras dura el gesto del usuario, y al volver de
   * una espera de red ya la ha bloqueado. Se abre vacía y se le pone la
   * dirección cuando llega.
   */
  async function abrirPdf(factura: any) {
    const ventana = window.open("", "_blank");
    setGenerando(factura.id);
    try {
      if (!factura.pdf_path) {
        if (!escribir) {
          throw new Error(
            "El PDF de este documento todavía no está guardado. Lo genera un administrador al abrirlo.",
          );
        }
        await generarFn({ data: { factura_id: factura.id } });
        qc.invalidateQueries({ queryKey: ["textil-facturas"] });
      }
      const { url } = (await urlFn({ data: { factura_id: factura.id } })) as {
        url: string | null;
      };
      if (!url) throw new Error("No se pudo obtener el PDF");
      if (ventana) ventana.location.href = url;
      else window.location.href = url;
    } catch (e: any) {
      ventana?.close();
      avisarError(e, "No se pudo generar el PDF");
    } finally {
      setGenerando(null);
    }
  }

  return (
    <div className="space-y-4">
      <CabeceraPantalla
        subtitulo="Las facturas se generan al convertir un presupuesto aceptado."
        acciones={
          <DescargarPdfs
            docs={(filtrados as any[]).map(deFacturaTextil)}
            nombreZip={nombreZip(periodo.seleccion, periodo.rango, "Facturas_textil")}
          />
        }
      />
      <BarraFiltros>
        <CampoBusqueda
          valor={filtros.q}
          alCambiar={(q) => cambiar({ q })}
          placeholder="Buscar nº, cliente o marca…"
        />
        <SelectFiltro
          etiqueta="Estado"
          valor={filtros.estado}
          alCambiar={(estado) => cambiar({ estado })}
          opciones={[
            { valor: "todos", etiqueta: "Todos los estados" },
            ...[...new Set((data as any[]).map((f) => String(f.estado)))]
              .sort()
              .map((e) => ({ valor: e, etiqueta: infoEstado("factura", e).etiqueta })),
          ]}
        />
        <SelectorPeriodo periodo={periodo} />
        <QuitarFiltros visible={hay()} alQuitar={() => quitar()} />
      </BarraFiltros>
      {escribir && (
        <PdfsPendientes
          faltan={(data as any[]).filter((f) => f.estado !== "borrador" && !f.pdf_path).length}
          generar={(excluir) => rellenarFn({ data: { excluir, limite: 3 } })}
          alTerminar={() => qc.invalidateQueries({ queryKey: ["textil-facturas"] })}
        />
      )}
      <Card>
        <CardContent className="p-0">
          <Table movil="tarjetas">
            <TableHeader>
              <TableRow>
                <TableHead>Nº</TableHead>
                <TableHead>Fecha</TableHead>
                <TableHead>Cliente</TableHead>
                <TableHead>Marca</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {!isLoading && error && (
                <ErrorCarga
                  error={error}
                  que="las facturas"
                  onReintentar={refetch}
                  reintentando={isFetching}
                  colSpan={7}
                />
              )}
              {(isLoading || (!error && data.length === 0)) && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                    {isLoading ? "Cargando…" : "Sin facturas."}
                  </TableCell>
                </TableRow>
              )}
              {filtrados.map((f: any) => (
                <TableRow key={f.id}>
                  <TableCell className="font-mono text-xs whitespace-nowrap">
                    {f.numero}
                    {f.tipo === "simplificada" && (
                      <Badge variant="outline" className="ml-2 font-sans">
                        Ticket
                      </Badge>
                    )}
                    {situaciones.get(f.id)?.canjeado_por && (
                      <div className="font-sans text-[11px] text-muted-foreground">
                        Canjeado por {situaciones.get(f.id)?.canjeado_por}
                      </div>
                    )}
                    {situaciones.get(f.id)?.rectificado_por && (
                      <div className="font-sans text-[11px] text-muted-foreground">
                        Anulado por {situaciones.get(f.id)?.rectificado_por}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>{fechaCorta(f.fecha)}</TableCell>
                  <TableCell>
                    {f.cliente_nombre ??
                      (f.tipo === "simplificada" ? (
                        <span className="text-muted-foreground">Venta de mostrador</span>
                      ) : (
                        "—"
                      ))}
                  </TableCell>
                  <TableCell>
                    {f.marca ? (
                      <span className="flex items-center gap-1.5 text-xs">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ background: f.marca.color ?? "#3b82f6" }}
                        />
                        {f.marca.nombre}
                      </span>
                    ) : (
                      <span className="text-muted-foreground text-xs">—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <EtiquetaEstado tipo="factura" valor={f.estado} />
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {eur(Number(f.total))}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <Button
                      aria-label={
                        f.pdf_path
                          ? "Abrir el PDF"
                          : escribir
                            ? "Generar el PDF"
                            : "Todavía sin PDF guardado"
                      }
                      variant="ghost"
                      size="icon"
                      title={
                        f.pdf_path
                          ? "Abrir el PDF"
                          : escribir
                            ? "Generar el PDF"
                            : "Todavía sin PDF guardado"
                      }
                      disabled={
                        generando === f.id || f.estado === "borrador" || (!escribir && !f.pdf_path)
                      }
                      onClick={() => abrirPdf(f)}
                    >
                      {generando === f.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : f.pdf_path ? (
                        <Download className="h-4 w-4" />
                      ) : (
                        <FileText className="h-4 w-4" />
                      )}
                    </Button>
                    {escribir && situaciones.get(f.id)?.admite_cambios && (
                      <>
                        <Button
                          variant="ghost"
                          size="icon"
                          title="Canjear por factura"
                          aria-label="Canjear por factura"
                          onClick={() => setCanjeando(f)}
                        >
                          <FileCheck2 className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          title="Anular con una rectificativa"
                          aria-label="Anular con una rectificativa"
                          disabled={anular.isPending}
                          onClick={() => setAnulando(f)}
                        >
                          <Undo2 className="h-4 w-4 text-destructive" />
                        </Button>
                      </>
                    )}
                    {escribir && !impedimentoEdicion(f, data as any[]) && (
                      <Button
                        variant="ghost"
                        size="icon"
                        title="Editar (se rehace el PDF)"
                        aria-label="Editar"
                        onClick={() => setEditandoId(f.id)}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    )}
                    <SiPuede accion="borrar">
                      <Button
                        aria-label="Borrar la factura"
                        variant="ghost"
                        size="icon"
                        onClick={() => setBorrando(f)}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </SiPuede>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            {filtrados.length > 0 && (
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={5}>
                    Total · {totales.documentos} documento{totales.documentos === 1 ? "" : "s"}
                    {totales.borradores > 0 &&
                      ` · sin ${totales.borradores} borrador${totales.borradores === 1 ? "" : "es"}`}
                    {totales.canjeados > 0 &&
                      ` · sin ${totales.canjeados} ticket${totales.canjeados === 1 ? "" : "s"} canjeado${totales.canjeados === 1 ? "" : "s"}: ya ${totales.canjeados === 1 ? "lo" : "los"} cuenta su factura`}
                  </TableCell>
                  <TableCell className="text-right font-bold tabular-nums">
                    {eur(totales.total)}
                  </TableCell>
                  <TableCell />
                </TableRow>
              </TableFooter>
            )}
          </Table>
        </CardContent>
      </Card>

      {canjeando && (
        <CanjearTicketDialog
          open={!!canjeando}
          onOpenChange={(o) => !o && setCanjeando(null)}
          referencia={canjeando.numero}
          total={Number(canjeando.total)}
          nombreInicial={canjeando.cliente_nombre ?? null}
          canjear={(d) =>
            canjearFn({
              data: {
                factura_id: canjeando.id,
                nombre: d.nombre,
                nif: d.nif,
                direccion: d.direccion || null,
              },
            })
          }
          abrirPdf={async (id) => {
            await generarFn({ data: { factura_id: id } });
            return (await urlFn({ data: { factura_id: id } })).url;
          }}
          alCanjear={() => qc.invalidateQueries({ queryKey: ["textil-facturas"] })}
        />
      )}

      <EditarDocumentoDialog
        origen="textil"
        documentoId={editandoId}
        onOpenChange={(o) => !o && setEditandoId(null)}
      />

      <ConfirmarRectificativa
        abierto={!!anulando}
        que={`el ticket ${anulando?.numero ?? ""}`}
        cargando={anular.isPending}
        onCerrar={() => setAnulando(null)}
        onConfirmar={() => anulando && anular.mutate(anulando.id)}
      />

      <ConfirmarBorrado
        abierto={!!borrando}
        onCerrar={() => setBorrando(null)}
        que={`la factura ${borrando?.numero ?? ""}`}
        cargando={del.isPending}
        consecuencias={
          borrando && borrando.estado !== "borrador" && !impedimentoBorrando
            ? [
                "Se borra del todo, con sus líneas y su PDF.",
                "Su número lo cogerá la siguiente factura de la serie.",
                "Queda constancia en el registro de auditoría.",
              ]
            : undefined
        }
        impedimento={impedimentoBorrando}
        onConfirmar={() => {
          del.mutate(borrando.id);
          setBorrando(null);
        }}
      />
    </div>
  );
}
