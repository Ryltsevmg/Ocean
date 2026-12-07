<p align="center">
  <img src="docs/assets/readme/logo.svg" width="96" alt="Logotipo de Ocean">
</p>

# Ocean

<!-- USER_LANGUAGES_START -->
[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md) | [日本語](README.ja.md) | Español | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português](README.pt.md) | [한국어](README.ko.md)
<!-- USER_LANGUAGES_END -->

Espacio de trabajo de escritorio para agentes de IA.

[![Release](https://img.shields.io/github/v/release/Ryltsevmg/Ocean)](https://github.com/Ryltsevmg/Ocean/releases/latest) [![License: MIT](https://img.shields.io/github/license/Ryltsevmg/Ocean)](LICENSE) ![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue)

[Sitio web](https://oceanharness.com/es/) · [Descargar](https://github.com/Ryltsevmg/Ocean/releases/latest) · [Plugins](https://oceanharness.com/es/plugins/) · [Guía del usuario](docs/user/index.es.md) · [English](README.md)

![Ventana principal de Ocean](docs/assets/readme/hero.png)

Marcador de posición: la imagen de arriba no es una captura del producto. En este repositorio todavía no hay una captura de la ventana principal.

Ocean ejecuta un agente de IA en tu ordenador. Le das una tarea y unos archivos, y sigues lo que lee, planifica y hace en un solo chat. Tú aportas el modelo: una cuenta o una clave de API del proveedor que elijas. Lo demás llega con los plugins.

Ocean es una developer preview. Lee el [aviso de seguridad](SAFETY.md) antes de ejecutarlo.

<a id="what-ocean-does"></a>

## Qué hace Ocean

- Describe el resultado que quieres, adjunta archivos o enlaces y vuelve más tarde a las sesiones guardadas.
- Añade un proveedor en Configuración → Modelos. El acceso a los modelos y su precio dependen del proveedor que elijas.
- Instala plugins desde el catálogo. El índice publicado incluye 76 plugins, entre ellos Super Agent y Browser control. [Páginas de plugins](https://oceanharness.com/es/plugins/).
- Tú eliges a qué sitios y aplicaciones puede llegar Ocean. Los inicios de sesión y los demás pasos manuales siguen siendo tuyos.

<a id="install"></a>

## Instalación

| Sistema | Archivo en la [última versión](https://github.com/Ryltsevmg/Ocean/releases/latest) | Firmado |
|---|---|---|
| macOS, Apple silicon | `ocean-<version>-mac-arm64.dmg` | Developer ID, notarizado |
| Windows x64 | `ocean-<version>-win-x64-unsigned.exe` | No. Windows SmartScreen muestra una advertencia |
| Linux x64 y arm64 | `ocean-linux-x86_64.AppImage`, `ocean-linux-arm64.AppImage`, `ocean-<version>-linux-x64.tar.gz`, `ocean-<version>-linux-arm64.tar.gz` | No |

Todavía no hay una compilación para Mac con Intel. Compara la descarga con `SHA256SUMS` de la misma versión. Esa versión también incluye `ocean-<version>-store-x64.appx` para enviarlo a Microsoft Store. Ese paquete no está firmado en local y no es un instalador para este equipo.

<a id="first-run"></a>

## Primera ejecución

1. Instala la aplicación y ábrela.
2. Abre Configuración → Modelos y añade tu proveedor.
3. Crea una sesión y describe tu primera tarea.

Paso a paso: [inicio rápido](https://oceanharness.com/es/start/).

<a id="ocean-pass"></a>

## Ocean Pass

Ocean Pass es un servicio de pago aparte, del autor de Ocean. Ofrece una clave de API compatible con OpenAI, con pago en rublos y documentos de cierre para autónomos y empresas en Rusia.

Ocean funciona con él como con cualquier proveedor compatible con OpenAI. En Configuración → Modelos, elige Añadir proveedor de modelos y luego API de modelos personalizada, e introduce la URL base `https://oceanpass.ru/v1` y tu clave. Ocean Pass no está integrado en Ocean, y Ocean también funciona con cualquier otro proveedor. [oceanpass.ru](https://oceanpass.ru/?utm_source=github&utm_medium=readme&utm_campaign=ocean-readme)

Marcador de posición: en este repositorio todavía no hay una captura de Configuración → Modelos en ese formulario.

<a id="where-ocean-comes-from"></a>

## De dónde viene Ocean

Ocean es una derivación mantenida de forma independiente de [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), desarrollado originalmente por DeepSeek. Las modificaciones no implican el respaldo del proyecto original. Los avisos de copyright y las licencias de las dependencias están en [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<a id="documentation"></a>

## Documentación

- [Guía del usuario](docs/user/index.es.md)
- [Arquitectura](docs/architecture.md)
- [Contribuir](CONTRIBUTING.md)
- [Seguridad](SAFETY.md)
- [Guía de marca](docs/brand-guidelines.md)

El flujo de verificación de [GitHub Actions](.github/workflows/) se ejecuta en las pull requests y los envíos a main. Las versiones se etiquetan como `ocean-v<version>`. El empaquetado es un paso manual que depende de la configuración de la máquina de empaquetado: los paquetes de macOS se firman con un Developer ID y se notarizan, los AppImage de Linux los genera el flujo [ocean-release-linux](.github/workflows/ocean-release-linux.yml) y el procedimiento de cada plataforma lo mantiene la [guía de empaquetado de Desktop](apps/desktop/packaging/README.md). Los paquetes solo llegan al canal de actualizaciones mediante una carga explícita, por lo que una compilación local nunca es un canal de actualizaciones.

<a id="feedback"></a>

## Comentarios

Comunica los errores reproducibles mediante las [incidencias de Ocean](https://github.com/Ryltsevmg/Ocean/issues), según tu acceso al repositorio, o contacta con el [soporte de Ocean](mailto:support@oceanharness.com); el [bot de soporte de Telegram](https://t.me/oceanchatsupportbot) sigue disponible como canal adicional. Nunca publiques tokens, registros privados de sesiones ni datos personales en una incidencia pública.

<a id="license-and-acknowledgements"></a>

## Licencia y reconocimientos

[MIT](LICENSE). Los orígenes del código, los avisos de copyright conservados y las condiciones de las dependencias se documentan en los [avisos de terceros](THIRD_PARTY_NOTICES.md).
