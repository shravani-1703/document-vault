import { PrismaClient } from "@prisma/client";

// Singleton pattern: reuse a single PrismaClient across the app.
// This avoids exhausting the PostgreSQL connection pool during development
// when Bun may reload modules rapidly.
const globalForPrisma = globalThis as typeof globalThis & {
  __prisma?: PrismaClient;
};

export const prisma: PrismaClient = globalForPrisma.__prisma ?? new PrismaClient();

if (process.env["NODE_ENV"] !== "production") {
  globalForPrisma.__prisma = prisma;
}
