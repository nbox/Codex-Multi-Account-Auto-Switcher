[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

Guías: [English](../guides/en.md) · [Русский](../guides/ru.md) · [简体中文](../guides/zh-Hans.md) · [Español](../guides/es.md) · [Deutsch](../guides/de.md) · [Français](../guides/fr.md) · [Português (Brasil)](../guides/pt-BR.md) · [हिन्दी](../guides/hi.md) · [日本語](../guides/ja.md) · [한국어](../guides/ko.md)

<p align="center"><img src="../../apps/desktop/build/icon.png" width="112" alt="Icono de Codex Multi-Account Auto-Switcher" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">Gestor local de cuentas y router de cuotas para OpenAI Codex.</p>

<p align="center">
  <a href="https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="Última versión" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="Solo local" />
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 o posterior" /></a>
</p>

Codex Multi-Account Auto-Switcher es una aplicación de escritorio de código abierto para quienes
usan varias cuentas de ChatGPT con OpenAI Codex. Reúne gestión de cuentas, seguimiento de cuotas
comunicadas por el proveedor, cambio automático según el modelo, failover seguro, estadísticas de tokens, importación
de `auth.json` y limpieza del almacenamiento local de Codex en macOS y Windows.

Por su función, puede describirse como un router de cuentas local al estilo de Sub2API para Codex:
el grupo de cuentas, el enrutamiento según cuotas y el failover se ejecutan en tu equipo, no en un
gateway alojado. Es una aplicación independiente centrada en Codex, no el proyecto Sub2API.

[Última versión](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest) · [Guía de uso](../guides/es.md) · [Instalación en inglés](../installation.md) · [Recuperación en inglés](../uninstall-and-recovery.md)

> Este es un proyecto comunitario independiente. No está afiliado, respaldado ni aprobado por
> OpenAI. Revisa las notas de seguridad y distribución antes de instalarlo.

## Por qué existe

Codex normalmente usa un único inicio de sesión nativo. La aplicación guarda varias cuentas del
usuario en un almacén local cifrado y añade una integración reversible. Puedes mantener el cambio
manual nativo o dejar que el router local elija una cuenta compatible para el trabajo nuevo.
Se prefieren las cuentas de sesión en buen estado; las continuaciones que dependen de un ancla
de respuesta propia de una cuenta requieren su propietario verificado.

## Funciones

- **Cuentas:** OAuth en el navegador, importación explícita de `auth.json` y OAuth de Sub2API,
  almacenamiento cifrado, identidad separada por workspace, reautorización, activar/desactivar,
  actualización y rotación segura de tokens.
- **Cuotas:** ventanas comunicadas por el proveedor, incluidas las de cinco horas y semanales cuando están disponibles, cuenta atrás, plan y tiempo de suscripción,
  créditos de reset, capacidad agregada del pool, salud y ordenación.
- **Dos modos:** cambio automático mediante router loopback administrado o cambio manual nativo con
  cambio seguro de credencial y reinicio de Codex.
- **Enrutamiento:** usar hasta que no esté disponible, mayor saldo verificado, distribución uniforme,
  cuentas compatibles, cuentas Free primero con cuentas de pago como alternativa, pools de pago o
  Free, lista seleccionada, prioridades P1–P5 y comprobación de acceso al modelo.
- **Recuperación:** reintentos limitados por solicitud y cuenta, intervalos base configurables, enfriamiento por cuota,
  comprobación de modelos, afinidad de sesión y bloqueo de replay después de salida o efectos secundarios.
- **Uso:** actividad de todas las cuentas y métricas locales del router para solicitudes, failover,
  cambios de cuenta y tokens input, cached input, output y reasoning.
- **Versiones de Codex:** versiones oficiales actuales y anteriores disponibles en la plataforma,
  versión instalada y enlaces de descarga.
- **Limpieza:** inspección del historial local, protección de chats activos, snapshots de recuperación
  verificados y eliminación de sesiones subagent o archivadas seleccionadas.
- **Diagnóstico:** logs detallados opcionales, exportaciones redactadas, salud del router, menú de
  bandeja, notificaciones locales, inicio automático al iniciar sesión, comprobación manual de actualizaciones y `codex-routerctl`.
- **Enrutamiento HTTP predeterminado:** el modo estándar usa HTTP Responses y comprobaciones de cuota en segundo plano;
  el modo de compatibilidad mantiene HTTP y desactiva las comprobaciones en segundo plano.
- **Idiomas:** English, русский, 简体中文, español, Deutsch, français, português (Brasil), हिन्दी, 日本語 y 한국어.

## Descarga e instalación

Abre la [última versión](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest), descarga el archivo de tu plataforma y verifica
`SHA256SUMS.txt` antes de abrirlo.

| Plataforma          | Archivo                                                             |
| ------------------- | ------------------------------------------------------------------- |
| macOS Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| macOS Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows 11 x64      | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

### Homebrew

El tap público se enlazará desde la página de la versión. Después de añadirlo, instala el Cask:

```sh
brew install --cask codex-multi-account-auto-switcher
```

Para desinstalar la aplicación conservando los datos locales:

```sh
brew uninstall --cask codex-multi-account-auto-switcher
```

Desconecta la integración antes de desinstalar. Añade `--zap` solo si quieres eliminar de forma
permanente el almacén guardado, los ajustes, los registros y los datos de recuperación predeterminados;
conserva las copias que necesites. Consulta la [guía de uso](../guides/es.md) para una eliminación y recuperación seguras.

Homebrew incluye el comando de recuperación `codex-routerctl`. El Cask elimina la cuarentena de la
aplicación instalada, pero no crea una firma de confianza.

### Firma y primer inicio

Las versiones no tienen certificado de editor de confianza ni notarización. macOS usa solo una
firma ad-hoc de integridad; los instaladores de Windows no están firmados. Verifica primero
`SHA256SUMS.txt`; macOS puede mostrar Gatekeeper y Windows SmartScreen. Consulta los pasos completos
en [Instalación en inglés](../installation.md).

## Primeros pasos

1. Inicia **Codex Multi-Account Auto-Switcher**.
2. Abre **Dashboard → Add account** y termina la autorización en el navegador.
3. Añade las cuentas que poseas o importa explícitamente `auth.json`.
4. Actualiza las cuotas y revisa el pool.
5. Abre **Integration** y elige **Automatic switching** o **Native manual**.
6. Inicia Codex y deja Switcher activo en la bandeja.

Para una sola cuenta, usa **Use only this account** en Dashboard. En Native manual,
**Use and restart Codex** cambia la credencial con Codex detenido. El cambio de modo es reversible
y conserva los demás ajustes de Codex. Termina o pausa las tareas importantes antes de reiniciar:
si Codex forma parte de ChatGPT, el reinicio puede cerrar toda la aplicación ChatGPT. Consulta la
[guía de uso](../guides/es.md) para reservas de la cuenta de interfaz, conflictos de tokens y recuperación.

## Cómo funciona el cambio automático

- **Usar hasta que no esté disponible** mantiene una cuenta sana hasta que el proveedor confirma un error de cuota o rate limit.
- **Mayor saldo verificado** elige la cuenta compatible con mayor capacidad verificada; entre ventanas distintas usa el porcentaje conocido más bajo.
- **Repartir uniformemente** rota las sesiones nuevas entre cuentas elegibles.
- **Compatible accounts**, **Free accounts first, paid fallback**, **Paid accounts only**, **Free
  accounts only** y **Selected accounts** definen el pool; los planes desconocidos no se adivinan.
- Las cuentas se separan por workspace o entitlement además del correo. Así, una suscripción Plus
  personal y una cuenta Team o educativa con el mismo correo pueden tener cuotas y prioridades independientes.
- Cada cuenta tiene una prioridad de enrutamiento de **P1** a **P5**. El enrutamiento automático usa
  primero el nivel de prioridad utilizable más alto y después aplica la estrategia elegida dentro
  de ese nivel. Una cuenta de alta prioridad no disponible no bloquea los niveles inferiores.
- El modelo elegido nunca cambia en silencio. Con la comprobación activa, la cuenta debe anunciar acceso al modelo exacto.
- Se prefiere la cuenta que aceptó la sesión mientras sea elegible; de lo contrario, las solicitudes
  sin ancla siguen las reglas actuales. Las continuaciones que dependen de `previous_response_id`
  requieren un propietario verificado; solo una recuperación segura demostrada con la entrada
  completa puede quitar un ancla obsoleta.

Los modelos se descubren en el catálogo activo de Codex de cada cuenta. Si no está disponible,
el selector usa la caché local de Codex y, después, una lista de emergencia incluida que contiene
GPT-6.1 Sol. Estas entradas no prueban acceso de la cuenta ni sustituyen el modelo configurado.
El respaldo de GPT-6.1 Sol utiliza metadatos del cliente de Codex CLI 0.159.2, no los límites de
contexto de la API pública.

La recuperación tiene límites: 100 intentos por solicitud, 5 por cuenta, 8 horas y un intervalo
base de 5 segundos por defecto; se puede configurar hasta 5.000 intentos, 10 consecutivos por cuenta, una ventana de recuperación más corta y
un intervalo base de 1–15 segundos. Algunas vías de reintento varían ligeramente la espera.
Un `Retry-After` acotado del proveedor puede alargar una espera, pero no superar el plazo total.
Se reintentan errores de red, timeout, 5xx y capacity. Las credenciales confirmadas como inválidas,
la cuota agotada y los modelos no compatibles excluyen la cuenta. En las vías compatibles, un 401
puede provocar una sola renovación y un reintento seguro con un token nuevo, únicamente si
Switcher controla su rotación. Switcher no renueva así los tokens nativos gestionados por Codex.
Tras mostrar salida o un evento de herramienta no se repite la solicitud en otra cuenta.
La recuperación prolongada requiere la conexión original: cancelar, desconectar o reiniciar la termina.
No reanuda turnos terminados. Consulta los [ajustes de recuperación en inglés](../getting-started.md#priorities-ownership-and-recovery).

## Cuotas y uso

Dashboard muestra la cuota nativa y, en Automatic mode, una fila **Pool** independiente. Los
porcentajes se suman por cuenta: `200%` significa dos cuotas completas entre las cuentas elegidas.
Si falta la ventana de cinco horas se muestra como desconocida, no como cero.

Usage mantiene separadas dos fuentes:

- **All accounts:** actividad de cuenta comunicada por Codex para todas las cuentas guardadas. Está
  disponible en ambos modos y puede incluir Native manual, pero puede llegar tarde y sin categorías.
- **Local router history:** datos exactos de solicitudes, failover, cambios de cuenta, modelos,
  días y tokens input, cached input, output y reasoning observados por Automatic switching. No
  guarda prompts ni respuestas; Native manual solo pausa esta colección detallada.

## Limpieza y recuperación

**Storage** mide chats activos, sesiones subagent, historial archivado, copias de integración y
snapshots. Protege chats raíz activos y registros desconocidos. La limpieza seleccionada puede
crear primero un snapshot verificado; restaurar o borrar siguen siendo acciones explícitas. Si
la interfaz no inicia, empieza por las comprobaciones de solo lectura `codex-routerctl status` y
`codex-routerctl doctor`. Ejecuta `codex-routerctl disconnect` solo si quieres desconectar la
integración, después de cerrar por completo ChatGPT/Codex y todos los procesos de Codex CLI,
desde un terminal independiente fuera de ChatGPT/Codex. Consulta
[Desinstalación y recuperación en inglés](../uninstall-and-recovery.md).

## Recuperación

Antes de desinstalar, abre **Integration → Disconnect / restore native** y espera **Not connected**.
Si la ventana no inicia, `codex-routerctl` ofrece `status`, `doctor`, `disconnect` y operaciones para
comprobar, previsualizar, restaurar y revertir el historial. Homebrew lo expone directamente; la
instalación directa de macOS lo incluye dentro del bundle.

## Privacidad y seguridad

- Las credenciales se cifran con el almacenamiento seguro del sistema y solo se usan en el proceso principal.
- Router y callback OAuth escuchan únicamente en loopback y usan una capability local.
- IPC del renderer, logs y diagnósticos no incluyen tokens, prompts ni respuestas; el logging detallado es opcional y temporal.
- No hay analítica, telemetry, SDK publicitario, base de datos en la nube ni subida automática de crashes.
- El failover no cruza el límite de una salida visible o un efecto secundario.

Lee [PRIVACY.md en inglés](../../PRIVACY.md) y [SECURITY.md en inglés](../../SECURITY.md) antes de usar cuentas reales.

## Plataformas compatibles

- macOS 26 Tahoe: Apple Silicon e Intel
- Windows 11: x64
- Una versión actual de Codex compatible con el sistema operativo

Linux y Windows arm64 no forman parte de la versión 1. La compatibilidad de cada build aparece en sus release notes.

## Documentación

- [Guía de uso: cuentas, cuotas, privacidad y recuperación segura](../guides/es.md)
- [Instalación y checksum — en inglés](../installation.md)
- [Primeros pasos — en inglés](../getting-started.md)
- [Actualizaciones manuales — en inglés](../updates.md)
- [Limpieza del almacenamiento — en inglés](../storage-cleanup.md)
- [Desinstalación y recuperación — en inglés](../uninstall-and-recovery.md)
- [Diagnóstico de desarrollo — en inglés](../development-diagnostics.md)
- [Contribuir — en inglés](../../CONTRIBUTING.md)
- [Changelog — en inglés](../../CHANGELOG.md)

## Desarrollo

Requisitos: Git y Node.js `22.20.0` con Corepack incluido. En macOS o Linux:

```sh
nvm install
nvm use
npm run bootstrap
npm run dev
```

Comprobaciones:

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

Consulta [Contributing en inglés](../../CONTRIBUTING.md) para empaquetado, pruebas básicas, diagnósticos y versiones.

## Licencia y ausencia de afiliación

Este proyecto se distribuye bajo la [GNU GPL v3 o posterior](../../LICENSE). Codex, ChatGPT y OpenAI son marcas de
sus respectivos propietarios. El proyecto no está afiliado, respaldado ni aprobado por OpenAI.
