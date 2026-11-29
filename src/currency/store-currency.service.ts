import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StoreCurrency } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { Env } from '../config/env.validation';
import { PrismaService } from '../database/prisma.service';

export type CurrencyRateMap = Record<string, Decimal>;

export type StoreCurrencyDto = {
  id: string;
  code: string;
  name: string | null;
  rateFromBase: string;
  isDefault: boolean;
  isEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Rate convention: 1 BASE (default currency) = X TARGET
 * Example: default AED, USD rate 0.27 → 1 AED = 0.27 USD.
 */
@Injectable()
export class StoreCurrencyService implements OnModuleInit {
  private baseCurrency = 'AED';
  private rates: CurrencyRateMap = {};
  private enabledCodes = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.ensureBootstrappedFromEnv();
    await this.reloadCache();
  }

  getBaseCurrency(): string {
    return this.baseCurrency;
  }

  listSupported(): Array<{ code: string; rateFromBase: string; isBase: boolean }> {
    return Object.entries(this.rates)
      .filter(([code]) => this.enabledCodes.has(code))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, rate]) => ({
        code,
        rateFromBase: rate.toFixed(6),
        isBase: code === this.baseCurrency,
      }));
  }

  isSupported(code: string): boolean {
    const normalized = code.toUpperCase();
    return this.enabledCodes.has(normalized);
  }

  assertSupported(code: string): string {
    const normalized = code.toUpperCase();
    if (!this.isSupported(normalized)) {
      throw new BadRequestException({
        code: 'UNSUPPORTED_CURRENCY',
        message: `Currency ${normalized} is not supported`,
      });
    }
    return normalized;
  }

  getRate(targetCurrency: string): Decimal {
    const code = this.assertSupported(targetCurrency);
    return this.rates[code];
  }

  async listAdmin(): Promise<StoreCurrencyDto[]> {
    const rows = await this.prisma.storeCurrency.findMany({ orderBy: { code: 'asc' } });
    return rows.map((row) => this.toDto(row));
  }

  async create(params: {
    code: string;
    name?: string | null;
    rateFromBase: Decimal;
    isEnabled?: boolean;
  }): Promise<StoreCurrencyDto> {
    const code = this.normalizeCode(params.code);
    const existing = await this.prisma.storeCurrency.count();
    const isFirst = existing === 0;
    const isDefault = isFirst;
    let rate = params.rateFromBase;
    if (isDefault && !rate.eq(1)) {
      throw new BadRequestException({
        code: 'INVALID_DEFAULT_RATE',
        message: 'The default currency must have rateFromBase of 1',
      });
    }
    if (!isDefault && rate.lte(0)) {
      throw new BadRequestException({
        code: 'INVALID_RATE',
        message: 'rateFromBase must be greater than zero',
      });
    }

    try {
      const row = await this.prisma.storeCurrency.create({
        data: {
          code,
          name: params.name?.trim() || null,
          rateFromBase: rate,
          isDefault,
          isEnabled: params.isEnabled ?? true,
        },
      });
      await this.reloadCache();
      return this.toDto(row);
    } catch {
      throw new ConflictException({
        code: 'CURRENCY_EXISTS',
        message: `Currency ${code} already exists`,
      });
    }
  }

  async update(
    id: string,
    params: { name?: string | null; rateFromBase?: Decimal; isEnabled?: boolean },
  ): Promise<StoreCurrencyDto> {
    const current = await this.findByIdOrThrow(id);

    if (params.rateFromBase !== undefined) {
      if (current.isDefault && !params.rateFromBase.eq(1)) {
        throw new BadRequestException({
          code: 'INVALID_DEFAULT_RATE',
          message: 'The default currency must keep rateFromBase of 1',
        });
      }
      if (!current.isDefault && params.rateFromBase.lte(0)) {
        throw new BadRequestException({
          code: 'INVALID_RATE',
          message: 'rateFromBase must be greater than zero',
        });
      }
    }

    if (params.isEnabled === false && current.isDefault) {
      throw new BadRequestException({
        code: 'CANNOT_DISABLE_DEFAULT',
        message: 'Cannot disable the default currency',
      });
    }

    const row = await this.prisma.storeCurrency.update({
      where: { id },
      data: {
        ...(params.name !== undefined ? { name: params.name?.trim() || null } : {}),
        ...(params.rateFromBase !== undefined ? { rateFromBase: params.rateFromBase } : {}),
        ...(params.isEnabled !== undefined ? { isEnabled: params.isEnabled } : {}),
      },
    });
    await this.reloadCache();
    return this.toDto(row);
  }

  async setDefault(id: string): Promise<StoreCurrencyDto[]> {
    const target = await this.findByIdOrThrow(id);
    if (target.isDefault) {
      return this.listAdmin();
    }

    const all = await this.prisma.storeCurrency.findMany();
    const oldDefault = all.find((c) => c.isDefault);
    if (!oldDefault) {
      throw new BadRequestException({
        code: 'NO_DEFAULT_CURRENCY',
        message: 'Store has no default currency configured',
      });
    }

    const oldBaseRate = new Decimal(target.rateFromBase);
    if (!oldBaseRate.isFinite() || oldBaseRate.lte(0)) {
      throw new BadRequestException({
        code: 'INVALID_RATE',
        message: 'Target currency has an invalid rate',
      });
    }

    await this.prisma.$transaction(
      all.map((row) => {
        const oldRate = new Decimal(row.rateFromBase);
        const newRate = row.id === target.id ? new Decimal(1) : oldRate.div(oldBaseRate);
        return this.prisma.storeCurrency.update({
          where: { id: row.id },
          data: {
            rateFromBase: newRate.toDecimalPlaces(6, Decimal.ROUND_HALF_UP),
            isDefault: row.id === target.id,
          },
        });
      }),
    );

    await this.reloadCache();
    return this.listAdmin();
  }

  async delete(id: string): Promise<void> {
    const row = await this.findByIdOrThrow(id);
    if (row.isDefault) {
      throw new BadRequestException({
        code: 'CANNOT_DELETE_DEFAULT',
        message: 'Set another currency as default before deleting this one',
      });
    }
    const count = await this.prisma.storeCurrency.count();
    if (count <= 1) {
      throw new BadRequestException({
        code: 'CANNOT_DELETE_LAST_CURRENCY',
        message: 'At least one currency must remain',
      });
    }
    await this.prisma.storeCurrency.delete({ where: { id } });
    await this.reloadCache();
  }

  async reloadCache(): Promise<void> {
    const rows = await this.prisma.storeCurrency.findMany({ orderBy: { code: 'asc' } });
    if (rows.length === 0) {
      throw new Error('Store has no currencies configured');
    }

    const defaults = rows.filter((r) => r.isDefault);
    if (defaults.length !== 1) {
      throw new Error('Store must have exactly one default currency');
    }

    const base = defaults[0].code;
    const rates: CurrencyRateMap = {};
    const enabled = new Set<string>();

    for (const row of rows) {
      const code = row.code.toUpperCase();
      const rate = new Decimal(row.rateFromBase);
      if (!rate.isFinite() || rate.lte(0)) {
        throw new Error(`Invalid rate for ${code}`);
      }
      if (row.isDefault && !rate.eq(1)) {
        throw new Error(`Default currency ${code} must have rateFromBase 1`);
      }
      rates[code] = rate;
      if (row.isEnabled) enabled.add(code);
    }

    if (!enabled.has(base)) {
      throw new Error('Default currency must remain enabled');
    }

    this.baseCurrency = base;
    this.rates = rates;
    this.enabledCodes = enabled;
  }

  private async ensureBootstrappedFromEnv(): Promise<void> {
    const count = await this.prisma.storeCurrency.count();
    if (count > 0) return;

    const base = this.config.get('BASE_CURRENCY', { infer: true }).toUpperCase();
    const raw = this.config.get('CURRENCY_RATES', { infer: true });
    const parsed = this.parseEnvRates(raw);
    parsed[base] = new Decimal(1);

    await this.prisma.storeCurrency.createMany({
      data: Object.keys(parsed).map((code) => ({
        code,
        name: code === base ? 'Default' : null,
        rateFromBase: code === base ? new Decimal(1) : parsed[code],
        isDefault: code === base,
        isEnabled: true,
      })),
    });
  }

  private parseEnvRates(raw: string): CurrencyRateMap {
    const map: CurrencyRateMap = {};
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const [codeRaw, rateRaw] = trimmed.split(':');
      if (!codeRaw || rateRaw === undefined) continue;
      const code = codeRaw.trim().toUpperCase();
      if (code.length !== 3) continue;
      const rate = new Decimal(rateRaw.trim());
      if (rate.isFinite() && rate.gt(0)) map[code] = rate;
    }
    return map;
  }

  private normalizeCode(code: string): string {
    const normalized = code.trim().toUpperCase();
    if (normalized.length !== 3 || !/^[A-Z]{3}$/.test(normalized)) {
      throw new BadRequestException({
        code: 'INVALID_CURRENCY_CODE',
        message: 'Currency code must be a 3-letter ISO 4217 code',
      });
    }
    return normalized;
  }

  private async findByIdOrThrow(id: string): Promise<StoreCurrency> {
    const row = await this.prisma.storeCurrency.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException({
        code: 'CURRENCY_NOT_FOUND',
        message: 'Currency not found',
      });
    }
    return row;
  }

  private toDto(row: StoreCurrency): StoreCurrencyDto {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      rateFromBase: new Decimal(row.rateFromBase).toFixed(6),
      isDefault: row.isDefault,
      isEnabled: row.isEnabled,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
