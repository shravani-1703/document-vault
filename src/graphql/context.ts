import type { PrismaClient } from "@prisma/client";
import { CollectionService } from "../services/collection.service.js";
import { DocumentService } from "../services/document.service.js";

// The GraphQL context is created fresh for every request.
// By injecting services here, resolvers stay thin and services stay testable.
export interface Context {
  collectionService: CollectionService;
  documentService: DocumentService;
}

export function createContext(db: PrismaClient): Context {
  return {
    collectionService: new CollectionService(db),
    documentService: new DocumentService(db),
  };
}
