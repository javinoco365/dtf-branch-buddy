-- ============================================================================
-- El método de envío del pedido: pedidos.metodo_envio
-- ============================================================================
-- Prueba 20261207100000_pedido_metodo_envio.sql. Se aplica dos veces, se
-- revierte y se vuelve a aplicar, todo en una transacción que se deshace.
BEGIN;
SET client_min_messages = warning;
\ir ../migrations/20261207100000_pedido_metodo_envio.sql
\ir ../migrations/20261207100000_pedido_metodo_envio.sql
RESET client_min_messages;

INSERT INTO public.tiendas (nombre, slug) VALUES ('Tienda F1', 'tienda-f1');
INSERT INTO public.pedidos (tienda_id, empresa_id, numero)
  SELECT id, empresa_id, 'F1-1' FROM public.tiendas WHERE slug = 'tienda-f1';

-- 1. Opcional: un pedido sin envío lo deja vacío.
SELECT CASE WHEN (SELECT metodo_envio IS NULL FROM public.pedidos WHERE numero = 'F1-1')
            THEN 'BIEN  1. pedidos.metodo_envio vale NULL si no se dice'
            ELSE 'MAL   1. pedidos.metodo_envio no está vacío por defecto' END;

-- 2. Se guarda tal cual.
UPDATE public.pedidos SET metodo_envio = 'Urgente 14h' WHERE numero = 'F1-1';
SELECT CASE WHEN metodo_envio = 'Urgente 14h'
            THEN 'BIEN  2. el método de envío se guarda'
            ELSE 'MAL   2. metodo_envio = ' || COALESCE(metodo_envio, 'NULL') END
  FROM public.pedidos WHERE numero = 'F1-1';

-- 3. La reversión se aplica y la migración se puede volver a aplicar.
SET client_min_messages = warning;
\ir ../reversiones/20261207100000_pedido_metodo_envio.sql
RESET client_min_messages;
SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM information_schema.columns
                              WHERE table_schema = 'public' AND table_name = 'pedidos'
                                AND column_name = 'metodo_envio')
            THEN 'BIEN  3a. la reversión quita la columna'
            ELSE 'MAL   3a. la reversión no ha quitado la columna' END;
SET client_min_messages = warning;
\ir ../migrations/20261207100000_pedido_metodo_envio.sql
RESET client_min_messages;
SELECT CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns
                          WHERE table_schema = 'public' AND table_name = 'pedidos'
                            AND column_name = 'metodo_envio')
            THEN 'BIEN  3b. y se puede volver a aplicar'
            ELSE 'MAL   3b. no se ha vuelto a aplicar' END;

ROLLBACK;
