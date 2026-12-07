<p align="center">
  <img src="docs/assets/readme/logo.svg" width="96" alt="Логотип Ocean">
</p>

# Ocean

<!-- USER_LANGUAGES_START -->
[English](README.md) | [中文](README.zh.md) | Русский | [日本語](README.ja.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português](README.pt.md) | [한국어](README.ko.md)
<!-- USER_LANGUAGES_END -->

Настольное приложение для ИИ-агентов.

[![Release](https://img.shields.io/github/v/release/Ryltsevmg/Ocean)](https://github.com/Ryltsevmg/Ocean/releases/latest) [![License: MIT](https://img.shields.io/github/license/Ryltsevmg/Ocean)](LICENSE) ![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue)

[Сайт](https://oceanharness.com/) · [Скачать](https://github.com/Ryltsevmg/Ocean/releases/latest) · [Плагины](https://oceanharness.com/plugins/) · [Руководство](docs/user/index.ru.md) · [English](README.md)

![Главное окно Ocean](docs/assets/readme/hero.png)

Заглушка: изображение выше не является снимком продукта. Кадра главного окна в этом репозитории пока нет.

Ocean запускает ИИ-агента на вашем компьютере. Вы ставите задачу, добавляете файлы и следите за тем, что агент читает, планирует и делает, в одном чате. Модель вы подключаете свою: аккаунт или API-ключ выбранного провайдера. Остальное приходит из плагинов.

Ocean находится в статусе developer preview. Перед запуском прочитайте [заметку о безопасности](SAFETY.md).

<a id="what-ocean-does"></a>

## Что умеет Ocean

- Опишите результат, добавьте файлы или ссылки, потом вернитесь к сохранённым сессиям.
- Добавьте провайдера в «Настройки → Модели». Доступ к моделям и цену определяет выбранный провайдер.
- Ставьте плагины из каталога. В опубликованном индексе 76 плагинов, среди них Super Agent и Browser control. [Страницы плагинов](https://oceanharness.com/plugins/).
- Вы выбираете, к каким сайтам и приложениям Ocean получает доступ. Вход в аккаунты и другие ручные шаги остаются за вами.

<a id="install"></a>

## Установка

| Система | Файл в [последнем релизе](https://github.com/Ryltsevmg/Ocean/releases/latest) | Подпись |
|---|---|---|
| macOS, Apple silicon | `ocean-<version>-mac-arm64.dmg` | Developer ID, нотаризация |
| Windows x64 | `ocean-<version>-win-x64-unsigned.exe` | Нет. Windows SmartScreen покажет предупреждение |
| Linux x64 и arm64 | `ocean-linux-x86_64.AppImage`, `ocean-linux-arm64.AppImage`, `ocean-<version>-linux-x64.tar.gz`, `ocean-<version>-linux-arm64.tar.gz` | Нет |

Сборки для Mac на Intel пока нет. Сверьте скачанный файл с `SHA256SUMS` из того же релиза. В том же релизе есть `ocean-<version>-store-x64.appx` для отправки в Microsoft Store. Этот пакет локально не подписан и не является установщиком для этого компьютера.

<a id="first-run"></a>

## Первый запуск

1. Установите приложение и откройте его.
2. Откройте «Настройки → Модели» и добавьте провайдера.
3. Создайте сессию и опишите первую задачу.

Подробно: [быстрый старт](https://oceanharness.com/start/).

<a id="ocean-pass"></a>

## Ocean Pass

Ocean Pass: отдельный платный сервис автора Ocean. Один OpenAI-совместимый API-ключ, оплата в рублях, закрывающие документы для ИП и ООО.

Ocean работает с ним как с любым OpenAI-совместимым провайдером. В «Настройки → Модели» выберите «Добавить провайдера моделей», затем «Свой API моделей», и укажите базовый URL `https://oceanpass.ru/v1` и свой ключ. Ocean Pass не встроен в Ocean, а Ocean работает и с любыми другими провайдерами. [oceanpass.ru](https://oceanpass.ru/?utm_source=github&utm_medium=readme&utm_campaign=ocean-readme-ru)

Заглушка: кадра экрана «Настройки → Модели» с этой формой в репозитории пока нет.

<a id="where-ocean-comes-from"></a>

## Откуда взялся Ocean

Ocean является независимо поддерживаемым ответвлением [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), изначально разработанного DeepSeek. Изменения не означают одобрения со стороны исходного проекта. Уведомления об авторских правах и лицензии зависимостей перечислены в [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<a id="documentation"></a>

## Документация

- [Руководство пользователя](docs/user/index.ru.md)
- [Архитектура](docs/architecture.md)
- [Участие в разработке](CONTRIBUTING.md)
- [Безопасность](SAFETY.md)
- [Фирменный стиль](docs/brand-guidelines.md)

Рабочий процесс проверки в [GitHub Actions](.github/workflows/) запускается для pull request и push в main. Релизы помечаются тегом `ocean-v<version>`. Упаковка — ручной шаг, зависящий от конфигурации машины упаковки: пакеты macOS подписываются Developer ID и проходят нотарификацию, AppImage для Linux собирает рабочий процесс [ocean-release-linux](.github/workflows/ocean-release-linux.yml), а процедура для всех платформ описана в [руководстве по упаковке Desktop](apps/desktop/packaging/README.md). Пакеты попадают в канал обновлений только после явной выгрузки, поэтому локальная сборка никогда не является каналом обновлений.

<a id="feedback"></a>

## Обратная связь

Если у вас есть доступ к репозиторию, описывайте воспроизводимые ошибки в [Ocean issues](https://github.com/Ryltsevmg/Ocean/issues). Также можно обратиться в [поддержку Ocean](mailto:support@oceanharness.com) или в [бот поддержки в Telegram](https://t.me/oceanchatsupportbot). Не публикуйте токены, закрытые журналы сессий и персональные данные в открытых обращениях.

<a id="license-and-acknowledgements"></a>

## Лицензия и благодарности

[MIT](LICENSE). Происхождение исходного кода, сохранённые уведомления об авторских правах и условия использования зависимостей приведены в [уведомлениях о стороннем ПО](THIRD_PARTY_NOTICES.md).
