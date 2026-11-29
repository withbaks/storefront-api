import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Role, TeamMemberStatus } from '@prisma/client';
import { TeamService } from './team.service';
import { SYSTEM_ROLE_SLUGS } from './permissions.catalog';

jest.mock('argon2', () => ({
  hash: jest.fn().mockResolvedValue('hashed-password'),
}));

describe('TeamService', () => {
  const audit = { log: jest.fn(), list: jest.fn() };
  const jobs = { enqueueEmail: jest.fn() };
  const denylist = { bumpUserGeneration: jest.fn() };
  const config = {
    get: (key: string) => {
      if (key === 'TEAM_INVITE_TTL_HOURS') return 72;
      return undefined;
    },
  };

  function build(prismaOverrides: Record<string, unknown> = {}) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const prisma: any = {
      permission: {
        findMany: jest.fn(),
        upsert: jest.fn(),
      },
      teamRole: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      teamMember: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        upsert: jest.fn(),
      },
      teamInvitation: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      user: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      refreshToken: {
        updateMany: jest.fn(),
      },
      $transaction: jest.fn(async (fn: any) => {
        if (typeof fn === 'function') {
          return fn(prisma);
        }
        return Promise.all(fn);
      }),
      ...prismaOverrides,
    };

    const service = new TeamService(
      prisma as never,
      jobs as never,
      config as never,
      audit as never,
      denylist as never,
    );
    return { service, prisma };
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('createInvitation', () => {
    it('creates invitation and enqueues email', async () => {
      const { service, prisma } = build();
      (prisma.teamRole.findUnique as jest.Mock).mockResolvedValue({
        id: 'role1',
        name: 'Editor',
        slug: 'editor',
        permissions: [],
        _count: { members: 0 },
      });
      (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);
      (prisma.teamInvitation.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
      (prisma.teamInvitation.create as jest.Mock).mockResolvedValue({
        id: 'inv1',
        email: 'new@example.com',
        teamRole: { id: 'role1', name: 'Editor', slug: 'editor' },
      });

      const result = await service.createInvitation(
        { email: 'New@Example.com', roleId: 'role1' },
        'admin1',
      );

      expect(result.id).toBe('inv1');
      expect(jobs.enqueueEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'new@example.com',
          template: 'team-invite',
        }),
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'team.invite' }),
      );
    });

    it('rejects when user is already a team member', async () => {
      const { service, prisma } = build();
      (prisma.teamRole.findUnique as jest.Mock).mockResolvedValue({
        id: 'role1',
        name: 'Editor',
        slug: 'editor',
        permissions: [],
        _count: { members: 0 },
      });
      (prisma.user.findFirst as jest.Mock).mockResolvedValue({
        id: 'u1',
        teamMember: { id: 'm1' },
      });

      await expect(
        service.createInvitation({ email: 'a@b.com', roleId: 'role1' }, 'admin1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('acceptInvitation', () => {
    it('creates a new user and team membership', async () => {
      const { service, prisma } = build();
      (prisma.teamInvitation.findUnique as jest.Mock).mockResolvedValue({
        id: 'inv1',
        email: 'new@example.com',
        teamRoleId: 'role1',
        invitedByUserId: 'admin1',
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        acceptedAt: null,
        teamRole: { id: 'role1', slug: 'editor' },
      });
      (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);
      (prisma.user.create as jest.Mock).mockResolvedValue({ id: 'u-new' });
      (prisma.teamMember.create as jest.Mock).mockResolvedValue({
        id: 'm1',
        userId: 'u-new',
        teamRoleId: 'role1',
      });
      (prisma.teamInvitation.update as jest.Mock).mockResolvedValue({});

      const result = await service.acceptInvitation({
        token: 'raw-token',
        password: 'SecurePass1',
        firstName: 'Ada',
      });

      expect(result.userId).toBe('u-new');
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: 'new@example.com',
            role: Role.ADMIN,
          }),
        }),
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'team.accept' }),
      );
    });

    it('requires password for new accounts', async () => {
      const { service, prisma } = build();
      (prisma.teamInvitation.findUnique as jest.Mock).mockResolvedValue({
        id: 'inv1',
        email: 'new@example.com',
        teamRoleId: 'role1',
        invitedByUserId: 'admin1',
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        acceptedAt: null,
        teamRole: { id: 'role1' },
      });
      (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);

      await expect(service.acceptInvitation({ token: 'raw-token' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('deleteRole', () => {
    it('blocks deleting system roles', async () => {
      const { service, prisma } = build();
      (prisma.teamRole.findUnique as jest.Mock).mockResolvedValue({
        id: 'r1',
        slug: SYSTEM_ROLE_SLUGS.ADMIN,
        isSystem: true,
        permissions: [],
        _count: { members: 1 },
      });

      await expect(service.deleteRole('r1', 'admin1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('updateRole', () => {
    it('locks the admin system role', async () => {
      const { service, prisma } = build();
      (prisma.teamRole.findUnique as jest.Mock).mockResolvedValue({
        id: 'r1',
        slug: SYSTEM_ROLE_SLUGS.ADMIN,
        isSystem: true,
        permissions: [],
        _count: { members: 1 },
      });

      await expect(
        service.updateRole('r1', { name: 'Super' }, 'admin1'),
      ).rejects.toMatchObject({ response: { code: 'SYSTEM_ROLE_LOCKED' } });
    });
  });

  describe('suspendMember', () => {
    it('suspends and revokes sessions', async () => {
      const { service, prisma } = build();
      (prisma.teamMember.findUnique as jest.Mock).mockResolvedValue({
        id: 'm1',
        userId: 'u2',
        teamRoleId: 'role-editor',
        status: TeamMemberStatus.ACTIVE,
        teamRole: { slug: SYSTEM_ROLE_SLUGS.EDITOR, permissions: [] },
        user: { id: 'u2' },
      });
      (prisma.teamMember.update as jest.Mock).mockResolvedValue({
        id: 'm1',
        status: TeamMemberStatus.SUSPENDED,
      });
      (prisma.refreshToken.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

      await service.suspendMember('m1', 'admin1');

      expect(denylist.bumpUserGeneration).toHaveBeenCalledWith('u2');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'team.member.suspend' }),
      );
    });

    it('cannot suspend self', async () => {
      const { service, prisma } = build();
      (prisma.teamMember.findUnique as jest.Mock).mockResolvedValue({
        id: 'm1',
        userId: 'admin1',
        status: TeamMemberStatus.ACTIVE,
        teamRole: { slug: SYSTEM_ROLE_SLUGS.ADMIN, permissions: [] },
        user: { id: 'admin1' },
      });

      await expect(service.suspendMember('m1', 'admin1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('removeMember', () => {
    it('protects the last active admin', async () => {
      const { service, prisma } = build();
      (prisma.teamMember.findUnique as jest.Mock).mockResolvedValue({
        id: 'm1',
        userId: 'u2',
        status: TeamMemberStatus.ACTIVE,
        teamRole: { slug: SYSTEM_ROLE_SLUGS.ADMIN, permissions: [] },
        user: { id: 'u2' },
      });
      (prisma.teamMember.count as jest.Mock).mockResolvedValue(0);

      await expect(service.removeMember('m1', 'admin1')).rejects.toMatchObject({
        response: { code: 'LAST_ADMIN_PROTECTED' },
      });
    });
  });
});

describe('PermissionsGuard behavior via TeamService membership rules', () => {
  it('exports expected system role slugs', () => {
    expect(SYSTEM_ROLE_SLUGS.ADMIN).toBe('admin');
    expect(SYSTEM_ROLE_SLUGS.EDITOR).toBe('editor');
    expect(SYSTEM_ROLE_SLUGS.VIEWER).toBe('viewer');
  });
});
