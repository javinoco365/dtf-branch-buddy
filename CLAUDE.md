# CRM DTF — DTI S.L.

CRM/ERP multi-tienda para DTI S.L. (RONOCA DESARROLLOS S.L.). Impresión DTF por metros,
venta B2B. Una sola sociedad, un CIF, varias tiendas WooCommerce.

Stack: TanStack Start v1 · React 19 · Tailwind v4 · shadcn/ui · Supabase (Postgres, Auth,
Storage, Vault). Server functions con `createServerFn`. **No hay Edge Functions y no se van
a añadir.**

## Reglas duras

1. **Nunca apliques migraciones contra producción.** Escribe el `.sql` en
   `supabase/migrations/`, explica qué hace, y para. Javier lo revisa y lo aplica él.
2. **Nada destructivo sin autorización expresa.** `DROP TABLE`, `DELETE FROM` y `TRUNCATE`
   sobre datos reales se preguntan antes, cada vez. Una fila en producción es un dato real
   aunque su contenido sea de ejemplo.
3. **Trabaja en rama.** Una rama por tarea, commits pequeños con mensaje claro. Nada directo
   a `main`.
4. **Una tarea cada vez.** No aproveches para arreglar de paso otra cosa que veas. Anótala y
   sigue.
5. **`src/routeTree.gen.ts` se regenera solo. No se edita nunca.**
6. **No inventes datos.** Si una pantalla no tiene datos, muestra estado vacío. Nunca datos de
   ejemplo, nunca marcadores con números.
7. **Antes de crear algo nuevo, busca si ya existe.** Hay 46 componentes en
   `src/components/ui/`, helpers de formato en `src/lib/format.ts` y lógica pura en
   `src/dominio/`.
8. **Al terminar: `npm run verify`** (lint + tipos + pruebas + compilación). Si algo falla,
   arréglalo antes de decir que está hecho.

## Reglas de datos

- Toda tabla nueva lleva `empresa_id`. Hoy hay una sola empresa; el modelo debe soportar
  varias sin migración.
- Toda tabla nueva nace con RLS. El _event trigger_ `rls_auto_enable()` lo fuerza, pero
  además define políticas explícitas y por operación. **`FOR ALL` es lo que permite borrar
  una factura emitida: no lo uses en tablas de negocio.**
- Los pedidos tienen tres estados independientes: `estado_pago`, `estado_produccion` y
  `estado_envio`. Nunca un campo `estado` único.
- Los importes y costes se congelan en la línea (`coste_unit_snapshot`). Nunca se recalculan
  leyendo el maestro.
- Clientes son globales por `(empresa_id, email)`, no por tienda.
- Claves de sincronización externa: `UNIQUE (tienda_id, woo_order_id)` y equivalentes. Todo
  _upsert_ que venga de fuera tiene que ser idempotente.
- Fechas en base de datos: `timestamptz`, siempre.

## Reglas fiscales (críticas)

**Decisión de Javier (9-10-2026):** por ahora el CRM no es el sistema de facturación ante
Hacienda; las facturas que se declaran las hace la gestoría. Los documentos llevan la fecha del
pedido (20261021100000). Si el CRM pasa a declarar, hay que integrar Verifactu y revisar esa
fecha y el borrado de la última.
**Decisión de Javier (21-10-2026):** los documentos del CRM son internos y **no se envían al
cliente**; la factura que recibe el cliente la emite la gestoría. Por eso se quitó «Enviar por
correo» de Facturas: no vuelvas a añadir un envío de facturas o tickets al cliente.

DTI S.L. está sujeta a Verifactu desde el **1 de enero de 2027**. No son negociables:

- **Una factura emitida no se edita ni se borra. Nunca.** Ni con `UPDATE`, ni desde la
  aplicación, ni «solo para corregir una errata». Solo rectificativa o anulación, ambas como
  registros nuevos.
  **Única excepción** (decisión de Javier, 7-10-2026): la **última** factura o ticket de cada
  serie y ejercicio se puede borrar del todo, y su número lo reutiliza la siguiente. Solo por
  `factura_borrar_ultima()`, que comprueba que es la última y que no la rectifica, sustituye
  ni concilia nada. Así la numeración sigue sin huecos. Ninguna otra se borra.
  A partir del 1 de enero de 2027 (Verifactu) hay que revisar esta excepción: una factura
  enviada a la AEAT no se puede borrar.
  **Segunda excepción** (decisión de Javier, 7-12-2026): como los documentos del CRM son el
  resumen para la gestoría y no las facturas que se declaran, una factura o ticket emitido
  se puede **editar** (cliente, líneas, fecha del mismo ejercicio, método de pago y notas),
  solo por `factura_editar()` / `factura_textil_editar()`, que nunca cambian número, serie ni
  tipo, rechazan anuladas, rectificativas, rectificadas y tickets canjeados, y fijan
  `app.editar_factura` para que los triggers de inmutabilidad dejen pasar ese cambio y ningún
  otro. El PDF se rehace en el acto. Si el CRM pasa a declarar (Verifactu), esta excepción
  desaparece.
- **La numeración es correlativa por serie y sin huecos.** Se asigna dentro de una transacción
  con bloqueo (`SELECT ... FOR UPDATE`). Nunca en el cliente, nunca en paralelo.
- La factura congela _snapshots_ de emisor, receptor y líneas en JSON.
- **La huella, el encadenamiento y el envío a la AEAT los hace un proveedor certificado por
  API.** No implementes SHA-256 encadenado ni SOAP contra la AEAT: eso convierte a DTI en
  productor de SIF, con responsabilidad legal propia. Si un cambio te lleva por ahí, para y
  avisa.

## Usuarios y niveles

Cada usuario tiene **un** nivel en `user_roles` (desde 20261031200000-200300):

- **admin**: todo, incluida la gestión de usuarios. `info@ronocadesarrollos.com` es admin.
- **editor**: ve todo, crea y modifica; **no borra** ni gestiona usuarios.
- **visor**: ve todo; no crea, no cambia, no borra.

**Ver todo** (20261031400000): con un nivel activo, cualquiera de los tres, se ven todas las
tiendas y todas las empresas, la auditoría, los perfiles y niveles de los demás y los PDF
textil. La regla vive en un solo sitio, `rol_ve_empresa()` (hoy: nivel activo ⇒ todas); cuando
haya varias empresas con usuarios distintos, se añade la relación usuario-empresa y se cambia
solo esa función. `tienda_usuarios` ya no limita lo que ve quien tiene nivel; solo cuenta para
quien aún no tiene fila en `user_roles` (alta a medias), que ve sus tiendas y no escribe.
**Nadie salvo el admin ve** las credenciales de WooCommerce (`tienda_credenciales`, solo por
servidor y enmascaradas), el SMTP (`smtp_config` ni `smtp_estado()`), la clave del
transportista (`tienda_seguimiento_config.api_key_ref`, sin SELECT de columna para
`authenticated`), los intentos de acceso ni las filas de auditoría de esas tablas
(20261031400100), ni Ajustes > Usuarios (la lista sale de Supabase Auth con la clave de
servicio: último acceso, invitaciones). Una lectura nueva no se cierra a admin salvo que sea un
secreto; una pantalla nueva se ve con cualquier nivel y oculta o desactiva lo que escribe
(`usePermisos()`, `<SiPuede>`, `<CamposSegunNivel>` para un formulario entero de solo lectura).

Sin fila en `user_roles`, o con `activo = false`, no se escribe nada (se deniega por defecto).
Con `activo = false` tampoco se lee: `has_role()`, `rol_puede_ver()`, `mis_tiendas()`,
`mis_empresas()`, `is_tienda_member()` y `es_miembro_empresa()` no cuentan a los desactivados
(20261031300200, 20261031400000).
En el servidor, comprobar admin con `exigirAdmin`/`esAdminActivo` y pertenencia con
`exigirMiembroTienda`/`esMiembroTienda` (`src/lib/acceso.ts`), nunca leyendo `user_roles` o
`tienda_usuarios` a mano.
Los usuarios no se borran: se desactivan (`activo = false` y ban en Supabase Auth) para conservar
su rastro en la auditoría. Siempre queda al menos un admin activo (lo impone un trigger).

El permiso lo impone **la base**, por los tres caminos:

- **Navegador (RLS)**: las políticas INSERT/UPDATE/DELETE de las tablas de negocio llevan
  `AND (SELECT public.rol_puede_escribir(auth.uid()))` (o `rol_puede_borrar` en el DELETE de
  entidades). Las de SELECT no dependen del nivel. Toda política de escritura nueva lleva la suya.
- **Funciones SECURITY DEFINER**: la primera línea de las que escriben es
  `PERFORM public.rol_exigir_quien(_usuario_id, 'escribir' | 'borrar' | 'admin');`. Una función
  nueva que escriba la lleva; si reescribes una existente, consérvala.
- **Servidor con `supabaseAdmin`/`adminComoUsuario`**: el trigger `rol_guardia` (por sentencia,
  en cada tabla de negocio) comprueba el nivel del autor. Una tabla de negocio nueva lo lleva:
  `'escribir'` (entidades), `'linea'` (líneas que se reescriben al editar su documento: el
  editor las borra) o `'admin'`.

Además, las server functions que escriben usan `exigeEscribir`, `exigeBorrar` o `exigeAdmin`
(`src/lib/permisos-middleware.ts`) en lugar de `requireSupabaseAuth`, y la interfaz oculta botones
con `usePermisos()` / `<SiPuede>`. Eso es comodidad: la seguridad es la de la base. Las reglas
puras están en `src/dominio/permisos.ts`; la gestión, en Ajustes > Usuarios
(`src/lib/usuarios.functions.ts`, `usuario_fijar_nivel()`).

## Auditoría

Cada cambio queda registrado con su autor: el registro dice quién hizo qué.

- La tabla `auditoria` es _append-only_, escrita por trigger y encadenada por hash. No se
  escribe desde la aplicación y no se modifica jamás.
- **Toda server function que use `supabaseAdmin` debe fijar `app.usuario_id` antes de
  escribir**, o el cambio queda sin autor. El objetivo es hacerlo en un solo sitio, no en
  diecisiete: un middleware global en `src/start.ts`, que es donde se registran los de todas
  las server functions. Ese middleware **todavía no existe**. Hasta que exista, el autor se
  pone en cada escritura de una de estas dos maneras, que `auditoria_autor()` lee igual que
  `app.usuario_id`: escribir con `adminComoUsuario(context.userId)`
  (`src/integrations/supabase/client.server.ts`) en vez de con `supabaseAdmin`, que manda el
  autor en la cabecera `x-usuario-id`; o llamar a una función SQL que recibe `_usuario_id` y
  fija ella `app.usuario_id` dentro de su transacción, como `emitir_factura()`.
- Datos sensibles (`consumer_key`, `consumer_secret`, tokens) van enmascarados en el log. Si
  añades un campo sensible nuevo, añádelo a `auditoria_enmascarar()`.

## Seguridad

- `supabaseAdmin` (service role) **solo en servidor** y solo tras verificar rol o pertenencia.
  Nunca en un fichero que pueda acabar en el bundle del cliente: impórtalo dinámicamente
  dentro del handler, nunca en el nivel superior de un `*.functions.ts`.
- Credenciales de terceros en Vault. Nunca en tablas en claro, nunca en el frontend, nunca en
  logs.
- Webhooks entrantes: verificar firma siempre, responder en menos de 2 s, procesar en segundo
  plano.
- Nada de secretos en el código ni en commits. `.env` está ignorado por git; usa
  `.env.example` como plantilla. Si encuentras un secreto versionado, avisa; no lo muevas de
  sitio tú.

## Estilo

- **Todo en español**: interfaz, nombres de tablas y columnas, mensajes de error, comentarios.
- Columnas en `snake_case`, componentes en `PascalCase`.
- Server functions en `src/lib/*.functions.ts`, validación con `zod` en la primera línea.
- **Lógica de negocio pura en `src/dominio/`**, sin importar nada de `routes/` ni de
  integraciones. Debe poder testearse sin base de datos. Si calculas un IVA, un total, un
  redondeo o un margen fuera de `src/dominio/`, lo estás haciendo mal.
- Formateo de números, fechas y euros: usa siempre `src/lib/format.ts`.

## Comandos

```sh
npm install          # fichero de bloqueo: package-lock.json, registro público
npm run dev          # desarrollo
npm run verify       # lint + tipos + pruebas + compilación  ← antes de dar nada por hecho
npm run test         # pruebas de dominio y de arquitectura (src/arquitectura/)
```

Para reproducir en local el servidor de producción (la compilación por defecto apunta a
Cloudflare y no arranca con node):

```sh
NITRO_PRESET=node-server npx vite build
PORT=3111 node .output/server/index.mjs
```

Un `__exportAll is not a function` al arrancar sale de importar el mismo módulo de forma
normal y con `await import()`. Lo frena `src/arquitectura/importaciones-mixtas.test.ts`.

El repositorio arrastra un `bun.lock` generado dentro del sandbox de Lovable que fija 62
paquetes al registro privado `lovable-core-prod`. Ese registro no resuelve fuera de Lovable,
así que **no uses bun**: `bun install` falla con 403. El fichero de bloqueo vivo es
`package-lock.json`.

## Estado de estas reglas (21-10-2026)

Las reglas de arriba son el objetivo, no una descripción del repositorio. Esta tabla dice
cómo está cada una. Lo que no pone «Hecho» **no existe todavía**, o solo a medias, y no debes
dar por hecho que puedes usarlo:

| Regla                                       | Estado                                                                                                                                                                                                                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `empresa_id` en las tablas                  | Hecho en las tablas raíz (33, `NOT NULL` y con FK a `empresas`). Las de línea y las de tienda lo heredan del padre                                                                                                                                                                            |
| Tabla `auditoria`, `auditoria_enmascarar()` | Hecho. Las cinco tablas que faltaban, desde 20261023110000. Sin trigger: `profiles`, `empresa_global`, `auth_intentos_fallidos_login` y `woo_sincronizacion` (el cursor de la sincronización: a propósito)                                                                                    |
| Autor de cada cambio (`app.usuario_id`)     | Hecho, sin middleware en `src/start.ts`: `adminComoUsuario()` o funciones SQL que reciben `_usuario_id`                                                                                                                                                                                       |
| `rls_auto_enable()`                         | Hecho (20260902120200)                                                                                                                                                                                                                                                                        |
| Sin `FOR ALL` en tablas de negocio          | Hecho: los doce últimos pasan a políticas por operación, con el mismo acceso, en 20261023100000                                                                                                                                                                                               |
| Tres estados de pedido                      | A medias: columnas y trigger que las sincroniza con el enum viejo; la app aún usa el `estado` único                                                                                                                                                                                           |
| `coste_unit_snapshot`                       | Hecho: lo congela un trigger al insertar en `pedido_items`                                                                                                                                                                                                                                    |
| Credenciales en Vault                       | Hecho para guardar y leer. Quedan columnas en claro con lectura de respaldo: rotar y retirar                                                                                                                                                                                                  |
| Clientes globales                           | A medias: faltan `UNIQUE (empresa_id, email)`, la fusión y `cliente_tiendas` en la sincronización                                                                                                                                                                                             |
| Numeración de factura con bloqueo           | Hecho: la asigna `emitir_factura()`, con bloqueo sobre `series_facturacion`                                                                                                                                                                                                                   |
| Niveles admin / editor / visor              | Hecho en la base (20261031200000-200300: políticas de escritura, guardia, funciones; 300200: un desactivado no ve ni escribe; 300300: marcar una compra como borrada es de admin) y en Ajustes > Usuarios. Aplicado en producción (21-10-2026)                                                |
| Lectura por empresa y seguridad de octubre  | Hecho en la base (20261031100100 `mis_tiendas()`/`mis_empresas()`, 20261031300000-300100; 300400: escritura de banco y stock y lectura de conciliaciones por empresa), aplicado en producción (21-10-2026). Toda función que recree una de los niveles conserva `rol_exigir_quien()`          |
| Editor y visor lo ven todo                  | Hecho en la base (20261031400000, `rol_puede_ver()`/`rol_ve_empresa()`; 400100: SMTP, clave del transportista y PDF de compras fuera de su alcance; prueba D2) y en la interfaz (pantallas abiertas a todos los niveles, escritura oculta o desactivada). Aplicado en producción (21-10-2026) |
| Compras registradas sin fecha               | Hecho: 20261031400200 deja completar una sola vez la fecha que falta (aplicado el 21-10-2026, con las 8 facturas corregidas) y `aFecha()` entiende el mes en letra                                                                                                                            |

Sí existen ya: `src/dominio/` con la lógica pura y sus pruebas, la integración continua (dos
trabajos: `npm run verify`, y las migraciones y pruebas SQL de
`supabase/pruebas/probar-migraciones.sh` sobre PostgreSQL 16, que falla si sale alguna línea
MAL), y el formateo en verde.

El orden de trabajo para cerrar esa tabla está en la hoja de ruta del proyecto. **No
empieces por las pantallas**: el alcance por empresa cambia las consultas, así que hacerlo al
revés obliga a tocarlas dos veces.

## Cómo entregas una tarea

1. Qué has cambiado y por qué, en tres líneas.
2. Ficheros tocados.
3. Si hay migración: el SQL, qué hace, y si es reversible.
4. Qué hay que probar a mano para verificar que funciona.
5. Qué te has encontrado por el camino que convenga arreglar (sin arreglarlo).

Todo cambio que se note en la aplicación añade su entrada al principio de `NOVEDADES`
(`src/dominio/novedades.ts`), en el mismo PR: qué cambia para quien lo usa, corto y sin
palabras técnicas. La prueba de `novedades.test.ts` lo comprueba.

## Nota sobre Lovable

Este proyecto nació en Lovable y su historial de `main` son commits del editor. **A partir de
la fase 1 del plan de cimientos, Lovable está congelado**: el desarrollo va por rama y pull
request. Si vuelves a abrir el editor de Lovable y escribe en `main`, deshará trabajo de
refactor y generará conflictos.
