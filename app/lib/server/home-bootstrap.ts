import "server-only";
import { bundledConfig, ensureBundledStorage } from "./bundled-storage";
import { homeBootstrapped, homeMode, writeBootstrapRecord } from "./home";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The first boot of a jvinu Home, at startup: Garage's layout, the Photos and Documents
 * buckets, one key allowed only those, and a managed connection for each
 * (bundled-storage.ts), then bootstrap.json. Every step checks before it creates, so a
 * crash part-way or a restart simply goes through them again.
 *
 * It keeps trying until Garage answers; on later starts it checks the same steps once
 * more (a reset storage volume is repaired) and leaves bootstrap.json as it is.
 * Returns whether the storage is ready.
 */
export async function bootstrapHome(options: { attempts?: number; pauseMs?: number } = {}): Promise<boolean> {
  if (!homeMode()) return false;
  const config = bundledConfig();
  if (!config) {
    console.warn("[home] Garage's admin token isn't readable: the Photos and Documents storage can't be set up.");
    return false;
  }
  const attempts = options.attempts ?? Infinity;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (await ensureBundledStorage()) {
      if (!homeBootstrapped()) {
        writeBootstrapRecord({ buckets: config.buckets.map((item) => item.bucket) });
        console.info(`[home] storage ready: ${config.buckets.map((item) => item.name).join(" and ")}.`);
      }
      return true;
    }
    if (attempt < attempts) await sleep(options.pauseMs ?? Math.min(30_000, 2_000 * attempt));
  }
  return false;
}
