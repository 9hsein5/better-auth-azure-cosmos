# better-auth-azure-cosmos

[![npm version](https://img.shields.io/npm/v/better-auth-azure-cosmos.svg)](https://www.npmjs.com/package/better-auth-azure-cosmos)
[![CI](https://github.com/9hsein5/better-auth-azure-cosmos/actions/workflows/ci.yml/badge.svg)](https://github.com/9hsein5/better-auth-azure-cosmos/actions/workflows/ci.yml)
[![npm downloads](https://img.shields.io/npm/dt/better-auth-azure-cosmos)](https://www.npmjs.com/package/better-auth-azure-cosmos)
[![Better Auth community adapter](https://img.shields.io/badge/Better_Auth-community_adapter-000000)](https://better-auth.com/docs/adapters/community-adapters)

Store [Better Auth](https://better-auth.com) users, sessions, accounts and verification
records in [Azure Cosmos DB for NoSQL](https://learn.microsoft.com/azure/cosmos-db/nosql/).
This server-side [database adapter](https://better-auth.com/docs/guides/create-a-db-adapter)
supports atomic single-use reads, guarded counter updates and two storage layouts.

```mermaid
flowchart LR
    App["Node.js app"] --> Auth["Better Auth"] --> Adapter["Cosmos adapter"]
    Adapter -->|Default| Shared[("One shared container")]
    Adapter -->|Per model| Separate[("Separate containers")]
```

Choose **one** layout before provisioning. Use a shared container for simple setup, or
separate containers for [session routing](#sessions-on-tokenhash) and database-enforced
account and rate-limit keys. Neither layout provides cross-partition transactions.

## Install

```bash
npm install better-auth-azure-cosmos better-auth @azure/cosmos @azure/identity
```

Install both peers explicitly. `@azure/identity` is needed for the Microsoft Entra
example below, not for the adapter itself if you already supply a Cosmos `Database`.

| Component | Supported by 0.6.x | 0.6.1 development baseline |
| --- | --- | --- |
| Better Auth | `^1.7.17` | `1.7.31` |
| `@azure/cosmos` | `^4.10.1` | `4.10.4` |
| Node.js | `^22.18.0 \|\| ^24.11.0 \|\| >=26.0.0` | 22, 24, 26 |

Use current patched releases within the supported ranges. Updating from 0.6.0 requires
no data migration. If upgrading an `accountKey` container from 0.4.x, see the migration
note below before serving traffic.

## Quick start

### 1. Provision storage once

For the default layout, create a database named `auth` and a container named `auth`
with a **hierarchical partition key** (`MultiHash`, version 2): `/docModel` first,
then `/id`. For separate containers, use the [per-model layout](#container-per-model).

On Azure with **Microsoft Entra ID**, provision missing databases and containers through
Azure Resource Manager, the Azure CLI or the portal. Data-plane access alone cannot create
them through the SDK ([Microsoft guidance on 403/5300](https://learn.microsoft.com/azure/cosmos-db/troubleshoot-forbidden#nondata-operations-arent-allowed)).
Grant the app identity data access to the intended database, including metadata reads.

For the emulator or a setup client authorized to create containers, run the helper
once against an **existing database**. It creates missing containers and checks existing
partition paths and required unique keys. It does not migrate data or change policies.

```ts
import { ensureAuthContainers } from "better-auth-azure-cosmos";

await ensureAuthContainers(setupClient.database("auth"));
```

### 2. Connect Better Auth

Set `COSMOS_ENDPOINT`, `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET` on the server.
Use a local Azure developer identity during development and a managed identity on Azure.
Reuse the client across requests.

```ts
import { CosmosClient } from "@azure/cosmos";
import { DefaultAzureCredential } from "@azure/identity";
import { betterAuth } from "better-auth";
import { cosmosAdapter } from "better-auth-azure-cosmos";

const endpoint = process.env.COSMOS_ENDPOINT;
if (!endpoint) throw new Error("COSMOS_ENDPOINT is required");

const client = new CosmosClient({
  endpoint,
  aadCredentials: new DefaultAzureCredential(),
});

export const auth = betterAuth({
  database: cosmosAdapter(client.database("auth")),
  emailAndPassword: { enabled: true },
});
```

Mount `auth.handler` using the [Better Auth instructions for your framework](https://www.better-auth.com/docs/installation).
The adapter does not provision storage on requests or provide a sign-in UI.

## Layouts

### `single-container` (default)

Every model shares one container, partitioned on `[/docModel, /id]`. This requires
no extra containers for plugins, but does not enforce uniqueness across document IDs.

```ts
cosmosAdapter(database, {
  layout: { kind: "single-container", containerName: "auth", modelField: "docModel" },
});
```

`modelField` must not collide with a field name used by any model or plugin you enable.

### `container-per-model`

Each model gets its own container, partitioned on `/id` unless you opt into one of
the hash strategies below. Use the same layout for provisioning and for the adapter.

| Model | Optional layout setting | Partition path | Required unique key |
| --- | --- | --- | --- |
| `session` | `sessionPartition: "tokenHash"` | `/tokenHash` | None |
| `account` | `accountPartition: "accountKey"` | `/accountKeyHash` | `/providerId` and `/accountId` together |
| `rateLimit` | `rateLimitPartition: "key"` | `/keyHash` | `/key` |
| Other models and defaults | None | `/id` | None |

```ts
const layout = {
  kind: "container-per-model",
  sessionPartition: "tokenHash",
  accountPartition: "accountKey",
  rateLimitPartition: "key",
} as const;

// Setup only, with a client allowed to create containers.
await ensureAuthContainers(setupClient.database("auth"), {
  layout,
  models: ["user", "session", "account", "verification", "rateLimit"],
});

// Application runtime.
export const auth = betterAuth({
  database: cosmosAdapter(client.database("auth"), { layout }),
  rateLimit: { enabled: true, storage: "database" },
});
```

Every model needs its own container, so `models` has to list every model your configuration
touches — including the ones plugins add (`organization`, `member`, `invitation`, `team`, and so
on) and any physical name you remap with `modelName`. A missing container raises an SDK error
instead of returning no rows. Point reads report 404; some emulator versions return 400 with
substatus 1003 when requesting a query plan.
`single-container` needs none of this, because every model shares one container.

#### Sessions on `/tokenHash`

Better Auth resolves a session by its `token` on every authenticated request. Partitioned on `/id`,
that lookup cannot be scoped to a partition, so the hottest read in the system fans out across all
of them. Partition the session container on a stored SHA-256 of the token instead:

```ts
const layout = {
  kind: "container-per-model",
  sessionPartition: "tokenHash",
} as const;

cosmosAdapter(database, { layout });
await ensureAuthContainers(database, { layout, models: ["user", "session", "account", "verification"] });
```

The trade is deliberate — token-addressed reads get cheap, user-addressed ones stay unscoped:

| Operation | `id` (default) | `tokenHash` |
| --- | --- | --- |
| Resolve a session by token | Cross-partition | Single partition |
| Update or delete by token | Cross-partition | Single partition |
| List or revoke a user's sessions | Cross-partition | Cross-partition |
| Read a session by `id` | Point read | Cross-partition |

**`tokenHash` is a routing key, not token encryption.** The stored session document
contains both Better Auth's original `token` and its SHA-256 digest. Only the digest is
used as the partition key, and the adapter removes `tokenHash` from results. Treat
session documents, backups and exports as sensitive. Never log session contents.

A token is immutable under this strategy. Changing one would move the document to another
partition, which Cosmos cannot do in place, so such an update is refused rather than written back
where its new token would no longer find it.

Because a partition key cannot be changed after a container is created, this must be chosen up
front. An existing deployment needs a new session container rather than an in-place change —
sessions are short-lived, so letting the old ones expire is usually migration enough.

## Behaviour and limitations

| Capability | Status |
| --- | --- |
| `consumeOne` | Native, via an ETag (`If-Match`) conditional delete |
| Joins | Supported, resolved as follow-up queries |
| Case-insensitive matching | Supported, via `STRINGEQUALS` / `CONTAINS` / `STARTSWITH` / `ENDSWITH` |
| Null equality | Matches both omitted fields and explicit JSON `null` |
| Dates | Stored as ISO strings — Cosmos JSON has no date type |
| Numeric ids | Not supported; ids are strings |
| Transactions | Not supported |

**Transactions.** A Cosmos transactional batch is limited to a single logical partition.
Better Auth operations can span several partitions, so the adapter reports `transaction: false`
and Better Auth runs those operations sequentially. Native `consumeOne` atomically consumes
one matching document; it does not make a multi-document operation transactional.

**Account identity (`accountPartition`).** Better Auth resolves an account with
`findAccountOwnerByKey({ providerId, accountId })`. Set `accountPartition: "accountKey"` on the
`container-per-model` layout to let the database enforce that pair: the `account` container is
partitioned on `/accountKeyHash` (a stored `sha256(providerId NUL accountId)`) and created with a
unique key policy on `["/providerId", "/accountId"]`. Because the partition key is derived from
exactly those paths, every colliding row lands in one logical partition -- the only scope a Cosmos
unique key has -- so the database rejects a duplicate with a 409. Better Auth 1.7.3+ does not declare
that pair unique in its core schema; declare it yourself through a plugin `schema` (`account.indexes`)
if you want the startup warning to track it, and this layout is what makes the declaration true.

The trade is the same one `sessionPartition` makes: resolving an account by provider becomes
partition-scoped, while listing or deleting a user's accounts by `userId` becomes cross-partition.
It defaults to `"id"`, so existing deployments are unchanged. `accountKey` refuses an account schema
with a required legacy `issuer` field, because the provider-based key cannot enforce an
issuer-based identity guarantee. Use the supported Better Auth provider-based schema without
that legacy requirement, or choose `"id"` with no database-enforced account identity uniqueness.
`accountKey` requires `providerId` and `accountId` to keep their default stored field names; a
`fields` mapping that renames either is refused at construction.

All hash strategies require the affected model to keep its default `modelName` and hashed field
names: `account.providerId`/`account.accountId`, `session.token`, and `rateLimit.key`. Use the
layout's `containerName` callback to customize physical container names instead, and pass the
default model names to `ensureAuthContainers`. The `/id` strategies continue to support model and
field mappings. Hashed writes require the original string fields, not just a supplied hash.
Missing inputs are rejected before creating a document. Updates, bulk updates, and `incrementOne`
all reject changes that would move a document to another partition.

**Mapped and custom fields.** Stored model and field names must remain distinct, but they may
match another model's or field's logical name. Predicates, joins and counter mutations use Better
Auth's already-transformed stored names; projections and ordering are mapped once using the logical
model identity. Custom underscore-prefixed fields are preserved. Cosmos system properties
(`_rid`, `_self`, `_etag`, `_attachments`, `_ts`, `_lsn`) remain reserved, and each layout's
storage-only fields are hidden only on the model that owns them. For example, hashing sessions
does not hide an unrelated `user.tokenHash` field.

Both a partition key and a unique key policy are **immutable after a container is created**, so this
is a decision to make before `ensureAuthContainers` first runs. `single-container` cannot enforce it
at all: that layout partitions on `[docModel, id]`, giving every row its own logical partition.

> **Upgrading from 0.4.x with `accountKey`.** Versions 0.4.0–0.4.3 hashed the Better Auth 1.7.0–1.7.2
> `issuer` field, which Better Auth removed again in 1.7.3 (see the
> [account-schema post](https://better-auth.com/blog/1-7-account-schema)). An `account` container
> created by 0.4.x therefore carries `accountKeyHash` values and a `["/issuer", "/accountId"]` unique
> key policy that this version does not produce. `ensureAuthContainers` refuses such a container, but
> the adapter itself does not validate these policies on requests. An unconverted container
> can cause missed lookups and duplicate users. Back up the accounts and provision a new
> container with the correct policies. Remove the legacy `issuer` and `accountKeyHash`
> fields and re-import through the adapter so it computes the new hashes. Reconcile counts
> and identity lookups before switching traffic. Keep the backup until the migration is verified.

**Rate limiting.** Better Auth declares `rateLimit.key` unique and, when a create is rejected,
re-reads and increments the existing row instead. Under `/id` nothing rejects the duplicate, so a
concurrent first burst seeds one row per request and each gets its own budget -- measured as 12
concurrent requests admitting 11 against a limit of 3, across 10 rows. Set
`rateLimitPartition: "key"` to partition that container on `/keyHash` with `key` as its unique
key; the second concurrent seed is then rejected and Better Auth's own recovery path takes over.
The limit check itself lives in the caller's `where` (`count < max`). `incrementOne` protects
predicates other than a single ID equality with an `If-Match` ETag, whether or not `set` is present.
On a conflict it re-reads using the complete predicate before retrying. A predicate that no longer
matches returns `null`; repeated contention exhausts a bounded retry budget and throws instead of
silently losing an increment.

**`incrementOne` seeding.** Existing numeric counters selected only by ID use atomic `incr`
operations without a precondition. Missing or null counters start at zero and are seeded using
an ETag-protected `set`. Concurrent first increments retry against the updated row, so they
compose rather than overwrite one another. Any explicit `set` also uses the snapshot guard.

Cosmos permits at most ten patch operations per document. Wider `incrementOne` mutations use one
ETag-protected document replacement with the same retry and partition checks; they are never split
into separate, partially applied writes.

**Conditional updates and deletes.** Single and bulk writes use an `If-Match` ETag per document.
After a conflict, the adapter rechecks the original predicate against the **same ID and partition**.
If the row still matches, updates merge the requested fields into its latest revision. Otherwise
the row is left alone and excluded from the affected count. Repeated contention throws after
16 attempts. This also works when the application and adapter load different ESM/CommonJS builds
of the Cosmos SDK. Bulk writes are not transactions: an error on a later row does not roll back
earlier writes. `consumeOne` does not retry a lost race against a newer revision.

**Uniqueness.** Cosmos unique key policies are enforced *within a logical partition*, so a declared
constraint is enforced only where the partition key is derived from exactly the constrained fields.
`accountPartition: "accountKey"` does that for `(providerId, accountId)` and `rateLimitPartition: "key"`
for `rateLimit.key`; no other layout enforces any
declared constraint. Everything else -- `user.email`, `session.token` -- relies on Better Auth's own
existence checks, and the database will not be the final arbiter of, for example, a duplicate email
under a race. At construction the adapter warns, naming exactly the constraints the *active* layout
leaves unenforced.

**Query cost.** Only an ID-addressable lookup by `id` is a point read. A missing point-read target
also checks container metadata so that a missing database or container raises an error instead of
looking like a missing document. Every other `where` becomes a query. Single-container queries
include the model discriminator, while known account, session and rate-limit hashes can scope
queries to their logical partitions — see [Sessions on `/tokenHash`](#sessions-on-tokenhash).

**Paging.** `findMany` has no default order. For repeatable pages over unchanged data,
provide `sortBy` on a field that is unique among the matching documents. Offset pagination
does not take a snapshot: concurrent inserts and deletes can shift rows between pages.

## Testing

Run the suite against the local Cosmos DB emulator with Docker Compose. Clear any
`COSMOS_ENDPOINT`, `COSMOS_KEY`, `COSMOS_DATABASE` and `COSMOS_ALLOW_REMOTE_TESTS` overrides first.

```bash
npm ci
npm run emulator:up
npm run verify
npm run emulator:down
```

Tests create fresh databases and delete only those they created. `COSMOS_DATABASE` is a
prefix, not an existing database to reuse. The local tests trust the loopback emulator's
certificate on the test client only. CI and release checks run the same pinned Compose image
and wait for readiness. A nonlocal HTTPS endpoint requires an explicit `COSMOS_KEY` and
`COSMOS_ALLOW_REMOTE_TESTS=true`. Never point tests at shared or production accounts.

It runs Better Auth's own `normal`, `authFlow`, `caseInsensitive` and `joins` conformance suites,
once per layout, plus routing, field-mapping, serialization and concurrent mutation regressions.
CI tests the lockfile on Node 22, 24 and 26, plus the minimum and latest supported peer
versions in separate jobs. The `numberId` and `transactions` suites are intentionally not
run — see the table above. Emulator results do not establish Azure RU costs, throttling
behavior or multi-region consistency.

`npm run test:package` checks the built ESM/CommonJS entrypoints, cross-module Cosmos error
handling and declaration paths without requiring a database. `npm run verify` includes this
check. Declaration generation uses
`isolatedDeclarations`, avoiding a dependency on the native TypeScript compiler's experimental
declaration-generation API. Node typings stay on the supported Node 22 API baseline.

See [the security policy](./SECURITY.md) for private reporting guidance.

## License

MIT
