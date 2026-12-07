<p align="center">
  <img src="docs/assets/readme/logo.svg" width="96" alt="Ocean 로고">
</p>

# Ocean

<!-- USER_LANGUAGES_START -->
[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md) | [日本語](README.ja.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português](README.pt.md) | 한국어
<!-- USER_LANGUAGES_END -->

AI 에이전트를 위한 데스크톱 작업 공간입니다.

[![Release](https://img.shields.io/github/v/release/Ryltsevmg/Ocean)](https://github.com/Ryltsevmg/Ocean/releases/latest) [![License: MIT](https://img.shields.io/github/license/Ryltsevmg/Ocean)](LICENSE) ![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue)

[웹사이트](https://oceanharness.com/ko/) · [다운로드](https://github.com/Ryltsevmg/Ocean/releases/latest) · [플러그인](https://oceanharness.com/ko/plugins/) · [사용자 가이드](docs/user/index.ko.md) · [English](README.md)

![Ocean 기본 창](docs/assets/readme/hero.png)

자리 표시: 위 이미지는 제품 화면이 아닙니다. 기본 창 캡처는 이 저장소에 아직 없습니다.

Ocean은 내 컴퓨터에서 AI 에이전트를 실행합니다. 작업과 파일을 넘기고, 에이전트가 읽고 계획하고 실행하는 내용을 한 대화에서 따라갑니다. 모델은 직접 연결합니다. 선택한 제공업체의 계정이나 API 키입니다. 나머지는 플러그인에서 옵니다.

Ocean은 developer preview 상태입니다. 실행하기 전에 [안전 안내](SAFETY.md)를 읽으세요.

<a id="what-ocean-does"></a>

## Ocean이 하는 일

- 원하는 결과를 적고, 파일이나 링크를 붙인 뒤, 나중에 저장된 세션으로 돌아옵니다.
- 설정 → 모델에서 제공업체를 추가합니다. 모델 사용 여부와 가격은 선택한 제공업체가 정합니다.
- 카탈로그에서 플러그인을 설치합니다. 게시된 색인에는 Super Agent와 Browser control을 포함해 76개의 플러그인이 있습니다. [플러그인 페이지](https://oceanharness.com/ko/plugins/).
- Ocean이 닿을 수 있는 사이트와 앱은 사용자가 고릅니다. 로그인과 그 밖의 수동 단계는 사용자에게 남습니다.

<a id="install"></a>

## 설치

| 시스템 | [최신 릴리스](https://github.com/Ryltsevmg/Ocean/releases/latest)의 파일 | 서명 |
|---|---|---|
| macOS, Apple silicon | `ocean-<version>-mac-arm64.dmg` | Developer ID, 공증됨 |
| Windows x64 | `ocean-<version>-win-x64-unsigned.exe` | 없음. Windows SmartScreen이 경고를 표시합니다 |
| Linux x64 및 arm64 | `ocean-linux-x86_64.AppImage`, `ocean-linux-arm64.AppImage`, `ocean-<version>-linux-x64.tar.gz`, `ocean-<version>-linux-arm64.tar.gz` | 없음 |

Intel Mac용 빌드는 아직 없습니다. 같은 릴리스의 `SHA256SUMS`와 다운로드를 비교하세요. 같은 릴리스에는 Microsoft Store 제출용 `ocean-<version>-store-x64.appx`도 있습니다. 이 패키지는 로컬에서 서명되지 않았으며 이 컴퓨터용 설치 프로그램이 아닙니다.

<a id="first-run"></a>

## 처음 실행

1. 앱을 설치하고 엽니다.
2. 설정 → 모델을 열고 제공업체를 추가합니다.
3. 세션을 만들고 첫 작업을 적습니다.

차례대로: [빠른 시작](https://oceanharness.com/ko/start/).

<a id="ocean-pass"></a>

## Ocean Pass

Ocean Pass는 Ocean 작성자가 따로 제공하는 유료 서비스입니다. OpenAI 호환 API 키 하나를 주며, 루블로 결제하고 러시아의 개인사업자와 회사를 위한 마감 서류를 제공합니다.

Ocean은 다른 OpenAI 호환 제공업체와 같은 방식으로 이 서비스를 사용합니다. 설정 → 모델에서 모델 제공업체 추가를 고른 다음 사용자 지정 모델 API를 고르고, 기본 URL `https://oceanpass.ru/v1`과 키를 입력합니다. Ocean Pass는 Ocean에 내장되어 있지 않으며, Ocean은 다른 제공업체로도 동작합니다. [oceanpass.ru](https://oceanpass.ru/?utm_source=github&utm_medium=readme&utm_campaign=ocean-readme)

자리 표시: 해당 양식의 설정 → 모델 캡처는 이 저장소에 아직 없습니다.

<a id="where-ocean-comes-from"></a>

## Ocean의 출처

Ocean은 원래 DeepSeek이 개발한 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)를 독립적으로 유지하는 파생 버전입니다. 수정이 상위 프로젝트의 승인을 뜻하지는 않습니다. 저작권 고지와 의존성 라이선스는 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)에 있습니다.

<a id="documentation"></a>

## 문서

- [사용자 가이드](docs/user/index.ko.md)
- [아키텍처](docs/architecture.md)
- [기여 안내](CONTRIBUTING.md)
- [안전](SAFETY.md)
- [브랜드 가이드라인](docs/brand-guidelines.md)

[GitHub Actions](.github/workflows/)의 검증 워크플로는 pull request와 main 푸시에서 실행됩니다. 릴리스에는 `ocean-v<version>` 태그가 붙습니다. 패키징은 패키징 머신 구성에 따라 달라지는 수동 단계입니다. macOS 패키지는 Developer ID로 서명되고 공증을 거치며, Linux AppImage는 [ocean-release-linux](.github/workflows/ocean-release-linux.yml) 워크플로가 만들고, 각 플랫폼의 절차는 [Desktop 패키징 안내서](apps/desktop/packaging/README.md)가 관리합니다. 패키지는 명시적인 업로드를 통해서만 업데이트 피드에 올라가므로 로컬 빌드는 업데이트 채널이 될 수 없습니다.

<a id="feedback"></a>

## 피드백

재현 가능한 버그는 저장소에 접근할 수 있다면 [Ocean 이슈](https://github.com/Ryltsevmg/Ocean/issues)로 보고하거나 [Ocean 지원팀](mailto:support@oceanharness.com)에 문의하세요. [Telegram 지원 봇](https://t.me/oceanchatsupportbot)도 추가 채널로 이용할 수 있습니다. 공개 이슈에 토큰, 비공개 세션 로그, 개인정보를 게시하지 마세요.

<a id="license-and-acknowledgements"></a>

## 라이선스 및 감사의 말

[MIT](LICENSE). 소스의 출처, 유지되는 저작권 고지, 의존성의 이용 조건은 [타사 고지](THIRD_PARTY_NOTICES.md)에 설명되어 있습니다.
