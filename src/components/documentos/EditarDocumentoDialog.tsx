import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { fechaHora, referenciaFactura } from "@/lib/format";
import { invalidarTrasGuardar } from "@/lib/cache";
import { avisarError } from "@/lib/errores";
import { tabla } from "@/lib/rpc";
import { editarFactura } from "@/lib/facturas.functions";
import { editarFacturaTextil } from "@/lib/textil.functions";
import { calcularTotales } from "@/dominio/importes";
import { diaEnEspana, diaLegible } from "@/dominio/fecha-documento";
import {
  conRecargo,
  lineaAEditable,
  lineasParaEmitir,
  type LineaEditable,
} from "@/dominio/factura-editable";
import { documentoConRecargo, fechaDeEdicion, lineasDeDocumento } from "@/dominio/editar-factura";
import { VistaPreviaFactura, type EmisorVista } from "./VistaPreviaFactura";

/** De qué tabla es el documento: facturas de tienda o textil_facturas. */
export type OrigenDocumento = "tienda" | "textil";

/** Lo que se lee del documento para editarlo. */
type DocumentoLeido = {
  id: string;
  referencia: string;
  tipo: string;
  fecha: string;
  ejercicio: number;
  receptor: { nombre: string; nif: string; direccion: string };
  lineas: LineaEditable[];
  recargo: boolean;
  notas: string;
  metodo_pago: string;
  emisor: EmisorVista | null;
  editada_en: string | null;
  editada_por: string | null;
};

const CAMPOS_TIENDA =
  "id, serie, ejercicio, numero, tipo, fecha, receptor_snapshot, lineas_snapshot, emisor_snapshot, emisor_nombre, emisor_cif, emisor_direccion, cliente_nombre, cliente_nif, cliente_direccion, notas, metodo_pago, recargo_total, editada_en, editada_por";
const CAMPOS_TEXTIL =
  "id, numero, ejercicio, tipo, fecha, receptor_snapshot, lineas_snapshot, emisor_snapshot, cliente_nombre, cliente_nif, cliente_direccion, notas, metodo_pago, editada_en, editada_por";

const texto = (v: unknown) => (v == null ? "" : String(v));

async function leerDocumento(origen: OrigenDocumento, id: string): Promise<DocumentoLeido> {
  const { data: f, error } = await tabla(
    supabase,
    origen === "tienda" ? "facturas" : "textil_facturas",
  )
    .select(origen === "tienda" ? CAMPOS_TIENDA : CAMPOS_TEXTIL)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!f) throw new Error("No se encuentra el documento");

  const receptor = (f.receptor_snapshot ?? {}) as Record<string, unknown>;
  const emisor = (f.emisor_snapshot ?? {}) as Record<string, unknown>;
  const referencia =
    origen === "tienda" ? referenciaFactura(f.serie, f.ejercicio, f.numero) : texto(f.numero);
  return {
    id: f.id,
    referencia,
    tipo: texto(f.tipo),
    fecha: texto(f.fecha).slice(0, 10),
    ejercicio: Number(f.ejercicio),
    receptor: {
      nombre: texto(receptor.nombre ?? f.cliente_nombre),
      nif: texto(receptor.nif ?? f.cliente_nif),
      direccion: texto(receptor.direccion ?? f.cliente_direccion),
    },
    lineas: lineasDeDocumento(f.lineas_snapshot).map(lineaAEditable),
    recargo: documentoConRecargo(f.lineas_snapshot, f.recargo_total),
    notas: texto(f.notas),
    metodo_pago: texto(f.metodo_pago),
    emisor: {
      nombre: texto(emisor.razon_social ?? emisor.nombre ?? f.emisor_nombre),
      cif: texto(emisor.cif ?? f.emisor_cif),
      direccion: texto(emisor.direccion ?? f.emisor_direccion),
    },
    editada_en: f.editada_en ?? null,
    editada_por: f.editada_por ?? null,
  };
}

/** El nombre de quien editó, o su correo; vacío si no se puede ver. */
async function nombreDeUsuario(id: string): Promise<string> {
  const { data } = await supabase
    .from("profiles")
    .select("full_name, email")
    .eq("id", id)
    .maybeSingle();
  return data?.full_name || data?.email || "";
}

/**
 * Editar una factura o un ticket ya emitido (decisión de Javier, 7-12-2026):
 * son el resumen para la gestoría y un error se corrige en el propio
 * documento. La misma hoja que al emitir, con su número, que no cambia. Al
 * guardar, el PDF se rehace en el acto y lo que se abra desde el pedido o la
 * lista ya es el nuevo. Qué se puede editar lo decide la base.
 */
export function EditarDocumentoDialog({
  origen,
  documentoId,
  onOpenChange,
}: {
  origen: OrigenDocumento;
  /** El documento que se edita; null, cerrado. */
  documentoId: string | null;
  onOpenChange: (abierto: boolean) => void;
}) {
  const qc = useQueryClient();
  const open = documentoId !== null;
  const editarTiendaFn = useServerFn(editarFactura);
  const editarTextilFn = useServerFn(editarFacturaTextil);

  const {
    data: doc,
    error,
    isLoading,
  } = useQuery({
    queryKey: ["editar-documento", origen, documentoId],
    queryFn: () => leerDocumento(origen, documentoId!),
    enabled: open,
    // Siempre lo último guardado: se edita sobre lo que hay, no sobre una copia vieja.
    staleTime: 0,
    gcTime: 0,
  });
  const { data: editor } = useQuery({
    queryKey: ["perfil-nombre", doc?.editada_por],
    queryFn: () => nombreDeUsuario(doc!.editada_por!),
    enabled: !!doc?.editada_por,
  });

  const [nombre, setNombre] = useState("");
  const [nif, setNif] = useState("");
  const [direccion, setDireccion] = useState("");
  const [lineas, setLineas] = useState<LineaEditable[]>([]);
  const [metodoPago, setMetodoPago] = useState("");
  const [notas, setNotas] = useState("");
  const [fecha, setFecha] = useState("");
  const [guardando, setGuardando] = useState(false);

  // Se rellena una vez por documento: una relectura no pisa lo escrito.
  const [rellenadoDe, setRellenadoDe] = useState<string | null>(null);
  useEffect(() => {
    if (!open) setRellenadoDe(null);
  }, [open]);
  useEffect(() => {
    if (!doc || rellenadoDe === doc.id) return;
    setRellenadoDe(doc.id);
    setNombre(doc.receptor.nombre);
    setNif(doc.receptor.nif);
    setDireccion(doc.receptor.direccion);
    setLineas(doc.lineas);
    setMetodoPago(doc.metodo_pago);
    setNotas(doc.notas);
    setFecha(doc.fecha);
  }, [doc, rellenadoDe]);

  const recargo = doc?.recargo ?? false;
  const esTicket = doc?.tipo === "simplificada";
  const revision = useMemo(() => lineasParaEmitir(lineas), [lineas]);
  const totales = useMemo(
    () =>
      calcularTotales(
        conRecargo(
          lineas.flatMap((l) => {
            const r = lineasParaEmitir([l]);
            return r.ok ? r.lineas : [];
          }),
          recargo,
        ),
      ),
    [lineas, recargo],
  );
  const hoy = diaEnEspana(new Date());
  const fechaOk = doc ? fechaDeEdicion(fecha, doc.ejercicio, hoy) : null;
  const errores = [
    ...(!esTicket && nombre.trim() === "" ? ["Falta el nombre del cliente"] : []),
    ...(revision.ok ? [] : revision.errores),
    ...(fechaOk && !fechaOk.ok ? [fechaOk.error] : []),
  ];

  async function guardar() {
    if (!doc || !revision.ok || errores.length > 0) {
      if (errores[0]) toast.error(errores[0]);
      return;
    }
    setGuardando(true);
    try {
      const datos = {
        factura_id: doc.id,
        receptor: { nombre: nombre.trim(), nif: nif.trim(), direccion: direccion.trim() },
        lineas: conRecargo(revision.lineas, recargo),
        fecha,
        notas: notas.trim() || null,
        metodo_pago: metodoPago.trim() || null,
      };
      const r =
        origen === "tienda"
          ? await editarTiendaFn({ data: datos })
          : await editarTextilFn({ data: datos });
      if (r.pdf_guardado) {
        toast.success(`${r.referencia} guardada. El PDF ya es el nuevo.`);
      } else {
        toast.warning(
          `${r.referencia} guardada. El PDF no se pudo rehacer ahora: se rehará al abrirlo.`,
        );
      }
      await invalidarTrasGuardar(qc);
      onOpenChange(false);
    } catch (e) {
      avisarError(e, "No se pudo guardar");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !guardando && onOpenChange(o)}>
      <DialogContent className="max-h-[92vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            Editar {esTicket ? "ticket" : "factura"} {doc?.referencia ?? ""}
          </DialogTitle>
          <DialogDescription>
            Cambia el cliente, las líneas, la fecha, el método de pago o las notas. El número no
            cambia. Al guardar se rehace el PDF y queda constancia de quién lo cambió.
            {recargo &&
              " Lleva recargo de equivalencia: se suma solo a cada línea, con el tipo que va con su IVA."}
          </DialogDescription>
        </DialogHeader>

        {isLoading && (
          <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
          </p>
        )}
        {error && <p className="py-4 text-sm text-destructive">{(error as Error).message}</p>}

        {doc && rellenadoDe === doc.id && (
          <>
            {doc.editada_en && (
              <p className="text-xs text-muted-foreground">
                Editada el {fechaHora(doc.editada_en)}
                {editor ? ` por ${editor}` : ""}.
              </p>
            )}
            <VistaPreviaFactura
              emisor={doc.emisor}
              referencia={doc.referencia}
              titulo={esTicket ? "TICKET" : "FACTURA"}
              notaFecha={
                fecha === doc.fecha
                  ? `Del ejercicio ${doc.ejercicio}; puedes cambiarla`
                  : `Antes: ${diaLegible(doc.fecha)}`
              }
              fecha={fecha}
              fechaPedido={doc.fecha}
              hoy={hoy}
              onFecha={setFecha}
              nombre={nombre}
              nif={nif}
              direccion={direccion}
              lineas={lineas}
              metodoPago={metodoPago}
              notas={notas}
              totales={totales}
              errores={errores}
              onNombre={setNombre}
              onNif={setNif}
              onDireccion={setDireccion}
              onLineas={setLineas}
              onMetodoPago={setMetodoPago}
              onNotas={setNotas}
            />
          </>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={guardando}>
            Cancelar
          </Button>
          <Button onClick={guardar} disabled={!doc || guardando || errores.length > 0}>
            {guardando ? "Guardando…" : "Guardar cambios"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
