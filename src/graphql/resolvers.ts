import type { Context } from "./context.js";

// ---------------------------------------------------------------------------
// Resolvers are deliberately thin: they only bridge the GraphQL layer to
// the service layer. All business logic, validation, and error handling
// lives in the services.
// ---------------------------------------------------------------------------

export const resolvers = {
  Query: {
    collections: (_parent: unknown, _args: unknown, ctx: Context) => {
      return ctx.collectionService.getCollections();
    },

    collection: (_parent: unknown, args: { id: string }, ctx: Context) => {
      return ctx.collectionService.getCollectionById(args.id);
    },

    documents: (
      _parent: unknown,
      args: {
        collectionId?: string | null;
        search?: string | null;
        isArchived?: boolean | null;
        take?: number | null;
        cursor?: string | null;
      },
      ctx: Context,
    ) => {
      return ctx.documentService.getDocuments(
        {
          collectionId: args.collectionId ?? null,
          search: args.search ?? null,
          isArchived: args.isArchived ?? null,
        },
        {
          take: args.take ?? null,
          cursor: args.cursor ?? null,
        },
      );
    },
  },

  Mutation: {
    createCollection: (_parent: unknown, args: { name: string; slug: string }, ctx: Context) => {
      return ctx.collectionService.createCollection(args.name, args.slug);
    },

    createDocument: (
      _parent: unknown,
      args: {
        title: string;
        content: string;
        tags?: string[] | null;
        collectionId: string;
      },
      ctx: Context,
    ) => {
      return ctx.documentService.createDocument(args);
    },

    updateDocument: (
      _parent: unknown,
      args: {
        id: string;
        title?: string | null;
        content?: string | null;
        tags?: string[] | null;
        isArchived?: boolean | null;
      },
      ctx: Context,
    ) => {
      return ctx.documentService.updateDocument(args.id, {
        title: args.title ?? null,
        content: args.content ?? null,
        tags: args.tags ?? null,
        isArchived: args.isArchived ?? null,
      });
    },

    deleteDocument: (_parent: unknown, args: { id: string }, ctx: Context) => {
      return ctx.documentService.deleteDocument(args.id);
    },

    moveDocument: (_parent: unknown, args: { id: string; collectionId: string }, ctx: Context) => {
      return ctx.documentService.moveDocument(args.id, args.collectionId);
    },
  },

  // ---------------------------------------------------------------------------
  // Field resolvers
  // ---------------------------------------------------------------------------

  Collection: {
    // Prisma returns a Date; GraphQL expects String.
    createdAt: (parent: { createdAt: Date }) => parent.createdAt.toISOString(),
    // When loading via getCollections() (no include), documents will be
    // undefined. Return an empty array rather than null.
    documents: (parent: { documents?: unknown[] }) => parent.documents ?? [],
  },

  Document: {
    createdAt: (parent: { createdAt: Date }) => parent.createdAt.toISOString(),
  },
};
