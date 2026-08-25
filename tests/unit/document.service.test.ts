import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import { GraphQLError } from "graphql";
import { DocumentService } from "../../src/services/document.service.js";

// ---------------------------------------------------------------------------
// Minimal Prisma mock
// ---------------------------------------------------------------------------

function makeMockDb(
  overrides: Partial<{
    docFindMany: ReturnType<typeof mock>;
    docFindUnique: ReturnType<typeof mock>;
    docCreate: ReturnType<typeof mock>;
    docUpdate: ReturnType<typeof mock>;
    docDelete: ReturnType<typeof mock>;
    colFindUnique: ReturnType<typeof mock>;
  }> = {},
) {
  return {
    document: {
      findMany: overrides.docFindMany ?? mock(() => Promise.resolve([])),
      findUnique: overrides.docFindUnique ?? mock(() => Promise.resolve(null)),
      create: overrides.docCreate ?? mock(() => Promise.resolve(null)),
      update: overrides.docUpdate ?? mock(() => Promise.resolve(null)),
      delete: overrides.docDelete ?? mock(() => Promise.resolve(null)),
    },
    collection: {
      findUnique: overrides.colFindUnique ?? mock(() => Promise.resolve(null)),
    },
  } as unknown as PrismaClient;
}

// ---------------------------------------------------------------------------
// Helper: assert a rejected promise has a specific GraphQLError extension code
// ---------------------------------------------------------------------------

async function expectGraphQLError(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected GraphQLError(${expectedCode}) but promise resolved`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Expected GraphQLError")) throw err;
    expect(err).toBeInstanceOf(GraphQLError);
    const code = (err as GraphQLError).extensions?.["code"];
    expect(code).toBe(expectedCode);
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const fakeCollection = {
  id: "col1",
  name: "Alpha",
  slug: "alpha",
  createdAt: new Date(),
};

const fakeDoc = {
  id: "doc1",
  title: "My Doc",
  content: "Some content",
  tags: ["typescript"],
  collectionId: "col1",
  isArchived: false,
  createdAt: new Date(),
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("DocumentService", () => {
  let service: DocumentService;

  beforeEach(() => {
    service = new DocumentService(makeMockDb());
  });

  // ---- createDocument validation -------------------------------------------

  describe("createDocument", () => {
    it("throws BAD_USER_INPUT when title is empty", async () => {
      await expectGraphQLError(
        service.createDocument({ title: "", content: "Some content", collectionId: "col1" }),
        "BAD_USER_INPUT",
      );
    });

    it("throws BAD_USER_INPUT when title is whitespace only", async () => {
      await expectGraphQLError(
        service.createDocument({ title: "   ", content: "Some content", collectionId: "col1" }),
        "BAD_USER_INPUT",
      );
    });

    it("throws BAD_USER_INPUT when content is empty", async () => {
      await expectGraphQLError(
        service.createDocument({ title: "My Doc", content: "", collectionId: "col1" }),
        "BAD_USER_INPUT",
      );
    });

    it("throws NOT_FOUND when collectionId doesn't exist", async () => {
      // colFindUnique returns null (default) → collection not found
      await expectGraphQLError(
        service.createDocument({ title: "My Doc", content: "Body", collectionId: "nonexistent" }),
        "NOT_FOUND",
      );
    });

    it("creates a document successfully when input is valid", async () => {
      const db = makeMockDb({
        colFindUnique: mock(() => Promise.resolve(fakeCollection)),
        docCreate: mock(() => Promise.resolve(fakeDoc)),
      });
      service = new DocumentService(db);

      const result = await service.createDocument({
        title: "My Doc",
        content: "Some content",
        collectionId: "col1",
      });
      expect(result).toEqual(fakeDoc);
    });
  });

  // ---- updateDocument validation -------------------------------------------

  describe("updateDocument", () => {
    it("throws NOT_FOUND when document doesn't exist", async () => {
      // docFindUnique returns null (default)
      await expectGraphQLError(
        service.updateDocument("nonexistent", { title: "New Title" }),
        "NOT_FOUND",
      );
    });

    it("throws BAD_USER_INPUT when updating title to empty string", async () => {
      const db = makeMockDb({
        docFindUnique: mock(() => Promise.resolve(fakeDoc)),
      });
      service = new DocumentService(db);

      await expectGraphQLError(service.updateDocument("doc1", { title: "" }), "BAD_USER_INPUT");
    });

    it("throws BAD_USER_INPUT when updating content to whitespace", async () => {
      const db = makeMockDb({
        docFindUnique: mock(() => Promise.resolve(fakeDoc)),
      });
      service = new DocumentService(db);

      await expectGraphQLError(service.updateDocument("doc1", { content: "  " }), "BAD_USER_INPUT");
    });

    it("updates document when patch is valid", async () => {
      const updated = { ...fakeDoc, title: "New Title" };
      const db = makeMockDb({
        docFindUnique: mock(() => Promise.resolve(fakeDoc)),
        docUpdate: mock(() => Promise.resolve(updated)),
      });
      service = new DocumentService(db);

      const result = await service.updateDocument("doc1", { title: "New Title" });
      expect(result).toEqual(updated);
    });
  });

  // ---- deleteDocument ------------------------------------------------------

  describe("deleteDocument", () => {
    it("throws NOT_FOUND when document doesn't exist", async () => {
      await expectGraphQLError(service.deleteDocument("nonexistent"), "NOT_FOUND");
    });

    it("returns true on successful delete", async () => {
      const db = makeMockDb({
        docFindUnique: mock(() => Promise.resolve(fakeDoc)),
        docDelete: mock(() => Promise.resolve(fakeDoc)),
      });
      service = new DocumentService(db);

      const result = await service.deleteDocument("doc1");
      expect(result).toBe(true);
    });
  });

  // ---- moveDocument --------------------------------------------------------

  describe("moveDocument", () => {
    it("throws NOT_FOUND when document doesn't exist", async () => {
      await expectGraphQLError(service.moveDocument("nonexistent", "col1"), "NOT_FOUND");
    });

    it("throws NOT_FOUND when target collection doesn't exist", async () => {
      const db = makeMockDb({
        docFindUnique: mock(() => Promise.resolve(fakeDoc)),
        // colFindUnique returns null → collection not found
        colFindUnique: mock(() => Promise.resolve(null)),
      });
      service = new DocumentService(db);

      await expectGraphQLError(service.moveDocument("doc1", "nonexistent-collection"), "NOT_FOUND");
    });

    it("moves document successfully when both IDs are valid", async () => {
      const moved = { ...fakeDoc, collectionId: "col2" };
      const db = makeMockDb({
        docFindUnique: mock(() => Promise.resolve(fakeDoc)),
        colFindUnique: mock(() => Promise.resolve({ ...fakeCollection, id: "col2" })),
        docUpdate: mock(() => Promise.resolve(moved)),
      });
      service = new DocumentService(db);

      const result = await service.moveDocument("doc1", "col2");
      expect(result).toEqual(moved);
    });
  });

  // ---- getDocuments (pagination) -------------------------------------------

  describe("getDocuments — pagination", () => {
    it("returns hasNextPage: false when results fit in one page", async () => {
      const db = makeMockDb({
        docFindMany: mock(() => Promise.resolve([fakeDoc])),
      });
      service = new DocumentService(db);

      const result = await service.getDocuments({}, { take: 20 });
      expect(result.pageInfo.hasNextPage).toBe(false);
      expect(result.edges).toHaveLength(1);
    });

    it("returns hasNextPage: true and slices extra item when results exceed take", async () => {
      // take=2, but DB returns 3 (take+1) → hasNextPage true, 2 edges returned
      const docs = [fakeDoc, { ...fakeDoc, id: "doc2" }, { ...fakeDoc, id: "doc3" }];
      const db = makeMockDb({
        docFindMany: mock(() => Promise.resolve(docs)),
      });
      service = new DocumentService(db);

      const result = await service.getDocuments({}, { take: 2 });
      expect(result.pageInfo.hasNextPage).toBe(true);
      expect(result.edges).toHaveLength(2);
      expect(result.pageInfo.endCursor).toBe("doc2");
    });

    it("returns empty edges and no next page when there are no results", async () => {
      const result = await service.getDocuments({}, { take: 10 });
      expect(result.edges).toHaveLength(0);
      expect(result.pageInfo.hasNextPage).toBe(false);
      expect(result.pageInfo.endCursor).toBeNull();
    });
  });
});
