import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { UserStatus } from '@prisma/client';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { Env } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { AccessDenylistService } from '../access-denylist.service';

export type JwtPayload = {
  sub: string;
  email?: string;
  role?: string;
  typ?: string;
  jti?: string;
  gen?: number;
};

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService<Env, true>,
    private readonly prisma: PrismaService,
    private readonly denylist: AccessDenylistService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get('JWT_ACCESS_SECRET', { infer: true }),
      algorithms: ['HS256'],
    });
  }

  async validate(payload: JwtPayload): Promise<AuthUser> {
    if (!payload?.sub || payload.typ !== 'access' || !payload.jti) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Invalid access token',
      });
    }

    if (await this.denylist.isRevoked(payload.jti)) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Access token has been revoked',
      });
    }

    const gen = await this.denylist.getUserGeneration(payload.sub);
    if ((payload.gen ?? 0) < gen) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Access token has been revoked',
      });
    }

    const user = await this.prisma.user.findFirst({
      where: {
        id: payload.sub,
        deletedAt: null,
      },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
      },
    });

    if (!user || user.status === UserStatus.DISABLED) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Account is disabled or does not exist',
      });
    }

    return {
      id: user.id,
      email: user.email,
      role: user.role,
    };
  }
}
