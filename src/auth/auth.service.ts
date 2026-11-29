import {
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, User, UserStatus } from '@prisma/client';
import * as argon2 from 'argon2';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { v4 as uuidv4 } from 'uuid';
import { Env } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';
import { EMAIL_QUEUE, EmailJobPayload } from '../jobs/queue.constants';
import { InjectRedis } from '../jobs/redis.decorator';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import {
  expiresAtFromTtl,
  generateOpaqueToken,
  hashToken,
  normalizeEmail,
} from './utils/token.util';
import { AccessDenylistService } from './access-denylist.service';

type DbClient = Prisma.TransactionClient | PrismaService;
type SessionMeta = { userAgent?: string; ipAddress?: string };

export type PublicUser = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: User['role'];
  status: User['status'];
  emailVerifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: string;
};

export type AuthResult = {
  user: PublicUser;
  tokens: AuthTokens;
};

@Injectable()
export class AuthService implements OnModuleDestroy {
  private readonly logger = new Logger(AuthService.name);
  private readonly emailQueue: Queue<EmailJobPayload>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService<Env, true>,
    @InjectRedis() private readonly redis: Redis,
    private readonly denylist: AccessDenylistService,
  ) {
    this.emailQueue = new Queue<EmailJobPayload>(EMAIL_QUEUE, {
      connection: this.redis.duplicate(),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.emailQueue.close();
  }

  async register(dto: RegisterDto): Promise<{ message: string }> {
    const email = normalizeEmail(dto.email);
    const existing = await this.prisma.user.findUnique({ where: { email } });
    const message = 'If this email is available, a verification link has been sent';

    if (existing) {
      this.logger.warn({ email }, 'Register attempt for existing email');
      // Timing pad: still hash so response time is closer to the create path
      await argon2.hash(dto.password);
      return { message };
    }

    const passwordHash = await argon2.hash(dto.password);

    const user = await this.prisma.$transaction(async (tx) => {
      return tx.user.create({
        data: {
          email,
          passwordHash,
          firstName: dto.firstName?.trim() || null,
          lastName: dto.lastName?.trim() || null,
          cart: { create: {} },
        },
      });
    });

    await this.issueEmailVerification(user);
    return { message };
  }

  async login(dto: LoginDto): Promise<AuthResult> {
    const email = normalizeEmail(dto.email);
    const user = await this.prisma.user.findFirst({
      where: { email, deletedAt: null },
    });

    // Dummy hash for missing-user path (constant-time-ish vs real verify)
    const hash =
      user?.passwordHash ??
      '$argon2id$v=19$m=65536,t=3,p=4$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const valid = await argon2.verify(hash, dto.password).catch(() => false);

    if (!user || !valid || user.status === UserStatus.DISABLED) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    if (!user.emailVerifiedAt) {
      throw new UnauthorizedException({
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Verify your email before signing in',
      });
    }

    const tokens = await this.issueTokenPair(user);
    return { user: this.toPublicUser(user), tokens };
  }

  async refresh(
    refreshToken: string,
    meta?: { userAgent?: string; ipAddress?: string },
  ): Promise<AuthTokens> {
    const tokenHash = hashToken(refreshToken);

    return this.prisma.$transaction(async (tx) => {
      const stored = await tx.refreshToken.findUnique({
        where: { tokenHash },
        include: { user: true },
      });

      if (!stored) {
        throw new UnauthorizedException({
          code: 'INVALID_REFRESH_TOKEN',
          message: 'Invalid refresh token',
        });
      }

      // Reuse of a rotated/revoked token → revoke the entire family
      if (stored.revokedAt) {
        await tx.refreshToken.updateMany({
          where: { familyId: stored.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        this.logger.warn(
          { userId: stored.userId, familyId: stored.familyId },
          'Refresh token reuse detected; family revoked',
        );
        throw new UnauthorizedException({
          code: 'REFRESH_TOKEN_REUSE',
          message: 'Refresh token reuse detected; session revoked',
        });
      }

      if (stored.expiresAt.getTime() <= Date.now()) {
        await tx.refreshToken.update({
          where: { id: stored.id },
          data: { revokedAt: new Date() },
        });
        throw new UnauthorizedException({
          code: 'REFRESH_TOKEN_EXPIRED',
          message: 'Refresh token has expired',
        });
      }

      const { user } = stored;
      if (user.deletedAt || user.status === UserStatus.DISABLED || !user.emailVerifiedAt) {
        await tx.refreshToken.updateMany({
          where: { familyId: stored.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        throw new UnauthorizedException({
          code: 'UNAUTHORIZED',
          message: 'Account is not eligible for refresh',
        });
      }

      // Conditional revoke closes the TOCTOU race on concurrent refresh
      const revoked = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (revoked.count !== 1) {
        await tx.refreshToken.updateMany({
          where: { familyId: stored.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        throw new UnauthorizedException({
          code: 'REFRESH_TOKEN_REUSE',
          message: 'Refresh token reuse detected; session revoked',
        });
      }

      return this.issueTokenPair(user, stored.familyId, meta, tx);
    });
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    if (!user || user.status === UserStatus.DISABLED) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Account is disabled or does not exist',
      });
    }

    const valid = await argon2.verify(user.passwordHash, currentPassword);
    if (!valid) {
      throw new BadRequestException({
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect',
      });
    }

    const passwordHash = await argon2.hash(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { passwordHash } });
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
    await this.denylist.bumpUserGeneration(userId);

    return { message: 'Password updated; please sign in again' };
  }

  async listSessions(userId: string) {
    const tokens = await this.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        familyId: true,
        userAgent: true,
        ipAddress: true,
        createdAt: true,
        expiresAt: true,
      },
    });

    const byFamily = new Map<string, (typeof tokens)[number]>();
    for (const t of tokens) {
      if (!byFamily.has(t.familyId)) byFamily.set(t.familyId, t);
    }
    return [...byFamily.values()];
  }

  async revokeSession(userId: string, familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAllSessions(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.denylist.bumpUserGeneration(userId);
  }

  async requestEmailChange(
    userId: string,
    newEmailRaw: string,
    password: string,
  ): Promise<{ message: string }> {
    const newEmail = normalizeEmail(newEmailRaw);
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    if (!user || user.status === UserStatus.DISABLED) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Account is disabled or does not exist',
      });
    }

    const valid = await argon2.verify(user.passwordHash, password);
    if (!valid) {
      throw new BadRequestException({
        code: 'INVALID_PASSWORD',
        message: 'Password is incorrect',
      });
    }

    if (newEmail === user.email) {
      throw new BadRequestException({
        code: 'EMAIL_UNCHANGED',
        message: 'New email must differ from the current email',
      });
    }

    const taken = await this.prisma.user.findUnique({ where: { email: newEmail } });
    if (taken) {
      // Do not reveal that the target email is registered
      this.logger.warn({ userId, newEmail }, 'Email change target already registered');
      return {
        message: 'If the address is valid, a confirmation email has been sent',
      };
    }

    const rawToken = generateOpaqueToken();
    const tokenHash = hashToken(rawToken);
    const ttlHours = this.config.get('EMAIL_VERIFY_TTL_HOURS', { infer: true });
    const expiresAt = new Date(Date.now() + ttlHours * 60 * 60_000);

    await this.prisma.$transaction(async (tx) => {
      await tx.emailChangeToken.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.emailChangeToken.create({
        data: { userId, newEmail, tokenHash, expiresAt },
      });
    });

    await this.enqueueEmail({
      to: newEmail,
      subject: 'Confirm your new email',
      template: 'email-change',
      context: {
        token: rawToken,
        expiresAt: expiresAt.toISOString(),
        firstName: user.firstName,
      },
    });

    return {
      message: 'If the address is valid, a confirmation email has been sent',
    };
  }

  async confirmEmailChange(token: string): Promise<{ message: string }> {
    const tokenHash = hashToken(token);
    const stored = await this.prisma.emailChangeToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (
      !stored ||
      stored.usedAt ||
      stored.expiresAt.getTime() <= Date.now() ||
      stored.user.deletedAt
    ) {
      throw new BadRequestException({
        code: 'INVALID_EMAIL_CHANGE_TOKEN',
        message: 'Email change token is invalid or expired',
      });
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        const mark = await tx.emailChangeToken.updateMany({
          where: { id: stored.id, usedAt: null },
          data: { usedAt: new Date() },
        });
        if (mark.count !== 1) {
          throw new BadRequestException({
            code: 'INVALID_EMAIL_CHANGE_TOKEN',
            message: 'Email change token is invalid or expired',
          });
        }
        await tx.user.update({
          where: { id: stored.userId },
          data: { email: stored.newEmail, emailVerifiedAt: new Date() },
        });
        await tx.refreshToken.updateMany({
          where: { userId: stored.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      });
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: 'EMAIL_ALREADY_REGISTERED',
          message: 'Unable to complete email change',
        });
      }
      throw error;
    }

    await this.denylist.bumpUserGeneration(stored.userId);

    return { message: 'Email updated successfully' };
  }

  async logout(refreshToken?: string, userId?: string): Promise<void> {
    if (refreshToken) {
      const tokenHash = hashToken(refreshToken);
      const stored = await this.prisma.refreshToken.findFirst({
        where: { tokenHash },
      });
      if (stored && !stored.revokedAt) {
        await this.prisma.refreshToken.update({
          where: { id: stored.id },
          data: { revokedAt: new Date() },
        });
        if (!userId) userId = stored.userId;
      }
    }

    if (userId) {
      await this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.denylist.bumpUserGeneration(userId);
    }
  }

  /** Best-effort access-token decode for optional-auth routes (e.g. logout). */
  async tryResolveUserIdFromAccessToken(authorizationHeader?: string): Promise<string | undefined> {
    if (!authorizationHeader?.startsWith('Bearer ')) {
      return undefined;
    }
    const token = authorizationHeader.slice('Bearer '.length).trim();
    if (!token) {
      return undefined;
    }
    try {
      const payload = await this.jwtService.verifyAsync<{
        sub: string;
        typ?: string;
        jti?: string;
      }>(token, {
        secret: this.config.get('JWT_ACCESS_SECRET', { infer: true }),
      });
      if (payload.typ !== 'access' || !payload.jti) {
        return undefined;
      }
      if (await this.denylist.isRevoked(payload.jti)) {
        return undefined;
      }
      return payload.sub;
    } catch {
      return undefined;
    }
  }

  async forgotPassword(emailRaw: string): Promise<{ message: string }> {
    const email = normalizeEmail(emailRaw);
    const user = await this.prisma.user.findFirst({
      where: { email, deletedAt: null, status: UserStatus.ACTIVE },
    });

    // Always return the same generic response (no email enumeration)
    const message =
      'If an account exists for that email, password reset instructions have been sent';

    if (!user) {
      return { message };
    }

    const rawToken = generateOpaqueToken();
    const tokenHash = hashToken(rawToken);
    const ttlMinutes = this.config.get('PASSWORD_RESET_TTL_MINUTES', {
      infer: true,
    });
    const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);

    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
        },
      });
    });

    await this.enqueueEmail({
      to: user.email,
      subject: 'Reset your password',
      template: 'password-reset',
      context: {
        token: rawToken,
        expiresAt: expiresAt.toISOString(),
        firstName: user.firstName,
      },
    });

    return { message };
  }

  async resetPassword(token: string, password: string): Promise<{ message: string }> {
    const tokenHash = hashToken(token);
    const stored = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (
      !stored ||
      stored.usedAt ||
      stored.expiresAt.getTime() <= Date.now() ||
      stored.user.deletedAt ||
      stored.user.status === UserStatus.DISABLED
    ) {
      throw new BadRequestException({
        code: 'INVALID_RESET_TOKEN',
        message: 'Password reset token is invalid or expired',
      });
    }

    const passwordHash = await argon2.hash(password);

    const consumed = await this.prisma.$transaction(async (tx) => {
      const mark = await tx.passwordResetToken.updateMany({
        where: { id: stored.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (mark.count !== 1) {
        return false;
      }
      await tx.user.update({
        where: { id: stored.userId },
        data: { passwordHash },
      });
      await tx.passwordResetToken.updateMany({
        where: { userId: stored.userId, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return true;
    });

    if (!consumed) {
      throw new BadRequestException({
        code: 'INVALID_RESET_TOKEN',
        message: 'Password reset token is invalid or expired',
      });
    }

    await this.denylist.bumpUserGeneration(stored.userId);

    return { message: 'Password has been reset successfully' };
  }

  async verifyEmail(token: string): Promise<{ message: string }> {
    const tokenHash = hashToken(token);
    const stored = await this.prisma.emailVerificationToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (
      !stored ||
      stored.usedAt ||
      stored.expiresAt.getTime() <= Date.now() ||
      stored.user.deletedAt
    ) {
      throw new BadRequestException({
        code: 'INVALID_VERIFICATION_TOKEN',
        message: 'Email verification token is invalid or expired',
      });
    }

    const consumed = await this.prisma.$transaction(async (tx) => {
      const mark = await tx.emailVerificationToken.updateMany({
        where: { id: stored.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (mark.count !== 1) {
        return false;
      }
      await tx.user.update({
        where: { id: stored.userId },
        data: { emailVerifiedAt: new Date() },
      });
      await tx.emailVerificationToken.updateMany({
        where: { userId: stored.userId, usedAt: null },
        data: { usedAt: new Date() },
      });
      return true;
    });

    if (!consumed) {
      throw new BadRequestException({
        code: 'INVALID_VERIFICATION_TOKEN',
        message: 'Email verification token is invalid or expired',
      });
    }

    return { message: 'Email verified successfully' };
  }

  async resendVerification(emailRaw: string): Promise<{ message: string }> {
    const email = normalizeEmail(emailRaw);
    const user = await this.prisma.user.findFirst({
      where: { email, deletedAt: null, status: UserStatus.ACTIVE },
    });

    const message =
      'If an account exists for that email and is unverified, a new verification email has been sent';

    if (!user || user.emailVerifiedAt) {
      return { message };
    }

    await this.issueEmailVerification(user);
    return { message };
  }

  async getMe(userId: string): Promise<PublicUser> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });

    if (!user || user.status === UserStatus.DISABLED) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Account is disabled or does not exist',
      });
    }

    return this.toPublicUser(user);
  }

  private async issueTokenPair(
    user: User,
    familyId: string = uuidv4(),
    meta?: SessionMeta,
    client: DbClient = this.prisma,
  ): Promise<AuthTokens> {
    const accessTtl = this.config.get('JWT_ACCESS_TTL', { infer: true });
    const refreshTtl = this.config.get('JWT_REFRESH_TTL', { infer: true });
    const accessSecret = this.config.get('JWT_ACCESS_SECRET', { infer: true });
    const jti = generateOpaqueToken(16);
    const gen = await this.denylist.getUserGeneration(user.id);

    const accessToken = await this.jwtService.signAsync(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
        typ: 'access',
        jti,
        gen,
      },
      {
        secret: accessSecret,
        expiresIn: accessTtl as `${number}${'s' | 'm' | 'h' | 'd'}`,
      },
    );

    // Opaque refresh (not a JWT) — DB hash is source of truth
    const refreshToken = generateOpaqueToken(32);
    const tokenHash = hashToken(refreshToken);
    const expiresAt = expiresAtFromTtl(refreshTtl);

    await client.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash,
        familyId,
        expiresAt,
        userAgent: meta?.userAgent?.slice(0, 512) ?? null,
        ipAddress: meta?.ipAddress?.slice(0, 64) ?? null,
      },
    });

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: accessTtl,
    };
  }

  private async revokeRefreshFamily(familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueEmailVerification(user: User): Promise<void> {
    const rawToken = generateOpaqueToken();
    const tokenHash = hashToken(rawToken);
    const ttlHours = this.config.get('EMAIL_VERIFY_TTL_HOURS', { infer: true });
    const expiresAt = new Date(Date.now() + ttlHours * 60 * 60_000);

    await this.prisma.$transaction(async (tx) => {
      await tx.emailVerificationToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.emailVerificationToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
        },
      });
    });

    await this.enqueueEmail({
      to: user.email,
      subject: 'Verify your email',
      template: 'email-verification',
      context: {
        token: rawToken,
        expiresAt: expiresAt.toISOString(),
        firstName: user.firstName,
      },
    });
  }

  private async enqueueEmail(payload: EmailJobPayload): Promise<void> {
    try {
      await this.emailQueue.add('send', payload, {
        removeOnComplete: true,
        attempts: 3,
        backoff: { type: 'exponential', delay: 2_000 },
      });
    } catch (err) {
      this.logger.error(
        { err: err instanceof Error ? err.message : String(err), to: payload.to },
        'Failed to enqueue email job',
      );
    }
  }


  googleErrorRedirect(reason: string, next = '/'): string {
    const frontend = this.config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');
    const messages: Record<string, string> = {
      access_denied: 'Google sign-in was cancelled',
      missing_code: 'Google sign-in failed. Try again.',
      not_configured: 'Google sign-in is not configured yet',
    };
    const message = messages[reason] ?? 'Google sign-in failed. Try again.';
    const params = new URLSearchParams({
      error: message,
      next: this.sanitizeNextPath(next),
    });
    return `${frontend}/auth/google/callback?${params.toString()}`;
  }

    isGoogleAuthConfigured(): boolean {
    return Boolean(
      this.config.get('GOOGLE_CLIENT_ID', { infer: true }) &&
        this.config.get('GOOGLE_CLIENT_SECRET', { infer: true }) &&
        this.config.get('GOOGLE_CALLBACK_URL', { infer: true }),
    );
  }

  /** Relative path only — blocks open redirects. */
  sanitizeNextPath(next?: string | null): string {
    if (!next) return '/';
    const trimmed = next.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('://')) {
      return '/';
    }
    return trimmed.slice(0, 512);
  }

  async beginGoogleOAuth(next?: string | null): Promise<string> {
    if (!this.isGoogleAuthConfigured()) {
      throw new BadRequestException({
        code: 'GOOGLE_AUTH_NOT_CONFIGURED',
        message: 'Google sign-in is not configured',
      });
    }

    const state = generateOpaqueToken(24);
    const payload = JSON.stringify({ next: this.sanitizeNextPath(next) });
    await this.redis.set(`oauth:google:state:${state}`, payload, 'EX', 600);

    const clientId = this.config.get('GOOGLE_CLIENT_ID', { infer: true })!;
    const callbackUrl = this.config.get('GOOGLE_CALLBACK_URL', { infer: true })!;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      access_type: 'online',
      prompt: 'select_account',
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async completeGoogleOAuth(
    code: string,
    state: string,
  ): Promise<{ redirectUrl: string }> {
    const frontend = this.config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');

    if (!this.isGoogleAuthConfigured()) {
      return {
        redirectUrl: `${frontend}/auth/google/callback?error=${encodeURIComponent('Google sign-in is not configured')}`,
      };
    }

    const stateKey = `oauth:google:state:${state}`;
    const rawState = await this.redis.get(stateKey);
    await this.redis.del(stateKey);
    if (!rawState) {
      return {
        redirectUrl: `${frontend}/auth/google/callback?error=${encodeURIComponent('Sign-in session expired. Try again.')}`,
      };
    }

    let next = '/';
    try {
      const parsed = JSON.parse(rawState) as { next?: string };
      next = this.sanitizeNextPath(parsed.next);
    } catch {
      next = '/';
    }

    try {
      const profile = await this.exchangeGoogleCode(code);
      const result = await this.loginOrRegisterGoogleUser(profile);
      const oneTime = generateOpaqueToken(32);
      await this.redis.set(
        `oauth:google:login:${oneTime}`,
        JSON.stringify(result),
        'EX',
        120,
      );
      const params = new URLSearchParams({ code: oneTime, next });
      return { redirectUrl: `${frontend}/auth/google/callback?${params.toString()}` };
    } catch (err) {
      const message =
        err instanceof BadRequestException || err instanceof UnauthorizedException
          ? ((err.getResponse() as { message?: string })?.message ?? 'Google sign-in failed')
          : 'Google sign-in failed';
      const msg = typeof message === 'string' ? message : 'Google sign-in failed';
      this.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Google OAuth callback failed',
      );
      return {
        redirectUrl: `${frontend}/auth/google/callback?error=${encodeURIComponent(msg)}&next=${encodeURIComponent(next)}`,
      };
    }
  }

  async exchangeGoogleLoginCode(code: string): Promise<AuthResult> {
    const key = `oauth:google:login:${code}`;
    const raw = await this.redis.get(key);
    await this.redis.del(key);
    if (!raw) {
      throw new UnauthorizedException({
        code: 'INVALID_GOOGLE_LOGIN_CODE',
        message: 'Google sign-in code is invalid or expired',
      });
    }
    try {
      return JSON.parse(raw) as AuthResult;
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_GOOGLE_LOGIN_CODE',
        message: 'Google sign-in code is invalid or expired',
      });
    }
  }

  private async exchangeGoogleCode(code: string): Promise<{
    googleId: string;
    email: string;
    emailVerified: boolean;
    firstName: string | null;
    lastName: string | null;
  }> {
    const clientId = this.config.get('GOOGLE_CLIENT_ID', { infer: true })!;
    const clientSecret = this.config.get('GOOGLE_CLIENT_SECRET', { infer: true })!;
    const callbackUrl = this.config.get('GOOGLE_CALLBACK_URL', { infer: true })!;

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: callbackUrl,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) {
      const body = await tokenRes.text().catch(() => '');
      this.logger.warn({ status: tokenRes.status, body: body.slice(0, 300) }, 'Google token exchange failed');
      throw new UnauthorizedException({
        code: 'GOOGLE_TOKEN_EXCHANGE_FAILED',
        message: 'Could not complete Google sign-in',
      });
    }
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    if (!tokenJson.access_token) {
      throw new UnauthorizedException({
        code: 'GOOGLE_TOKEN_EXCHANGE_FAILED',
        message: 'Could not complete Google sign-in',
      });
    }

    const profileRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (!profileRes.ok) {
      throw new UnauthorizedException({
        code: 'GOOGLE_PROFILE_FAILED',
        message: 'Could not load Google profile',
      });
    }
    const profile = (await profileRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean | string;
      given_name?: string;
      family_name?: string;
    };
    if (!profile.sub || !profile.email) {
      throw new UnauthorizedException({
        code: 'GOOGLE_PROFILE_INCOMPLETE',
        message: 'Google account is missing an email',
      });
    }
    const emailVerified =
      profile.email_verified === true || profile.email_verified === 'true';
    if (!emailVerified) {
      throw new UnauthorizedException({
        code: 'GOOGLE_EMAIL_NOT_VERIFIED',
        message: 'Google email is not verified',
      });
    }
    return {
      googleId: profile.sub,
      email: normalizeEmail(profile.email),
      emailVerified: true,
      firstName: profile.given_name?.trim() || null,
      lastName: profile.family_name?.trim() || null,
    };
  }

  private async loginOrRegisterGoogleUser(profile: {
    googleId: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
  }): Promise<AuthResult> {
    let user =
      (await this.prisma.user.findFirst({
        where: { googleId: profile.googleId, deletedAt: null },
      })) ??
      (await this.prisma.user.findFirst({
        where: { email: profile.email, deletedAt: null },
      }));

    if (user?.status === UserStatus.DISABLED) {
      throw new UnauthorizedException({
        code: 'ACCOUNT_DISABLED',
        message: 'This account is disabled',
      });
    }

    if (user?.googleId && user.googleId !== profile.googleId) {
      throw new ConflictException({
        code: 'GOOGLE_ACCOUNT_MISMATCH',
        message: 'This email is already linked to a different Google account',
      });
    }

    if (!user) {
      const passwordHash = await argon2.hash(generateOpaqueToken(32));
      user = await this.prisma.user.create({
        data: {
          email: profile.email,
          passwordHash,
          googleId: profile.googleId,
          firstName: profile.firstName,
          lastName: profile.lastName,
          emailVerifiedAt: new Date(),
          cart: { create: {} },
        },
      });
    } else {
      const data: Prisma.UserUpdateInput = {};
      if (!user.googleId) data.googleId = profile.googleId;
      if (!user.emailVerifiedAt) data.emailVerifiedAt = new Date();
      if (!user.firstName && profile.firstName) data.firstName = profile.firstName;
      if (!user.lastName && profile.lastName) data.lastName = profile.lastName;
      if (Object.keys(data).length) {
        user = await this.prisma.user.update({ where: { id: user.id }, data });
      }
    }

    const tokens = await this.issueTokenPair(user);
    return { user: this.toPublicUser(user), tokens };
  }

    toPublicUser(user: User): PublicUser {
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      status: user.status,
      emailVerifiedAt: user.emailVerifiedAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }
}
