# План перенятия решений Paseo, 29 ноября 2026

Основание — сравнительный анализ Paseo v0.18.1 (коммит `8b7cb47`) и Ocean по документации и коду. Рабочие копии: Ocean `1.1.3`, ветка `feat/desktop-agent-browser`; `ocean-plugins`, ветка `chore/catalog-icon-refresh`. Всё ниже опирается на чтение кода; сборки и тесты не запускались. Факты о файлах взяты из трёх разведок, ключевые сверены повторно.

Маршрут ТДД: режим `auto`, решение `light`. Строгих RED/GREEN шагов нет — пользователь ТДД не запрашивал. Каждая задача содержит минимальное изменение и проверку после него; критерии приёмки взяты из документации Paseo.

## Границы

**Входит.** Первая волна A1–A5: в основном `ocean-plugins`, A2 и A5 — ядро Ocean. Вторая волна B1–B6 — только приоритеты, без разбивки на задачи.

**Не входит.** Многоходовые внешние агенты (Codex `thread/resume`, передача запросов разрешений человеку), relay со сквозным шифрованием, нативное мобильное приложение, прокси dev-серверов, голосовой режим. Каждое из них меняет ядро и протокол; выношу отдельно.

**Совместимость.** A1–A3 и A5 не предусматривают изменения формата журнала сессии, `SessionEventMap` или wire-протокола клиент↔Host. Для A4 способ журналирования ещё нужно согласовать: изменение `SessionEventMap` возможно, но не предрешено. A2 добавляет инструмент и поле конфигурации, оба выключены по умолчанию. A5 добавляет Dockerfile и job сборки, ничего не публикуя.

## A. Первая волна

Порядок: A1 → A2 → A3 → A4 → A5. A1 и A2 независимы; A4 зависит от A3 (использует фазу `setup`); A5 независимо от остальных.

### A1. Набор скиллов оркестрации: советник, комиссия, передача задачи

**Что делает.** Три скилла по мотивам [paseo-advisor](/tmp/paseo-src/skills/paseo-advisor/SKILL.md), [paseo-committee](/tmp/paseo-src/skills/paseo-committee/SKILL.md), [paseo-handoff](/tmp/paseo-src/skills/paseo-handoff/SKILL.md):
- **advisor** — субагент на модели другого семейства, только чтение; затем синтез его вердикта и собственной позиции.
- **committee** — два контрастных субагента параллельно, пересылка аргументов до сближения, отчёт о согласии и расхождениях.
- **delegation-brief** — самодостаточный бриф (Task / Context / Relevant files / Current state / What was tried / Decisions / Acceptance criteria / Constraints), затем запуск субагента на реализацию; возвращает имя субагента и не ждёт его.

**Почему новый бандл.** В `ocean-adp` число процедур закреплено тестом (31), `aegis` — копия стороннего набора с закреплённым составом. Имя `handoff` занято процедурой передачи сессии в `ocean-adp`. Связь с `ocean-adp` — одна строка в `tooling-map.md`.

**Репозиторий:** `ocean-plugins`. **Пакет:** `@ocean/ocean-orchestration` в `plugins/orchestration`.

**Файлы по образцу `plugins/ocean-adp`:**
- `package.json` — как [ocean-adp/package.json](/Users/ryltsevmg-air/Project/Ocean-plugin/plugins/ocean-adp/package.json): `private: true`, `type: module`, `exports`, `files` без `README.md`, `dsh` зеркально `ocean`, `engines.ocean >=1.0.0 <2.0.0`, версия `0.1.0` (по `AGENTS.md` версия повышается только в release PR);
- `cordis.patch.yml` — одна строка `insert` с `id` и `name`;
- `index.js` — `inject = ['skills']`, `ctx.skills.registerProvider`, парсер frontmatter с плоскими `name`/`description` ([ocean-adp/index.js:57–116](/Users/ryltsevmg-air/Project/Ocean-plugin/plugins/ocean-adp/index.js#L57-L116));
- `assets/<name>/SKILL.md` — три скилла на русском, как в `ocean-adp`;
- `locale/en.json`, `locale/ru.json` — `meta.title`, `meta.description` (≤300 символов), `meta.detail`;
- `icon.svg`, `docs/preview.svg`, `docs/DETAIL.md`, `docs/DETAIL.ru.md` (каждый длиннее 500 символов);
- `README.md`, `tests/skill-assets.test.mjs`.

**Содержание скиллов.** Имена инструментов — из фактических схем: `subagent` (с `provider`/`model`/`reasoning_effort`), `list_subagent_models`, `send_message`, `wait_agent`, `list_agents`, `interrupt_agent`. Правила: советник и комиссия получают запрет правок; перед вызовом маршрут проверяется через `list_subagent_models`; комиссия не опрашивает участников и не торопит их (модели могут думать 15–30 минут); для советника предпочтительно другое семейство провайдера.

**Проверка.** `pnpm run test:orchestration` (гейт ассетов по образцу `test:ocean-adp`): состав из трёх скиллов, ссылки `*.md` разрешаются, нет CJK, один перевод строки в конце. Регистрация: скрипт в корневом `package.json`, включение в `check:assets`, `.github/workflows/orchestration-ci.yml` по образцу `ocean-adp-ci.yml`, строки в `AGENTS.md` («Repository layout», «Commands», «Run relevant checks»).

**Критерий приёмки.** После установки бандла в Ocean скиллы видны в списке и вызываются по имени; `/advisor <вопрос>` создаёт одного субагента без правок и возвращает синтез; `/committee <вопрос>` — двух с отчётом о расхождениях.

### A2. Описания пресетов для агента-оркестратора

**Что делает.** Модель, выбирающая дочерний пресет, видит имя и описание, а не только id — аналог `list_profiles` в Paseo.

**Почему отдельный инструмент.** `list_subagent_models` смонтирован во всех поставляемых Web/Desktop-пресетах; его расширение смешает политику маршрутов с allowlist и заставит перезаписать снапшоты. Opt-in инструмент оставляет схему `subagent` неизменной.

**Репозиторий:** Ocean. **Пакеты:** `packages/subagent/tool-subagent`, `packages/preset/agent-preset`.

**Изменения:**
- Новый `src/list-presets.ts` с `registerListAgentPresets`: на каждый вызов читает `ctx.agentPresets.list()`, фильтрует и упорядочивает по `allowedAgentPresets`, строка вида `id (default) — name: description` с пометками `unavailable`/`not declared`; `hidden` не скрывает (это только UI-политика).
- В `src/index.ts`: `presetDiscovery?: boolean` (по умолчанию `false`) в `Config` и схеме; `presetDiscovery` без `allowedAgentPresets` роняет загрузку; регистрация рядом с `modelDiscovery`; второй владелец в scope отвергается.

**Проверка.** Новый `tests/list-presets.spec.ts`: выключен по умолчанию, HMR-safety (dispose убирает регистрацию), второй владелец, порядок, default, broken, необъявленный id. REAL-composition: расширить `describe('preset-selected delegation through the Web Loader')` в `apps/cli/tests/web-agent-presets.e2e.ts` и оверлей `subagent-preset-switch.overlay.yml`. Каталоги: `pnpm run gen-tool-catalog`, `pnpm run gen-config-catalog`, затем `verify-tool-catalog`/`verify-config-catalog`; `docs/tool-catalog.zh.md` вручную и `verify-translation-pairing --write`. Снапшот: кейс `subagent-agent-preset` — `pnpm run test:snapshot:refresh -t subagent-agent-preset`, затем `test:snapshot`. README `tool-subagent`: таблица конфигурации, раздел «Selecting a child preset», ограничение на строке 244 (`+zh`, `+i18n`); в `agent-preset/README.md:45` убрать «Display description».

**Критерий приёмки.** С `presetDiscovery: true`, явными `allowedAgentPresets` и `presetDiscoveryMaxBytes` вызов `list_agent_presets` показывает объявленные описания в порядке allowlist или явно отказывает при превышении лимита успешного списка. Это не проверка успешной активации пресета. Без флага инструмент в схеме отсутствует; изменённый сценарий проходит отдельный снапшот. Ожидаемые выводы TS/Python SDK не затронуты — нет изменений agent-loop, lifecycle и `SessionEventMap`.

### A3. Подготовка worktree: `.worktreeinclude` и setup/teardown

**Что планировалось.** Локальные конфиги в новом worktree, подготовка окружения и teardown при архивации. В текущей волне остаётся только setup; копирование и teardown отложены.

**Репозиторий:** `ocean-plugins`. **Пакеты:** `plugins/forge/packages/worktree` (сервис), `client-ui-forge` (Host-панель, ход создания).

**Первоначально запланированные изменения в `worktree` (часть отложена):**
- Новая фаза `'setup'` в объединении [types.ts:29](/Users/ryltsevmg-air/Project/Ocean-plugin/plugins/forge/packages/worktree/src/types.ts#L29); `onPhase('setup')` вызывается до копирования файлов и до команды.
- В `createCheckout` ([index.ts:251–287](/Users/ryltsevmg-air/Project/Ocean-plugin/plugins/forge/packages/worktree/src/index.ts#L251-L287)) между `reset --hard` и `workingDirectory.set`:
  1. `.worktreeinclude` читается из `repositoryRoot`: gitignore-синтаксис, `#` — комментарий, `!` — исключение.
  2. Кандидаты — `git ls-files --others --ignored --exclude-standard --directory` в исходном checkout.
  3. Копируются только файлы, которые git уже игнорирует. Существующие в назначении пропускаются. Не копируются tracked, неигнорируемые untracked, симлинки-каталоги и вложенные репозитории. Каталог, который git игнорирует целиком (например, `node_modules/`), не обходится, пока шаблон не назовёт его явно.
  4. Ошибка копирования отменяет создание и удаляет новый worktree.
- Команда setup читается из закоммиченного файла проекта `.ocean/worktree.json` через `git show <baseCommit>:.ocean/worktree.json`. Это исполняемый shell-сценарий, запускаемый под политикой песочницы сессии с `timeoutMs`; `cwd` — worktree; окружение дополняется `OCEAN_SOURCE_CHECKOUT_PATH`, `OCEAN_WORKTREE_PATH`, `OCEAN_BRANCH_NAME`. Песочница не делает код доверенным.
- Тот же блок — в `restoreCheckout` после checkout: восстановленный worktree тоже без игнорируемых файлов.
- Ошибка setup оставляет worktree на диске и возвращает сообщение об ошибке; ветка сохраняется.

**Teardown при архивации — отложен.** Между setup и архивацией Git replacement refs могут изменить читаемый по тому же `baseCommit` скрипт. Без фиксирования исходного объекта конфигурации и проверки совместимости сохранённых записей автоматический teardown не внедряется. Сам shell-сценарий может повредить данные до отказа; гарантия отсутствия последующего `git worktree remove` не является откатом его действий.

**Ход создания в UI.** Планируется локализованная стадия `setup` в [WorktreeProgress.tsx](/Users/ryltsevmg-air/Project/Ocean-plugin/plugins/forge/packages/client-ui-forge/src/client/WorktreeProgress.tsx). Вывод сценариев не показывается, поскольку может содержать секреты; клиентская проверка пока не завершена.

**Файл проекта.** Формат `.ocean/worktree.json` и семантика отказа описываются в README пакета `worktree`. Читается закоммиченная версия базы; её происхождение может быть недоверенным независимо от того, работает ли Forge с PR напрямую.

**Модель доверия (исправление к первой редакции плана).** Первая редакция утверждала, что запуск setup «естественно встаёт под политику песочницы сессии». Это неверно как обоснование: закоммиченный `.ocean/worktree.json` не доказывает доверия, `from` — любая локальная ревизия, а teardown исполняется позже, при архивации, без человека и под политикой создателя, вплоть до `danger-full-access`. Песочница ограничивает побочные эффекты, но не делает чужой скрипт доверенным, и копирование `.env` переносит секреты в новый каталог. Поэтому оба поведения — fail-closed опции конфигурации сервиса, по умолчанию `false`: `copyIncluded` и `projectCommands`. Их включает тот, кто может изменять конфигурацию профиля; отдельного подтверждения человеком для каждого проекта нет. Явное подтверждение через `ctx.userApproval` на конкретный blob конфига и базовую ревизию — отдельная задача, потому что это новый UI-флоу.

**Проверка.** Новые спеки в `worktree/tests/`: парсинг `.worktreeinclude`, парсинг JSON-конфига, ошибка копирования откатывает создание, setup под песочницей, teardown при архивации, лимит teardown. Спеки должны попасть в прогон `test:forge`: сегодня он исключает `client-ui-forge/tests/**` и `worktree/tests/archive.spec.ts`, поэтому спеки teardown попадают в прогон только после расширения [vitest.forge.config.ts:29–45](/Users/ryltsevmg-air/Project/Ocean-plugin/vitest.forge.config.ts#L29-L45) — расширение фиксируется в задаче.

**Критерий приёмки.** Для `.gitignore` с `.env` и `config/*.local.json` и совпадающим `.worktreeinclude` новый worktree содержит оба файла, а существующий в назначении файл не перезаписан; setup выполняется один раз после копирования; сбой setup оставляет worktree с сообщением об ошибке; при архивации teardown выполняется до удаления и его сбой не блокирует архивацию.

**Статус реализации.** Копирование `.worktreeinclude` отложено: Node `O_NOFOLLOW` не защищает промежуточные компоненты пути при конкурентной подмене; проверки `lstat` и `realpath` не устраняют эту гонку. Teardown также отложен по решению пользователя: Git replacement refs могут изменить читаемую конфигурацию между setup и архивацией. Setup также отложен после ревью: чтение файла из checkout может пройти через символическую ссылку родительского каталога и запустить не тот конфиг; корректная привязка к фактически выбранному Git tree при изменении refs требует дополнительного решения. A3 целиком осталась экспериментом в отдельном рабочем дереве и не интегрирована.

### A4. Генерация имени ветки по первому промпту

**Что делает.** Имя ветки строится из первого промпта сессии вместо id сессии и случайных цифр ([client-ui-forge README:146](/Users/ryltsevmg-air/Project/Ocean-plugin/plugins/forge/packages/client-ui-forge/README.md#L146) называет это ограничением).

**Почему возможно.** `client-ui-forge` — Host-плагин (`inject` включает `agents`, `sandbox`, `subprocess`, [index.ts:72–74](/Users/ryltsevmg-air/Project/Ocean-plugin/plugins/forge/packages/client-ui-forge/src/index.ts#L72-L74)). Worktree создаётся после отправки первого промпта, но до начала хода; payload `agent/inbox/inserted` несёт `message: UserMessage` ([runtime-types.ts:318](/Users/ryltsevmg-air/Project/Ocean/packages/core/agent/src/runtime-types.ts#L318)), а `generatedWorktreeName` вызывается в [worktree.ts:416](/Users/ryltsevmg-air/Project/Ocean-plugin/plugins/forge/packages/client-ui-forge/src/worktree.ts#L416) до вызова сервиса. Сегодня forge берёт из события только `{ agent }`.

**Изменения:**
- В `index.ts:152` обработчик `agent/inbox/inserted` сохраняет текст первого пользовательского сообщения для сессии.
- `ctx.llm` добавляется в `inject` плагина; `generatedWorktreeName` получает необязательный слаг.
- Новый `src/branch-name.ts`: один запрос к модели через `ctx.llm.prepareCall` → `stream` с `purpose: 'git-metadata'`; промпт просит слаг `kebab-case` длиной до 40 символов, без префикса типа. Результат валидируется регулярным выражением; при отказе, таймауте или невалидном ответе — текущее имя из id.
- **Уточнение после проверки порядка событий.** При `agent/inbox/inserted` исходный текст уже записан в `agent/inbox/spliced`, но первого `user/message` и `request/header` ещё нет: они появляются позже, после создания worktree и освобождения ожидания первого шага. Поэтому использовать в этот момент маршрут из `request/header` нельзя. Кандидат — явная пара `provider`+`model` или снимок `agent.model.current()` на момент вызова; он может отличаться от маршрута последующего шага.
- **Правило «Model-visible ⟺ logged».** До отправки вспомогательного LLM-запроса нужно записать точные system, messages, маршрут и эффективные параметры с указанием исходного inbox-сообщения. При ошибке записи запрос не отправляется; отмена или замена сообщения не должна запускать создание ветки с устаревшим ответом. `session/title-llm-request` использовать нельзя: его ссылки должны указывать на уже записанные человеческие `user/message`.
- **Блокировка перед реализацией.** Отдельный `LlmRequestPurposeMap` сам по себе не создаёт события журнала. Документация и JSDoc `appendPluginRecord` противоречат друг другу по использованию внешними плагинами; кроме того, сохранение таких записей при миграциях лишь best effort. Расширение `SessionEventMap` только во внешнем плагине не регистрирует обязательное событие у читателя. Пользователь отложил A4 и не согласовал изменение формата сессии в текущей волне; остаётся существующее имя по id. На опубликованном `@deepseek-ai/dsh-session-persistence-jsonl@0.2.0-rc.2` воспроизведено, что повреждённая строка перед неизвестным обязательным событием может привести к успешному write-open и последующему усечению события. Источник release evidence не является доказанным предком текущего Ocean checkout. В синтетическом plaintext JSONL проверка заголовка V5 предотвратила этот конкретный сценарий; полноценные миграция, другие readers, zstd и SDK не проверены.

**Проверка.** Спеки `branch-name`: валидный слаг, отклонённый ответ, таймаут, невалидный slug → откат на id. REAL-composition в `test:forge`. Если добавлено log-only событие — снапшот-кейс с `session/git-metadata-request` в журнале, `verify-translation-pairing`, обновление `persistence-catalog`.

**Критерий приёмки.** Для промпта «Добавить экспорт сессий в CSV» ветка получает имя вида `add-session-csv-export`; при недоступной модели создание worktree не блокируется дольше таймаута и получает имя из id.

**Альтернатива без модели.** Слаг из первых слов промпта транслитерацией, без LLM. Дешевле, без события в журнале, но для русского промпта даёт слабые имена. Отклонена (решение 2).

### A5. Docker-образ

**Что делает.** Официальный образ `ocean serve` — удалённый хост без самостоятельной сборки. Сегодня [deploying-remote-host.md:69](/Users/ryltsevmg-air/Project/Ocean/docs/cookbook/deploying-remote-host.md#L69) предлагает собрать «local image» самому; строки `ocean-local:release` больше нет нигде в репозитории.

**Основание и ограничение.** В checkout описан npm-пакет CLI `@ocean/ocean` с bin `ocean` и `engines.node >=24.9.0`, но публичный npm возвращает 404; доступный registry с нужной версией не подтверждён. Образ предполагается собирать из пакета фиксированной версии в доступном анонимном registry, а не из Linux tarball Desktop: tarball собирается только по `workflow_dispatch` и живёт 7 дней.

**Репозиторий:** Ocean. **Изменения:**
- `apps/cli/Dockerfile`: `node:24-bookworm-slim`; не-root пользователь; `npm install -g @ocean/ocean@<version>`; `VOLUME` для `/state` (`OCEAN_HOME`); `ENTRYPOINT ["ocean"]`, `CMD ["serve"]`. Собственный Node-лаунчер запрещён — `verify-application-entrypoints` требует, чтобы точка входа была `ocean` с профилем.
- `.dockerignore` в `apps/cli`.
- Cookbook `deploying-remote-host.md:69–85` (+ `.zh.md`, + `.i18n.yaml`): заменить «local image» на имя образа и инструкцию сборки.
- Smoke-тест по образцу `scripts/verify-ssh-helper-ssh.ts` (единственный существующий Dockerfile в репозитории и его прогон): `docker build`, `docker run`, ожидание строки `ocean serve:` в логе.
- CI: job в `ocean-package-linux.yml` — build + smoke + `upload-artifact`; публикация в GHCR **не входит**: `assertIsolated` в [ocean-verification-workflow.spec.ts:45–67](/Users/ryltsevmg-air/Project/Ocean/scripts/ocean-verification-workflow.spec.ts#L45-L67) требует read-права и запрещает `secrets.`/`publish`/`gh release`. Новый workflow-файл потребовал бы правки закреплённого списка на строке 73; job в существующем файле — нет.

**Проверка.** `docker build` локально; smoke-тест; `pnpm run verify-application-entrypoints`; `pnpm run doc-sync` для cookbook.

**Критерий приёмки.** При наличии registry с пакетом собрать локальный образ, подтвердить запуск от не-root и доступность listener по HTTP; проверка подключения устройства и публикация образа — отдельные задачи. На этой машине Docker отсутствует, поэтому реальная сборка и запуск пока не подтверждены.

**Не входит.** Публикация в GHCR и тег `latest`: нужны `packages: write` и токен, что запрещено правилами workflows; выполняется вручную (решение 3).

## B. Вторая волна — приоритеты, без разбивки на задачи

- **B1. Системные уведомления Desktop — проектирование.** Пользователь выбрал новые approval, вопросы, plan-review и остановку работающей сессии, только когда окно скрыто или не в фокусе. Текст нейтрален; клик открывает доступную сессию или показывает окно. Обычный Web отложен, срок действия уведомления — 10 минут. Независимое ревью выявило: `completionUnread` не работает для активной mainView; клиентские snapshots не дают надёжной baseline после reconnect; принадлежащий приложению renderer сам по себе не удостоверяет событие и способен подделать нативное уведомление. Для выбранного расширения протокола нужно сначала спроектировать Host-owned baseline/status и источник взаимодействий, независимое подтверждение для Desktop main, права, reconnect и безопасную навигацию. Начальный снимок не должен порождать уведомления о ранее ожидающих запросах. AgentRegistry публикует entry до announce и удаляет его при rollback без disposed; при обычном teardown Agent может стать idle до удаления. Для корректного потока нужны owner-инвалидация и явная семантика снятия Agent, а также обновление прав доступа. Пользователь согласовал новый пассивный Remote stream в `sessions:read` и внутреннюю проверку прав в общей очереди непосредственно перед отправкой; при изменении прав новое поколение начинает с молчаливого снимка. Код защищённого потока ещё не написан. Пробная реализация guard удалена после реального теста: при закрытии фабрики первый observer увидел одно guard-значение открытым, другое закрытым. Проверка `fiber.uid/state` может помочь для прямого закрытия, но не доказана при отключении зависимости и root restart; опираться на задержку или порядок callbacks нельзя. Публичный `cancel({kind: 'disposed'})` не обязательно уничтожает Agent: пользователь выбрал считать такую отмену обычной остановкой, если lifecycle ещё жив; последующий запуск остаётся наблюдаемым. Старые сторонние агенты без opt-in не должны порождать stop-уведомления (решение пользователя). Gateway pending waterfall нельзя использовать как пассивный observer: подписчик влияет на доставку и settlement, поэтому нужен отдельный read-only поток минимальных метаданных. Подготовительный Host-срез добавляет для `session/observeState` инвалидацию изменения pending и синхронную revision на активного подписчика; это ещё не поток системных уведомлений. Проверены targeted 120/120, Loader Host composition 1/1, build:artifacts 8/8, build:check 2/2 и doc-quick 19/19. Достоверность native события renderer не удостоверяет; Desktop main должен получать его по авторизованному каналу Host. Простой таймер присутствия не используется. Прототип renderer IPC удалён после ревью безопасности; выпуск не проверен. Пользователь согласовал baseline всех доступных работающих сессий и поток актуальных состояний: быстрые переходы и события во время разрыва могут пропускаться, переподключение не создаёт ложных остановок; освобождение агента и закрытие Host не считаются остановкой для уведомления.
- **B2. `session-log-deepseek`: выключен по умолчанию в исходном checkout.** Явные настройки сохраняются; включение описано в [upgrade guide](/Users/ryltsevmg-air/Project/Ocean/docs/upgrade-guide/v1.1.3/session-log-deepseek-default-off/guide.md). Текущая установленная версия Desktop — другая сборка, поэтому эта правка ещё не означает изменения её работающего профиля.
- **B3. Дочерние пресеты с `description`.** Поставляемые пресеты `standard`/`ptc`/`minimal`/`cordis` объявлены только с `id`/`order`/`plugins`; тексты для модели на Host нет, клиентские словари расходятся между локалями (minimal: en/zh говорят «терминал + чтение изображений + компакция», остальные — «только терминал»). Зависит от A2.
- **B4. MCP-сервер над сессиями Ocean.** Сегодня только клиент ([mcp/README.md:12](/Users/ryltsevmg-air/Project/Ocean/packages/mcp/README.md#L12)). Новый app-bundle рядом с `acp-app` поверх `api/session-controller`; loopback-адрес с `?callerAgentId=`, токен при заданном пароле.
- **B5. Многоходовые внешние агенты.** Начать с Codex `app-server`: `thread/start`, `turn/steer`, `turn/interrupt`, запросы одобрения уже есть в протоколе, который использует `subagent-codex`. Не делать их сессиями верхнего уровня: переписка уйдёт в чужой CLI и нарушится «Model-visible ⟺ logged».
- **B6. Терминалы, переживающие перезапуск Host.** Сегодня переживают только перезагрузку страницы ([terminal-controller:100](/Users/ryltsevmg-air/Project/Ocean/packages/api/terminal-controller/README.md#L100)).

QR-код для телефонного подключения **не нужен как задача**: `ocean remote-device pair --qr` уже печатает QR ([apps/cli/README.md:33](/Users/ryltsevmg-air/Project/Ocean/apps/cli/README.md#L33)). Я ошибся в предыдущем анализе, назвав QR пробелом.

## C. Принятые решения

1. **Уведомления (B1).** Показывать только когда окно Ocean скрыто или не в фокусе. Когда пользователь в приложении, сайдбар уже показывает статус другой сессии, и уведомление будет шуметь. Условие в main: `!mainWindow.isFocused() || !isVisible`.
2. **Имя ветки (A4).** Отложено по решению пользователя: остаётся существующее имя по id; менять формат сессий ради LLM-слага в этой волне не будем.
3. **Docker (A5).** Build + smoke + артефакт в CI; публикация в GHCR — ручной шаг владельца. Автопубликация потребовала бы `packages: write` и токен в workflow, что запрещено `assertIsolated`.
4. **`session-log-deepseek` (B2).** Выключить по умолчанию. Выносится в отдельную задачу второй волны с upgrade guide; в первую волну не входит.
5. **Подготовка worktree (A3).** Оба поведения выключены по умолчанию: `copyIncluded` и `projectCommands` в конфигурации сервиса. Обоснование — в разделе A3: закоммиченный файл проекта не доказывает доверия. Явное подтверждение через `ctx.userApproval` — отдельная задача.
6. **Реестр для Docker (A5).** Пакет `@ocean/ocean` не опубликован в публичный npm, а `registry.npm.harnessment.com` недоступен из этой среды. Dockerfile получает `ARG NPM_REGISTRY` (по умолчанию публичный npm); job CI остаётся ручным и падает с E404 до публикации — это ожидаемое поведение, а не дефект. Публикация — ручной шаг владельца.

### Рабочая отметка: граница проверки уведомлений

Тестовая сборка поставлена отдельно: `~/Applications/Ocean 1.1.3 Test.app` (1.1.3-test.20261130.1), установленный 1.1.2 в `/Applications` не изменялся. Запустить её одновременно с работающим приложением нельзя: у обеих сборок один `CFBundleIdentifier` (`app.ocean.chat`) и один single-instance lock, поэтому тестовый процесс сразу завершается. Значит показ системных уведомлений на реальной ОС в этой сессии не наблюдался: это требует закрыть работающее приложение (а с ним и текущую сессию). Проверка отложена до момента, когда приложение можно закрыть; порядок: выйти из установленного Ocean, запустить `~/Applications/Ocean 1.1.3 Test.app`, свернуть окно и вызвать approval или вопрос.

### Рабочая отметка: визуальная проверка диалога

Диалог обратной связи снят из собранного интерфейса (`1.1.3-test.20261130.1`) в реальном Chromium для английской и русской локалей: заголовок, категории, поле ввода и постоянная строка «Отзыв сохраняется в сессии…» видны без фокуса и связаны с полем через `aria-describedby` — это и было исправление i18n. Скриншоты: [`feedback-dialog-en.png`](assets/feedback-dialog-en.png), [`feedback-dialog-ru.png`](assets/feedback-dialog-ru.png). Отдельно в живой вкладке пользователь отправил сообщение и получил ответ — интерфейс из тестовой сборки работает.

### Рабочая отметка: как обновляется работающий Ocean

Работающий GUI — установленный `/Applications/Ocean.app` версии 1.1.2; правки исходников его не меняют. Обновить его можно только новой сборкой и установкой: `apps/desktop/packaging/README.md` требует до каждого запуска упаковки подтвердить точную полную версию, установка отделена от упаковки, публикация — ещё одна явная операция. Альтернатива для проверки исходников — запуск из checkout (`pnpm run dev:desktop` или `start:desktop`), но он использует тот же профиль `desktop` и может писать его runtime-состояние, поэтому без отдельного согласия не запускался. Независимая проверка исходного среза ограничена сборкой артефактов, проверкой типов и тестами в checkout.

### Рабочая отметка: фактическая настройка профиля

Активный профиль `desktop` собирается из списка `ocean.profile.bundles` в `package.json` профиля; первым идёт `@ocean/ocean-base`. Этот бандл монтирует `session-log-deepseek` без секции `config` (`packages/bundle/base/cordis.patch.yml:43–44`), поэтому действуют значения схемы. В `~/.ocean/profiles/desktop/cordis.patch.yml` нет ни одного упоминания `session-log-deepseek`, то есть профиль его не переопределяет. Установленное приложение — 1.1.2 (по `Info.plist`), а собранное дерево в `apps/desktop/.desktop-build/targets/mac-arm64/ocean/node_modules/@ocean/ocean-session-log-deepseek/lib/index.js` содержит `enabled: z.boolean().default(true)`. Вывод: в работающем профиле плагин фактически **включён**; наш исходный срез с `default(false)` относится к 1.1.3 и на установленное приложение и профиль не влияет. Ограничение: содержимое `app.asar` напрямую не читалось, версия пакета сверена по собранному дереву.

### Рабочая отметка: права устройств

В `Connection` подготовлена проверка scopes конкретного Peer; `RemoteAccess` передаёт Peer политикам и прошёл независимое ревью. Прошли 372 теста Connection и 53 теста RemoteAccess. Срез Gateway прошёл повторное ревью, включая очистку pending при исключении поставщика Connection: автор сообщил 340 профильных тестов, независимый прогон пяти файлов прошёл 258/258, сборка артефактов — 8/8 и проверка типов — 2/2 после последнего изменения source. Каталог и документационные проверки актуальны. Гейт зависимостей после исправления Gateway всё ещё указывает на отсутствующую devDependency в неизменённом `ui-settings-models`; её импорт и отсутствие в manifest уже присутствуют в HEAD. Ни один из этих срезов не доказывает защищённую передачу после постановки кадра в очередь; также остаётся окно асинхронного выхода или внешней перепроверки credentials.

Пользователь согласовал для удалённых устройств разделение взаимодействий: list и доставка через `$events` требуют `sessions:read`, ответ и `$events/result` — `sessions:write`; также согласовано расширение внутреннего Host API `RemoteAccess` для конкретного Peer без изменения wire. `task-87` проверена в пределах авторизации до извлечения кадра; upgrade guide сверен с этим срезом. `remoteAccess/follow` получил локальную ревизию и ошибку `remote-access/snapshot-unstable` после 16 нестабильных вычислений; подготовлено руководство миграции. Реальный тест WebSocket подтвердил исходный grant и затем нейтральный terminal frame с этим кодом; он не является end-to-end проверкой состояния браузерного клиента. Поток прав и WebSocket прошли независимый прогон 65/65, агрегатная проверка типов — 2/2. Ни одно из изменений не защищает уже ожидающий отправки кадр в socket mux. Уведомления B1 ещё не реализованы. Пользователь согласовал порядок: сначала уведомления об approval и вопросах (plan-review приходит тем же запросом), остановка сессии отложена до появления надёжного источника. Готов изолированный Desktop-модуль `apps/desktop/src/session-notifications.ts` с молчаливым baseline, дедупом, 10-минутным окном и очисткой; 28 его тестов проходят. Host-поток `pendingInteractions/observe` реализован в `session-controller` со strict Typert descriptor, Host-only inventory API остался в Gateway. Он подключён в Desktop main: локальный Host и каждый удалённый `RemoteConnection` получают отдельного потребителя, остановка идёт до закрытия Host, уведомление показывает только `Notification` вне фокуса любого окна. Проверки: build 8/8, typecheck 2/2, docs 19/19, `main-startup` 228/228, focused-наборы 363 и 23, built e2e 1/1. В установленном приложении и на реальной ОС поведение не наблюдалось; stop-уведомления не реализованы; pre-send проверка после постановки кадра в очередь сокета остаётся ограничением.

## D. Порядок исполнения

| Задача | Репозиторий | Оценка | Зависит |
|---|---|---|---|
| A1 скиллы | ocean-plugins | 1–2 дня | — |
| A2 описания пресетов | Ocean | 2–3 дня | — |
| A3 подготовка worktree | ocean-plugins | 3–4 дня | — |
| A4 имя ветки | ocean-plugins | 2–3 дня | A3 |
| A5 Docker | Ocean | 1–2 дня | — |

Оценки грубые, по числу файлов из разведок. Каждая задача — отдельная ветка и PR по жизненному циклу соответствующего репозитория. Начинать с A1 и A2 параллельно: они в разных репозиториях и не пересекаются.

## E. Перенос работы на Linux

Всё, что вошло в `main`, переносится обычным клоном: `git clone git@github.com:Ryltsevmg/Ocean.git` и `git switch main`; PR #140 в `main`. Этот план и скриншоты лежат в ветке `notes/paseo-adoption-2026-11-29` (в `reports/`), чтобы переехать вместе с репозиторием:

```sh
git fetch origin notes/paseo-adoption-2026-11-29
git show notes/paseo-adoption-2026-11-29:reports/paseo-adoption-plan-2026-11-29.md > /tmp/plan.md
git checkout notes/paseo-adoption-2026-11-29 -- reports/
```

На Linux нужны Node.js 24.9+ (CI использует 26.13.0), `corepack enable` и `pnpm install`; проверка готовности — `pnpm run typecheck`, затем `pnpm run build`. Профиль `~/.ocean` на новой машине свой: ключи, пароль и устройства нужно настроить заново. Тестовая macOS-сборка и её DMG не переносятся; Linux-сборка Desktop — `pnpm --dir apps/desktop run package:linux:x64` (или `package:linux:arm64`), либо `package:linux:x64:dir` для распакованного каталога.

Проверка системных уведомлений на Linux проще: установленное приложение там другое, конфликт single-instance с текущей сессией отсутствует. Достаточно запустить сборку, свернуть окно и вызвать approval или вопрос.
