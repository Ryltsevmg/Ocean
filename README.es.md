# Ocean

<!-- USER_LANGUAGES_START -->
[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md) | [日本語](README.ja.md) | Español | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português](README.pt.md) | [한국어](README.ko.md)
<!-- USER_LANGUAGES_END -->

Ocean es un espacio de trabajo de escritorio para agentes de IA, conversaciones y herramientas. Su entorno de ejecución basado en plugins conecta proveedores de modelos, herramientas de desarrollo y controles opcionales del navegador o del ordenador.

<a id="developer-preview"></a>

## Versión preliminar para desarrolladores

Ocean está en desarrollo activo. Las API y las funciones pueden cambiar. Lee el [aviso de seguridad](SAFETY.md) antes de ejecutarlo; una compilación local correcta no equivale a una auditoría de seguridad ni a una versión pública firmada.

<a id="get-started"></a>

## Primeros pasos

Usa este repositorio: [Ryltsevmg/Ocean](https://github.com/Ryltsevmg/Ocean). El acceso puede estar restringido mientras se prepara la versión pública. No uses un instalador del proyecto original ni un paquete npm sin verificar para instalar Ocean.

Para preparar el repositorio y consultar los comandos para ejecutar Web y Desktop en local, sigue la [guía de desarrollo](docs/development.md). Los requisitos y las definiciones de los comandos se mantienen en [package.json](package.json). Conserva una copia de seguridad de tus perfiles antes de probar una nueva compilación.

<a id="documentation"></a>

## Documentación

- [Guía del usuario](docs/user/index.es.md)
- [Arquitectura](docs/architecture.md)
- [Contribuir](CONTRIBUTING.md)
- [Seguridad](SAFETY.md)
- [Guía de marca](docs/brand-guidelines.md)

El flujo de verificación de [GitHub Actions](.github/workflows/) se ejecuta en las pull requests y los envíos a main. Las versiones se etiquetan como `ocean-v<version>`; la versión actual es 1.1.5. El empaquetado es un paso manual que depende de la configuración de la máquina de empaquetado: los paquetes de macOS se firman con un Developer ID y se notarizan, los AppImage de Linux los genera el flujo [ocean-release-linux](.github/workflows/ocean-release-linux.yml) y el procedimiento de cada plataforma lo mantiene la [guía de empaquetado de Desktop](apps/desktop/packaging/README.md). Los paquetes solo llegan al canal de actualizaciones mediante una carga explícita, por lo que una compilación local nunca es un canal de actualizaciones.

<a id="feedback"></a>

## Comentarios

Comunica los errores reproducibles mediante las [incidencias de Ocean](https://github.com/Ryltsevmg/Ocean/issues), según tu acceso al repositorio, o contacta con el [soporte de Ocean](mailto:support@oceanharness.com); el [bot de soporte de Telegram](https://t.me/oceanchatsupportbot) sigue disponible como canal adicional. Nunca publiques tokens, registros privados de sesiones ni datos personales en una incidencia pública.

<a id="license-and-acknowledgements"></a>

## Licencia y reconocimientos

[MIT](LICENSE). Los orígenes del código, los avisos de copyright conservados y las condiciones de las dependencias se documentan en los [avisos de terceros](THIRD_PARTY_NOTICES.md).
