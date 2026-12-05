/**
 * Frappe REST API Client
 *
 * Zero-dependency HTTP client for the Frappe/ERPNext REST API.
 * Supports API Key + API Secret authentication.
 *
 * API Reference:
 *   GET  /api/resource/{doctype}              → list documents
 *   GET  /api/resource/{doctype}/{name}       → get single document
 *   POST /api/resource/{doctype}              → create document
 *   PUT  /api/resource/{doctype}/{name}       → update document
 *   DELETE /api/resource/{doctype}/{name}     → delete document
 *   POST /api/method/{method}                 → call whitelisted method
 *
 * Authentication:
 *   Authorization: token {api_key}:{api_secret}
 *   Or token-based: Authorization: Bearer {token}
 *
 * @module lib/erpnext/api/frappe-client
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type {
  FrappeDoc,
  FrappeDocResponse,
  FrappeFile,
  FrappeFileDownload,
  FrappeFileDownloadInput,
  FrappeFileUploadInput,
  FrappeListOptions,
  FrappeListResponse,
  FrappeMethodResponse,
} from "./types.ts";
import { env } from "../runtime.ts";
import type { Cache } from "../cache/types.ts";
import { MemoryCache } from "../cache/memory.ts";
import { getCache, getCacheTtlMs } from "../cache/cache.ts";

/** Deterministic JSON.stringify — sorts object keys so equivalent options produce the same cache key. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${
      keys
        .map((k) =>
          `${JSON.stringify(k)}:${
            stableStringify((value as Record<string, unknown>)[k])
          }`
        )
        .join(",")
    }}`;
  }
  return JSON.stringify(value);
}

export interface FrappeClientConfig {
  /** ERPNext base URL, e.g. http://localhost:8000 */
  baseUrl: string;
  /** API Key from ERPNext user settings */
  apiKey: string;
  /** API Secret from ERPNext user settings */
  apiSecret: string;
  /** Request timeout in ms. Default: 30000 */
  timeoutMs?: number;
  /** Maximum decoded file upload size in bytes. Default: 10 MiB. */
  maxUploadBytes?: number;
  /** Maximum downloaded file size in bytes. Default: 10 MiB. */
  maxDownloadBytes?: number;
  /**
   * Number of retry attempts on retryable failures (default: 3).
   * Set to 0 to disable retries entirely.
   */
  retries?: number;
  /**
   * HTTP status codes considered transient and worth retrying.
   * Default: [408, 429, 502, 503, 504]. Network errors (status 0) are always
   * retried regardless of this list.
   */
  retryStatuses?: number[];
  /**
   * Initial backoff delay in ms; doubled on each subsequent attempt
   * (200, 400, 800, …). A `Retry-After` response header overrides this.
   * Default: 200.
   */
  retryBackoffMs?: number;
  /**
   * HTTP methods eligible for retry. Default: ["GET"] — non-idempotent
   * methods are not retried automatically since the server may have already
   * applied the change.
   */
  retryMethods?: string[];
  /**
   * Cache used for list()/get() reads. Defaults to a fresh, unshared
   * MemoryCache per client instance — NOT the app-wide singleton — so
   * multiple FrappeClient instances (e.g. one per test) never leak cached
   * data into each other. Pass `getCache()` explicitly to share the
   * app-wide cache (see getFrappeClient()).
   */
  cache?: Cache;
}

/** Options d'un appel de méthode (`callMethod` / `callMethodRaw`). */
export interface FrappeCallOptions {
  /**
   * Annule l'appel dès que le signal se déclenche : la requête HTTP en cours
   * est interrompue et aucune reprise n'est tentée (`FrappeAPIError` 499).
   */
  signal?: AbortSignal;
  /**
   * `false` : une seule tentative, sans reprise, quelle que soit la politique
   * du client. Par défaut (`true`), la politique du client s'applique.
   */
  retry?: boolean;
}

/** Statut de `FrappeAPIError` quand l'appelant abandonne via son `signal`. */
const CALLER_ABORT_STATUS = 499;

/** Propage l'annulation de `from` vers `to` ; renvoie la fonction de détachement. */
function relayAbort(
  from: AbortSignal | undefined,
  to: AbortController,
): () => void {
  if (!from) return () => {};
  if (from.aborted) {
    to.abort();
    return () => {};
  }
  const onAbort = () => to.abort();
  from.addEventListener("abort", onAbort, { once: true });
  return () => from.removeEventListener("abort", onAbort);
}

/** Attente interrompue par le signal : la boucle de reprise teste ensuite `aborted`. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

const DEFAULT_RETRY_STATUSES = [408, 429, 502, 503, 504];
const DEFAULT_RETRY_METHODS = ["GET"];
const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 64 * 1024;

class ResponseBodyLimitError extends Error {
  constructor(label: string, size: number, limit: number) {
    super(
      `[FrappeClient] ${label} size ${size} bytes exceeds the ${limit}-byte limit`,
    );
    this.name = "ResponseBodyLimitError";
  }
}

async function readResponseBytes(
  response: Response,
  maxBytes: number,
  label: string,
): Promise<Uint8Array> {
  const declaredLength = response.headers.get("content-length")?.trim();
  if (declaredLength && /^\d+$/.test(declaredLength)) {
    const size = Number(declaredLength);
    if (size > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // The size rejection is authoritative even if cancelling the body fails.
      }
      throw new ResponseBodyLimitError(label, size, maxBytes);
    }
  }

  if (!response.body) return new Uint8Array();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // The size rejection is authoritative even if cancelling fails.
        }
        throw new ResponseBodyLimitError(label, total, maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function isUnsafeControl(character: string): boolean {
  const codePoint = character.codePointAt(0) ?? 0;
  return codePoint <= 0x1f ||
    (codePoint >= 0x7f && codePoint <= 0x9f) ||
    (codePoint >= 0x202a && codePoint <= 0x202e) ||
    (codePoint >= 0x2066 && codePoint <= 0x2069);
}

function validateLocalFileUrl(fileUrl: unknown, isPrivate: boolean): string {
  if (typeof fileUrl !== "string" || fileUrl.length === 0) {
    throw new Error("[FrappeClient] File.file_url must be a non-empty string");
  }
  if (fileUrl !== fileUrl.trim()) {
    throw new Error(
      "[FrappeClient] File.file_url must not contain whitespace padding",
    );
  }

  const expectedPrefix = isPrivate ? "/private/files/" : "/files/";
  let decoded = fileUrl;
  for (let depth = 0; depth < 5; depth++) {
    if (
      Array.from(decoded).some(isUnsafeControl) || decoded.includes("\\") ||
      decoded.includes("?") || decoded.includes("#")
    ) {
      throw new Error(
        "[FrappeClient] File.file_url must be a local Frappe file path without query, fragment, NUL, or backslash",
      );
    }
    if (!decoded.startsWith(expectedPrefix)) {
      throw new Error(
        `[FrappeClient] File.file_url does not match is_private=${
          isPrivate ? 1 : 0
        }`,
      );
    }
    const fileSegment = decoded.slice(expectedPrefix.length);
    if (
      !fileSegment || fileSegment === "." || fileSegment === ".." ||
      fileSegment.includes("/")
    ) {
      throw new Error(
        "[FrappeClient] File.file_url must contain exactly one safe file segment",
      );
    }

    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      throw new Error(
        "[FrappeClient] File.file_url contains malformed percent encoding",
      );
    }
    if (next === decoded) return fileUrl;
    decoded = next;
  }

  throw new Error(
    "[FrappeClient] File.file_url contains excessive nested percent encoding",
  );
}

function sanitizeDownloadFileName(raw: unknown, fileId: string): string {
  const fallbackId = fileId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) ||
    "file";
  if (typeof raw !== "string") return `erpnext-${fallbackId}`;

  const normalized = Array.from(raw.normalize("NFC"))
    .filter((character) => !isUnsafeControl(character))
    .join("")
    .replace(/[\\/:*?"<>|]/g, "_")
    .trim()
    .replace(/[. ]+$/g, "");
  const bounded = Array.from(normalized).slice(0, 255).join("");
  return !bounded || bounded === "." || bounded === ".."
    ? `erpnext-${fallbackId}`
    : bounded;
}

function normalizeMimeType(raw: string | null): string {
  const candidate = (raw ?? "").split(";", 1)[0].trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i
      .test(candidate) && candidate !== "application/unknown"
    ? candidate
    : "application/octet-stream";
}

/** Byte ceiling shared by upload execution and its interactive preview. */
export function configuredUploadLimit(): number {
  const raw = env("ERPNEXT_MAX_UPLOAD_BYTES");
  const max = raw?.trim() ? Number(raw) : DEFAULT_MAX_UPLOAD_BYTES;
  if (!Number.isSafeInteger(max) || max <= 0) {
    throw new Error("[FrappeClient] maxUploadBytes must be a positive integer");
  }
  return max;
}

/**
 * Room needed to carry one attachment of `maxUploadBytes` decoded bytes: its
 * base64 text plus 1 MiB for the JSON around it.
 */
export function uploadRequestBytes(maxUploadBytes: number): number {
  return 4 * Math.ceil(maxUploadBytes / 3) + 1024 * 1024;
}

export function decodeBase64File(
  contentBase64: string,
  maxBytes: number,
): Uint8Array<ArrayBuffer> {
  if (contentBase64.length === 0) {
    throw new Error("[FrappeClient] File content must not be empty");
  }

  const unpadded = contentBase64.replace(/=+$/, "");
  const padding = contentBase64.slice(unpadded.length);
  if (
    !/^[A-Za-z0-9+/]+$/.test(unpadded) ||
    !/^={0,2}$/.test(padding) ||
    unpadded.length % 4 === 1
  ) {
    throw new Error("[FrappeClient] File content must be valid base64");
  }

  const decodedSize = Math.floor(unpadded.length * 6 / 8);
  if (decodedSize > maxBytes) {
    throw new Error(
      `[FrappeClient] Decoded file size ${decodedSize} bytes exceeds the ${maxBytes}-byte upload limit`,
    );
  }

  const normalized = unpadded + "=".repeat((4 - unpadded.length % 4) % 4);
  let binary: string;
  try {
    binary = atob(normalized);
  } catch {
    throw new Error("[FrappeClient] File content must be valid base64");
  }

  if (binary.length === 0) {
    throw new Error("[FrappeClient] File content must not be empty");
  }

  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/**
 * Error thrown when a Frappe REST API request fails.
 *
 * Carries the HTTP status code and the raw response body for programmatic
 * error handling (e.g. retries on 429, user-facing messages from `exc_type`).
 *
 * @example
 * ```ts
 * try {
 *   await client.get("Sales Order", "SO-00001");
 * } catch (e) {
 *   if (e instanceof FrappeAPIError && e.status === 404) {
 *     console.log("Document not found");
 *   }
 * }
 * ```
 */
/**
 * Origin + site path of a Frappe base URL, without credentials, query,
 * fragment, or a trailing slash. Used as the Buy `sourceInstance` preimage.
 */
export function normalizeFrappeSiteUrl(baseUrl: string): string {
  if (typeof baseUrl !== "string" || baseUrl.trim() === "") {
    throw new Error(
      "[FrappeClient] baseUrl is required to derive site identity",
    );
  }
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("[FrappeClient] baseUrl must be an absolute URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("[FrappeClient] baseUrl must be http or https");
  }
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${path}`;
}

const dispatchScopes = new AsyncLocalStorage<{ mutations: number }>();

/**
 * Run `fn` and report whether any request that may change ERPNext left on its
 * behalf: every request but a plain REST GET or HEAD. Server methods count
 * whatever their HTTP verb, since a whitelisted method may commit or send
 * mail on a GET. The count follows the call's own async context, so requests
 * of other invocations never advance it, and a preflight read never counts.
 */
export async function trackMutationDispatch<T>(
  fn: () => Promise<T>,
): Promise<
  { ok: true; value: T; dispatched: boolean } | {
    ok: false;
    error: unknown;
    dispatched: boolean;
  }
> {
  const scope = { mutations: 0 };
  try {
    const value = await dispatchScopes.run(scope, fn);
    return { ok: true, value, dispatched: scope.mutations > 0 };
  } catch (error) {
    return { ok: false, error, dispatched: scope.mutations > 0 };
  }
}

export class FrappeAPIError extends Error {
  /**
   * @param message - Human-readable error description
   * @param status - HTTP status code (0 for network errors, 408 for timeouts,
   *                 499 when the caller aborted through its `signal`)
   * @param body - Raw response body (parsed JSON object or plain text string)
   * @param retryAfterMs - When the server sent a `Retry-After` header on a
   *                      retryable status (typically 429), the parsed delay
   *                      in ms. Used by the retry loop; absent otherwise.
   */
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: unknown,
    public readonly retryAfterMs?: number,
  ) {
    super(`[FrappeClient] ${message} (HTTP ${status})`);
    this.name = "FrappeAPIError";
  }
}

function callerAbortError(method: string, path: string): FrappeAPIError {
  return new FrappeAPIError(
    `Request aborted by caller: ${method} ${path}`,
    CALLER_ABORT_STATUS,
    null,
  );
}

/**
 * Parse a `Retry-After` header value. The HTTP spec accepts either a number of
 * seconds (`"120"`) or an HTTP-date (`"Wed, 21 Oct 2026 07:28:00 GMT"`).
 * Returns the delay in ms, or `undefined` if the value can't be parsed.
 */
function parseRetryAfter(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const date = Date.parse(trimmed);
  if (Number.isFinite(date)) {
    return Math.max(0, date - Date.now());
  }
  return undefined;
}

/**
 * Extract human-readable messages from Frappe's `_server_messages` field.
 * Frappe returns a JSON-encoded array of JSON-encoded strings, each containing a `message` field.
 * Returns a concatenated string of all messages, or undefined if parsing fails.
 */
function extractServerMessages(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  try {
    const outer = JSON.parse(raw);
    if (!Array.isArray(outer)) return undefined;
    const msgs: string[] = [];
    for (const item of outer) {
      try {
        const inner = JSON.parse(item);
        if (typeof inner === "object" && inner?.message) {
          msgs.push(inner.message);
        } else if (typeof inner === "string") {
          msgs.push(inner);
        }
      } catch {
        if (typeof item === "string") msgs.push(item);
      }
    }
    return msgs.length > 0 ? msgs.join("; ") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Frappe REST API client.
 * Follows no-silent-fallbacks policy — throws FrappeAPIError on any HTTP error.
 */
export class FrappeClient {
  private baseUrl: string;
  private authHeader: string;
  private timeoutMs: number;
  private maxUploadBytes: number;
  private maxDownloadBytes: number;
  private retries: number;
  private retryStatuses: number[];
  private retryBackoffMs: number;
  private retryMethods: string[];
  private cache: Cache;

  constructor(config: FrappeClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, "");
    this.authHeader = `token ${config.apiKey}:${config.apiSecret}`;
    this.timeoutMs = config.timeoutMs ?? 30_000;
    this.maxUploadBytes = config.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
    if (!Number.isInteger(this.maxUploadBytes) || this.maxUploadBytes <= 0) {
      throw new Error(
        "[FrappeClient] maxUploadBytes must be a positive integer",
      );
    }
    this.maxDownloadBytes = config.maxDownloadBytes ??
      DEFAULT_MAX_DOWNLOAD_BYTES;
    if (
      !Number.isInteger(this.maxDownloadBytes) || this.maxDownloadBytes <= 0
    ) {
      throw new Error(
        "[FrappeClient] maxDownloadBytes must be a positive integer",
      );
    }
    this.retries = config.retries ?? 3;
    this.retryStatuses = config.retryStatuses ?? DEFAULT_RETRY_STATUSES;
    this.retryBackoffMs = config.retryBackoffMs ?? 200;
    this.retryMethods = config.retryMethods ?? DEFAULT_RETRY_METHODS;
    this.cache = config.cache ?? new MemoryCache();
  }

  /**
   * Normalized site URL of this configured client: origin + site path, with
   * credentials, query, and fragment stripped, and without a trailing slash.
   *
   * This is the preimage of the Buy capture `sourceInstance.siteId` SHA-256.
   * It is not an ERP database UUID and must not be copied onto the wire when
   * the opaque site identifier is sufficient.
   */
  normalizedSiteUrl(): string {
    return normalizeFrappeSiteUrl(this.baseUrl);
  }

  // ── Private HTTP helpers ────────────────────────────────────────────────────

  private buildHeaders(includeJsonContentType = true): HeadersInit {
    const headers: Record<string, string> = {
      "Authorization": this.authHeader,
      "Accept": "application/json",
    };
    if (includeJsonContentType) {
      headers["Content-Type"] = "application/json";
    }
    return headers;
  }

  /**
   * Decide whether an error is worth retrying.
   * Network errors (status 0) and timeouts (status 408) are always retryable;
   * other statuses are checked against `retryStatuses`.
   */
  private isRetryable(err: unknown, method: string): boolean {
    if (!this.retryMethods.includes(method)) return false;
    if (!(err instanceof FrappeAPIError)) return false;
    if (err.status === 0) return true;
    return this.retryStatuses.includes(err.status);
  }

  /** Compute the backoff delay for a given attempt (0-indexed). */
  private computeBackoff(attempt: number, err: unknown): number {
    if (
      err instanceof FrappeAPIError && err.retryAfterMs !== undefined
    ) {
      return err.retryAfterMs;
    }
    return this.retryBackoffMs * 2 ** attempt;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    multipart = false,
    options: FrappeCallOptions = {},
    mayMutate = method !== "GET" && method !== "HEAD",
  ): Promise<T> {
    const { signal } = options;
    const retries = options.retry === false ? 0 : this.retries;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal?.aborted) throw callerAbortError(method, path);
      try {
        return await this.requestOnce<T>(
          method,
          path,
          body,
          multipart,
          signal,
          mayMutate,
        );
      } catch (err) {
        lastError = err;
        if (
          attempt === retries || signal?.aborted ||
          !this.isRetryable(err, method)
        ) {
          throw err;
        }
        const delay = this.computeBackoff(attempt, err);
        if (delay > 0) await sleep(delay, signal);
      }
    }
    // Defensive: the loop above either returns or throws.
    throw lastError;
  }

  private async requestOnce<T>(
    method: string,
    path: string,
    body?: unknown,
    multipart = false,
    signal?: AbortSignal,
    mayMutate = method !== "GET" && method !== "HEAD",
  ): Promise<T> {
    // Une seule échéance couvre les en-têtes et le corps ; le signal de
    // l'appelant reste lui aussi relié jusqu'à la fin du traitement.
    const controller = new AbortController();
    const detach = relayAbort(signal, controller);
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.sendOnce<T>(
        method,
        path,
        body,
        multipart,
        controller,
        signal,
        mayMutate,
      );
    } finally {
      clearTimeout(timer);
      detach();
    }
  }

  private async sendOnce<T>(
    method: string,
    path: string,
    body: unknown,
    multipart: boolean,
    controller: AbortController,
    callerSignal?: AbortSignal,
    mayMutate = false,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;

    let response: Response;
    if (mayMutate) {
      const scope = dispatchScopes.getStore();
      if (scope) scope.mutations++;
    }
    try {
      response = await fetch(url, {
        method,
        headers: this.buildHeaders(!multipart),
        body: body === undefined
          ? undefined
          : multipart
          ? body as BodyInit
          : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        if (callerSignal?.aborted) throw callerAbortError(method, path);
        throw new FrappeAPIError(
          `Request timed out after ${this.timeoutMs}ms: ${method} ${path}`,
          408,
          null,
        );
      }
      throw new FrappeAPIError(
        `Network error on ${method} ${path}: ${(err as Error).message}`,
        0,
        null,
      );
    }
    // Read the body once as text, then attempt JSON parsing only if appropriate.
    // Reading via response.text() first lets us recover gracefully when the
    // server lies about content-type (e.g. HTML error pages with JSON CT).
    let rawText: string;
    try {
      rawText = await response.text();
    } catch (err) {
      if (callerSignal?.aborted) throw callerAbortError(method, path);
      if (err instanceof Error && err.name === "AbortError") {
        throw new FrappeAPIError(
          `Request timed out after ${this.timeoutMs}ms: ${method} ${path}`,
          408,
          null,
        );
      }
      throw err;
    }
    const contentType = response.headers.get("content-type") ?? "";
    let responseBody: unknown = rawText;
    if (contentType.includes("application/json") && rawText.length > 0) {
      try {
        responseBody = JSON.parse(rawText);
      } catch {
        // Server sent invalid JSON despite the content-type — keep the raw
        // text so the FrappeAPIError carries something useful instead of
        // crashing the whole request.
        responseBody = rawText;
      }
    }

    if (!response.ok) {
      let msg = response.statusText;
      if (typeof responseBody === "object" && responseBody !== null) {
        const rb = responseBody as Record<string, unknown>;
        const excType = rb.exc_type as string | undefined;
        const baseMsg = (rb.message as string) ?? excType ??
          response.statusText;

        // Parse _server_messages — Frappe returns a JSON-encoded array of JSON-encoded strings
        // e.g. "[\"{ \\\"message\\\": \\\"Row #1: Warehouse is required\\\" }\"]"
        const serverDetails = extractServerMessages(rb._server_messages);
        msg = serverDetails ? `${baseMsg}: ${serverDetails}` : baseMsg;
      } else if (typeof responseBody === "string" && responseBody.length > 0) {
        // Truncate raw HTML / text bodies so error messages stay readable.
        msg = responseBody.slice(0, 200);
      }
      const retryAfterMs = parseRetryAfter(
        response.headers.get("retry-after"),
      );
      throw new FrappeAPIError(
        `${method} ${path} failed: ${msg}`,
        response.status,
        responseBody,
        retryAfterMs,
      );
    }

    return responseBody as T;
  }

  private buildSameOriginUrl(path: string): string {
    if (!path.startsWith("/")) {
      throw new Error("[FrappeClient] Download path must be root-relative");
    }
    let base: URL;
    let target: URL;
    try {
      base = new URL(this.baseUrl);
      target = new URL(`${this.baseUrl}${path}`);
    } catch {
      throw new Error("[FrappeClient] baseUrl must be a valid absolute URL");
    }
    if (target.origin !== base.origin) {
      throw new Error("[FrappeClient] Refusing a cross-origin download");
    }
    return target.href;
  }

  private async requestBinary(
    path: string,
  ): Promise<{ bytes: Uint8Array; mimeType: string }> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        return await this.requestBinaryOnce(path);
      } catch (err) {
        lastError = err;
        if (attempt === this.retries || !this.isRetryable(err, "GET")) {
          throw err;
        }
        const delay = this.computeBackoff(attempt, err);
        if (delay > 0) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }
    throw lastError;
  }

  private async requestBinaryOnce(
    path: string,
  ): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const url = this.buildSameOriginUrl(path);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        headers: {
          "Authorization": this.authHeader,
          "Accept": "*/*",
          "Cache-Control": "no-store",
        },
        cache: "no-store",
        redirect: "manual",
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof Error && err.name === "AbortError") {
        throw new FrappeAPIError(
          `Request timed out after ${this.timeoutMs}ms: GET ${path}`,
          408,
          null,
        );
      }
      throw new FrappeAPIError(
        `Network error on GET ${path}: ${(err as Error).message}`,
        0,
        null,
      );
    }

    try {
      if (
        response.redirected || response.type === "opaqueredirect" ||
        (response.status >= 300 && response.status < 400)
      ) {
        try {
          await response.body?.cancel();
        } catch {
          // The redirect rejection is authoritative even if cancellation fails.
        }
        throw new FrappeAPIError(
          `GET ${path} refused an HTTP redirect`,
          response.status,
          null,
        );
      }

      if (!response.ok) {
        let rawText: string;
        try {
          const errorBytes = await readResponseBytes(
            response,
            MAX_ERROR_BODY_BYTES,
            "Error response body",
          );
          rawText = new TextDecoder().decode(errorBytes);
        } catch (err) {
          if (!(err instanceof ResponseBodyLimitError)) throw err;
          rawText = err.message;
        }

        const contentType = response.headers.get("content-type") ?? "";
        let responseBody: unknown = rawText;
        if (contentType.includes("application/json") && rawText.length > 0) {
          try {
            responseBody = JSON.parse(rawText);
          } catch {
            responseBody = rawText;
          }
        }

        let message = response.statusText;
        if (typeof responseBody === "object" && responseBody !== null) {
          const body = responseBody as Record<string, unknown>;
          const baseMessage = (body.message as string) ??
            (body.exc_type as string) ?? response.statusText;
          const serverDetails = extractServerMessages(body._server_messages);
          message = serverDetails
            ? `${baseMessage}: ${serverDetails}`
            : baseMessage;
        } else if (
          typeof responseBody === "string" && responseBody.length > 0
        ) {
          message = responseBody.slice(0, 200);
        }

        throw new FrappeAPIError(
          `GET ${path} failed: ${message}`,
          response.status,
          responseBody,
          parseRetryAfter(response.headers.get("retry-after")),
        );
      }

      const bytes = await readResponseBytes(
        response,
        this.maxDownloadBytes,
        "Downloaded file",
      );
      return {
        bytes,
        mimeType: normalizeMimeType(response.headers.get("content-type")),
      };
    } catch (err) {
      if (
        err instanceof FrappeAPIError ||
        err instanceof ResponseBodyLimitError
      ) {
        throw err;
      }
      if (err instanceof Error && err.name === "AbortError") {
        throw new FrappeAPIError(
          `Request timed out after ${this.timeoutMs}ms: GET ${path}`,
          408,
          null,
        );
      }
      throw new FrappeAPIError(
        `Network error while reading GET ${path}: ${(err as Error).message}`,
        0,
        null,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  // ── Resource CRUD ───────────────────────────────────────────────────────────

  /**
   * List documents of a DocType.
   * Frappe list API: GET /api/resource/{doctype}?fields=...&filters=...
   *
   * Pass `{ skipCache: true }` to force a fresh read — e.g. for aggregate/KPI
   * tools that read across doctypes other than the one a preceding mutation
   * invalidated (see `invalidate()` below for why that gap exists). The fresh
   * result still refreshes the cache for subsequent normal reads.
   */
  async list<T extends FrappeDoc = FrappeDoc>(
    doctype: string,
    options: FrappeListOptions = {},
    opts: { skipCache?: boolean } = {},
  ): Promise<T[]> {
    const cacheKey = `list:${doctype}:${stableStringify(options)}`;
    if (!opts.skipCache) {
      const cached = this.cache.get<T[]>(cacheKey);
      if (cached !== undefined) return cached;
    }

    const params = new URLSearchParams();

    if (options.fields && options.fields.length > 0) {
      params.set("fields", JSON.stringify(options.fields));
    }
    // Frappe's parent selects permission context, not the child rows' parenttype.
    const filters = options.parent
      ? [...(options.filters ?? []), ["parenttype", "=", options.parent]]
      : options.filters;
    if (options.parent) {
      params.set("parent", options.parent);
    }
    if (filters && filters.length > 0) {
      params.set("filters", JSON.stringify(filters));
    }
    if (options.order_by) {
      params.set("order_by", options.order_by);
    }
    if (options.group_by) {
      params.set("group_by", options.group_by);
    }
    if (options.limit !== undefined) {
      params.set("limit", String(options.limit));
    }
    if (options.limit_start !== undefined) {
      params.set("limit_start", String(options.limit_start));
    }
    params.set("as_dict", "1");

    const query = params.toString() ? `?${params.toString()}` : "";
    const res = await this.request<FrappeListResponse<T>>(
      "GET",
      `/api/resource/${encodeURIComponent(doctype)}${query}`,
    );
    const docs = res.data ?? [];
    this.cache.set(cacheKey, docs, getCacheTtlMs());
    return docs;
  }

  /**
   * Get a single document by name.
   * GET /api/resource/{doctype}/{name}
   *
   * Pass `{ skipCache: true }` to force a fresh read — required before any
   * operation relying on the doc's `modified` timestamp for optimistic
   * locking (see erpnext_doc_submit/erpnext_doc_cancel in operations.ts).
   * The fresh result still refreshes the cache for subsequent normal reads.
   */
  async get<T extends FrappeDoc = FrappeDoc>(
    doctype: string,
    name: string,
    opts: { skipCache?: boolean } = {},
  ): Promise<T> {
    const cacheKey = `get:${doctype}:${name}`;
    if (!opts.skipCache) {
      const cached = this.cache.get<T>(cacheKey);
      if (cached !== undefined) return cached;
    }

    const res = await this.request<FrappeDocResponse<T>>(
      "GET",
      `/api/resource/${encodeURIComponent(doctype)}/${
        encodeURIComponent(name)
      }`,
    );
    this.cache.set(cacheKey, res.data, getCacheTtlMs());
    return res.data;
  }

  /**
   * Clear cached entries for a doctype (list results, resolveLink's
   * negative-match cache) and, if `name` is given, the cached single-document
   * read too. Called automatically after create/update/delete; call explicitly
   * after any mutation that bypasses those methods (e.g.
   * frappe.client.submit/cancel via callMethod).
   *
   * Known limitation: this only clears the mutated doctype. Frappe mutations
   * commonly cascade — submitting a Sales Order also writes Bin/GL
   * Entry/Sales Invoice rows — and those doctypes' cached `list()` results
   * aren't invalidated here. Aggregate/KPI tools that read across doctypes
   * can therefore serve up-to-TTL-stale numbers right after a mutation; pass
   * `{ skipCache: true }` to `list()` in those tools if that staleness isn't
   * acceptable for a given call site.
   */
  invalidate(doctype: string, name?: string): void {
    this.cache.deleteByPrefix(`list:${doctype}:`);
    this.cache.deleteByPrefix(`resolve:miss:${doctype}:`);
    if (name) this.cache.delete(`get:${doctype}:${name}`);
  }

  /**
   * Create a new document.
   * POST /api/resource/{doctype}
   */
  async create<T extends FrappeDoc = FrappeDoc>(
    doctype: string,
    data: Partial<T>,
  ): Promise<T> {
    const res = await this.request<FrappeDocResponse<T>>(
      "POST",
      `/api/resource/${encodeURIComponent(doctype)}`,
      { data: { ...data, doctype } },
    );
    this.invalidate(doctype, res.data.name as string | undefined);
    return res.data;
  }

  /**
   * Update an existing document (partial update).
   * PUT /api/resource/{doctype}/{name}
   */
  async update<T extends FrappeDoc = FrappeDoc>(
    doctype: string,
    name: string,
    data: Partial<T>,
  ): Promise<T> {
    const res = await this.request<FrappeDocResponse<T>>(
      "PUT",
      `/api/resource/${encodeURIComponent(doctype)}/${
        encodeURIComponent(name)
      }`,
      { data },
    );
    this.invalidate(doctype, name);
    return res.data;
  }

  /**
   * Delete a document.
   * DELETE /api/resource/{doctype}/{name}
   */
  async delete(doctype: string, name: string): Promise<void> {
    await this.request<unknown>(
      "DELETE",
      `/api/resource/${encodeURIComponent(doctype)}/${
        encodeURIComponent(name)
      }`,
    );
    this.invalidate(doctype, name);
  }

  /**
   * Download one File row through Frappe's authenticated download handler.
   *
   * The caller supplies the expected attachment owner as a confused-deputy
   * guard. The File row is fetched fresh, its local path is validated, and the
   * response stream is stopped as soon as it exceeds `maxDownloadBytes`.
   */
  async downloadFile(
    input: FrappeFileDownloadInput,
  ): Promise<FrappeFileDownload> {
    const fileId = input.fileId.trim();
    const attachedToDoctype = input.attachedToDoctype.trim();
    const attachedToName = input.attachedToName.trim();
    if (!fileId) {
      throw new Error("[FrappeClient] fileId must not be empty");
    }
    if (!attachedToDoctype) {
      throw new Error("[FrappeClient] attachedToDoctype must not be empty");
    }
    if (!attachedToName) {
      throw new Error("[FrappeClient] attachedToName must not be empty");
    }

    // Deliberately bypass get() so neither stale metadata nor a cached File row
    // can authorize a download after its attachment or privacy changed.
    const metadata = await this.request<FrappeDocResponse<FrappeFile>>(
      "GET",
      `/api/resource/File/${encodeURIComponent(fileId)}`,
    );
    const file = metadata.data;
    if (file.name !== fileId) {
      throw new Error("[FrappeClient] File response identity mismatch");
    }
    if (
      file.attached_to_doctype !== attachedToDoctype ||
      file.attached_to_name !== attachedToName
    ) {
      throw new Error(
        "[FrappeClient] File is not attached to the requested document",
      );
    }
    if (file.is_private !== 0 && file.is_private !== 1) {
      throw new Error("[FrappeClient] File.is_private must be 0 or 1");
    }

    const fileUrl = validateLocalFileUrl(
      file.file_url,
      file.is_private === 1,
    );
    const fileSize = (file as Record<string, unknown>).file_size;
    if (fileSize !== undefined && fileSize !== null) {
      if (
        typeof fileSize !== "number" || !Number.isInteger(fileSize) ||
        fileSize < 0
      ) {
        throw new Error(
          "[FrappeClient] File.file_size must be a non-negative integer",
        );
      }
      if (fileSize > this.maxDownloadBytes) {
        throw new ResponseBodyLimitError(
          "File metadata",
          fileSize,
          this.maxDownloadBytes,
        );
      }
    }

    const params = new URLSearchParams({ file_url: fileUrl });
    const download = await this.requestBinary(
      `/api/method/frappe.handler.download_file?${params.toString()}`,
    );
    return {
      fileId,
      fileName: sanitizeDownloadFileName(file.file_name, fileId),
      mimeType: download.mimeType,
      bytes: download.bytes,
      isPrivate: file.is_private === 1,
    };
  }

  /**
   * Upload file bytes and attach the native File document to another document.
   * POST /api/method/upload_file
   */
  async uploadFile(input: FrappeFileUploadInput): Promise<FrappeFile> {
    const fileName = input.fileName.trim();
    const attachedToDoctype = input.attachedToDoctype.trim();
    const attachedToName = input.attachedToName.trim();
    const attachedToField = input.attachedToField?.trim();
    if (!fileName || /[\\/\0]/.test(fileName)) {
      throw new Error(
        "[FrappeClient] fileName must be a filename without path separators",
      );
    }
    if (!attachedToDoctype) {
      throw new Error("[FrappeClient] attachedToDoctype must not be empty");
    }
    if (!attachedToName) {
      throw new Error("[FrappeClient] attachedToName must not be empty");
    }

    const bytes = decodeBase64File(
      input.contentBase64,
      this.maxUploadBytes,
    );
    const fileBuffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(fileBuffer).set(bytes);
    const form = new FormData();
    form.append("file", new Blob([fileBuffer]), fileName);
    form.append("doctype", attachedToDoctype);
    form.append("docname", attachedToName);
    if (attachedToField) {
      form.append("fieldname", attachedToField);
    }
    form.append("is_private", input.isPrivate === false ? "0" : "1");

    const res = await this.request<FrappeMethodResponse<FrappeFile>>(
      "POST",
      "/api/method/upload_file",
      form,
      true,
    );
    const file = res.message;
    this.invalidate("File", file.name);
    this.invalidate(attachedToDoctype, attachedToName);

    // Frappe records fieldname on File but does not populate the target Attach
    // field itself, so mirror the Desk uploader's second mutation here.
    if (attachedToField) {
      await this.update(attachedToDoctype, attachedToName, {
        [attachedToField]: file.file_url,
      });
    }

    return file;
  }

  /**
   * Call a whitelisted Frappe method.
   * POST /api/method/{method}, or GET for methods declared
   * `@frappe.whitelist(methods=["GET"])` — Frappe reads GET arguments from
   * the query string into `frappe.form_dict`, JSON-encoding non-string values
   * the same way the list/resource GET endpoints already do in this client.
   */
  async callMethod<T = unknown>(
    method: string,
    args: Record<string, unknown> = {},
    httpMethod: "GET" | "POST" = "POST",
    options: FrappeCallOptions = {},
  ): Promise<T> {
    const res = await this.callMethodRaw<FrappeMethodResponse<T>>(
      method,
      args,
      httpMethod,
      options,
    );
    return res.message;
  }

  /**
   * Same call as `callMethod`, but returns the whole response body instead of
   * its `message`. Needed for methods that fill `frappe.response` rather than
   * returning a value, such as `frappe.desk.form.load.getdoctype` (`docs` at
   * the top level, no `message`).
   *
   * `options` borne un appel facultatif : `{ retry: false }` coupe les reprises
   * et `signal` annule la requête en cours.
   */
  async callMethodRaw<T = unknown>(
    method: string,
    args: Record<string, unknown> = {},
    httpMethod: "GET" | "POST" = "POST",
    options: FrappeCallOptions = {},
  ): Promise<T> {
    if (httpMethod === "GET") {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(args)) {
        if (value === undefined) continue;
        params.set(
          key,
          typeof value === "string" ? value : JSON.stringify(value),
        );
      }
      const query = params.toString() ? `?${params.toString()}` : "";
      return await this.request<T>(
        "GET",
        `/api/method/${method}${query}`,
        undefined,
        false,
        options,
        true,
      );
    }

    return await this.request<T>(
      "POST",
      `/api/method/${method}`,
      args,
      false,
      options,
    );
  }
}

// ── Singleton ──────────────────────────────────────────────────────────────

let _client: FrappeClient | null = null;

/**
 * Get (or lazily create) the singleton FrappeClient.
 * Reads config from environment variables.
 *
 * Follows no-silent-fallbacks: throws if ERPNEXT_URL / ERPNEXT_API_KEY / ERPNEXT_API_SECRET
 * are not set.
 */
export function getFrappeClient(): FrappeClient {
  if (_client) return _client;

  const url = env("ERPNEXT_URL");
  const apiKey = env("ERPNEXT_API_KEY");
  const apiSecret = env("ERPNEXT_API_SECRET");
  const maxDownloadBytesRaw = env("ERPNEXT_MAX_DOWNLOAD_BYTES");

  if (!url) {
    throw new Error(
      "[lib/erpnext] ERPNEXT_URL is required. " +
        "Set it to your ERPNext instance URL, e.g. http://localhost:8000",
    );
  }
  if (!apiKey || !apiSecret) {
    throw new Error(
      "[lib/erpnext] ERPNEXT_API_KEY and ERPNEXT_API_SECRET are required. " +
        "Generate them in ERPNext: User Settings → API Access.",
    );
  }

  _client = new FrappeClient({
    baseUrl: url,
    apiKey,
    apiSecret,
    cache: getCache(),
    maxUploadBytes: configuredUploadLimit(),
    maxDownloadBytes: maxDownloadBytesRaw?.trim()
      ? Number(maxDownloadBytesRaw)
      : undefined,
  });
  return _client;
}

/** Override the singleton (useful for tests or dependency injection) */
export function setFrappeClient(client: FrappeClient | null): void {
  _client = client;
}

const ALLOW_REQUEST_CREDENTIALS_ENV = "VIDIMUS_ALLOW_REQUEST_CREDENTIALS";
const HEADER_ERPNEXT_URL = "x-vidimus-erpnext-url";
const HEADER_ERPNEXT_API_KEY = "x-vidimus-erpnext-api-key";
const HEADER_ERPNEXT_API_SECRET = "x-vidimus-erpnext-api-secret";

function isPrivateOrBlockedRequestHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "metadata" ||
    h === "metadata.google.internal" ||
    h === "::1" ||
    h === "::" ||
    h.startsWith("fc") ||
    h.startsWith("fd") ||
    h.startsWith("fe80:")
  ) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Defense-in-depth HTTPS + anti-SSRF validator for per-request BYO-Key
 * `X-Vidimus-Erpnext-Url` headers in shared multi-tenant Cloud Run deployments.
 */
export function assertSafeRequestBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new TypeError(
      `[lib/erpnext] X-Vidimus-Erpnext-Url must be a valid HTTPS URL.`,
    );
  }
  if (parsed.protocol !== "https:") {
    throw new TypeError(
      `[lib/erpnext] X-Vidimus-Erpnext-Url must use https://.`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new TypeError(
      `[lib/erpnext] X-Vidimus-Erpnext-Url must not embed credentials.`,
    );
  }
  if (isPrivateOrBlockedRequestHost(parsed.hostname)) {
    throw new TypeError(
      `[lib/erpnext] X-Vidimus-Erpnext-Url host "${parsed.hostname}" is blocked by SSRF policy.`,
    );
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

/**
 * Resolve an ephemeral, isolated {@link FrappeClient} from per-request BYO-Key
 * headers (`X-Vidimus-Erpnext-*`) when `VIDIMUS_ALLOW_REQUEST_CREDENTIALS=true`.
 *
 * Security invariants:
 * - Strictly opt-in: returns `null` unless `VIDIMUS_ALLOW_REQUEST_CREDENTIALS=true`.
 * - Never touches the process-wide singleton `_client` or shared `getCache()`;
 *   each call gets its own unshared `MemoryCache` to guarantee zero cross-tenant
 *   cache leakage.
 */
function isRequestCredentialsAllowed(): boolean {
  try {
    return env(ALLOW_REQUEST_CREDENTIALS_ENV)?.trim().toLowerCase() === "true";
  } catch {
    // Restricted Deno `--allow-env=...` sandboxes safely treat opt-in request
    // credentials as disabled rather than throwing NotCapable.
    return false;
  }
}

export function resolveFrappeClientForRequest(
  headers?: Headers | null,
): FrappeClient | null {
  if (!isRequestCredentialsAllowed() || !headers) {
    return null;
  }
  const rawUrl = headers.get(HEADER_ERPNEXT_URL)?.trim() ?? "";
  const apiKey = headers.get(HEADER_ERPNEXT_API_KEY)?.trim() ?? "";
  const apiSecret = headers.get(HEADER_ERPNEXT_API_SECRET)?.trim() ?? "";

  if (!rawUrl && !apiKey && !apiSecret) {
    return null;
  }
  if (!rawUrl || !apiKey || !apiSecret) {
    throw new TypeError(
      "[lib/erpnext] Incomplete per-request credentials: X-Vidimus-Erpnext-Url, " +
        "X-Vidimus-Erpnext-Api-Key, and X-Vidimus-Erpnext-Api-Secret are all required.",
    );
  }

  const baseUrl = assertSafeRequestBaseUrl(rawUrl);
  const maxDownloadBytesRaw = env("ERPNEXT_MAX_DOWNLOAD_BYTES");
  return new FrappeClient({
    baseUrl,
    apiKey,
    apiSecret,
    // Omit `cache` so FrappeClient constructs a fresh, unshared per-request MemoryCache.
    maxUploadBytes: configuredUploadLimit(),
    maxDownloadBytes: maxDownloadBytesRaw?.trim()
      ? Number(maxDownloadBytesRaw)
      : undefined,
  });
}
