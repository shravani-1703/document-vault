# Document Vault — Implementation Walkthrough

This document provides a comprehensive technical walkthrough of the **Document Vault GraphQL API**, explaining the design decisions, database modeling, API architecture, validation, cursor-based pagination, testing strategy, and how to run the project.

---

## 1. What Was Built

A production-grade, schema-first **GraphQL API** for managing and organizing documents into collections, built strictly according to the assignment requirements.

### Key Capabilities:
- **Collections Management**: Create and list collections, fetch single collections with deeply nested documents, and enforce slug formatting/uniqueness.
- **Documents Lifecycle**: Full CRUD operations for documents (create, read, update, delete).
- **Collection Reassignment**: Move documents between collections with validation of source document and target collection existence.
- **Substring Search & Filtering**: Case-insensitive substring search matching on either `title` OR `content`, with optional filtering by `collectionId` and `isArchived` status.
- **Cursor-Based Pagination**: Stable, relay-style pagination (`take` / `cursor`) with `hasNextPage` lookahead and opaque cursor management.
- **Structured Error Handling**: Domain validations return standard GraphQL error extensions (`BAD_USER_INPUT`, `NOT_FOUND`, `CONFLICT`) rather than unhandled 500 internal server errors.
- **Automated Testing Suite**: 28 unit tests (mocked database) and 17 end-to-end integration tests running against Dockerized PostgreSQL (45 total tests).

---

## 2. Project Structure

The project follows a layered architecture to ensure clean separation of concerns and testability:

```text
document-vault/
├── .github/
│   └── workflows/
│       └── ci.yml               # GitHub Actions CI (lint, typecheck, migrations, tests)
├── prisma/
│   ├── schema.prisma            # Database schema definitions
│   └── migrations/              # Prisma versioned migration files
├── src/
│   ├── graphql/
│   │   ├── schema.graphql       # Schema-first GraphQL contract (source of truth)
│   │   ├── resolvers.ts         # Thin resolver layer (delegates to services)
│   │   └── context.ts           # Per-request context factory & dependency injection
│   ├── services/
│   │   ├── collection.service.ts # Business logic, validations & queries for collections
│   │   └── document.service.ts   # Business logic, search, pagination & CRUD for documents
│   ├── lib/
│   │   └── prisma.ts            # Prisma Client singleton
│   └── server.ts                # HTTP entry point (Bun.serve + GraphQL Yoga)
├── tests/
│   ├── unit/
│   │   ├── collection.service.test.ts # Unit tests for collection operations (mocked DB)
│   │   └── document.service.test.ts   # Unit tests for document operations (mocked DB)
│   └── integration/
│       └── api.test.ts          # End-to-end GraphQL integration tests against PostgreSQL
├── biome.json                   # Linter and formatter configuration
├── docker-compose.yml           # PostgreSQL 16 Alpine container configuration
├── package.json                 # Project dependencies and npm/bun scripts
├── tsconfig.json                # Strict TypeScript configuration (no implicit any)
├── README.md                    # Quickstart and overview documentation
├── WALKTHROUGH.md               # Detailed architecture walkthrough and decisions
└── .env.example                 # Environment variables template
```

---

## 3. Database Design

The database schema is managed via **Prisma ORM** targeting **PostgreSQL 16**. All schema changes are generated and tracked through Prisma dev migrations (`prisma migrate dev`).

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

model Collection {
  id        String     @id @default(cuid())
  name      String
  slug      String     @unique
  createdAt DateTime   @default(now())
  documents Document[]
}

model Document {
  id           String     @id @default(cuid())
  title        String
  content      String
  tags         String[]
  collectionId String
  collection   Collection @relation(fields: [collectionId], references: [id])
  isArchived   Boolean    @default(false)
  createdAt    DateTime   @default(now())
}
```

### Modeling Decisions:
- **`cuid` IDs**: IDs default to collision-resistant `cuid()` strings for safe client-side generation and stable URLs.
- **Native String Arrays (`String[]`)**: PostgreSQL natively supports text arrays. Using `String[]` for tags avoids unnecessary join-table overhead while maintaining clean querying.
- **Relational Integrity**: Foreign key constraint between `Document.collectionId` and `Collection.id`. Deletions or updates enforce referential integrity.
- **Unique Constraint on Slugs**: `Collection.slug` is decorated with `@unique` at the database level to prevent duplicate slugs under concurrent writes.

---

## 4. GraphQL API Design

The API is **schema-first** (`src/graphql/schema.graphql`). Resolvers never interact with the database directly; instead, they delegate to the service layer.

### Core Schema Definition:

```graphql
type Collection {
  id: ID!
  name: String!
  slug: String!
  createdAt: String!
  documents: [Document!]!
}

type Document {
  id: ID!
  title: String!
  content: String!
  tags: [String!]!
  collectionId: ID!
  isArchived: Boolean!
  createdAt: String!
}

type PageInfo {
  endCursor: String
  hasNextPage: Boolean!
}

type DocumentConnection {
  edges: [Document!]!
  pageInfo: PageInfo!
}

type Query {
  collections: [Collection!]!
  collection(id: ID!): Collection
  documents(
    collectionId: ID
    search: String
    isArchived: Boolean
    take: Int
    cursor: ID
  ): DocumentConnection!
}

type Mutation {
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
}
```

---

## 5. Validation & Error Handling

All edge cases are intercepted in the service layer before reaching database queries or throwing unhandled 500 errors. Every error thrown is an instance of `GraphQLError` equipped with standard machine-readable extensions (`extensions.code`).

| Edge Case / Scenario | Thrown Error Code | Trigger Condition |
|---|---|---|
| Empty Document Title | `BAD_USER_INPUT` | `title.trim() === ""` |
| Empty Document Content | `BAD_USER_INPUT` | `content.trim() === ""` |
| Empty Collection Name | `BAD_USER_INPUT` | `name.trim() === ""` |
| Malformed Slug | `BAD_USER_INPUT` | Slug does not match `^[a-z0-9]+(?:-[a-z0-9]+)*$` |
| Duplicate Slug | `CONFLICT` | Slug already exists in DB (intercepts Prisma `P2002`) |
| Nonexistent Collection on Create/Move | `NOT_FOUND` | `collectionId` does not resolve to an existing collection |
| Nonexistent Document on Update/Delete/Move | `NOT_FOUND` | `id` does not match any document |

---

## 6. Cursor-Based Pagination Implementation

Pagination is implemented using the **take + 1 lookahead pattern**:

1. **Page Size Normalization**: `take` defaults to `20` and is clamped to a maximum of `100`.
2. **Database Query**: When $N$ items (`take`) are requested, Prisma queries for $N + 1$ records:
   ```ts
   const items = await this.db.document.findMany({
     where,
     take: take + 1,
     ...(cursor != null ? { cursor: { id: cursor }, skip: 1 } : {}),
     orderBy: { createdAt: "desc" },
   });
   ```
3. **Lookahead Evaluation**:
   - If `items.length > take`, we know a subsequent page exists (`hasNextPage = true`).
   - We slice off the $(N + 1)$-th item so only $N$ edges are returned to the client.
   - `endCursor` is set to the `id` of the last item in the returned slice.
   - If `items.length <= take`, `hasNextPage = false`.

### Substring Search Querying:
Search terms are evaluated with a case-insensitive `OR` condition across both title and content:
```ts
if (filters.search != null && filters.search.trim() !== "") {
  const term = filters.search.trim();
  where.OR = [
    { title: { contains: term, mode: "insensitive" } },
    { content: { contains: term, mode: "insensitive" } },
  ];
}
```

---

## 7. Testing Strategy

The test suite consists of **45 tests** across 2 levels of the testing pyramid:

### A. Unit Tests (28 tests) — `tests/unit/`
Unit tests execute in milliseconds using in-memory mocked Prisma clients.
- **`collection.service.test.ts` (11 tests)**: Tests empty name validation, bad slug regex patterns (uppercase, spaces, leading hyphens), valid slug formatting, Prisma `P2002` duplicate collision handling, and list queries.
- **`document.service.test.ts` (17 tests)**: Tests empty title/content handling, whitespace-only rejection, missing foreign keys, non-existent document updates/deletions/moves, and pagination `hasNextPage` lookahead logic.

### B. Integration Tests (17 tests) — `tests/integration/api.test.ts`
Full end-to-end tests executing actual GraphQL HTTP operations against a live PostgreSQL 16 database running in Docker:
- Full collection and document lifecycle mutations.
- Multi-tag array storage and retrieval.
- Substring search on title and content.
- Multi-page cursor pagination ensuring zero item overlap between pages.
- Collection reassignment (`moveDocument`).
- Verification of proper `GraphQLError` response payloads for all negative test cases.

---

## 8. Important Tradeoffs & Decisions

| Decision | Chosen Approach | Rationale & Tradeoffs |
|---|---|---|
| **GraphQL Schema Design** | Schema-first (`.graphql`) | Schema-first provides an unambiguous contract that is easy for frontend developers and reviewers to inspect in PRs. |
| **Logic Layering** | Dedicated Service Layer | Keeping resolvers thin allows business logic and validations to be unit-tested without standing up GraphQL execution engines or databases. |
| **Pagination Strategy** | Stable `id` Cursor (`cuid`) | Offset-based pagination (`skip`/`offset`) degrades in performance on large datasets and drifts when rows are concurrently inserted. Cursors provide stable, constant-time pagination. |
| **Document Tags** | PostgreSQL Native `String[]` | Avoids premature optimization and join-table complexity for basic tag lists while leveraging PostgreSQL's native array capabilities. |
| **Port Mapping** | Port `5433:5432` | Mapping Docker PostgreSQL to host port `5433` avoids port collisions if the developer already has a native PostgreSQL service running on `5432`. |
| **Tooling & Linter** | Biome | Biome delivers instant linting, formatting, and strict type safety out of the box without complex ESLint plugin dependencies. |

---

## 9. How to Run the Project

### Prerequisites
- [Bun](https://bun.sh) (v1.1+)
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)

### One-Command Setup & Startup:
```bash
docker compose up -d && bun install && bun run gendb && bun run dev
```

### Individual Commands:
```bash
# 1. Start Docker PostgreSQL
docker compose up -d

# 2. Install dependencies
bun install

# 3. Apply migrations & generate Prisma client
bun run gendb

# 4. Start GraphQL server
bun run dev
```

### Access Points:
- **GraphQL Endpoint**: `http://localhost:4000/graphql`
- **Interactive GraphiQL Playground**: Open `http://localhost:4000/graphql` in your browser.

### Running Tests:
```bash
# Run lint, typecheck, and unit tests in one command
bun run sanity

# Run integration tests (requires Docker container running)
bun test tests/integration

# Run all tests
bun test
```
