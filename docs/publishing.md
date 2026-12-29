# Publish the demo

[Annixe](https://annixe.pages.dev/) is the canonical site. GitHub Pages also hosts the demo under the repository path. English has the interactive example. German, French and Italian have localised guides. Each guide links to the English demo. Both deployments use the same [language annotations](https://developers.google.com/search/docs/specialty/international/localized-versions) and [sitemap](https://annixe.pages.dev/sitemap.xml). Search engines decide when to crawl and index them.

## Build and test

Work from the reviewed revision in a clean checkout. Install the browser dependencies listed in the [README](../README.md#verify-the-build). The [Pages workflow](../.github/workflows/pages.yml) runs the browser tests and publishes the generated directory. For a separate local build, set `GITHUB_REPOSITORY` to the public repository slug and run the following commands from its root.

```sh
npm test
python3 -B - <<'PY'
import os
import runpy
from pathlib import Path
assert os.environ.get("GITHUB_REPOSITORY", "").endswith("/annixe")
runpy.run_path("scripts/check-site.py")["build"](Path("_site"))
PY
```

Use a new output directory for each build. Only the six files on the [allowlist](../scripts/check-site.py), three translated pages, crawler instructions and sitemap belong in the upload. Keep the source tree, service, databases, test output, credentials and private files out of the site.

## Release and verify

The Cloudflare project uses [Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/). It is independent of GitHub Pages. Upload the contents of the checked directory to the `annixe` production project on the `main` branch. Link the deployment and source revision in the release issue. No DNS changes are required.

Run the live checks against each public URL, including the repository path and trailing slash on GitHub Pages.

```sh
SITE_URL=https://annixe.pages.dev/ SITE_AXE=1 node tests/site.cjs
SITE_URL="$GITHUB_PAGES_URL" SITE_AXE=1 node tests/site.cjs
```

Check all languages, the repository and licensing links, and the example amounts. If either deployment fails, keep the issue open and restore the previous verified artifact on that host.
