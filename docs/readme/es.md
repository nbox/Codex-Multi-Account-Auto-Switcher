[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

# Codex Multi-Account Auto-Switcher

Usa tus cuentas de ChatGPT juntas en Codex para macOS y Windows. Switcher muestra los límites de cada cuenta, elige una compatible para las tareas nuevas y reintenta las solicitudes tras un fallo temporal. Sigues trabajando en la aplicación Codex de siempre.

**[Descargar Switcher](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest)**

![Panel de Switcher con cuentas de ejemplo y sus límites](../assets/screenshots/dashboard.png)

## Qué puedes hacer con Switcher

- **Cambia de cuenta automáticamente o a mano.** Asigna prioridades, elige una cuenta para Codex o fíjala solo para los chats nuevos.
- **Consulta los límites.** Mira cuánto queda y cuándo se renueva cada cuota. Si OpenAI te concede un reinicio de cuota, úsalo desde el menú de la cuenta.
- **Añade cuentas.** Inicia sesión en el navegador o importa un archivo `auth.json`.
- **Libera espacio.** Borra sesiones de subagentes que ya terminaron y caché antigua del catálogo de complementos. No se borran los chats principales sin archivar.
- **Encuentra descargas oficiales de Codex.** Consulta la versión instalada y abre las descargas disponibles para tu equipo.
- **Encuentra cuentas rápidamente.** Pulsa **Ctrl+F** en Windows/Linux o **Cmd+F** en macOS para buscar en la página actual; Enter/Shift+Enter recorre las coincidencias y Esc cierra la búsqueda.

## Descarga e instalación

En la página de la versión, elige el DMG para Apple Silicon o Intel (**macOS 26**) o el EXE para **Windows 11 x64**. En Mac, arrastra Switcher a **Aplicaciones**. En Windows, ejecuta el EXE. [Cómo verificar la descarga y abrirla si el sistema avisa](../installation.md) (en inglés).

### Homebrew (macOS)

Si ya tienes [Homebrew](https://brew.sh/), ejecuta este comando en Terminal y abre Switcher desde **Aplicaciones**:

```bash
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

## Primeros pasos

1. Instala [Codex](https://openai.com/codex/) e inicia sesión.
2. En Switcher, abre **Panel → Añadir cuenta** e inicia sesión en el navegador. Repite el paso para las demás cuentas.
3. Abre **Integración con Codex**, confirma el cambio y pulsa **Conectar Codex**. Si Windows pide guardar el inicio de sesión en un archivo local, confírmalo y pulsa **Configurar y conectar**. Pausa tus tareas antes de reiniciar Codex.
4. Envía un mensaje desde Codex. Deja Switcher abierto mientras usas el modo automático. [Guía en español](../guides/es.md).

## Deja las tareas largas en marcha

Si el modelo está saturado, OpenAI devuelve un error como HTTP 502/503/504 o se interrumpe la conexión con OpenAI, Switcher reintenta la solicitud antes de que Codex empiece a responder o usar herramientas. Si se agota una cuota, puede cambiar a otra cuenta compatible o esperar a que se confirme la renovación, si las comprobaciones de cuota están activadas.

Para dejar una tarea por la noche, abre **Panel → Configurar selección → Fiabilidad** y configura **8 horas**, **3000 intentos por solicitud** y **10 segundos de espera**. Deja Codex y Switcher abiertos y evita que el equipo entre en reposo.

<details>
<summary>Capturas: selección de cuenta y ajustes</summary>

![Ajustes de selección automática y reintentos](../assets/screenshots/automatic-routing.png)

![Ajustes de idioma, actualizaciones y compatibilidad](../assets/screenshots/settings.png)

</details>

## Si Codex no responde

Abre Switcher y prueba a enviar el mensaje otra vez. Si sigue sin funcionar, desconecta la integración, elige una cuenta y reinicia Codex. [Pasos de recuperación según tu instalación](../uninstall-and-recovery.md) (en inglés).

<details>
<summary>Privacidad y seguridad</summary>

Switcher cifra los datos de acceso que guarda y no recoge telemetría. El archivo `auth.json` de Codex se almacena aparte, sin cifrar. No lo compartas.

[Privacy (EN)](../PRIVACY.md) · [Security (EN)](../../.github/SECURITY.md)

</details>

[GPL-3.0-or-later](../../LICENSE). Proyecto independiente, sin afiliación con OpenAI.
