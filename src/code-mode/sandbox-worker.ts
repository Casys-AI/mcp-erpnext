/**
 * The worker in which an ERP program runs. `sandbox.ts` names this module when
 * it starts a program; the npm build bundles it as a second file beside the
 * server. It owns one QuickJS VM, runs one program and asks the server for
 * each ERP call.
 *
 * @module lib/erpnext/code-mode/sandbox-worker
 */

import { serveSandboxWorker } from "@mcpview/compose/code-mode/sandbox-worker";

serveSandboxWorker();
