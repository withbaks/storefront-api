import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Address, User, UserStatus } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { CreateAddressDto } from './dto/create-address.dto';
import { UpdateAddressDto } from './dto/update-address.dto';
import { UpdateUserDto } from './dto/update-user.dto';

export type PublicUserProfile = {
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

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async getMe(userId: string): Promise<PublicUserProfile> {
    const user = await this.requireActiveUser(userId);
    return this.toPublicUser(user);
  }

  async updateMe(userId: string, dto: UpdateUserDto): Promise<PublicUserProfile> {
    await this.requireActiveUser(userId);

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.firstName !== undefined ? { firstName: dto.firstName.trim() || null } : {}),
        ...(dto.lastName !== undefined ? { lastName: dto.lastName.trim() || null } : {}),
      },
    });

    return this.toPublicUser(updated);
  }

  async listAddresses(userId: string): Promise<Address[]> {
    await this.requireActiveUser(userId);

    return this.prisma.address.findMany({
      where: { userId, deletedAt: null },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createAddress(userId: string, dto: CreateAddressDto): Promise<Address> {
    await this.requireActiveUser(userId);

    return this.prisma.$transaction(async (tx) => {
      let isDefault = dto.isDefault === true;
      if (isDefault) {
        await tx.address.updateMany({
          where: { userId, deletedAt: null, isDefault: true },
          data: { isDefault: false },
        });
      } else {
        const existingCount = await tx.address.count({
          where: { userId, deletedAt: null },
        });
        // First address becomes default automatically
        if (existingCount === 0) {
          isDefault = true;
        }
      }

      return tx.address.create({
        data: {
          userId,
          label: dto.label?.trim() || null,
          fullName: dto.fullName.trim(),
          line1: dto.line1.trim(),
          line2: dto.line2?.trim() || null,
          city: dto.city.trim(),
          state: dto.state?.trim() || null,
          postalCode: dto.postalCode.trim(),
          country: dto.country.trim().toUpperCase(),
          phone: dto.phone?.trim() || null,
          isDefault,
        },
      });
    });
  }

  async updateAddress(userId: string, addressId: string, dto: UpdateAddressDto): Promise<Address> {
    await this.requireActiveUser(userId);
    const address = await this.requireOwnedAddress(userId, addressId);

    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault === true) {
        await tx.address.updateMany({
          where: {
            userId,
            deletedAt: null,
            isDefault: true,
            NOT: { id: address.id },
          },
          data: { isDefault: false },
        });
      }

      return tx.address.update({
        where: { id: address.id },
        data: {
          ...(dto.label !== undefined ? { label: dto.label?.trim() || null } : {}),
          ...(dto.fullName !== undefined ? { fullName: dto.fullName.trim() } : {}),
          ...(dto.line1 !== undefined ? { line1: dto.line1.trim() } : {}),
          ...(dto.line2 !== undefined ? { line2: dto.line2?.trim() || null } : {}),
          ...(dto.city !== undefined ? { city: dto.city.trim() } : {}),
          ...(dto.state !== undefined ? { state: dto.state?.trim() || null } : {}),
          ...(dto.postalCode !== undefined ? { postalCode: dto.postalCode.trim() } : {}),
          ...(dto.country !== undefined ? { country: dto.country.trim().toUpperCase() } : {}),
          ...(dto.phone !== undefined ? { phone: dto.phone?.trim() || null } : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
        },
      });
    });
  }

  async deleteAddress(userId: string, addressId: string): Promise<void> {
    await this.requireActiveUser(userId);
    const address = await this.requireOwnedAddress(userId, addressId);

    await this.prisma.$transaction(async (tx) => {
      await tx.address.update({
        where: { id: address.id },
        data: { deletedAt: new Date(), isDefault: false },
      });

      if (address.isDefault) {
        const next = await tx.address.findFirst({
          where: { userId, deletedAt: null },
          orderBy: { createdAt: 'asc' },
        });
        if (next) {
          await tx.address.update({
            where: { id: next.id },
            data: { isDefault: true },
          });
        }
      }
    });
  }

  async setDefaultAddress(userId: string, addressId: string): Promise<Address> {
    await this.requireActiveUser(userId);
    const address = await this.requireOwnedAddress(userId, addressId);

    return this.prisma.$transaction(async (tx) => {
      await tx.address.updateMany({
        where: { userId, deletedAt: null, isDefault: true },
        data: { isDefault: false },
      });
      return tx.address.update({
        where: { id: address.id },
        data: { isDefault: true },
      });
    });
  }

  private async requireActiveUser(userId: string): Promise<User> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });

    if (!user || user.status === UserStatus.DISABLED) {
      throw new ForbiddenException({
        code: 'ACCOUNT_DISABLED',
        message: 'Account is disabled or does not exist',
      });
    }

    return user;
  }

  private async requireOwnedAddress(userId: string, addressId: string): Promise<Address> {
    const address = await this.prisma.address.findFirst({
      where: { id: addressId, deletedAt: null },
    });

    if (!address) {
      throw new NotFoundException({
        code: 'ADDRESS_NOT_FOUND',
        message: 'Address not found',
      });
    }

    if (address.userId !== userId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not own this address',
      });
    }

    return address;
  }

  private toPublicUser(user: User): PublicUserProfile {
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
