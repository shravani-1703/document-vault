import type { PrismaClient } from "@prisma/client";
import { GraphQLError } from "graphql";

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function assertNonEmpty(value: string, field: string): void {
  if (!value.trim()) {
    throw new GraphQLError(`'${field}' cannot be empty.`, {
      extensions: { code: "BAD_USER_INPUT", field },
    });
  }
}

export function assertValidSlug(slug: string): void {
  if (!SLUG_REGEX.test(slug)) {
    throw new GraphQLError(
      "Slug must be lowercase alphanumeric with optional hyphens (e.g. 'my-docs', 'q4-reports').",
      { extensions: { code: "BAD_USER_INPUT", field: "slug" } },
    );
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class CollectionService {
  constructor(private readonly db: PrismaClient) {}

  async getCollections() {
    return this.db.collection.findMany({
      orderBy: { createdAt: "desc" },
      // documents are omitted here on purpose — the collections list
      // query is a lightweight index; nested docs come via collection(id).
      include: { documents: false },
    });
  }

  async getCollectionById(id: string) {
    const collection = await this.db.collection.findUnique({
      where: { id },
      include: {
        documents: {
          orderBy: { createdAt: "desc" },
        },
      },
    });
    return collection;
  }

  async createCollection(name: string, slug: string) {
    assertNonEmpty(name, "name");
    assertNonEmpty(slug, "slug");
    assertValidSlug(slug);

    try {
      return await this.db.collection.create({
        data: { name: name.trim(), slug },
        include: { documents: true },
      });
    } catch (err: unknown) {
      // Prisma unique constraint violation: P2002
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code: string }).code === "P2002"
      ) {
        throw new GraphQLError(`A collection with slug '${slug}' already exists.`, {
          extensions: { code: "CONFLICT", field: "slug" },
        });
      }
      throw err;
    }
  }
}
