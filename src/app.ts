import { join } from 'node:path';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { startHttpServer } from './http';
import { loadConfig, type AppConfig } from './config/env';
import { DEFAULT_MIGRATIONS_FOLDER, openCache } from './cache/db';
import { pruneBodiesBefore } from './cache/queries';
import { IdleManager } from './cache/idle';
import { IndexSweeper } from './cache/indexer';
import { ImapClient } from './imap/client';
import { SmtpClient } from './smtp/client';
import { createMcpServer } from './server';
import { UploadStore } from './uploads';
import type { ToolContext } from './tools/define-tool';
import { configureLogger, rootLogger } from './utils/logger';

function loadConfigOrExit(): AppConfig {
  try {
    return loadConfig();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }
}

try {
  const config = loadConfigOrExit();

  configureLogger({ debug: config.debug, level: 'info' });
  rootLogger.info('booting mcp-inbox', {
    imapHost: config.imap.host,
    cacheDir: config.cache.dir,
    cacheStalenessSec: config.cache.defaultStalenessSec,
    idleEnabled: config.idle.enabled,
    idleFolders: config.idle.folders,
  });

  const cache = openCache(join(config.cache.dir, 'cache.db'), DEFAULT_MIGRATIONS_FOLDER);

  if (config.cache.bodyRetainDays > 0) {
    const cutoff = Date.now() - config.cache.bodyRetainDays * 86_400_000;
    const pruned = pruneBodiesBefore(cache.db, cutoff);
    if (pruned > 0) {
      rootLogger.info('pruned stale message bodies', {
        rows: pruned,
        retainDays: config.cache.bodyRetainDays,
      });
    }
  }
  const imapClient = new ImapClient(config.imap);
  const smtpClient = new SmtpClient(config.smtp);

  const ctx: ToolContext = {
    db: cache.db,
    imap: imapClient,
    smtp: smtpClient,
    cacheConfig: config.cache,
    embeddings: config.embeddings,
    vectorsAvailable: cache.vectorsAvailable,
    uploads: config.http ? new UploadStore(config.http.publicUrl) : null,
    defaults: {
      fromAddress: config.imap.user,
    },
    now: () => Date.now(),
  };

  const idleManager =
    config.idle.enabled && config.idle.folders.length > 0
      ? new IdleManager({
          imap: config.imap,
          db: cache.db,
          folders: config.idle.folders,
        })
      : null;

  // IDLE startup is deliberately fire-and-forget. The manager handles its
  // own errors (one failing folder doesn't block the others), and the MCP
  // server should accept requests even if every IDLE connection is down.
  if (idleManager) {
    void idleManager.start();
  }

  const sweeper =
    config.embeddings !== null && cache.vectorsAvailable && config.embeddings.sweepMinutes > 0
      ? new IndexSweeper({
          db: cache.db,
          imap: imapClient,
          cfg: config.embeddings,
          intervalMs: config.embeddings.sweepMinutes * 60_000,
          budgetPerTick: config.embeddings.sweepBatch,
          now: () => Date.now(),
        })
      : null;
  sweeper?.start();

  // Both transports build Servers from one factory sharing ctx (one IMAP
  // connection, one cache): HTTP one per request, stdio one per connection.
  const makeServer = () => createMcpServer(ctx);
  let mcp: { close: () => Promise<void> } | null = null;
  let httpServer: { close: () => unknown } | null = null;

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    rootLogger.info('shutting down', { signal });
    httpServer?.close();
    try {
      await mcp?.close();
    } catch (err) {
      rootLogger.error('error closing MCP server', {
        err,
      });
    }
    sweeper?.stop();
    try {
      if (idleManager) await idleManager.stop();
    } catch (err) {
      rootLogger.error('error stopping IDLE manager', {
        err,
      });
    }
    try {
      await imapClient.close();
    } catch (err) {
      rootLogger.error('error closing IMAP client', {
        err,
      });
    }
    smtpClient.close();
    cache.close();
    process.exit(0);
  };

  const onSignal = (signal: string): void => {
    shutdown(signal).catch((err: unknown) => {
      rootLogger.error('shutdown failed', { err });
      process.exit(1);
    });
  };

  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));

  if (config.http) {
    const started = await startHttpServer(config.http, makeServer, ctx.uploads);
    httpServer = started.http;
    mcp = started.mcp;
  } else {
    mcp = serveStdio(makeServer, {
      onerror: (err) => rootLogger.error('mcp stdio error', { err }),
    });
  }
  rootLogger.info('mcp-inbox ready');
} catch (err) {
  // Print the top-level message + stack, then walk and print the `cause`
  // chain. The immediate message is the actionable hint we produce (e.g.
  // "better-sqlite3 native binding failed to load"); the cause chain
  // shows the raw driver error underneath it so debugging is possible
  // without having to re-run under DEBUG=mcp-inbox:*.
  const top = err instanceof Error ? (err.stack ?? err.message) : String(err);
  process.stderr.write(`fatal: ${top}\n`);
  let cause: unknown = err instanceof Error ? err.cause : undefined;
  let depth = 0;
  while (cause instanceof Error && depth < 5) {
    process.stderr.write(`caused by: ${cause.stack ?? cause.message}\n`);
    cause = cause.cause;
    depth++;
  }
  process.exit(1);
}
