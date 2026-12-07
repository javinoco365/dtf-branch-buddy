-- ============================================================================
-- Editar facturas y tickets emitidos (tiendas y textil)
-- ============================================================================
-- Prueba 20261207110000_editar_facturas.sql. Se aplica dos veces, se revierte
-- y se vuelve a aplicar, todo en una transacción que se deshace al final.
-- Usa el administrador y la tienda de 10_motor_facturacion.
--
-- Antes, la del recargo de equivalencia: B3 y C7 vuelven a aplicar
-- migraciones anteriores y dejan emitir_factura() y los triggers sin el
-- recargo ni la edición.
BEGIN;
SET client_min_messages = warning;
\ir ../migrations/20261120100000_recargo_equivalencia.sql
\ir ../migrations/20261207110000_editar_facturas.sql
\ir ../migrations/20261207110000_editar_facturas.sql
RESET client_min_messages;

SELECT set_config('f2.adm', '11111111-1111-4111-8111-111111111111', false) \g /dev/null
SELECT set_config('f2.tienda', '22222222-2222-4222-8222-222222222222', false) \g /dev/null

-- Un visor, para comprobar que no edita.
INSERT INTO auth.users (id, email) VALUES ('f2000000-0000-4000-8000-0000000000f1', 'vi@f2.test');
INSERT INTO public.user_roles (user_id, role) VALUES ('f2000000-0000-4000-8000-0000000000f1', 'visor');

-- Edita y devuelve el resultado o el error.
CREATE FUNCTION pg_temp.editar(_id UUID, _lineas JSONB, _fecha DATE DEFAULT CURRENT_DATE,
                               _receptor JSONB DEFAULT '{"nombre":"Cliente F2","nif":"12345678Z"}',
                               _usuario UUID DEFAULT current_setting('f2.adm')::UUID)
RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
  RETURN public.factura_editar(_usuario, _id, _receptor, _lineas, _fecha, 'Nota F2', 'Bizum')::TEXT;
EXCEPTION WHEN OTHERS THEN
  RETURN 'error: ' || SQLERRM;
END $$;

CREATE FUNCTION pg_temp.editar_textil(_id UUID, _lineas JSONB, _fecha DATE DEFAULT CURRENT_DATE)
RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
  RETURN public.factura_textil_editar(current_setting('f2.adm')::UUID, _id,
    '{"nombre":"Textil F2","nif":"B12345678","direccion":"Calle F2"}', _lineas, _fecha, NULL, NULL)::TEXT;
EXCEPTION WHEN OTHERS THEN
  RETURN 'error: ' || SQLERRM;
END $$;

-- Una factura de tienda con PDF guardado.
SELECT set_config('f2.f', (public.emitir_factura(
  _usuario_id => current_setting('f2.adm')::UUID,
  _tienda_id  => current_setting('f2.tienda')::UUID,
  _receptor   => '{"nombre":"Clinte mal escrito","nif":"00000000T","codigo_postal":"36201"}'::jsonb,
  _lineas     => '[{"descripcion":"DTF","cantidad":2,"unidad":"m","precio_unitario":10,"iva_rate":21}]'::jsonb
) ->> 'id'), false) \g /dev/null
UPDATE public.facturas SET pdf_url = 't/f2-viejo.pdf' WHERE id = current_setting('f2.f')::UUID;
SELECT set_config('f2.ref', (SELECT public.factura_referencia(serie, ejercicio, numero)
  FROM public.facturas WHERE id = current_setting('f2.f')::UUID), false) \g /dev/null

-- 1. Editar: nuevo cliente, nuevas líneas, totales recalculados, mismo número.
SELECT pg_temp.editar(current_setting('f2.f')::UUID,
  '[{"descripcion":"DTF por metros","cantidad":3,"unidad":"m","precio_unitario":10,"iva_rate":21},
    {"descripcion":"Envío","cantidad":1,"unidad":"ud","precio_unitario":5,"iva_rate":21}]',
  date_trunc('year', CURRENT_DATE)::DATE) AS r1 \gset
SELECT CASE WHEN base_imponible = 35 AND iva_total = 7.35 AND total = 42.35
             AND jsonb_array_length(lineas_snapshot) = 2
             AND (SELECT count(*) FROM public.factura_items i WHERE i.factura_id = f.id) = 2
             AND cliente_nombre = 'Cliente F2' AND cliente_nif = '12345678Z'
             AND receptor_snapshot ->> 'codigo_postal' = '36201'
             AND fecha = date_trunc('year', CURRENT_DATE)::DATE
             AND notas = 'Nota F2' AND metodo_pago = 'Bizum'
             AND public.factura_referencia(serie, ejercicio, numero) = current_setting('f2.ref')
             AND pdf_url IS NULL
             AND editada_por = current_setting('f2.adm')::UUID AND editada_en IS NOT NULL
             AND (:'r1')::JSONB ->> 'pdf_anterior' = 't/f2-viejo.pdf'
            THEN 'BIEN  1. se edita: cliente, líneas, fecha y notas; totales recalculados, mismo número y el PDF viejo fuera'
            ELSE 'MAL   1. edición: ' || :'r1' || ' total ' || total || ' pdf ' || COALESCE(pdf_url, 'NULL') END
  FROM public.facturas f WHERE id = current_setting('f2.f')::UUID;

-- 2. La auditoría guarda el antes y el después, con su autor.
SELECT CASE WHEN usuario_id = current_setting('f2.adm')::UUID
             AND (datos_antes ->> 'total')::NUMERIC = 24.20
             AND (datos_despues ->> 'total')::NUMERIC = 42.35
            THEN 'BIEN  2. la auditoría registra el cambio con su autor'
            ELSE 'MAL   2. auditoría: ' || COALESCE(usuario_id::TEXT, 'sin autor') END
  FROM public.auditoria
 WHERE tabla = 'facturas' AND registro_id = current_setting('f2.f') AND operacion = 'UPDATE'
 ORDER BY id DESC LIMIT 1;

-- 3. Fuera de factura_editar() sigue sin poder tocarse.
DO $$ BEGIN
  UPDATE public.facturas SET total = 1 WHERE id = current_setting('f2.f')::UUID;
  RAISE WARNING 'MAL   3a. un UPDATE directo ha cambiado el total';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'BIEN  3a. un UPDATE directo del contenido se sigue rechazando';
END $$;
DO $$ BEGIN
  UPDATE public.facturas SET editada_en = now() - interval '1 day' WHERE id = current_setting('f2.f')::UUID;
  RAISE WARNING 'MAL   3b. editada_en se ha cambiado a mano';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'BIEN  3b. editada_en no se cambia a mano';
END $$;
DO $$ BEGIN
  DELETE FROM public.factura_items WHERE factura_id = current_setting('f2.f')::UUID;
  RAISE WARNING 'MAL   3c. se han borrado líneas de una factura emitida';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'BIEN  3c. las líneas no se borran fuera de la edición';
END $$;
DO $$ BEGIN
  PERFORM set_config('app.editar_factura', current_setting('f2.f'), true);
  UPDATE public.facturas SET numero = numero + 100 WHERE id = current_setting('f2.f')::UUID;
  RAISE WARNING 'MAL   3d. con la marca de edición se ha cambiado el número';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'BIEN  3d. ni con la marca de edición cambia el número';
END $$;
SELECT set_config('app.editar_factura', '', false) \g /dev/null

-- 4. La fecha: del mismo año.
SELECT CASE WHEN pg_temp.editar(current_setting('f2.f')::UUID,
                  '[{"descripcion":"x","cantidad":1,"precio_unitario":1,"iva_rate":21}]',
                  (CURRENT_DATE - interval '1 year')::DATE) LIKE 'error:%ejercicio%'
            THEN 'BIEN  4. la fecha no sale del año de su número'
            ELSE 'MAL   4. se ha aceptado una fecha de otro año' END;

-- 5. Sin nombre o sin líneas, no.
SELECT CASE WHEN pg_temp.editar(current_setting('f2.f')::UUID, '[]') LIKE 'error:%sin líneas%'
             AND pg_temp.editar(current_setting('f2.f')::UUID,
                   '[{"descripcion":"x","cantidad":1,"precio_unitario":1,"iva_rate":21}]',
                   CURRENT_DATE, '{"nombre":""}') LIKE 'error:%nombre%'
            THEN 'BIEN  5. una factura sin líneas o sin cliente no se guarda'
            ELSE 'MAL   5. se ha guardado sin líneas o sin nombre' END;

-- 6. Un visor no edita.
SELECT CASE WHEN pg_temp.editar(current_setting('f2.f')::UUID,
                  '[{"descripcion":"x","cantidad":1,"precio_unitario":1,"iva_rate":21}]',
                  CURRENT_DATE, '{"nombre":"Visor"}',
                  'f2000000-0000-4000-8000-0000000000f1') LIKE 'error:%'
             AND (SELECT cliente_nombre FROM public.facturas WHERE id = current_setting('f2.f')::UUID) = 'Cliente F2'
            THEN 'BIEN  6. un visor no edita'
            ELSE 'MAL   6. un visor ha editado una factura' END;

-- 7. Anulada (con rectificativa): ni ella ni su rectificativa se editan.
SELECT set_config('f2.rect', (public.anular_factura(current_setting('f2.adm')::UUID,
  current_setting('f2.f')::UUID, 'R1') ->> 'id'), false) \g /dev/null
SELECT CASE WHEN pg_temp.editar(current_setting('f2.f')::UUID,
                  '[{"descripcion":"x","cantidad":1,"precio_unitario":1,"iva_rate":21}]') LIKE 'error:%rectificativa%'
             AND pg_temp.editar(current_setting('f2.rect')::UUID,
                  '[{"descripcion":"x","cantidad":-1,"precio_unitario":1,"iva_rate":21}]') LIKE 'error:%rectificativa%'
            THEN 'BIEN  7. una factura rectificada y su rectificativa no se editan'
            ELSE 'MAL   7. se ha editado una factura rectificada o su rectificativa' END;

-- 8. Ticket: se edita dentro de su límite; canjeado, ya no; la factura del
--    canje no cambia de total.
SELECT set_config('f2.t', (public.emitir_factura(
  _usuario_id   => current_setting('f2.adm')::UUID,
  _tienda_id    => current_setting('f2.tienda')::UUID,
  _receptor     => NULL,
  _lineas       => '[{"descripcion":"Metro","cantidad":1,"unidad":"m","precio_unitario":10,"iva_rate":21}]'::jsonb,
  _simplificada => true) ->> 'id'), false) \g /dev/null
-- (Editar y leer, en sentencias distintas: una misma sentencia no ve lo que
-- cambian las funciones que llama.)
SELECT pg_temp.editar(current_setting('f2.t')::UUID,
  '[{"descripcion":"Metro DTF","cantidad":2,"unidad":"m","precio_unitario":10,"iva_rate":21}]',
  CURRENT_DATE, '{"nombre":""}') AS r8 \gset
SELECT CASE WHEN :'r8' NOT LIKE 'error:%'
             AND total = 24.20 AND estado = 'pagada' AND tipo = 'simplificada'
             AND pg_temp.editar(current_setting('f2.t')::UUID,
                  '[{"descripcion":"Mucho","cantidad":1,"precio_unitario":100000,"iva_rate":21}]',
                  CURRENT_DATE, '{"nombre":""}') LIKE 'error:%ticket%'
            THEN 'BIEN  8a. un ticket se edita, sigue pagado y no pasa de su límite'
            ELSE 'MAL   8a. edición del ticket: ' || :'r8' || ' total ' || total END
  FROM public.facturas WHERE id = current_setting('f2.t')::UUID;

SELECT set_config('f2.canje', (public.emitir_factura(
  _usuario_id     => current_setting('f2.adm')::UUID,
  _tienda_id      => current_setting('f2.tienda')::UUID,
  _receptor       => '{"nombre":"Empresa F2","nif":"B12345678"}'::jsonb,
  _lineas         => '[{"descripcion":"Metro DTF","cantidad":2,"unidad":"m","precio_unitario":10,"iva_rate":21}]'::jsonb,
  _sustituye_a_id => current_setting('f2.t')::UUID) ->> 'id'), false) \g /dev/null
SELECT CASE WHEN pg_temp.editar(current_setting('f2.t')::UUID,
                  '[{"descripcion":"x","cantidad":1,"precio_unitario":1,"iva_rate":21}]',
                  CURRENT_DATE, '{"nombre":""}') LIKE 'error:%canjeó%'
             AND pg_temp.editar(current_setting('f2.canje')::UUID,
                  '[{"descripcion":"Metro DTF","cantidad":3,"unidad":"m","precio_unitario":10,"iva_rate":21}]',
                  CURRENT_DATE, '{"nombre":"Empresa F2","nif":"B12345678"}') LIKE 'error:%ticket%'
             AND pg_temp.editar(current_setting('f2.canje')::UUID,
                  '[{"descripcion":"Metros de DTF","cantidad":2,"unidad":"m","precio_unitario":10,"iva_rate":21}]',
                  CURRENT_DATE, '{"nombre":"Empresa F2 SL","nif":"B12345678"}') NOT LIKE 'error:%'
            THEN 'BIEN  8b. un ticket canjeado no se edita y la factura del canje no cambia de total'
            ELSE 'MAL   8b. canje' END;

-- 9. Pedido con recargo de equivalencia: la factura lo sigue llevando.
INSERT INTO public.pedidos (id, tienda_id, numero, recargo_equivalencia)
VALUES ('f2f2f2f2-0000-4000-8000-000000000001', current_setting('f2.tienda')::UUID, 'F2-RE', true);
SELECT set_config('f2.re', (public.emitir_factura(
  _usuario_id => current_setting('f2.adm')::UUID,
  _tienda_id  => current_setting('f2.tienda')::UUID,
  _receptor   => '{"nombre":"Mercería F2","nif":"12345678Z"}'::jsonb,
  _lineas     => '[{"descripcion":"DTF","cantidad":1,"precio_unitario":10,"iva_rate":21,"recargo_rate":5.2}]'::jsonb,
  _pedido_id  => 'f2f2f2f2-0000-4000-8000-000000000001') ->> 'id'), false) \g /dev/null
SELECT pg_temp.editar(current_setting('f2.re')::UUID,
  '[{"descripcion":"DTF","cantidad":2,"precio_unitario":10,"iva_rate":21}]') AS r9a \gset
SELECT pg_temp.editar(current_setting('f2.re')::UUID,
  '[{"descripcion":"DTF","cantidad":2,"precio_unitario":10,"iva_rate":21,"recargo_rate":5.2}]') AS r9b \gset
SELECT CASE WHEN :'r9a' LIKE 'error:%recargo%' AND :'r9b' NOT LIKE 'error:%'
             AND recargo_total = 1.04 AND total = 25.24
            THEN 'BIEN  9. con recargo de equivalencia, la factura editada lo recalcula y no lo pierde'
            ELSE 'MAL   9. recargo al editar: ' || :'r9a' || ' / ' || :'r9b' || ' / ' || recargo_total END
  FROM public.facturas WHERE id = current_setting('f2.re')::UUID;

-- 10. Textil: se edita igual y un UPDATE directo sigue rechazado.
SELECT set_config('f2.tx', (public.emitir_factura_textil(
  _usuario_id => current_setting('f2.adm')::UUID,
  _receptor   => '{"nombre":"Textil mal","nif":"X"}'::jsonb,
  _lineas     => '[{"descripcion":"Camiseta","cantidad":2,"precio_unitario":10,"iva_rate":21}]'::jsonb
) ->> 'id'), false) \g /dev/null
UPDATE public.textil_facturas SET pdf_path = 'textil/f2-viejo.pdf' WHERE id = current_setting('f2.tx')::UUID;
SELECT pg_temp.editar_textil(current_setting('f2.tx')::UUID,
  '[{"descripcion":"Camiseta blanca","cantidad":5,"precio_unitario":10,"iva_rate":21}]') AS r10 \gset
SELECT CASE WHEN subtotal = 50 AND iva = 10.50 AND total = 60.50
             AND cliente_nombre = 'Textil F2' AND cliente_direccion = 'Calle F2'
             AND (SELECT count(*) FROM public.textil_factura_items i WHERE i.factura_id = t.id) = 1
             AND pdf_path IS NULL AND editada_por IS NOT NULL
             AND (:'r10')::JSONB ->> 'pdf_anterior' = 'textil/f2-viejo.pdf'
            THEN 'BIEN 10a. una factura textil se edita con sus totales recalculados'
            ELSE 'MAL  10a. textil: ' || :'r10' END
  FROM public.textil_facturas t WHERE id = current_setting('f2.tx')::UUID;
DO $$ BEGIN
  UPDATE public.textil_facturas SET total = 1 WHERE id = current_setting('f2.tx')::UUID;
  RAISE WARNING 'MAL  10b. un UPDATE directo ha cambiado una factura textil';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'BIEN 10b. un UPDATE directo de una factura textil se sigue rechazando';
END $$;

-- 11. Conciliada con el banco: el total no se mueve; lo demás sí.
DO $$
DECLARE
  v_mov UUID;
  v_r TEXT;
BEGIN
  INSERT INTO public.banco_movimientos (empresa_id, fecha, concepto, importe, huella)
  VALUES (public.empresa_por_defecto(), CURRENT_DATE, 'Transferencia F2', 60.50, 'f2-huella')
  RETURNING id INTO v_mov;
  INSERT INTO public.banco_conciliaciones (movimiento_id, textil_factura_id, motivo)
  VALUES (v_mov, current_setting('f2.tx')::UUID, 'importe');
  v_r := pg_temp.editar_textil(current_setting('f2.tx')::UUID,
    '[{"descripcion":"Camiseta","cantidad":6,"precio_unitario":10,"iva_rate":21}]');
  IF v_r LIKE 'error:%conciliada%'
     AND pg_temp.editar_textil(current_setting('f2.tx')::UUID,
       '[{"descripcion":"Camiseta blanca talla M","cantidad":5,"precio_unitario":10,"iva_rate":21}]') NOT LIKE 'error:%'
  THEN
    RAISE NOTICE 'BIEN 11. conciliada: se puede corregir el texto, no el total';
  ELSE
    RAISE WARNING 'MAL  11. conciliada: %', v_r;
  END IF;
END $$;

-- 12. La reversión se aplica y la migración se puede volver a aplicar.
SET client_min_messages = warning;
\ir ../reversiones/20261207110000_editar_facturas.sql
RESET client_min_messages;
DO $$ BEGIN
  PERFORM set_config('app.editar_factura', current_setting('f2.re'), true);
  UPDATE public.facturas SET notas = 'x', total = 1 WHERE id = current_setting('f2.re')::UUID;
  RAISE WARNING 'MAL  12a. tras revertir, la marca de edición sigue abriendo la factura';
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'BIEN 12a. tras revertir, nada edita una factura emitida';
END $$;
SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname IN ('factura_editar', 'factura_textil_editar'))
             AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                              WHERE table_schema = 'public' AND column_name = 'editada_en'
                                AND table_name IN ('facturas', 'textil_facturas'))
            THEN 'BIEN 12b. la reversión quita las funciones y las columnas'
            ELSE 'MAL  12b. la reversión ha dejado algo' END;
SET client_min_messages = warning;
\ir ../migrations/20261207110000_editar_facturas.sql
RESET client_min_messages;
SELECT CASE WHEN (SELECT count(*) FROM pg_proc WHERE proname IN ('factura_editar', 'factura_textil_editar')) = 2
            THEN 'BIEN 12c. y se puede volver a aplicar'
            ELSE 'MAL  12c. no se ha vuelto a aplicar' END;

ROLLBACK;
