-- ============================================================================
-- REVERSIÓN de 20261207110000_editar_facturas.sql
-- ============================================================================
-- Quita la edición de documentos emitidos: las funciones factura_editar() y
-- factura_textil_editar(), y deja los triggers de inmutabilidad como estaban
-- (rechazan cualquier cambio de contenido). Se pierden editada_en y
-- editada_por (quién editó queda en la auditoría). Lo ya editado se queda
-- como está. Pídelo antes: es un DROP COLUMN.
-- ============================================================================

DROP FUNCTION IF EXISTS public.factura_editar(UUID, UUID, JSONB, JSONB, DATE, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.factura_textil_editar(UUID, UUID, JSONB, JSONB, DATE, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.factura_fecha_editable(TEXT, INT, DATE);

-- Los cuerpos de 20261019100000, 20261120100000 y 20261004100100.
CREATE OR REPLACE FUNCTION public.factura_inmutable()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_ref TEXT;
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.borrar_factura', true) = OLD.id::TEXT THEN
    RETURN OLD;
  END IF;

  v_ref := public.factura_referencia(OLD.serie, OLD.ejercicio, OLD.numero);

  IF TG_OP = 'DELETE' THEN
    IF OLD.estado = 'borrador' THEN RETURN OLD; END IF;
    RAISE EXCEPTION
      'La factura % está emitida. Solo se puede borrar la última de su serie.', v_ref;
  END IF;

  IF OLD.estado = 'borrador' THEN RETURN NEW; END IF;

  IF NEW.estado = 'anulada' AND OLD.estado <> 'anulada' THEN
    RAISE EXCEPTION
      'La factura % no se anula cambiándole el estado. La anulación es una factura rectificativa nueva.', v_ref;
  END IF;

  IF (NEW.serie, NEW.numero, NEW.ejercicio, NEW.fecha, NEW.tipo,
      NEW.base_imponible, NEW.iva_total, NEW.total,
      NEW.emisor_snapshot, NEW.receptor_snapshot, NEW.lineas_snapshot, NEW.desglose_iva,
      NEW.cliente_nombre, NEW.cliente_nif, NEW.cliente_direccion,
      NEW.emisor_nombre, NEW.emisor_cif, NEW.emisor_direccion,
      NEW.rectifica_a_id, NEW.motivo_rectificacion, NEW.sustituye_a_id,
      NEW.emitida_en, NEW.tienda_id, NEW.empresa_id)
     IS DISTINCT FROM
     (OLD.serie, OLD.numero, OLD.ejercicio, OLD.fecha, OLD.tipo,
      OLD.base_imponible, OLD.iva_total, OLD.total,
      OLD.emisor_snapshot, OLD.receptor_snapshot, OLD.lineas_snapshot, OLD.desglose_iva,
      OLD.cliente_nombre, OLD.cliente_nif, OLD.cliente_direccion,
      OLD.emisor_nombre, OLD.emisor_cif, OLD.emisor_direccion,
      OLD.rectifica_a_id, OLD.motivo_rectificacion, OLD.sustituye_a_id,
      OLD.emitida_en, OLD.tienda_id, OLD.empresa_id)
  THEN
    RAISE EXCEPTION
      'La factura % está emitida: su contenido fiscal no se modifica. Solo se pueden cambiar el estado de cobro y el PDF.', v_ref;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.factura_recargo_inmutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.estado = 'borrador' THEN
    RETURN NEW;
  END IF;
  IF (NEW.recargo_total, NEW.desglose_recargo) IS DISTINCT FROM
     (OLD.recargo_total, OLD.desglose_recargo) THEN
    RAISE EXCEPTION
      'La factura % está emitida: su recargo de equivalencia no se modifica.',
      public.factura_referencia(OLD.serie, OLD.ejercicio, OLD.numero);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.factura_item_inmutable()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_estado TEXT;
  v_factura UUID := COALESCE(NEW.factura_id, OLD.factura_id);
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.borrar_factura', true) = OLD.factura_id::TEXT THEN
    RETURN OLD;
  END IF;

  SELECT f.estado::TEXT INTO v_estado FROM public.facturas f WHERE f.id = v_factura;

  IF v_estado IS NOT NULL AND v_estado <> 'borrador' THEN
    RAISE EXCEPTION
      'Las líneas de una factura emitida no se modifican. Emite una rectificativa.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION public.textil_factura_inmutable()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF COALESCE(OLD.estado, '') = 'borrador' THEN RETURN NEW; END IF;

  IF NEW.estado = 'anulada' AND OLD.estado <> 'anulada' THEN
    RAISE EXCEPTION
      'La factura % no se anula cambiándole el estado. La anulación es una rectificativa nueva.',
      OLD.numero;
  END IF;

  IF (NEW.numero, NEW.serie, NEW.ejercicio, NEW.numero_serie, NEW.fecha, NEW.tipo,
      NEW.subtotal, NEW.iva, NEW.total,
      NEW.emisor_snapshot, NEW.receptor_snapshot, NEW.lineas_snapshot, NEW.desglose_iva,
      NEW.cliente_nombre, NEW.cliente_nif, NEW.cliente_direccion,
      NEW.rectifica_a_id, NEW.motivo_rectificacion, NEW.sustituye_a_id,
      NEW.emitida_en, NEW.empresa_id)
     IS DISTINCT FROM
     (OLD.numero, OLD.serie, OLD.ejercicio, OLD.numero_serie, OLD.fecha, OLD.tipo,
      OLD.subtotal, OLD.iva, OLD.total,
      OLD.emisor_snapshot, OLD.receptor_snapshot, OLD.lineas_snapshot, OLD.desglose_iva,
      OLD.cliente_nombre, OLD.cliente_nif, OLD.cliente_direccion,
      OLD.rectifica_a_id, OLD.motivo_rectificacion, OLD.sustituye_a_id,
      OLD.emitida_en, OLD.empresa_id)
  THEN
    RAISE EXCEPTION
      'La factura % está emitida: su contenido fiscal no se modifica. Emite una rectificativa.',
      OLD.numero;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.textil_factura_item_inmutable()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_estado TEXT;
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.borrar_factura', true) = OLD.factura_id::TEXT THEN
    RETURN OLD;
  END IF;

  SELECT f.estado INTO v_estado
    FROM public.textil_facturas f
   WHERE f.id = COALESCE(NEW.factura_id, OLD.factura_id);

  IF v_estado IS NOT NULL AND v_estado <> 'borrador' THEN
    RAISE EXCEPTION
      'Las líneas de una factura emitida no se modifican. Emite una rectificativa.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

ALTER TABLE public.facturas
  DROP COLUMN IF EXISTS editada_en,
  DROP COLUMN IF EXISTS editada_por;
ALTER TABLE public.textil_facturas
  DROP COLUMN IF EXISTS editada_en,
  DROP COLUMN IF EXISTS editada_por;

NOTIFY pgrst, 'reload schema';
