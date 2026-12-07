import { lazy, memo, Suspense, useCallback, useMemo, useState } from "react";
import { CONSULTA_TABLET, useEsMovil } from "@/hooks/use-es-movil";
import { useFiltrosUrl, usePeriodoUrl, useTextoDiferido } from "@/lib/filtros-url";
import { useTiendas } from "@/lib/periodo";
import { PERIODOS_CUADRO } from "@/dominio/periodos";
import { SelectorPeriodo } from "@/components/filtros/SelectorPeriodo";
import { format, parseISO } from "date-fns";
import { es } from "date-fns/locale";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EtiquetaPrimerPedido } from "@/components/pedidos/PrimerPedido";
import { usePrimerPedido } from "@/hooks/use-primer-pedido";
import type { ResumenPrimerPedido } from "@/dominio/primer-pedido";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  FileJson,
  FileText,
  Globe,
  Hand,
  Loader2,
  MoreVertical,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Truck,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { eur, metros, numero } from "@/lib/format";
import { esEstimado, pedidoConMetrosEstimados } from "@/dominio/metros-woo";
import { lineasDelPedido, type LineasDelPedido } from "@/dominio/linea-producto";
import { cn } from "@/lib/utils";
import { EtiquetaLineasPedido, EtiquetaUv } from "@/components/EtiquetaLinea";
import { EtiquetaPideFactura } from "@/components/EtiquetaPideFactura";
import { EtiquetaRecargo } from "@/components/EtiquetaRecargo";
import { EtiquetaEnvio } from "@/components/EtiquetaEnvio";
import { metodosEnvioDe, pasaFiltroEnvio, SIN_METODO_ENVIO } from "@/dominio/metodo-envio";
import { EtiquetaDevuelto } from "@/components/EtiquetaDevuelto";
import { diaDelPedido, ordenarPedidos } from "@/dominio/dia-pedido";
import { HORA_CORTE_POR_DEFECTO } from "@/dominio/realizado";
import { HoraPedido, RealizadoEn } from "@/components/pedidos/Realizado";
import { desglosePedido } from "@/dominio/desglose-pedido";
import { descargarCSV } from "@/lib/csv";
import {
  lineasDireccion,
  mismaDireccion as sonLaMismaDireccion,
  type Direccion,
} from "@/dominio/direcciones";
import { estadosDe, infoEstado } from "@/dominio/estados";
import { EtiquetaEstado } from "@/components/EtiquetaEstado";
import {
  deletePedido,
  listPedidos,
  updatePedidoEstado,
  type DocumentoDeLista,
} from "@/lib/pedidos.functions";
import { abrirFacturaPDF } from "@/lib/facturas.functions";
import type { Cobro } from "@/lib/cobros.functions";
import {
  devolucionesDelPedido,
  devolucionesTotal,
  resumenCobros,
  type DevolucionDePedido,
  type ResumenCobros,
} from "@/dominio/cobros";
import { baseConEnvio } from "@/dominio/kpis";
import { claseFilaCobrada } from "@/components/cobros/fila-cobrada";
import { totalesPedidos, type TotalesPedidos } from "@/dominio/sumatorios";
import { describirPedidos } from "@/dominio/sumatorios-pedidos";
// Normal y no con lazy(): EstadoCobroTexto ya sale de este módulo, y cargarlo
// de las dos formas puede romper el arranque del servidor (ver
// src/arquitectura/importaciones-mixtas.test.ts).
import { CobrosPedidoDialog, EstadoCobroTexto } from "@/components/cobros/CobrosPedidoDialog";
import { sincronizarWoo } from "@/lib/woocommerce.functions";
import {
  SUMA_SYNC_WOO_VACIA,
  sumarTandaWoo,
  textoProtegidos,
  textoQuedan,
  textoSincronizado,
} from "@/lib/sync-woo";
import { exportarPedidosParaAnalisis } from "@/lib/export-analisis";
import { delPeriodoAnterior } from "@/lib/cache";
import { AvisoActualizando } from "@/components/AvisoActualizando";
import { propsDatosDeAntes } from "@/lib/datos-de-antes";
const PedidoFormDialog = lazy(() =>
  import("@/components/PedidoFormDialog").then((m) => ({ default: m.PedidoFormDialog })),
);
const PedidoTrackingDialog = lazy(() =>
  import("@/components/PedidoTrackingDialog").then((m) => ({ default: m.PedidoTrackingDialog })),
);
const FacturarPedidoDialog = lazy(() =>
  import("@/components/FacturarPedidoDialog").then((m) => ({ default: m.FacturarPedidoDialog })),
);
const FacturarPedidosDialog = lazy(() =>
  import("@/components/documentos/FacturarPedidosDialog").then((m) => ({
    default: m.FacturarPedidosDialog,
  })),
);
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { SiPuede } from "@/components/SiPuede";
import { documentoDescuadrado } from "@/dominio/factura-desde-pedido";
import { usePermisos } from "@/hooks/use-permisos";
import { avisarError } from "@/lib/errores";
import { ConfirmarBorrado } from "@/components/ConfirmarBorrado";
import {
  consecuenciasBorrarPedido,
  efectosCambioEstado,
  resumenCambioEstado,
} from "@/dominio/cambio-estado-pedido";
import { ErrorCarga } from "@/components/ErrorCarga";

export type { Direccion };

export type PedidoFila = {
  id: string;
  tienda_id: string;
  tienda_nombre: string | null;
  woo_order_id: number | null;
  numero: string;
  estado: string;
  metros_total: number;
  /** Metros de DTF UV, subcontratado (20261110100000). Falta sin la migración. */
  metros_uv?: number | null;
  subtotal: number;
  iva: number;
  total: number;
  fecha_pedido: string;
  /** Cuándo se realizó (20261027100000): al pasar a enviado, o la fecha de completado de Woo. */
  realizado_en?: string | null;
  /** Lo que cobró la agencia por el envío, sin IVA. Vacío: se estima. */
  coste_envio_real?: number | null;
  notas: string | null;
  cliente_id: string | null;
  cliente_nombre: string | null;
  cliente_email: string | null;
  cliente_telefono: string | null;
  /** El de la ficha si tiene; si no, el que trajo el pedido. */
  cliente_nif?: string | null;
  /** Reembolsos de la web y la rebaja del importe real (woo_refund_id nulo). */
  devoluciones?: DevolucionDePedido[];
  /** Marcó «Quiero factura» en la web: no se le hace ticket. */
  necesita_factura?: boolean | null;
  /** La web le cobró recargo de equivalencia: factura con recargo, no ticket. */
  recargo_equivalencia?: boolean | null;
  /** Cuánto recargo de equivalencia cobró la web. Va dentro de `iva`. */
  recargo?: number | string | null;
  direccion_facturacion: Direccion | null;
  direccion_envio: Direccion | null;
  origen: string | null;
  metodo_pago: string | null;
  /** «Envío 24h», «Urgente 14h»… (20261207100000). Falta sin la migración. */
  metodo_envio?: string | null;
  envio: number;
  items: {
    id: string;
    descripcion: string;
    cantidad: number;
    unidad: string;
    precio_unitario: number;
    /** El tipo de IVA de la línea. Puede faltar en pedidos antiguos. */
    iva_rate: number | null;
    subtotal: number;
    iva: number;
    total: number;
    /** De dónde salen los metros (20261020100000). Falta en líneas antiguas. */
    metros_origen?: string | null;
    precio_metro_usado?: number | null;
    /** 'dtf' o 'uv' (20261110100000). Falta en líneas antiguas: son DTF. */
    linea?: string | null;
  }[];
  tracking: {
    id: string;
    transportista: string | null;
    codigo_seguimiento: string | null;
    url: string | null;
  } | null;
  /** Vacío también si la migración de cobros no está aplicada. */
  cobros: Cobro[];
  /** El ticket o la factura que cuenta para el pedido, si lo tiene. */
  documento?: DocumentoDeLista | null;
};

/** La línea de un pedido en la exportación. */
const ETIQUETA_LINEAS: Record<LineasDelPedido, string> = {
  dtf: "DTF",
  uv: "DTF UV",
  mixto: "DTF + UV",
  ninguna: "",
};

// Nombre y color de cada estado: src/dominio/estados.ts, el mismo en toda la app.
const ESTADOS = estadosDe("pedido");

const FILTROS_PEDIDOS = {
  q: "",
  estado: "todos",
  cobro: "todos",
  origen: "todos",
  tienda: "todas",
  /** DTF, DTF UV o los dos: ver linea-producto.ts. */
  linea: "todas",
  /** «Quiero factura» marcado en la web, o recargo de equivalencia. */
  factura: "todos",
  /** El método de envío de la web, o SIN_METODO_ENVIO. */
  envio: "todos",
};

/**
 * El resumen de cobros de cada pedido, calculado una vez por pedido. La clave
 * es el propio objeto: la caché de datos conserva el mismo objeto mientras el
 * pedido no cambia, y uno que cambia llega como objeto nuevo y se recalcula.
 * Antes se calculaba hasta cinco veces por pedido (filtro, exportación,
 * tarjeta, fila…).
 */
const cobrosCalculados = new WeakMap<PedidoFila, ResumenCobros>();
function cobroDe(p: PedidoFila): ResumenCobros {
  let r = cobrosCalculados.get(p);
  if (!r) {
    r = resumenCobros(p.total, p.cobros ?? [], devolucionesTotal(p.devoluciones));
    cobrosCalculados.set(p, r);
  }
  return r;
}

const CLAVE_SINCRONIZAR = ["sincronizar-woo"];
const CLAVE_EXPORTAR = ["exportar-analisis"];

export function PedidosTable({ tiendaId }: { tiendaId?: string }) {
  const queryClient = useQueryClient();
  // Los filtros viven en la dirección: sobreviven a recargar y se comparten.
  const { valores: f, cambiar, quitar, hay } = useFiltrosUrl(FILTROS_PEDIDOS);
  const buscar = useCallback((q: string) => cambiar({ q }), [cambiar]);
  // Sin «todo»: una tienda con años de pedidos no se carga de una vez.
  const periodo = usePeriodoUrl("mes");
  // Una sola vista montada: tarjetas en el móvil, tabla en el ordenador.
  // Antes se montaban las dos y el CSS escondía una: cada pedido se pintaba
  // dos veces. Al imprimir se montan las dos, como antes (ver useEsMovil).
  // Las tarjetas salen también en la tablet en vertical (< 1024 px): allí la
  // tabla de once columnas tampoco cabe y se desplazaba de lado.
  const vista = useEsMovil(CONSULTA_TABLET);
  const conTarjetas = vista.movil || vista.imprimiendo;
  const conTabla = !vista.movil || vista.imprimiendo;
  const estadoFiltro = f.estado;
  // En la vista global se puede elegir tienda, y se pide solo esa al servidor.
  const tiendaConsulta = tiendaId ?? (f.tienda !== "todas" ? f.tienda : undefined);
  const { data: tiendasLista = [] } = useTiendas();
  const [expandida, setExpandida] = useState<string | null>(null);

  const [nuevoOpen, setNuevoOpen] = useState(false);
  const [editar, setEditar] = useState<PedidoFila | null>(null);
  const [tracking, setTracking] = useState<PedidoFila | null>(null);
  const [borrar, setBorrar] = useState<PedidoFila | null>(null);
  const [facturar, setFacturar] = useState<PedidoFila | null>(null);
  const [cobrando, setCobrando] = useState<PedidoFila | null>(null);
  const [facturandoVarios, setFacturandoVarios] = useState(false);

  const { desde, hasta } = periodo.rango!;
  const list = useServerFn(listPedidos);
  const sincronizarFn = useServerFn(sincronizarWoo);
  const sincronizar = useMutation({
    mutationKey: CLAVE_SINCRONIZAR,
    mutationFn: () => sincronizarFn({ data: { tienda_id: tiendaId! } }),
    // Una sola tanda: lo que quede, y los avisos (topes, migraciones que
    // faltan), se dicen aquí en vez de callarlos. Mismos textos que Ajustes.
    onSuccess: (r) => {
      const suma = sumarTandaWoo(SUMA_SYNC_WOO_VACIA, r);
      const quedan = textoQuedan(r);
      toast.success(textoSincronizado(suma), {
        description: quedan ?? undefined,
        duration: quedan ? 15_000 : undefined,
      });
      const protegidos = textoProtegidos(suma);
      if (protegidos) toast.warning(protegidos);
      r.avisos.forEach((a) => toast.warning(a, { duration: 15_000 }));
      queryClient.invalidateQueries({ queryKey: ["pedidos"] });
      queryClient.invalidateQueries({ queryKey: ["clientes"] });
    },
    onError: (e: any) => avisarError(e, "No se pudo sincronizar"),
  });

  // Todos los pedidos de la tienda (o de todas), no solo los del periodo: es
  // para analizarlos fuera del CRM. La tienda va con el clic, y el nombre lo
  // devuelve la exportación: si el filtro cambia mientras tanto, el aviso
  // sigue hablando de lo que se exportó.
  const exportarAnalisis = useMutation({
    mutationKey: CLAVE_EXPORTAR,
    meta: { invalida: false }, // no escribe nada: no recarga
    mutationFn: (tienda: string | undefined) => exportarPedidosParaAnalisis({ tiendaId: tienda }),
    onSuccess: (r) => {
      toast.success(`Exportados ${numero(r.pedidos, 0)} pedidos de ${r.alcance}`, {
        description: r.avisos.join(" ") || undefined,
      });
    },
    onError: (e: any) => avisarError(e, "No se pudo exportar"),
  });
  // Exportar mientras se sincroniza leería pedidos a medio reescribir. Por la
  // clave, y no por el estado de cada botón, para que el bloqueo siga aunque
  // se pase de la vista de una tienda a la de todas (en esta pestaña).
  const ocupado =
    useIsMutating({ mutationKey: CLAVE_SINCRONIZAR }) +
      useIsMutating({ mutationKey: CLAVE_EXPORTAR }) >
    0;

  const setEstadoFn = useServerFn(updatePedidoEstado);
  const delFn = useServerFn(deletePedido);

  const queryKey = ["pedidos", tiendaConsulta ?? "all", desde.toISOString(), hasta.toISOString()];

  const { data, isLoading, error, isPlaceholderData, refetch, isFetching } = useQuery({
    queryKey,
    // Al cambiar de periodo, los pedidos del anterior hasta que llegan los
    // nuevos: avisados, atenuados y sin poder actuar sobre ellos (abajo). Al
    // cambiar de tienda, no: se verían pedidos de la otra.
    placeholderData: delPeriodoAnterior<Awaited<ReturnType<typeof list>>>(
      (clave) => clave[1] === (tiendaConsulta ?? "all"),
    ),
    // Los días del periodo, no los instantes: el servidor filtra por el día
    // del pedido, el mismo que lleva su ticket (ver dia-pedido.ts).
    queryFn: () =>
      list({
        data: {
          tiendaId: tiendaConsulta,
          desde: format(desde, "yyyy-MM-dd"),
          hasta: format(hasta, "yyyy-MM-dd"),
        },
      }),
  });

  // La misma lista mientras no lleguen datos nuevos: si no, cada pintado
  // recalcularía filtros, días y totales.
  const pedidos = useMemo<PedidoFila[]>(() => (data?.pedidos ?? []) as any, [data]);
  const cobrosDisponibles = data?.cobrosDisponibles ?? true;
  const horaCorte = data?.horaCorte ?? HORA_CORTE_POR_DEFECTO;
  // Los metros realizados cada día (de pedidos de ese día o de otros). Sin la
  // migración de realizado_en, no se enseñan.
  const realizadosPorDia: Record<string, number> | null = data?.conRealizado
    ? (data.realizadosPorDia ?? {})
    : null;

  // El cambio de estado. Los que salen del CRM (correo al cliente, la web) se
  // confirman antes; los internos se hacen sin preguntar y se pueden deshacer
  // desde el aviso. Y el aviso dice lo que no salió (ver cambio-estado-pedido).
  const [confirmarEstado, setConfirmarEstado] = useState<{
    pedido: PedidoFila;
    nuevo: string;
    efectos: string[];
  } | null>(null);
  const estadoMut = useMutation({
    mutationFn: (vars: CambioEstado) =>
      setEstadoFn({ data: { id: vars.pedido.id, estado: vars.nuevo as any } }),
    onSuccess: (res, vars) => {
      queryClient.invalidateQueries({ queryKey: ["pedidos"] });
      setConfirmarEstado(null);
      const etiqueta = infoEstado("pedido", vars.nuevo).etiqueta;
      const r = resumenCambioEstado(etiqueta, res, esDeLaWeb(vars.pedido));
      const anterior = vars.pedido.estado;
      // Deshacer solo si volver atrás también es interno: si no, el deshacer
      // mandaría un correo o cambiaría la web sin preguntar.
      const sePuedeDeshacer =
        !vars.deshaciendo &&
        !efectosCambioEstado({ ...datosParaCambio(vars.pedido), estado: vars.nuevo }, anterior)
          .confirmar &&
        !efectosCambioEstado(datosParaCambio(vars.pedido), vars.nuevo).confirmar;
      const accion = sePuedeDeshacer
        ? {
            label: "Deshacer",
            onClick: () =>
              mutarEstadoRef({
                pedido: { ...vars.pedido, estado: vars.nuevo },
                nuevo: anterior,
                deshaciendo: true,
              }),
          }
        : undefined;
      const opciones = {
        description: r.detalles.length ? r.detalles.join(" ") : undefined,
        action: accion,
        duration: r.tono === "aviso" ? 20_000 : accion ? 8_000 : undefined,
      };
      if (r.tono === "aviso") toast.warning(r.titulo, opciones);
      else toast.success(r.titulo, opciones);
    },
    onError: (e: any) => avisarError(e, "No se pudo cambiar el estado"),
  });
  const mutarEstadoRef = estadoMut.mutate;

  const deleteMut = useMutation({
    mutationFn: (id: string) => delFn({ data: { id } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["pedidos"] });
      toast.success("Pedido borrado");
      setBorrar(null);
    },
    onError: (e: any) => avisarError(e, "Error al borrar"),
  });

  // Las mismas funciones en cada pintado, para que una fila solo se vuelva a
  // pintar si cambia su pedido o si se abre o cierra. Reciben el pedido de la
  // fila que las llama (el de ese momento), no lo guardan.
  const { mutate: mutarEstado } = estadoMut;
  const acciones = useMemo<AccionesPedido>(
    () => ({
      alternar: (id) => setExpandida((actual) => (actual === id ? null : id)),
      cambiarEstado: (pedido, nuevo) => {
        if (nuevo === pedido.estado) return;
        const { confirmar, efectos } = efectosCambioEstado(datosParaCambio(pedido), nuevo);
        if (confirmar) setConfirmarEstado({ pedido, nuevo, efectos });
        else mutarEstado({ pedido, nuevo });
      },
      editar: setEditar,
      verTracking: setTracking,
      borrar: setBorrar,
      facturar: setFacturar,
      cobrar: setCobrando,
    }),
    [mutarEstado],
  );

  // Los métodos de envío que traen los pedidos del periodo: las opciones del filtro.
  const metodosEnvio = useMemo(() => metodosEnvioDe(pedidos), [pedidos]);

  const filtrados = useMemo(() => {
    const q = f.q.trim().toLowerCase();
    return pedidos.filter((p) => {
      if (estadoFiltro !== "todos" && p.estado !== estadoFiltro) return false;
      if (f.origen === "web" && p.origen !== "woocommerce") return false;
      if (f.origen === "manual" && p.origen === "woocommerce") return false;
      // Un pedido mixto (DTF + UV) sale con los dos filtros.
      if (f.linea === "uv" && !["uv", "mixto"].includes(lineasDelPedido(p))) return false;
      if (f.linea === "dtf" && lineasDelPedido(p) === "uv") return false;
      if (f.factura === "pide" && !p.necesita_factura) return false;
      if (f.factura === "recargo" && !p.recargo_equivalencia) return false;
      if (!pasaFiltroEnvio(p.metodo_envio, f.envio)) return false;
      if (f.cobro !== "todos") {
        // «Pendiente» incluye lo cobrado en parte: es lo que falta por cobrar.
        const e = cobroDe(p).estado;
        if (f.cobro === "pendiente" && e !== "pendiente" && e !== "parcial") return false;
        if (f.cobro === "parcial" && e !== "parcial") return false;
        if (f.cobro === "cobrado" && e !== "cobrado" && e !== "excedido") return false;
      }
      if (!q) return true;
      return (
        (p.cliente_nombre ?? "").toLowerCase().includes(q) ||
        (p.cliente_email ?? "").toLowerCase().includes(q) ||
        p.numero.toLowerCase().includes(q)
      );
    });
  }, [pedidos, f.q, f.origen, f.linea, f.cobro, f.factura, f.envio, estadoFiltro]);

  // «Facturar»: los pedidos de lo que se está viendo sin ticket ni factura, del
  // más antiguo al más nuevo. Como mucho 500 de una vez.
  // ¿Es el primer pedido de su cliente? Lo dice la base mirando todos los
  // pedidos de la empresa, no solo estos (usePrimerPedido).
  const idsVisibles = useMemo(() => filtrados.map((p) => p.id), [filtrados]);
  const primerPedido = usePrimerPedido("tienda", idsVisibles);

  const sinDocumento = useMemo(
    () =>
      ordenarPedidos(
        filtrados.filter((p) => p.estado !== "cancelado" && !p.documento),
        "antiguo",
      ),
    [filtrados],
  );

  // Por el día del pedido, el mismo que lleva su ticket: con la hora del
  // navegador, un pedido web de las 23:15 caía en el día siguiente.
  const grupos = useMemo(() => {
    const map = new Map<string, PedidoFila[]>();
    for (const p of filtrados) {
      const k = diaDelPedido(p);
      const arr = map.get(k) ?? [];
      arr.push(p);
      map.set(k, arr);
    }
    return Array.from(map.entries())
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .map(([fecha, lista]) => ({
        fecha,
        lista,
        // Lo mismo en la cabecera del día que en su pie: sin los cancelados.
        totales: totalesPedidos(lista),
      }));
  }, [filtrados]);

  // La barra de filtros y el total del periodo, de la misma lista y con la
  // misma función que cada día, para que las cifras no se contradigan.
  const totalesPeriodo = useMemo(() => totalesPedidos(filtrados), [filtrados]);

  function exportar() {
    const filas: (string | number)[][] = [
      [
        "Fecha",
        "Nº",
        "Tienda",
        "Cliente",
        "Email",
        "Estado",
        "Origen",
        "Línea",
        "Pago",
        "Envío",
        "Total",
        "Cobrado",
        "Pendiente",
      ],
      ...filtrados.map((p) => {
        const cobro = cobroDe(p);
        return [
          diaDelPedido(p),
          p.numero,
          p.tienda_nombre ?? "",
          p.cliente_nombre ?? "",
          p.cliente_email ?? "",
          infoEstado("pedido", p.estado).etiqueta,
          p.origen ?? "",
          ETIQUETA_LINEAS[lineasDelPedido(p)],
          p.metodo_pago ?? "",
          p.metodo_envio ?? "",
          p.total,
          cobro.cobrado,
          cobro.pendiente,
        ];
      }),
    ];
    descargarCSV(`pedidos-${format(desde, "yyyy-MM-dd")}.csv`, filas);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <SelectorPeriodo periodo={periodo} tipos={PERIODOS_CUADRO} className="max-md:w-full" />
        {/* Se parte en dos filas si no cabe, a cualquier ancho: en una tableta
            con la barra lateral, una sola fila se salía de la pantalla. */}
        <div className="ml-auto flex flex-wrap justify-end gap-2 max-md:ml-0 max-md:justify-start">
          {/* Solo con una tienda delante: sincronizar «todas» no significa
              nada, cada una tiene sus credenciales y su web. */}
          {tiendaId && (
            <SiPuede accion="escribir">
              <Button
                variant="outline"
                size="sm"
                onClick={() => sincronizar.mutate()}
                disabled={ocupado}
              >
                {sincronizar.isPending ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4 mr-2" />
                )}
                {sincronizar.isPending ? "Sincronizando…" : "Sincronizar"}
              </Button>
            </SiPuede>
          )}
          {/* Un solo botón para las dos exportaciones: con uno más, la barra
              no cabía en una fila en un portátil y se salía en una tableta. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                {exportarAnalisis.isPending ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Download className="h-4 w-4 mr-2" />
                )}
                {exportarAnalisis.isPending ? "Exportando…" : "Exportar"}
                <ChevronDown className="h-4 w-4 ml-1" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuItem onClick={exportar} disabled={isPlaceholderData}>
                <Download />
                <div>
                  <div>CSV</div>
                  <div className="text-xs text-muted-foreground">
                    Los pedidos que se ven, para abrir en Excel
                  </div>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => exportarAnalisis.mutate(tiendaConsulta)}
                disabled={ocupado}
              >
                <FileJson />
                <div>
                  <div>Para análisis</div>
                  <div className="text-xs text-muted-foreground">
                    Todos los pedidos de{" "}
                    {tiendaConsulta
                      ? (tiendasLista.find((t) => t.id === tiendaConsulta)?.nombre ?? "la tienda")
                      : "todas las tiendas"}
                    , de todas las fechas, con líneas, cobros y documentos, en un JSON que se
                    explica solo
                  </div>
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <SiPuede accion="escribir">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setFacturandoVarios(true)}
              title="Emitir tickets o facturas de varios pedidos, del más antiguo al más nuevo"
            >
              <Receipt className="h-4 w-4 mr-2" /> Facturar
            </Button>
          </SiPuede>
          {tiendaId && (
            <SiPuede accion="escribir">
              <Button size="sm" onClick={() => setNuevoOpen(true)}>
                <Plus className="h-4 w-4 mr-2" /> Nuevo pedido
              </Button>
            </SiPuede>
          )}
        </div>
      </div>

      <Card>
        <CardContent className="p-4 flex flex-wrap gap-2 items-center">
          <CuadroBusqueda valor={f.q} alBuscar={buscar} />
          {!tiendaId && (
            <Select value={f.tienda} onValueChange={(tienda) => cambiar({ tienda })}>
              <SelectTrigger className="w-[170px] max-md:w-[calc(50%-0.25rem)]" aria-label="Tienda">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todas">Todas las tiendas</SelectItem>
                {tiendasLista.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.nombre}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select value={estadoFiltro} onValueChange={(estado) => cambiar({ estado })}>
            <SelectTrigger className="w-[170px] max-md:w-[calc(50%-0.25rem)]" aria-label="Estado">
              <SelectValue placeholder="Estado" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos los estados</SelectItem>
              {ESTADOS.map((e) => (
                <SelectItem key={e.valor} value={e.valor}>
                  {e.etiqueta}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {cobrosDisponibles && (
            <Select value={f.cobro} onValueChange={(cobro) => cambiar({ cobro })}>
              <SelectTrigger className="w-[170px] max-md:w-[calc(50%-0.25rem)]" aria-label="Cobro">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Cobrado o no</SelectItem>
                <SelectItem value="pendiente">Con algo pendiente</SelectItem>
                <SelectItem value="parcial">Cobrado en parte</SelectItem>
                <SelectItem value="cobrado">Cobrado entero</SelectItem>
              </SelectContent>
            </Select>
          )}
          <Select value={f.factura} onValueChange={(factura) => cambiar({ factura })}>
            <SelectTrigger
              className="w-[170px] max-md:w-[calc(50%-0.25rem)]"
              aria-label="Factura o recargo de equivalencia"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Con o sin factura</SelectItem>
              <SelectItem value="pide">Quieren factura</SelectItem>
              <SelectItem value="recargo">Con R.E</SelectItem>
            </SelectContent>
          </Select>
          {metodosEnvio.length > 0 && (
            <Select value={f.envio} onValueChange={(envio) => cambiar({ envio })}>
              <SelectTrigger
                className="w-[170px] max-md:w-[calc(50%-0.25rem)]"
                aria-label="Método de envío"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Cualquier envío</SelectItem>
                {metodosEnvio.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m}
                  </SelectItem>
                ))}
                <SelectItem value={SIN_METODO_ENVIO}>Sin método de envío</SelectItem>
              </SelectContent>
            </Select>
          )}
          <Select value={f.origen} onValueChange={(origen) => cambiar({ origen })}>
            <SelectTrigger className="w-[150px] max-md:w-[calc(50%-0.25rem)]" aria-label="Origen">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Web y manuales</SelectItem>
              <SelectItem value="web">Solo web</SelectItem>
              <SelectItem value="manual">Solo manuales</SelectItem>
            </SelectContent>
          </Select>
          <Select value={f.linea} onValueChange={(linea) => cambiar({ linea })}>
            <SelectTrigger className="w-[150px] max-md:w-[calc(50%-0.25rem)]" aria-label="Línea">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todas">DTF y UV</SelectItem>
              <SelectItem value="dtf">Con DTF</SelectItem>
              <SelectItem value="uv">Con DTF UV</SelectItem>
            </SelectContent>
          </Select>
          {hay() && (
            <Button variant="ghost" size="sm" onClick={() => quitar()}>
              <X className="h-4 w-4 mr-1" /> Quitar filtros
            </Button>
          )}
          {/* Sin lista, mientras se lee o porque la lectura ha fallado,
              «0 pedidos · 0,00 €» sería una cifra inventada: no se enseña. */}
          {data && (
            <div className="text-xs text-muted-foreground ml-auto">
              {describirPedidos(totalesPeriodo.pedidos, totalesPeriodo.cancelados)} ·{" "}
              <span className="font-semibold text-foreground">{eur(totalesPeriodo.total)}</span>
            </div>
          )}
        </CardContent>
      </Card>

      {!cobrosDisponibles && (
        <Card>
          <CardContent className="p-4 text-sm text-muted-foreground">
            Esta parte aún no está activada. Avisa a Javier.
          </CardContent>
        </Card>
      )}

      <div {...propsDatosDeAntes(isPlaceholderData, "space-y-6")}>
        <AvisoActualizando activo={isPlaceholderData} />
        {isLoading && (
          <Card>
            <CardContent className="p-8 text-center text-sm text-muted-foreground">
              Cargando pedidos…
            </CardContent>
          </Card>
        )}
        {/* Si la lectura falla se dice, en vez de «Sin pedidos en este
            periodo», que parecería que no hay ventas. */}
        {error && (
          <ErrorCarga
            error={error}
            que={data ? "los pedidos al día (se ven los de antes)" : "los pedidos"}
            onReintentar={refetch}
            reintentando={isFetching}
          />
        )}
        {!isLoading && !error && grupos.length === 0 && (
          <Card>
            <CardContent className="p-8 text-center text-sm text-muted-foreground">
              Sin pedidos en este periodo.
            </CardContent>
          </Card>
        )}
        {grupos.map((g) => (
          <div key={g.fecha}>
            <div className="flex items-center justify-between pb-2 border-b mb-2 max-md:gap-2">
              <div className="text-sm font-semibold uppercase tracking-wider text-primary max-md:min-w-0 max-md:text-xs">
                {format(parseISO(g.fecha), "EEEE, d 'DE' MMMM yyyy", { locale: es }).toUpperCase()}
              </div>
              <div className="flex items-center gap-2 text-sm max-md:flex-wrap max-md:justify-end max-md:gap-y-1">
                {/* En el ordenador los metros del día van en su pie, debajo de
                    su columna. En el móvil no hay pie: van aquí, debajo del
                    importe, para que la fecha no se parta en dos líneas. */}
                <div className="text-right leading-tight lg:hidden">
                  <div className="font-semibold">{eur(g.totales.total)}</div>
                  <div className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                    <MetrosSuma totales={g.totales} />
                    {!!realizadosPorDia?.[g.fecha] && (
                      <> · {metros(realizadosPorDia[g.fecha])} hechos</>
                    )}
                  </div>
                </div>
                <span className="font-semibold max-lg:hidden">{eur(g.totales.total)}</span>
                <Badge variant="outline" className="whitespace-nowrap">
                  {describirPedidos(g.totales.pedidos)}
                </Badge>
                {/* El importe no los suma: se dicen aparte para que el
                    número de pedidos cuadre con las filas que se ven. */}
                {g.totales.cancelados > 0 && (
                  <span className="whitespace-nowrap text-xs text-muted-foreground">
                    + {g.totales.cancelados}{" "}
                    {g.totales.cancelados === 1 ? "cancelado" : "cancelados"}
                  </span>
                )}
              </div>
            </div>
            {/* En el móvil, una tarjeta por pedido: una tabla de once columnas
                no cabe en 390 px y desplazarla de lado esconde lo importante. */}
            {conTarjetas && (
              <div className="grid gap-2 md:grid-cols-2 md:items-start lg:hidden">
                {g.lista.map((p) => (
                  <TarjetaPedido
                    key={p.id}
                    pedido={p}
                    primerPedido={primerPedido.get(p.id)}
                    abierta={expandida === p.id}
                    mostrarTienda={!tiendaId}
                    conCobros={cobrosDisponibles}
                    acciones={acciones}
                    horaCorte={horaCorte}
                  />
                ))}
              </div>
            )}
            {conTabla && (
              <Card className="max-lg:hidden">
                <CardContent className="p-0">
                  {/*
                  Cada día es una tabla aparte, y una tabla HTML reparte el
                  ancho de sus columnas según SU propio contenido. Con anchos
                  automáticos, un grupo con nombres largos sacaba las columnas
                  de sitio respecto al grupo de al lado y las cabeceras no
                  cuadraban entre sí.

                  `table-fixed` hace que manden los anchos declarados abajo y
                  no el contenido, así que todos los grupos salen alineados.
                  Solo Cliente se queda sin ancho fijo: se lleva lo que sobre.
                  El `min-w` es para que en pantallas estrechas la tabla se
                  desplace en horizontal en vez de estrujar las columnas.

                  Ojo con la suma: los anchos fijos dan 968 px, así que a
                  Cliente le quedan al menos 136 y unos 150-166 en un portátil
                  de 1440. Allí la tabla mide 1134, o 1117 si el navegador
                  tiene barra de desplazamiento fija (Windows, o un Mac con
                  ratón): el mínimo de 1104 cabe en las dos y no se desplaza.
                  Por debajo de 1440 (un portátil de 1366, con la barra
                  lateral) Total, Cobrado y Pendiente bajan a w-24 y el mínimo
                  a 1056, que cabe en los 1060 que quedan. Por debajo de 1024
                  ya no hay tabla: tarjetas.
                  Con 1120 sobraba un píxel y salía una barra horizontal bajo
                  cada día. Llegaron a sumar 1184, más que la propia tabla, y
                  Cliente se quedaba en cero: el nombre desaparecía y su
                  cabecera se montaba encima de la de Tienda. Por eso la tienda
                  va debajo del número y el método de pago debajo del total.
                  Si se añade una columna, que le quite el sitio a otra:
                  Metros se lo quitó a Nº Pedido, Estado y Envío, que tenían de
                  sobra, y a Cliente.

                  Estos anchos se repiten en ColumnasPedidos, para la tabla
                  del total del periodo: si cambian aquí, cambian allí.
                */}
                  <Table className="table-fixed min-w-[1104px] max-[1440px]:min-w-[1056px]">
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-10" />
                        <TableHead className="w-36">
                          {tiendaId ? "Nº Pedido" : "Nº Pedido · Tienda"}
                        </TableHead>
                        <TableHead>Cliente</TableHead>
                        <TableHead className="w-32">Origen</TableHead>
                        <TableHead className="w-32">Estado</TableHead>
                        <TableHead className="w-24 text-right">Metros</TableHead>
                        <TableHead className="w-28 text-right max-[1440px]:w-24">Total</TableHead>
                        <TableHead className="w-28 text-right max-[1440px]:w-24">Cobrado</TableHead>
                        <TableHead className="w-28 text-right max-[1440px]:w-24">
                          Pendiente
                        </TableHead>
                        <TableHead className="w-16">Envío</TableHead>
                        <TableHead className="w-12" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {g.lista.map((p) => (
                        <FilaPedido
                          key={p.id}
                          pedido={p}
                          primerPedido={primerPedido.get(p.id)}
                          abierta={expandida === p.id}
                          mostrarTienda={!tiendaId}
                          conCobros={cobrosDisponibles}
                          acciones={acciones}
                          horaCorte={horaCorte}
                        />
                      ))}
                    </TableBody>
                    <TableFooter>
                      <FilaTotales
                        titulo="Total del día"
                        totales={g.totales}
                        conCobros={cobrosDisponibles}
                        realizados={realizadosPorDia ? (realizadosPorDia[g.fecha] ?? 0) : undefined}
                      />
                    </TableFooter>
                  </Table>
                </CardContent>
              </Card>
            )}
          </div>
        ))}
        {!isLoading && grupos.length > 0 && (
          // El total de todos los días, en el ordenador y en el móvil (allí
          // los días son tarjetas sin pie: lo de cada día ya va en su cabecera).
          <Card>
            <CardContent className="p-0">
              {/*
                Una tabla con solo el pie, con las mismas columnas que la de
                cada día para que las cifras caigan debajo de las suyas. Con
                table-fixed los anchos los manda la primera fila, que aquí es
                el pie (con celdas juntas): por eso van en un <colgroup>.

                La cabecera está escondida: solo sirve para que, en el móvil,
                la tarjeta del pie diga «Metros», «Total», «Cobrado» y
                «Pendiente» delante de cada cifra (las etiquetas salen de la
                cabecera).
              */}
              <Table
                movil="tarjetas-tablet"
                className="table-fixed min-w-[1104px] max-[1440px]:min-w-[1056px]"
              >
                <ColumnasPedidos />
                <TableHeader className="hidden">
                  <TableRow>
                    <TableHead />
                    <TableHead>Nº Pedido</TableHead>
                    <TableHead>Cliente</TableHead>
                    <TableHead>Origen</TableHead>
                    <TableHead>Estado</TableHead>
                    <TableHead>Metros</TableHead>
                    <TableHead>Total</TableHead>
                    <TableHead>Cobrado</TableHead>
                    <TableHead>Pendiente</TableHead>
                    <TableHead>Envío</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableFooter className="border-t-0">
                  <FilaTotales
                    titulo="Total del periodo"
                    totales={totalesPeriodo}
                    conCobros={cobrosDisponibles}
                    realizados={
                      realizadosPorDia
                        ? sumarRealizados(
                            realizadosPorDia,
                            format(desde, "yyyy-MM-dd"),
                            format(hasta, "yyyy-MM-dd"),
                          )
                        : undefined
                    }
                  />
                </TableFooter>
              </Table>
            </CardContent>
          </Card>
        )}
      </div>

      <Suspense fallback={null}>
        {tiendaId && nuevoOpen && (
          <PedidoFormDialog
            open={nuevoOpen}
            onOpenChange={setNuevoOpen}
            tiendaId={tiendaId}
            onSaved={() => {
              queryClient.invalidateQueries({ queryKey: ["pedidos"] });
              // Creado: se cierra (y lo escrito se va con él), para no crearlo dos veces.
              setNuevoOpen(false);
            }}
          />
        )}
        {editar && (
          <PedidoFormDialog
            open={!!editar}
            onOpenChange={(o) => !o && setEditar(null)}
            tiendaId={editar?.tienda_id ?? ""}
            pedido={editar ?? undefined}
            onSaved={() => {
              queryClient.invalidateQueries({ queryKey: ["pedidos"] });
              setEditar(null);
            }}
          />
        )}
        {tracking && (
          <PedidoTrackingDialog
            open={!!tracking}
            onOpenChange={(o) => !o && setTracking(null)}
            pedido={tracking}
            onSaved={() => {
              queryClient.invalidateQueries({ queryKey: ["pedidos"] });
              setTracking(null);
            }}
          />
        )}
        {facturar && (
          <FacturarPedidoDialog
            open={!!facturar}
            onOpenChange={(o) => !o && setFacturar(null)}
            pedidoId={facturar.id}
            numeroPedido={facturar.numero}
            onEmitida={() => {
              queryClient.invalidateQueries({ queryKey: ["pedidos"] });
              setFacturar(null);
            }}
          />
        )}
        {facturandoVarios && (
          <FacturarPedidosDialog
            open={facturandoVarios}
            onOpenChange={setFacturandoVarios}
            pedidoIds={sinDocumento.slice(0, 500).map((p) => p.id)}
            recortados={Math.max(0, sinDocumento.length - 500)}
            nombreTienda={
              tiendaId ? undefined : (id) => tiendasLista.find((t) => t.id === id)?.nombre ?? null
            }
          />
        )}
        {cobrando && (
          <CobrosPedidoDialog
            open={!!cobrando}
            onOpenChange={(o) => !o && setCobrando(null)}
            pedido={(() => {
              // La fila recién recargada, para que el diálogo vea los cobros
              // que se acaban de registrar o borrar.
              const p = pedidos.find((x) => x.id === cobrando.id) ?? cobrando;
              return {
                id: p.id,
                numero: p.numero,
                total: p.total,
                tipo: "tienda" as const,
                cancelado: p.estado === "cancelado",
                web: p.origen === "woocommerce",
                // Para el importe real: lo devuelto, y el envío con su base.
                devoluciones: p.devoluciones ?? [],
                envio: p.envio,
                base: baseConEnvio(p),
              };
            })()}
            cobros={(pedidos.find((x) => x.id === cobrando.id) ?? cobrando).cobros ?? []}
          />
        )}
      </Suspense>
      <AlertDialog
        open={!!confirmarEstado}
        onOpenChange={(o) => !o && !estadoMut.isPending && setConfirmarEstado(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              ¿Marcar el pedido {confirmarEstado?.pedido.numero} como{" "}
              {confirmarEstado ? infoEstado("pedido", confirmarEstado.nuevo).etiqueta : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>Esto sale del CRM y no se puede deshacer desde aquí:</p>
                <ul className="list-disc space-y-0.5 pl-5">
                  {confirmarEstado?.efectos.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={estadoMut.isPending}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={estadoMut.isPending}
              className={
                confirmarEstado?.nuevo === "cancelado"
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : undefined
              }
              onClick={(e) => {
                e.preventDefault();
                if (confirmarEstado) {
                  estadoMut.mutate({
                    pedido: confirmarEstado.pedido,
                    nuevo: confirmarEstado.nuevo,
                  });
                }
              }}
            >
              {estadoMut.isPending
                ? "Cambiando…"
                : `Sí, marcar como ${confirmarEstado ? infoEstado("pedido", confirmarEstado.nuevo).etiqueta : ""}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {borrar && (
        <ConfirmarBorrado
          que={`el pedido ${borrar.numero}`}
          {...consecuenciasBorrarPedido({
            lineas: borrar.items?.length ?? 0,
            cobros: borrar.cobros ?? [],
            conSeguimiento: !!borrar.tracking,
            documento: borrar.documento
              ? `${borrar.documento.tipo === "simplificada" ? "El ticket" : "La factura"} ${borrar.documento.referencia}`
              : null,
            esDeLaWeb: esDeLaWeb(borrar),
          })}
          abierto
          cargando={deleteMut.isPending}
          onCerrar={() => !deleteMut.isPending && setBorrar(null)}
          onConfirmar={() => deleteMut.mutate(borrar.id)}
        />
      )}
    </div>
  );
}

/**
 * Los anchos de las once columnas de la tabla de cada día (su cabecera, más
 * arriba), para la tabla del total del periodo, que no tiene cabecera
 * visible. Si cambian allí, tienen que cambiar aquí.
 */
function ColumnasPedidos() {
  return (
    <colgroup>
      <col className="w-10" />
      <col className="w-36" />
      <col />
      <col className="w-32" />
      <col className="w-32" />
      <col className="w-24" />
      <col className="w-28 max-[1440px]:w-24" />
      <col className="w-28 max-[1440px]:w-24" />
      <col className="w-28 max-[1440px]:w-24" />
      <col className="w-16" />
      <col className="w-12" />
    </colgroup>
  );
}

/**
 * La fila de total de una lista de pedidos. Once celdas, como la cabecera:
 * las cinco primeras juntas para el texto, Metros, Total, Cobrado y Pendiente
 * en las suyas, y dos vacías (envío y acciones). Con table-fixed, una de más o
 * de menos descuadra la tabla.
 */
function FilaTotales({
  titulo,
  totales,
  conCobros,
  realizados,
}: {
  titulo: string;
  totales: TotalesPedidos;
  /** Sin la migración de cobros, como en las filas: «—». */
  conCobros: boolean;
  /** Metros realizados en esos días (de pedidos de esos días o de otros). */
  realizados?: number;
}) {
  return (
    <TableRow>
      <TableCell colSpan={5} className="font-semibold">
        {titulo} · {describirPedidos(totales.pedidos, totales.cancelados)}
      </TableCell>
      <TableCell className="text-right font-bold tabular-nums">
        <MetrosSuma totales={totales} />
        {!!realizados && (
          <div
            className="whitespace-nowrap text-[11px] font-normal text-muted-foreground"
            title="Metros realizados (enviados) en estos días, sean del día que sean sus pedidos"
          >
            {metros(realizados)} hechos
          </div>
        )}
      </TableCell>
      <TableCell className="text-right font-bold tabular-nums">{eur(totales.total)}</TableCell>
      <TableCell className="text-right font-bold tabular-nums">
        {conCobros ? eur(totales.cobrado) : "—"}
      </TableCell>
      <TableCell className="text-right font-bold tabular-nums">
        {conCobros ? eur(totales.pendiente) : "—"}
      </TableCell>
      <TableCell />
      <TableCell />
    </TableRow>
  );
}

/** Un cambio de estado pedido desde la lista. */
type CambioEstado = { pedido: PedidoFila; nuevo: string; deshaciendo?: boolean };

/** El pedido vino de la web y tiene número allí: los cambios llegan a WooCommerce. */
function esDeLaWeb(p: PedidoFila) {
  return !!p.woo_order_id && p.origen === "woocommerce";
}

function datosParaCambio(p: PedidoFila) {
  return { estado: p.estado, esDeLaWeb: esDeLaWeb(p), clienteEmail: p.cliente_email };
}

/** Lo que se puede hacer con un pedido de la lista. Las mismas funciones siempre. */
type AccionesPedido = {
  alternar: (id: string) => void;
  cambiarEstado: (p: PedidoFila, estado: string) => void;
  editar: (p: PedidoFila) => void;
  verTracking: (p: PedidoFila) => void;
  borrar: (p: PedidoFila) => void;
  facturar: (p: PedidoFila) => void;
  cobrar: (p: PedidoFila) => void;
};

type PropsPedido = {
  pedido: PedidoFila;
  abierta: boolean;
  mostrarTienda: boolean;
  /** Sin la migración de cobros no se ofrecen: «—». */
  conCobros: boolean;
  acciones: AccionesPedido;
  /** Lo que entra a esta hora o después se hace al día siguiente ('hh:mm'). */
  horaCorte: string;
  /** Si es el primer pedido de su cliente (primer_pedido_resumen). */
  primerPedido?: ResumenPrimerPedido;
};

/**
 * Las acciones de una fila o tarjeta con su pedido ya puesto. Se crean al
 * pintar la fila, que solo se repinta si cambia su pedido o si se abre.
 */
function accionesDeFila(pedido: PedidoFila, conCobros: boolean, a: AccionesPedido) {
  return {
    onToggle: () => a.alternar(pedido.id),
    onEstadoChange: (estado: string) => a.cambiarEstado(pedido, estado),
    onEditar: () => a.editar(pedido),
    onTracking: () => a.verTracking(pedido),
    onBorrar: () => a.borrar(pedido),
    onFacturar: () => a.facturar(pedido),
    onCobros: conCobros ? () => a.cobrar(pedido) : undefined,
  };
}

/** Los metros realizados de los días entre `desde` y `hasta` ('yyyy-mm-dd', incluidos). */
function sumarRealizados(porDia: Record<string, number>, desde: string, hasta: string): number {
  let total = 0;
  for (const [dia, m] of Object.entries(porDia)) if (dia >= desde && dia <= hasta) total += m;
  return Math.round(total * 100) / 100;
}

// El número que ve el cliente, siempre. Antes esta línea era al revés: si
// el pedido venía de WooCommerce se pintaba `#` + el id interno de
// WordPress, tirando a la basura el `numero` que la sincronización ya
// guardaba bien. Con un plugin de numeración eso enseñaba #432 donde el
// cliente tiene DCUL-23-2026, y al llamar preguntando por su pedido no
// había forma de encontrarlo.
//
// El id solo se usa si no hay número, que es lo único que puede pasarle a
// un pedido importado antes de que existiera esa columna.
function numeroVisible(pedido: PedidoFila) {
  return pedido.numero?.trim() || (pedido.woo_order_id ? `#${pedido.woo_order_id}` : "—");
}

/**
 * El ticket o la factura del pedido, en verde, con su número: abre el PDF.
 * Es el mismo PDF que se descarga desde Facturas (si no estaba guardado, el
 * servidor lo genera y lo guarda antes, si quien lo abre puede escribir).
 */
/**
 * El ticket o la factura ya no cuadra: al cliente se le devolvió dinero (o se
 * rebajó el importe) después de emitirlo. Abre el asistente que lo corrige
 * (rectificativa y documento nuevo, CorregirDocumento). Solo para quien
 * puede escribir: un visor no corrige nada.
 */
function AvisoCorregirDocumento({
  pedido,
  onCorregir,
}: {
  pedido: PedidoFila;
  onCorregir: () => void;
}) {
  if (!pedido.documento) return null;
  if (
    !documentoDescuadrado(
      pedido.documento.total,
      pedido.total,
      devolucionesTotal(pedido.devoluciones),
    )
  ) {
    return null;
  }
  return (
    <SiPuede accion="escribir">
      <button
        type="button"
        onClick={onCorregir}
        title="Se devolvió dinero después de emitirlo: hay que corregirlo"
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0 text-[11px] font-semibold leading-5 text-amber-800 hover:bg-amber-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-amber-400/50 dark:bg-amber-400/15 dark:text-amber-200"
      >
        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
        Corregir {pedido.documento.tipo === "simplificada" ? "ticket" : "factura"}
      </button>
    </SiPuede>
  );
}

function BotonDocumento({ documento }: { documento: DocumentoDeLista }) {
  // Cualquier nivel lo abre; si no estaba guardado, lo guarda quien escribe.
  const abrirFn = useServerFn(abrirFacturaPDF);
  const [abriendo, setAbriendo] = useState(false);
  const esTicket = documento.tipo === "simplificada";
  const que = `${esTicket ? "el ticket" : "la factura"} ${documento.referencia}`;
  const Icono = esTicket ? Receipt : FileText;

  async function abrir() {
    // La pestaña se abre ya, con el clic: al volver de la red el navegador
    // no deja abrir ventanas.
    const ventana = window.open("", "_blank");
    setAbriendo(true);
    try {
      const r = await abrirFn({ data: { factura_id: documento.id } });
      if (!r?.url) throw new Error("No se pudo abrir el PDF");
      if (ventana) ventana.location.href = r.url;
      else window.location.href = r.url;
    } catch (e: any) {
      ventana?.close();
      avisarError(e, "No se pudo abrir el PDF");
    } finally {
      setAbriendo(false);
    }
  }

  return (
    <button
      type="button"
      onClick={abrir}
      disabled={abriendo}
      title={`Abrir ${que}`}
      aria-label={`Abrir ${que}`}
      className="mt-1 inline-flex max-w-full items-center gap-1 rounded-md border border-status-completado/30 bg-status-completado/15 px-1.5 py-0.5 text-xs font-medium text-status-completado transition-colors hover:bg-status-completado/25 disabled:opacity-60 max-md:mt-0"
    >
      {abriendo ? (
        <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
      ) : (
        <Icono className="h-3 w-3 shrink-0" />
      )}
      <span className="truncate font-mono">{documento.referencia}</span>
    </button>
  );
}

const FilaPedido = memo(function FilaPedido({
  pedido,
  abierta,
  mostrarTienda,
  conCobros,
  acciones,
  horaCorte,
  primerPedido,
}: PropsPedido) {
  const { onToggle, onEstadoChange, onEditar, onTracking, onBorrar, onFacturar, onCobros } =
    accionesDeFila(pedido, conCobros, acciones);
  const numeroLabel = numeroVisible(pedido);
  const cancelado = pedido.estado === "cancelado";
  const cobro = cobroDe(pedido);

  return (
    <>
      <TableRow className={claseFilaCobrada(cobro.estado, cancelado)}>
        <TableCell className="cursor-pointer" onClick={onToggle}>
          {/* Un botón de verdad, para abrir el detalle también con el teclado
              (Tab e Intro o espacio) y que el lector de pantalla lo anuncie. */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            aria-expanded={abierta}
            aria-label={
              abierta ? `Ocultar el detalle de ${numeroLabel}` : `Ver el detalle de ${numeroLabel}`
            }
            className="inline-flex size-8 items-center justify-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:size-11"
          >
            {abierta ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </TableCell>
        <TableCell>
          {/* El número entero, como siempre; la hora va debajo, junto al ticket. */}
          <div className="flex min-w-0 items-center gap-1.5">
            <div className="font-mono text-sm truncate">{numeroLabel}</div>
            <EtiquetaLineasPedido pedido={pedido} />
          </div>
          {mostrarTienda && (
            <div
              className="text-xs text-muted-foreground truncate"
              title={pedido.tienda_nombre ?? undefined}
            >
              {pedido.tienda_nombre ?? "—"}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-1.5">
            {pedido.documento && <BotonDocumento documento={pedido.documento} />}
            <AvisoCorregirDocumento pedido={pedido} onCorregir={onFacturar} />
            <HoraPedido pedido={pedido} horaCorte={horaCorte} />
          </div>
        </TableCell>
        <TableCell>
          {/* Con table-fixed la celda ya no se estira: un correo largo se
              recorta con puntos suspensivos en vez de descuadrar la fila.
              El title deja verlo entero al pasar el ratón. */}
          {/* La etiqueta baja a la línea siguiente si no cabe: antes que
              recortar el nombre. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <div
              className="max-w-full shrink-0 truncate font-medium"
              title={pedido.cliente_nombre ?? undefined}
            >
              {pedido.cliente_nombre ?? "—"}
            </div>
            <EtiquetaPrimerPedido origen="tienda" id={pedido.id} resumen={primerPedido} />
            {/* Junto a «1.er pedido», en la caja del cliente: es algo del
                cliente, no del número de pedido. */}
            {pedido.necesita_factura && <EtiquetaPideFactura className="shrink-0 leading-5" />}
            {pedido.recargo_equivalencia && <EtiquetaRecargo className="shrink-0 leading-5" />}
            <EtiquetaDevuelto devoluciones={pedido.devoluciones} className="shrink-0 leading-5" />
          </div>
          {pedido.cliente_email && (
            <div className="text-xs text-muted-foreground truncate" title={pedido.cliente_email}>
              {pedido.cliente_email}
            </div>
          )}
        </TableCell>
        <TableCell>
          <EtiquetaOrigen web={pedido.origen === "woocommerce"} />
        </TableCell>
        <TableCell>
          {/* Se ve como el Origen, una etiqueta y ya. Sigue cambiándose: la
              etiqueta abre el menú. Un desplegable por fila llenaba la tabla
              de cajas y hacía difícil leer la columna de un vistazo. */}
          <SelectorEstado estado={pedido.estado} onEstadoChange={onEstadoChange} />
          <RealizadoEn tabla="pedidos" pedido={pedido} />
        </TableCell>
        <TableCell className="text-right tabular-nums">
          <MetrosPedido pedido={pedido} />
        </TableCell>
        <TableCell className="text-right">
          <div className="font-semibold">{eur(pedido.total)}</div>
          {pedido.metodo_pago && (
            <div className="text-xs text-muted-foreground truncate" title={pedido.metodo_pago}>
              {pedido.metodo_pago}
            </div>
          )}
          <EtiquetaEnvio metodo={pedido.metodo_envio} className="mt-0.5 leading-5" />
        </TableCell>
        <TableCell className="text-right tabular-nums">
          {onCobros ? eur(cobro.cobrado) : "—"}
        </TableCell>
        <TableCell className="text-right">
          {!onCobros || cancelado ? (
            "—"
          ) : (
            // Abre los cobros: es lo que se quiere hacer al mirar lo pendiente.
            <button
              type="button"
              className="text-right hover:underline"
              title="Ver y registrar cobros"
              onClick={onCobros}
            >
              <span className="block tabular-nums font-medium">
                {eur(Math.max(cobro.pendiente, 0))}
              </span>
              <EstadoCobroTexto estado={cobro.estado} />
            </button>
          )}
        </TableCell>
        <TableCell>
          <Button
            aria-label={
              pedido.tracking?.codigo_seguimiento
                ? `Tracking: ${pedido.tracking.codigo_seguimiento}`
                : "Añadir tracking del envío"
            }
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            title={
              pedido.tracking?.codigo_seguimiento
                ? `Tracking: ${pedido.tracking.codigo_seguimiento}`
                : "Añadir tracking del envío"
            }
            onClick={onTracking}
          >
            <Truck
              className={`h-4 w-4 ${pedido.tracking?.codigo_seguimiento ? "text-primary" : "text-muted-foreground"}`}
            />
          </Button>
        </TableCell>
        <TableCell>
          <MenuAcciones
            onEditar={onEditar}
            onTracking={onTracking}
            onCobros={onCobros}
            onFacturar={onFacturar}
            onBorrar={onBorrar}
          />
        </TableCell>
      </TableRow>
      {abierta && (
        <TableRow className="bg-muted/30 hover:bg-muted/30">
          <TableCell />
          <TableCell colSpan={10}>
            <DetallePedido pedido={pedido} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
});

/**
 * El mismo pedido que FilaPedido, en tarjeta, para el móvil. Arriba lo que se
 * busca de un vistazo (número, cliente, total); debajo el estado y lo que
 * queda por cobrar, que es lo que se toca; el resto al desplegar.
 */
const TarjetaPedido = memo(function TarjetaPedido({
  pedido,
  abierta,
  mostrarTienda,
  conCobros,
  acciones,
  horaCorte,
  primerPedido,
}: PropsPedido) {
  const { onToggle, onEstadoChange, onEditar, onTracking, onBorrar, onFacturar, onCobros } =
    accionesDeFila(pedido, conCobros, acciones);
  const cancelado = pedido.estado === "cancelado";
  const cobro = cobroDe(pedido);
  const conTracking = !!pedido.tracking?.codigo_seguimiento;

  return (
    <Card>
      <CardContent className="p-3 space-y-2">
        <div className="flex items-start gap-2">
          <button
            type="button"
            className="flex-1 min-w-0 text-left"
            onClick={onToggle}
            aria-expanded={abierta}
          >
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="font-mono">{numeroVisible(pedido)}</span>
              <EtiquetaLineasPedido pedido={pedido} />
              <HoraPedido pedido={pedido} horaCorte={horaCorte} />
              {mostrarTienda && pedido.tienda_nombre && (
                <span className="truncate">· {pedido.tienda_nombre}</span>
              )}
            </div>
            <div className="font-medium truncate">{pedido.cliente_nombre ?? "—"}</div>
            {pedido.cliente_email && (
              <div className="text-xs text-muted-foreground truncate">{pedido.cliente_email}</div>
            )}
          </button>
          <div className="text-right shrink-0">
            <div className="font-semibold tabular-nums">{eur(pedido.total)}</div>
            {(Number(pedido.metros_total ?? 0) > 0 || Number(pedido.metros_uv ?? 0) > 0) && (
              <div className="text-xs tabular-nums text-muted-foreground">
                <MetrosPedido pedido={pedido} enLinea />
              </div>
            )}
            <div className="text-xs text-muted-foreground">{pedido.metodo_pago ?? ""}</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Aquí y no junto al nombre: el nombre va dentro del botón de la
              tarjeta, y un botón no puede ir dentro de otro. */}
          <EtiquetaPrimerPedido origen="tienda" id={pedido.id} resumen={primerPedido} />
          {pedido.necesita_factura && <EtiquetaPideFactura className="shrink-0 leading-5" />}
          {pedido.recargo_equivalencia && <EtiquetaRecargo className="shrink-0 leading-5" />}
          <EtiquetaEnvio metodo={pedido.metodo_envio} className="shrink-0 leading-5" />
          <EtiquetaDevuelto devoluciones={pedido.devoluciones} className="shrink-0 leading-5" />
          <SelectorEstado estado={pedido.estado} onEstadoChange={onEstadoChange} />
          <RealizadoEn tabla="pedidos" pedido={pedido} />
          <EtiquetaOrigen web={pedido.origen === "woocommerce"} />
          {pedido.documento && <BotonDocumento documento={pedido.documento} />}
          <AvisoCorregirDocumento pedido={pedido} onCorregir={onFacturar} />
          {onCobros && !cancelado && (
            <button
              type="button"
              className="ml-auto text-right text-sm"
              title="Ver y registrar cobros"
              onClick={onCobros}
            >
              <span className="tabular-nums font-medium">{eur(Math.max(cobro.pendiente, 0))}</span>{" "}
              <EstadoCobroTexto estado={cobro.estado} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 border-t pt-2 -mb-1">
          <Button variant="ghost" size="sm" className="h-8 px-2" onClick={onToggle}>
            {abierta ? (
              <ChevronUp className="h-4 w-4 mr-1" />
            ) : (
              <ChevronDown className="h-4 w-4 mr-1" />
            )}
            {abierta ? "Ocultar" : "Detalle"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 ml-auto"
            onClick={onTracking}
            aria-label={conTracking ? "Ver tracking del envío" : "Añadir tracking del envío"}
          >
            <Truck
              className={`h-4 w-4 ${conTracking ? "text-primary" : "text-muted-foreground"}`}
            />
          </Button>
          <MenuAcciones
            onEditar={onEditar}
            onTracking={onTracking}
            onCobros={onCobros}
            onFacturar={onFacturar}
            onBorrar={onBorrar}
          />
        </div>

        {abierta && (
          <div className="rounded-md bg-muted/30 px-2">
            <DetallePedido pedido={pedido} />
          </div>
        )}
      </CardContent>
    </Card>
  );
});

function SelectorEstado({
  estado,
  onEstadoChange,
}: {
  estado: string;
  onEstadoChange: (estado: string) => void;
}) {
  // Quien solo ve, ve la etiqueta; cambiar el estado es escribir.
  const { escribir } = usePermisos();
  if (!escribir) {
    return <EtiquetaEstado tipo="pedido" valor={estado} />;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title="Cambiar el estado"
          className="group inline-flex items-center gap-0.5 rounded-full"
        >
          <EtiquetaEstado
            tipo="pedido"
            valor={estado}
            className="cursor-pointer group-hover:opacity-80"
          />
          <ChevronDown aria-hidden className="h-3 w-3 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {ESTADOS.map((e) => (
          <DropdownMenuItem key={e.valor} onClick={() => onEstadoChange(e.valor)}>
            <EtiquetaEstado tipo="pedido" valor={e.valor} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * De dónde viene el pedido. Es un dato de consulta, no algo que pida hacer
 * nada: va en texto discreto, para no pesar más que el estado (antes era una
 * etiqueta azul oscura, la misma que «Completado»).
 */
function EtiquetaOrigen({ web }: { web: boolean }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
      {web ? (
        <Globe aria-hidden className="h-3.5 w-3.5" />
      ) : (
        <Hand aria-hidden className="h-3.5 w-3.5" />
      )}
      {web ? "WooCommerce" : "Manual"}
    </span>
  );
}

function MenuAcciones({
  onEditar,
  onTracking,
  onCobros,
  onFacturar,
  onBorrar,
}: {
  onEditar: () => void;
  onTracking: () => void;
  onCobros?: () => void;
  onFacturar: () => void;
  onBorrar: () => void;
}) {
  // Ver el tracking y los cobros, cualquiera; lo demás, según el nivel.
  const { escribir, borrar } = usePermisos();
  return (
    // Cada opción abre un diálogo. Sin modal, y sin devolver el foco al botón
    // al cerrarse, el menú no se queda con el foco encima del diálogo: en el
    // móvil, el primer toque en un campo del diálogo se perdía.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button aria-label="Más acciones" variant="ghost" size="icon" className="h-8 w-8">
          <MoreVertical className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
        {escribir && <DropdownMenuItem onClick={onEditar}>Editar</DropdownMenuItem>}
        <DropdownMenuItem onClick={onTracking}>Seguimiento</DropdownMenuItem>
        {onCobros && <DropdownMenuItem onClick={onCobros}>Cobros</DropdownMenuItem>}
        {escribir && <DropdownMenuItem onClick={onFacturar}>Ticket o factura</DropdownMenuItem>}
        {borrar && (
          <DropdownMenuItem onClick={onBorrar} className="text-destructive">
            Borrar
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Lo que se ve al desplegar un pedido: líneas, totales, cliente y envío. */
function DetallePedido({ pedido }: { pedido: PedidoFila }) {
  const desglose = desglosePedido(pedido);
  return (
    <div className="py-2 space-y-2">
      <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
        Líneas del pedido
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Producto</TableHead>
            <TableHead className="text-right">Cantidad</TableHead>
            <TableHead className="text-right">Precio</TableHead>
            <TableHead className="text-right">Subtotal</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pedido.items.map((l) => (
            <TableRow key={l.id}>
              <TableCell>
                {l.descripcion}
                {l.linea === "uv" && <EtiquetaUv className="ml-1.5 align-middle" />}
              </TableCell>
              <TableCell className="text-right">
                <CantidadLinea linea={l} />
              </TableCell>
              <TableCell className="text-right">{eur(l.precio_unitario)}</TableCell>
              <TableCell className="text-right font-medium">{eur(l.subtotal)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {/* Se suman de izquierda a derecha. El subtotal guardado ya lleva el
          envío: enseñarlo junto al envío lo contaba dos veces. */}
      <div
        className={`grid gap-4 pt-2 text-sm max-md:grid-cols-2 max-md:gap-2 ${desglose.recargo !== 0 ? "grid-cols-5" : "grid-cols-4"}`}
      >
        <div>
          <span className="text-muted-foreground">Productos (sin IVA):</span>{" "}
          <span className="font-medium">{eur(desglose.productos)}</span>
        </div>
        <div>
          <span className="text-muted-foreground">Envío (sin IVA):</span>{" "}
          <span className="font-medium">{eur(desglose.envio)}</span>
          {pedido.metodo_envio && (
            <span className="text-muted-foreground"> · {pedido.metodo_envio}</span>
          )}
        </div>
        <div>
          <span className="text-muted-foreground">IVA:</span>{" "}
          <span className="font-medium">{eur(desglose.iva)}</span>
        </div>
        {desglose.recargo !== 0 && (
          <div>
            <span className="text-muted-foreground" title="Recargo de equivalencia">
              R.E:
            </span>{" "}
            <span className="font-medium">{eur(desglose.recargo)}</span>
          </div>
        )}
        <div>
          <span className="text-muted-foreground">Total:</span>{" "}
          <span className="font-semibold">{eur(pedido.total)}</span>
        </div>
      </div>
      <DatosDelCliente pedido={pedido} />

      {pedido.tracking?.codigo_seguimiento && (
        <div className="text-xs text-muted-foreground">
          Envío: {pedido.tracking.transportista} ·{" "}
          <span className="font-mono">{pedido.tracking.codigo_seguimiento}</span>
          {pedido.tracking.url && (
            <>
              {" · "}
              <a href={pedido.tracking.url} target="_blank" rel="noreferrer" className="underline">
                Seguir envío
              </a>
            </>
          )}
        </div>
      )}
      {pedido.notas && <div className="text-xs text-muted-foreground">Notas: {pedido.notas}</div>}
    </div>
  );
}

/**
 * Quién ha pedido y adónde va.
 *
 * Las direcciones vienen congeladas en el pedido, no de la ficha del cliente:
 * si el cliente se muda, el pedido antiguo se envió a la casa antigua y la
 * etiqueta que se imprimió decía eso.
 */
function DatosDelCliente({ pedido }: { pedido: PedidoFila }) {
  const facturacion = pedido.direccion_facturacion;
  const envio = pedido.direccion_envio;
  const esLaMisma = sonLaMismaDireccion(envio, facturacion);

  return (
    <div className="grid gap-4 pt-3 border-t md:grid-cols-3 text-sm">
      <div>
        <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1">
          Cliente
        </div>
        <div className="font-medium">{pedido.cliente_nombre ?? "—"}</div>
        {pedido.cliente_nif && (
          <div className="text-muted-foreground">NIF: {pedido.cliente_nif}</div>
        )}
        {pedido.necesita_factura && (
          <div className="mt-1">
            <EtiquetaPideFactura conTexto />
          </div>
        )}
        {pedido.recargo_equivalencia && (
          <div className="mt-1">
            <EtiquetaRecargo conTexto />
          </div>
        )}
        {devolucionesDelPedido(pedido.devoluciones).reembolsado > 0 && (
          <div className="mt-1">
            <EtiquetaDevuelto devoluciones={pedido.devoluciones} conTexto />
          </div>
        )}
        {pedido.cliente_email && (
          <div className="text-muted-foreground">{pedido.cliente_email}</div>
        )}
        {pedido.cliente_telefono && (
          <div className="text-muted-foreground">{pedido.cliente_telefono}</div>
        )}
      </div>

      <BloqueDireccion titulo="Facturación" direccion={facturacion} />
      <BloqueDireccion
        titulo="Envío"
        direccion={envio}
        nota={esLaMisma ? "La misma que la de facturación" : null}
      />
    </div>
  );
}

function BloqueDireccion({
  titulo,
  direccion,
  nota,
}: {
  titulo: string;
  direccion: Direccion | null;
  nota?: string | null;
}) {
  const filas = direccion ? lineasDireccion(direccion) : [];
  return (
    <div>
      <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1">
        {titulo}
      </div>
      {filas.length === 0 ? (
        // Sin inventar nada: un pedido manual no trae direcciones y decirlo es
        // más útil que dejar el hueco en blanco.
        <div className="text-muted-foreground">Sin dirección en el pedido</div>
      ) : (
        filas.map((l, i) => (
          <div key={i} className={i === 0 ? "font-medium" : "text-muted-foreground"}>
            {l}
          </div>
        ))
      )}
      {nota && filas.length > 0 && <div className="text-xs text-muted-foreground mt-1">{nota}</div>}
    </div>
  );
}

const TITULO_ESTIMADO =
  "Incluye metros estimados (importe ÷ precio por metro): WooCommerce no trajo la longitud del montador de alguna línea. El detalle del pedido dice cuál.";

/**
 * Una cifra de metros que no se parte: «12.345,67 m» va entera en una línea,
 * sin dejar la «m» sola debajo. Si no cabe con «≈» delante, baja la cifra y el
 * «≈» se queda arriba.
 */
const Metros = ({ m }: { m: number }) => <span className="whitespace-nowrap">{metros(m)}</span>;

/**
 * Los metros del pedido: `metros_total`, los mismos que suman Gerencia y la
 * facturación de la tienda. Si alguna línea es estimada, el total también, y
 * se dice como en el detalle. Sin metros, «—»: un «0,00 m» parecería un pedido
 * vacío, y es uno que no se vende por metros.
 *
 * `enLinea`, para la tarjeta del móvil: sin la segunda línea «estimado».
 */
function MetrosPedido({ pedido, enLinea }: { pedido: PedidoFila; enLinea?: boolean }) {
  const m = Number(pedido.metros_total ?? 0);
  const uv = Number(pedido.metros_uv ?? 0);
  if (!(m > 0) && !(uv > 0)) return <span className="text-muted-foreground">—</span>;
  // Los de UV aparte: no salen de la máquina (los imprime la subcontrata).
  const deUv = uv > 0 && <MetrosUv m={uv} enLinea={enLinea} />;
  if (!(m > 0)) return <>{deUv}</>;
  if (!pedidoConMetrosEstimados(pedido.items)) {
    return (
      <>
        <Metros m={m} />
        {deUv}
      </>
    );
  }
  return (
    <span title={TITULO_ESTIMADO}>
      ≈ <Metros m={m} />
      {!enLinea && <span className="block text-xs text-muted-foreground">estimado</span>}
      {deUv}
    </span>
  );
}

/** Los metros de DTF UV de un pedido o de un pie, marcados como UV. */
function MetrosUv({ m, enLinea }: { m: number; enLinea?: boolean }) {
  return (
    <span
      className={cn("whitespace-nowrap text-linea-uv-texto", enLinea ? "ml-1" : "block text-xs")}
      title="Metros de DTF UV (subcontratado)"
    >
      {enLinea ? "+ " : ""}
      {metros(m)} UV
    </span>
  );
}

/** Los metros de un pie de pedidos (sin los cancelados), con «≈» si alguno es estimado. */
function MetrosSuma({ totales }: { totales: TotalesPedidos }) {
  const uv = totales.metrosUv > 0 && <MetrosUv m={totales.metrosUv} enLinea />;
  if (!totales.metrosEstimados) {
    return (
      <>
        <Metros m={totales.metros} />
        {uv}
      </>
    );
  }
  return (
    <span title={TITULO_ESTIMADO}>
      ≈ <Metros m={totales.metros} />
      {uv}
    </span>
  );
}

/**
 * La cantidad de una línea. Si los metros son estimados (importe ÷ precio por
 * metro, porque WooCommerce no trajo la longitud del montador), se dice.
 */
function CantidadLinea({ linea }: { linea: PedidoFila["items"][number] }) {
  const cantidad = Number(linea.cantidad);
  if (linea.unidad !== "m") {
    return <>{`${numero(cantidad, Number.isInteger(cantidad) ? 0 : 2)} ${linea.unidad}`}</>;
  }
  if (!esEstimado(linea.metros_origen)) return <>{metros(cantidad)}</>;
  const precio = Number(linea.precio_metro_usado);
  return (
    <span
      title={`Estimado: ${eur(Number(linea.subtotal))} ÷ ${eur(precio)}/m. WooCommerce no trajo la longitud del montador.`}
    >
      ≈ {metros(cantidad)}
      <span className="block text-xs text-muted-foreground">estimado</span>
    </span>
  );
}

/**
 * El cuadro de búsqueda, con su propio estado: cada tecla repinta solo el
 * cuadro y no la lista entera. La búsqueda va a la dirección (`q`) un momento
 * después de dejar de escribir, como antes.
 */
const CuadroBusqueda = memo(function CuadroBusqueda({
  valor,
  alBuscar,
}: {
  valor: string;
  alBuscar: (q: string) => void;
}) {
  const [busqueda, setBusqueda] = useTextoDiferido(valor, alBuscar);
  return (
    <div className="relative flex-1 min-w-[220px]">
      <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
      <Input
        placeholder="Buscar cliente, email o nº pedido…"
        value={busqueda}
        onChange={(e) => setBusqueda(e.target.value)}
        className="pl-9"
      />
    </div>
  );
});
