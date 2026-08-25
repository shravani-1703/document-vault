import type { PrismaClient } from "@prisma/client";
import { GraphQLError } from "graphql";
import { assertNonEmpty } from "./collection.service.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DocumentFilters {
  collectionId?: string | null | undefined;
  search?: string | null | undefined;
  isArchived?: boolean | null | undefined;
}

export interface PaginationArgs {
  take?: number | null;
  cursor?: string | null;
}

export interface DocumentConnection {
  edges: DocumentEdge[];
  pageInfo: PageInfo;
}

export interface DocumentEdge {
  id: string;
  title: string;
  content: string;
  tags: string[];
  collectionId: string;
  isArchived: boolean;
  createdAt: Date;
}

export interface PageInfo {
  endCursor: string | null;
  hasNextPage: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MAX_TAKE = 100;
const DEFAULT_TAKE = 20;

function clampTake(take: number | null | undefined): number {
  if (take == null || take <= 0) return DEFAULT_TAKE;
  return Math.min(take, MAX_TAKE);
}

function assertDocumentExists(doc: unknown, id: string): asserts doc is NonNullable<typeof doc> {
  if (doc == null) {
    throw new GraphQLError(`Document with id '${id}' not found.`, {
      extensions: { code: "NOT_FOUND", id },
    });
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class DocumentService {
  constructor(private readonly db: PrismaClient) {}

  async getDocuments(
    filters: DocumentFilters,
    pagination: PaginationArgs,
  ): Promise<DocumentConnection> {
    const take = clampTake(pagination.take);

    // Build the where clause dynamically using a plain object
    // (Prisma's generated where type is complex; we construct it incrementally)
    const collectionFilter =
      filters.collectionId != null ? { collectionId: filters.collectionId } : {};

    const archivedFilter = filters.isArchived != null ? { isArchived: filters.isArchived } : {};

    const searchFilter =
      filters.search != null && filters.search.trim() !== ""
        ? {
            OR: [
              { title: { contains: filters.search.trim(), mode: "insensitive" as const } },
              { content: { contains: filters.search.trim(), mode: "insensitive" as const } },
            ],
          }
        : {};

    const where = { ...collectionFilter, ...archivedFilter, ...searchFilter };

    // Cursor pagination: fetch take+1 to detect hasNextPage
    const items = await this.db.document.findMany({
      where,
      take: take + 1,
      ...(pagination.cursor != null ? { cursor: { id: pagination.cursor }, skip: 1 } : {}),
      orderBy: { createdAt: "desc" },
    });

    const hasNextPage = items.length > take;
    const edges = hasNextPage ? items.slice(0, take) : items;
    const lastItem = edges[edges.length - 1];

    return {
      edges,
      pageInfo: {
        endCursor: lastItem != null ? lastItem.id : null,
        hasNextPage,
      },
    };
  }

  async createDocument(input: {
    title: string;
    content: string;
    tags?: string[] | null;
    collectionId: string;
  }) {
    assertNonEmpty(input.title, "title");
    assertNonEmpty(input.content, "content");

    // Verify the target collection exists
    const collection = await this.db.collection.findUnique({
      where: { id: input.collectionId },
    });
    if (collection == null) {
      throw new GraphQLError(`Collection with id '${input.collectionId}' not found.`, {
        extensions: { code: "NOT_FOUND", field: "collectionId" },
      });
    }

    return this.db.document.create({
      data: {
        title: input.title.trim(),
        content: input.content.trim(),
        tags: input.tags ?? [],
        collectionId: input.collectionId,
      },
    });
  }

  async updateDocument(
    id: string,
    patch: {
      title?: string | null;
      content?: string | null;
      tags?: string[] | null;
      isArchived?: boolean | null;
    },
  ) {
    const existing = await this.db.document.findUnique({ where: { id } });
    assertDocumentExists(existing, id);

    // Only validate fields that are actually being updated
    if (patch.title != null) assertNonEmpty(patch.title, "title");
    if (patch.content != null) assertNonEmpty(patch.content, "content");

    return this.db.document.update({
      where: { id },
      data: {
        ...(patch.title != null ? { title: patch.title.trim() } : {}),
        ...(patch.content != null ? { content: patch.content.trim() } : {}),
        ...(patch.tags != null ? { tags: patch.tags } : {}),
        ...(patch.isArchived != null ? { isArchived: patch.isArchived } : {}),
      },
    });
  }

  async deleteDocument(id: string): Promise<boolean> {
    const existing = await this.db.document.findUnique({ where: { id } });
    assertDocumentExists(existing, id);

    await this.db.document.delete({ where: { id } });
    return true;
  }

  async moveDocument(id: string, collectionId: string) {
    const existing = await this.db.document.findUnique({ where: { id } });
    assertDocumentExists(existing, id);

    const collection = await this.db.collection.findUnique({
      where: { id: collectionId },
    });
    if (collection == null) {
      throw new GraphQLError(`Target collection with id '${collectionId}' not found.`, {
        extensions: { code: "NOT_FOUND", field: "collectionId" },
      });
    }

    return this.db.document.update({
      where: { id },
      data: { collectionId },
    });
  }
}
