/**
 * Electron Playwright Fixtures
 *
 * Strategy: Single Electron instance per worker.
 * - App launches once with a fresh DB
 * - `completeSetup()` is called once
 * - All tests share that instance (already logged in, setup done)
 * - Navigation between tests uses hash routing (no reload)
 */

import {
  test as base,
  _electron,
  expect,
  type Browser,
  type Dialog,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";
import { createRequire } from "module";

// ---------------------------------------------------------------------------
// Seed helpers — thin re-exports so test files only need to import fixtures
// ---------------------------------------------------------------------------
export {
  seedClient,
  seedProduct,
  seedExpense,
  seedCustomService,
  seedExchangeRate,
} from "./helpers/seed.js";
import { installWebApiShim } from "./helpers/webApiShim.js";
// Imported from storageKey.ts, NOT useWhatsNew.ts: the hook module also
// imports releaseNotes.generated.json as a plain (non-asserted) ESM JSON
// import, which Node's native loader (this fixture runs under it) rejects —
// see storageKey.ts's own comment.
import { WHATS_NEW_STORAGE_KEY } from "../../src/features/whatsNew/storageKey";
import {
  REVIEW_PROMPT_DONE_VALUE,
  REVIEW_PROMPT_STORAGE_KEY,
} from "../../src/features/reviewPrompt/reviewPromptState";
import type { ReleaseNoteEntry } from "../../src/features/whatsNew/types";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// The "What's new" modal (MainLayout.tsx, mounted once for the whole
// authenticated shell on both desktop and web) auto-opens the first time
// `useWhatsNew`'s localStorage key is older than the newest release here.
// The desktop suite's single shared Electron page currently survives this by
// accident — whichever spec runs first tends to route through `navigateTo`'s
// generic `div.fixed.inset-0` overlay-dismissal before asserting anything —
// which makes the suite's green run order-dependent rather than actually
// immune. Pre-seed the same "already seen" state here for the same reason
// tests/e2e-web/fixtures.ts does, read from the generated JSON (not
// hardcoded) so it keeps working after every future release.
const WHATS_NEW_LATEST_VERSION: string | null = (() => {
  try {
    const raw = fs.readFileSync(
      path.join(
        __dirname,
        "..",
        "..",
        "src",
        "features",
        "whatsNew",
        "releaseNotes.generated.json",
      ),
      "utf8",
    );
    const entries = JSON.parse(raw) as ReleaseNoteEntry[];
    return entries[0]?.version ?? null;
  } catch {
    return null;
  }
})();

/** Seed localStorage on `page` so the "What's new" modal never auto-opens. */
async function seedWhatsNewSeen(page: Page): Promise<void> {
  if (!WHATS_NEW_LATEST_VERSION) return;
  await page
    .evaluate(
      ({ key, version }: { key: string; version: string }) => {
        try {
          localStorage.setItem(key, version);
        } catch {
          // Private mode / blocked storage — worst case the modal auto-opens
          // as it would for a real fresh user; never fail setup over this.
        }
      },
      { key: WHATS_NEW_STORAGE_KEY, version: WHATS_NEW_LATEST_VERSION },
    )
    .catch(() => {});
}

/** LIRA-414 — mark the review card answered so it never covers a button. */
async function seedReviewPromptDone(page: Page): Promise<void> {
  await page
    .evaluate(
      ({ key, value }: { key: string; value: string }) => {
        try {
          localStorage.setItem(key, value);
        } catch {
          // blocked storage — the card may show, as for a real user
        }
      },
      { key: REVIEW_PROMPT_STORAGE_KEY, value: REVIEW_PROMPT_DONE_VALUE },
    )
    .catch(() => {});
}

// Per-worker index so parallel workers never share a DB or user-data-dir.
// Playwright sets TEST_WORKER_INDEX per worker process; the fixture module
// state below is per-worker-process, so reading it once at module load is safe.
const WORKER_INDEX = process.env.TEST_WORKER_INDEX ?? "0";

// Unique run ID prevents a stale Electron process from a previous (crashed/killed)
// test run from holding requestSingleInstanceLock() on the same user-data-dir and
// causing the new run's Electron to call app.quit() before opening any window.
const RUN_ID = process.env.PLAYWRIGHT_TEST_RUN_UID ?? process.pid.toString();

// Test DB location — isolated from the user's real database AND per-worker.
const TEST_DB_DIR = path.join(
  os.tmpdir(),
  `liratek-e2e-test-${WORKER_INDEX}-${RUN_ID}`,
);
const TEST_DB_PATH = path.join(TEST_DB_DIR, "phone_shop.db");
// Isolated user-data-dir so the test instance never collides with a
// running yarn dev session, installed app, or a sibling parallel worker.
// Electron's requestSingleInstanceLock() is per user-data-dir, so each
// worker MUST get its own directory or the second worker's Electron quits
// immediately ("Process failed to launch").
// The RUN_ID suffix ensures a stale process from a prior crashed run cannot
// hold the lock for directories used by the current run.
const TEST_USER_DATA_DIR = path.join(
  os.tmpdir(),
  `liratek-e2e-userdata-${WORKER_INDEX}-${RUN_ID}`,
);

// ---------------------------------------------------------------------------
// Web mode (E2E_MODE=web): the SAME specs run against a browser + the Express
// REST backend instead of Electron + IPC. playwright.web.config.ts sets the
// env vars; nothing changes for the Electron config. In web mode `appPage` is
// a shared logged-in browser page, and helpers/seed.ts seeds over REST.
// ---------------------------------------------------------------------------
export const isWebMode = process.env.E2E_MODE === "web";
const WEB_BASE_URL = process.env.E2E_WEB_BASE_URL ?? "http://localhost:5174";
const WEB_BACKEND_URL =
  process.env.E2E_WEB_BACKEND_URL ?? "http://127.0.0.1:3101";

// One knob for the whole desktop harness: how long NotificationCenter's
// toasts (fixed bottom-right, z-[1000]) stay on screen before auto-dismiss,
// overriding its normal 3s/5s type defaults (see window-globals.d.ts's
// `__e2eNotificationDurationMs`). Default 2ms so toasts stop
// overlaying/intercepting clicks across the suite; override per run to watch
// them while debugging a headed run, e.g.
// `E2E_NOTIFICATION_MS=5000 node scripts/run-e2e.mjs electron --headed`.
const E2E_NOTIFICATION_DURATION_MS = Number(
  process.env.E2E_NOTIFICATION_MS ?? 2,
);

// Shared state across all tests in a worker
let sharedApp: ElectronApplication | null = null;
let sharedBrowser: Browser | null = null; // web mode only
let sharedPage: Page | null = null;
let setupDone = false;

// A "Target page, context or browser has been closed" failure is silent about
// the cause — it looks identical whether the renderer crashed, the main process
// threw an uncaught JS exception, or the OS SIGKILL'd the process. These three
// signals disambiguate it (describeElectronDeath() bundles them for a failure
// message):
//
//   - lastElectronExit — the child `exit` event (code + signal). Async, so it
//     can still be null at the instant the "page closed" error is thrown; the
//     synchronous procState below is authoritative for alive-vs-dead.
//   - procState — sharedApp.process().exitCode / .signalCode read live and
//     SYNCHRONOUSLY at catch time. alive=true ⇒ the process is STILL RUNNING and
//     only the window/target was destroyed (not a process crash). signal set ⇒
//     OS/native kill (check ~/Library/Logs/DiagnosticReports for a matching
//     .ips). exitCode 1, no signal ⇒ a main-process JS exception (a real bug).
//   - recentStderr — the tail of the piped `[electron] …` stderr, where a
//     main-process JS exception prints its stack (a signal kill is silent here).
let lastElectronExit: {
  code: number | null;
  signal: string | null;
  at: string;
} | null = null;

// Ring buffer of the most recent Electron stderr chunks (a JS crash stack lives
// here but is otherwise buried in minutes of interleaved test output).
const electronStderrRing: string[] = [];
const MAX_STDERR_CHUNKS = 80;

// Fixture-level page lifecycle timestamps. A test-local `page.on("crash")`
// flag can race the failure throw (the death is detected ~1ms after the
// trigger, before the crash event dispatches) — these listeners live for the
// whole worker, so describeElectronDeath() reads them race-free.
let pageClosedAt: string | null = null;
let pageCrashedAt: string | null = null;

export function getLastElectronExit(): {
  code: number | null;
  signal: string | null;
  at: string;
} | null {
  return lastElectronExit;
}

// Live, synchronous liveness of the shared Electron main process. Unlike the
// `exit` event this never races the "page closed" rejection.
export function getElectronProcessState(): {
  exists: boolean;
  alive?: boolean;
  exitCode?: number | null;
  signalCode?: NodeJS.Signals | null;
  killed?: boolean;
  pid?: number;
  appObjectDisposed?: boolean;
} {
  if (!sharedApp) return { exists: false };
  try {
    const p = sharedApp.process();
    return {
      exists: true,
      alive: p.exitCode === null && p.signalCode === null,
      exitCode: p.exitCode,
      signalCode: p.signalCode,
      killed: p.killed,
      pid: p.pid,
    };
  } catch {
    // sharedApp.process() throws once Playwright has disposed the
    // ElectronApplication — which it only does when the debugger connection
    // to the app is gone. Mid-test, this is the FINGERPRINT of the flake:
    // the runner↔Electron inspector/CDP websocket dropped while the app,
    // window, and renderer all stayed alive (confirmed 2026-07-11: main.ts
    // render-process-gone/close diagnostics stayed silent at death time).
    return { exists: true, appObjectDisposed: true };
  }
}

// One compact string for a diagnostic failure message: is the process alive,
// how did it exit, when did the page close/crash, and the last ~1.2k chars of
// its output (both streams — render-process-gone diagnostics arrive via pino
// on stdout). Await the returned promise: it settles ~750ms so in-flight
// close/crash/process-gone events land before the snapshot is taken.
export async function describeElectronDeath(): Promise<string> {
  await new Promise((r) => setTimeout(r, 750));
  const state = getElectronProcessState();
  const outputTail = electronStderrRing.join("").slice(-1200);
  return (
    `procState=${JSON.stringify(state)}; ` +
    `lastExit=${JSON.stringify(lastElectronExit)}; ` +
    `pageClosedAt=${pageClosedAt}; pageCrashedAt=${pageCrashedAt}; ` +
    `outputTail=${JSON.stringify(outputTail)}`
  );
}

export const test = base.extend<
  {
    appPage: Page;
    /**
     * Test-scoped OPTION (Playwright's `{ option: true }` fixture pattern —
     * deliberately NOT worker-scoped: a worker-scoped option differing per
     * file would force a worker restart per file, which breaks this suite's
     * single accumulating DB/Electron instance). How long
     * NotificationCenter's auto-dismiss timer runs for THIS test, in ms;
     * `null` restores the app's real type defaults (3s error / 5s
     * everything else). Defaults to the harness-wide
     * `E2E_NOTIFICATION_DURATION_MS` below. A spec that asserts on
     * `[role="alert"]` toast visibility opts out with
     * `test.use({ notificationDurationMs: null })` at file or describe
     * scope — declaring intent, not injecting an evaluate() per spec.
     */
    notificationDurationMs: number | null;
    /**
     * Test-scoped AUTO fixture: applies `notificationDurationMs` to the
     * shared window before every test body — and every retry — runs. See
     * the comment above the context-level `addInitScript` call below for
     * the full split of responsibility between that init script (the
     * harness default surviving a mid-test `reload()`) and this fixture
     * (the per-test/per-file value).
     */
    _notificationDurationApplier: void;
  },
  {
    _appCleanup: void;
  }
>({
  // Worker-scoped auto fixture: guarantees the shared Electron instance is
  // closed when the worker finishes, so cancelled/finished runs never leave a
  // stray electron.exe holding the per-worker user-data-dir lock.
  _appCleanup: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await use();
      if (sharedApp) {
        await sharedApp.close().catch(() => {});
        sharedApp = null;
        sharedPage = null;
        setupDone = false;
      }
      if (sharedBrowser) {
        await sharedBrowser.close().catch(() => {});
        sharedBrowser = null;
        sharedPage = null;
      }

      // Disk-leak fix: every run creates TEST_USER_DATA_DIR
      // (liratek-e2e-userdata-<worker>-<run>) in os.tmpdir() and, until now,
      // NEVER deleted it. Measured 2026-09-07: 101 abandoned dirs, 1.12 GB,
      // ~32 MB/run, growing forever and once silently starved the owner's C:
      // drive (which then broke unrelated Write/Bash/Playwright calls in
      // ways that looked like tool bugs). This fixture is the one place that
      // reliably runs after sharedApp.close() above, on BOTH pass and fail
      // (this auto fixture's teardown always runs once `use()` resolves,
      // Playwright failures included).
      //
      // Best-effort ONLY, by design: on Windows the directory can still be
      // briefly locked by the just-exited Electron process, so a single
      // rmSync attempt can legitimately throw (EBUSY/EPERM). We must never
      // let cleanup fail or hang the suite over this — hence try/catch and
      // fs.rmSync's own bounded maxRetries (NOT an unbounded wait/poll loop).
      //
      // Never glob-delete `liratek-e2e-userdata-*` — TEST_USER_DATA_DIR is
      // this run's own path (worker+run-id scoped); other parallel workers
      // and concurrent runs on the same machine own their own directories
      // and must never be touched from here.
      if (process.env.E2E_KEEP_USERDATA) {
        // eslint-disable-next-line no-console
        console.log(
          `[e2e] E2E_KEEP_USERDATA set — retaining user-data dir at ${TEST_USER_DATA_DIR}`,
        );
      } else {
        try {
          fs.rmSync(TEST_USER_DATA_DIR, {
            recursive: true,
            force: true,
            maxRetries: 3,
          });
        } catch {
          // Best-effort — a stray abandoned dir is a disk-space nuisance,
          // not a test failure. Never throw from here.
        }
      }
    },
    { scope: "worker", auto: true },
  ],
  notificationDurationMs: [E2E_NOTIFICATION_DURATION_MS, { option: true }],
  _notificationDurationApplier: [
    async ({ appPage, notificationDurationMs }, use) => {
      await appPage.evaluate((ms: number | null) => {
        (
          window as unknown as {
            __e2eNotificationDurationMs: number | undefined;
          }
        ).__e2eNotificationDurationMs = ms === null ? undefined : ms;
      }, notificationDurationMs);
      await use();
    },
    { auto: true },
  ],
  appPage: async ({ playwright }, use) => {
    if (isWebMode) {
      if (!sharedPage) {
        sharedBrowser = await playwright.chromium.launch();
        const context = await sharedBrowser.newContext();
        // Point the app's httpClient at this suite's backend before any app
        // code runs (default would be 127.0.0.1:3000).
        await context.addInitScript((url: string) => {
          (
            globalThis as { __LIRATEK_BACKEND_URL?: string }
          ).__LIRATEK_BACKEND_URL = url;
        }, WEB_BACKEND_URL);
        if (WHATS_NEW_LATEST_VERSION) {
          await context.addInitScript(
            ({ key, version }: { key: string; version: string }) => {
              try {
                localStorage.setItem(key, version);
              } catch {
                // Private mode / blocked storage — worst case the modal
                // auto-opens as it would for a real fresh user.
              }
            },
            { key: WHATS_NEW_STORAGE_KEY, version: WHATS_NEW_LATEST_VERSION },
          );
        }
        // LIRA-414 — the "Enjoying LiraTek?" card sits in the bottom corner after
        // a sale or Checkpoint; mark it answered so it never covers a test's buttons.
        await context.addInitScript(
          ({ key, value }: { key: string; value: string }) => {
            try {
              localStorage.setItem(key, value);
            } catch {
              // blocked storage — the card may show, as for a real user
            }
          },
          { key: REVIEW_PROMPT_STORAGE_KEY, value: REVIEW_PROMPT_DONE_VALUE },
        );
        // Phase 3: install the browser-side window.api → REST shim so the
        // IPC-driven desktop specs (page.evaluate(window.api.*)) run over HTTP.
        await installWebApiShim(context);
        // Same context-level notification-duration stamp the Electron branch
        // installs below, so the harness default survives `appPage.reload()`
        // in web mode too (harness-notification-override.spec.ts guards it;
        // without this the web branch only had the per-test evaluate()).
        await context.addInitScript((ms: number) => {
          (
            window as unknown as { __e2eNotificationDurationMs: number }
          ).__e2eNotificationDurationMs = ms;
        }, E2E_NOTIFICATION_DURATION_MS);
        sharedPage = await context.newPage();
        sharedPage.on("dialog", (dialog) => {
          dialog.accept().catch(() => {});
        });
        // Web mode has no setup wizard (it is IPC-gated) — log in directly.
        // The admin password is seeded by tests/e2e-web/global-setup.ts.
        await sharedPage.goto(`${WEB_BASE_URL}/#/login`);
        await sharedPage.fill('input[placeholder="Enter username"]', "admin");
        await sharedPage.fill('input[type="password"]', "admin123");
        await sharedPage.click('button[type="submit"]');
        await sharedPage.waitForURL((u) => !u.hash.includes("/login"), {
          timeout: 15_000,
        });
        // A fresh admin sign-in opens ONE "Checkpoint — all drawers" window
        // (useAutoCheckpointAfterSignIn); close it the way a person would, or
        // its backdrop blocks every later click. An "unsaved changes?"
        // confirm is accepted, scoped to this one click.
        // Same step as tests/e2e-web/fixtures.ts `closeAutoCheckpoint`.
        const autoCheckpoint = sharedPage.getByRole("heading", {
          name: /^Checkpoint — /,
        });
        const opened = await autoCheckpoint
          .waitFor({ state: "visible", timeout: 10_000 })
          .then(() => true)
          .catch(() => false);
        if (opened) {
          const acceptConfirm = (dialog: Dialog) => void dialog.accept();
          sharedPage.on("dialog", acceptConfirm);
          try {
            await sharedPage
              .locator("div.border-b", { has: autoCheckpoint })
              .getByRole("button")
              .click();
            await autoCheckpoint.waitFor({ state: "hidden", timeout: 10_000 });
          } finally {
            sharedPage.off("dialog", acceptConfirm);
          }
        }
      }
      // eslint-disable-next-line react-hooks/rules-of-hooks
      await use(sharedPage);
      return;
    }

    if (!sharedApp) {
      // First test — launch Electron with fresh DB
      fs.mkdirSync(TEST_DB_DIR, { recursive: true });
      if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
      for (const ext of ["-wal", "-shm"]) {
        const f = TEST_DB_PATH + ext;
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }

      const electronAppPath = path.resolve(__dirname, "../../../electron-app");
      // Use require('electron') to get the platform-correct binary path.
      // On Windows, node_modules/.bin/electron is a Unix shell script and
      // cannot be used as an executablePath directly.
      const _require = createRequire(import.meta.url);
      const electronBin = _require("electron") as string;

      // Ensure a clean isolated user-data-dir for this test run
      if (fs.existsSync(TEST_USER_DATA_DIR)) {
        fs.rmSync(TEST_USER_DATA_DIR, { recursive: true, force: true });
      }
      fs.mkdirSync(TEST_USER_DATA_DIR, { recursive: true });

      // Stagger Electron boots across parallel workers (A7): simultaneous
      // boots of multiple Electron instances race on shared macOS resources
      // and can hard-kill a sibling's main process ~5-15s in — the recurring
      // "Target page closed, pageCrashed=false" death that always hit
      // whichever test occupied that wall-clock slot on worker 0. Boots are
      // serialized (~2s apart); test execution stays fully parallel.
      const workerIdx = Number(WORKER_INDEX) || 0;
      if (workerIdx > 0) {
        await new Promise((r) => setTimeout(r, workerIdx * 2000));
      }

      sharedApp = await _electron.launch({
        executablePath: electronBin,
        args: [
          path.join(electronAppPath, "dist/main.js"),
          `--user-data-dir=${TEST_USER_DATA_DIR}`,
        ],
        env: {
          ...process.env,
          NODE_ENV: "test",
          DATABASE_PATH: TEST_DB_PATH,
          ELECTRON_RENDERER_URL: "http://localhost:5173",
        },
        cwd: electronAppPath,
      });

      // Pipe Electron's stdout/stderr to console so startup errors are
      // visible, and keep the tail of BOTH in a ring buffer so a main-process
      // crash stack or a render-process-gone diagnostic (pino → stdout) can be
      // embedded in a failing test's error (see describeElectronDeath()).
      sharedApp.process().stderr?.on("data", (chunk: Buffer) => {
        const s = chunk.toString();
        process.stderr.write(`[electron] ${s}`);
        electronStderrRing.push(s);
        if (electronStderrRing.length > MAX_STDERR_CHUNKS)
          electronStderrRing.shift();
      });
      sharedApp.process().stdout?.on("data", (chunk: Buffer) => {
        const s = chunk.toString();
        process.stdout.write(`[electron] ${s}`);
        electronStderrRing.push(s);
        if (electronStderrRing.length > MAX_STDERR_CHUNKS)
          electronStderrRing.shift();
      });

      // Record HOW the main process dies. A SIGKILL is silent on stderr, so
      // without this a "Target page closed" failure gives no cause. The marker
      // line lands in the per-test captured output; getLastElectronExit() lets
      // a failing assertion embed it in the thrown error too.
      sharedApp.process().on("exit", (code, signal) => {
        lastElectronExit = {
          code,
          signal,
          at: new Date().toISOString(),
        };
        process.stderr.write(`[electron-exit] code=${code} signal=${signal}\n`);
      });

      try {
        sharedPage = await sharedApp.waitForEvent("window", {
          predicate: (p) => !p.url().includes("devtools://"),
          timeout: 30_000,
        });
      } catch (err) {
        // Electron launched but the BrowserWindow never appeared — most likely
        // requestSingleInstanceLock() was grabbed by a stale process and the app
        // called app.quit() before creating a window. Clean up sharedApp so the
        // next retry attempt starts a completely fresh Electron instance.
        await sharedApp.close().catch(() => {});
        sharedApp = null;
        throw err;
      }
      await sharedPage.waitForLoadState("load");
      await sharedPage.waitForSelector(
        'button:has-text("Set Up New Shop"), nav a[href], [data-testid="sidebar"]',
        { timeout: 15_000 },
      );

      // Auto-accept native alert/confirm/prompt dialogs globally. The .catch
      // matters: if a spec's own handler already answered the dialog, this
      // accept() rejects — an unhandled rejection here can destabilize the
      // worker and strand the NEXT dialog on screen unanswered.
      sharedPage.on("dialog", (dialog) => {
        dialog.accept().catch(() => {});
      });

      // Worker-lifetime page lifecycle tracking for describeElectronDeath().
      pageClosedAt = null;
      pageCrashedAt = null;
      sharedPage.on("close", () => {
        pageClosedAt = new Date().toISOString();
      });
      sharedPage.on("crash", () => {
        pageCrashedAt = new Date().toISOString();
      });

      // Harness-wide notification-dismiss CONFIGURATION (owner decision):
      // collapse NotificationCenter's auto-dismiss so toasts (fixed
      // bottom-right, z-[1000], default 3-5s) stop overlaying and
      // intercepting clicks across the whole desktop suite. Owned by the
      // fixture, not injected per spec — two layers split the work:
      //
      // 1. This CONTEXT-level init script stamps the harness default
      //    (E2E_NOTIFICATION_DURATION_MS, 2ms — override per run with
      //    E2E_NOTIFICATION_MS=<ms>, e.g. to watch toasts in a headed run)
      //    onto every document this window EVER loads, including after
      //    `appPage.reload()` (used mid-spec by
      //    lira-123-auto-debt-scenarios.spec.ts,
      //    lira-071-profits-admin-only.spec.ts and
      //    lira-142-exchange-lot-settlement.spec.ts). Init scripts fire
      //    "after the document was created but before any of its scripts
      //    were run" (Playwright 1.58 `BrowserContext.addInitScript`,
      //    available on the Electron window's page the same as any other
      //    Page) — this is what survives a reload; a plain one-time
      //    `evaluate()` cannot, because a bare `window` property does not
      //    survive tearing down and recreating the document.
      //
      // 2. The test-scoped `notificationDurationMs` OPTION and its
      //    `_notificationDurationApplier` auto fixture (both declared above
      //    in this same `test.extend()` call) re-apply the PER-TEST value —
      //    the harness default, or `null` from a spec's own
      //    `test.use({ notificationDurationMs: null })` — before every test
      //    body and every retry. No separate immediate evaluate() is needed
      //    here for the FIRST test either: `_notificationDurationApplier`
      //    depends on `appPage`, so it only runs once this whole `if
      //    (!sharedApp)` block and `completeSetup()` below have both
      //    finished, and it evaluates directly against whatever document is
      //    then current — exactly what a same-block immediate evaluate did
      //    before, just owned by the fixture instead of duplicated here.
      //    (Toasts shown DURING setup/completeSetup, before any test's auto
      //    fixture has run yet, use the real 3s/5s defaults — unchanged from
      //    every run of this suite before this override existed.)
      //
      // Documented edge: a `reload()` inside an OPTED-OUT test (one using
      // `test.use({ notificationDurationMs: null })`) reverts to the
      // harness default until that file's NEXT test, because this
      // context-level init script has no way to see a per-test option value
      // — it can only ever stamp the one harness-wide default. No opt-out
      // test calls `reload()` within its own opted-out scope today (grep
      // `notificationDurationMs: null` across this directory, excluding
      // this file's definition and README.md) — recheck this note if one
      // starts to.
      await sharedPage.context().addInitScript((ms: number) => {
        (
          window as unknown as { __e2eNotificationDurationMs: number }
        ).__e2eNotificationDurationMs = ms;
      }, E2E_NOTIFICATION_DURATION_MS);

      // "What's new" modal pre-seed (see WHATS_NEW_LATEST_VERSION comment
      // above): unlike the notification-duration override, this CANNOT wait
      // for a post-completeSetup auto fixture — MainLayout (and therefore
      // useWhatsNew's auto-open effect) first mounts INSIDE completeSetup(),
      // the instant the setup wizard's "Launch App" step logs the user in.
      // A context-level addInitScript alone would also miss that first
      // mount: it only takes effect on a document (re)created after being
      // registered, and this SPA never reloads between here and that mount.
      // So seed via both: an immediate evaluate() NOW (covers the imminent
      // first mount) plus the addInitScript below (covers a later
      // `appPage.reload()`, same two-layer split as notificationDurationMs).
      if (WHATS_NEW_LATEST_VERSION) {
        await seedWhatsNewSeen(sharedPage);
        await seedReviewPromptDone(sharedPage);
        await sharedPage.context().addInitScript(
          ({ key, version }: { key: string; version: string }) => {
            try {
              localStorage.setItem(key, version);
            } catch {
              // Private mode / blocked storage — worst case the modal
              // auto-opens as it would for a real fresh user.
            }
          },
          { key: WHATS_NEW_STORAGE_KEY, version: WHATS_NEW_LATEST_VERSION },
        );
      }
    }

    if (!setupDone) {
      // Run setup wizard once
      await completeSetup(sharedPage!);
      setupDone = true;
    }

    // eslint-disable-next-line react-hooks/rules-of-hooks
    await use(sharedPage!);
  },
});

export { expect } from "@playwright/test";

/**
 * Navigate to a route via sidebar NavLink or hash change.
 * Avoids page.goto() which causes a full reload and loses the session.
 * Dismisses any open overlay before attempting navigation so modals left
 * open by a previous test cannot block the sidebar click.
 */
export async function navigateTo(page: Page, route: string) {
  const path = route.startsWith("/") ? route : `/${route}`;

  // Hash routing fires no `hashchange` (and therefore no remount) when the
  // target hash already equals the current one. A caller landing back on
  // the exact route the previous step/test left it on then sees whatever
  // stale DOM/state that page instance was already holding — this bit
  // lira-transactions-hidden-types (stale /audit list), LIRA-111 (8 specs
  // needed a manual "/" bounce), and lira-093 (timed out on a client
  // dropdown left over from lira-088's canary). Detect the same-route case
  // and force a genuine remount by bouncing through a different route
  // first. This only does extra work when the route is unchanged — normal
  // (different-route) calls fall straight through to the existing logic
  // below, unaffected.
  const currentHash = await page.evaluate(() => window.location.hash);
  const currentPath = currentHash.replace(/^#/, "") || "/";
  if (currentPath === path) {
    const bouncePath = path === "/" ? "/pos" : "/";
    await page.evaluate((p) => {
      window.location.hash = `#${p}`;
    }, bouncePath);
    // Give the browser/router a moment to actually dispatch and process the
    // bounce's hashchange before we write `path` back below — otherwise the
    // two same-tick hash writes could collapse into one and the router
    // would never see the bounce as a distinct navigation.
    // eslint-disable-next-line no-restricted-syntax
    await page.waitForTimeout(100);
  }

  // Helper: is any fixed overlay currently visible?
  const overlayVisible = () =>
    page
      .locator("div.fixed.inset-0")
      .first()
      .isVisible({ timeout: 300 })
      .catch(() => false);

  // Dismiss any open overlay before trying to navigate
  if (await overlayVisible()) {
    // 1. Escape closes popovers and modals that listen for keydown
    await page.keyboard.press("Escape");
    await page
      .locator("div.fixed.inset-0")
      .first()
      .waitFor({ state: "hidden", timeout: 500 })
      .catch(() => {});

    if (await overlayVisible()) {
      // 2. Click backdrop corner — closes modals with onClick={onClose} on the overlay div
      //    (e.g. HistoryModal for Expenses/Custom Services/Maintenance)
      await page.mouse.click(5, 5);
      await page
        .locator("div.fixed.inset-0")
        .first()
        .waitFor({ state: "hidden", timeout: 500 })
        .catch(() => {});
    }

    if (await overlayVisible()) {
      // 3. POS checkout modal uses onCancel (not onClose) — click its Cancel Order button
      const cancelBtn = page.locator('button[title="Cancel Order"]').first();
      if (await cancelBtn.isVisible({ timeout: 300 }).catch(() => false)) {
        await cancelBtn.click();
        await cancelBtn
          .waitFor({ state: "hidden", timeout: 500 })
          .catch(() => {});
      }
    }

    if (await overlayVisible()) {
      // 4. Final Escape as safety net
      await page.keyboard.press("Escape");
      await page
        .locator("div.fixed.inset-0")
        .first()
        .waitFor({ state: "hidden", timeout: 500 })
        .catch(() => {});
    }
  }

  // Try clicking the sidebar link (short timeout so we don't hang)
  const link = page.locator(`nav a[href="#${path}"]`).first();
  const linkVisible = await link
    .isVisible({ timeout: 2000 })
    .catch(() => false);
  if (linkVisible) {
    try {
      await link.click({ timeout: 5000 });
    } catch {
      // Link blocked (e.g. modal still present) — fall back to hash change
      await page.evaluate((p) => {
        window.location.hash = `#${p}`;
      }, path);
    }
  } else {
    // Fallback: direct hash change (no reload)
    await page.evaluate((p) => {
      window.location.hash = `#${p}`;
    }, path);
  }
  // Route-specific anchor signals that the page has rendered
  const routeAnchors: Record<string, string> = {
    "/pos": 'input[placeholder*="Search"]',
    "/products": 'button:has-text("Add Product")',
    "/omt-whish": 'button:has-text("OMT")',
    "/exchange": "text=Exchange",
    "/debts": "text=Debt",
    "/expenses": "#expense-description",
    "/clients": 'button:has-text("Add Client")',
    // Unselected provider tabs are bare logos (no text) — anchor on the
    // tab row itself (ProviderTabs: role=group "Providers").
    "/recharge": '#telecom-amount, [role="group"][aria-label="Providers"]',
    "/maintenance": "#maintenance-device-name",
    "/loto": "text=Loto",
    // NOTE: keep anchors in sync with the pages — a stale anchor silently
    // costs EVERY navigation to that route the full 10s timeout
    // (#service-amount / "Record Service" were renamed long ago and burned
    // 10s per visit across lira-088/093/094).
    "/custom-services": '#svc-cost, button:has-text("Submit Service")',
    "/customer-sessions": "text=Customer Session",
    "/profits":
      '[data-testid="profits-lock-screen"], [data-testid="profits-no-password-set"], [data-testid="profits-gate-loading"]',
  };
  const anchor = routeAnchors[path];
  if (anchor) {
    await page.waitForSelector(anchor, { timeout: 10_000 }).catch(() => {
      // page loaded but anchor not found — proceed without blocking
    });
  }
}

// ---------------------------------------------------------------------------
// Profits password gate helper
// ---------------------------------------------------------------------------

/**
 * Shared password used by every spec that needs to unlock the profits
 * password gate to read `window.api.profits.*` as a measuring instrument
 * (LIRA-071 introduced the gate; see profits.setPassword/unlock below).
 * Never duplicate this literal in a spec file (CLAUDE.md rule 14) — import
 * this constant instead.
 */
export const E2E_PROFITS_PASSWORD = "Profits1!";

/** Minimal typed view of the profits IPC surface used by this helper. */
type ProfitsGateApi = {
  profits: {
    passwordStatus: () => Promise<{ isSet: boolean }>;
    setPassword: (
      password: string,
    ) => Promise<{ success: boolean; error?: string }>;
    unlock: (password: string) => Promise<{ success: boolean; error?: string }>;
  };
};

/**
 * Ensure the shared Electron instance's profits gate is unlocked for the
 * CURRENT webContents before any spec reads `window.api.profits.*` as an
 * oracle for unrelated behaviour (sale/debt/partner/commission correctness).
 *
 * Why this exists: since the profits password gate (LIRA-071), every
 * `profits:*` IPC channel throws "Profits locked" until the page has been
 * unlocked with the correct password. Specs that only care about the
 * resulting profit numbers — not the gate itself — must not have to drive
 * the lock-screen UI; this does the unlock purely over IPC.
 *
 * Idempotent/safe to call repeatedly and from every spec that needs it:
 * the unlock is per-webContents with a PROFITS_UNLOCK_TTL_MS (15 minute)
 * TTL and is revoked the instant the /profits page unmounts (the gate's
 * unmount effect calls `profits:lock`), so no spec may assume an earlier
 * spec left the gate unlocked — always call this before touching
 * `window.api.profits.*`, even mid-file.
 */
export async function ensureProfitsUnlocked(page: Page): Promise<void> {
  await page.evaluate(async (password) => {
    const api = (window as unknown as { api: ProfitsGateApi }).api;
    const status = await api.profits.passwordStatus();
    if (!status.isSet) {
      // The shared session is logged in as admin — setPassword is
      // admin-only and this is therefore permitted.
      await api.profits.setPassword(password);
    }
    const result = await api.profits.unlock(password);
    if (!result.success) {
      throw new Error(
        `ensureProfitsUnlocked: profits.unlock failed unexpectedly — ${
          result.error ?? "no error message"
        }. A silent failure here would otherwise resurface as a baffling ` +
          `"Profits locked" deep inside an unrelated assertion.`,
      );
    }
  }, E2E_PROFITS_PASSWORD);
}

/**
 * Unlock the /profits page's UI lock screen for specs that read profit
 * figures from the RENDERED PAGE (not `window.api.profits.*` directly).
 * Unlike `ensureProfitsUnlocked` (IPC-only), the gate's `unlocked` state
 * lives in React component state — an IPC-only unlock never flips it, so
 * the lock screen stays mounted and any assertion on page content (e.g.
 * "Net Profit (USD)") times out. Call this AFTER navigating to `/profits`
 * and BEFORE asserting on page content.
 *
 * Idempotent: returns immediately if the gate is already unlocked.
 */
export async function unlockProfitsPage(page: Page): Promise<void> {
  // `isVisible()` does NOT auto-wait — it's an immediate, point-in-time
  // check, and there are THREE races that can make a point-in-time sample
  // find neither gated testid present:
  //   1. `navigateTo`'s route-anchor race — until the `/profits` entry was
  //      added to `routeAnchors`, `navigateTo(page, "/profits")` returned as
  //      soon as the hash changed, before React had even mounted the route.
  //      At that instant NOTHING is rendered, so both gated testids are
  //      absent for a reason that has nothing to do with the gate.
  //   2. ProfitsPasswordGate's own `statusLoading` state (a bare "Loading..."
  //      div, tagged "profits-gate-loading") while it awaits
  //      getProfitsPasswordStatus() — again both gated testids are absent.
  //   3. The settled state itself, which is exactly one of
  //      "profits-no-password-set" or "profits-lock-screen".
  //
  // A sampling check (`isVisible()` then branch) can catch any of the first
  // two absences and wrongly conclude "already unlocked", returning without
  // typing anything — the real lock screen then appears a moment later with
  // the password never entered, and the failure only surfaces ~15s later in
  // an unrelated "Net Profit (USD)" assertion. So: wait for one of the two
  // DECIDED states to actually appear before doing anything else. Call this
  // immediately after `navigateTo(page, "/profits")`.
  //
  // Never reintroduce a silent no-op here (e.g. "if lock screen isn't
  // visible, assume already unlocked and return") — every visit to
  // `/profits` re-prompts by design, so after a real navigation exactly one
  // of the two gated states MUST appear. If neither does, that is a genuine
  // failure and this wait should fail loudly with Playwright's diagnostic
  // instead of silently doing nothing.
  const lockScreen = page.getByTestId("profits-lock-screen");
  const noPasswordSet = page.getByTestId("profits-no-password-set");
  await expect(lockScreen.or(noPasswordSet).first()).toBeVisible({
    timeout: 15_000,
  });

  if (await noPasswordSet.isVisible().catch(() => false)) {
    throw new Error(
      "unlockProfitsPage: no profits password is set for this session — " +
        "call ensureProfitsUnlocked(page) first, which sets one via IPC " +
        "before unlocking.",
    );
  }

  await page.getByTestId("profits-password-input").fill(E2E_PROFITS_PASSWORD);
  await page.getByTestId("profits-unlock-submit").click();
  await expect(lockScreen).toHaveCount(0, { timeout: 15_000 });
}

// ---------------------------------------------------------------------------
// Client context helpers (C1–C4)
// ---------------------------------------------------------------------------

/**
 * The four client-context strategies used across test files.
 *
 * C1 — anonymous walk-in: no client, no name/phone
 * C2 — manual entry: name + phone typed into raw inputs (no saved client)
 * C3 — autocomplete select: saved client looked up and picked from dropdown
 * C4 — session-active: a customer session is started for the given clientId
 */
export type ClientContext = {
  c1: (page: Page) => Promise<void>;
  c2: (
    page: Page,
    name: string,
    phone: string,
    nameSelector: string,
    phoneSelector: string,
  ) => Promise<void>;
  c3: (
    page: Page,
    clientAutocompleteTestId: string,
    clientName: string,
  ) => Promise<void>;
  c4: (page: Page, clientId: number) => Promise<void>;
};

export const clientContexts: ClientContext = {
  /**
   * C1 — no-op. The caller has already navigated to the page; the form is
   * open with no client context. Nothing to do here.
   */
  async c1(_page: Page): Promise<void> {
    // intentionally empty
  },

  /**
   * C2 — fill name and phone directly into the given input selectors.
   * Useful when the form exposes plain text/tel inputs rather than the
   * client-autocomplete component.
   */
  async c2(
    page: Page,
    name: string,
    phone: string,
    nameSelector: string,
    phoneSelector: string,
  ): Promise<void> {
    await page.fill(nameSelector, name);
    await page.fill(phoneSelector, phone);
  },

  /**
   * C3 — type the first 3 characters of clientName into the autocomplete
   * field, wait for the dropdown to appear, then click the first matching
   * client option.
   *
   * @param clientAutocompleteTestId  data-testid of the wrapper element that
   *   contains the ClientAutocompleteInput (e.g. "client-autocomplete-input")
   * @param clientName  full name of the client to search for
   */
  async c3(
    page: Page,
    clientAutocompleteTestId: string,
    clientName: string,
  ): Promise<void> {
    const query = clientName.slice(0, 3);
    const inputLocator = page
      .locator(`[data-testid="${clientAutocompleteTestId}"]`)
      .getByTestId("client-autocomplete-field");

    await inputLocator.fill(query);
    await page.waitForSelector('[data-testid="client-dropdown"]', {
      timeout: 5000,
    });
    await page.locator('[data-testid^="client-option-"]').first().click();
  },

  /**
   * C4 — start a customer session for the given client.
   * Opens the StartSessionModal via the floating session button in the app
   * (the MessengerStyleSessionButton FAB), types the client's name via the
   * ClientAutocompleteInput, selects the matching client-option, then
   * submits the "Start Session" form.
   *
   * The caller is responsible for seeding the client beforehand and
   * providing the returned clientId.
   */
  async c4(page: Page, clientId: number): Promise<void> {
    // If an active session already exists for this client, skip creation —
    // the backend rejects duplicates ("already exists today").
    const alreadyActive = await page
      .evaluate(async (cId: number) => {
        const [clientsResult, sessionsResult] = await Promise.all([
          window.api.clients.getAll(""),
          window.api.session.getActiveSessions(),
        ]);
        const clients = clientsResult as { id: number; full_name: string }[];
        const clientName = clients.find((c) => c.id === cId)?.full_name ?? "";
        if (!clientName) return false;
        // getActiveSessions returns { success, sessions } or a plain array
        const sessionList: { customer_name?: string }[] = Array.isArray(
          sessionsResult,
        )
          ? sessionsResult
          : ((sessionsResult as { sessions?: { customer_name?: string }[] })
              .sessions ?? []);
        return sessionList.some((s) => s.customer_name === clientName);
      }, clientId)
      .catch(() => false);
    if (alreadyActive) return;

    // Click the CustomerSessionButton in the TopBar.
    // Title is "Start Customer Session" when no sessions exist,
    // or "N active session(s)" when sessions are running.
    const fab = page.locator(
      'button[title="Start Customer Session"], button[title*="active session"]',
    );
    await fab.first().click({ timeout: 10_000 });
    await page
      .locator('button:has-text("New Session")')
      .waitFor({ state: "visible", timeout: 3000 })
      .catch(() => {});

    // The click opens a dropdown — click "New Session" inside it
    const newSessionBtn = page
      .locator('button:has-text("New Session")')
      .first();
    if (await newSessionBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
      await newSessionBtn.click();
    }

    // Wait for the StartSessionModal to appear
    await page.waitForSelector('h2:has-text("New Customer Session")', {
      timeout: 5000,
    });

    // Fetch the client's name so we can search by it
    const clientName: string = await page.evaluate((id) => {
      return window.api.clients
        .getAll("")
        .then((clients: { id: number; full_name: string }[]) => {
          const found = clients.find((c) => c.id === id);
          return found?.full_name ?? "";
        });
    }, clientId);

    // StartSessionModal uses a plain input (id="customer-name"), not ClientAutocompleteInput
    const nameInput = page.locator("#customer-name").first();
    const query = clientName.slice(0, 3);
    await nameInput.fill(query);
    await page
      .locator("div.absolute button")
      .waitFor({ state: "visible", timeout: 3000 })
      .catch(() => {});

    // Click the matching client button in the inline dropdown
    if (clientName) {
      // Scope to div.absolute to avoid matching the session floating button,
      // which also displays the client name when a session is active.
      const clientBtn = page
        .locator("div.absolute button")
        .filter({ hasText: clientName })
        .first();
      const btnVisible = await clientBtn
        .isVisible({ timeout: 3000 })
        .catch(() => false);
      if (btnVisible) {
        await clientBtn.click();
      }
    }

    // Submit the form
    await page.getByRole("button", { name: /Start Session/i }).click();

    // Wait for the modal to close
    await page.waitForSelector('h2:has-text("New Customer Session")', {
      state: "detached",
      timeout: 8000,
    });
  },
};

// ---------------------------------------------------------------------------
// Setup helpers
// ---------------------------------------------------------------------------

/**
 * Complete the setup wizard from scratch (called once).
 */
export async function completeSetup(page: Page) {
  // Step 0: Detect — click "Set Up New Shop"
  await page.waitForSelector("text=Set Up New Shop", { timeout: 15_000 });
  await page.getByRole("button", { name: /Set Up New Shop/i }).click();

  // Step 1: Account details
  await page.waitForSelector("text=Welcome to LiraTek", { timeout: 5000 });
  await page.getByPlaceholder("Enter shop name").fill("E2E Test Shop");
  const textInputs = page.locator("input[type='text']");
  await textInputs.nth(1).fill("admin");
  const passwordFields = page.locator("input[type='password']");
  await passwordFields.nth(0).fill("TestAdmin1!");
  await passwordFields.nth(1).fill("TestAdmin1!");
  await page.getByRole("button", { name: /Next/i }).click();

  // Step 2: Base System — choose OMT
  await page.waitForSelector("text=Choose Your Base System", { timeout: 5000 });
  await page.locator("button", { hasText: "OMT" }).first().click();

  // Step 3: Modules — enable ALL toggles, then click Next
  await page.waitForSelector("text=Modules & Features", { timeout: 5000 });
  const offToggles = page.locator(
    'button[class*="rounded-full"][class*="bg-slate-700"]',
  );
  let toggleCount = await offToggles.count();
  while (toggleCount > 0) {
    const prevCount = toggleCount;
    await offToggles.first().click();
    await page
      .waitForFunction(
        (n: number) =>
          document.querySelectorAll(
            'button[class*="rounded-full"][class*="bg-slate-700"]',
          ).length < n,
        prevCount,
        { timeout: 3000 },
      )
      .catch(() => {});
    toggleCount = await offToggles.count();
  }
  await page.getByRole("button", { name: /Next/i }).click();

  // Step 4: Currencies — skip with defaults
  await page.waitForSelector("h2:has-text('Currencies')", { timeout: 5000 });
  await page.locator("text=Skip — use defaults").click();

  // Step 5: Users & WhatsApp — skip
  await page.waitForSelector("text=Users & WhatsApp", { timeout: 5000 });
  await page
    .locator("button, a")
    .filter({ hasText: /^Skip$/ })
    .first()
    .click();

  // Step 6: Starting Drawer Amounts — seed DISTINCT per-currency amounts for
  // General (B1) so setup writes a real initial checkpoint (A4). Specs assert
  // deltas (rule 15), so a non-zero baseline is safe; lira-085 asserts these
  // exact values against the immutable setup-checkpoint row.
  await page.waitForSelector("text=Starting Drawer Amounts", { timeout: 5000 });
  await page
    .locator('[data-testid="setup-amount-General-USD"] input')
    .fill("500");
  await page
    .locator('[data-testid="setup-amount-General-LBP"] input')
    .fill("9000000");
  await page
    .locator("button")
    .filter({ hasText: /^Next →$/ })
    .click();

  // Step 7: Completion — Launch
  await page.waitForSelector("text=all set", { timeout: 5000 });
  await page.getByRole("button", { name: /Launch App/i }).click();

  // Wait for app to leave setup
  await page.waitForSelector('nav a[href], [data-testid="sidebar"]', {
    timeout: 15_000,
  });

  // Validate the setup seeding at the ONLY deterministic moment (before any
  // spec mutates the drawers): the dashboard must reflect the step-6 amounts
  // (General USD 500 / LBP 9,000,000). A mismatch here means the setup wizard
  // failed to seed the drawers — fail the whole worker loudly.
  //
  // NOTE (PRIMARY_CASH_DRAWER_PLAN.md §3 Phase C): SalesRepository.getDrawerBalances
  // now also returns `omtDrawer` (the active primary cash drawer only, exact
  // name match — no longer an `OMT_System`+`OMT_App` fold) and a new
  // `appWalletDrawer` key (combined OMT_App/Whish_App). This fixture only
  // ever asserted `generalDrawer`, which is untouched by that change, so the
  // type below deliberately stays a narrower subset of the real response —
  // no functional change needed here.
  const seeded = await page.evaluate(async () => {
    const api = (
      window as unknown as {
        api: {
          dashboard: {
            getDrawerBalances: () => Promise<{
              generalDrawer: { usd: number; lbp: number };
            }>;
          };
        };
      }
    ).api;
    const balances = await api.dashboard.getDrawerBalances();
    return balances.generalDrawer;
  });
  if (
    Math.abs(seeded.usd - 500) > 0.01 ||
    Math.abs(seeded.lbp - 9_000_000) > 0.5
  ) {
    throw new Error(
      `Setup drawer seeding failed: General = $${seeded.usd} / ${seeded.lbp} LBP ` +
        `(expected $500 / 9,000,000 LBP). The setup wizard did not apply the ` +
        `step-6 per-currency amounts to drawer_balances.`,
    );
  }
}
