# Guía de uso de Codex Switcher

Guías: [English](en.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

README del proyecto: [English](../../README.md) · [Русский](../../README.ru.md) · [简体中文](../../README.zh-Hans.md) · [Español](../../README.es.md) · [Deutsch](../../README.de.md) · [Français](../../README.fr.md) · [Português (Brasil)](../../README.pt-BR.md) · [हिन्दी](../../README.hi.md) · [日本語](../../README.ja.md) · [한국어](../../README.ko.md)

Codex Multi-Account Auto-Switcher es un gestor local de cuentas y un router que tiene en cuenta las
cuotas de Codex. Usa cuentas que te pertenezcan, cambia entre ellas explícitamente o dirige el
trabajo nuevo a un grupo de cuentas compatibles. Es independiente de OpenAI: no elude las cuotas,
no concede acceso a modelos y no ejecuta modelos sin conexión.

## Instalar y verificar la descarga

Instala primero una aplicación ChatGPT/Codex compatible y la CLI de Codex. Descarga Switcher desde
la página de versiones enlazada en el [README del proyecto](../../README.es.md#descarga-e-instalación),
junto con `SHA256SUMS.txt`. La versión 1 está destinada a macOS 26 Tahoe y Windows 11 x64; consulta
las notas de compatibilidad de cada versión.

| Equipo                | Descarga                                                            |
| --------------------- | ------------------------------------------------------------------- |
| Mac con Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| Mac con Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows x64           | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

Calcula el SHA-256 del archivo descargado y compáralo con su entrada en `SHA256SUMS.txt`.
Sustituye `<version>` y, en Mac, la arquitectura según corresponda:

```sh
shasum -a 256 "codex-multi-account-auto-switcher-<version>-macos-arm64.dmg"
```

```powershell
Get-FileHash ".\codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe" -Algorithm SHA256
```

Las aplicaciones de macOS tienen una firma de integridad ad hoc, no una firma de editor de confianza
ni notarización. Los instaladores de Windows no están firmados. Tras verificar la descarga, copia
la aplicación Mac en `/Applications` o ejecuta el instalador de Windows. Si el sistema la bloquea,
sigue los pasos específicos de Gatekeeper o SmartScreen de la
[referencia de instalación en inglés](../installation.md); no desactives globalmente la protección.

Para Homebrew, añade el tap indicado en la página de la versión y ejecuta:

```sh
brew install --cask codex-multi-account-auto-switcher
```

El Cask elimina la cuarentena únicamente de la aplicación instalada; no crea una firma de confianza.

En Windows, tanto el cambio manual nativo como el inicio de sesión de la cuenta de interfaz del
modo automático requieren este ajuste en `%USERPROFILE%\.codex\config.toml`:

```toml
cli_auth_credentials_store = "file"
```

Conserva los demás ajustes y evita asignaciones duplicadas. Guarda y reinicia ChatGPT/Codex cuando
no haya ninguna tarea importante en ejecución. Las credenciales de un almacén de claves no
compatible no se sustituyen en silencio.

## Añadir cuentas y elegir un modo

Abre **Dashboard → Add account**, autoriza el acceso en el navegador del sistema y vuelve a
Switcher. OAuth en el navegador guarda las credenciales de sesión en un almacén local cifrado;
Switcher no es un gestor de contraseñas ni de códigos de doble factor. **Importar archivo de credenciales** añade
explícitamente un archivo de credenciales existente. Mantén ese archivo privado. Usa **Test**,
**Refresh quota** o **Re-authenticate** cuando lo necesites. Las cuentas con el mismo correo pueden
mantenerse separadas si tienen distintos espacios de trabajo o derechos de acceso. Elige
**Settings → Language** para cambiar el idioma de la interfaz, o **System default** para usar el del sistema.

En **Integration**, elige:

- **Native manual:** selecciona una cuenta y pulsa **Use and restart Codex**. Switcher cambia su
  credencial nativa con Codex detenido y conserva un valor cifrado para revertir el cambio.
- **Automatic switching:** revisa la confirmación, el aviso sobre la visibilidad de chats y los ajustes
  del grupo; después confirma **Enable automatic switching and restart Codex**. Seleccionar una
  pestaña no cambia nada por sí solo. Espera a **Connected and healthy** y mantén Switcher en
  ejecución; cerrar su ventana lo deja en la bandeja del sistema.

Un reinicio puede cerrar toda la aplicación de escritorio ChatGPT si Codex se ejecuta dentro de
ella. Termina o pausa las tareas importantes antes de cambiar de cuenta, limpiar, restaurar o
reiniciar. Si la detección es ambigua, sigue las instrucciones de reinicio manual que aparecen;
no supongas que se ha cerrado otra aplicación. Al pasar de Native manual al modo automático, se
conserva automáticamente la visibilidad de los chats existentes cuando es necesario; la confirmación
muestra un aviso, no una casilla para desactivarla. La pantalla independiente de conexión inicial
puede mostrar una opción de visibilidad de chats. Si aparece, mantenla activada salvo que entiendas
su advertencia. Los ajustes del historial cambian los metadatos del proveedor, no el contenido de
los chats, con una copia de recuperación verificada.

En modo manual nativo, un inicio de sesión directo en Codex que entre en conflicto ofrece
**Use Codex sign-in**, para aceptar esa sesión sin reiniciar, o
**Restore saved sign-in and restart Codex**. Si cambia cualquiera de las sesiones, actualiza el
estado antes de decidir de nuevo. Los cambios inesperados de credenciales en modo automático se
bloquean, no se adoptan en silencio. Consulta el motivo y el progreso mostrados cuando una
actualización de tokens o una recuperación bloqueen temporalmente los controles.
**Import from Codex** añade explícitamente un inicio de sesión nativo que Switcher no gestionaba.

## Entender el enrutamiento automático

**Usar hasta que no esté disponible** reutiliza una cuenta en buen estado; **Mayor saldo verificado** elige
la mayor capacidad verificada; **Repartir uniformemente** reparte el trabajo nuevo. Puedes elegir cuentas
compatibles, solo de pago, solo gratuitas, gratuitas primero con las de pago como alternativa, o
cuentas seleccionadas explícitamente. Los planes desconocidos no se adivinan. Mantén activado
**Require confirmed model access**: la cuenta elegida debe declarar acceso a ese modelo exacto;
una entrada en el catálogo de respaldo no demuestra ese acceso. Switcher nunca cambia de modelo en silencio.

Las prioridades P1–P5 seleccionan el nivel utilizable más alto antes de aplicar la estrategia.
**Use only this account** es un bloqueo deliberado: si la cuenta fijada no está disponible, no se
cambia a otra en silencio. Vuelve a la selección automática para quitarlo. Se prefiere la cuenta
que aceptó la sesión mientras siga siendo elegible; las solicitudes sin ancla siguen, en caso
contrario, las reglas de enrutamiento actuales. Una continuación que depende de
`previous_response_id` necesita su cuenta propietaria verificada y se rechaza por seguridad si
la propiedad es desconocida o no coincide. Switcher solo puede quitar un ancla obsoleta cuando la
entrada completa permite una recuperación segura mediante una nueva solicitud con esa entrada.

El modo automático también necesita una **cuenta de interfaz** nativa real para funciones que
dependen de la cuenta, como el dictado. Su perfil no tiene por qué coincidir con la cuenta usada
por el router. La selección favorece una reserva verificada, después una cuenta de pago dentro
de un nivel de reserva comparable y una prioridad de usuario más baja. Para trabajo nuevo sin
propietario, esa cuenta se utiliza después de las demás cuentas elegibles; las cuentas fijadas y
la propiedad existente siguen teniendo precedencia. Si hay varias cuentas en el grupo, una cuota
restante actualizada del 10% o menos bloquea esta última alternativa para preservar la capacidad
de la interfaz. Una sola cuenta puede usarse normalmente, pero agotarla puede activar el bloqueo
nativo de Codex al 0%. La política de reserva no garantiza acceso al audio ni trabajo sin
interrupciones, y Switcher no reemplaza el inicio de sesión nativo sobre la marcha.

La recuperación tiene límites: por defecto, 100 intentos por solicitud, 5 por cuenta, una ventana
de 10 minutos y un intervalo base de cinco segundos. Los ajustes pueden cambiar esos límites.
Algunas vías de reintento varían ligeramente la espera; un `Retry-After` acotado del proveedor puede
alargarla, pero no superar el plazo total. Las credenciales confirmadas como inválidas excluyen
la cuenta. En las vías compatibles, un 401 puede provocar una sola renovación y un reintento seguro
con un token nuevo, únicamente si Switcher controla su rotación. Switcher no renueva así los tokens
nativos gestionados por Codex. Las solicitudes seguras que aún no han producido salida pueden
recuperarse de fallos temporales o utilizar otra cuenta elegible. Si ya
hay salida visible, una herramienta puede haber tenido efectos secundarios o hay dudas sobre la
propiedad o la recuperación, se rechaza la repetición en otra cuenta. Inicia un chat nuevo en lugar
de forzar la continuación en otra cuenta. Consulta la [referencia de enrutamiento en inglés](../getting-started.md).

Para fallos prolongados, elige explícitamente **8h** y suficientes intentos (por ejemplo **3.000**
con **10s**); los ajustes permiten hasta **5.000**. Las esperas del proveedor y los periodos de
enfriamiento pueden alargar el intervalo. Solo se aplica a la solicitud con su conexión original:
cancelar, desconectar o reiniciar termina la recuperación, sin reanudar turnos terminados.

## Consultar cuotas y créditos de restablecimiento

Con las comprobaciones de cuota activadas, volver a Switcher desde cualquier pantalla revisa
las cuentas habilitadas operativas. Se reutilizan las comprobaciones de los últimos 60 segundos
y se respetan las esperas tras errores. Un indicador compacto señala datos antiguos o revisiones
en cola/en curso. Al situar el cursor o el foco del teclado sobre la cuota se muestran la hora
de los datos, el estado y la próxima comprobación de fondo más temprana. No garantiza su
finalización ni cuota recuperada. El foco no elimina estados que requieren atención.

Las ventanas de cuota proceden del proveedor; no todos los planes tienen la misma ventana de
cinco horas, semanal o de otro tipo. El enrutamiento usa el porcentaje restante conocido más
restrictivo. Las etiquetas de plan y el acceso a modelos son pruebas independientes, no promesas
deducidas del nombre de una suscripción.

Actualiza las observaciones obsoletas antes de fiarte de ellas. Los valores ausentes son
desconocidos, no cero. Los porcentajes de **Pool** en modo automático son equivalentes de cuenta
sumados: 200% representa dos cuotas completas de cuenta repartidas entre el grupo seleccionado,
no 200% en una sola cuenta. Los periodos de espera y los restablecimientos de cuota pueden retirar
temporalmente una cuenta; una disponibilidad actualizada y confirmada permite que vuelva a ser elegible.

La opción **Mostrar límites del grupo dentro de ChatGPT**, en los ajustes, está activada por defecto.
En modo automático añade una fila con los límites agregados del grupo mediante un puerto DevTools
de loopback independiente, sin autenticación adicional. Loopback no autentica al usuario del sistema:
otros procesos locales pueden conectarse a ese puerto, que ofrece acceso de depuración más amplio,
no solo a la fila. Desactiva la opción para quitar la fila y detener sus actualizaciones. Un puerto
ya abierto solo se cierra al reiniciar ChatGPT sin los parámetros de depuración: termina o pausa
las tareas importantes y después reinicia ChatGPT de forma segura desde Switcher con la opción
desactivada. Esto puede cerrar toda la aplicación ChatGPT. La opción no cambia el enrutamiento,
el audio/dictado nativo ni la visualización de cuotas dentro de Switcher.

Los créditos de restablecimiento son distintos de las cuentas atrás habituales de las ventanas.
Abre los detalles del control de restablecimiento para ver fechas y horas de caducidad; varios
créditos tienen un indicador de cantidad y una lista de vencimientos. Un vencimiento en las
próximas 24 horas lleva un pequeño indicador de fuego. Si no hay información de caducidad, se
muestra explícitamente como desconocida. Consultar los detalles no consume créditos.
**Use reset credit** pide confirmación y consume un crédito limitado emitido por el proveedor;
Switcher no lo gasta automáticamente.

## Consultar Usage y el almacenamiento

**Usage** separa dos fuentes:

- **All accounts:** actividad de las cuentas comunicada por el proveedor, disponible en ambos
  modos. Puede llegar con retraso o estar parcialmente indisponible; los datos ausentes no se sustituyen por cero.
- **Local router history:** solicitudes automáticas conservadas, cambios a cuentas alternativas,
  cambios de cuenta, desglose por modelo y día, y tokens de entrada, entrada en caché, salida y
  razonamiento. El modo manual nativo pausa solo esta recogida detallada; el historial automático
  anterior sigue visible.

El presupuesto del historial local es de 100 MiB por defecto; cámbialo en
**Settings → Usage history storage**. La retención elimina primero los grupos completados más
antiguos. **Clear statistics** elimina registros locales de enrutamiento y tokens, no actividad del
proveedor, cuentas, credenciales, cuotas, chats ni copias de recuperación.

En **Storage**, analiza antes de borrar. Los chats principales activos y los registros no
reconocidos están protegidos. Prueba primero la limpieza con chats archivados o subagentes
prescindibles; borrar un padre archivado también borra sus descendientes. Mantén activado
**Create a recovery snapshot**, revisa la previsualización exacta y confirma
**Clean and restart Codex**.

Una copia en el mismo disco puede seguir ocupando espacio hasta que la borres.
**Delete without a snapshot** pide otra confirmación y Switcher no puede deshacerlo. Restaurar
una copia de limpieza verificada reinicia Codex y se niega a sobrescribir un archivo de chat
distinto. Revertir el historial es otra operación: una restauración exacta del historial de
integración puede reemplazar chats añadidos después de su copia de seguridad. No elijas entre
estas vías de recuperación a ciegas. Los archivos activos de recuperación de la integración
siguen protegidos; las copias de limpieza externas sobreviven a la desinstalación. Consulta
[limpieza del almacenamiento en inglés](../storage-cleanup.md) y la
[referencia de recuperación en inglés](../uninstall-and-recovery.md).

## Actualizar, desconectar o desinstalar

**Settings → Updates → Check** comprueba las versiones; Switcher nunca descarga ni instala
actualizaciones automáticamente. Termina las tareas que usan el router, cierra Switcher, verifica
el nuevo archivo y reemplaza la aplicación o ejecuta su instalador. Con Homebrew, ejecuta
`brew update` y después `brew upgrade --cask codex-multi-account-auto-switcher`. Las actualizaciones
normales conservan los datos locales. Vuelve a una versión anterior solo si sus notas confirman
la compatibilidad de la base de datos; no borres datos para eludir una advertencia de esquema más
nuevo. Consulta [actualizaciones manuales en inglés](../updates.md).

Antes de desinstalar, elige **Integration → Disconnect / restore native** o
**Restore native configuration and chats** cuando aparezca, y espera a **Not connected**. Este
proceso protegido restaura la configuración nativa de referencia y la vinculación; las credenciales
actualizadas no tienen por qué coincidir byte a byte con los tokens antiguos. Volver al modo
automático puede instalar después otra cuenta de interfaz. Si la interfaz no arranca, consulta
la referencia de recuperación y empieza por `codex-routerctl status` y `codex-routerctl doctor`,
que son de solo lectura. Cierra por completo Codex y su CLI antes de ejecutar comandos que cambien datos.

Una desinstalación normal conserva los datos de la aplicación. `--zap` de Homebrew o borrar por
separado el directorio de datos elimina permanentemente el almacén guardado, los ajustes, los
registros, el historial y las copias predeterminadas. Desconecta primero y conserva las copias
que necesites; no borres las bases de datos ni los archivos de sesión de Codex para reparar una conexión.

## Privacidad y soporte seguro

Enrutar localmente no significa ejecutar modelos sin conexión: las solicitudes siguen llegando
al proveedor. OAuth y la actualización de tokens usan `auth.openai.com`; las solicitudes y las
comprobaciones de cuota usan `chatgpt.com`; las comprobaciones manuales de versiones contactan
con el repositorio GitHub configurado. Las comprobaciones de versión e historial de versiones
de Codex leen metadatos de `persistent.oaistatic.com`. Cuando lo solicitas, los enlaces de
descarga del proveedor, incluido Microsoft Store, se abren en el navegador predeterminado;
son independientes de la fuente de actualizaciones del propio Switcher. El router y el callback
OAuth escuchan únicamente en loopback. No hay analítica, endpoint de telemetría, base de datos
en la nube ni subida automática de informes de fallos.

El almacén local y la credencial nativa para revertir cambios se cifran mediante el sistema
operativo. El historial de Usage no guarda prompts ni respuestas, pero el router procesa los
cuerpos completos de las solicitudes. Los cuerpos grandes pueden ocupar archivos temporales
privados del sistema con prompts o adjuntos; se intenta limpiarlos al completar, cancelar o
fallar la solicitud, pero un cierre inesperado o un fallo del sistema de archivos puede dejarlos
atrás. Las copias de recuperación contienen los archivos de conversación seleccionados. Los
registros y las exportaciones ocultan secretos; revisa cualquier paquete de diagnóstico antes
de compartirlo. Mantén privadas las copias de seguridad y no borres el elemento de Keychain que
protege el almacén para resolver una solicitud de acceso.

Consulta [Privacidad en inglés](../../PRIVACY.md) y [Seguridad en inglés](../../SECURITY.md).
Comunica las vulnerabilidades por el canal privado de seguridad del repositorio; nunca publiques
tokens, chats privados ni diagnósticos sin depurar en una incidencia pública. Si ese canal no está
disponible, usa la alternativa de contacto segura indicada en Seguridad. Este proyecto comunitario
no está afiliado a OpenAI ni cuenta con su aprobación o respaldo.
