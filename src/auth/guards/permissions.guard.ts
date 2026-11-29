import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TeamMemberStatus } from '@prisma/client';
import { Request } from 'express';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { PrismaService } from '../../database/prisma.service';

type RequestWithPermissions = Request & {
  user?: AuthUser;
  teamPermissions?: string[];
};

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!required || required.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithPermissions>();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Authentication required',
      });
    }

    const member = await this.prisma.teamMember.findUnique({
      where: { userId: user.id },
      include: {
        teamRole: {
          include: {
            permissions: { select: { code: true } },
          },
        },
      },
    });

    if (!member) {
      throw new ForbiddenException({
        code: 'TEAM_MEMBERSHIP_REQUIRED',
        message: 'You must be a team member to access this resource',
      });
    }

    if (member.status === TeamMemberStatus.SUSPENDED) {
      throw new ForbiddenException({
        code: 'TEAM_MEMBER_SUSPENDED',
        message: 'Your team membership is suspended',
      });
    }

    const granted = new Set(member.teamRole.permissions.map((p) => p.code));
    request.teamPermissions = [...granted];

    const missing = required.filter((code) => !granted.has(code));
    if (missing.length > 0) {
      throw new ForbiddenException({
        code: 'INSUFFICIENT_PERMISSIONS',
        message: 'Insufficient permissions',
        errors: missing,
      });
    }

    return true;
  }
}
