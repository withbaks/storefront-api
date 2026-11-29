import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';

const hasInfra = Boolean(process.env.DATABASE_URL && process.env.REDIS_URL);

/**
 * Health smoke e2e — runs when DATABASE_URL and REDIS_URL are set.
 */
(hasInfra ? describe : describe.skip)('App health (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const { AppModule } = await import('../src/app.module');
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it('/api/v1/health/live (GET)', () => {
    return request(app.getHttpServer()).get('/api/v1/health/live').expect(200);
  });

  it('/api/v1/health/ready (GET)', () => {
    return request(app.getHttpServer()).get('/api/v1/health/ready').expect(200);
  });
});
