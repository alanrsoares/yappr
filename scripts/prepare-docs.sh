#!/bin/sh
# Generate apps/docs/static/llms.txt + llms-full.txt from apps/docs/content/
# before `zola build`. Adapted from alanrsoares/belt.
set -eu

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
DOCS="$ROOT/apps/docs"
STATIC="$DOCS/static"
CONTENT="$DOCS/content"
BASE_URL="https://alanrsoares.github.io/yappr"

mkdir -p "$STATIC"

# Strip Zola TOML frontmatter and rewrite internal `@/…md` links to published
# URLs outside fenced code blocks.
strip_frontmatter() {
  awk -v base="$BASE_URL" '
    NR == 1 && $0 == "+++" { in_fm = 1; next }
    in_fm && $0 == "+++" { in_fm = 0; next }
    !in_fm && /^\{\{ <figure / { getline; next }
    !in_fm {
      if ($0 ~ /^[ \t]*(```|~~~)/) in_code = !in_code
      if (!in_code) {
        out = ""
        line = $0
        while (match(line, /\]\(@\/[^)#]+\.md(#[^)]*)?\)/)) {
          prefix = substr(line, 1, RSTART - 1)
          token = substr(line, RSTART, RLENGTH)
          inner = substr(token, 5, length(token) - 5)
          frag = ""
          hash_pos = index(inner, "#")
          if (hash_pos > 0) {
            frag = substr(inner, hash_pos)
            inner = substr(inner, 1, hash_pos - 1)
          }
          sub(/\/_index\.md$/, "/", inner)
          sub(/^_index\.md$/, "", inner)
          sub(/\.md$/, "/", inner)
          out = out prefix "](" base "/" inner frag ")"
          line = substr(line, RSTART + RLENGTH)
        }
        $0 = out line
      }
      print
    }
  ' "$1"
}

fm_field() {
  awk -v key="$2" '
    NR == 1 && $0 == "+++" { in_fm = 1; next }
    in_fm && $0 == "+++" { exit }
    in_fm && $0 ~ "^" key " *= *\"" {
      sub("^" key " *= *\"", "")
      sub("\"$", "")
      print
      exit
    }
  ' "$1"
}

# Pages of a section, ordered by their `weight` frontmatter.
section_pages() {
  for f in "$CONTENT/$1"/*.md; do
    [ "$(basename "$f")" = "_index.md" ] && continue
    w=$(awk -F' *= *' '$1 == "weight" { print $2; exit }' "$f")
    printf '%s\t%s\n' "${w:-0}" "$f"
  done | sort -n | cut -f2
}

LLMS="$STATIC/llms.txt"
LLMS_FULL="$STATIC/llms-full.txt"
DESC=$(fm_field "$CONTENT/_index.md" description)

printf '# yappr\n\n> %s\n\nFull concatenated documentation: %s/llms-full.txt\n' \
  "$DESC" "$BASE_URL" > "$LLMS"
printf '# yappr — Complete Documentation\n\n> %s\n> Source: %s/\n\n' \
  "$DESC" "$BASE_URL" > "$LLMS_FULL"

append_page() {
  file="$1"
  url_path="$2"
  title=$(fm_field "$file" title)
  desc=$(fm_field "$file" description)
  printf '%s\n' "- [$title]($BASE_URL/$url_path): $desc" >> "$LLMS"
  {
    printf '%s\n\n# %s\n\n> %s\n> URL: %s/%s\n\n' '---' "$title" "$desc" "$BASE_URL" "$url_path"
    strip_frontmatter "$file"
    printf '\n'
  } >> "$LLMS_FULL"
}

printf '\n## Overview\n' >> "$LLMS"
append_page "$CONTENT/install.md" "install/"
append_page "$CONTENT/configuration.md" "configuration/"

for section in commands server guides; do
  title=$(fm_field "$CONTENT/$section/_index.md" title)
  printf '\n## %s\n' "$title" >> "$LLMS"
  for f in $(section_pages "$section"); do
    append_page "$f" "$section/$(basename "$f" .md)/"
  done
done
