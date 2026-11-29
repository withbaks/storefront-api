import { UserStatus } from '@prisma/client';
import * as argon2 from 'argon2';
import { AuthService } from './auth.service';

jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation(() => ({
    add: jest.fn(),
    close: jest.fn(),
  })),
}));

jest.mock('argon2', () => ({
  verify: jest.fn(),
  hash: jest.fn().mockResolvedValue('hashed'),
}));

describe('AuthService.login anti-enumeration', () => {
  const redis = { duplicate: jest.fn().mockReturnValue({}) };

  function build(user: Record<string, unknown> | null) {
    const prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue(user),
        findUnique: jest.fn(),
      },
      $transaction: jest.fn(),
    };
    const service = new AuthService(
      prisma as never,
      { signAsync: jest.fn().mockResolvedValue('jwt') } as never,
      {
        get: (k: string) => {
          const map: Record<string, string> = {
            JWT_ACCESS_SECRET: 'a'.repeat(32),
            JWT_REFRESH_SECRET: 'b'.repeat(32),
            JWT_ACCESS_TTL: '15m',
            JWT_REFRESH_TTL: '7d',
          };
          return map[k];
        },
      } as never,
      redis as never,
      {
        bumpUserGeneration: jest.fn().mockResolvedValue(1),
        getUserGeneration: jest.fn().mockResolvedValue(0),
        revoke: jest.fn(),
        isRevoked: jest.fn().mockResolvedValue(false),
      } as never,
    );
    return { service, prisma };
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns INVALID_CREDENTIALS for missing user (after verify attempt)', async () => {
    (argon2.verify as jest.Mock).mockResolvedValue(false);
    const { service } = build(null);
    await expect(
      service.login({ email: 'missing@example.com', password: 'Password1' }),
    ).rejects.toMatchObject({ response: { code: 'INVALID_CREDENTIALS' } });
    expect(argon2.verify).toHaveBeenCalled();
  });

  it('returns INVALID_CREDENTIALS for disabled user (not ACCOUNT_DISABLED)', async () => {
    (argon2.verify as jest.Mock).mockResolvedValue(true);
    const { service } = build({
      id: 'u1',
      email: 'a@b.com',
      passwordHash: 'hash',
      status: UserStatus.DISABLED,
      deletedAt: null,
      emailVerifiedAt: new Date(),
    });
    await expect(service.login({ email: 'a@b.com', password: 'Password1' })).rejects.toMatchObject({
      response: { code: 'INVALID_CREDENTIALS' },
    });
  });

  it('blocks unverified email after password check', async () => {
    (argon2.verify as jest.Mock).mockResolvedValue(true);
    const { service } = build({
      id: 'u1',
      email: 'a@b.com',
      passwordHash: 'hash',
      status: UserStatus.ACTIVE,
      deletedAt: null,
      emailVerifiedAt: null,
    });
    await expect(service.login({ email: 'a@b.com', password: 'Password1' })).rejects.toMatchObject({
      response: { code: 'EMAIL_NOT_VERIFIED' },
    });
  });
});
