# Garmin Tracker

Control personal de los datos de Garmin Connect:

- **Esta semana**: pasos de lunes a domingo frente al objetivo (70.000 por defecto), lo que falta al día, el ritmo y la racha de días cumpliendo el objetivo diario; calorías caminando, distancia, minutos de intensidad y pisos de la semana.
- **Hoy / ayer**: pasos, calorías caminando (y las de los entrenos y las del día), distancia, pisos, minutos de intensidad, FC en reposo, sueño, estrés, Body Battery y SpO₂, y los pasos por hora.
- **Histórico** de 7 a 90 días de cualquiera de esas métricas, con media, total, mejor día y vista en tabla. La vista queda en la dirección (`#metrica=hr&dias=90`).

**Calorías caminando**: Garmin no las da aparte (sus "activas" lo mezclan todo, también los entrenos). El sincronizador las estima con tus pasos del día menos los de entrenos que no son caminar (cinta, fuerza…), tu altura (zancada = altura × 0,415 en hombres, 0,413 en mujeres) y tu peso, sacados del perfil de Garmin, con la fórmula del ACSM para caminar en llano: 0,0005 kcal por kg y metro, solo lo que se gasta por encima del reposo. La edad no cambia este gasto (solo el de reposo).

```
PC (sync/)  ──  lee Garmin con tu IP de casa  ──  sube los pasos firmados  ──▶  web (web/)  ◀──  tú, con tu mail y contraseña
```

- `web/`: la web. React + Vite, Functions de `/api` en TypeScript y datos en Netlify Blobs.
- `sync/`: el sincronizador del PC (Python). Entra en Garmin y sube los pasos cada 15 minutos.

Garmin no tiene API pública para particulares y su login está detrás de la protección antibots de Cloudflare, que suele bloquear servidores como los de Netlify. Por eso Garmin solo se consulta desde el PC. Pega: los datos se actualizan mientras el PC esté encendido.

## Configuración: el `.env`

Un único archivo, `.env`, en la carpeta del proyecto (junto a `web/` y `sync/`):

```
mail=tu-email-de-garmin@ejemplo.com
password=tu-contraseña-de-garmin
web_password=la-contraseña-para-entrar-en-la-web
```

- `mail` y `password`: el sincronizador entra en Garmin con ellos desde el PC. La contraseña de Garmin no sale del PC: ni la web ni Netlify la tienen.
- `mail` y `web_password`: el login de la web. Usa una contraseña distinta de la de Garmin.
- Las claves internas (la firma de cada subida y la de la sesión) se calculan a partir de `mail` y `web_password`, en el PC y en la web, así que no hay nada más que configurar. Si cambias `web_password`, se cierran todas las sesiones de la web.
- Si la contraseña tiene `#` o espacios al principio o al final, ponla entre comillas: `password="mi#clave"`.
- Opcional: `weekly_goal=80000` cambia el objetivo semanal de pasos (70.000 si no está).

El `.env` no se sube al repositorio (está en `.gitignore`).

## Probarlo en el PC

Desde la carpeta del proyecto, dos terminales:

```
npm run dev                  la web y su API en http://localhost:8888 (déjala abierta)
```

```
npm run sync                 entra en Garmin con el .env y sube los datos (la primera vez, 90 días)
```

Abre http://localhost:8888 y entra con el `mail` y la `web_password` del `.env`. En local los datos se guardan en `web/.local-data/` (solo se leen a través de la API, con el login).

Si tienes la verificación en dos pasos de Garmin, la primera sincronización te pedirá el código. Después la sesión de Garmin queda guardada (cifrada) y no lo vuelve a pedir.

**Actualizar desde Garmin**: en la web local, el botón ejecuta el sincronizador del PC y recarga (unos segundos). Trae lo que tu reloj ya haya subido a Garmin Connect: si faltan los pasos de hoy, abre antes la app Garmin Connect en el móvil para que el reloj sincronice. En la web publicada en Netlify el botón solo recarga, porque Garmin no deja entrar desde sus servidores: los datos llegan desde el PC.

## Ponerlo en Netlify

1. Sube el proyecto a un repositorio y crea el sitio en Netlify desde él. `netlify.toml` ya indica la carpeta `web/`, el build y las Functions.
2. En *Site configuration > Environment variables*, añade `mail` y `web_password` (los mismos del `.env`), marcados como secretos. La contraseña de Garmin **no** se pone en Netlify.
3. Despliega.
4. En el `.env` del PC, añade la dirección del sitio para que el sincronizador suba allí:
   ```
   web=https://tu-sitio.netlify.app
   ```
5. Que se sincronice solo cada 15 minutos (Programador de tareas de Windows):
   ```
   sync\sync.bat install-task
   ```

## Comandos del sincronizador

```
sync\sync.bat run              lee Garmin y sube los datos (entra en Garmin solo cuando hace falta)
sync\sync.bat connect          entra en Garmin ahora: úsalo si Garmin pide el código de verificación
sync\sync.bat status           qué .env usa, a qué web sube y la última ejecución
sync\sync.bat disconnect       borra la sesión de Garmin guardada
sync\sync.bat install-task     ejecuta run cada 15 minutos
sync\sync.bat uninstall-task   quita esa tarea
```

El detalle de cada ejecución queda en `sync/data/sync.log`.

## Seguridad

| Dónde | Qué |
|---|---|
| Contraseña de Garmin | Solo en el `.env` del PC; solo la usa el sincronizador para entrar en Garmin. No llega a la web ni a Netlify |
| Login de la web | `mail` y `web_password`, en el `.env` y en variables secretas de Netlify. No hay registro: nadie puede crearse una cuenta |
| Login | 5 fallos desde una IP la bloquean 15 min; 30 fallos en una hora bloquean el login 15 min. Las IP se guardan como hash |
| Sesión | Cookie firmada `__Host-`, `HttpOnly`, `Secure`, `SameSite=Strict`; caduca a los 30 min sin uso y a las 8 h; "Salir" o cambiar la contraseña cierra todas las sesiones |
| CSRF | Las peticiones que cambian algo exigen el mismo `Origin` y la cabecera `X-Requested-With` |
| Subida del PC | Firma HMAC-SHA256 con una clave derivada (scrypt) de `web_password`; se rechaza un reloj desfasado más de 5 min y cualquier petición repetida; los datos se validan campo a campo |
| Garmin | Los tokens de Garmin no salen del PC y se guardan cifrados (Fernet), con la clave en el Administrador de credenciales de Windows |
| Navegador | CSP sin código externo, HSTS, sin iframes, `noindex`, sin caché de la API |

Ojo: las contraseñas quedan en texto plano en el `.env` del PC (y `web_password` también en Netlify). Quien acceda a tu PC tiene tu cuenta de Garmin; quien acceda a tu Netlify solo puede entrar en la web.

## Desarrollo

```
cd web && npm test                                    tests de la web
cd sync && .venv\Scripts\python -m pytest             tests del sincronizador (pip install pytest)
```

Los tests usan un Garmin falso, un `.env` temporal y un llavero en memoria: no tocan tu cuenta ni tus credenciales.

En Windows, si `npm test` dice `Vitest failed to find the runner`, abre la terminal en `C:\…` (con la C mayúscula): vitest se confunde con `c:\…`.
