-- ============================================================================
-- REVERSIÓN de 20261207100000_pedido_metodo_envio.sql
-- ============================================================================
-- Quita pedidos.metodo_envio. Se pierde el nombre del método de envío de cada
-- pedido (el importe del envío no cambia). Pídelo antes: es un DROP COLUMN.
-- ============================================================================

ALTER TABLE public.pedidos DROP COLUMN IF EXISTS metodo_envio;

NOTIFY pgrst, 'reload schema';
