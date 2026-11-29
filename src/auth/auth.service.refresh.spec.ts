import { UnauthorizedException } from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { AuthService } from './auth.service';
import * as tokenUtil from './utils/token.util';

jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation(() => ({
    add: jest.fn(),
    close: jest.fn(),
  })),
}));

jest.mock('./utils/token.util', () => ({
  hashToken: jest.fn((t: string) => `hash:${t}`),
  expiresAtFromTtl: jest.fn(() => new Date(Date.now() + 86_400_000)),
  generateOpaqueToken: jest.fn(() => 'opaque'),
  normalizeEmail: jest.fn((e: string) => e.toLowerCase()),
}));

describe('AuthService.refresh reuse family revoke', () => {
  const familyId = 'fam_1';
  const user = {
    id: 'user_1',
    email: 'a@b.com',
    role: 'CUSTOMER',
    status: UserStatus.ACTIVE,
    deletedAt: null,
    passwordHash: 'x',
    firstName: null,
    lastName: null,
    emailVerifiedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const redis = {
    duplicate: jest.fn().mockReturnValue({}),
  };

  function buildService(stored: Record<string, unknown> | null) {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const update = jest.fn().mockResolvedValue({});
    const findUnique = jest.fn().mockResolvedValue(stored);
    const create = jest.fn().mockResolvedValue({});
    const tx = {
      refreshToken: { findUnique, updateMany, update, create },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const jwtService = {
      signAsync: jest.fn().mockResolvedValue('signed-jwt'),
    };
    const config = {
      get: (key: string) => {
        const map: Record<string, string> = {
          JWT_ACCESS_SECRET: 'access-secret-min-32-characters!!',
          JWT_REFRESH_SECRET: 'refresh-secret-min-32-characters!',
          JWT_ACCESS_TTL: '15m',
          JWT_REFRESH_TTL: '7d',
        };
        return map[key];
      },
    };

    const service = new AuthService(
      prisma as never,
      jwtService as never,
      config as never,
      redis as never,
      {
        bumpUserGeneration: jest.fn().mockResolvedValue(1),
        getUserGeneration: jest.fn().mockResolvedValue(0),
        revoke: jest.fn(),
        isRevoked: jest.fn().mockResolvedValue(false),
      } as never,
    );

    return { service, updateMany, findUnique, prisma };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    (tokenUtil.hashToken as jest.Mock).mockImplementation((t: string) => `hash:${t}`);
  });

  it('revokes the entire family when a revoked token is reused', async () => {
    const { service, updateMany } = buildService({
      id: 'rt_old',
      tokenHash: 'hash:old',
      familyId,
      userId: user.id,
      revokedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      user,
    });

    await expect(service.refresh('old')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(updateMany).toHaveBeenCalledWith({
      where: { familyId, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('revokes family when conditional rotate loses the race', async () => {
    const updateMany = jest
      .fn()
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 2 });
    const findUnique = jest.fn().mockResolvedValue({
      id: 'rt_1',
      tokenHash: 'hash:live',
      familyId,
      userId: user.id,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user,
    });
    const tx = {
      refreshToken: {
        findUnique,
        updateMany,
        update: jest.fn(),
        create: jest.fn(),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const service = new AuthService(
      prisma as never,
      { signAsync: jest.fn() } as never,
      {
        get: () => '15m',
      } as never,
      redis as never,
      {
        bumpUserGeneration: jest.fn().mockResolvedValue(1),
        getUserGeneration: jest.fn().mockResolvedValue(0),
        revoke: jest.fn(),
        isRevoked: jest.fn().mockResolvedValue(false),
      } as never,
    );

    await expect(service.refresh('live')).rejects.toMatchObject({
      response: { code: 'REFRESH_TOKEN_REUSE' },
    });
    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(updateMany.mock.calls[1][0].where).toEqual({
      familyId,
      revokedAt: null,
    });
  });
});
