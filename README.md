# Single-vendor e-commerce API

NestJS modular monolith: Prisma, PostgreSQL, Redis, BullMQ, Stripe.

## Quick start

```bash
cp .env.example .env
# Start infra
docker compose up -d postgres redis minio minio-init
npm install
npx prisma migrate deploy
npm run start:dev
# Separate terminal: workers only (do not run processors in the API process)
npm run start:worker:dev
```

- API: `http://localhost:3000/api/v1`
- Swagger: `http://localhost:3000/api/docs` (disable with `SWAGGER_ENABLED=false`)
- Spec / agent brief: [`docs/MASTER_PROMPT.md`](docs/MASTER_PROMPT.md)

## Scripts

| Script | Purpose |
|---|---|
| `npm run start:dev` | API watch mode (enqueue only) |
| `npm run start:worker:dev` | BullMQ worker (consumes email/order/notification/maintenance) |
| `npm run prisma:migrate` | Dev migrations |
| `npm run prisma:deploy` | Apply migrations (CI / Docker `migrate` service) |
| `npm run prisma:seed` | Bootstrap admin + sample catalog |
| `npm test` | Unit tests |
| `npm run test:e2e` | Critical-path e2e (needs Postgres + Redis) |

## Production / scale notes

- **Migrations**: Docker Compose runs a one-shot `migrate` service (`prisma migrate deploy`). The API container does **not** migrate on boot: it only runs `node dist/main.js`.
- **Deploy target**: local Compose is for development. For a staging/prod-shaped stack use `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build` with a real `.env` (Resend, strong JWT secrets, private MinIO). Do not publish Postgres/Redis/MinIO ports publicly.
- **API vs worker**: Processors live in `JobsConsumerModule` (worker). The API imports `JobsProducerModule` / `JobsModule` and only enqueues jobs.
- **Throttling**: Rate limits use Redis storage so replicas share counters.
- **Prisma pool / PgBouncer**: Prefer `DATABASE_URL=...?connection_limit=10`. With PgBouncer in transaction mode, keep Prisma connection_limit low per replica.
- **Email**: `EMAIL_PROVIDER=log|resend`. Set `FRONTEND_URL` for clickable verify/reset/change-email links. For Resend set `RESEND_API_KEY` and `EMAIL_FROM`.
- **Ready probe**: `/health/ready` checks Postgres, Redis, and BullMQ queues.
- **APM**: set `SENTRY_DSN` to enable error-tracking hooks (install `@sentry/node` for full APM).
- **Money**: Tax-inclusive B2C: `total = merchandise − discount + shipping`; `taxAmount` is informational.
- **Security**: Opaque refresh tokens; access JWTs require `typ: 'access'` + `jti` and are generation-revoked on logout/password change. Access/refresh secrets must differ; production rejects placeholder JWT secrets. Redis in Compose uses `--requirepass` (see `REDIS_URL`). Email verification is required before login. Stripe webhooks skip throttling and auto-refund charges after cancel. Set `TRUST_PROXY=true` behind a reverse proxy. `SWAGGER_ENABLED` defaults off in production.
- **Media**: Presigned PUT uploads; set `S3_PRIVATE_READS=true` for signed GET reads (`GET /api/v1/media/products/:file`).
- **Local infra**: Compose binds DB/Redis/MinIO to `127.0.0.1` with weak passwords for local-dev only.

## Notes

- Initialize git **inside this folder** only (already done if `.git` exists here). Do not commit into a parent home-directory repo.
- Every product must have at least one `ProductVariant` (default for simple products).
- Inventory lives on variants; checkout reserves stock until payment webhook or TTL expiry.
- Coupons are applied at checkout but **redeemed only when payment succeeds**.
