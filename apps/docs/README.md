# yappr docs

Static documentation site built with [Zola](https://www.getzola.org/) (a single
Rust binary, no Node/Bun dependencies) and published to GitHub Pages by
`.github/workflows/docs.yml`. Install Zola with `brew install zola`.

From the repo root:

```sh
bun run docs:dev     # generate llms.txt and serve at http://127.0.0.1:1111
bun run docs:check   # generate llms.txt, validate links, build
bun run docs:build   # generate llms.txt and build into apps/docs/public
```

Content lives in `content/` (`commands/`, `server/`, `guides/`); each page's
`weight` sets its order. `scripts/prepare-docs.sh` turns the content into
`static/llms.txt` and `static/llms-full.txt`.
