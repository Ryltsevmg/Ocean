# Ocean

<!-- USER_LANGUAGES_START -->
[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md) | [日本語](README.ja.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português](README.pt.md) | 한국어
<!-- USER_LANGUAGES_END -->

Ocean은 AI 에이전트, 대화, 도구를 위한 데스크톱 작업 공간입니다. 플러그인 기반 런타임이 모델 제공업체, 개발 도구, 선택적인 브라우저 및 컴퓨터 제어 기능을 연결합니다.

<a id="developer-preview"></a>

## 개발자 프리뷰

Ocean은 활발히 개발 중입니다. API와 기능은 변경될 수 있습니다. 실행하기 전에 [안전 안내](SAFETY.md)를 읽으세요. 로컬 빌드가 성공했다고 해서 보안 감사를 거쳤거나 서명된 공개 릴리스라는 뜻은 아닙니다.

<a id="get-started"></a>

## 시작하기

이 저장소를 사용하세요: [Ryltsevmg/Ocean](https://github.com/Ryltsevmg/Ocean). 공개 릴리스를 준비하는 동안 접근이 제한될 수 있습니다. Ocean 설치에 업스트림 설치 프로그램이나 검증되지 않은 npm 패키지를 사용하지 마세요.

소스 설정과 로컬 Web/Desktop 명령은 [개발 가이드](docs/development.md)를 따르세요. 요구 사항과 명령 정의는 [package.json](package.json)에서 관리합니다. 새 빌드를 테스트하기 전에 기존 프로필을 백업하세요.

<a id="documentation"></a>

## 문서

- [사용자 가이드](docs/user/index.ko.md)
- [아키텍처](docs/architecture.md)
- [기여 안내](CONTRIBUTING.md)
- [안전](SAFETY.md)
- [브랜드 가이드라인](docs/brand-guidelines.md)

[GitHub Actions](.github/workflows/)의 검증 워크플로는 pull request와 main 푸시에서 실행됩니다. 릴리스에는 `ocean-v<version>` 태그가 붙으며 현재 릴리스는 1.1.5입니다. 패키징은 패키징 머신 구성에 따라 달라지는 수동 단계입니다. macOS 패키지는 Developer ID로 서명되고 공증을 거치며, Linux AppImage는 [ocean-release-linux](.github/workflows/ocean-release-linux.yml) 워크플로가 만들고, 각 플랫폼의 절차는 [Desktop 패키징 안내서](apps/desktop/packaging/README.md)가 관리합니다. 패키지는 명시적인 업로드를 통해서만 업데이트 피드에 올라가므로 로컬 빌드는 업데이트 채널이 될 수 없습니다.

<a id="feedback"></a>

## 피드백

재현 가능한 버그는 저장소에 접근할 수 있다면 [Ocean 이슈](https://github.com/Ryltsevmg/Ocean/issues)로 보고하거나 [Ocean 지원팀](mailto:support@oceanharness.com)에 문의하세요. [Telegram 지원 봇](https://t.me/oceanchatsupportbot)도 추가 채널로 이용할 수 있습니다. 공개 이슈에 토큰, 비공개 세션 로그, 개인정보를 게시하지 마세요.

<a id="license-and-acknowledgements"></a>

## 라이선스 및 감사의 말

[MIT](LICENSE). 소스의 출처, 유지되는 저작권 고지, 의존성의 이용 조건은 [타사 고지](THIRD_PARTY_NOTICES.md)에 설명되어 있습니다.
