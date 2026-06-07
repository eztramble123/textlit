import { loadConfig } from "./config.ts";
import { rootLogger } from "./logger.ts";
import { createStore } from "./store/index.ts";
import { createReplitAdapter } from "./replit/index.ts";
import { KvRefreshTokenStore, FileRefreshTokenStore } from "./replit/tokenStore.ts";
import { SendblueChannelProvider } from "./channel/sendblue/provider.ts";
import { TextlitService } from "./app/service.ts";
import { createHttpServer } from "./http/server.ts";

// Production entrypoint. Wires the durable store, the Sendblue channel, and the
// Replit adapter into the service, runs migrations when a database is present,
// then starts the HTTP server and the background worker.
const main = async (): Promise<void> => {
  const config = loadConfig();
  const logger = rootLogger;
  logger.info("starting textlit", { nodeEnv: config.nodeEnv, replitAdapter: config.replit.adapter });

  if (config.databaseUrl) {
    const { migrate } = await import("./store/migrate.ts");
    await migrate(config.databaseUrl);
  }

  const store = await createStore(config, logger);
  // Persist rotated Replit refresh tokens in Postgres (survives redeploys) when
  // a DB is configured, otherwise in a local file.
  const tokenStore = config.databaseUrl
    ? new KvRefreshTokenStore(store)
    : new FileRefreshTokenStore();
  const replit = await createReplitAdapter(config, logger, tokenStore);
  const provider = new SendblueChannelProvider(config, logger);

  const service = new TextlitService({ config, logger, provider, store, replit });
  const server = createHttpServer(service, logger);

  server.listen(config.port, () => {
    logger.info("http listening", {
      port: config.port,
      receive: `${config.publicBaseUrl}/webhooks/sendblue/receive`,
      status: `${config.publicBaseUrl}/webhooks/sendblue/status`,
    });
  });
  service.startWorker();

  const shutdown = async (signal: string): Promise<void> => {
    logger.info("shutting down", { signal });
    server.close();
    await service.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
};

main().catch((err) => {
  rootLogger.error("fatal startup error", { err: String(err) });
  process.exit(1);
});
