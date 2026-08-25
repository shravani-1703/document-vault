import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import { GraphQLError } from "graphql";
import { CollectionService } from "../../src/services/collection.service.js";

// ---------------------------------------------------------------------------
// Minimal Prisma mock — only the methods CollectionService uses
// ---------------------------------------------------------------------------

function makeMockDb(
  overrides: Partial<{
    findMany: ReturnType<typeof mock>;
    findUnique: ReturnType<typeof mock>;
    create: ReturnType<typeof mock>;
  }> = {},
) {
  return {
    collection: {
      findMany: overrides.findMany ?? mock(() => Promise.resolve([])),
      findUnique: overrides.findUnique ?? mock(() => Promise.resolve(null)),
      create: overrides.create ?? mock(() => Promise.resolve(null)),
    },
  } as unknown as PrismaClient;
}

// ---------------------------------------------------------------------------
// Helper: assert a rejected promise has a specific GraphQLError extension code
// ---------------------------------------------------------------------------

async function expectGraphQLError(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  try {
    await promise;
    throw new Error(
      `Expected promise to reject with GraphQLError(${expectedCode}), but it resolved`,
    );
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Expected promise")) throw err;
    expect(err).toBeInstanceOf(GraphQLError);
    const code = (err as GraphQLError).extensions?.["code"];
    expect(code).toBe(expectedCode);
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("CollectionService", () => {
  let service: CollectionService;

  beforeEach(() => {
    service = new CollectionService(makeMockDb());
  });

  // ---- createCollection validation ----------------------------------------

  describe("createCollection", () => {
    it("throws BAD_USER_INPUT when name is empty", async () => {
      await expectGraphQLError(service.createCollection("", "valid-slug"), "BAD_USER_INPUT");
    });

    it("throws BAD_USER_INPUT when name is whitespace only", async () => {
      await expectGraphQLError(service.createCollection("   ", "valid-slug"), "BAD_USER_INPUT");
    });

    it("throws BAD_USER_INPUT when slug is empty", async () => {
      await expectGraphQLError(service.createCollection("My Docs", ""), "BAD_USER_INPUT");
    });

    it("throws BAD_USER_INPUT for uppercase slug", async () => {
      await expectGraphQLError(service.createCollection("My Docs", "My-Docs"), "BAD_USER_INPUT");
    });

    it("throws BAD_USER_INPUT for slug with spaces", async () => {
      await expectGraphQLError(service.createCollection("My Docs", "my docs"), "BAD_USER_INPUT");
    });

    it("throws BAD_USER_INPUT for slug starting with hyphen", async () => {
      await expectGraphQLError(service.createCollection("My Docs", "-my-docs"), "BAD_USER_INPUT");
    });

    it("accepts a valid slug with hyphens", async () => {
      const fakeCollection = {
        id: "c1",
        name: "My Docs",
        slug: "my-docs",
        createdAt: new Date(),
        documents: [],
      };
      const db = makeMockDb({
        create: mock(() => Promise.resolve(fakeCollection)),
      });
      service = new CollectionService(db);

      const result = await service.createCollection("My Docs", "my-docs");
      expect(result).toEqual(fakeCollection);
    });

    it("accepts a slug of purely alphanumeric chars (no hyphens)", async () => {
      const fakeCollection = {
        id: "c2",
        name: "Reports",
        slug: "reports",
        createdAt: new Date(),
        documents: [],
      };
      const db = makeMockDb({
        create: mock(() => Promise.resolve(fakeCollection)),
      });
      service = new CollectionService(db);

      const result = await service.createCollection("Reports", "reports");
      expect(result).toEqual(fakeCollection);
    });

    it("throws CONFLICT when Prisma returns P2002 (duplicate slug)", async () => {
      const p2002 = Object.assign(new Error("Unique constraint failed"), {
        code: "P2002",
      });
      const db = makeMockDb({
        create: mock(() => Promise.reject(p2002)),
      });
      service = new CollectionService(db);

      await expectGraphQLError(service.createCollection("Reports", "reports"), "CONFLICT");
    });
  });

  // ---- getCollections -------------------------------------------------------

  describe("getCollections", () => {
    it("returns an empty list when there are no collections", async () => {
      const result = await service.getCollections();
      expect(result).toEqual([]);
    });

    it("returns collections from the database", async () => {
      const fakeCollections = [
        { id: "c1", name: "Alpha", slug: "alpha", createdAt: new Date() },
        { id: "c2", name: "Beta", slug: "beta", createdAt: new Date() },
      ];
      const db = makeMockDb({
        findMany: mock(() => Promise.resolve(fakeCollections)),
      });
      service = new CollectionService(db);

      const result = await service.getCollections();
      expect(result).toHaveLength(2);
    });
  });
});
