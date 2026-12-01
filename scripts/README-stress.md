# Stress / load tooling (локально лише)

⚠️ **Ніколи не запускайте ці скрипти проти production.**  
Лише локальна БД (`docker compose`) або окремий staging з `STRESS_ALLOW_REMOTE=1`.

Скрипти відмовляються працювати, якщо `DATABASE_URL` / base URL схожі на prod (Supabase, Vercel тощо).

## Передумови

1. Локальний Postgres: `docker compose up -d`
2. Схема + базовий seed (вакансії + stages):

```bash
npm run db:push
npm run db:seed
```

3. Dev-сервер (для load-test): `npm run dev`
4. У `.env` — **локальний** `DATABASE_URL` (див. `.env.example`)

---

## 1. Seed фейкових кандидатів

Маркер: email `stress_<run>_<n>@stress.test`, ім’я `Stress Candidate <n>`.

```bash
# default --count=5000, createMany batches of 500
npx tsx scripts/seed-stress.ts

npx tsx scripts/seed-stress.ts --count=10000
```

Або через npm:

```bash
npm run stress:seed
npm run stress:seed -- --count=2000
```

Кандидати чіпляються до **існуючих** vacancies / pipeline stages + `CandidateApplication`.

---

## 2. Cleanup після тесту

Видаляє всіх з `@stress.test` і пов’язані записи (notes, applications, emails, …).

```bash
npx tsx scripts/cleanup-stress.ts
# або
npm run stress:cleanup
```

Завжди ганяйте cleanup після seed/load на shared staging.

---

## 3. Load test (20–50 concurrent, ~30s)

Потрібна **сесійна cookie** (увійдіть у локальний app → DevTools → Application → Cookies).

У `.env` додайте один з варіантів:

```bash
# повний Cookie header
LOAD_TEST_SESSION_COOKIE="next-auth.session-token=..."

# або лише токен
NEXTAUTH_SESSION_TOKEN="..."
# / next-auth.session-token=...
# / __Secure-next-auth.session-token=...  (https)
```

Опційно:

```bash
LOAD_TEST_BASE_URL="http://localhost:3000"
```

Запуск:

```bash
npx tsx scripts/load-test.ts
npx tsx scripts/load-test.ts --connections=40 --duration=30
npm run stress:load
```

Ендпоінти: `/api/candidates`, `/api/vacancies`, `/api/jobs`, `/api/stages`, `/api/recruiters`, `/api/analytics`.

У консолі: **RPS**, avg latency, **p95/p99**, лічильники **4xx/5xx**.

### Альтернатива: autocannon

```bash
# cookie з .env / браузера
export COOKIE='next-auth.session-token=YOUR_TOKEN'

npx autocannon -c 30 -d 30 -H "Cookie=$COOKIE" http://localhost:3000/api/candidates
npx autocannon -c 30 -d 30 -H "Cookie=$COOKIE" http://localhost:3000/api/vacancies
npx autocannon -c 30 -d 30 -H "Cookie=$COOKIE" http://localhost:3000/api/jobs
```

---

## Безпечний чеклист

| Крок | Дія |
|------|-----|
| 1 | Переконайтесь: `DATABASE_URL` → localhost Docker, не Supabase prod |
| 2 | `npm run db:seed` (якщо немає вакансій) |
| 3 | `npm run stress:seed` |
| 4 | `npm run dev` + cookie в `.env` |
| 5 | `npm run stress:load` |
| 6 | `npm run stress:cleanup` |

Override лише для **dedicated staging**:

```bash
STRESS_ALLOW_REMOTE=1 npx tsx scripts/seed-stress.ts
```

Production / shared live DB — **заборонено**.
