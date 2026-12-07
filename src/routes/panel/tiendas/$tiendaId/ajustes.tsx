import { useState, useEffect } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { normalizarPrefijo } from "@/dominio/presupuestos";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Textarea } from "@/components/ui/textarea";
import { Switch as SwitchCorreo } from "@/components/ui/switch";
import { toast } from "sonner";
import { tabla } from "@/lib/rpc";
import {
  VARIABLES_PEDIDO_ENVIADO,
  erratasEnPlantilla,
  vistaPrevia,
  vistaPreviaHtml,
} from "@/lib/plantillas-correo";
import { useAuth } from "@/lib/auth-context";
import { FormularioSmtp } from "@/components/FormularioSmtp";
import {
  guardarCredencialesWoo,
  credencialesWooMascaradas,
  tieneCredencialesWoo,
} from "@/lib/admin.functions";
import { usePermisos } from "@/hooks/use-permisos";
import {
  sincronizarWoo,
  sincronizarClientesWoo,
  diagnosticoNumeroWoo,
  diagnosticoLineasWoo,
  recuperarEnviosWoo,
  recuperarFechasReembolsosWoo,
  recuperarRecargosWoo,
  recuperarMetodosEnvioWoo,
} from "@/lib/woocommerce.functions";
import { eur, fechaHora, metros as fmtMetros, numero, numeroJusto } from "@/lib/format";
import { seguirConOtraTanda, type ContinuacionWoo } from "@/dominio/cursor-woo";
import {
  SUMA_SYNC_WOO_VACIA,
  sumarTandaWoo,
  textoProtegidos,
  textoSincronizado,
} from "@/lib/sync-woo";
import {
  RefreshCw,
  KeyRound,
  ShieldCheck,
  Building2,
  Receipt,
  ShoppingBag,
  Mail,
  Users,
} from "lucide-react";
import { invalidarTrasGuardar } from "@/lib/cache";
import { avisarError, mensajeDeError } from "@/lib/errores";
import { EtiquetaUv } from "@/components/EtiquetaLinea";
import { CabeceraPantalla } from "@/components/CabeceraPantalla";

export const Route = createFileRoute("/panel/tiendas/$tiendaId/ajustes")({
  component: Ajustes,
});

type TiendaForm = {
  nombre?: string;
  razon_social?: string;
  cif?: string;
  direccion?: string;
  codigo_postal?: string;
  ciudad?: string;
  provincia?: string;
  pais?: string;
  email_fiscal?: string;
  telefono?: string;
  logo_url?: string;
  woo_url?: string;
  sync_enabled?: boolean;
  iva_default?: number;
  gastos_envio_default?: number;
  /** Solo existe con la migración 20261001100000; si no, ni se envía. */
  prefijo?: string | null;
};

function Ajustes() {
  const { tiendaId } = Route.useParams();
  // Todos los niveles ven la pantalla. Cambiar los datos de la tienda, las
  // credenciales y el correo es de administrador (la base lo exige igual);
  // sincronizar y recuperar envíos, de quien escribe (admin y editor).
  const { isAdmin } = useAuth();
  const { escribir } = usePermisos();
  const qc = useQueryClient();

  const guardarCreds = useServerFn(guardarCredencialesWoo);
  const getCredsMask = useServerFn(credencialesWooMascaradas);
  const getTieneCreds = useServerFn(tieneCredencialesWoo);
  const sync = useServerFn(sincronizarWoo);
  const syncClientes = useServerFn(sincronizarClientesWoo);
  const [sincronizandoClientes, setSincronizandoClientes] = useState(false);
  const [progresoSync, setProgresoSync] = useState<{
    pedidos: number;
    quedan: number | null;
  } | null>(null);

  const { data: tienda } = useQuery({
    queryKey: ["tienda", tiendaId],
    queryFn: async () =>
      (await supabase.from("tiendas").select("*").eq("id", tiendaId).maybeSingle()).data,
  });

  // Las claves enmascaradas, solo el administrador. Los demás solo necesitan
  // saber si hay credenciales (para poder sincronizar).
  const { data: creds, refetch: refetchCreds } = useQuery({
    queryKey: ["creds-mask", tiendaId, isAdmin],
    queryFn: async () =>
      isAdmin
        ? getCredsMask({ data: { tienda_id: tiendaId } })
        : {
            ...(await getTieneCreds({ data: { tienda_id: tiendaId } })),
            ck_mask: null,
            cs_mask: null,
            updated_at: null,
          },
  });

  const [form, setForm] = useState<TiendaForm>({});
  useEffect(() => {
    if (tienda) setForm(tienda as TiendaForm);
  }, [tienda]);

  const set = <K extends keyof TiendaForm>(k: K, v: TiendaForm[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  const [subiendoLogo, setSubiendoLogo] = useState(false);

  // Nombre con marca de tiempo, nunca sobrescribiendo: si se reemplazara el
  // fichero en una ruta fija, cambiar el logo cambiaría RETROACTIVAMENTE el de
  // las facturas ya emitidas, que son inmutables. Cada logo es un fichero nuevo
  // y cada factura conserva la URL que congeló.
  async function subirLogo(archivo: File) {
    const tipos: Record<string, string> = {
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/webp": "webp",
    };
    const ext = tipos[archivo.type];
    if (!ext) {
      toast.error("El logo tiene que ser PNG, JPG o WebP");
      return;
    }
    if (archivo.size > 2 * 1024 * 1024) {
      toast.error("El logo no puede pasar de 2 MB");
      return;
    }

    setSubiendoLogo(true);
    try {
      const ruta = `tiendas/${tiendaId}-${Date.now()}.${ext}`;
      const { error } = await supabase.storage
        .from("logos")
        .upload(ruta, archivo, { contentType: archivo.type });
      if (error) throw error;
      const { data } = supabase.storage.from("logos").getPublicUrl(ruta);
      set("logo_url", data.publicUrl);
      toast.success("Logo subido. Guarda los cambios para asociarlo a la tienda.");
    } catch (e) {
      avisarError(e, "No se pudo subir el logo");
    } finally {
      setSubiendoLogo(false);
    }
  }

  const guardar = useMutation({
    mutationFn: async () => {
      const payload = {
        nombre: form.nombre,
        razon_social: form.razon_social || null,
        cif: form.cif || null,
        direccion: form.direccion || null,
        codigo_postal: form.codigo_postal || null,
        ciudad: form.ciudad || null,
        provincia: form.provincia || null,
        pais: form.pais || null,
        email_fiscal: form.email_fiscal || null,
        telefono: form.telefono || null,
        logo_url: form.logo_url || null,
        woo_url: form.woo_url || null,
        sync_enabled: !!form.sync_enabled,
        iva_default: Number(form.iva_default) || 21,
        gastos_envio_default: Number(form.gastos_envio_default) || 0,
        // El prefijo de los presupuestos, si la columna ya existe.
        ...("prefijo" in form ? { prefijo: normalizarPrefijo(form.prefijo) || null } : {}),
      };
      const { error } = await tabla(supabase, "tiendas").update(payload).eq("id", tiendaId);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Ajustes guardados");
      qc.invalidateQueries({ queryKey: ["tienda", tiendaId] });
      qc.invalidateQueries({ queryKey: ["tiendas-sidebar"] });
    },
    onError: (e: Error) => avisarError(e),
  });

  // Por tandas: cada llamada trae lo que cabe en el tiempo de una función y
  // dice por dónde seguir; se repite hasta que no queda nada. Lo traído se
  // queda guardado aunque una tanda falle.
  async function sincronizarAhora() {
    let suma = SUMA_SYNC_WOO_VACIA;
    const avisos = new Set<string>();
    let continuar: ContinuacionWoo | undefined;
    let quedan: number | null = null;
    setProgresoSync({ pedidos: 0, quedan: null });
    try {
      for (let tanda = 1; ; tanda++) {
        const r = await sync({ data: { tienda_id: tiendaId, continuar } });
        suma = sumarTandaWoo(suma, r);
        r.avisos.forEach((a) => avisos.add(a));
        quedan = r.quedan;
        setProgresoSync({ pedidos: suma.pedidos, quedan });

        const decision = seguirConOtraTanda(tanda, continuar, r.siguiente);
        if (decision === "seguir" && r.siguiente) {
          continuar = r.siguiente;
          continue;
        }
        if (decision === "sin_avance") {
          avisos.add(
            "La sincronización no avanzaba y se ha parado. Vuelve a intentarlo más tarde.",
          );
        }
        if (decision === "tope") {
          avisos.add(
            `Se ha parado después de ${numero(tanda, 0)} tandas` +
              (quedan ? `; quedan unos ${numero(quedan, 0)} pedidos` : "") +
              ". Vuelve a pulsar «Sincronizar ahora» para seguir donde se quedó.",
          );
        }
        break;
      }

      toast.success(textoSincronizado(suma));
      const protegidos = textoProtegidos(suma);
      if (protegidos) toast.warning(protegidos);
      avisos.forEach((a) => toast.warning(a));
    } catch (e) {
      toast.error(
        `${mensajeDeError(e)}` +
          (suma.pedidos
            ? ` (antes de fallar se guardaron ${numero(suma.pedidos, 0)} pedidos)`
            : ""),
      );
    } finally {
      setProgresoSync(null);
      qc.invalidateQueries();
    }
  }

  const soloLectura = !isAdmin && (
    <p className="text-xs text-muted-foreground">
      Solo un administrador puede cambiar los datos de la tienda.
    </p>
  );

  return (
    <div className="space-y-6 max-w-4xl">
      <CabeceraPantalla
        tienda={tienda?.nombre}
        subtitulo="Configuración de WooCommerce, datos fiscales, facturación y correos."
      />

      <Tabs defaultValue="woo">
        <TabsList className="grid grid-cols-2 md:grid-cols-4 w-full md:w-auto max-md:h-auto">
          <TabsTrigger value="woo" className="gap-2">
            <ShoppingBag className="h-4 w-4" />
            WooCommerce
          </TabsTrigger>
          <TabsTrigger value="empresa" className="gap-2">
            <Building2 className="h-4 w-4" />
            Mi empresa
          </TabsTrigger>
          <TabsTrigger value="facturacion" className="gap-2">
            <Receipt className="h-4 w-4" />
            Facturación
          </TabsTrigger>
          <TabsTrigger value="correos" className="gap-2">
            <Mail className="h-4 w-4" />
            <span className="hidden sm:inline">Correos</span>
          </TabsTrigger>
        </TabsList>

        {/* === WOOCOMMERCE === */}
        <TabsContent value="woo" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Conexión WooCommerce</CardTitle>
              <CardDescription>
                URL pública de la tienda y estado de la sincronización.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Field
                label="URL de la tienda"
                v={form.woo_url}
                on={(v) => set("woo_url", v)}
                placeholder="https://mitienda.com"
                disabled={!isAdmin}
              />
              <div className="flex items-center justify-between border rounded-lg px-4 py-3">
                <div>
                  <Label>Sincronización activa</Label>
                  <p className="text-xs text-muted-foreground">
                    Permite importar pedidos, clientes y productos.
                  </p>
                </div>
                <Switch
                  checked={!!form.sync_enabled}
                  onCheckedChange={(c) => set("sync_enabled", c)}
                  disabled={!isAdmin}
                />
              </div>
            </CardContent>
          </Card>

          <DiagnosticoNumero tiendaId={tiendaId} />

          <DiagnosticoLineas tiendaId={tiendaId} />

          {escribir && <RecuperarRecargos tiendaId={tiendaId} />}
          {escribir && <RecuperarMetodosEnvio tiendaId={tiendaId} />}
          {escribir && <RecuperarEnvios tiendaId={tiendaId} />}
          {escribir && <RecuperarFechasReembolsos tiendaId={tiendaId} />}

          {isAdmin && (
            <CredencialesCard
              tieneCreds={!!creds?.tiene}
              ckMask={creds?.ck_mask ?? null}
              csMask={creds?.cs_mask ?? null}
              updatedAt={creds?.updated_at ?? null}
              onSave={async (ck, cs) => {
                await guardarCreds({
                  data: { tienda_id: tiendaId, consumer_key: ck, consumer_secret: cs },
                });
                await refetchCreds();
              }}
            />
          )}

          {soloLectura}
          <div className="flex flex-wrap gap-2">
            {isAdmin && (
              <Button onClick={() => guardar.mutate()} disabled={guardar.isPending}>
                Guardar cambios
              </Button>
            )}
            {escribir && (
              <Button
                variant="secondary"
                onClick={sincronizarAhora}
                disabled={!form.sync_enabled || !creds?.tiene || !!progresoSync}
              >
                <RefreshCw className={`h-4 w-4 mr-2 ${progresoSync ? "animate-spin" : ""}`} />
                {progresoSync
                  ? `Sincronizando… ${numero(progresoSync.pedidos, 0)} pedidos` +
                    (progresoSync.quedan ? `, quedan unos ${numero(progresoSync.quedan, 0)}` : "")
                  : "Sincronizar ahora"}
              </Button>
            )}
            {escribir && (
              <Button
                variant="outline"
                onClick={async () => {
                  setSincronizandoClientes(true);
                  try {
                    const r = await syncClientes({ data: { tienda_id: tiendaId } });
                    toast.success(
                      `Clientes al día: ${r.clientes_registrados} con cuenta, ${r.clientes_invitados} de invitado nuevos, ${r.nifs_completados} NIF completados (revisados ${r.pedidos_revisados} pedidos)`,
                    );
                    qc.invalidateQueries();
                  } catch (e) {
                    avisarError(e);
                  } finally {
                    // También si se cortó: lo ya escrito tiene que verse.
                    void invalidarTrasGuardar(qc);
                    setSincronizandoClientes(false);
                  }
                }}
                disabled={!form.sync_enabled || !creds?.tiene || sincronizandoClientes}
              >
                <Users className="h-4 w-4 mr-2" />
                {sincronizandoClientes ? "Sincronizando clientes…" : "Sincronizar clientes"}
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            «Sincronizar ahora» vuelve a traer los 100 últimos pedidos y todo lo que ha cambiado en
            WooCommerce desde la última vez: pedidos nuevos o modificados, clientes nuevos y
            productos. Si hay mucho, va por tandas y dice cuántos pedidos quedan. Solo puede haber
            una sincronización a la vez por tienda. «Sincronizar clientes» recorre todo el historial
            de la tienda en WooCommerce: úsala si sospechas que algún cliente —con cuenta o de
            invitado— nunca ha llegado a tener ficha aquí. Puede tardar más si la tienda tiene mucho
            historial.
          </p>
        </TabsContent>

        {/* === MI EMPRESA === */}
        <TabsContent value="empresa" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Identidad de la tienda</CardTitle>
              <CardDescription>
                El emisor de las facturas es siempre la sociedad, con sus datos de Configuración. De
                aquí la factura solo toma el nombre comercial y el logo.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 md:grid-cols-2">
              <Field
                label="Nombre comercial"
                v={form.nombre}
                on={(v) => set("nombre", v)}
                disabled={!isAdmin}
              />
              <Field
                label="Razón social"
                v={form.razon_social}
                on={(v) => set("razon_social", v)}
                disabled={!isAdmin}
              />
              <Field label="CIF / NIF" v={form.cif} on={(v) => set("cif", v)} disabled={!isAdmin} />
              <Field
                label="Email fiscal"
                v={form.email_fiscal}
                on={(v) => set("email_fiscal", v)}
                disabled={!isAdmin}
              />
              <Field
                label="Teléfono"
                v={form.telefono}
                on={(v) => set("telefono", v)}
                disabled={!isAdmin}
              />
              <Field
                label="Dirección"
                v={form.direccion}
                on={(v) => set("direccion", v)}
                disabled={!isAdmin}
              />
              <Field
                label="Código postal"
                v={form.codigo_postal}
                on={(v) => set("codigo_postal", v)}
                disabled={!isAdmin}
              />
              <Field
                label="Ciudad"
                v={form.ciudad}
                on={(v) => set("ciudad", v)}
                disabled={!isAdmin}
              />
              <Field
                label="Provincia"
                v={form.provincia}
                on={(v) => set("provincia", v)}
                disabled={!isAdmin}
              />
              <Field label="País" v={form.pais} on={(v) => set("pais", v)} disabled={!isAdmin} />
              <div className="md:col-span-2 space-y-2">
                <Label className="text-xs">Logo de la tienda</Label>
                <p className="text-xs text-muted-foreground">
                  Se imprime en las facturas de esta tienda. PNG, JPG o WebP, hasta 2 MB. Cada logo
                  que subes se guarda como un fichero nuevo: las facturas ya emitidas siguen
                  mostrando el que tenían el día que se emitieron.
                </p>
                <Input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={subiendoLogo || !isAdmin}
                  onChange={(e) => {
                    const archivo = e.target.files?.[0];
                    e.target.value = "";
                    if (archivo) void subirLogo(archivo);
                  }}
                />
                {subiendoLogo && <p className="text-xs text-muted-foreground">Subiendo…</p>}
                {form.logo_url && (
                  <div className="border rounded-lg p-3 bg-muted/30 flex items-center justify-center h-20">
                    <img
                      src={form.logo_url}
                      alt="Logo de la tienda"
                      className="max-h-full"
                      onError={(e) => ((e.target as HTMLImageElement).style.display = "none")}
                    />
                  </div>
                )}
                {form.logo_url && isAdmin && (
                  <Button variant="ghost" size="sm" onClick={() => set("logo_url", "")}>
                    Quitar el logo
                  </Button>
                )}
                <p className="text-xs text-muted-foreground">
                  Acuérdate de pulsar «Guardar cambios» para que quede asociado a la tienda.
                </p>
              </div>
            </CardContent>
          </Card>
          {isAdmin ? (
            <Button onClick={() => guardar.mutate()} disabled={guardar.isPending}>
              Guardar cambios
            </Button>
          ) : (
            soloLectura
          )}
        </TabsContent>

        {/* === FACTURACIÓN === */}
        <TabsContent value="facturacion" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Parámetros de facturación</CardTitle>
              <CardDescription>
                Valores por defecto al crear pedidos y facturas en esta tienda.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 md:grid-cols-2">
              <FieldNumber
                label="IVA por defecto (%)"
                v={form.iva_default}
                on={(v) => set("iva_default", v)}
                step="0.01"
                disabled={!isAdmin}
              />
              <FieldNumber
                label="Gastos de envío por defecto (€)"
                v={form.gastos_envio_default}
                on={(v) => set("gastos_envio_default", v)}
                step="0.01"
                disabled={!isAdmin}
              />
              {"prefijo" in form && (
                <div className="space-y-1">
                  <Field
                    label="Prefijo de los presupuestos"
                    v={form.prefijo}
                    on={(v) => set("prefijo", normalizarPrefijo(v))}
                    placeholder="DTFC"
                    disabled={!isAdmin}
                  />
                  <p className="text-xs text-muted-foreground">
                    Mayúsculas y números, hasta 8. Los presupuestos se numeran PRES-
                    {form.prefijo || "…"}-{new Date().getFullYear()}-0001. Cambiarlo no toca los ya
                    hechos.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
          {isAdmin ? (
            <Button onClick={() => guardar.mutate()} disabled={guardar.isPending}>
              Guardar cambios
            </Button>
          ) : (
            soloLectura
          )}
        </TabsContent>

        {/* === CORREOS === */}
        <PlantillasCorreo tiendaId={tiendaId} isAdmin={isAdmin} />
      </Tabs>
    </div>
  );
}

function CredencialesCard({
  tieneCreds,
  ckMask,
  csMask,
  updatedAt,
  onSave,
}: {
  tieneCreds: boolean;
  ckMask: string | null;
  csMask: string | null;
  updatedAt: string | null;
  onSave: (ck: string, cs: string) => Promise<void>;
}) {
  const [ck, setCk] = useState("");
  const [cs, setCs] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    setSaving(true);
    try {
      await onSave(ck, cs);
      toast.success("Credenciales guardadas");
      setCk("");
      setCs("");
    } catch (e) {
      avisarError(e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <KeyRound className="h-4 w-4" />
          Credenciales API
          {tieneCreds && (
            <Badge className="gap-1" variant="secondary">
              <ShieldCheck className="h-3 w-3" /> Configurado
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          Las claves se almacenan en el servidor. El navegador nunca las recibe en claro.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {tieneCreds && (
          <div className="grid md:grid-cols-2 gap-3 text-sm">
            <div className="border rounded-lg px-3 py-2 bg-muted/30">
              <div className="text-xs text-muted-foreground">Consumer Key</div>
              <div className="font-mono">{ckMask}</div>
            </div>
            <div className="border rounded-lg px-3 py-2 bg-muted/30">
              <div className="text-xs text-muted-foreground">Consumer Secret</div>
              <div className="font-mono">{csMask}</div>
            </div>
            {updatedAt && (
              <div className="md:col-span-2 text-xs text-muted-foreground">
                Actualizado el {fechaHora(updatedAt)}
              </div>
            )}
          </div>
        )}

        <div className="grid md:grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label className="text-xs">
              {tieneCreds
                ? "Nueva Consumer Key (dejar vacío para mantener la actual)"
                : "Consumer Key"}
            </Label>
            <Input
              placeholder="ck_xxxxxxxxxxxxxxxxxxxxxxxx"
              value={ck}
              onChange={(e) => setCk(e.target.value)}
              autoComplete="off"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">
              {tieneCreds
                ? "Nuevo Consumer Secret (dejar vacío para mantener la actual)"
                : "Consumer Secret"}
            </Label>
            <Input
              type="password"
              placeholder="cs_xxxxxxxxxxxxxxxxxxxxxxxx"
              value={cs}
              onChange={(e) => setCs(e.target.value)}
              autoComplete="off"
            />
          </div>
        </div>

        <Button variant="outline" onClick={handleSave} disabled={!ck || !cs || saving}>
          {saving ? "Guardando…" : tieneCreds ? "Actualizar credenciales" : "Guardar credenciales"}
        </Button>
      </CardContent>
    </Card>
  );
}

function Field({
  label,
  v,
  on,
  placeholder,
  disabled,
}: {
  label: string;
  v?: string | null;
  on: (v: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input
        value={v ?? ""}
        onChange={(e) => on(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
      />
    </div>
  );
}

function FieldNumber({
  label,
  v,
  on,
  step,
  disabled,
}: {
  label: string;
  v?: number | null;
  on: (v: number) => void;
  step?: string;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input
        type="number"
        step={step ?? "1"}
        value={v ?? 0}
        onChange={(e) => on(Number(e.target.value))}
        disabled={disabled}
      />
    </div>
  );
}

/**
 * Las plantillas de correo de una tienda.
 *
 * No deja guardar una plantilla con una variable que no existe: si se cuela,
 * el cliente recibe un correo con `{{clietne_nombre}}` escrito tal cual, y de
 * eso te enteras cuando ya lo ha leído.
 */
function PlantillasCorreo({ tiendaId, isAdmin }: { tiendaId: string; isAdmin: boolean }) {
  const qc = useQueryClient();
  const [asunto, setAsunto] = useState("");
  const [cuerpo, setCuerpo] = useState("");
  const [cuerpoHtml, setCuerpoHtml] = useState("");
  const [formato, setFormato] = useState<"texto" | "html">("texto");
  const [activa, setActiva] = useState(true);
  const [guardando, setGuardando] = useState(false);

  const [remitenteNombre, setRemitenteNombre] = useState("");
  const [remitenteEmail, setRemitenteEmail] = useState("");

  const { data: tiendaCorreo } = useQuery({
    queryKey: ["tienda-remitente", tiendaId],
    queryFn: async () =>
      (
        await tabla(supabase, "tiendas")
          .select("correo_remitente_nombre, correo_remitente_email")
          .eq("id", tiendaId)
          .maybeSingle()
      ).data,
  });

  useEffect(() => {
    if (tiendaCorreo) {
      setRemitenteNombre(tiendaCorreo.correo_remitente_nombre ?? "");
      setRemitenteEmail(tiendaCorreo.correo_remitente_email ?? "");
    }
  }, [tiendaCorreo]);

  async function guardarRemitente() {
    setGuardando(true);
    try {
      const { error } = await tabla(supabase, "tiendas")
        .update({
          correo_remitente_nombre: remitenteNombre.trim() || null,
          correo_remitente_email: remitenteEmail.trim() || null,
        })
        .eq("id", tiendaId);
      if (error) throw error;
      toast.success("Remitente guardado");
      qc.invalidateQueries({ queryKey: ["tienda-remitente", tiendaId] });
    } catch (e) {
      avisarError(e, "No se pudo guardar");
    } finally {
      setGuardando(false);
    }
  }

  const { data: plantilla, isLoading } = useQuery({
    queryKey: ["plantilla-correo", tiendaId, "pedido_enviado"],
    queryFn: async () =>
      (
        await tabla(supabase, "tienda_plantillas_correo")
          // select("*"): nombrar las columnas nuevas rompería la pantalla
          // entera mientras la migración no esté aplicada.
          .select("*")
          .eq("tienda_id", tiendaId)
          .eq("clave", "pedido_enviado")
          .maybeSingle()
      ).data,
  });

  useEffect(() => {
    if (plantilla) {
      setAsunto(plantilla.asunto ?? "");
      setCuerpo(plantilla.cuerpo ?? "");
      setCuerpoHtml(plantilla.cuerpo_html ?? "");
      setFormato(plantilla.formato === "html" ? "html" : "texto");
      setActiva(plantilla.activa ?? true);
    }
  }, [plantilla]);

  const erratas = erratasEnPlantilla(asunto, cuerpo, formato === "html" ? cuerpoHtml : "");

  async function guardarPlantilla() {
    if (erratas.length > 0) {
      toast.error(`Hay variables que no existen: ${erratas.map((e) => `{{${e}}}`).join(", ")}`);
      return;
    }
    if (formato === "html" && !cuerpoHtml.trim()) {
      toast.error("En formato HTML hace falta escribir la maqueta");
      return;
    }
    setGuardando(true);
    try {
      const { error } = await tabla(supabase, "tienda_plantillas_correo")
        .update({ asunto, cuerpo, cuerpo_html: cuerpoHtml || null, formato, activa })
        .eq("id", plantilla?.id);
      if (error) throw error;
      toast.success("Plantilla guardada");
      qc.invalidateQueries({ queryKey: ["plantilla-correo", tiendaId, "pedido_enviado"] });
    } catch (e) {
      avisarError(e, "No se pudo guardar");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <TabsContent value="correos" className="space-y-4 mt-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Remitente de esta tienda</CardTitle>
          <CardDescription>
            Desde qué dirección salen los avisos de esta tienda. Al revés que la factura, que
            siempre va a nombre de la sociedad: el correo lo recibe alguien que compró en esta
            tienda y espera ver esta marca.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Nombre visible</Label>
              <Input
                value={remitenteNombre}
                onChange={(e) => setRemitenteNombre(e.target.value)}
                placeholder="DTF Culture"
                disabled={!isAdmin}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Dirección</Label>
              <Input
                type="email"
                value={remitenteEmail}
                onChange={(e) => setRemitenteEmail(e.target.value)}
                placeholder="pedidos@dtfculture.com"
                disabled={!isAdmin}
              />
            </div>
          </div>
          <Alert>
            <AlertDescription>
              El proveedor solo deja enviar desde dominios verificados. Si esta dirección es de un
              dominio que no has verificado, el correo no saldrá.
            </AlertDescription>
          </Alert>
          {isAdmin && (
            <Button onClick={guardarRemitente} disabled={guardando}>
              Guardar remitente
            </Button>
          )}
        </CardContent>
      </Card>

      {/* El servidor de correo lleva credenciales: solo el administrador. */}
      {isAdmin && <ServidorDeCorreo tiendaId={tiendaId} />}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Aviso de pedido enviado</CardTitle>
          <CardDescription>
            El correo que recibe el cliente cuando marcas su pedido como enviado. El texto es de
            esta tienda; cada una puede tener el suyo.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Cargando…</p>
          ) : !plantilla ? (
            <Alert>
              <AlertDescription>
                Esta tienda todavía no tiene plantilla. Se crea sola al dar de alta la tienda; si
                ves esto, avisa.
              </AlertDescription>
            </Alert>
          ) : (
            <>
              <div className="flex items-center justify-between rounded-md border p-3">
                <div>
                  <p className="text-sm font-medium">Enviar este aviso</p>
                  <p className="text-xs text-muted-foreground">
                    Desactivado, el texto se conserva pero no se manda nada.
                  </p>
                </div>
                <SwitchCorreo checked={activa} onCheckedChange={setActiva} disabled={!isAdmin} />
              </div>

              <div className="space-y-1.5">
                <Label>Asunto</Label>
                <Input
                  value={asunto}
                  onChange={(e) => setAsunto(e.target.value)}
                  disabled={!isAdmin}
                />
              </div>

              <Tabs value={formato} onValueChange={(v) => setFormato(v as "texto" | "html")}>
                <TabsList>
                  <TabsTrigger value="texto">Texto</TabsTrigger>
                  <TabsTrigger value="html">HTML y CSS</TabsTrigger>
                </TabsList>

                <TabsContent value="texto" className="space-y-1.5 mt-4">
                  <Label>Cuerpo</Label>
                  <Textarea
                    value={cuerpo}
                    onChange={(e) => setCuerpo(e.target.value)}
                    rows={12}
                    disabled={!isAdmin}
                    className="font-mono text-sm"
                  />
                  <p className="text-xs text-muted-foreground">
                    Texto plano. Los saltos de línea se respetan.
                  </p>
                </TabsContent>

                <TabsContent value="html" className="space-y-4 mt-4">
                  <div className="space-y-1.5">
                    <Label>Maqueta HTML</Label>
                    <Textarea
                      value={cuerpoHtml}
                      onChange={(e) => setCuerpoHtml(e.target.value)}
                      rows={18}
                      disabled={!isAdmin}
                      className="font-mono text-xs"
                      placeholder={PLANTILLA_HTML_EJEMPLO}
                    />
                  </div>

                  <Alert>
                    <AlertDescription className="text-xs space-y-1">
                      <p>
                        El CSS que pongas en un <code>&lt;style&gt;</code> se pasa a estilos en
                        línea al enviar. Hace falta: Outlook pinta con el motor de Word y varios
                        clientes de Gmail descartan el bloque <code>&lt;style&gt;</code>.
                      </p>
                      <p>
                        Por lo mismo, maqueta con <code>&lt;table&gt;</code> y no con flexbox ni
                        grid, que Outlook no entiende. Las imágenes tienen que estar en una URL
                        pública.
                      </p>
                    </AlertDescription>
                  </Alert>

                  <div className="space-y-1.5">
                    <Label>Versión en texto</Label>
                    <Textarea
                      value={cuerpo}
                      onChange={(e) => setCuerpo(e.target.value)}
                      rows={6}
                      disabled={!isAdmin}
                      className="font-mono text-sm"
                    />
                    <p className="text-xs text-muted-foreground">
                      La que ven los clientes de correo que no pintan HTML. Si la dejas vacía se
                      saca del propio HTML, pero escribirla baja la puntuación de spam.
                    </p>
                  </div>
                </TabsContent>
              </Tabs>

              {erratas.length > 0 && (
                <Alert variant="destructive">
                  <AlertDescription>
                    Estas variables no existen y saldrían escritas tal cual en el correo:{" "}
                    {erratas.map((e) => `{{${e}}}`).join(", ")}
                  </AlertDescription>
                </Alert>
              )}

              <div className="space-y-2">
                <Label className="text-xs">Variables disponibles</Label>
                <div className="grid gap-1 sm:grid-cols-2">
                  {VARIABLES_PEDIDO_ENVIADO.map((v) => (
                    <div key={v.clave} className="text-xs">
                      <code className="bg-muted px-1 py-0.5 rounded">{`{{${v.clave}}}`}</code>{" "}
                      <span className="text-muted-foreground">{v.descripcion}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <Label className="text-xs">Vista previa</Label>
                <div className="rounded-md border bg-muted/30 p-3 space-y-2">
                  <p className="text-sm font-medium">{vistaPrevia(asunto)}</p>
                  {formato === "html" ? (
                    // En un iframe aislado y no incrustado en la página: la
                    // maqueta trae su propio CSS y, metida en el DOM del CRM,
                    // se lo pintaría encima.
                    <iframe
                      title="Vista previa del correo"
                      sandbox=""
                      className="w-full h-96 rounded border bg-white"
                      srcDoc={vistaPreviaHtml(cuerpoHtml)}
                    />
                  ) : (
                    <p className="text-sm whitespace-pre-wrap">{vistaPrevia(cuerpo)}</p>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Con datos de muestra. El correo real lleva los del pedido.
                </p>
              </div>

              {isAdmin && (
                <Button onClick={guardarPlantilla} disabled={guardando || erratas.length > 0}>
                  {guardando ? "Guardando…" : "Guardar plantilla"}
                </Button>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Alert>
        <AlertDescription>
          El aviso sale solo al marcar un pedido como enviado, una vez por pedido. Si el envío falla
          queda registrado con el motivo, y el estado del pedido se guarda igualmente.
        </AlertDescription>
      </Alert>
    </TabsContent>
  );
}

/**
 * El servidor de correo de una tienda.
 *
 * El formulario va directo, sin botón que lo descubra. Antes esta tarjeta
 * empezaba ofreciendo «configurar el general» y escondía los campos de host y
 * puerto detrás de un «usar un servidor propio»: quien entraba a poner el
 * puerto de su buzón no encontraba dónde.
 *
 * Ya no hay servidor general: cada tienda tiene el suyo. Los avisos de una
 * tienda salen con su marca y desde su dominio, así que el proveedor y el
 * buzón son también cosa de cada tienda.
 */
function ServidorDeCorreo({ tiendaId }: { tiendaId: string }) {
  return <FormularioSmtp tiendaId={tiendaId} />;
}

/** Un punto de partida para quien nunca ha maquetado un correo. */
const PLANTILLA_HTML_EJEMPLO = `<style>
  .caja { max-width: 600px; margin: 0 auto; font-family: Arial, sans-serif; }
  .cabecera { background: #f97316; color: #fff; padding: 20px; }
  .boton { background: #111; color: #fff; padding: 12px 20px;
           text-decoration: none; display: inline-block; }
</style>
<table class="caja" cellpadding="0" cellspacing="0" width="100%">
  <tr><td class="cabecera"><h1>{{tienda_nombre}}</h1></td></tr>
  <tr><td style="padding: 20px">
    <p>Hola {{cliente_nombre}},</p>
    <p>Tu pedido {{pedido_numero}} ya va de camino.</p>
    <p><a class="boton" href="{{seguimiento_url}}">Seguir el envio</a></p>
  </td></tr>
</table>`;

/**
 * De dónde sale el número de pedido en esta tienda.
 *
 * Con un plugin de numeración, el número que ve el cliente no está donde uno
 * espera, y cada plugin lo guarda en una clave distinta. Esto trae lo que la
 * API devuelve de verdad para los tres últimos pedidos, en vez de suponerlo.
 *
 * De `meta_data` solo se enseña el VALOR de las claves que parecen de
 * numeración; del resto, únicamente el nombre. Ahí dentro hay NIF, teléfonos y
 * direcciones de clientes, y para encontrar dónde vive el número basta con ver
 * la lista de claves.
 */
function DiagnosticoNumero({ tiendaId }: { tiendaId: string }) {
  const diagnosticar = useServerFn(diagnosticoNumeroWoo);
  const mut = useMutation({
    mutationFn: () => diagnosticar({ data: { tienda_id: tiendaId } }),
    onError: (e: Error) => avisarError(e, "No se ha podido consultar"),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">De dónde sale el número de pedido</CardTitle>
        <CardDescription>
          Si el número que aparece en el CRM no es el que ve el cliente, aquí se ve qué devuelve
          WooCommerce de verdad para los tres últimos pedidos.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Button variant="outline" onClick={() => mut.mutate()} disabled={mut.isPending}>
          {mut.isPending ? "Consultando…" : "Consultar"}
        </Button>

        {mut.data?.pedidos.map((p) => (
          <div key={p.id} className="rounded-md border p-3 text-sm space-y-1">
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span>
                <span className="text-muted-foreground">id:</span> {p.id}
              </span>
              <span>
                <span className="text-muted-foreground">number:</span> {p.number}
              </span>
              <span className="font-medium">
                <span className="text-muted-foreground font-normal">el CRM guardaría:</span>{" "}
                {p.numero_que_guardaria}
              </span>
            </div>
            <div className="text-xs text-muted-foreground">
              claves de meta_data ({p.metas.length}):{" "}
              {p.metas.length === 0
                ? "ninguna"
                : p.metas
                    .map((m) => (m.valor === null ? m.clave : `${m.clave} = ${m.valor}`))
                    .join(" · ")}
            </div>
          </div>
        ))}

        {mut.data && (
          <p className="text-xs text-muted-foreground">
            Si el número que esperas no aparece en ninguna de esas claves, el plugin no lo expone
            por la API y hay que mirar su configuración.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

const ORIGEN_METROS: Record<string, string> = {
  montador: "leídos del montador",
  precio_linea: "estimados con el precio por metro de la línea",
  precio_ajustes: "estimados con el precio por metro de Ajustes",
  cantidad: "la cantidad de la línea",
};

/**
 * Qué trae WooCommerce de verdad en las líneas de un pedido y cuántos metros
 * sacaría el CRM. El panel de WordPress enseña también lo que el montador
 * pinta con su propio HTML, que no llega por la API: esto enseña lo que sí
 * llega. Los valores solo se ven si son medidas o precios.
 */
/**
 * Una sola vez: el envío de los pedidos de WooCommerce sincronizados antes de
 * que se guardara. Se pide a WooCommerce de cien en cien hasta acabar.
 */
function RecuperarEnvios({ tiendaId }: { tiendaId: string }) {
  const qc = useQueryClient();
  const recuperar = useServerFn(recuperarEnviosWoo);
  const [progreso, setProgreso] = useState<{ revisados: number; actualizados: number } | null>(
    null,
  );
  const [trabajando, setTrabajando] = useState(false);

  async function lanzar() {
    setTrabajando(true);
    let revisados = 0;
    let actualizados = 0;
    let desde = 0;
    setProgreso({ revisados, actualizados });
    try {
      for (;;) {
        const r = await recuperar({ data: { tienda_id: tiendaId, desde } });
        revisados += r.revisados;
        actualizados += r.actualizados;
        setProgreso({ revisados, actualizados });
        if (r.siguiente === null) break;
        desde = r.siguiente;
      }
      toast.success(
        actualizados
          ? `${actualizados} pedido(s) con su envío recuperado`
          : "Ningún pedido tenía envío por recuperar",
      );
      qc.invalidateQueries();
    } catch (e) {
      avisarError(e, "No se ha podido consultar WooCommerce");
    } finally {
      // También si se cortó a medias: lo ya recuperado tiene que verse.
      void invalidarTrasGuardar(qc);
      setTrabajando(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Envíos de los pedidos antiguos</CardTitle>
        <CardDescription>
          Los pedidos de WooCommerce sincronizados antes del 7 de octubre de 2026 se guardaron sin
          el envío. Esto lo pide a WooCommerce y lo completa, para que la facturación bruta de los
          meses anteriores vaya también sin portes. Basta con hacerlo una vez; repetirlo no cambia
          nada.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={lanzar} disabled={trabajando}>
          {trabajando ? "Recuperando…" : "Recuperar envíos"}
        </Button>
        {progreso && (
          <span className="text-sm text-muted-foreground">
            {progreso.revisados} pedido(s) revisados · {progreso.actualizados} con envío
          </span>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * El recargo de equivalencia de los pedidos sincronizados antes de que se
 * leyera: la etiqueta «R.E» y el recargo aparte del IVA. Se pide a WooCommerce
 * de cien en cien hasta acabar; repetirlo no cambia nada.
 */
function RecuperarRecargos({ tiendaId }: { tiendaId: string }) {
  const qc = useQueryClient();
  const recuperar = useServerFn(recuperarRecargosWoo);
  const [progreso, setProgreso] = useState<{
    revisados: number;
    actualizados: number;
    conRecargo: string[];
  } | null>(null);
  const [trabajando, setTrabajando] = useState(false);

  async function lanzar() {
    setTrabajando(true);
    let revisados = 0;
    let actualizados = 0;
    const conRecargo: string[] = [];
    let desde = 0;
    setProgreso({ revisados, actualizados, conRecargo: [] });
    try {
      for (;;) {
        const r = await recuperar({ data: { tienda_id: tiendaId, desde } });
        revisados += r.revisados;
        actualizados += r.actualizados;
        conRecargo.push(...r.con_recargo);
        setProgreso({ revisados, actualizados, conRecargo: [...conRecargo] });
        if (r.siguiente === null) break;
        desde = r.siguiente;
      }
      toast.success(
        conRecargo.length
          ? `${conRecargo.length} pedido(s) con recargo de equivalencia`
          : "Ningún pedido lleva recargo de equivalencia",
      );
    } catch (e) {
      avisarError(e, "No se ha podido consultar WooCommerce");
    } finally {
      // También si se cortó a medias: lo ya recuperado tiene que verse.
      void invalidarTrasGuardar(qc);
      setTrabajando(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Recargo de equivalencia de los pedidos antiguos</CardTitle>
        <CardDescription>
          Revisa en WooCommerce todos los pedidos de esta tienda y marca con «R.E» los que pagaron
          recargo de equivalencia, con el recargo aparte del IVA. Los pedidos nuevos ya llegan
          marcados. No toca líneas ni facturas emitidas; repetirlo no cambia nada.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" onClick={lanzar} disabled={trabajando}>
            {trabajando ? "Revisando…" : "Recuperar recargo"}
          </Button>
          {progreso && (
            <span className="text-sm text-muted-foreground">
              {progreso.revisados} pedido(s) revisados · {progreso.conRecargo.length} con R.E ·{" "}
              {progreso.actualizados} actualizados
            </span>
          )}
        </div>
        {progreso && progreso.conRecargo.length > 0 && (
          <p className="text-xs text-muted-foreground">Con R.E: {progreso.conRecargo.join(", ")}</p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * El método de envío («Envío 24h», «Urgente 14h»…) de los pedidos
 * sincronizados antes de que se guardara. Se pide a WooCommerce de cien en
 * cien hasta acabar; repetirlo no cambia nada.
 */
function RecuperarMetodosEnvio({ tiendaId }: { tiendaId: string }) {
  const qc = useQueryClient();
  const recuperar = useServerFn(recuperarMetodosEnvioWoo);
  const [progreso, setProgreso] = useState<{ revisados: number; actualizados: number } | null>(
    null,
  );
  const [trabajando, setTrabajando] = useState(false);

  async function lanzar() {
    setTrabajando(true);
    let revisados = 0;
    let actualizados = 0;
    let desde = 0;
    setProgreso({ revisados, actualizados });
    try {
      for (;;) {
        const r = await recuperar({ data: { tienda_id: tiendaId, desde } });
        revisados += r.revisados;
        actualizados += r.actualizados;
        setProgreso({ revisados, actualizados });
        if (r.siguiente === null) break;
        desde = r.siguiente;
      }
      toast.success(`Método de envío recuperado en ${actualizados} pedido(s)`);
    } catch (e) {
      avisarError(e, "No se ha podido consultar WooCommerce");
    } finally {
      // También si se cortó a medias: lo ya recuperado tiene que verse.
      void invalidarTrasGuardar(qc);
      setTrabajando(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Método de envío de los pedidos antiguos</CardTitle>
        <CardDescription>
          Revisa en WooCommerce todos los pedidos de esta tienda y apunta en cada uno el método de
          envío que eligió el cliente («Envío 24h», «Urgente 14h»…). Los pedidos nuevos ya llegan
          con él. No toca importes ni facturas; repetirlo no cambia nada.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" onClick={lanzar} disabled={trabajando}>
            {trabajando ? "Revisando…" : "Recuperar método de envío"}
          </Button>
          {progreso && (
            <span className="text-sm text-muted-foreground">
              {progreso.revisados} pedido(s) revisados · {progreso.actualizados} actualizados
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Una sola vez: la fecha de los reembolsos de WooCommerce guardados antes de
 * leerla, que se quedaron con la de la sincronización.
 */
function RecuperarFechasReembolsos({ tiendaId }: { tiendaId: string }) {
  const qc = useQueryClient();
  const recuperar = useServerFn(recuperarFechasReembolsosWoo);
  const [progreso, setProgreso] = useState<{ revisados: number; actualizados: number } | null>(
    null,
  );
  const [trabajando, setTrabajando] = useState(false);

  async function lanzar() {
    setTrabajando(true);
    let revisados = 0;
    let actualizados = 0;
    let desde = 0;
    setProgreso({ revisados, actualizados });
    try {
      for (;;) {
        const r = await recuperar({ data: { tienda_id: tiendaId, desde } });
        revisados += r.revisados;
        actualizados += r.actualizados;
        setProgreso({ revisados, actualizados });
        if (r.siguiente === null) break;
        desde = r.siguiente;
      }
      toast.success(
        actualizados
          ? `${actualizados} devolución(es) con su fecha corregida`
          : "Todas las devoluciones tenían ya su fecha",
      );
    } catch (e) {
      avisarError(e, "No se ha podido consultar WooCommerce");
    } finally {
      void invalidarTrasGuardar(qc);
      setTrabajando(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Fecha de las devoluciones</CardTitle>
        <CardDescription>
          Las devoluciones de WooCommerce sincronizadas antes del 14 de noviembre de 2026 se
          guardaron con la fecha de la sincronización, no con la del reembolso. Esto pide a
          WooCommerce la fecha de cada una y la corrige, para que cada devolución reste en su día.
          Basta con hacerlo una vez; repetirlo no cambia nada.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={lanzar} disabled={trabajando}>
          {trabajando ? "Corrigiendo…" : "Corregir fechas"}
        </Button>
        {progreso && (
          <span className="text-sm text-muted-foreground">
            {progreso.revisados} devolución(es) revisadas · {progreso.actualizados} corregidas
          </span>
        )}
      </CardContent>
    </Card>
  );
}

function DiagnosticoLineas({ tiendaId }: { tiendaId: string }) {
  const [numero, setNumero] = useState("");
  const diagnosticar = useServerFn(diagnosticoLineasWoo);
  const mut = useMutation({
    mutationFn: () => diagnosticar({ data: { tienda_id: tiendaId, numero } }),
    onError: (e: Error) => avisarError(e, "No se ha podido consultar"),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Qué trae WooCommerce en las líneas de un pedido</CardTitle>
        <CardDescription>
          Para comprobar de dónde salen los metros de un pedido del montador. Escribe su número
          (como DCUL-64-2026) y se consulta a WooCommerce solo esas líneas.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (numero.trim()) mut.mutate();
          }}
        >
          <Input
            className="max-w-xs"
            placeholder="Número del pedido"
            value={numero}
            onChange={(e) => setNumero(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={mut.isPending || !numero.trim()}>
            {mut.isPending ? "Consultando…" : "Consultar"}
          </Button>
          {mut.data && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                void navigator.clipboard
                  .writeText(JSON.stringify(mut.data, null, 2))
                  .then(() => toast.success("Copiado"));
              }}
            >
              Copiar resultado
            </Button>
          )}
        </form>

        {mut.data?.lineas.map((l, i) => (
          <div key={i} className="rounded-md border p-3 text-sm space-y-2">
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span className="font-medium">{l.nombre}</span>
              <span>
                <span className="text-muted-foreground">cantidad:</span> {numeroJusto(l.cantidad)}
              </span>
              <span>
                <span className="text-muted-foreground">subtotal:</span> {eur(l.subtotal)}
              </span>
              <span>
                <span className="text-muted-foreground">línea:</span>{" "}
                {l.linea === "uv" ? <EtiquetaUv /> : "DTF"}
              </span>
              <span>
                <span className="text-muted-foreground">el CRM guardaría:</span>{" "}
                {l.calculo
                  ? `${fmtMetros(l.calculo.metros)}, ${
                      l.linea === "uv" && l.calculo.origen === "precio_ajustes"
                        ? "estimados con el precio del producto UV"
                        : ORIGEN_METROS[l.calculo.origen]
                    }`
                  : "en unidades (no es de metros)"}
              </span>
            </div>
            {l.metas.length === 0 ? (
              <div className="text-xs text-muted-foreground">La línea no trae ningún dato.</div>
            ) : (
              <ul className="text-xs space-y-0.5">
                {l.metas.map((m, j) => (
                  <li key={j} className="break-all">
                    <span className="font-mono">{m.clave}</span>
                    {m.etiqueta && <span> («{m.etiqueta}»)</span>}
                    <span className="text-muted-foreground"> · {m.tipo}</span>
                    {m.valor !== null && <span> = {m.valor}</span>}
                    {m.valor === null && m.numero !== null && (
                      <span className="text-muted-foreground"> · número {m.numero}</span>
                    )}
                    {m.propiedades.length > 0 && (
                      <span className="text-muted-foreground">
                        {" "}
                        · propiedades: {m.propiedades.join(", ")}
                      </span>
                    )}
                    {m.reconocido && (
                      <span className="text-aviso-bien-texto">
                        {" "}
                        · el CRM lo lee como {m.reconocido}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}

        {mut.data && mut.data.lineas.length === 0 && (
          <p className="text-sm text-muted-foreground">El pedido no tiene líneas.</p>
        )}
      </CardContent>
    </Card>
  );
}
