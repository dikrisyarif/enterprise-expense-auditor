import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { buildApp } from "./app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
dotenv.config();

const port = Number(process.env.PORT || 8080);

const app = await buildApp();
await app.listen({ port, host: "0.0.0.0" });
console.log(
  "Enterprise Expense Auditor API running on http://localhost:" +
    port +
    " (GEMINI_API_KEY: " +
    (process.env.GEMINI_API_KEY ? "loaded" : "MISSING") +
    ")"
);
