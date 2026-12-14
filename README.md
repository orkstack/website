# OrkStack site

The landing page and the docs of [OrkStack](https://github.com/orkstack/orkstack),
served at <https://orkstack.io/> by GitHub Pages. Built with Astro and
Starlight; every docs page is held to the orkstack release it describes.

`main` is deployed and pinned to one published release of orkstack
(`ORKSTACK_REF`, `ORKSTACK_SHA`). `next` holds the next pages, is checked in
pull requests against the same pin, and is built against orkstack's `develop` by
the daily drift check; it is never deployed. [AGENTS.md](AGENTS.md) has the
rules, the trust model and how a release of the site is cut.

## Build it

You need Bun and Node (versions in `.github/workflows/site.yml`) and a checkout
of orkstack to build against, named by `ORKSTACK_DIR`:

```bash
git clone https://github.com/orkstack/orkstack ../orkstack
git -C ../orkstack checkout "$(cat ORKSTACK_REF)"
export ORKSTACK_DIR="$PWD/../orkstack"
export ORKSTACK_REF="$(cat ORKSTACK_REF)" ORKSTACK_SHA="$(cat ORKSTACK_SHA)"
bun install --frozen-lockfile --ignore-scripts
bun run check && bun run build
```

Leave `ORKSTACK_REF` and `ORKSTACK_SHA` unset, and check out orkstack's `develop`,
for the `next` build. `bun run dev` serves the site with live reload.

## Redeploying

Dispatch `site` on `main` from the Actions tab. Do not re-run all jobs of an
old run: its Pages artifacts collide and the deploy guard refuses it.

## If a scheduled run stops

GitHub disables a scheduled workflow after 60 days without repository
activity. Commits on `next` keep `notify.yml` alive; if its daily notice stops
appearing, run `notify` and `drift` by hand from the Actions tab.

## Licence

MIT, as orkstack. See [LICENSE](LICENSE).
