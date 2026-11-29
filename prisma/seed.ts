import {
  CollectionMembershipKind,
  CollectionStatus,
  OrderAddressType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PrismaClient,
  ProductStatus,
  ReviewStatus,
  Role,
  TeamMemberStatus,
  UserStatus,
} from '@prisma/client';
import * as argon2 from 'argon2';
import * as fs from 'fs';
import * as path from 'path';
import {
  ALL_PERMISSION_CODES,
  EDITOR_PERMISSION_CODES,
  PERMISSION_CATALOG,
  SYSTEM_ROLE_SLUGS,
  VIEWER_PERMISSION_CODES,
} from '../src/team/permissions.catalog';

const prisma = new PrismaClient();

type SeedProduct = {
  name: string;
  slug: string;
  description: string;
  categorySlug: string;
  price: number;
  compareAtPrice: number | null;
  imageUrl: string | null;
  vendor: string;
};

type SeedData = {
  categories: Array<{ name: string; slug: string; description: string }>;
  collections: Array<{ title: string; slug: string; description: string }>;
  products: SeedProduct[];
  collectionProducts: Record<string, string[]>;
  users: Array<{
    email: string;
    firstName: string;
    lastName: string;
    role: 'ADMIN' | 'CUSTOMER';
  }>;
  reviewBodies: Array<{ rating: number; title: string; body: string }>;
};

function loadSeedData(): SeedData {
  const filePath = path.join(__dirname, 'seed-data.json');
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as SeedData;
}

function skuFor(slug: string, index: number): string {
  const base = slug
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  return `${base}-${String(index + 1).padStart(3, '0')}`;
}

async function main() {
  const data = loadSeedData();
  const defaultPassword = process.env.SEED_USER_PASSWORD ?? 'CustomerPass1!';
  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com').toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? 'AdminPass1!';
  const passwordHash = await argon2.hash(defaultPassword);
  const adminPasswordHash = await argon2.hash(adminPassword);

  // ── Users (5) ──────────────────────────────────────────────────────────────
  const users = [];
  for (const u of data.users) {
    const email = u.role === 'ADMIN' ? adminEmail : u.email.toLowerCase();
    const hash = u.role === 'ADMIN' ? adminPasswordHash : passwordHash;
    const user = await prisma.user.upsert({
      where: { email },
      update: {
        firstName: u.firstName,
        lastName: u.lastName,
        role: u.role === 'ADMIN' ? Role.ADMIN : Role.CUSTOMER,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        passwordHash: hash,
        deletedAt: null,
      },
      create: {
        email,
        passwordHash: hash,
        firstName: u.firstName,
        lastName: u.lastName,
        role: u.role === 'ADMIN' ? Role.ADMIN : Role.CUSTOMER,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
      },
    });
    users.push(user);

    const existingAddress = await prisma.address.findFirst({
      where: { userId: user.id, deletedAt: null },
    });
    if (!existingAddress) {
      await prisma.address.create({
        data: {
          userId: user.id,
          label: 'Home',
          fullName: `${u.firstName} ${u.lastName}`,
          line1: '12 Marina Walk',
          line2: 'Apt 4B',
          city: 'Dubai',
          state: 'Dubai',
          postalCode: '00000',
          country: 'AE',
          phone: '+971500000000',
          isDefault: true,
        },
      });
    }
  }

  const customers = users.filter((u) => u.role === Role.CUSTOMER);

  // ── Team RBAC (permissions, default roles, backfill admins) ────────────────
  const permissionIdByCode = new Map<string, string>();
  for (const def of PERMISSION_CATALOG) {
    const permission = await prisma.permission.upsert({
      where: { code: def.code },
      update: { name: def.name, description: def.description },
      create: {
        code: def.code,
        name: def.name,
        description: def.description,
      },
    });
    permissionIdByCode.set(permission.code, permission.id);
  }

  async function upsertSystemRole(
    slug: string,
    name: string,
    description: string,
    codes: readonly string[],
  ) {
    const permissionConnect = codes.map((code) => ({
      id: permissionIdByCode.get(code)!,
    }));
    const existing = await prisma.teamRole.findUnique({ where: { slug } });
    if (existing) {
      return prisma.teamRole.update({
        where: { id: existing.id },
        data: {
          name,
          description,
          isSystem: true,
          permissions: { set: permissionConnect },
        },
      });
    }
    return prisma.teamRole.create({
      data: {
        name,
        slug,
        description,
        isSystem: true,
        permissions: { connect: permissionConnect },
      },
    });
  }

  const adminRole = await upsertSystemRole(
    SYSTEM_ROLE_SLUGS.ADMIN,
    'Admin',
    'Full access to all admin features',
    ALL_PERMISSION_CODES,
  );
  await upsertSystemRole(
    SYSTEM_ROLE_SLUGS.EDITOR,
    'Editor',
    'Manage catalog, orders, and related content',
    EDITOR_PERMISSION_CODES,
  );
  await upsertSystemRole(
    SYSTEM_ROLE_SLUGS.VIEWER,
    'Viewer',
    'Read-only access to admin features',
    VIEWER_PERMISSION_CODES,
  );

  for (const user of users.filter((u) => u.role === Role.ADMIN)) {
    await prisma.teamMember.upsert({
      where: { userId: user.id },
      update: {
        teamRoleId: adminRole.id,
        status: TeamMemberStatus.ACTIVE,
      },
      create: {
        userId: user.id,
        teamRoleId: adminRole.id,
        status: TeamMemberStatus.ACTIVE,
      },
    });
  }

  // ── Categories (10) ────────────────────────────────────────────────────────
  const categoryBySlug = new Map<string, string>();
  for (let i = 0; i < data.categories.length; i++) {
    const c = data.categories[i];
    const category = await prisma.category.upsert({
      where: { slug: c.slug },
      update: {
        name: c.name,
        description: c.description,
        position: i,
        deletedAt: null,
      },
      create: {
        name: c.name,
        slug: c.slug,
        description: c.description,
        position: i,
      },
    });
    categoryBySlug.set(c.slug, category.id);
  }

  // Soft-delete leftover demo category from older seeds if present
  await prisma.category.updateMany({
    where: { slug: 'apparel', deletedAt: null },
    data: { deletedAt: new Date() },
  });

  // ── Shipping ───────────────────────────────────────────────────────────────
  let shipping = await prisma.shippingMethod.findFirst({
    where: { name: 'Standard shipping', deletedAt: null },
  });
  if (!shipping) {
    shipping = await prisma.shippingMethod.create({
      data: {
        name: 'Standard shipping',
        price: 5.99,
        estimatedDaysMin: 3,
        estimatedDaysMax: 7,
        isActive: true,
      },
    });
  }

  // ── Products (100) ─────────────────────────────────────────────────────────
  const productBySlug = new Map<
    string,
    { id: string; name: string; variantId: string; price: number; sku: string }
  >();

  for (let i = 0; i < data.products.length; i++) {
    const p = data.products[i];
    const categoryId = categoryBySlug.get(p.categorySlug) ?? null;
    const price = Number(p.price) || 199;
    const compareAt =
      p.compareAtPrice && Number(p.compareAtPrice) > price
        ? Number(p.compareAtPrice)
        : null;

    let product = await prisma.product.findUnique({
      where: { slug: p.slug },
      include: { variants: true, images: true },
    });

    if (!product) {
      product = await prisma.product.create({
        data: {
          name: p.name,
          slug: p.slug,
          description: p.description,
          status: ProductStatus.ACTIVE,
          categoryId,
          seoTitle: p.name,
          seoDescription: p.description?.slice(0, 160),
          variants: {
            create: {
              sku: skuFor(p.slug, i),
              title: 'Default',
              price,
              compareAtPrice: compareAt,
              onHandQuantity: 25 + (i % 40),
              isDefault: true,
            },
          },
          ...(p.imageUrl
            ? {
                images: {
                  create: {
                    storageKey: `seed/${p.slug}.jpg`,
                    url: p.imageUrl,
                    alt: p.name,
                    position: 0,
                  },
                },
              }
            : {}),
        },
        include: { variants: true, images: true },
      });
    } else {
      product = await prisma.product.update({
        where: { id: product.id },
        data: {
          name: p.name,
          description: p.description,
          status: ProductStatus.ACTIVE,
          categoryId,
          deletedAt: null,
          seoTitle: p.name,
          seoDescription: p.description?.slice(0, 160),
        },
        include: { variants: true, images: true },
      });

      if (!product.variants.length) {
        await prisma.productVariant.create({
          data: {
            productId: product.id,
            sku: skuFor(p.slug, i),
            title: 'Default',
            price,
            compareAtPrice: compareAt,
            onHandQuantity: 25 + (i % 40),
            isDefault: true,
          },
        });
        product = await prisma.product.findUniqueOrThrow({
          where: { id: product.id },
          include: { variants: true, images: true },
        });
      } else {
        await prisma.productVariant.update({
          where: { id: product.variants[0].id },
          data: {
            price,
            compareAtPrice: compareAt,
            status: 'ACTIVE',
            onHandQuantity: Math.max(product.variants[0].onHandQuantity, 10),
          },
        });
      }

      if (p.imageUrl && !product.images.length) {
        await prisma.productImage.create({
          data: {
            productId: product.id,
            storageKey: `seed/${p.slug}.jpg`,
            url: p.imageUrl,
            alt: p.name,
            position: 0,
          },
        });
      }
    }

    const variant = product.variants[0];
    productBySlug.set(p.slug, {
      id: product.id,
      name: product.name,
      variantId: variant.id,
      price: Number(variant.price),
      sku: variant.sku,
    });
  }

  // Soft-delete legacy classic-tee demo product if present
  await prisma.product.updateMany({
    where: { slug: 'classic-tee', deletedAt: null },
    data: { deletedAt: new Date(), status: ProductStatus.ARCHIVED },
  });

  // ── Collections (10) ───────────────────────────────────────────────────────
  for (const c of data.collections) {
    const collection = await prisma.collection.upsert({
      where: { slug: c.slug },
      update: {
        title: c.title,
        description: c.description,
        status: CollectionStatus.ACTIVE,
        deletedAt: null,
      },
      create: {
        title: c.title,
        slug: c.slug,
        description: c.description,
        status: CollectionStatus.ACTIVE,
      },
    });

    const memberSlugs = data.collectionProducts[c.slug] ?? [];
    for (let position = 0; position < memberSlugs.length; position++) {
      const product = productBySlug.get(memberSlugs[position]);
      if (!product) continue;
      await prisma.collectionProduct.upsert({
        where: {
          collectionId_productId: {
            collectionId: collection.id,
            productId: product.id,
          },
        },
        update: {
          kind: CollectionMembershipKind.INCLUDE,
          position,
        },
        create: {
          collectionId: collection.id,
          productId: product.id,
          kind: CollectionMembershipKind.INCLUDE,
          position,
        },
      });
    }
  }

  // ── Orders (10) ────────────────────────────────────────────────────────────
  const productList = [...productBySlug.values()];
  const orderStatuses: OrderStatus[] = [
    OrderStatus.PAID,
    OrderStatus.PROCESSING,
    OrderStatus.SHIPPED,
    OrderStatus.DELIVERED,
    OrderStatus.DELIVERED,
    OrderStatus.PAID,
    OrderStatus.PROCESSING,
    OrderStatus.SHIPPED,
    OrderStatus.DELIVERED,
    OrderStatus.PAYMENT_PENDING,
  ];

  const existingOrderCount = await prisma.order.count({
    where: { orderNumber: { startsWith: 'SEED-' } },
  });

  if (existingOrderCount < 10) {
    for (let i = existingOrderCount; i < 10; i++) {
      const customer = customers[i % customers.length];
      const itemA = productList[i % productList.length];
      const itemB = productList[(i * 3 + 5) % productList.length];
      const qtyA = 1;
      const qtyB = i % 2 === 0 ? 1 : 2;
      const subtotal = itemA.price * qtyA + itemB.price * qtyB;
      const shippingAmount = Number(shipping.price);
      const total = subtotal + shippingAmount;
      const status = orderStatuses[i];
      const now = new Date();
      const paidAt =
        status === OrderStatus.PAYMENT_PENDING
          ? null
          : new Date(now.getTime() - (10 - i) * 86400000);
      const shippedAt =
        status === OrderStatus.SHIPPED || status === OrderStatus.DELIVERED
          ? new Date(now.getTime() - (8 - i) * 86400000)
          : null;
      const deliveredAt =
        status === OrderStatus.DELIVERED
          ? new Date(now.getTime() - (5 - i) * 86400000)
          : null;

      const order = await prisma.order.create({
        data: {
          orderNumber: `SEED-${String(i + 1).padStart(4, '0')}`,
          userId: customer.id,
          status,
          paymentMethod: PaymentMethod.PAYSTACK,
          currency: 'AED',
          baseCurrency: 'AED',
          exchangeRateSnapshot: 1,
          subtotalAmount: subtotal,
          discountAmount: 0,
          shippingAmount,
          taxAmount: 0,
          totalAmount: total,
          baseSubtotalAmount: subtotal,
          baseDiscountAmount: 0,
          baseShippingAmount: shippingAmount,
          baseTaxAmount: 0,
          baseTotalAmount: total,
          shippingMethodId: shipping.id,
          shippingMethodNameSnapshot: shipping.name,
          paidAt,
          shippedAt,
          deliveredAt,
          items: {
            create: [
              {
                productId: itemA.id,
                variantId: itemA.variantId,
                productNameSnapshot: itemA.name,
                variantTitleSnapshot: 'Default',
                skuSnapshot: itemA.sku,
                unitPriceSnapshot: itemA.price,
                quantity: qtyA,
                lineTotalSnapshot: itemA.price * qtyA,
              },
              {
                productId: itemB.id,
                variantId: itemB.variantId,
                productNameSnapshot: itemB.name,
                variantTitleSnapshot: 'Default',
                skuSnapshot: itemB.sku,
                unitPriceSnapshot: itemB.price,
                quantity: qtyB,
                lineTotalSnapshot: itemB.price * qtyB,
              },
            ],
          },
          addresses: {
            create: [
              {
                type: OrderAddressType.SHIPPING,
                fullName: `${customer.firstName ?? 'Customer'} ${customer.lastName ?? ''}`.trim(),
                line1: '12 Marina Walk',
                city: 'Dubai',
                state: 'Dubai',
                postalCode: '00000',
                country: 'AE',
                phone: '+971500000000',
              },
              {
                type: OrderAddressType.BILLING,
                fullName: `${customer.firstName ?? 'Customer'} ${customer.lastName ?? ''}`.trim(),
                line1: '12 Marina Walk',
                city: 'Dubai',
                state: 'Dubai',
                postalCode: '00000',
                country: 'AE',
                phone: '+971500000000',
              },
            ],
          },
          statusHistory: {
            create: {
              fromStatus: null,
              toStatus: status,
              note: 'Seeded order',
            },
          },
        },
      });

      if (status !== OrderStatus.PAYMENT_PENDING) {
        await prisma.payment.create({
          data: {
            orderId: order.id,
            provider: 'paystack',
            providerPaymentId: `seed_pay_${order.orderNumber}`,
            amount: total,
            currency: 'AED',
            status: PaymentStatus.SUCCEEDED,
          },
        });
      }
    }
  }

  // ── Reviews (10) ───────────────────────────────────────────────────────────
  const existingReviewCount = await prisma.review.count();
  if (existingReviewCount < 10) {
    const used = new Set<string>();
    const productSlugs = [...productBySlug.keys()];

    for (let i = 0; i < 10; i++) {
      let user = customers[i % customers.length];
      let slug = productSlugs[(i * 4 + 1) % productSlugs.length];
      let key = `${user.id}:${slug}`;
      let attempts = 0;
      while (used.has(key) && attempts < productSlugs.length) {
        slug = productSlugs[(i + attempts + 3) % productSlugs.length];
        if (attempts > 5) {
          user = customers[(i + attempts) % customers.length];
        }
        key = `${user.id}:${slug}`;
        attempts++;
      }
      used.add(key);

      const product = productBySlug.get(slug);
      if (!product) continue;
      const body = data.reviewBodies[i % data.reviewBodies.length];

      await prisma.review.upsert({
        where: {
          userId_productId: {
            userId: user.id,
            productId: product.id,
          },
        },
        update: {
          rating: body.rating,
          title: body.title,
          body: body.body,
          status: ReviewStatus.APPROVED,
        },
        create: {
          userId: user.id,
          productId: product.id,
          rating: body.rating,
          title: body.title,
          body: body.body,
          status: ReviewStatus.APPROVED,
        },
      });
    }
  }

  const summary = {
    users: await prisma.user.count({ where: { deletedAt: null } }),
    categories: await prisma.category.count({ where: { deletedAt: null } }),
    collections: await prisma.collection.count({ where: { deletedAt: null } }),
    products: await prisma.product.count({
      where: { deletedAt: null, status: ProductStatus.ACTIVE },
    }),
    orders: await prisma.order.count({ where: { orderNumber: { startsWith: 'SEED-' } } }),
    reviews: await prisma.review.count(),
    adminEmail,
    customerPassword: defaultPassword,
    hint: 'Login with SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD or any seeded customer email / SEED_USER_PASSWORD',
  };

  // eslint-disable-next-line no-console
  console.log(JSON.stringify(summary, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
