# Teamwork for Ocean 1.1.8

English | [中文](README.zh.md)

Enable the local folder `extensions/teamwork` in Plugins. Choose «Командная работа» in a new chat. Existing sessions retain their preset. The coordinator enables the board unless you already chose a mode. The workspace build also initializes the board when switching a blank chat. Installed 1.1.8 requires a new session. After building, run `node extensions/teamwork/smoke.mjs --workspace` from the repository root.

Ask the analyst and architect for independent assessments, assign a reviewer and compare results on the board.

The coordinator selects from 13 hidden roles. All can read tasks, submit assigned work and review when assigned. Engineers and code reviewers also have Bash with the environment's permissions. Use separate directories for parallel writes. Task assignment does not create a worktree.

The macOS command below uses the installed Desktop with temporary sessions and offline scripted responses.

**Русский**

В разделе «Плагины» добавьте локальную папку extensions/teamwork и включите комплект. В новом чате выберите пресет «Командная работа» (teamwork-coordinator). Существующие сессии сохраняют свой пресет. Координатор включает общую доску при первом запуске, если пользователь ещё не выбрал режим. В рабочей сборке выбор координатора в пустом чате тоже включает доску. В установленном Ocean 1.1.8 для автоматического включения нужна новая сессия. Из корня репозитория после сборки выполните `node extensions/teamwork/smoke.mjs --workspace` для изолированной проверки.

Пример задания — «Поручи аналитику и архитектору независимо оценить варианты, назначь рецензента и сравни результаты на доске».

Координатор выбирает из 13 скрытых ролей. Все могут читать доску, представлять результат как исполнитель и проверять его как назначенный рецензент. Инженер и рецензент кода также получают bash с правами среды. Назначение задачи не создаёт отдельную рабочую копию. Перед параллельной записью разделите рабочие каталоги.

Проверка из корня репозитория на macOS использует установленный Desktop, временные сессии и детерминированные ответы без сети.

```sh
env -i PATH="$PATH" OCEAN_INSTALL_DIR=/Applications/Ocean.app/Contents/Resources/app.asar/ocean ELECTRON_RUN_AS_NODE=1 /Applications/Ocean.app/Contents/MacOS/Ocean extensions/teamwork/smoke.mjs
```
