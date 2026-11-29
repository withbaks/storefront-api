# Audit Logs Frontend Contract

> Copy into a Cursor/Codex session on `/storefront` to build the admin audit log viewer.

---

Base API: `{API_ORIGIN}/api/v1`  
Auth: `Authorization: Bearer <accessToken>`  
Permission: `audit.read`  
Envelope: business payload is in `response.data`.

## Endpoint

```http
GET /admin/audit-logs?page=1&pageSize=20
```

Also used for member activity:

```http
GET /admin/team/members/:id/activity?page=1&pageSize=20
```

(Same row shape; filtered to that member’s `actorUserId`.)

### Query

| Param | Type | Default | Notes |
|---|---|---|---|
| `page` | number | `1` | Offset pagination |
| `pageSize` | number | `20` | 1–100 |
| `cursor` / `limit` | string / number | — | Optional cursor mode (same as other admin lists) |

### Response `data` (offset)

```ts
type OffsetPage<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

type AuditLog = {
  id: string;
  action: string;              // machine code, e.g. "product.update"
  description: string;         // human-readable, e.g. "Updated product (cuid…)"
  entityType: string;          // e.g. "Product"
  entityId: string | null;
  metadata: Record<string, unknown> | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;           // ISO
  actorUserId: string | null;
  actorName: string | null;    // "First Last" or email fallback
  actorEmail: string | null;
  actor: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    name: string | null;       // same as actorName
  } | null;
};

// data: OffsetPage<AuditLog>
```

## UI guidance

| Column | Field |
|---|---|
| When | `createdAt` |
| Who | `actorName` + `actorEmail` (show “System” if both null) |
| What | `description` (primary); keep `action` for filters/debug |
| Target | optional `entityType` / `entityId` link when useful |

Do **not** invent action labels client-side — prefer `description`. Raw `action` + `metadata` remain available for detail drawers.
