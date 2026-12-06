# Cover Collage roadmap

## v2.0.0 — Installer for self-hosted Audiobookshelf

**Status: planned.** Today, administrators install the static files using the [manual installation instructions](readme.md#installation). The goal for v2.0.0 is a script an administrator can download from a tagged release and run on the Audiobookshelf host. Listeners will open `cover-collage/` beneath their usual Audiobookshelf URL and use their existing login.

### First milestone — Docker Compose

- Find the Audiobookshelf Compose service, or accept an explicit project file and service name. A dry run should show the destination directory, proposed configuration change, final URL, and whether Audiobookshelf will briefly restart.
- Download the requested release, verify its checksum, and install the static files on the host. Add a persistent read-only mount at `/app/static/cover-collage` to the service. An existing proxy that forwards the Audiobookshelf path can already serve the page through that route.
- Validate the merged configuration with `docker compose config`. Recreate only the Audiobookshelf service when its mount changes. Subsequent updates should replace the static files through that mount.
- Support install, update, rollback, and uninstall. Running the same release twice should leave one mount. Rollback should restore the previous working files and configuration. Uninstall should remove only what the installer added.

### Second milestone — Apache and Nginx

For installations that serve the files through a reverse proxy, let the administrator select the existing Audiobookshelf virtual host and its public URL prefix. Generate a removable static-route include that takes precedence over its catch-all proxy. Run `apachectl configtest` or `nginx -t` before reloading. Restore the previous configuration if the change fails validation or the route check fails.

### Release checks

- Exercise a fresh install, repeat install, upgrade, failed upgrade with rollback, and uninstall on each supported setup. Check that unrelated services, routes, and Audiobookshelf data are preserved.
- Test both `/cover-collage/` and `/audiobookshelf/cover-collage/`. Fetch the page and a JavaScript module through the public URL and verify their content so a catch-all HTML response cannot pass as a successful installation.
- Sign in through Audiobookshelf, open the installed collage, and build a covers-only report. The installer should require no Audiobookshelf API key.
