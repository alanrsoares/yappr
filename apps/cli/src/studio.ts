import { isErr } from "@onrails/result";
import { loadServerSettings } from "@yappr/sdk/server-settings";
import { startStudioServer, studioLaunchUrl } from "@yappr/studio/server";
import { bold, cyan, dim } from "./paint.js";

export interface StudioCommandOptions {
  port?: number | string;
  open?: boolean;
}

function parsePort(raw: number | string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n =
    typeof raw === "number"
      ? raw
      : /^\d+$/.test(raw)
        ? Number(raw)
        : Number.NaN;
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`Invalid --port value: ${String(raw)}`);
  }
  return n;
}

function openBrowser(url: string) {
  const cmd =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" });
  } catch {
    // Non-fatal: headless / SSH environments may have no browser opener.
  }
}

/** Launch the local Yappr Studio Bun server and wait until SIGINT/SIGTERM. */
export async function runStudio(
  options: StudioCommandOptions = {},
): Promise<number> {
  const settings = await loadServerSettings();
  if (isErr(settings)) throw new Error(settings.error.message);
  const { url: serverUrl, apiKey } = settings.value;
  const port = parsePort(options.port);

  // With an API key, the proxy only serves browsers that opened this launch URL.
  const sessionToken = apiKey ? crypto.randomUUID() : undefined;
  const server = startStudioServer({ serverUrl, apiKey, port, sessionToken });
  const studioUrl = studioLaunchUrl(server, sessionToken)
    .toString()
    .replace(/\/$/, "");

  console.log(
    `\n${cyan("›")} ${bold("yappr studio")} ${dim("speak, clone and design voices")}`,
  );
  console.log(`  Studio   ${bold(studioUrl)}`);
  console.log(`  Server   ${dim(serverUrl)}`);
  console.log(`  ${dim("Press Ctrl+C to stop.")}\n`);

  if (options.open !== false) {
    openBrowser(studioUrl);
  }

  return new Promise<number>((resolve) => {
    const shutdown = () => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      void server.stop(true);
      resolve(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}
