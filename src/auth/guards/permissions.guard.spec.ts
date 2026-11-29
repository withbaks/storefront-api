import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TeamMemberStatus } from '@prisma/client';
import { PermissionsGuard } from './permissions.guard';

describe('PermissionsGuard', () => {
  const reflector = {
    getAllAndOverride: jest.fn(),
  };
  const prisma = {
    teamMember: {
      findUnique: jest.fn(),
    },
  };

  function buildContext(user?: { id: string; email: string; role: string }) {
    const request: Record<string, unknown> = { user };
    return {
      switchToHttp: () => ({
        getRequest: () => request,
      }),
      getHandler: () => ({}),
      getClass: () => ({}),
      request,
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('allows when no permissions are required', async () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);
    const guard = new PermissionsGuard(reflector as unknown as Reflector, prisma as never);
    await expect(guard.canActivate(buildContext() as never)).resolves.toBe(true);
  });

  it('denies when membership is missing', async () => {
    reflector.getAllAndOverride.mockReturnValue(['products.read']);
    prisma.teamMember.findUnique.mockResolvedValue(null);
    const guard = new PermissionsGuard(reflector as unknown as Reflector, prisma as never);

    await expect(
      guard.canActivate(buildContext({ id: 'u1', email: 'a@b.com', role: 'ADMIN' }) as never),
    ).rejects.toMatchObject({ response: { code: 'TEAM_MEMBERSHIP_REQUIRED' } });
  });

  it('denies suspended members', async () => {
    reflector.getAllAndOverride.mockReturnValue(['products.read']);
    prisma.teamMember.findUnique.mockResolvedValue({
      status: TeamMemberStatus.SUSPENDED,
      teamRole: { permissions: [{ code: 'products.read' }] },
    });
    const guard = new PermissionsGuard(reflector as unknown as Reflector, prisma as never);

    await expect(
      guard.canActivate(buildContext({ id: 'u1', email: 'a@b.com', role: 'ADMIN' }) as never),
    ).rejects.toMatchObject({ response: { code: 'TEAM_MEMBER_SUSPENDED' } });
  });

  it('denies when a required permission is missing', async () => {
    reflector.getAllAndOverride.mockReturnValue(['products.write']);
    prisma.teamMember.findUnique.mockResolvedValue({
      status: TeamMemberStatus.ACTIVE,
      teamRole: { permissions: [{ code: 'products.read' }] },
    });
    const guard = new PermissionsGuard(reflector as unknown as Reflector, prisma as never);

    await expect(
      guard.canActivate(buildContext({ id: 'u1', email: 'a@b.com', role: 'ADMIN' }) as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows when all required permissions are present', async () => {
    reflector.getAllAndOverride.mockReturnValue(['products.read', 'products.write']);
    prisma.teamMember.findUnique.mockResolvedValue({
      status: TeamMemberStatus.ACTIVE,
      teamRole: {
        permissions: [{ code: 'products.read' }, { code: 'products.write' }],
      },
    });
    const guard = new PermissionsGuard(reflector as unknown as Reflector, prisma as never);
    const ctx = buildContext({ id: 'u1', email: 'a@b.com', role: 'ADMIN' });

    await expect(guard.canActivate(ctx as never)).resolves.toBe(true);
    expect(ctx.request.teamPermissions).toEqual(
      expect.arrayContaining(['products.read', 'products.write']),
    );
  });
});
