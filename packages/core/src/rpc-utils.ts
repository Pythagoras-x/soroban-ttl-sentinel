import { rpc } from "@stellar/stellar-sdk";

export interface RpcRetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
}

const TRANSIENT_ERROR_PATTERNS = [
  "429",
  "502",
  "503",
  "504",
  "fetch failed",
  "econnreset",
  "etimedout",
  "try_again_later",
  "aborterror",
  "socket hang up",
  "network error",
];

function isTransientRpcError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return typeof err === "string"
      ? TRANSIENT_ERROR_PATTERNS.some((p) => err.toLowerCase().includes(p))
      : false;
  }
  const e = err as {
    name?: string;
    message?: string;
    code?: string | number;
    status?: number;
  };
  if (e.name === "AbortError") return true;
  if (e.status === 429 || e.status === 502 || e.status === 503 || e.status === 504) {
    return true;
  }
  const combined = `${e.name ?? ""} ${e.code ?? ""} ${e.message ?? ""}`.toLowerCase();
  return TRANSIENT_ERROR_PATTERNS.some((pattern) => combined.includes(pattern));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Create a Soroban RPC Server, automatically allowing HTTP for local/internal endpoints.
 */
export function createRpcServer(rpcUrl: string): rpc.Server {
  const allowHttp = rpcUrl.trim().toLowerCase().startsWith("http://");
  return new rpc.Server(rpcUrl, allowHttp ? { allowHttp: true } : undefined);
}

/**
 * Retry transient RPC/network errors with exponential backoff.
 */
export async function withRpcRetry<T>(
  fn: () => Promise<T>,
  options?: RpcRetryOptions
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 3);
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 300);

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts || !isTransientRpcError(err)) {
        throw err;
      }
      const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
      await sleep(delayMs);
    }
  }
  throw lastErr;
}
