import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import {
  createMcpHandler,
  type McpHttpHandler,
  type SdkLogger,
  type Server,
} from '@modelcontextprotocol/server';
import { toNodeHandler, type NodeIncomingMessageLike } from '@modelcontextprotocol/node';
import { MAX_UPLOAD_BYTES, type UploadStore } from './uploads';
import { createLogger } from './utils/logger';

const log = createLogger('mcp-inbox:http');

export interface HttpConfig {
  port: number;
  host: string;
  token: string;
}

function tokenOk(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.replace(/^Bearer /i, '') ?? '');
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

// 25 MB: room for base64 attachments on send, bounded against abuse.
const MAX_BODY = 25 * 1024 * 1024;

// The SDK defaults to `console`; keep its diagnostics in our structured stderr log.
const sdkLogger: SdkLogger = {
  debug: (msg: unknown, ...rest: unknown[]) => log.debug(String(msg), { rest }),
  warn: (msg: unknown, ...rest: unknown[]) => log.warn(String(msg), { rest }),
};
const onerror = (err: Error): void => log.error('mcp http error', { err });

const UPLOAD_PATH = /^\/uploads\/([\w-]+)$/;

/**
 * PUT /uploads/<id>. No bearer token: the unguessable, single-use id is the
 * credential, as with a signed URL, so `curl -T` works without the MCP token.
 * Never log the id - it would let a log reader claim the slot.
 */
function receiveUpload(
  req: IncomingMessage,
  res: ServerResponse,
  store: UploadStore,
  id: string,
): void {
  const reply = (status: number, msg: string): void => {
    res.writeHead(status, { 'content-type': 'text/plain', connection: 'close' }).end(msg);
  };
  if (req.method !== 'PUT') return reply(405, 'Method not allowed');
  if (Number(req.headers['content-length']) > MAX_UPLOAD_BYTES) {
    return reply(413, `File exceeds ${String(MAX_UPLOAD_BYTES)} bytes`);
  }
  // Claim before reading the body, so unknown ids cost nothing and two PUTs can't both win.
  if (!store.claim(id)) return reply(404, 'Unknown, expired or already used upload URL');

  const chunks: Buffer[] = [];
  let size = 0;
  let settled = false;
  const fail = (status: number, msg: string): void => {
    if (settled) return;
    settled = true;
    store.delete([id]);
    reply(status, msg);
  };
  req.on('data', (c: Buffer) => {
    if (settled) return;
    size += c.length;
    if (size > MAX_UPLOAD_BYTES) {
      fail(413, `File exceeds ${String(MAX_UPLOAD_BYTES)} bytes`);
      res.once('finish', () => req.destroy());
    } else chunks.push(c);
  });
  req.on('end', () => {
    if (settled) return;
    settled = true;
    if (!store.commit(id, Buffer.concat(chunks))) {
      return reply(507, 'Upload expired or upload storage is full');
    }
    log.info('upload received', { bytes: size });
    reply(201, 'Uploaded');
  });
  req.on('close', () => {
    if (!settled) fail(400, 'Upload aborted');
  });
}

/**
 * Stateless streamable HTTP on POST /mcp. Serves both 2026-07-28 clients and
 * 2025-era ones (the SDK answers those per request from a fresh Server). Every
 * request gets its own Server, so there is no per-client state to leak. The
 * tools never push server-initiated messages, so GET is answered with 405.
 */
export async function startHttpServer(
  cfg: HttpConfig,
  makeServer: () => Server,
  uploads: UploadStore | null,
): Promise<{ http: HttpServer; mcp: McpHttpHandler }> {
  const mcp = createMcpHandler(makeServer, {
    maxRequestBodySize: MAX_BODY,
    logger: sdkLogger,
    onerror,
  });
  const handle = toNodeHandler(mcp, { maxRequestBodySize: MAX_BODY, onerror });

  const http = createServer((req, res) => {
    const reply = (status: number, msg: string): void => {
      res.writeHead(status, { 'content-type': 'text/plain' }).end(msg);
    };
    const path = (req.url ?? '').split('?')[0] ?? '';
    const uploadId = UPLOAD_PATH.exec(path)?.[1];
    if (uploads && uploadId !== undefined) return receiveUpload(req, res, uploads, uploadId);
    if (path !== '/mcp') return reply(404, 'Not found');
    if (!tokenOk(req.headers.authorization, cfg.token)) return reply(401, 'Unauthorized');
    if (req.method !== 'POST') return reply(405, 'Method not allowed');

    res.on('finish', () => {
      if (res.statusCode >= 400) {
        log.warn('request rejected', {
          status: res.statusCode,
          userAgent: req.headers['user-agent'],
          protocolVersion: req.headers['mcp-protocol-version'],
        });
      }
    });
    // Only `method` differs (optional in node's typings); it is 'POST' here.
    handle(req as NodeIncomingMessageLike, res).catch(onerror);
  });

  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(cfg.port, cfg.host, () => {
      log.info('listening', { host: cfg.host, port: cfg.port, path: '/mcp' });
      resolve({ http, mcp });
    });
  });
}
