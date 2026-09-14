[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh-Hans.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português (Brasil)](README.pt-BR.md) · [हिन्दी](README.hi.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

<p align="center"><img src="apps/desktop/build/icon.png" width="112" alt="Icono de Codex Multi-Account Auto-Switcher" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">Gestor local de cuentas y router de cuotas para OpenAI Codex.</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="Última versión" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="Solo local" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 o posterior" /></a>
</p>

Codex Multi-Account Auto-Switcher es una aplicación de escritorio de código abierto para quienes
usan varias cuentas de ChatGPT con OpenAI Codex. Reúne gestión de cuentas, cuotas de cinco horas y
semanales, cambio automático según el modelo, failover seguro, estadísticas de tokens, importación
de `auth.json` y limpieza del almacenamiento local de Codex en macOS y Windows.

Por su función, puede describirse como un router de cuentas local al estilo de Sub2API para Codex:
el grupo de cuentas, el enrutamiento según cuotas y el failover se ejecutan en tu equipo, no en un
gateway alojado. Es una aplicación independiente centrada en Codex, no el proyecto Sub2API.

[Última versión](../../releases/latest) · [Instalación](docs/installation.md) · [Primeros pasos](docs/getting-started.md) · [Recuperación](docs/uninstall-and-recovery.md)

> Este es un proyecto comunitario independiente. No está afiliado, respaldado ni aprobado por
> OpenAI. Revisa las notas de seguridad y distribución antes de instalarlo.

## Capturas de pantalla

El README reserva dos espacios para capturas de la versión final. Cuando termine la revisión visual,
sustituye las descripciones por imágenes de `docs/assets/screenshots/`.

| Dashboard                                                                        | Cambio automático                                                                             |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Nombres, planes, cuotas de cinco horas y semanales, resets y acciones de cuenta. | Pool de cuentas, compatibilidad de modelos, reintentos, estado del router y cuenta utilizada. |

## Por qué existe

Codex normalmente usa un único inicio de sesión nativo. La aplicación guarda varias cuentas del
usuario en un almacén local cifrado y añade una integración reversible. Puedes mantener el cambio
manual nativo o dejar que el router local elija una cuenta compatible para cada sesión nueva,
manteniendo las continuaciones en la cuenta que las aceptó.

## Funciones

- **Cuentas:** OAuth en el navegador, importación explícita de `auth.json` y OAuth de Sub2API,
  almacenamiento cifrado, identidad separada por workspace, reautorización, activar/desactivar,
  actualización y rotación segura de tokens.
- **Cuotas:** ventanas de cinco horas y semanales, cuenta atrás, plan y tiempo de suscripción,
  créditos de reset, capacidad agregada del pool, salud y ordenación.
- **Dos modos:** cambio automático mediante router loopback administrado o cambio manual nativo con
  cambio seguro de credencial y reinicio de Codex.
- **Enrutamiento:** usar hasta que no esté disponible, mayor saldo verificado, distribución uniforme,
  cuentas compatibles, cuentas Free primero con cuentas de pago como alternativa, pools de pago o
  Free, lista seleccionada, prioridades P1–P5 y comprobación de acceso al modelo.
- **Recuperación:** reintentos limitados por solicitud y cuenta, intervalos fijos, enfriamiento por cuota,
  comprobación de modelos, afinidad de sesión y bloqueo de replay después de salida o efectos secundarios.
- **Uso:** actividad de todas las cuentas y métricas locales del router para solicitudes, failover,
  cambios de cuenta y tokens input, cached input, output y reasoning.
- **Versiones de Codex:** versiones oficiales actuales y anteriores disponibles en la plataforma,
  versión instalada y enlaces de descarga.
- **Limpieza:** inspección del historial local, protección de chats activos, snapshots de recuperación
  verificados y eliminación de sesiones subagent o archivadas seleccionadas.
- **Diagnóstico:** logs detallados opcionales, exportaciones redactadas, salud del router, menú de
  bandeja, notificaciones locales, inicio de sesión, comprobación manual de actualizaciones y `codex-routerctl`.
- **Modo de compatibilidad:** fallback HTTP-only para builds de Codex con problemas en WebSocket Responses o comprobaciones de cuota en segundo plano.
- **Idiomas:** English, русский, 简体中文, español, Deutsch, français, português (Brasil), हिन्दी, 日本語 y 한국어.

## Descarga e instalación

Abre la [última versión](../../releases/latest), descarga el archivo de tu plataforma y verifica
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

Para desinstalar la aplicación y los datos de Homebrew:

```sh
brew uninstall --cask --zap codex-multi-account-auto-switcher
```

Homebrew incluye el comando de recuperación `codex-routerctl`. El Cask elimina la cuarentena de la
aplicación instalada, pero no crea una firma de confianza.

### Firma y primer inicio

Las versiones no tienen certificado de editor de confianza ni notarización. macOS usa solo una
firma ad-hoc de integridad. Verifica primero `SHA256SUMS.txt`; macOS puede mostrar Gatekeeper y
Windows SmartScreen. Consulta los pasos completos en [Instalación](docs/installation.md).

## Primeros pasos

1. Inicia **Codex Multi-Account Auto-Switcher**.
2. Abre **Dashboard → Add account** y termina la autorización en el navegador.
3. Añade las cuentas que poseas o importa explícitamente `auth.json`.
4. Actualiza las cuotas y revisa el pool.
5. Abre **Integration** y elige **Automatic switching** o **Native manual**.
6. Inicia Codex y deja Switcher activo en la bandeja.

Para una sola cuenta, usa **Use only this account** en Dashboard. En Native manual,
**Use and restart Codex** cambia la credencial con Codex detenido. El cambio de modo es reversible
y conserva los demás ajustes de Codex.

## Cómo funciona el cambio automático

- **Use until unavailable** mantiene una cuenta sana hasta que el proveedor confirma un error de cuota o rate limit.
- **Highest verified balance** elige la cuenta compatible con mayor capacidad verificada; entre ventanas distintas usa el porcentaje conocido más bajo.
- **Distribute evenly** rota las sesiones nuevas entre cuentas elegibles.
- **Compatible accounts**, **Free accounts first, paid fallback**, **Paid accounts only**, **Free
  accounts only** y **Selected accounts** definen el pool; los planes desconocidos no se adivinan.
- Las cuentas se separan por workspace o entitlement además del correo. Así, una suscripción Plus
  personal y una cuenta Team o educativa con el mismo correo pueden tener cuotas y prioridades independientes.
- Cada cuenta tiene una prioridad de enrutamiento de **P1** a **P5**. El enrutamiento automático usa
  primero el nivel de prioridad utilizable más alto y después aplica la estrategia elegida dentro
  de ese nivel. Una cuenta de alta prioridad no disponible no bloquea los niveles inferiores.
- El modelo elegido nunca cambia en silencio. Con la comprobación activa, la cuenta debe anunciar acceso al modelo exacto.
- La sesión queda vinculada a su cuenta; una continuation con anchor propio de la cuenta no se mueve.

La recuperación tiene límites: 100 intentos por solicitud, 5 por cuenta, 10 minutos y un intervalo
fijo de 5 segundos por defecto; se puede configurar hasta 200 intentos, 10 por cuenta, 30 minutos y
un intervalo de 1–15 segundos. Un `Retry-After` acotado del proveedor puede alargar una espera.
Se reintentan errores de red, timeout, 5xx y capacity. Las credenciales inválidas, la cuota agotada
confirmada y los modelos no compatibles excluyen la cuenta de inmediato. Tras mostrar salida o un
evento de herramienta no se repite la solicitud en otra cuenta.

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
snapshots. Protege chats raíz activos y registros desconocidos. Antes de limpiar puede crear un
snapshot verificado; si la interfaz no inicia, usa `codex-routerctl doctor` y
`codex-routerctl disconnect`. Consulta [Desinstalación y recuperación](docs/uninstall-and-recovery.md).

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

Lee [PRIVACY.md](PRIVACY.md) y [SECURITY.md](SECURITY.md) antes de usar cuentas reales.

## Plataformas compatibles

- macOS 26 Tahoe: Apple Silicon e Intel
- Windows 11: x64
- Una versión actual de Codex compatible con el sistema operativo

Linux y Windows arm64 no forman parte de la versión 1. La compatibilidad de cada build aparece en sus release notes.

## Documentación

- [Instalación y checksum](docs/installation.md)
- [Primeros pasos](docs/getting-started.md)
- [Actualizaciones manuales](docs/updates.md)
- [Limpieza del almacenamiento](docs/storage-cleanup.md)
- [Desinstalación y recuperación](docs/uninstall-and-recovery.md)
- [Diagnóstico de desarrollo](docs/development-diagnostics.md)
- [Contribuir](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## Desarrollo

Requisitos: Git y Node.js `22.20.0` con Corepack:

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

Consulta [Contributing](CONTRIBUTING.md) para packaging, smoke tests, diagnósticos y releases.

## Licencia y ausencia de afiliación

Este proyecto se distribuye bajo la [GNU GPL v3 o posterior](LICENSE). Codex, ChatGPT y OpenAI son marcas de
sus respectivos propietarios. El proyecto no está afiliado, respaldado ni aprobado por OpenAI.
