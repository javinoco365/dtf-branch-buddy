-- ============================================================================
-- El método de envío del pedido: «Envío 24h», «Urgente 14h»…
-- ============================================================================
-- WooCommerce manda en cada pedido el título del método de envío que eligió el
-- cliente (`shipping_lines[].method_title`). Hasta ahora solo se guardaba el
-- importe del envío; desde aquí, también el nombre, tal como estaba el día del
-- pedido: si después se cambia el título en la tienda, los pedidos antiguos
-- conservan el suyo.
--
-- Vacío (NULL) en los pedidos sin envío (recogida, manuales) y en los antiguos
-- hasta que se recuperan desde Ajustes de la tienda.
--
-- Reversible: supabase/reversiones/20261207100000_pedido_metodo_envio.sql.

ALTER TABLE public.pedidos
  ADD COLUMN IF NOT EXISTS metodo_envio TEXT;

COMMENT ON COLUMN public.pedidos.metodo_envio IS
  'Título del método de envío del pedido en WooCommerce (shipping_lines[].method_title), '
  'congelado el día del pedido. NULL si no lleva envío o aún no se ha recuperado.';

NOTIFY pgrst, 'reload schema';
