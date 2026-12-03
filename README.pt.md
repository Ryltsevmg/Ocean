# Ocean

<!-- USER_LANGUAGES_START -->
[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md) | [日本語](README.ja.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | Português | [한국어](README.ko.md)
<!-- USER_LANGUAGES_END -->

Ocean é um espaço de trabalho de desktop para agentes de IA, conversas e ferramentas. Seu ambiente de execução baseado em plugins conecta provedores de modelos, ferramentas de desenvolvimento e controles opcionais do navegador ou do computador.

<a id="developer-preview"></a>

## Prévia para desenvolvedores

O Ocean está em desenvolvimento ativo. As APIs e os recursos podem mudar. Leia o [aviso de segurança](SAFETY.md) antes de executá-lo; uma compilação local bem-sucedida não equivale a uma auditoria de segurança ou a uma versão pública assinada.

<a id="get-started"></a>

## Primeiros passos

Use este repositório: [Ryltsevmg/Ocean](https://github.com/Ryltsevmg/Ocean). O acesso pode estar restrito enquanto a versão pública é preparada. Não use um instalador do projeto original nem um pacote npm não verificado como método de instalação do Ocean.

Para preparar o repositório e consultar os comandos para executar Web e Desktop localmente, siga o [guia de desenvolvimento](docs/development.md). Os requisitos e as definições dos comandos são mantidos em [package.json](package.json). Guarde um backup dos perfis existentes antes de testar uma nova compilação.

<a id="documentation"></a>

## Documentação

- [Guia do usuário](docs/user/index.pt.md)
- [Arquitetura](docs/architecture.md)
- [Como contribuir](CONTRIBUTING.md)
- [Segurança](SAFETY.md)
- [Guia da marca](docs/brand-guidelines.md)

O fluxo de verificação do [GitHub Actions](.github/workflows/) é executado em pull requests e envios para a main. Os releases recebem a tag `ocean-v<version>`; o release atual é o 1.1.5. O empacotamento é uma etapa manual que depende da configuração da máquina de empacotamento: os pacotes do macOS são assinados com um Developer ID e notarizados, os AppImages do Linux são gerados pelo workflow [ocean-release-linux](.github/workflows/ocean-release-linux.yml), e o procedimento de cada plataforma pertence ao [guia de empacotamento do Desktop](apps/desktop/packaging/README.md). Os pacotes só chegam ao feed de atualizações por meio de um upload explícito; portanto, uma compilação local nunca é um canal de atualizações.

## Feedback

Relate erros reproduzíveis nas [issues do Ocean](https://github.com/Ryltsevmg/Ocean/issues), conforme seu acesso ao repositório, ou entre em contato com o [suporte do Ocean](mailto:support@oceanharness.com); o [bot de suporte no Telegram](https://t.me/oceanchatsupportbot) continua disponível como canal adicional. Nunca publique tokens, registros privados de sessões ou dados pessoais em uma issue pública.

<a id="license-and-acknowledgements"></a>

## Licença e agradecimentos

[MIT](LICENSE). As origens do código, os avisos de direitos autorais preservados e os termos das dependências estão documentados nos [avisos de terceiros](THIRD_PARTY_NOTICES.md).
