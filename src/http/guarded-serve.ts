/**
 * Serve a fetch handler behind the Host/Origin guard, with the guard policy
 * completed by the port the server actually bound.
 *
 * With `--port=0` the port is chosen by the OS, so the `host:port` allowlist
 * built from the requested port would reject every legitimate request. The
 * policy is therefore extended in `onListen` (before the first request is
 * served) and again from the returned address; until then it stays closed.
 *
 * @module lib/erpnext/src/http/guarded-serve
 */

import type { ServeHandle, ServeHandler, ServeOptions } from "../runtime.ts";
import {
  type HttpGuardPolicy,
  withBoundPort,
  withHttpGuard,
} from "./origin-guard.ts";

export type ServeFn = (
  options: ServeOptions,
  handler: ServeHandler,
) => Promise<ServeHandle>;

export async function serveGuarded(
  serve: ServeFn,
  options: ServeOptions,
  handler: ServeHandler,
  policy: HttpGuardPolicy,
): Promise<ServeHandle> {
  let active = policy;
  const handle = await serve(
    {
      ...options,
      onListen: (info) => {
        active = withBoundPort(active, info.port);
        options.onListen?.(info);
      },
    },
    withHttpGuard(handler, () => active),
  );
  active = withBoundPort(active, handle.addr.port);
  return handle;
}
