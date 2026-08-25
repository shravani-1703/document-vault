# Document Vault — GraphQL API

A schema-first GraphQL API for organizing documents into collections.

**Stack:** Bun · TypeScript (strict) · GraphQL Yoga · PostgreSQL 16 · Prisma · Docker Compose

---

## Quick Start

```bash
docker compose up -d          # start PostgreSQL (exposed on port 5433)
bun install                   # install dependencies
bun run gendb                 # run migrations + generate Prisma client
bun run dev                   # start the server
```

> **Note:** The Docker container is mapped to port **5433** (not 5432) to avoid conflicts with any locally installed PostgreSQL. The `DATABASE_URL` in `.env` is pre-configured for this.

GraphQL endpoint: **http://localhost:4000/graphql**  
GraphiQL playground: **http://localhost:4000/graphql** (opens in browser)

Copy `.env.example` to `.env` if you need to change the database URL or port.

---

## Running Tests

```bash
# Unit tests only (no Docker required)
bun run test:unit

# Integration tests (requires docker compose up -d + bun run gendb)
bun run test:integration

# All tests
bun test

# Lint + typecheck + unit tests in one command
bun run sanity
```

---

## Project Structure

```
document-vault/
├── prisma/
│   ├── schema.prisma          # Prisma data model
│   └── migrations/            # Real prisma migrate dev migrations
│
├── src/
│   ├── graphql/
│   │   ├── schema.graphql     # GraphQL schema (source of truth for the API contract)
│   │   ├── resolvers.ts       # Thin resolvers — delegate to services
│   │   └── context.ts         # Per-request context factory (injects services)
│   │
│   ├── services/
│   │   ├── collection.service.ts  # Business logic for collections
│   │   └── document.service.ts    # Business logic for documents + pagination
│   │
│   ├── lib/
│   │   └── prisma.ts          # Prisma singleton
│   │
│   └── server.ts              # Entry point — Bun HTTP server + Yoga
│
├── tests/
│   ├── unit/                  # Resolver/service unit tests (mocked Prisma)
│   └── integration/           # Full-stack tests against real PostgreSQL
│
├── .github/workflows/ci.yml   # GitHub Actions: lint + test on PR
├── docker-compose.yml
├── biome.json                 # Linter + formatter config
└── .env.example
```

---

## GraphQL API Reference

### Queries

```graphql
# List all collections (lightweight — no nested documents)
collections: [Collection!]!

# Get a single collection with all its nested documents
collection(id: ID!): Collection

# List documents with optional filtering and cursor-based pagination
documents(
  collectionId: ID    # filter by collection
  search: String      # case-insensitive substring on title OR content
  isArchived: Boolean # filter by archived state
  take: Int           # page size (default 20, max 100)
  cursor: ID          # id of last item from previous page
): DocumentConnection!
```

### Mutations

```graphql
createCollection(name: String!, slug: String!): Collection!

createDocument(
  title: String!
  content: String!
  tags: [String!]
  collectionId: ID!
): Document!

updateDocument(
  id: ID!
  title: String
  content: String
  tags: [String!]
  isArchived: Boolean
): Document!

deleteDocument(id: ID!): Boolean!

moveDocument(id: ID!, collectionId: ID!): Document!
```

### Example Operations

```graphql
# Create a collection
mutation {
  createCollection(name: "Engineering", slug: "engineering") {
    id slug createdAt
  }
}

# Create a document
mutation {
  createDocument(
    title: "TypeScript Handbook"
    content: "A deep dive into TypeScript generics."
    tags: ["typescript", "guide"]
    collectionId: "YOUR_COLLECTION_ID"
  ) {
    id title tags isArchived
  }
}

# Search with pagination
query {
  documents(search: "typescript", take: 5) {
    edges { id title collectionId }
    pageInfo { endCursor hasNextPage }
  }
}

# Next page
query {
  documents(search: "typescript", take: 5, cursor: "LAST_CURSOR_ID") {
    edges { id title }
    pageInfo { endCursor hasNextPage }
  }
}

# Move a document
mutation {
  moveDocument(id: "DOC_ID", collectionId: "NEW_COLLECTION_ID") {
    id collectionId
  }
}
```

---

## Migrations

All schema changes go through Prisma migrate dev — no hand-written SQL.

```bash
# After editing prisma/schema.prisma:
bunx prisma migrate dev --name describe_your_change

# Apply migrations in CI / production:
bunx prisma migrate deploy
```

---

## Error Handling

All validation errors return structured GraphQL errors — never unhandled 500s.

| Scenario | `extensions.code` |
|---|---|
| Empty title / content / name | `BAD_USER_INPUT` |
| Malformed slug | `BAD_USER_INPUT` |
| Duplicate slug | `CONFLICT` |
| Document or collection not found | `NOT_FOUND` |

---

## Architecture & Design Decisions

### Services layer
Resolvers are intentionally thin — they only translate GraphQL arguments into service calls and return results. All business logic, validation, and error handling lives in `CollectionService` and `DocumentService`. This means services are independently testable with a mocked Prisma client without spinning up GraphQL at all.

### Schema-first GraphQL
The `.graphql` file is the source of truth for the API contract. This makes it easy for API consumers to review the schema in PRs without reading TypeScript. Resolvers are typed manually against the schema rather than using code generation — the codebase is small enough that this is less friction than adding a codegen step.

### Cursor pagination by `id`
Cursor is the `id` of the last item on the previous page (a cuid). This is stable across concurrent inserts (unlike offset pagination, which shifts rows) and is opaque to the client. The implementation fetches `take + 1` rows to detect whether a next page exists, then slices the extra item off.

### `String[]` for tags (PostgreSQL native array)
No join table needed for tag lists. The tradeoff is that querying *across* tags (e.g. "find all documents tagged X") requires a `@> ARRAY['x']::text[]` query. For this scope, that's not required — tags are stored and returned.

### Biome instead of ESLint
Zero-config, Bun-native, handles both lint and format. Avoids the ESLint config overhead for a project of this size.

### No auth, no caching, no subscriptions
Explicitly out of scope. The design would extend cleanly to support them (auth via context middleware, caching at the service layer, subscriptions via Yoga's built-in support).

---

## How You'd Extend This

| Capability | Approach |
|---|---|
| **Authentication** | Add a `userId` to context from a JWT; filter all queries by it |
| **RBAC** | Add a `roles` field to the user; enforce in services before writes |
| **Tag filtering** | Add a `tags: [String!]` argument to the `documents` query using Prisma's `hasSome` / `hasEvery` |
| **Full-text search** | Replace `contains` with a PostgreSQL `tsvector` index via a Prisma raw query |
| **Caching** | Add a Redis-backed DataLoader in context for `collection(id)` batching |
| **Soft-delete collections** | Add `isArchived` to `Collection`, filter in `getCollections` by default |
| **Versioning** | Add a `DocumentVersion` model; on every update, snapshot the previous version |
