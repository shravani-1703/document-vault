import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSchema, createYoga } from "graphql-yoga";
import { createContext } from "./graphql/context.js";
import { resolvers } from "./graphql/resolvers.js";
import { prisma } from "./lib/prisma.js";

// ---------------------------------------------------------------------------
// Load the schema from the .graphql file (schema-first approach)
// ---------------------------------------------------------------------------

const schemaPath = join(import.meta.dir, "graphql", "schema.graphql");
const typeDefs = readFileSync(schemaPath, "utf-8");

const schema = createSchema({
  typeDefs,
  resolvers,
});

// ---------------------------------------------------------------------------
// Create the Yoga server instance
// ---------------------------------------------------------------------------

const yoga = createYoga({
  schema,
  context: () => createContext(prisma),
  // Introspection and GraphiQL are enabled by default in non-production
  graphiql: process.env["NODE_ENV"] !== "production",
  // Mask unexpected errors in production to avoid leaking internals
  maskedErrors: process.env["NODE_ENV"] === "production",
  logging: {
    debug: (...args: unknown[]) => console.debug(...args),
    info: (...args: unknown[]) => console.info(...args),
    warn: (...args: unknown[]) => console.warn(...args),
    error: (...args: unknown[]) => console.error(...args),
  },
});

// ---------------------------------------------------------------------------
// Start the Bun HTTP server
// ---------------------------------------------------------------------------

const port = Number(process.env["PORT"] ?? 4000);

const server = Bun.serve({
  port,
  fetch: yoga.fetch,
});

console.log(`🚀 Document Vault GraphQL API running at http://localhost:${server.port}/graphql`);
console.log(`📊 GraphiQL playground: http://localhost:${server.port}/graphql`);
