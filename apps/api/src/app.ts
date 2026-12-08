import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { registerClaimRoutes, type ClaimsRouteOptions } from "./routes/claims.js";

export async function buildApp(options: ClaimsRouteOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: true,
    bodyLimit: 15 * 1024 * 1024,
  });

  await app.register(cors, { origin: true });
  await app.register(multipart, {
    limits: {
      fileSize: 15 * 1024 * 1024,
    },
  });

  app.get("/health", async () => {
    return {
      status: "ok",
      service: "enterprise-expense-auditor-api",
    };
  });

  await registerClaimRoutes(app, options);
  return app;
}
