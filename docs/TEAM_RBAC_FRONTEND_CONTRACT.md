# Team / Roles / Permissions Frontend Contract

> **How to use this file:** Copy everything below the line into a Cursor/Codex agent session on `/storefront` as the implementation brief for **team management + RBAC UI only**. Do not invent endpoints. The backend already exists; integrate against it.

---

You are a senior frontend engineer. Implement **admin team management UI** (+ public join page) against the NestJS storefront API.

Base API: `{API_ORIGIN}/api/v1`  
Auth: `Authorization: Bearer <accessToken>` on all `/admin/*` routes.  
Envelope: read business payloads from `response.data`. Errors: `code` + `message` (+ optional `errors`).

## 1. Locked decisions

| Decision | Locked choice |
|---|---|
| Tenancy | Single store; one global staff pool |
| Staff gate | User must be `role === 'ADMIN'` **and** an active `TeamMember` |
| Permissions | Seeded catalog only — list + assign to roles; no create/delete of permission codes |
| Default roles | System: `admin`, `editor`, `viewer` (`isSystem: true`) |
| Invite link | Email → `{FRONTEND_URL}/team/join?token=...` (TTL default 72h) |
| Accept invite | Public `POST`; new users must set `password`; existing email gets membership |
| Last admin | Cannot remove / suspend / demote the last active admin |
| Admin role | System `admin` role is locked (cannot edit/delete) |

## 2. Routes to build

### Public

| Route | Purpose |
|---|---|
| `/team/join?token=` | Accept invitation (set password if new account) |

### Admin (requires permissions below)

| Route | Purpose | Permission |
|---|---|---|
| `/admin/team` | Members list + pending invites | `team.read` |
| `/admin/team/members/[id]` | Member detail, role edit, suspend/reactivate/remove, activity | `team.read` / `team.write` |
| `/admin/roles` | Roles list + create | `roles.read` / `roles.write` |
| `/admin/roles/[id]` | Edit role permissions / delete custom roles | `roles.read` / `roles.write` |

Gate every admin nav item and mutation by permission codes (see §6). A `viewer` should see read-only UI; hide write actions without the matching `*.write` code.

## 3. Types (from API `data`)

```ts
type Permission = {
  id: string;
  code: string;          // e.g. "products.write"
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
};

type TeamRole = {
  id: string;
  name: string;
  slug: string;          // "admin" | "editor" | "viewer" | custom
  description: string | null;
  isSystem: boolean;
  permissions: Array<Pick<Permission, 'id' | 'code' | 'name' | 'description'>>;
  _count: { members: number };
  createdAt: string;
  updatedAt: string;
};

type TeamMemberStatus = 'ACTIVE' | 'SUSPENDED';

type TeamMember = {
  id: string;
  userId: string;
  teamRoleId: string;
  status: TeamMemberStatus;
  invitedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  user: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    role: 'CUSTOMER' | 'ADMIN';
    status: 'ACTIVE' | 'DISABLED';
    emailVerifiedAt: string | null;
    createdAt: string;
  };
  teamRole: {
    id: string;
    name: string;
    slug: string;
    // + permissions on detail responses
    permissions?: Array<Pick<Permission, 'id' | 'code' | 'name'>>;
  };
  invitedBy: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
  } | null;
};

type TeamInvitation = {
  id: string;
  email: string;
  teamRoleId: string;
  invitedByUserId: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  teamRole: { id: string; name: string; slug: string };
  invitedBy?: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
  };
};

type OffsetPage<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};
```

## 4. Public API

### 4.1 Accept invite

`POST /auth/team/accept-invite` — **Public**, no Bearer

**Body:**

```ts
{
  token: string;           // from ?token= query
  password?: string;       // required if no account exists for invite email
                           // 8–128 chars, ≥1 letter + ≥1 digit, not common
  firstName?: string;      // ≤100
  lastName?: string;       // ≤100
}
```

**`data`:** `TeamMember`  
Does **not** return auth tokens — after success, send user to login.

**Error codes:**

| code | When |
|---|---|
| `INVALID_INVITATION` | Bad / used / revoked token |
| `INVITATION_EXPIRED` | Past `expiresAt` |
| `PASSWORD_REQUIRED` | New email, no password |
| `ALREADY_TEAM_MEMBER` | Already on the team |

## 5. Admin API

All under `/api/v1/admin/*`. Require Bearer + `Role.ADMIN` + listed permission.

### 5.1 Permissions (catalog)

`GET /admin/permissions` — `roles.read`  
**`data`:** `Permission[]` (seeded; do not offer create/delete UI)

### 5.2 Roles

| Method | Path | Perm | Notes |
|---|---|---|---|
| `GET` | `/admin/roles` | `roles.read` | `TeamRole[]` |
| `GET` | `/admin/roles/:id` | `roles.read` | |
| `POST` | `/admin/roles` | `roles.write` | create custom role |
| `PATCH` | `/admin/roles/:id` | `roles.write` | edit name/description/permissions |
| `DELETE` | `/admin/roles/:id` | `roles.write` | custom only; no members |

**Create body:**

```ts
{
  name: string;                 // 1–100
  slug?: string;                // optional; auto from name
  description?: string;         // ≤500
  permissionCodes: string[];    // ≥1, must exist in catalog
}
```

**Update body:** any of `name`, `description`, `permissionCodes` (full replace of codes when sent).

**Locked:**
- Cannot modify/delete system `admin` role (`SYSTEM_ROLE_LOCKED`)
- Cannot delete any `isSystem` role
- Cannot delete role with members (`ROLE_IN_USE`)
- Reserved slugs: `admin`, `editor`, `viewer`

Editor/viewer system roles **can** have permission sets updated.

### 5.3 Invitations

| Method | Path | Perm |
|---|---|---|
| `GET` | `/admin/team/invitations` | `team.read` |
| `POST` | `/admin/team/invitations` | `team.write` |
| `DELETE` | `/admin/team/invitations/:id` | `team.write` |

**Create body:**

```ts
{ email: string; roleId: string }
```

**`data` (create):** invitation (no raw token returned; email carries link)  
Pending list only includes non-accepted, non-revoked, non-expired invites.

**Errors:** `ALREADY_TEAM_MEMBER`, `ROLE_NOT_FOUND`

### 5.4 Members

| Method | Path | Perm |
|---|---|---|
| `GET` | `/admin/team/members?page&pageSize` | `team.read` |
| `GET` | `/admin/team/members/:id` | `team.read` |
| `PATCH` | `/admin/team/members/:id` | `team.write` |
| `DELETE` | `/admin/team/members/:id` | `team.write` |
| `POST` | `/admin/team/members/:id/suspend` | `team.write` |
| `POST` | `/admin/team/members/:id/reactivate` | `team.write` |
| `GET` | `/admin/team/members/:id/activity?page&pageSize` | `team.read` |

**Update role body:** `{ roleId: string }`

**List `data`:** `OffsetPage<TeamMember>`  
**Activity `data`:** paginated audit rows for that member’s `userId` — same enriched shape as `GET /admin/audit-logs` (`description`, `actorName`, `actorEmail`, `actor`, `action`, `entityType`, `entityId`, `metadata`, `createdAt`, …). See `docs/AUDIT_LOGS_FRONTEND_CONTRACT.md`.

**Errors:**

| code | When |
|---|---|
| `TEAM_MEMBER_NOT_FOUND` | Bad id |
| `CANNOT_REMOVE_SELF` / `CANNOT_SUSPEND_SELF` | Self-service blocked |
| `LAST_ADMIN_PROTECTED` | Would leave zero active admins |

Suspend revokes their sessions immediately.

## 6. Permission catalog (gate admin UI)

Use these codes for nav + button visibility. Existing admin APIs now require them too.

| Area | Codes |
|---|---|
| Dashboard | `dashboard.read`, `audit.read` |
| Customers | `customers.read`, `customers.write` |
| Catalog | `products.read/write`, `categories.read/write`, `collections.read/write`, `inventory.read/write`, `media.read/write` |
| Commerce | `orders.read/write`, `payments.read/write`, `coupons.read/write`, `shipping.read/write`, `currencies.read/write` |
| Moderation | `reviews.write`, `custom_requests.read/write` |
| Blog | `blog.read`, `blog.write` |
| Team | `team.read`, `team.write`, `roles.read`, `roles.write` |

**Default role intent:**
- `admin` — all codes
- `editor` — catalog + orders write; customers/audit/dashboard read; **no** team/roles/currencies write
- `viewer` — all `*.read` only

## 7. Auth / 403 behavior for admin shell

After login, if `user.role !== 'ADMIN'`, keep out of `/admin`.

On any admin call, handle:

| HTTP | `code` | UX |
|---|---|---|
| 403 | `TEAM_MEMBERSHIP_REQUIRED` | Not on team — show access denied |
| 403 | `TEAM_MEMBER_SUSPENDED` | Account suspended — force logout / message |
| 403 | `INSUFFICIENT_PERMISSIONS` | Hide/disable action; optional toast (`errors` may list missing codes) |
| 403 | `FORBIDDEN` | Generic role gate |

**Recommended:** after admin login, `GET /admin/roles` is not enough for “my permissions”. Derive permissions from the current user’s membership:

1. `GET /admin/team/members` (or detail) and find row where `userId === me.id`, **or**
2. Treat 403 `INSUFFICIENT_PERMISSIONS` as source of truth and optimistically hide by role slug until you add a dedicated “me” endpoint (not in this API yet).

Practical v1: load `GET /admin/team/members?pageSize=100`, find self, use `teamRole.permissions[].code` (fetch member detail if list omits nested permissions).

## 8. UI checklist

- [ ] `/team/join` reads `token`, submits accept-invite; password field if new user
- [ ] Team page: members table (email, name, role, status) + pending invites
- [ ] Invite modal: email + role select
- [ ] Member detail: change role, suspend/reactivate, remove, activity log
- [ ] Roles page: list system + custom; create custom with multi-select permission codes
- [ ] Lock UI for `slug === 'admin'` edit/delete; block delete for all `isSystem`
- [ ] Hide admin features the current member’s permissions do not include
- [ ] Never show raw invite tokens; never invent permission codes

## 9. Out of scope

- Multi-store / org switcher
- Creating custom permission codes
- Returning JWT from accept-invite (login separately)
- Changing existing customer-facing auth flows
