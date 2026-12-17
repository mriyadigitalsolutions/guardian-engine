# Guardian engine

Движок, который слушает звонок пожилому человеку, распознаёт попытку мошенничества и ставит звонящего на паузу, пока решение не примет близкий человек. Этапы 1–6 плана: Twilio (звонки, расшифровка, SMS), Next.js на Vercel, Upstash Redis, Claude API.

## Как проходит звонок

1. Звонящий (A) набирает номер Twilio → `POST /api/voice/incoming`. A попадает в конференцию `call-<CallSid>` и слышит гудки, включается расшифровка его голоса.
2. Сервер звонит бабушке (B) с инструкцией войти в ту же конференцию (`/api/voice/twiml/join`).
3. Twilio присылает фразы A в `/api/transcription`. Каждая финальная фраза запускает движок риска (не чаще раза в 2 с на звонок).
4. Движок: правила (`lib/risk/rules.ts`) + Claude (`lib/risk/claude.ts`, таймаут 5 с) → политика (`lib/risk/policy.ts`).
5. HIGH (один раз за звонок): hold для A → после подтверждения от Twilio B слышит предупреждение и мягкую музыку → caregiver получает SMS со ссылкой `/d/<token>`.
6. Caregiver нажимает «End the call», «Talk to Maria» или «Reconnect». Нет ответа за 90 с — звонок мошенника завершается сам.

Страница оператора `/operator` (пароль `OPERATOR_PASSWORD`) показывает статусы, живую расшифровку, уровень риска с причинами, журнал событий и четыре кнопки: Hold caller, Warn, Reconnect, End. Статусы меняются только после события от Twilio; ошибки видны на странице.

## Структура

```
app/
  api/voice/incoming/route.ts        входящий звонок → TwiML (конференция + расшифровка), звонок B
  api/voice/status/route.ts          события конференции и звонка B, подтверждение действий
  api/voice/twiml/[action]/route.ts  join, warn, wait, wait-loop, ended, caregiver, музыка
  api/transcription/route.ts         текст от Twilio → Redis → движок риска
  api/decision/route.ts              страница решения: состояние и кнопки caregiver'а
  api/calls/[id]/route.ts            состояние звонка для оператора (id=current — последний)
  api/operator/action/route.ts       кнопки оператора
  operator/page.tsx                  страница оператора
  d/[token]/page.tsx                 страница решения caregiver'а (мобильная)
lib/
  twilio.ts      клиент, проверка подписи, TwiML
  state.ts       состояние в Redis (TTL сутки)
  calls.ts       hold / warn / reconnect / end
  decision.ts    действие при HIGH, решение caregiver'а, таймаут
  sms.ts         одноразовая ссылка (128 бит, 15 мин) и SMS
  voice.ts       тексты для телефонов (en / de), подсказки распознаванию
  risk/          правила, Claude, политика, оркестрация
proxy.ts         пароль для /operator и его API
public/audio/    гудки и музыка ожидания
tests/risk-cases.json   43 тестовых звонка (en, de, ru)
scripts/test-risk.ts    прогон движка риска
scripts/simulate.ts     прогон целого звонка без телефонов
```

## Запуск

```bash
npm install
cp .env.example .env.local   # заполнить
npm run dev
```

Проверки без телефонов и ключей:

```bash
npm run test:risk        # правила и политика на 43 звонках
npm run simulate         # весь сценарий: звонок, расшифровка, HIGH, hold, SMS, решение, таймаут
npm run test:risk:live   # плюс настоящий Claude, нужен ANTHROPIC_API_KEY
npm run typecheck && npm run lint && npm run build
```

`simulate` вызывает настоящие обработчики маршрутов, а Twilio и Redis заменяет записывающими заглушками.

## Деплой и настройка Twilio

1. Vercel: импортировать репозиторий, добавить переменные из `.env.example`, подключить Upstash Redis через Marketplace.
2. `PUBLIC_BASE_URL` — точный адрес деплоя (по нему проверяется подпись Twilio).
3. Twilio → Phone Numbers → номер → Voice Configuration → A call comes in → Webhook `https://<адрес>/api/voice/incoming`, HTTP POST.

## Решения, принятые по ходу

- ID звонка — CallSid звонящего.
- B входит в конференцию с `endConferenceOnExit=false`, чтобы его можно было вывести на предупреждение без обрыва звонка; если B кладёт трубку, сервер завершает и A.
- Таймаут 90 с работает без cron: проверяется при каждом цикле музыки у B (~12 с) и при каждом опросе страниц.
- Если Claude не ответил за 5 с или ключа нет, решают только правила (HIGH только при двух сильных сигналах), на странице оператора «Analysis unavailable».
- Если SMS не дошло, ссылка решения видна на странице оператора.
- Тексты для телефонов озвучиваются Twilio (Polly). Записанные MP3 подключаются переменными `*_AUDIO_URL`.
- Язык распознавания и голосовых сообщений задаётся `TRANSCRIPTION_LANGUAGE` (по умолчанию en-US). Правила работают сразу на всех языках (en, de, ru), потому что звонящий может переходить с языка на язык. SMS и страница решения на английском.
