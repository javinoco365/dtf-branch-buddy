/**
 * /api/correo-diario: manda el correo con el cierre del día.
 *
 * La llama cada noche a las 21:00 la programación de GitHub (.github/workflows/
 * correo-diario.yml) con la cabecera `Authorization: Bearer <secreto>`. Sin el
 * secreto de CORREO_DIARIO_SECRETO responde 401 y no lee nada.
 *
 *   ?dia=aaaa-mm-dd  otro día. Por defecto, hoy en España, hasta la hora de
 *                    corte (21:00), con lo de ayer de después de esa hora.
 *   ?vista=1         devuelve el cuerpo del correo sin mandarlo, para revisarlo.
 *   ?vista=pdf       devuelve el PDF adjunto sin mandarlo.
 *
 * Solo lee: no escribe nada en la base.
 */

import { createFileRoute } from "@tanstack/react-router";
import { diaDeLaLlamada, motivoRechazo } from "@/dominio/correo-diario";
import { diaEnEspana } from "@/dominio/fecha-documento";

const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

async function atender(request: Request): Promise<Response> {
  const motivo = motivoRechazo(
    request.headers.get("authorization"),
    process.env.CORREO_DIARIO_SECRETO,
  );
  if (motivo) {
    console.warn(`[correo-diario] rechazada: ${motivo}`);
    return json({ error: "No autorizado", motivo }, 401);
  }
  const url = new URL(request.url);
  const dia = diaDeLaLlamada(url.searchParams.get("dia"), diaEnEspana(new Date()));
  if (!dia) return json({ error: "El día tiene que ser aaaa-mm-dd" }, 400);

  // Dinámicas: la clave de servicio y el correo no pueden acabar en el bundle
  // del navegador.
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const servidor = await import("@/lib/correo-diario.server");

  const vista = url.searchParams.get("vista");
  if (vista === "1" || vista === "pdf") {
    return servidor.vistaCorreoDiario(supabaseAdmin, dia, vista === "pdf" ? "pdf" : "html");
  }

  const r = await servidor.enviarCorreoDiario(supabaseAdmin, dia);
  if (r.estado === "fallido") console.error(`[correo-diario] ${r.dia}: ${r.motivo}`);
  return json(r, r.estado === "enviado" ? 200 : 500);
}

export const Route = createFileRoute("/api/correo-diario")({
  server: {
    handlers: {
      GET: ({ request }) => atender(request),
      POST: ({ request }) => atender(request),
    },
  },
});
