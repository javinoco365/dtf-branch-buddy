-- ============================================================================
-- Editar una factura o un ticket ya emitidos (tiendas y textil)
-- ============================================================================
-- Decisión de Javier (7-12-2026): las facturas del CRM no son las que se
-- declaran ni las que recibe el cliente (decisiones del 9-10 y del 21-10-2026):
-- son el resumen que se manda a la gestoría, que es quien factura. Si una sale
-- con un error, se corrige en el propio documento, sin rectificativa.
--
-- Lo que se puede cambiar: el cliente (nombre, NIF, dirección), las líneas
-- (y con ellas base, IVA, recargo y total, que recalcula factura_calcular()),
-- la fecha (dentro del mismo año y sin pasar de hoy), el método de pago y las
-- notas. Lo que no cambia nunca: la serie, el número, el ejercicio, el tipo,
-- la sociedad (emisor), la tienda y los enlaces con otros documentos.
--
-- No se edita:
--   - un borrador (no tiene número: se emite o se descarta);
--   - una rectificativa, ni un documento que ya tiene una rectificativa
--     (anulado o corregido): sus importes van emparejados;
--   - un ticket canjeado por factura: la factura del canje copia su total;
--   - una factura de canje con otro total que el de su ticket;
--   - un documento conciliado con el banco si cambia el total.
--
-- Único camino: factura_editar() y factura_textil_editar(). Fijan
-- app.editar_factura con el id del documento dentro de su transacción, y los
-- triggers de inmutabilidad solo dejan pasar el cambio con esa marca, igual
-- que app.borrar_factura en factura_borrar_ultima(). Cualquier otro UPDATE
-- sigue rechazado como hasta ahora.
--
-- Rastro: la auditoría registra el antes y el después con su autor, como en
-- cualquier tabla de negocio; además, editada_en y editada_por quedan en el
-- documento y la pantalla lo enseña. El PDF se vacía (pdf_url / pdf_path) para
-- que nadie abra el anterior: el servidor lo rehace en el acto y, si fallara,
-- se rehace la próxima vez que se abra. La función devuelve la ruta del PDF
-- anterior para que el servidor lo borre de Storage.
--
-- Nivel: escribir (admin y editor), como emitir.
--
-- Reversible: supabase/reversiones/20261207110000_editar_facturas.sql (las
-- columnas editada_* se pierden; los triggers vuelven a rechazar toda edición).

-- ---------------------------------------------------------------------------
-- 1. Quién y cuándo editó el documento por última vez
-- ---------------------------------------------------------------------------
ALTER TABLE public.facturas
  ADD COLUMN IF NOT EXISTS editada_en TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS editada_por UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.textil_facturas
  ADD COLUMN IF NOT EXISTS editada_en TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS editada_por UUID REFERENCES auth.users(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.facturas.editada_en IS
  'Última vez que se editó el documento ya emitido con factura_editar(). NULL si nunca.';
COMMENT ON COLUMN public.facturas.editada_por IS
  'Quién hizo la última edición (factura_editar). El detalle de cada cambio, en auditoria.';
COMMENT ON COLUMN public.textil_facturas.editada_en IS
  'Última vez que se editó el documento ya emitido con factura_textil_editar(). NULL si nunca.';
COMMENT ON COLUMN public.textil_facturas.editada_por IS
  'Quién hizo la última edición (factura_textil_editar). El detalle, en auditoria.';

-- ---------------------------------------------------------------------------
-- 2. Triggers de inmutabilidad: dejan pasar la edición marcada
-- ---------------------------------------------------------------------------
-- Mismo cuerpo que en 20261019100000, más la vía de edición al principio y
-- editada_en/editada_por entre lo protegido fuera de ella.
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

  -- Edición por factura_editar(): cambia el contenido, nunca la identidad.
  IF TG_OP = 'UPDATE' AND current_setting('app.editar_factura', true) = OLD.id::TEXT THEN
    IF (NEW.serie, NEW.numero, NEW.ejercicio, NEW.tipo, NEW.estado,
        NEW.rectifica_a_id, NEW.motivo_rectificacion, NEW.sustituye_a_id,
        NEW.emitida_en, NEW.tienda_id, NEW.empresa_id, NEW.pedido_id,
        NEW.emisor_snapshot, NEW.emisor_nombre, NEW.emisor_cif, NEW.emisor_direccion)
       IS DISTINCT FROM
       (OLD.serie, OLD.numero, OLD.ejercicio, OLD.tipo, OLD.estado,
        OLD.rectifica_a_id, OLD.motivo_rectificacion, OLD.sustituye_a_id,
        OLD.emitida_en, OLD.tienda_id, OLD.empresa_id, OLD.pedido_id,
        OLD.emisor_snapshot, OLD.emisor_nombre, OLD.emisor_cif, OLD.emisor_direccion)
    THEN
      RAISE EXCEPTION
        'Al editar la factura % no cambian su número, su serie, su tipo, su estado ni la sociedad.',
        v_ref;
    END IF;
    RETURN NEW;
  END IF;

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
      NEW.emitida_en, NEW.tienda_id, NEW.empresa_id,
      NEW.editada_en, NEW.editada_por)
     IS DISTINCT FROM
     (OLD.serie, OLD.numero, OLD.ejercicio, OLD.fecha, OLD.tipo,
      OLD.base_imponible, OLD.iva_total, OLD.total,
      OLD.emisor_snapshot, OLD.receptor_snapshot, OLD.lineas_snapshot, OLD.desglose_iva,
      OLD.cliente_nombre, OLD.cliente_nif, OLD.cliente_direccion,
      OLD.emisor_nombre, OLD.emisor_cif, OLD.emisor_direccion,
      OLD.rectifica_a_id, OLD.motivo_rectificacion, OLD.sustituye_a_id,
      OLD.emitida_en, OLD.tienda_id, OLD.empresa_id,
      OLD.editada_en, OLD.editada_por)
  THEN
    RAISE EXCEPTION
      'La factura % está emitida: su contenido solo se cambia con «Editar».', v_ref;
  END IF;

  RETURN NEW;
END;
$$;

-- El recargo de equivalencia (20261120100000): también cambia al editar.
CREATE OR REPLACE FUNCTION public.factura_recargo_inmutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.estado = 'borrador' THEN
    RETURN NEW;
  END IF;
  IF current_setting('app.editar_factura', true) = OLD.id::TEXT THEN
    RETURN NEW;
  END IF;
  IF (NEW.recargo_total, NEW.desglose_recargo) IS DISTINCT FROM
     (OLD.recargo_total, OLD.desglose_recargo) THEN
    RAISE EXCEPTION
      'La factura % está emitida: su recargo de equivalencia solo se cambia con «Editar».',
      public.factura_referencia(OLD.serie, OLD.ejercicio, OLD.numero);
  END IF;
  RETURN NEW;
END;
$$;

-- Las líneas (factura_items): al editar se borran y se vuelven a escribir.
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
  IF current_setting('app.editar_factura', true) = v_factura::TEXT THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT f.estado::TEXT INTO v_estado FROM public.facturas f WHERE f.id = v_factura;

  IF v_estado IS NOT NULL AND v_estado <> 'borrador' THEN
    RAISE EXCEPTION
      'Las líneas de una factura emitida solo se cambian con «Editar».';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

-- Textil: mismo cuerpo que en 20261004100100, más la vía de edición.
CREATE OR REPLACE FUNCTION public.textil_factura_inmutable()
RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF COALESCE(OLD.estado, '') = 'borrador' THEN RETURN NEW; END IF;

  IF current_setting('app.editar_factura', true) = OLD.id::TEXT THEN
    IF (NEW.numero, NEW.serie, NEW.ejercicio, NEW.numero_serie, NEW.tipo, NEW.estado,
        NEW.rectifica_a_id, NEW.motivo_rectificacion, NEW.sustituye_a_id,
        NEW.emitida_en, NEW.empresa_id, NEW.marca_id, NEW.textil_pedido_id,
        NEW.emisor_snapshot)
       IS DISTINCT FROM
       (OLD.numero, OLD.serie, OLD.ejercicio, OLD.numero_serie, OLD.tipo, OLD.estado,
        OLD.rectifica_a_id, OLD.motivo_rectificacion, OLD.sustituye_a_id,
        OLD.emitida_en, OLD.empresa_id, OLD.marca_id, OLD.textil_pedido_id,
        OLD.emisor_snapshot)
    THEN
      RAISE EXCEPTION
        'Al editar la factura % no cambian su número, su serie, su tipo, su estado ni la sociedad.',
        OLD.numero;
    END IF;
    RETURN NEW;
  END IF;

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
      NEW.emitida_en, NEW.empresa_id,
      NEW.editada_en, NEW.editada_por)
     IS DISTINCT FROM
     (OLD.numero, OLD.serie, OLD.ejercicio, OLD.numero_serie, OLD.fecha, OLD.tipo,
      OLD.subtotal, OLD.iva, OLD.total,
      OLD.emisor_snapshot, OLD.receptor_snapshot, OLD.lineas_snapshot, OLD.desglose_iva,
      OLD.cliente_nombre, OLD.cliente_nif, OLD.cliente_direccion,
      OLD.rectifica_a_id, OLD.motivo_rectificacion, OLD.sustituye_a_id,
      OLD.emitida_en, OLD.empresa_id,
      OLD.editada_en, OLD.editada_por)
  THEN
    RAISE EXCEPTION
      'La factura % está emitida: su contenido solo se cambia con «Editar».',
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
  v_factura UUID := COALESCE(NEW.factura_id, OLD.factura_id);
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.borrar_factura', true) = OLD.factura_id::TEXT THEN
    RETURN OLD;
  END IF;
  IF current_setting('app.editar_factura', true) = v_factura::TEXT THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT f.estado INTO v_estado
    FROM public.textil_facturas f
   WHERE f.id = v_factura;

  IF v_estado IS NOT NULL AND v_estado <> 'borrador' THEN
    RAISE EXCEPTION
      'Las líneas de una factura emitida solo se cambian con «Editar».';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. La fecha de un documento editado
-- ---------------------------------------------------------------------------
-- Del mismo año que su número: el ejercicio va en la numeración. Que no pase
-- de hoy lo comprueba el servidor con el día de España (fechaFacturaElegida),
-- como al emitir: aquí CURRENT_DATE es el día UTC y de madrugada rechazaría
-- el día bueno.
CREATE OR REPLACE FUNCTION public.factura_fecha_editable(_ref TEXT, _ejercicio INT, _fecha DATE)
RETURNS VOID
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
BEGIN
  IF _fecha IS NULL THEN
    RAISE EXCEPTION 'La factura % necesita fecha', _ref;
  END IF;
  IF EXTRACT(YEAR FROM _fecha)::INT <> _ejercicio THEN
    RAISE EXCEPTION
      'La factura % es del ejercicio %: su fecha tiene que ser de ese año.', _ref, _ejercicio;
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.factura_fecha_editable(TEXT, INT, DATE)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.factura_fecha_editable(TEXT, INT, DATE) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Editar una factura o ticket de tienda
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.factura_editar(
  _usuario_id UUID,
  _factura_id UUID,
  _receptor JSONB,
  _lineas JSONB,
  _fecha DATE,
  _notas TEXT DEFAULT NULL,
  _metodo_pago TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_f public.facturas%ROWTYPE;
  v_ref TEXT;
  v_calc JSONB;
  v_receptor JSONB;
  v_total NUMERIC;
  v_ticket_total NUMERIC;
  v_recargo_pedido BOOLEAN;
  r RECORD;
BEGIN
  -- Nivel: escribir, como emitir (20261031200300).
  PERFORM public.rol_exigir_quien(_usuario_id, 'escribir');
  IF _usuario_id IS NULL THEN
    RAISE EXCEPTION 'Falta el usuario que edita: una factura no se edita sin autor';
  END IF;

  SELECT * INTO v_f FROM public.facturas WHERE id = _factura_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La factura no existe';
  END IF;
  IF NOT public.is_tienda_member(_usuario_id, v_f.tienda_id) THEN
    RAISE EXCEPTION 'Sin acceso a esta factura';
  END IF;

  v_ref := public.factura_referencia(v_f.serie, v_f.ejercicio, v_f.numero);

  IF v_f.estado = 'borrador' THEN
    RAISE EXCEPTION 'Un borrador no se edita: se emite o se descarta.';
  END IF;
  IF v_f.estado = 'anulada' THEN
    RAISE EXCEPTION 'La factura % está anulada y no se edita.', v_ref;
  END IF;
  IF v_f.tipo = 'rectificativa' THEN
    RAISE EXCEPTION
      'La % es una rectificativa: va emparejada con la que rectifica y no se edita.', v_ref;
  END IF;
  IF EXISTS (SELECT 1 FROM public.facturas x WHERE x.rectifica_a_id = v_f.id) THEN
    RAISE EXCEPTION
      'La factura % tiene una rectificativa: ya está corregida o anulada y no se edita.', v_ref;
  END IF;
  IF EXISTS (SELECT 1 FROM public.facturas x WHERE x.sustituye_a_id = v_f.id) THEN
    RAISE EXCEPTION
      'El ticket % se canjeó por factura: edita la factura del canje, no el ticket.', v_ref;
  END IF;

  IF jsonb_array_length(COALESCE(_lineas, '[]'::JSONB)) = 0 THEN
    RAISE EXCEPTION 'Una factura sin líneas no se guarda';
  END IF;
  IF COALESCE(TRIM(_receptor ->> 'nombre'), '') = '' AND v_f.tipo <> 'simplificada' THEN
    RAISE EXCEPTION 'El nombre del cliente es obligatorio';
  END IF;

  PERFORM public.factura_fecha_editable(v_ref, v_f.ejercicio, _fecha);

  v_calc := public.factura_calcular(_lineas);
  v_total := (v_calc ->> 'total')::NUMERIC;

  -- El receptor: lo que había, con lo editado encima (conserva el resto de
  -- datos congelados, como el tipo fiscal del ticket).
  v_receptor := COALESCE(v_f.receptor_snapshot, '{}'::JSONB)
                || jsonb_strip_nulls(jsonb_build_object(
                     'nombre', NULLIF(TRIM(_receptor ->> 'nombre'), ''),
                     'nif', NULLIF(TRIM(_receptor ->> 'nif'), ''),
                     'direccion', NULLIF(TRIM(_receptor ->> 'direccion'), '')));
  -- Un campo vaciado a propósito se quita, no se queda con el valor viejo.
  IF _receptor ? 'nombre' AND COALESCE(TRIM(_receptor ->> 'nombre'), '') = '' THEN
    v_receptor := v_receptor - 'nombre';
  END IF;
  IF _receptor ? 'nif' AND COALESCE(TRIM(_receptor ->> 'nif'), '') = '' THEN
    v_receptor := v_receptor - 'nif';
  END IF;
  IF _receptor ? 'direccion' AND COALESCE(TRIM(_receptor ->> 'direccion'), '') = '' THEN
    v_receptor := v_receptor - 'direccion';
  END IF;

  -- Un ticket sigue teniendo su límite.
  IF v_f.tipo = 'simplificada' THEN
    v_receptor := public.ticket_receptor(v_f.empresa_id, v_receptor, v_f.cliente_id, v_total);
  END IF;

  -- La factura de un canje suma lo mismo que su ticket y lleva nombre y NIF.
  IF v_f.sustituye_a_id IS NOT NULL THEN
    SELECT t.total INTO v_ticket_total FROM public.facturas t WHERE t.id = v_f.sustituye_a_id;
    IF v_ticket_total IS NOT NULL AND v_total <> v_ticket_total THEN
      RAISE EXCEPTION
        'La factura % sustituye a un ticket de % € y tiene que seguir sumando eso, no % €.',
        v_ref, v_ticket_total, v_total;
    END IF;
    IF COALESCE(TRIM(v_receptor ->> 'nombre'), '') = ''
       OR COALESCE(TRIM(v_receptor ->> 'nif'), '') = '' THEN
      RAISE EXCEPTION 'La factura de un canje necesita el nombre y el NIF del cliente';
    END IF;
  END IF;

  -- Pedido con recargo de equivalencia: la factura lo sigue llevando.
  IF v_f.pedido_id IS NOT NULL AND v_f.sustituye_a_id IS NULL THEN
    SELECT p.recargo_equivalencia INTO v_recargo_pedido
      FROM public.pedidos p WHERE p.id = v_f.pedido_id;
    IF COALESCE(v_recargo_pedido, false)
       AND COALESCE((v_calc ->> 'iva_total')::NUMERIC, 0) <> 0
       AND COALESCE((v_calc ->> 'recargo_total')::NUMERIC, 0) = 0 THEN
      RAISE EXCEPTION
        'El pedido lleva recargo de equivalencia y la factura % tiene que incluirlo.', v_ref;
    END IF;
  END IF;

  -- Conciliada con el banco: el total no se mueve.
  IF v_total <> v_f.total
     AND EXISTS (SELECT 1 FROM public.banco_conciliaciones c WHERE c.factura_id = v_f.id) THEN
    RAISE EXCEPTION
      'La factura % está conciliada con el banco por % €: deshaz la conciliación antes de cambiar el total.',
      v_ref, v_f.total;
  END IF;

  PERFORM set_config('app.usuario_id', _usuario_id::TEXT, true);
  PERFORM set_config('app.editar_factura', v_f.id::TEXT, true);

  UPDATE public.facturas SET
    fecha             = _fecha,
    receptor_snapshot = v_receptor,
    cliente_nombre    = v_receptor ->> 'nombre',
    cliente_nif       = v_receptor ->> 'nif',
    cliente_direccion = v_receptor ->> 'direccion',
    lineas_snapshot   = v_calc -> 'lineas',
    desglose_iva      = v_calc -> 'desglose_iva',
    base_imponible    = (v_calc ->> 'base_imponible')::NUMERIC,
    iva_total         = (v_calc ->> 'iva_total')::NUMERIC,
    total             = v_total,
    recargo_total     = COALESCE((v_calc ->> 'recargo_total')::NUMERIC, 0),
    desglose_recargo  = NULLIF(v_calc -> 'desglose_recargo', '[]'::JSONB),
    notas             = NULLIF(TRIM(COALESCE(_notas, '')), ''),
    metodo_pago       = NULLIF(TRIM(COALESCE(_metodo_pago, '')), ''),
    -- El PDF viejo deja de valer: se rehace (ver arriba).
    pdf_url           = NULL,
    editada_en        = now(),
    editada_por       = _usuario_id
  WHERE id = v_f.id;

  DELETE FROM public.factura_items WHERE factura_id = v_f.id;
  FOR r IN SELECT * FROM jsonb_array_elements(v_calc -> 'lineas') AS l(linea) LOOP
    INSERT INTO public.factura_items (
      factura_id, descripcion, cantidad, unidad,
      precio_unitario, iva_rate, subtotal, iva, total
    ) VALUES (
      v_f.id,
      r.linea ->> 'descripcion',
      (r.linea ->> 'cantidad')::NUMERIC,
      r.linea ->> 'unidad',
      (r.linea ->> 'precio_unitario')::NUMERIC,
      (r.linea ->> 'iva_rate')::NUMERIC,
      (r.linea ->> 'subtotal')::NUMERIC,
      (r.linea ->> 'iva')::NUMERIC,
      (r.linea ->> 'total')::NUMERIC
    );
  END LOOP;

  PERFORM set_config('app.editar_factura', '', true);

  RETURN jsonb_build_object(
    'id', v_f.id,
    'referencia', v_ref,
    'total', v_total,
    'pdf_anterior', v_f.pdf_url
  );
END;
$$;

COMMENT ON FUNCTION public.factura_editar(UUID, UUID, JSONB, JSONB, DATE, TEXT, TEXT) IS
  'Edita una factura o ticket de tienda ya emitido: cliente, líneas (totales recalculados), '
  'fecha del mismo año, método de pago y notas. Nunca el número ni la serie. Decisión de '
  'Javier, 7-12-2026: los documentos del CRM son el resumen para la gestoría.';

REVOKE EXECUTE ON FUNCTION public.factura_editar(UUID, UUID, JSONB, JSONB, DATE, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.factura_editar(UUID, UUID, JSONB, JSONB, DATE, TEXT, TEXT)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Editar una factura o ticket textil
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.factura_textil_editar(
  _usuario_id UUID,
  _factura_id UUID,
  _receptor JSONB,
  _lineas JSONB,
  _fecha DATE,
  _notas TEXT DEFAULT NULL,
  _metodo_pago TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_f public.textil_facturas%ROWTYPE;
  v_ref TEXT;
  v_calc JSONB;
  v_receptor JSONB;
  v_total NUMERIC;
  v_ticket_total NUMERIC;
  r RECORD;
BEGIN
  -- Nivel: escribir, como emitir (20261031200300).
  PERFORM public.rol_exigir_quien(_usuario_id, 'escribir');
  IF _usuario_id IS NULL THEN
    RAISE EXCEPTION 'Falta el usuario que edita: una factura no se edita sin autor';
  END IF;

  SELECT * INTO v_f FROM public.textil_facturas WHERE id = _factura_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La factura no existe';
  END IF;
  IF NOT public.es_miembro_empresa(_usuario_id, v_f.empresa_id) THEN
    RAISE EXCEPTION 'Sin acceso a esta factura';
  END IF;

  v_ref := COALESCE(v_f.numero, 'textil');

  IF COALESCE(v_f.estado, '') = 'borrador' THEN
    RAISE EXCEPTION 'Un borrador no se edita: se emite o se descarta.';
  END IF;
  IF v_f.estado = 'anulada' THEN
    RAISE EXCEPTION 'La factura % está anulada y no se edita.', v_ref;
  END IF;
  IF v_f.tipo = 'rectificativa' THEN
    RAISE EXCEPTION
      'La % es una rectificativa: va emparejada con la que rectifica y no se edita.', v_ref;
  END IF;
  IF EXISTS (SELECT 1 FROM public.textil_facturas x WHERE x.rectifica_a_id = v_f.id) THEN
    RAISE EXCEPTION
      'La factura % tiene una rectificativa: ya está corregida o anulada y no se edita.', v_ref;
  END IF;
  IF EXISTS (SELECT 1 FROM public.textil_facturas x WHERE x.sustituye_a_id = v_f.id) THEN
    RAISE EXCEPTION
      'El ticket % se canjeó por factura: edita la factura del canje, no el ticket.', v_ref;
  END IF;

  IF jsonb_array_length(COALESCE(_lineas, '[]'::JSONB)) = 0 THEN
    RAISE EXCEPTION 'Una factura sin líneas no se guarda';
  END IF;
  IF COALESCE(TRIM(_receptor ->> 'nombre'), '') = '' AND v_f.tipo <> 'simplificada' THEN
    RAISE EXCEPTION 'El nombre del cliente es obligatorio';
  END IF;

  PERFORM public.factura_fecha_editable(v_ref, v_f.ejercicio, _fecha);

  v_calc := public.factura_calcular(_lineas);
  v_total := (v_calc ->> 'total')::NUMERIC;

  v_receptor := COALESCE(v_f.receptor_snapshot, '{}'::JSONB)
                || jsonb_strip_nulls(jsonb_build_object(
                     'nombre', NULLIF(TRIM(_receptor ->> 'nombre'), ''),
                     'nif', NULLIF(TRIM(_receptor ->> 'nif'), ''),
                     'direccion', NULLIF(TRIM(_receptor ->> 'direccion'), '')));
  IF _receptor ? 'nombre' AND COALESCE(TRIM(_receptor ->> 'nombre'), '') = '' THEN
    v_receptor := v_receptor - 'nombre';
  END IF;
  IF _receptor ? 'nif' AND COALESCE(TRIM(_receptor ->> 'nif'), '') = '' THEN
    v_receptor := v_receptor - 'nif';
  END IF;
  IF _receptor ? 'direccion' AND COALESCE(TRIM(_receptor ->> 'direccion'), '') = '' THEN
    v_receptor := v_receptor - 'direccion';
  END IF;

  IF v_f.tipo = 'simplificada' THEN
    v_receptor := public.ticket_receptor(v_f.empresa_id, v_receptor, v_f.cliente_id, v_total);
  END IF;

  IF v_f.sustituye_a_id IS NOT NULL THEN
    SELECT t.total INTO v_ticket_total FROM public.textil_facturas t WHERE t.id = v_f.sustituye_a_id;
    IF v_ticket_total IS NOT NULL AND v_total <> v_ticket_total THEN
      RAISE EXCEPTION
        'La factura % sustituye a un ticket de % € y tiene que seguir sumando eso, no % €.',
        v_ref, v_ticket_total, v_total;
    END IF;
    IF COALESCE(TRIM(v_receptor ->> 'nombre'), '') = ''
       OR COALESCE(TRIM(v_receptor ->> 'nif'), '') = '' THEN
      RAISE EXCEPTION 'La factura de un canje necesita el nombre y el NIF del cliente';
    END IF;
  END IF;

  IF v_total <> v_f.total
     AND EXISTS (SELECT 1 FROM public.banco_conciliaciones c WHERE c.textil_factura_id = v_f.id) THEN
    RAISE EXCEPTION
      'La factura % está conciliada con el banco por % €: deshaz la conciliación antes de cambiar el total.',
      v_ref, v_f.total;
  END IF;

  PERFORM set_config('app.usuario_id', _usuario_id::TEXT, true);
  PERFORM set_config('app.editar_factura', v_f.id::TEXT, true);

  UPDATE public.textil_facturas SET
    fecha             = _fecha,
    receptor_snapshot = v_receptor,
    cliente_nombre    = v_receptor ->> 'nombre',
    cliente_nif       = v_receptor ->> 'nif',
    cliente_direccion = v_receptor ->> 'direccion',
    lineas_snapshot   = v_calc -> 'lineas',
    desglose_iva      = v_calc -> 'desglose_iva',
    subtotal          = (v_calc ->> 'base_imponible')::NUMERIC,
    iva               = (v_calc ->> 'iva_total')::NUMERIC,
    total             = v_total,
    notas             = NULLIF(TRIM(COALESCE(_notas, '')), ''),
    metodo_pago       = NULLIF(TRIM(COALESCE(_metodo_pago, '')), ''),
    pdf_path          = NULL,
    editada_en        = now(),
    editada_por       = _usuario_id
  WHERE id = v_f.id;

  DELETE FROM public.textil_factura_items WHERE factura_id = v_f.id;
  FOR r IN SELECT * FROM jsonb_array_elements(v_calc -> 'lineas') AS l(linea) LOOP
    INSERT INTO public.textil_factura_items (
      factura_id, descripcion, cantidad, precio_unitario, iva_pct, subtotal
    ) VALUES (
      v_f.id,
      r.linea ->> 'descripcion',
      (r.linea ->> 'cantidad')::NUMERIC,
      (r.linea ->> 'precio_unitario')::NUMERIC,
      (r.linea ->> 'iva_rate')::NUMERIC,
      (r.linea ->> 'subtotal')::NUMERIC
    );
  END LOOP;

  PERFORM set_config('app.editar_factura', '', true);

  RETURN jsonb_build_object(
    'id', v_f.id,
    'referencia', v_ref,
    'total', v_total,
    'pdf_anterior', v_f.pdf_path
  );
END;
$$;

COMMENT ON FUNCTION public.factura_textil_editar(UUID, UUID, JSONB, JSONB, DATE, TEXT, TEXT) IS
  'Edita una factura o ticket textil ya emitido. Mismas reglas que factura_editar().';

REVOKE EXECUTE ON FUNCTION public.factura_textil_editar(UUID, UUID, JSONB, JSONB, DATE, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.factura_textil_editar(UUID, UUID, JSONB, JSONB, DATE, TEXT, TEXT)
  TO service_role;

NOTIFY pgrst, 'reload schema';
