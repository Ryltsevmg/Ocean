<p align="center">
  <img src="docs/assets/readme/logo.svg" width="96" alt="Logotipo do Ocean">
</p>

# Ocean

<!-- USER_LANGUAGES_START -->
[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md) | [日本語](README.ja.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | Português | [한국어](README.ko.md)
<!-- USER_LANGUAGES_END -->

Espaço de trabalho de desktop para agentes de IA.

[![Release](https://img.shields.io/github/v/release/Ryltsevmg/Ocean)](https://github.com/Ryltsevmg/Ocean/releases/latest) [![License: MIT](https://img.shields.io/github/license/Ryltsevmg/Ocean)](LICENSE) ![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue)

[Site](https://oceanharness.com/pt/) · [Baixar](https://github.com/Ryltsevmg/Ocean/releases/latest) · [Plugins](https://oceanharness.com/pt/plugins/) · [Guia do usuário](docs/user/index.pt.md) · [English](README.md)

![Janela principal do Ocean](docs/assets/readme/hero.png)

Espaço reservado: a imagem acima não é uma captura do produto. Uma captura da janela principal ainda não está neste repositório.

O Ocean executa um agente de IA no seu computador. Você passa uma tarefa e alguns arquivos e acompanha, num único chat, o que ele lê, planeja e faz. O modelo é o seu: uma conta ou uma chave de API do provedor que você escolhe. O resto vem dos plugins.

O Ocean está em developer preview. Leia o [aviso de segurança](SAFETY.md) antes de executá-lo.

<a id="what-ocean-does"></a>

## O que o Ocean faz

- Descreva o resultado que você quer, anexe arquivos ou links e volte depois às sessões salvas.
- Adicione um provedor em Configurações → Modelos. O acesso aos modelos e o preço dependem do provedor escolhido.
- Instale plugins a partir do catálogo. O índice publicado lista 76 plugins, incluindo Super Agent e Browser control. [Páginas de plugins](https://oceanharness.com/pt/plugins/).
- Você escolhe quais sites e aplicativos o Ocean pode alcançar. Logins e outros passos manuais continuam seus.

<a id="install"></a>

## Instalação

| Sistema | Arquivo na [versão mais recente](https://github.com/Ryltsevmg/Ocean/releases/latest) | Assinado |
|---|---|---|
| macOS, Apple silicon | `ocean-<version>-mac-arm64.dmg` | Developer ID, notarizado |
| Windows x64 | `ocean-<version>-win-x64-unsigned.exe` | Não. O Windows SmartScreen mostra um aviso |
| Linux x64 e arm64 | `ocean-linux-x86_64.AppImage`, `ocean-linux-arm64.AppImage`, `ocean-<version>-linux-x64.tar.gz`, `ocean-<version>-linux-arm64.tar.gz` | Não |

Ainda não há uma build para Mac com Intel. Compare o download com `SHA256SUMS` da mesma versão. Essa versão também inclui `ocean-<version>-store-x64.appx` para envio à Microsoft Store. Esse pacote não é assinado localmente e não é um instalador para este computador.

<a id="first-run"></a>

## Primeira execução

1. Instale o aplicativo e abra-o.
2. Abra Configurações → Modelos e adicione o seu provedor.
3. Crie uma sessão e descreva a primeira tarefa.

Passo a passo: [início rápido](https://oceanharness.com/pt/start/).

<a id="ocean-pass"></a>

## Ocean Pass

O Ocean Pass é um serviço pago separado, do autor do Ocean. Ele oferece uma chave de API compatível com a OpenAI, com pagamento em rublos e documentos de fechamento para empresários individuais e empresas na Rússia.

O Ocean trabalha com ele como com qualquer provedor compatível com a OpenAI. Em Configurações → Modelos, escolha Adicionar provedor de modelos e depois API de modelos personalizada, e informe a URL base `https://oceanpass.ru/v1` e a sua chave. O Ocean Pass não está embutido no Ocean, e o Ocean também funciona com qualquer outro provedor. [oceanpass.ru](https://oceanpass.ru/?utm_source=github&utm_medium=readme&utm_campaign=ocean-readme)

Espaço reservado: uma captura de Configurações → Modelos nesse formulário ainda não está neste repositório.

<a id="where-ocean-comes-from"></a>

## De onde vem o Ocean

O Ocean é uma derivação mantida de forma independente do [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), desenvolvido originalmente pela DeepSeek. As modificações não implicam endosso do projeto de origem. Avisos de direitos autorais e licenças das dependências estão em [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<a id="documentation"></a>

## Documentação

- [Guia do usuário](docs/user/index.pt.md)
- [Arquitetura](docs/architecture.md)
- [Como contribuir](CONTRIBUTING.md)
- [Segurança](SAFETY.md)
- [Guia da marca](docs/brand-guidelines.md)

O fluxo de verificação do [GitHub Actions](.github/workflows/) é executado em pull requests e envios para a main. Os releases recebem a tag `ocean-v<version>`. O empacotamento é uma etapa manual que depende da configuração da máquina de empacotamento: os pacotes do macOS são assinados com um Developer ID e notarizados, os AppImages do Linux são gerados pelo workflow [ocean-release-linux](.github/workflows/ocean-release-linux.yml), e o procedimento de cada plataforma pertence ao [guia de empacotamento do Desktop](apps/desktop/packaging/README.md). Os pacotes só chegam ao feed de atualizações por meio de um upload explícito; portanto, uma compilação local nunca é um canal de atualizações.

## Feedback

Relate erros reproduzíveis nas [issues do Ocean](https://github.com/Ryltsevmg/Ocean/issues), conforme seu acesso ao repositório, ou entre em contato com o [suporte do Ocean](mailto:support@oceanharness.com); o [bot de suporte no Telegram](https://t.me/oceanchatsupportbot) continua disponível como canal adicional. Nunca publique tokens, registros privados de sessões ou dados pessoais em uma issue pública.

<a id="license-and-acknowledgements"></a>

## Licença e agradecimentos

[MIT](LICENSE). As origens do código, os avisos de direitos autorais preservados e os termos das dependências estão documentados nos [avisos de terceiros](THIRD_PARTY_NOTICES.md).
