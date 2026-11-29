#!/usr/bin/env bash
# End-to-end API smoke across major route groups.
set -u
BASE="${BASE_URL:-http://127.0.0.1:3000/api/v1}"
PASS=0
FAIL=0
SKIP=0
RESULTS=()

json_field() {
  node -e "const d=JSON.parse(process.argv[1]); const p=process.argv[2].split('.'); let v=d; for (const k of p){ if(v&&typeof v==='object'){v=v.data!==undefined&&p[0]!=='data'&&!('statusCode' in (d))?v:v;} } 
  // Prefer envelope .data then root
  let root=JSON.parse(process.argv[1]);
  let cur = root.data !== undefined ? root.data : root;
  for (const k of process.argv[2].split('.')) {
    if (cur == null) { console.log(''); process.exit(0); }
    cur = cur[k];
  }
  if (cur === undefined || cur === null) console.log('');
  else if (typeof cur === 'object') console.log(JSON.stringify(cur));
  else console.log(String(cur));
" "$1" "$2"
}

check() {
  local name="$1"
  local method="$2"
  local path="$3"
  local expect="$4"
  shift 4
  local body_file
  body_file=$(mktemp)
  local code
  code=$(curl -sS -o "$body_file" -w "%{http_code}" -X "$method" "$BASE$path" "$@" || echo "000")
  local body
  body=$(cat "$body_file")
  rm -f "$body_file"
  if [[ "$code" == "$expect" ]]; then
    PASS=$((PASS+1))
    RESULTS+=("PASS  $code  $name")
    echo "$body"
    return 0
  else
    FAIL=$((FAIL+1))
    RESULTS+=("FAIL  got=$code expect=$expect  $name")
    echo "$body" >&2
    echo "" 
    return 1
  fi
}

echo "=== E2E against $BASE ==="

# ── Health ──────────────────────────────────────────────
check "health live" GET "/health/live" 200 >/dev/null
check "health ready" GET "/health/ready" 200 >/dev/null

# ── Public catalog ──────────────────────────────────────
PROD_JSON=$(check "list products" GET "/products" 200) || PROD_JSON="{}"
SLUG=$(json_field "$PROD_JSON" "items.0.slug")
if [[ -z "$SLUG" || "$SLUG" == "undefined" ]]; then SLUG="classic-tee"; fi
check "product by slug" GET "/products/$SLUG" 200 >/dev/null
check "list categories" GET "/categories" 200 >/dev/null
check "category apparel" GET "/categories/apparel" 200 >/dev/null
check "currencies" GET "/currencies" 200 >/dev/null
check "currency convert" GET "/currencies/convert?amount=10&from=USD&to=GBP" 200 >/dev/null || \
check "currency convert alt" GET "/currencies/convert?amount=10&currency=GBP" 200 >/dev/null || true
check "shipping methods" GET "/shipping/methods" 200 >/dev/null
check "product reviews list" GET "/products/$SLUG/reviews" 200 >/dev/null

# ── Auth: admin login (seeded) ──────────────────────────
ADMIN_LOGIN=$(check "admin login" POST "/auth/login" 200 \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"AdminPass1!"}') || ADMIN_LOGIN="{}"
ADMIN_TOKEN=$(json_field "$ADMIN_LOGIN" "tokens.accessToken")
ADMIN_REFRESH=$(json_field "$ADMIN_LOGIN" "tokens.refreshToken")

if [[ -z "$ADMIN_TOKEN" ]]; then
  echo "FATAL: admin login failed — cannot continue auth/admin flows" >&2
  printf '%s\n' "${RESULTS[@]}"
  echo "PASS=$PASS FAIL=$FAIL"
  exit 1
fi

AUTH_A=(-H "Authorization: Bearer $ADMIN_TOKEN")

check "auth me (admin)" GET "/auth/me" 200 "${AUTH_A[@]}" >/dev/null
check "auth sessions" GET "/auth/sessions" 200 "${AUTH_A[@]}" >/dev/null
check "auth refresh" POST "/auth/refresh" 200 \
  -H 'Content-Type: application/json' \
  -d "{\"refreshToken\":\"$ADMIN_REFRESH\"}" >/tmp/e2e_refresh.json || true
if [[ -f /tmp/e2e_refresh.json ]]; then
  NEW_ADMIN=$(json_field "$(cat /tmp/e2e_refresh.json)" "accessToken")
  if [[ -n "$NEW_ADMIN" ]]; then ADMIN_TOKEN="$NEW_ADMIN"; AUTH_A=(-H "Authorization: Bearer $ADMIN_TOKEN"); fi
fi

# ── Register customer + verify via DB ───────────────────
EMAIL="e2e_$(date +%s)@example.com"
PASSWD='Customer1!'
check "register customer" POST "/auth/register" 201 \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWD\",\"firstName\":\"E2E\",\"lastName\":\"User\"}" >/dev/null

# Mark verified in DB (email is log-only)
export DATABASE_URL="${DATABASE_URL:-postgresql://ecommerce:ecommerce@localhost:5433/ecommerce?schema=public}"
node <<NODE
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
(async () => {
  await p.user.update({ where: { email: '$EMAIL' }, data: { emailVerifiedAt: new Date() } });
  await p.\$disconnect();
})();
NODE

CUST_LOGIN=$(check "customer login" POST "/auth/login" 200 \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWD\"}") || CUST_LOGIN="{}"
CUST_TOKEN=$(json_field "$CUST_LOGIN" "tokens.accessToken")
AUTH_C=(-H "Authorization: Bearer $CUST_TOKEN")

check "forgot password" POST "/auth/forgot-password" 202 \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\"}" >/dev/null
check "resend verification" POST "/auth/resend-verification" 202 \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\"}" >/dev/null

# ── Users / addresses ───────────────────────────────────
check "get profile" GET "/users" 200 "${AUTH_C[@]}" >/dev/null
check "patch profile" PATCH "/users" 200 "${AUTH_C[@]}" \
  -H 'Content-Type: application/json' \
  -d '{"firstName":"E2E2"}' >/dev/null
ADDR=$(check "create address" POST "/users/addresses" 201 "${AUTH_C[@]}" \
  -H 'Content-Type: application/json' \
  -d '{"fullName":"E2E User","line1":"1 Test St","city":"London","postalCode":"E1 1AA","country":"GB","phone":"+441234"}') || ADDR="{}"
ADDR_ID=$(json_field "$ADDR" "id")
check "list addresses" GET "/users/addresses" 200 "${AUTH_C[@]}" >/dev/null
if [[ -n "$ADDR_ID" ]]; then
  check "set default address" POST "/users/addresses/$ADDR_ID/default" 200 "${AUTH_C[@]}" >/dev/null || \
  check "set default address 201" POST "/users/addresses/$ADDR_ID/default" 201 "${AUTH_C[@]}" >/dev/null || true
fi

# ── Wishlist / notifications ────────────────────────────
PROD_ID=$(json_field "$PROD_JSON" "items.0.id")
if [[ -z "$PROD_ID" ]]; then
  PROD_ID=$(node -e "const {PrismaClient}=require('@prisma/client'); const p=new PrismaClient(); p.product.findFirst({where:{slug:'classic-tee'}}).then(x=>{console.log(x.id); return p.\$disconnect()})")
fi
check "wishlist add" POST "/wishlist/items" 201 "${AUTH_C[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"productId\":\"$PROD_ID\"}" >/dev/null || \
check "wishlist add 200" POST "/wishlist/items" 200 "${AUTH_C[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"productId\":\"$PROD_ID\"}" >/dev/null || true
check "wishlist list" GET "/wishlist" 200 "${AUTH_C[@]}" >/dev/null
check "notifications list" GET "/notifications" 200 "${AUTH_C[@]}" >/dev/null

# ── Cart + coupon ───────────────────────────────────────
VARIANT_ID=$(node -e "const {PrismaClient}=require('@prisma/client'); const p=new PrismaClient(); p.productVariant.findFirst({where:{product:{slug:'classic-tee'}}}).then(x=>{console.log(x.id); return p.\$disconnect()})")
check "get cart" GET "/cart" 200 "${AUTH_C[@]}" >/dev/null
ITEM=$(check "add cart item" POST "/cart/items" 201 "${AUTH_C[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"variantId\":\"$VARIANT_ID\",\"quantity\":1}") || \
ITEM=$(check "add cart item 200" POST "/cart/items" 200 "${AUTH_C[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"variantId\":\"$VARIANT_ID\",\"quantity\":1}") || ITEM="{}"
ITEM_ID=$(json_field "$ITEM" "items.0.id")
if [[ -z "$ITEM_ID" ]]; then ITEM_ID=$(json_field "$ITEM" "id"); fi

# Admin creates coupon
COUPON_CODE="E2E$(date +%s | tail -c 6)"
check "admin create coupon" POST "/admin/coupons" 201 "${AUTH_A[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"code\":\"$COUPON_CODE\",\"type\":\"PERCENTAGE\",\"value\":\"10\",\"isActive\":true}" >/dev/null || \
check "admin create coupon 200" POST "/admin/coupons" 200 "${AUTH_A[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"code\":\"$COUPON_CODE\",\"type\":\"PERCENTAGE\",\"value\":\"10\",\"isActive\":true}" >/dev/null || true
check "apply coupon" POST "/cart/coupon" 200 "${AUTH_C[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"code\":\"$COUPON_CODE\"}" >/dev/null || true

# ── Shipping + checkout preview / order ─────────────────
SHIP_JSON=$(curl -sS "$BASE/shipping/methods")
SHIP_ID=$(json_field "$SHIP_JSON" "0.id")
if [[ -z "$SHIP_ID" ]]; then SHIP_ID=$(json_field "$SHIP_JSON" "data.0.id"); fi
if [[ -z "$SHIP_ID" ]]; then
  SHIP_ID=$(node -e "const {PrismaClient}=require('@prisma/client'); const p=new PrismaClient(); p.shippingMethod.findFirst({where:{isActive:true,deletedAt:null}}).then(async x=>{ if(!x){ x=await p.shippingMethod.create({data:{name:'Standard',price:5,isActive:true,position:0}}); } console.log(x.id); await p.\$disconnect(); })")
fi

ADDR_BODY='{"fullName":"E2E User","line1":"1 Test St","city":"London","postalCode":"E1 1AA","country":"GB"}'
check "checkout preview" POST "/checkout/preview" 200 "${AUTH_C[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"shippingMethodId\":\"$SHIP_ID\",\"shippingAddress\":$ADDR_BODY}" >/dev/null

ORDER=$(check "create order" POST "/orders" 201 "${AUTH_C[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"shippingMethodId\":\"$SHIP_ID\",\"shippingAddress\":$ADDR_BODY}") || \
ORDER=$(check "create order 200" POST "/orders" 200 "${AUTH_C[@]}" \
  -H 'Content-Type: application/json' \
  -d "{\"shippingMethodId\":\"$SHIP_ID\",\"shippingAddress\":$ADDR_BODY}") || ORDER="{}"
ORDER_ID=$(json_field "$ORDER" "id")
check "list orders" GET "/orders" 200 "${AUTH_C[@]}" >/dev/null
if [[ -n "$ORDER_ID" ]]; then
  check "get order" GET "/orders/$ORDER_ID" 200 "${AUTH_C[@]}" >/dev/null
  # Payment initiate — may fail if Stripe key is placeholder; accept 201/200 or 502/400 from Stripe
  PAY_CODE=$(curl -sS -o /tmp/e2e_pay.json -w "%{http_code}" -X POST "$BASE/orders/$ORDER_ID/payments" \
    "${AUTH_C[@]}" -H 'Idempotency-Key: e2e-pay-1' -H 'Content-Type: application/json' -d '{}')
  if [[ "$PAY_CODE" == "201" || "$PAY_CODE" == "200" ]]; then
    PASS=$((PASS+1)); RESULTS+=("PASS  $PAY_CODE  initiate payment")
  else
    SKIP=$((SKIP+1)); RESULTS+=("SKIP  $PAY_CODE  initiate payment (Stripe key/network — expected in local)")
  fi
  check "cancel order" POST "/orders/$ORDER_ID/cancel" 200 "${AUTH_C[@]}" >/dev/null || \
  check "cancel order 201" POST "/orders/$ORDER_ID/cancel" 201 "${AUTH_C[@]}" >/dev/null || true
fi

# ── Admin endpoints ─────────────────────────────────────
check "admin stats" GET "/admin/stats" 200 "${AUTH_A[@]}" >/dev/null
check "admin customers" GET "/admin/customers" 200 "${AUTH_A[@]}" >/dev/null
check "admin products" GET "/admin/products" 200 "${AUTH_A[@]}" >/dev/null
check "admin orders" GET "/admin/orders" 200 "${AUTH_A[@]}" >/dev/null
check "admin orders csv" GET "/admin/orders/export.csv" 200 "${AUTH_A[@]}" >/dev/null
check "admin coupons" GET "/admin/coupons" 200 "${AUTH_A[@]}" >/dev/null
check "admin shipping methods" GET "/admin/shipping-methods" 200 "${AUTH_A[@]}" >/dev/null
check "admin categories" GET "/admin/categories" 200 "${AUTH_A[@]}" >/dev/null
check "admin low stock" GET "/admin/inventory/low-stock" 200 "${AUTH_A[@]}" >/dev/null
check "admin audit logs" GET "/admin/audit-logs" 200 "${AUTH_A[@]}" >/dev/null

# Admin create category
check "admin create category" POST "/admin/categories" 201 "${AUTH_A[@]}" \
  -H 'Content-Type: application/json' \
  -d '{"name":"E2E Cat","slug":"e2e-cat-'$(date +%s)'"}' >/dev/null || true

# Admin get seeded product
ADMIN_PROD=$(check "admin get product" GET "/admin/products" 200 "${AUTH_A[@]}") || ADMIN_PROD="{}"
APID=$(json_field "$ADMIN_PROD" "items.0.id")
if [[ -n "$APID" ]]; then
  check "admin product detail" GET "/admin/products/$APID" 200 "${AUTH_A[@]}" >/dev/null
  check "admin list variants" GET "/admin/products/$APID/variants" 200 "${AUTH_A[@]}" >/dev/null
fi

# Unauthorized checks
check "admin without token -> 401" GET "/admin/stats" 401 >/dev/null
check "customer cannot admin" GET "/admin/stats" 403 "${AUTH_C[@]}" >/dev/null

# Logout
check "logout" POST "/auth/logout" 204 \
  -H "Authorization: Bearer $CUST_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{}' >/dev/null || \
check "logout 200" POST "/auth/logout" 200 \
  -H "Authorization: Bearer $CUST_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{}' >/dev/null || true

echo ""
echo "=== Results ==="
printf '%s\n' "${RESULTS[@]}"
echo ""
echo "PASS=$PASS FAIL=$FAIL SKIP=$SKIP"
if [[ "$FAIL" -gt 0 ]]; then exit 1; fi
exit 0
