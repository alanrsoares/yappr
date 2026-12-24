import tailwind from "bun-plugin-tailwind";

/**
 * Bundle the page into memory, keyed by URL path. Bun's HTML routes load the
 * Tailwind plugin only from a `bunfig.toml` in the current folder, so `yappr
 * studio` had no styles when it was started from anywhere else.
 */
export async function buildPage(): Promise<Map<string, Blob>> {
  const { outputs } = await Bun.build({
    entrypoints: [`${import.meta.dir}/index.html`],
    plugins: [tailwind],
    target: "browser",
    publicPath: "/",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  return new Map(
    outputs.map((file) => {
      const path = file.path.replace(/^\.?\//, "/");
      return [path === "/index.html" ? "/" : path, file];
    }),
  );
}
