import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { createSchema, createYoga } from "graphql-yoga";
import { createContext } from "../../src/graphql/context.js";
import { resolvers } from "../../src/graphql/resolvers.js";

// ---------------------------------------------------------------------------
// Integration test — runs against the real PostgreSQL from Docker Compose.
// Requires: docker compose up -d && bun run gendb
// ---------------------------------------------------------------------------

const db = new PrismaClient({
  datasources: {
    db: {
      url:
        process.env["DATABASE_URL"] ??
        "postgresql://postgres:postgres@localhost:5433/document_vault",
    },
  },
});

const schemaPath = join(import.meta.dir, "../../src/graphql/schema.graphql");
const typeDefs = readFileSync(schemaPath, "utf-8");

const schema = createSchema({ typeDefs, resolvers });
const yoga = createYoga({ schema, context: () => createContext(db) });

// Helper: POST a GraphQL request to the Yoga handler
async function gql(query: string, variables: Record<string, unknown> = {}) {
  const request = new Request("http://localhost/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const response = await yoga.fetch(request);
  return response.json() as Promise<{
    data?: Record<string, unknown>;
    errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
  }>;
}

// ---------------------------------------------------------------------------
// Test data cleanup — wipe tables before each test to keep tests isolated
// ---------------------------------------------------------------------------

beforeAll(async () => {
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  // Delete in order to respect foreign key constraints
  await db.document.deleteMany();
  await db.collection.deleteMany();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Integration: Collections", () => {
  it("createCollection — happy path", async () => {
    const res = await gql(`
      mutation {
        createCollection(name: "Engineering", slug: "engineering") {
          id
          name
          slug
        }
      }
    `);
    expect(res.errors).toBeUndefined();
    expect(res.data?.["createCollection"]).toMatchObject({
      name: "Engineering",
      slug: "engineering",
    });
  });

  it("createCollection — rejects bad slug", async () => {
    const res = await gql(`
      mutation {
        createCollection(name: "Bad", slug: "Bad Slug!") {
          id
        }
      }
    `);
    expect(res.errors).toBeDefined();
    expect(res.errors?.[0]?.extensions?.["code"]).toBe("BAD_USER_INPUT");
  });

  it("createCollection — rejects duplicate slug", async () => {
    await gql(`mutation { createCollection(name: "First", slug: "dup-slug") { id } }`);
    const res = await gql(`mutation { createCollection(name: "Second", slug: "dup-slug") { id } }`);
    expect(res.errors).toBeDefined();
    expect(res.errors?.[0]?.extensions?.["code"]).toBe("CONFLICT");
  });

  it("collections — returns list", async () => {
    await gql(`mutation { createCollection(name: "A", slug: "a") { id } }`);
    await gql(`mutation { createCollection(name: "B", slug: "b") { id } }`);

    const res = await gql(`query { collections { id name slug } }`);
    expect(res.errors).toBeUndefined();
    const list = res.data?.["collections"] as unknown[];
    expect(list).toHaveLength(2);
  });

  it("collection(id) — returns nested documents", async () => {
    const colRes = await gql(`
      mutation {
        createCollection(name: "Nested Test", slug: "nested-test") {
          id
        }
      }
    `);
    const collectionId = (colRes.data?.["createCollection"] as { id: string }).id;

    await gql(
      `mutation CreateDoc($cid: ID!) {
        createDocument(title: "Doc A", content: "Content A", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );

    const res = await gql(
      `query GetCol($id: ID!) {
        collection(id: $id) {
          id
          name
          documents { id title }
        }
      }`,
      { id: collectionId },
    );

    expect(res.errors).toBeUndefined();
    const col = res.data?.["collection"] as { documents: unknown[] };
    expect(col.documents).toHaveLength(1);
  });
});

describe("Integration: Documents", () => {
  let collectionId: string;

  beforeEach(async () => {
    const res = await gql(`
      mutation { createCollection(name: "Test Col", slug: "test-col") { id } }
    `);
    collectionId = (res.data?.["createCollection"] as { id: string }).id;
  });

  it("createDocument — happy path with tags", async () => {
    const res = await gql(
      `mutation CreateDoc($cid: ID!) {
        createDocument(
          title: "TypeScript Guide"
          content: "All about TS"
          tags: ["typescript", "guide"]
          collectionId: $cid
        ) { id title content tags isArchived }
      }`,
      { cid: collectionId },
    );
    expect(res.errors).toBeUndefined();
    const doc = res.data?.["createDocument"] as { tags: string[]; isArchived: boolean };
    expect(doc.tags).toContain("typescript");
    expect(doc.isArchived).toBe(false);
  });

  it("createDocument — rejects empty title", async () => {
    const res = await gql(
      `mutation($cid: ID!) {
        createDocument(title: "", content: "Content", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );
    expect(res.errors).toBeDefined();
    expect(res.errors?.[0]?.extensions?.["code"]).toBe("BAD_USER_INPUT");
  });

  it("createDocument — rejects empty content", async () => {
    const res = await gql(
      `mutation($cid: ID!) {
        createDocument(title: "Title", content: "", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );
    expect(res.errors).toBeDefined();
    expect(res.errors?.[0]?.extensions?.["code"]).toBe("BAD_USER_INPUT");
  });

  it("createDocument — rejects nonexistent collectionId", async () => {
    const res = await gql(`
      mutation {
        createDocument(title: "T", content: "C", collectionId: "does-not-exist") { id }
      }
    `);
    expect(res.errors).toBeDefined();
    expect(res.errors?.[0]?.extensions?.["code"]).toBe("NOT_FOUND");
  });

  it("updateDocument — archives a document", async () => {
    const created = await gql(
      `mutation($cid: ID!) {
        createDocument(title: "Doc", content: "Body", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );
    const docId = (created.data?.["createDocument"] as { id: string }).id;

    const updated = await gql(
      `mutation($id: ID!) { updateDocument(id: $id, isArchived: true) { isArchived } }`,
      { id: docId },
    );
    expect(updated.errors).toBeUndefined();
    expect((updated.data?.["updateDocument"] as { isArchived: boolean }).isArchived).toBe(true);
  });

  it("deleteDocument — removes document", async () => {
    const created = await gql(
      `mutation($cid: ID!) {
        createDocument(title: "Delete Me", content: "Bye", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );
    const docId = (created.data?.["createDocument"] as { id: string }).id;

    const deleted = await gql(`mutation($id: ID!) { deleteDocument(id: $id) }`, { id: docId });
    expect(deleted.errors).toBeUndefined();
    expect(deleted.data?.["deleteDocument"]).toBe(true);
  });

  it("deleteDocument — returns NOT_FOUND for nonexistent id", async () => {
    const res = await gql(`mutation { deleteDocument(id: "fake-id") }`);
    expect(res.errors).toBeDefined();
    expect(res.errors?.[0]?.extensions?.["code"]).toBe("NOT_FOUND");
  });

  it("moveDocument — moves to another collection", async () => {
    const col2Res = await gql(`
      mutation { createCollection(name: "Col 2", slug: "col-2") { id } }
    `);
    const col2Id = (col2Res.data?.["createCollection"] as { id: string }).id;

    const docRes = await gql(
      `mutation($cid: ID!) {
        createDocument(title: "Moveable", content: "Content", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );
    const docId = (docRes.data?.["createDocument"] as { id: string }).id;

    const moved = await gql(
      `mutation($id: ID!, $cid: ID!) { moveDocument(id: $id, collectionId: $cid) { collectionId } }`,
      { id: docId, cid: col2Id },
    );
    expect(moved.errors).toBeUndefined();
    expect((moved.data?.["moveDocument"] as { collectionId: string }).collectionId).toBe(col2Id);
  });

  it("documents — search by title substring", async () => {
    await gql(
      `mutation($cid: ID!) {
        createDocument(title: "TypeScript Handbook", content: "Advanced TS", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );
    await gql(
      `mutation($cid: ID!) {
        createDocument(title: "Python Guide", content: "Python basics", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );

    const res = await gql(`
      query { documents(search: "TypeScript") { edges { title } pageInfo { hasNextPage } } }
    `);
    expect(res.errors).toBeUndefined();
    const conn = res.data?.["documents"] as { edges: Array<{ title: string }> };
    expect(conn.edges).toHaveLength(1);
    expect(conn.edges[0]?.title).toBe("TypeScript Handbook");
  });

  it("documents — search by content substring", async () => {
    await gql(
      `mutation($cid: ID!) {
        createDocument(title: "Doc A", content: "contains the keyword aurora", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );
    await gql(
      `mutation($cid: ID!) {
        createDocument(title: "Doc B", content: "nothing special here", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );

    const res = await gql(`query { documents(search: "aurora") { edges { title } } }`);
    expect(res.errors).toBeUndefined();
    const conn = res.data?.["documents"] as { edges: Array<{ title: string }> };
    expect(conn.edges).toHaveLength(1);
    expect(conn.edges[0]?.title).toBe("Doc A");
  });

  it("documents — cursor pagination works", async () => {
    // Create 3 documents
    for (let i = 1; i <= 3; i++) {
      await gql(
        `mutation($cid: ID!) {
          createDocument(title: "Doc ${i}", content: "Content ${i}", collectionId: $cid) { id }
        }`,
        { cid: collectionId },
      );
    }

    // First page: take 2
    const page1 = await gql(
      `
      query($cid: ID!) {
        documents(collectionId: $cid, take: 2) {
          edges { id title }
          pageInfo { endCursor hasNextPage }
        }
      }
    `,
      { cid: collectionId },
    );

    expect(page1.errors).toBeUndefined();
    const p1 = page1.data?.["documents"] as {
      edges: Array<{ id: string; title: string }>;
      pageInfo: { endCursor: string; hasNextPage: boolean };
    };
    expect(p1.edges).toHaveLength(2);
    expect(p1.pageInfo.hasNextPage).toBe(true);

    // Second page using cursor
    const page2 = await gql(
      `
      query($cid: ID!, $cursor: ID!) {
        documents(collectionId: $cid, take: 2, cursor: $cursor) {
          edges { id title }
          pageInfo { hasNextPage }
        }
      }
    `,
      { cid: collectionId, cursor: p1.pageInfo.endCursor },
    );

    expect(page2.errors).toBeUndefined();
    const p2 = page2.data?.["documents"] as {
      edges: Array<{ id: string }>;
      pageInfo: { hasNextPage: boolean };
    };
    expect(p2.edges).toHaveLength(1);
    expect(p2.pageInfo.hasNextPage).toBe(false);
    // Ensure no overlap between pages
    const p1Ids = p1.edges.map((e) => e.id);
    const p2Ids = p2.edges.map((e) => e.id);
    expect(p1Ids.some((id) => p2Ids.includes(id))).toBe(false);
  });

  it("documents — filter by isArchived", async () => {
    const docRes = await gql(
      `mutation($cid: ID!) {
        createDocument(title: "Archived Doc", content: "Old stuff", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );
    const docId = (docRes.data?.["createDocument"] as { id: string }).id;
    await gql(`mutation($id: ID!) { updateDocument(id: $id, isArchived: true) { id } }`, {
      id: docId,
    });
    await gql(
      `mutation($cid: ID!) {
        createDocument(title: "Active Doc", content: "Fresh stuff", collectionId: $cid) { id }
      }`,
      { cid: collectionId },
    );

    const archived = await gql(`query { documents(isArchived: true) { edges { title } } }`);
    const archivedEdges = (archived.data?.["documents"] as { edges: Array<{ title: string }> })
      .edges;
    expect(archivedEdges).toHaveLength(1);
    expect(archivedEdges[0]?.title).toBe("Archived Doc");

    const active = await gql(`query { documents(isArchived: false) { edges { title } } }`);
    const activeEdges = (active.data?.["documents"] as { edges: Array<{ title: string }> }).edges;
    expect(activeEdges).toHaveLength(1);
    expect(activeEdges[0]?.title).toBe("Active Doc");
  });
});
