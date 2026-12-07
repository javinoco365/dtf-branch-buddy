import { Truck } from "lucide-react";
import { cn } from "@/lib/utils";
import { esEnvioUrgente } from "@/dominio/metodo-envio";

/**
 * El método de envío que eligió el cliente en la web («Envío 24h»,
 * «Urgente 14h»…). El urgente se destaca: hay que prepararlo antes.
 */
export function EtiquetaEnvio({
  metodo,
  className,
}: {
  metodo: string | null | undefined;
  className?: string;
}) {
  const texto = (metodo ?? "").trim();
  if (!texto) return null;
  const urgente = esEnvioUrgente(texto);
  return (
    <span
      title={`Método de envío: ${texto}`}
      className={cn(
        "inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-0 text-[11px] font-semibold",
        urgente
          ? "border-sky-500/40 bg-sky-500/10 text-sky-800 dark:border-sky-400/50 dark:bg-sky-400/15 dark:text-sky-200"
          : "border-border bg-muted text-muted-foreground",
        className,
      )}
    >
      <Truck className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="truncate">{texto}</span>
    </span>
  );
}
