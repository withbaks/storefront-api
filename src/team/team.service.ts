import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Prisma,
  Role,
  TeamMemberStatus,
  UserStatus,
} from '@prisma/client';
import * as argon2 from 'argon2';
import { AccessDenylistService } from '../auth/access-denylist.service';
import {
  generateOpaqueToken,
  hashToken,
  normalizeEmail,
} from '../auth/utils/token.util';
import { AuditService } from '../admin/audit.service';
import { OffsetPaginationQueryDto } from '../common/dto/pagination.dto';
import { Env } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import { JobsService } from '../jobs/jobs.service';
import {
  ALL_PERMISSION_CODES,
  EDITOR_PERMISSION_CODES,
  PERMISSION_CATALOG,
  SYSTEM_ROLE_SLUGS,
  VIEWER_PERMISSION_CODES,
} from './permissions.catalog';
import {
  AcceptTeamInviteDto,
  CreateTeamInvitationDto,
  CreateTeamRoleDto,
  TeamMemberActivityQueryDto,
  UpdateTeamMemberRoleDto,
  UpdateTeamRoleDto,
} from './dto/team.dto';

const memberInclude = {
  user: {
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      role: true,
      status: true,
      emailVerifiedAt: true,
      createdAt: true,
    },
  },
  teamRole: {
    include: {
      permissions: { select: { id: true, code: true, name: true } },
    },
  },
  invitedBy: {
    select: { id: true, email: true, firstName: true, lastName: true },
  },
} satisfies Prisma.TeamMemberInclude;

const roleInclude = {
  permissions: { select: { id: true, code: true, name: true, description: true } },
  _count: { select: { members: true } },
} satisfies Prisma.TeamRoleInclude;

@Injectable()
export class TeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
    private readonly denylist: AccessDenylistService,
  ) {}

  // ── Bootstrap / seed helpers ───────────────────────────────────────────────

  async ensurePermissionCatalog(): Promise<Map<string, string>> {
    const codeToId = new Map<string, string>();
    for (const def of PERMISSION_CATALOG) {
      const row = await this.prisma.permission.upsert({
        where: { code: def.code },
        update: { name: def.name, description: def.description },
        create: {
          code: def.code,
          name: def.name,
          description: def.description,
        },
      });
      codeToId.set(row.code, row.id);
    }
    return codeToId;
  }

  async ensureDefaultRoles(codeToId: Map<string, string>) {
    const connectAll = ALL_PERMISSION_CODES.map((code) => ({ id: codeToId.get(code)! }));
    const connectEditor = EDITOR_PERMISSION_CODES.map((code) => ({
      id: codeToId.get(code)!,
    }));
    const connectViewer = VIEWER_PERMISSION_CODES.map((code) => ({
      id: codeToId.get(code)!,
    }));

    const admin = await this.upsertSystemRole(
      SYSTEM_ROLE_SLUGS.ADMIN,
      'Admin',
      'Full access to all admin features',
      connectAll,
    );
    await this.upsertSystemRole(
      SYSTEM_ROLE_SLUGS.EDITOR,
      'Editor',
      'Manage catalog, orders, and related content',
      connectEditor,
    );
    await this.upsertSystemRole(
      SYSTEM_ROLE_SLUGS.VIEWER,
      'Viewer',
      'Read-only access to admin features',
      connectViewer,
    );
    return admin;
  }

  private async upsertSystemRole(
    slug: string,
    name: string,
    description: string,
    permissionConnect: Array<{ id: string }>,
  ) {
    const existing = await this.prisma.teamRole.findUnique({ where: { slug } });
    if (existing) {
      return this.prisma.teamRole.update({
        where: { id: existing.id },
        data: {
          name,
          description,
          isSystem: true,
          permissions: { set: permissionConnect },
        },
        include: roleInclude,
      });
    }
    return this.prisma.teamRole.create({
      data: {
        name,
        slug,
        description,
        isSystem: true,
        permissions: { connect: permissionConnect },
      },
      include: roleInclude,
    });
  }

  async backfillAdminMembers(adminRoleId: string) {
    const admins = await this.prisma.user.findMany({
      where: { role: Role.ADMIN, deletedAt: null },
      select: { id: true },
    });
    for (const admin of admins) {
      await this.prisma.teamMember.upsert({
        where: { userId: admin.id },
        update: {},
        create: {
          userId: admin.id,
          teamRoleId: adminRoleId,
          status: TeamMemberStatus.ACTIVE,
        },
      });
    }
  }

  // ── Permissions ────────────────────────────────────────────────────────────

  listPermissions() {
    return this.prisma.permission.findMany({
      orderBy: { code: 'asc' },
    });
  }

  // ── Roles ──────────────────────────────────────────────────────────────────

  listRoles() {
    return this.prisma.teamRole.findMany({
      include: roleInclude,
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    });
  }

  async getRole(id: string) {
    const role = await this.prisma.teamRole.findUnique({
      where: { id },
      include: roleInclude,
    });
    if (!role) {
      throw new NotFoundException({ code: 'ROLE_NOT_FOUND', message: 'Role not found' });
    }
    return role;
  }

  async createRole(dto: CreateTeamRoleDto, actorUserId: string, meta?: AuditMeta) {
    const slug = this.slugify(dto.slug ?? dto.name);
    if (Object.values(SYSTEM_ROLE_SLUGS).includes(slug as (typeof SYSTEM_ROLE_SLUGS)[keyof typeof SYSTEM_ROLE_SLUGS])) {
      throw new BadRequestException({
        code: 'RESERVED_ROLE_SLUG',
        message: 'That role slug is reserved for a system role',
      });
    }
    const permissionIds = await this.resolvePermissionCodes(dto.permissionCodes);
    try {
      const role = await this.prisma.teamRole.create({
        data: {
          name: dto.name.trim(),
          slug,
          description: dto.description?.trim() || null,
          isSystem: false,
          permissions: { connect: permissionIds.map((id) => ({ id })) },
        },
        include: roleInclude,
      });
      await this.audit.log({
        actorUserId,
        action: 'role.create',
        entityType: 'TeamRole',
        entityId: role.id,
        metadata: { slug: role.slug, permissionCodes: dto.permissionCodes },
        ...meta,
      });
      return role;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({
          code: 'ROLE_SLUG_EXISTS',
          message: 'A role with that slug already exists',
        });
      }
      throw err;
    }
  }

  async updateRole(
    id: string,
    dto: UpdateTeamRoleDto,
    actorUserId: string,
    meta?: AuditMeta,
  ) {
    const role = await this.getRole(id);
    if (role.slug === SYSTEM_ROLE_SLUGS.ADMIN) {
      throw new BadRequestException({
        code: 'SYSTEM_ROLE_LOCKED',
        message: 'The admin role cannot be modified',
      });
    }

    const data: Prisma.TeamRoleUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.description !== undefined) data.description = dto.description.trim() || null;

    if (dto.permissionCodes) {
      const permissionIds = await this.resolvePermissionCodes(dto.permissionCodes);
      data.permissions = { set: permissionIds.map((pid) => ({ id: pid })) };
    }

    const updated = await this.prisma.teamRole.update({
      where: { id },
      data,
      include: roleInclude,
    });
    await this.audit.log({
      actorUserId,
      action: 'role.update',
      entityType: 'TeamRole',
      entityId: id,
      metadata: {
        permissionCodes: dto.permissionCodes,
        name: dto.name,
      },
      ...meta,
    });
    return updated;
  }

  async deleteRole(id: string, actorUserId: string, meta?: AuditMeta) {
    const role = await this.getRole(id);
    if (role.isSystem) {
      throw new BadRequestException({
        code: 'SYSTEM_ROLE_LOCKED',
        message: 'System roles cannot be deleted',
      });
    }
    if (role._count.members > 0) {
      throw new BadRequestException({
        code: 'ROLE_IN_USE',
        message: 'Reassign members before deleting this role',
      });
    }
    await this.prisma.teamRole.delete({ where: { id } });
    await this.audit.log({
      actorUserId,
      action: 'role.delete',
      entityType: 'TeamRole',
      entityId: id,
      metadata: { slug: role.slug },
      ...meta,
    });
    return { deleted: true };
  }

  // ── Invitations ────────────────────────────────────────────────────────────

  listInvitations() {
    return this.prisma.teamInvitation.findMany({
      where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      include: {
        teamRole: { select: { id: true, name: true, slug: true } },
        invitedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createInvitation(
    dto: CreateTeamInvitationDto,
    actorUserId: string,
    meta?: AuditMeta,
  ) {
    const email = normalizeEmail(dto.email);
    const role = await this.getRole(dto.roleId);

    const existingMemberUser = await this.prisma.user.findFirst({
      where: { email, deletedAt: null },
      include: { teamMember: true },
    });
    if (existingMemberUser?.teamMember) {
      throw new ConflictException({
        code: 'ALREADY_TEAM_MEMBER',
        message: 'That user is already a team member',
      });
    }

    await this.prisma.teamInvitation.updateMany({
      where: { email, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    const rawToken = generateOpaqueToken();
    const ttlHours = this.config.get('TEAM_INVITE_TTL_HOURS', { infer: true });
    const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);

    const invitation = await this.prisma.teamInvitation.create({
      data: {
        email,
        tokenHash: hashToken(rawToken),
        teamRoleId: role.id,
        invitedByUserId: actorUserId,
        expiresAt,
      },
      include: {
        teamRole: { select: { id: true, name: true, slug: true } },
      },
    });

    await this.jobs.enqueueEmail({
      to: email,
      subject: 'You are invited to join the store team',
      template: 'team-invite',
      context: {
        token: rawToken,
        roleName: role.name,
        firstName: existingMemberUser?.firstName ?? '',
      },
    });

    await this.audit.log({
      actorUserId,
      action: 'team.invite',
      entityType: 'TeamInvitation',
      entityId: invitation.id,
      metadata: { email, roleId: role.id, roleSlug: role.slug },
      ...meta,
    });

    return invitation;
  }

  async revokeInvitation(id: string, actorUserId: string, meta?: AuditMeta) {
    const invitation = await this.prisma.teamInvitation.findUnique({ where: { id } });
    if (!invitation || invitation.revokedAt || invitation.acceptedAt) {
      throw new NotFoundException({
        code: 'INVITATION_NOT_FOUND',
        message: 'Invitation not found',
      });
    }
    const updated = await this.prisma.teamInvitation.update({
      where: { id },
      data: { revokedAt: new Date() },
    });
    await this.audit.log({
      actorUserId,
      action: 'team.invite_revoke',
      entityType: 'TeamInvitation',
      entityId: id,
      metadata: { email: invitation.email },
      ...meta,
    });
    return updated;
  }

  async acceptInvitation(dto: AcceptTeamInviteDto) {
    const tokenHash = hashToken(dto.token.trim());
    const invitation = await this.prisma.teamInvitation.findUnique({
      where: { tokenHash },
      include: { teamRole: true },
    });

    if (!invitation || invitation.revokedAt || invitation.acceptedAt) {
      throw new BadRequestException({
        code: 'INVALID_INVITATION',
        message: 'Invitation is invalid or has already been used',
      });
    }
    if (invitation.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException({
        code: 'INVITATION_EXPIRED',
        message: 'Invitation has expired',
      });
    }

    const email = invitation.email;
    const existing = await this.prisma.user.findFirst({
      where: { email, deletedAt: null },
      include: { teamMember: true },
    });

    if (existing?.teamMember) {
      throw new ConflictException({
        code: 'ALREADY_TEAM_MEMBER',
        message: 'You are already a team member',
      });
    }

    if (!existing && !dto.password) {
      throw new BadRequestException({
        code: 'PASSWORD_REQUIRED',
        message: 'Password is required to create your account',
      });
    }

    const member = await this.prisma.$transaction(async (tx) => {
      let userId: string;
      if (existing) {
        await tx.user.update({
          where: { id: existing.id },
          data: {
            role: Role.ADMIN,
            status: UserStatus.ACTIVE,
            emailVerifiedAt: existing.emailVerifiedAt ?? new Date(),
            ...(dto.firstName !== undefined ? { firstName: dto.firstName.trim() || null } : {}),
            ...(dto.lastName !== undefined ? { lastName: dto.lastName.trim() || null } : {}),
          },
        });
        userId = existing.id;
      } else {
        const passwordHash = await argon2.hash(dto.password!);
        const created = await tx.user.create({
          data: {
            email,
            passwordHash,
            firstName: dto.firstName?.trim() || null,
            lastName: dto.lastName?.trim() || null,
            role: Role.ADMIN,
            status: UserStatus.ACTIVE,
            emailVerifiedAt: new Date(),
            cart: { create: {} },
          },
        });
        userId = created.id;
      }

      const createdMember = await tx.teamMember.create({
        data: {
          userId,
          teamRoleId: invitation.teamRoleId,
          status: TeamMemberStatus.ACTIVE,
          invitedByUserId: invitation.invitedByUserId,
        },
        include: memberInclude,
      });

      await tx.teamInvitation.update({
        where: { id: invitation.id },
        data: { acceptedAt: new Date() },
      });

      return createdMember;
    });

    await this.audit.log({
      actorUserId: member.userId,
      action: 'team.accept',
      entityType: 'TeamMember',
      entityId: member.id,
      metadata: { invitationId: invitation.id, roleId: invitation.teamRoleId },
    });

    return member;
  }

  // ── Members ────────────────────────────────────────────────────────────────

  async listMembers(query: OffsetPaginationQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where = {};
    const [total, items] = await this.prisma.$transaction([
      this.prisma.teamMember.count({ where }),
      this.prisma.teamMember.findMany({
        where,
        include: memberInclude,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      items,
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async getMember(id: string) {
    const member = await this.prisma.teamMember.findUnique({
      where: { id },
      include: memberInclude,
    });
    if (!member) {
      throw new NotFoundException({
        code: 'TEAM_MEMBER_NOT_FOUND',
        message: 'Team member not found',
      });
    }
    return member;
  }

  async updateMemberRole(
    id: string,
    dto: UpdateTeamMemberRoleDto,
    actorUserId: string,
    meta?: AuditMeta,
  ) {
    const member = await this.getMember(id);
    const role = await this.getRole(dto.roleId);

    if (
      member.teamRole.slug === SYSTEM_ROLE_SLUGS.ADMIN &&
      role.slug !== SYSTEM_ROLE_SLUGS.ADMIN
    ) {
      await this.assertNotLastActiveAdmin(member.id);
    }

    const updated = await this.prisma.teamMember.update({
      where: { id },
      data: { teamRoleId: role.id },
      include: memberInclude,
    });

    await this.audit.log({
      actorUserId,
      action: 'team.member.update_role',
      entityType: 'TeamMember',
      entityId: id,
      metadata: { fromRoleId: member.teamRoleId, toRoleId: role.id },
      ...meta,
    });
    return updated;
  }

  async removeMember(id: string, actorUserId: string, meta?: AuditMeta) {
    const member = await this.getMember(id);
    if (member.userId === actorUserId) {
      throw new ForbiddenException({
        code: 'CANNOT_REMOVE_SELF',
        message: 'You cannot remove yourself from the team',
      });
    }
    if (member.teamRole.slug === SYSTEM_ROLE_SLUGS.ADMIN) {
      await this.assertNotLastActiveAdmin(member.id);
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.teamMember.delete({ where: { id } });
      await tx.user.update({
        where: { id: member.userId },
        data: { role: Role.CUSTOMER },
      });
      await tx.refreshToken.updateMany({
        where: { userId: member.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
    await this.denylist.bumpUserGeneration(member.userId);

    await this.audit.log({
      actorUserId,
      action: 'team.member.remove',
      entityType: 'TeamMember',
      entityId: id,
      metadata: { userId: member.userId },
      ...meta,
    });
    return { deleted: true };
  }

  async suspendMember(id: string, actorUserId: string, meta?: AuditMeta) {
    const member = await this.getMember(id);
    if (member.userId === actorUserId) {
      throw new ForbiddenException({
        code: 'CANNOT_SUSPEND_SELF',
        message: 'You cannot suspend yourself',
      });
    }
    if (member.status === TeamMemberStatus.SUSPENDED) {
      return member;
    }
    if (member.teamRole.slug === SYSTEM_ROLE_SLUGS.ADMIN) {
      await this.assertNotLastActiveAdmin(member.id);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.teamMember.update({
        where: { id },
        data: { status: TeamMemberStatus.SUSPENDED },
        include: memberInclude,
      });
      await tx.refreshToken.updateMany({
        where: { userId: member.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return row;
    });
    await this.denylist.bumpUserGeneration(member.userId);

    await this.audit.log({
      actorUserId,
      action: 'team.member.suspend',
      entityType: 'TeamMember',
      entityId: id,
      ...meta,
    });
    return updated;
  }

  async reactivateMember(id: string, actorUserId: string, meta?: AuditMeta) {
    const member = await this.getMember(id);
    if (member.status === TeamMemberStatus.ACTIVE) {
      return member;
    }
    const updated = await this.prisma.teamMember.update({
      where: { id },
      data: { status: TeamMemberStatus.ACTIVE },
      include: memberInclude,
    });
    await this.audit.log({
      actorUserId,
      action: 'team.member.reactivate',
      entityType: 'TeamMember',
      entityId: id,
      ...meta,
    });
    return updated;
  }

  memberActivity(id: string, query: TeamMemberActivityQueryDto) {
    return this.getMember(id).then((member) =>
      this.audit.list({
        ...query,
        actorUserId: member.userId,
      }),
    );
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private async resolvePermissionCodes(codes: string[]): Promise<string[]> {
    const unique = [...new Set(codes.map((c) => c.trim()).filter(Boolean))];
    if (unique.length === 0) {
      throw new BadRequestException({
        code: 'PERMISSIONS_REQUIRED',
        message: 'At least one permission is required',
      });
    }
    const rows = await this.prisma.permission.findMany({
      where: { code: { in: unique } },
      select: { id: true, code: true },
    });
    if (rows.length !== unique.length) {
      const found = new Set(rows.map((r) => r.code));
      const missing = unique.filter((c) => !found.has(c));
      throw new BadRequestException({
        code: 'UNKNOWN_PERMISSIONS',
        message: 'One or more permission codes are invalid',
        errors: missing,
      });
    }
    return rows.map((r) => r.id);
  }

  private async assertNotLastActiveAdmin(excludeMemberId: string) {
    const remaining = await this.prisma.teamMember.count({
      where: {
        id: { not: excludeMemberId },
        status: TeamMemberStatus.ACTIVE,
        teamRole: { slug: SYSTEM_ROLE_SLUGS.ADMIN },
      },
    });
    if (remaining === 0) {
      throw new BadRequestException({
        code: 'LAST_ADMIN_PROTECTED',
        message: 'Cannot modify or remove the last active admin',
      });
    }
  }

  private slugify(value: string): string {
    return value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 100);
  }
}

type AuditMeta = {
  ipAddress?: string;
  userAgent?: string;
};
