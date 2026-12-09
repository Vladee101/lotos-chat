# Инструкция администратора

## Управление пользователями

Откройте **«Администрирование» → «Пользователи»**.

### Создание сотрудника

1. Нажмите **«Создать пользователя»**.
2. Укажите имя, уникальный логин и временный пароль не менее 12 символов.
3. Оставьте роль **«Сотрудник»**, если пользователь не должен администрировать систему.
4. Передайте логин и пароль по защищённому каналу и попросите сотрудника сменить пароль после первого входа.

### Блокировка и восстановление

- **«Заблокировать»** отключает доступ и удаляет активные сессии пользователя. История его сообщений сохраняется.
- **«Восстановить»** снова разрешает вход с действующим паролем.
- **«Сбросить пароль»** задаёт новый временный пароль и завершает все активные сессии пользователя.
- Система не позволяет заблокировать или понизить роль последнего активного администратора.

## Архивирование чатов

Откройте **«Администрирование» → «Чаты договоров»** и нажмите **«Архивировать»** у нужного договора.

История сохраняется, но отправка, редактирование и удаление сообщений запрещаются для всех пользователей. Через интерфейс можно только архивировать чат: восстановление из архива не предусмотрено. Общий чат архивировать нельзя.

## Журнал действий

В разделе **«Администрирование» → «Журнал действий»** отображаются последние 100 записей:

- создание и изменение пользователей;
- смена пароля;
- архивирование чата;
- автор, объект и время действия.

Технические журналы приложения просматриваются на сервере. Каждый HTTP-запрос содержит `correlation_id` для поиска связанных ошибок. Пароли в журналы не записываются.

## Проверка состояния production

```bash
curl --noproxy '*' --fail --silent --show-error https://lotos-group.online/health
```

Ожидаемый ответ:

```json
{"status":"ok","database":"up"}
```

Состояние контейнеров и потребление ресурсов:

```bash
cd /opt/lotos-chat && docker compose -p lotos-chat --env-file .env -f app/compose.production.yaml ps
docker stats --no-stream lotos-chat-app lotos-postgres
```

Последние журналы приложения:

```bash
cd /opt/lotos-chat && docker compose -p lotos-chat --env-file .env -f app/compose.production.yaml logs --tail=100 app
```

Контейнерные журналы имеют ротацию: до трёх файлов по 10 МБ на контейнер.

## Резервное копирование

Ежедневно в **03:17** создаётся копия PostgreSQL. Файлы хранятся 30 дней в `/opt/lotos-chat/backups`. Внешнее хранилище пока не подключено, поэтому копии находятся только на этом сервере.

Создать копию вручную:

```bash
/usr/local/sbin/lotos-chat-backup
```

Проверить целостность последнего архива:

```bash
latest=$(ls -1t /opt/lotos-chat/backups/lotoschat-*.dump | head -n 1) && docker exec -i lotos-postgres pg_restore --list < "$latest" > /dev/null && printf 'Архив исправен: %s\n' "$latest"
```

### Проверка восстановления во временную базу

Перед началом убедитесь, что база `lotoschat_restore_check` не существует. Не используйте это имя для рабочих данных.

```bash
latest=$(ls -1t /opt/lotos-chat/backups/lotoschat-*.dump | head -n 1) && docker exec -i lotos-postgres createdb -U lotoschat lotoschat_restore_check && docker exec -i lotos-postgres pg_restore --exit-on-error --no-owner --no-privileges -U lotoschat -d lotoschat_restore_check < "$latest"
```

Проверить миграции и количество основных записей:

```bash
docker exec -i lotos-postgres psql -U lotoschat -d lotoschat_restore_check -c "SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM conversations) AS conversations, (SELECT count(*) FROM messages) AS messages, (SELECT count(*) FROM conversation_reads) AS read_markers;" -c "SELECT name FROM schema_migrations ORDER BY name;"
```

После сравнения с рабочей базой удалить только временную базу:

```bash
docker exec -i lotos-postgres dropdb -U lotoschat lotoschat_restore_check
```

Не выполняйте `pg_restore` в непустую рабочую базу. Аварийное восстановление production проводится в чистую базу во время запланированного простоя, после свежей резервной копии текущего состояния и проверки восстановленных данных.

## Обновление приложения

Перед обновлением автоматически создаётся резервная копия. Миграция выполняется до замены работающего контейнера:

```bash
cd /opt/lotos-chat && /usr/local/sbin/lotos-chat-backup && git -C app pull --ff-only && docker compose -p lotos-chat --env-file .env -f app/compose.production.yaml build app && docker compose -p lotos-chat --env-file .env -f app/compose.production.yaml run --rm --no-deps app node dist/server/db/migrate.js && docker compose -p lotos-chat --env-file .env -f app/compose.production.yaml up -d --wait --no-deps app
```

После обновления проверьте `/health`, вход пользователя, отправку сообщения и открытие существующего чата договора. История и идентификаторы существующих чатов не должны измениться.

## Основные ограничения MVP

- Все активные сотрудники видят все чаты договоров.
- Сотрудники редактируют и удаляют только собственные сообщения; администратор не изменяет чужие сообщения.
- Архивирование чата необратимо через интерфейс.
- Резервные копии пока не передаются во внешнее хранилище.
