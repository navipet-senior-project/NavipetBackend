# NaviPet Backend

## Project purpose

NaviPet Backend is the TypeScript API for the NaviPet indoor/outdoor campus navigation
application. It provides the trusted server boundary between the Flutter client
and Supabase for authenticated user features such as profiles, class schedules,
and task progress. It also serves campus place data and supports
[indoor navigation](#indoor-navigation-architecture).

The service does not manage passwords or create a separate identity system.
Supabase Auth owns user identity, while this backend validates access tokens,
applies application rules, and performs normal user data access under Supabase
Row Level Security (RLS).

## Architecture

The backend uses Fastify and separates runtime concerns from application
features:

- `src/server.ts` loads the environment, starts the HTTP server, and handles
  graceful shutdown.
- `src/app.ts` creates the Fastify application and registers infrastructure and
  feature plugins.
- `src/config/` validates runtime configuration before the server accepts
  traffic.
- `src/plugins/` owns authentication, Supabase clients, CORS, rate limiting,
  error handling, and API documentation infrastructure.
- `src/modules/` contains feature routes and their schemas.
- `src/common/` contains shared application errors and error codes.
- `supabase/schema.sql` defines application tables, triggers, constraints,
  indexes, and RLS policies.

Dependencies flow inward through Fastify decorators and explicit interfaces.
Routes consume validated configuration, authenticated identity, and scoped
Supabase resources without constructing those dependencies themselves. The
application can therefore be built in isolation for automated tests without
starting a network listener.

## Local API testing with Swagger UI

Use Node.js 22 or newer and npm 11 or newer. From the repository root, install
the dependencies and create a local environment file:

```bash
npm ci
cp .env.example .env
```

Set the following values in `.env` for your Supabase project:

```env
DOCS_ENABLED=true
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_ANON_KEY=<publishable-or-anon-key>
SUPABASE_JWT_ISSUER=https://<project-ref>.supabase.co/auth/v1
SUPABASE_JWT_AUDIENCE=authenticated
SUPABASE_SERVICE_ROLE_KEY=<server-only-service-role-key>
```

The publishable key belongs in `SUPABASE_ANON_KEY`. `SUPABASE_SERVICE_ROLE_KEY`
is required by server-only administrative operations, including password-reset
session revocation and profile avatar uploads. Copy it from Supabase Dashboard →
Project Settings → API → the service-role secret. Never expose it to a client
or commit it to source control.

Start the development server:

```bash
npm run dev
```

Open <http://127.0.0.1:3000/docs/> to view the available operations. Use **Download OpenAPI JSON** to save the two-space-formatted specification; the download is also available at `/docs/openapi.json`. Select an
operation, choose **Try it out**, enter any required parameters, and choose
**Execute**.

For a protected route, first obtain a Supabase access token by signing in
through the Flutter client or Supabase Auth. Choose **Authorize** in Swagger UI
and paste the raw access token without adding the `Bearer` prefix; Swagger UI
adds that prefix to the request. Select **Authorize**, close the dialog, and
execute the protected operation.

Use <http://127.0.0.1:3000/health> to confirm that the backend is running. Press
`Ctrl+C` in the terminal to stop the server.

## Authentication

Supabase Auth is the only identity provider.

1. The Flutter client signs in through Supabase Auth. Anonymous Supabase users
   are supported.
2. Supabase returns an access token to the client.
3. The client sends that token as `Authorization: Bearer <access-token>` when
   calling a protected backend route.
4. The authentication plugin parses the bearer token and requests its claims
   through the Supabase public client.
5. The backend validates the subject UUID, issuer, audience, and expiration.
6. A successful check stores the trusted user identity and original access
   token on the Fastify request for protected handlers.

Password-recovery sessions are purpose-scoped. Apply the SQL migrations in
order—[`20260904`](supabase/migrations/20260904_add_recovery_session_purpose_hook.sql),
[`20260905`](supabase/migrations/20260905_classify_recovery_otp_sessions.sql),
then [`20260906`](supabase/migrations/20260906_persist_standard_otp_sessions.sql)—in
the Supabase SQL Editor, then configure `public.custom_access_token_hook` as
**Authentication > Hooks > Custom Access Token Hook**. The backend records a
short-lived recovery intent after it sends a reset email; the hook consumes that
intent when it issues the OTP session and adds a signed `session_purpose` claim.
Ordinary API routes require `standard`, while only `POST /auth/reset-password`
accepts `recovery`. The server rejects refresh for non-standard sessions and
revokes the recovery session after a successful password change.

After `POST /auth/verify-otp` successfully verifies an `email_change` code, the
backend sends a plain receipt to the new address through Resend. Set the
server-only `RESEND_API_KEY` in Render to enable delivery, and ensure
`noreply@navipet.me` is an approved Resend sender. The receipt contains no
verification link; the existing six-digit Supabase email completes the change.
If receipt delivery fails or the key is absent, the route logs the problem and
still returns the new session because the verification code has been consumed.

`POST /auth/register` requires `role`: `student` or `professor`. The backend
passes it to Supabase as sign-up metadata, and the `handle_new_user` trigger
copies it to `profiles.role` (any other value is stored as `null`). Role is
self-declared and can be changed later with `PATCH /profiles/me`, so never use
it for authorization.

Missing, malformed, expired, or otherwise invalid credentials return a generic
`401 Authentication required` response. The backend never accepts a user ID
from request data as proof of identity.

## Class schedules

`POST /classes` accepts a CSULB time range such as `8-8:50AM` in `time`, or a
pair of `startTime` and `endTime` values. Classes start at or after 6:00 AM and
end later the same day by 11:59 PM. Meetings last 25 minutes to 10 hours,
inclusive. Pick any time within those limits. List each meeting weekday once,
using numbers 1 (Monday) through 7 (Sunday).

`PATCH /classes/:classId` can change either endpoint on its own. The server
checks the resulting interval when the request sends a time field. Requests
with invalid fields or meeting times return `422 VALIDATION_ERROR`. Overlaps
return `409 CLASS_TIME_CONFLICT` with the conflicting courses, days, and
times in the message when available, plus structured `conflicts` details.

## Indoor navigation architecture

Indoor navigation spans three codebases. This repository is only the data and
credential backend; the Flutter app hands off to a Unity AR runtime that
localizes and guides with MultiSet. This section describes the merged code on
each side's default branch at the time of writing (backend `main`; Flutter and
Unity `origin/main`).

### Responsibilities

| Part | Owns | Does not do |
| --- | --- | --- |
| Backend (this repo) | Room destinations, active door poses (`vec_destination_points`), optional per-room Wi-Fi fingerprints, and the MultiSet token exchange. | Route planning, localization, or receiving camera frames. |
| Flutter app | Search and place detail, the handoff request to Unity, floor confirmation and barometer evidence, token fetch. | Convert coordinates; it passes MapSet-frame poses through unchanged. |
| Unity AR runtime | MultiSet localization (the SDK calls MultiSet directly), the on-device route and guidance HUD. | Call this backend itself; the token arrives in the Flutter request. |

### Data flow

All three API calls require a Supabase bearer session. Autocomplete and place
detail can return VEC rooms without `SUPABASE_SERVICE_ROLE_KEY`, but their
indoor fields require that server-side key.

1. Flutter searches campus places (`GET /autocomplete`). A VEC room's
   `navigation.indoorDestinationId` comes from its active door point when one
   is available.
2. Flutter opens `GET /places/:placeId`. When the room has an active door with a
   heading, `place.indoor` contains the door pose in the MapSet frame. See
   [Swagger UI](#local-api-testing-with-swagger-ui) for the response schema. If
   the active door lacks a heading, the backend omits `place.indoor` and logs
   the omission.
3. Flutter continues with indoor navigation only if place detail returns
   `place.indoor`. It then calls `POST /indoor/ar-token` (see
   [Indoor AR token exchange](#indoor-ar-token-exchange)) and starts the Unity
   activity with the door pose, the token, and optional floor evidence.
4. After the handoff, Unity localizes against the MapSet with that token and
   routes to the door pose. Backend, Flutter, and Unity all use one coordinate
   frame, so nothing converts between them.

### Backend routing boundary

The backend supplies the destination pose. Unity computes indoor routes on the
device and reports `STEP_FREE_UNVERIFIED` when a step-free route is requested.

### Unity and MultiSet localization boundary

- MultiSet localizes the phone camera against the MapSet. This happens inside
  Unity through the MultiSet SDK; the backend never sees camera frames or
  localization results.
- The backend issues the short-lived token through the
  [Indoor AR token exchange](#indoor-ar-token-exchange), which covers credential
  scope and setup.
- The door poses stored here must stay in the MapSet frame that MultiSet
  returns, or Unity's guidance will be offset. The backend does not verify this;
  the import scripts check shape, not geometry.

### Wi-Fi fingerprints (experimental)

`campus_destinations.wifi_fingerprints` (room rows only, JSON array) holds
survey scans loaded by the [Wi-Fi survey importer](scripts/import-wifi-survey.mjs).
`GET /buildings/:buildingCode/wifi-fingerprints` returns
`{ schemaVersion, building, coordinateFrame, fingerprints }` for a building's
active rooms. Notes:

- The route does **not** require a bearer token and reads through the
  service-role client. It sends `Cache-Control: private, max-age=300`. Treat the
  stored scans, which include access-point BSSIDs, as publicly readable.
- Without the service-role key it returns 503.
- The review found no call to this endpoint in Flutter `main`, so client
  consumption remains unverified.

### Not verified

- End-to-end indoor navigation on a phone against production data was not run
  for this section; the descriptions come from reading code.
- Whether production database rows match the repository migrations.

## Indoor door import (VEC)

`public.vec_destination_points` stores VEC room door positions in the MultiSet
MapSet frame (`MSET_XTBY7AM7ZK77`, origin = `Floor 1 2` map root, left-handed,
+Y up, metres). The [floor-three migration](supabase/migrations/20261117205322_add_vec_floor3_points.sql)
adds the floor-three rooms and doors alongside the existing lower-floor data.
The [floors four and five migration](supabase/migrations/20261126120000_add_vec_floor45_points.sql)
adds those rooms and doors and moves the VEC330 and VEC331 doors to their
confirmed positions. This rollout is complete once you apply the migration and
verify its original snapshot with the
[read-only SQL checks](supabase/tests/vec_floor45_checks.sql).
A follow-up import is optional.

There is no automated rollback.

The points table holds doors only. VECelev5A and VECelev5B belong to floor 5.
Correct their `floor_4` labels in
[NaviPetUnity's `vec_floors12345.json`](https://github.com/navipet-senior-project/NaviPetUnity/blob/c14d82d/Assets/IndoorNavigation/Data/vec_floors12345.json).

For a later import, supply a complete Unity export in the MultiSet MapSet frame
using [contract v2](scripts/lib/vec-points-import.ts). Include the doors for floors 1–5.
Exports covering only floors 1–2 or 1–3 are stale for the expanded MapSet.
Preserve the stored floor 1–3 door poses, including measured floor-3 Y `6.04`
and the confirmed X/Z positions for VEC330 (`19.1224`, `20.6953`) and VEC331
(`22.0127`, `20.4243`).

```bash
npm run vec-points:dry-run -- --file="/path/to/complete-vec-mapset-export.json"
```

Contract v2 uses one `exportedAt` timestamp for every door. The importer
reports timestamp-only differences as updates, so a pose-identical export can
still list floor 1–3 updates. The dry-run lists updated door keys. Compare each
listed floor 1–3 door with its stored row and confirm that only the timestamp
differs. The poses must match,
including floor-3 Y `6.04` and the confirmed VEC330 and VEC331 X/Z positions
above. Stop if you cannot confirm this or if the dry-run proposes any floor
1–3 insert or deactivation. Resolve the discrepancy and rerun the dry-run
before applying.

```bash
npm run vec-points:apply -- --file="/path/to/complete-vec-mapset-export.json"
```

The rollout SQL checks expect the original floor 4–5 export timestamp. A
later import that refreshes it requires separate verification of the imported
state.

Without `--file`, both commands look for a local export at `data/vec-points.json`.

The dry-run prints planned inserts, updates, deactivations, unmatched doors
(no active VEC room row) and floor mismatches. Both commands require a matched
door for every active VEC room with a stored door in the MapSet, including rooms
whose stored doors are inactive. They reject multiple matched doors for any
room. If missing coverage blocks the plan, the error includes any floor
mismatches. Apply also rejects floor mismatches shown in the dry-run. It sets
`active = false` on doors in the same MapSet whose version differs from the
export or whose key is omitted from the matched doors.

See [Data flow](#data-flow) for how the API uses active door points.
Do not set `multiset_destination_id` for VEC rooms in `data/csulb-campus-places.csv`.

## Supabase security

The Supabase integration separates capabilities by trust level:

- The public client uses the publishable/anonymous key for public operations
  and token-claim verification.
- A user-scoped client forwards the verified access token to Supabase so
  database operations execute as that user and remain subject to RLS.
- The optional admin client uses the service-role key for explicit server-side
  operations, including indoor door lookups.

Supabase Auth stores credentials. Application tables reference
`auth.users` by UUID and store only application-owned data. RLS policies in
`supabase/schema.sql` restrict profiles, classes, and task completions to their
owners. Foreign keys, checks, and triggers enforce ownership and data integrity
inside the database.

The service-role key must remain server-only and must never be included in the
Flutter application, committed to source control, or exposed to clients.
Sensitive request headers and configured secrets are redacted from backend
logs.

## Indoor AR token exchange

`POST /indoor/ar-token` requires the same standard Supabase bearer session as
campus routes. It takes no body and returns only `{ token, expiresOn }`, with
`expiresOn` an ISO 8601 timestamp and `Cache-Control: no-store`. Swagger documents
this contract; Flutter must refresh its OpenAPI snapshot in its separate PR.

Set **MULTISET_CLIENT_ID** and **MULTISET_CLIENT_SECRET** on the backend (Render).
Use credentials with only the **Query** scope: the token inherits their scope.
Never ship either credential in Flutter, Unity, or an APK. The legacy
`MULTISET_API_KEY` and `MULTISET_API_BASE_URL` slots are unused by this endpoint;
exchanges use the fixed HTTPS MultiSet endpoint and reject redirects.

Without either credential, the endpoint returns HTTP 503 with
`error.code = INDOOR_AR_UNAVAILABLE`. Upstream failures return HTTP 502 using the
standard safe error envelope. Requests are limited to five per verified user per
minute. The service reuses a process-local token while more than five minutes
remain and shares concurrent exchanges. Restarts and multiple replicas each need
their own token; this is not a durable lifetime quota counter. Failed exchanges
are not retried automatically.

MultiSet documents a 30-minute lifetime and Query permission for localization:
[credentials](https://docs.multiset.ai/fundamentals/credentials) and
[authentication](https://docs.multiset.ai/fundamentals/rest-api-docs/authentication).
Its [CORS guide](https://docs.multiset.ai/fundamentals/credentials/configuring-allowed-domains-cors)
describes browser origins, without specifying rejection of native requests that
have no Origin header. Verify this on a phone during Unity integration. Token
renewal during an active Unity session remains a separate integration task.

## Pet gems and costumes

The Supabase `pet_item_catalog` table stores costume names, categories, rarities,
and artwork references. In the Supabase Table Editor, filter `category` by
`hats`, `clothes`, or `accessories`. Use `name` for display name changes.
Treat `item_id` as a stable identifier because ownership, wardrobe, pack
rewards, and Flutter reference it.

Signed-in clients can read the catalog through the existing Supabase Data API.
For example, `GET /rest/v1/pet_item_catalog?order=category,name` lists the 23
pack costumes by category. Each row's `storage_bucket` and `storage_path`
identify its PNG. The catalog drives pack rewards and wardrobe categories.
Owned legacy outfits still equip in their original slots. `csulb_tee` is
clothes, while `grad_cap` and `beach_hat` are hats.

All endpoints require a standard `Authorization: Bearer <access-token>` session.
Gems use the existing points wallet, kept in sync with `profiles.gems` (the larger value wins on migration; clients cannot write `profiles.gems` directly). The user is derived from the token.

- `GET /pet/gems` returns `balance`, `equippedOutfit` (or `null`), and `ownedOutfits`.
- `GET /pet/costumes` returns `costumes`, each with `id`, `name`, `price`, `assetReference`, and `owned`. The catalogue is seeded with the four legacy outfits (`csulb_tee`, `grad_cap`, `shades`, `beach_hat`); the owner loads further costumes later.
- `POST /pet/costumes/buy` accepts `{ "outfitId": "...", "equip": true }`. `equip` is optional and defaults to `false`. Price comes from the catalogue. A repeated purchase is successful without another charge; `equip: true` equips in the same transaction. The response contains `balance` and `equippedOutfit`.
- `POST /pet/costumes/equip` accepts `{ "outfitId": "..." }` for an owned outfit and returns `balance` and `equippedOutfit`.

A purchase with insufficient gems returns HTTP 409, error code `INSUFFICIENT_GEMS`, and `error.shortfall` with the number of additional gems needed. Unknown costumes and attempts to equip unowned outfits return 404. Apply the migration before using these endpoints; costume assets and catalogue seeding are separate follow-ups. The legacy `buy_outfit` RPC also uses the catalogue, which keeps the original four outfits and prices.

### Pet pack catalog

`GET /pet/packs/catalog` requires a standard Supabase bearer token. It returns
`{ tiers, items }`.

- `tiers` lists `{ rarity, weight, chance, duplicateRefund }` from common to
  legendary. `chance` is a fraction from 0 to 1.
- `items` lists `{ itemId, name, category, rarity, imageUrl }`. Each public
  artwork URL comes from the item's Storage bucket and path.

Single opens with `catalogVersion: 2` and batch opens use these tier weights
and gem refunds from `pet_rarity_tiers`. Each tier's chance is its weight
divided by the total weight of tiers with items. Empty tiers have zero chance.
Each item within the rolled tier has an equal chance. The first copy grants
ownership. Later copies refund the tier's gem amount.

| Rarity | Seeded weight | Chance with all tiers populated | Duplicate refund |
| --- | ---: | ---: | ---: |
| Common | 16 | 51.61% | 2 gems |
| Uncommon | 8 | 25.81% | 4 gems |
| Rare | 4 | 12.90% | 6 gems |
| Epic | 2 | 6.45% | 10 gems |
| Legendary | 1 | 3.23% | 20 gems |

### Daily login reward

`POST /pet/rewards/daily-login` takes no body and returns `{ "balance": <int>, "earned": <int> }`. The first call of each America/Los_Angeles day earns 5 gems (`earned: 5`); a repeat call that day, or a call when the shared daily cap has no room, returns the current balance with `earned: 0` and writes nothing. Daily login and class-task rewards share one 50-gem cap per Los Angeles day (the cap in `claim_daily_task` now counts both), so a login can use gems that class tasks would otherwise earn. Apply `supabase/migrations/20261116000000_daily_login_reward.sql` first; `supabase/tests/daily_login_checks.sql` is a disposable-database check.

### Navigation rewards (disabled)

`POST /pet/rewards/navigation/start` (`{ destinationId, latitude, longitude }`) and `POST /pet/rewards/navigation/finish` (`{ tripId, latitude, longitude }`) require the standard bearer session and validate their bodies (latitude -90..90, longitude -180..180, unknown fields rejected), then always return HTTP 501 with `error.code = NAVIGATION_REWARD_UNAVAILABLE`. They issue no `tripId`, store nothing, never log coordinates, never call the database, and never credit gems. Reason: the proposed 20-gem completed-navigation reward (under the same shared 50-gem Los Angeles day cap) cannot be paid safely yet, because arrival verification, radius and check-in rules are deliberately deferred and coordinates sent by the client cannot prove arrival. Flutter treats the failed `start` as "no trip" and never calls `finish`. Enabling payout needs an approved arrival rule, a trip table, and a reward RPC; no client-controlled bypass exists meanwhile. The Flutter PR is untouched.
