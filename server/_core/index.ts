import "dotenv/config";
import express from "express";
import { createServer } from "http";
import path from "node:path";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerStorageProxy } from "./storageProxy";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { createCorsMiddleware } from "./cors";
import { clearLegacySessionCookie } from "./cookies";
import { startTelegramBot } from "../cobra/telegram-bot";
import { registerEyeApi } from "../cobra/eye-api";
import { registerScreenCloudApi } from "../market/cloudVision";

async function startServer() {
  const app = express();
  const server = createServer(app);

  app.use(createCorsMiddleware());
  app.use(clearLegacySessionCookie());

  registerEyeApi(app);

  // Cloud chart endpoints must be registered before the general-purpose parser.
  // 700 KB accommodates a 512 KB JPEG encoded as base64 plus JSON overhead.
  registerScreenCloudApi(app);

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  registerStorageProxy(app);
  registerOAuthRoutes(app);

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    }),
  );

  const webDist = path.resolve(process.cwd(), "dist/web");
  app.use(express.static(webDist));
  app.get("*", (_req, res, next) => {
    res.sendFile(path.join(webDist, "index.html"), (error) => {
      if (error) next(error);
    });
  });

  const port = parseInt(process.env.PORT || "3000");
  server.listen(port, () => {
    console.log("[api] server listening");
    startTelegramBot();
  });
}

startServer().catch(() => {
  console.error("[api] server failed to start");
});
