import { UnauthorizedException } from '@nestjs/common';
import { JwtStrategy } from './strategies/jwt.strategy';

describe('JwtStrategy typ claim', () => {
  function build(payload: Record<string, unknown>) {
    const prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'u1',
          email: 'a@b.com',
          role: 'CUSTOMER',
          status: 'ACTIVE',
        }),
      },
    };
    const config = {
      get: () => 'access-secret-min-32-characters-here!!',
    };
    const denylist = {
      isRevoked: jest.fn().mockResolvedValue(false),
      getUserGeneration: jest.fn().mockResolvedValue(0),
      revoke: jest.fn(),
      bumpUserGeneration: jest.fn(),
    };
    const strategy = new JwtStrategy(config as never, prisma as never, denylist as never);
    return { strategy, prisma, payload, denylist };
  }

  it('rejects refresh-typed tokens used as Bearer access', async () => {
    const { strategy } = build({});
    await expect(
      strategy.validate({ sub: 'u1', typ: 'refresh', jti: 'j1' } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects tokens missing typ', async () => {
    const { strategy } = build({});
    await expect(strategy.validate({ sub: 'u1', jti: 'j1' } as never)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects tokens missing jti', async () => {
    const { strategy } = build({});
    await expect(strategy.validate({ sub: 'u1', typ: 'access' } as never)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('accepts typ=access with jti and loads user', async () => {
    const { strategy } = build({});
    await expect(
      strategy.validate({
        sub: 'u1',
        typ: 'access',
        jti: 'j1',
        gen: 0,
        email: 'a@b.com',
        role: 'CUSTOMER',
      }),
    ).resolves.toMatchObject({ id: 'u1', email: 'a@b.com' });
  });

  it('rejects denylisted jti', async () => {
    const { strategy, denylist } = build({});
    denylist.isRevoked.mockResolvedValue(true);
    await expect(
      strategy.validate({ sub: 'u1', typ: 'access', jti: 'revoked' } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
