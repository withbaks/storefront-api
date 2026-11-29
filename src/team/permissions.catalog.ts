export type PermissionDef = {
  code: string;
  name: string;
  description: string;
};

/** Seeded permission catalog — codes are fixed; admins assign them to roles. */
export const PERMISSION_CATALOG: PermissionDef[] = [
  { code: 'dashboard.read', name: 'View dashboard', description: 'View admin dashboard stats' },
  { code: 'audit.read', name: 'View audit logs', description: 'View system audit logs' },
  { code: 'customers.read', name: 'View customers', description: 'List and view customers' },
  { code: 'customers.write', name: 'Manage customers', description: 'Update customer status' },
  { code: 'products.read', name: 'View products', description: 'List and view products' },
  { code: 'products.write', name: 'Manage products', description: 'Create, update, and delete products' },
  { code: 'categories.read', name: 'View categories', description: 'List categories' },
  {
    code: 'categories.write',
    name: 'Manage categories',
    description: 'Create, update, and delete categories and tags',
  },
  { code: 'collections.read', name: 'View collections', description: 'List and view collections' },
  {
    code: 'collections.write',
    name: 'Manage collections',
    description: 'Create, update, and delete collections',
  },
  { code: 'inventory.read', name: 'View inventory', description: 'View stock levels' },
  { code: 'inventory.write', name: 'Manage inventory', description: 'Adjust inventory levels' },
  { code: 'media.read', name: 'View media', description: 'List media library assets' },
  { code: 'media.write', name: 'Manage media', description: 'Upload and manage media assets' },
  { code: 'orders.read', name: 'View orders', description: 'List and view orders' },
  {
    code: 'orders.write',
    name: 'Manage orders',
    description: 'Update orders, shipments, refunds, and payments',
  },
  { code: 'payments.read', name: 'View payments', description: 'View payment instructions' },
  { code: 'payments.write', name: 'Manage payments', description: 'Update payment instructions' },
  { code: 'coupons.read', name: 'View coupons', description: 'List coupons' },
  { code: 'coupons.write', name: 'Manage coupons', description: 'Create, update, and delete coupons' },
  { code: 'shipping.read', name: 'View shipping', description: 'List shipping methods' },
  {
    code: 'shipping.write',
    name: 'Manage shipping',
    description: 'Create, update, and delete shipping methods',
  },
  { code: 'currencies.read', name: 'View currencies', description: 'List store currencies' },
  {
    code: 'currencies.write',
    name: 'Manage currencies',
    description: 'Create, update, and delete currencies',
  },
  { code: 'reviews.write', name: 'Moderate reviews', description: 'Moderate product reviews' },
  {
    code: 'custom_requests.read',
    name: 'View custom requests',
    description: 'List and view custom requests',
  },
  {
    code: 'custom_requests.write',
    name: 'Manage custom requests',
    description: 'Update custom request status',
  },
  { code: 'blog.read', name: 'View blog posts', description: 'List and view blog posts' },
  {
    code: 'blog.write',
    name: 'Manage blog posts',
    description: 'Create, update, and delete blog posts',
  },
  { code: 'team.read', name: 'View team', description: 'List team members and invitations' },
  {
    code: 'team.write',
    name: 'Manage team',
    description: 'Invite, update, suspend, and remove team members',
  },
  { code: 'roles.read', name: 'View roles', description: 'List roles and permissions' },
  { code: 'roles.write', name: 'Manage roles', description: 'Create, update, and delete roles' },
];

export const ALL_PERMISSION_CODES = PERMISSION_CATALOG.map((p) => p.code);

export const VIEWER_PERMISSION_CODES = ALL_PERMISSION_CODES.filter((c) => c.endsWith('.read'));

export const EDITOR_PERMISSION_CODES = [
  'dashboard.read',
  'audit.read',
  'customers.read',
  'products.read',
  'products.write',
  'categories.read',
  'categories.write',
  'collections.read',
  'collections.write',
  'inventory.read',
  'inventory.write',
  'media.read',
  'media.write',
  'orders.read',
  'orders.write',
  'payments.read',
  'coupons.read',
  'coupons.write',
  'shipping.read',
  'shipping.write',
  'currencies.read',
  'reviews.write',
  'custom_requests.read',
  'custom_requests.write',
  'blog.read',
  'blog.write',
] as const;

export const SYSTEM_ROLE_SLUGS = {
  ADMIN: 'admin',
  EDITOR: 'editor',
  VIEWER: 'viewer',
} as const;
