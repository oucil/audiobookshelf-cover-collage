# Audiobookshelf Cover Collage

Create a collage of the audiobooks you listened to, then download it as a PNG or print it.

## Example collages

| Light mode | Dark mode |
|:---:|:---:|
| [<img src="docs/images/collage-light.png" width="280" alt="Book covers and listening summary on a light background">](docs/images/collage-light.png) | [<img src="docs/images/collage-dark.png" width="280" alt="Book covers and listening summary on a dark background">](docs/images/collage-dark.png) |

## Features

- Choose a listening year, a recent date range, all time, or your own dates.
- Filter by when you started or finished a book, or when you listened. Include everything you started, books at least halfway through, or finished books.
- Set the number of columns and the cover size. Crop covers to squares or show the full artwork with a matching background.
- Add a listening summary with books finished, listening time, listening days, an activity heatmap, and a genre breakdown.
- Choose a light or dark theme and save your preferences in this browser.

> **Listening stats take longer.** The default **Covers only** view uses saved book progress. Adding stats or choosing a session-history filter reads listening sessions and can take several minutes for a large history. You can pause and resume the build.

## Installation

Cover Collage uses your existing Audiobookshelf login. **No separate API key is needed.**

### Serve the files from Audiobookshelf

1. Download the repository and place its `cover-collage/` folder next to your Compose file.
2. Add this mount to the existing Audiobookshelf service’s `volumes` list.

   ```yaml
   - ./cover-collage:/app/static/cover-collage:ro
   ```

3. Run `docker compose up -d audiobookshelf` from that directory. Substitute your service name if it differs.

If your reverse proxy already forwards the collage path to this container, the same proxy rule works for the mounted files. To serve the files from the proxy host instead, use one of the examples below.

| If you open Audiobookshelf here | Open Cover Collage here |
| --- | --- |
| `http://192.168.1.20:13378/` | `http://192.168.1.20:13378/cover-collage/` |
| `https://books.example.org/audiobookshelf/` | `https://books.example.org/audiobookshelf/cover-collage/` |

### Serve the files from Apache or Nginx

Copy the release’s `cover-collage/` directory to `/var/www/cover-collage/` on the web server so it contains `index.html` and `collage.js`. Both examples assume Audiobookshelf opens at `/audiobookshelf/`. For a root installation, replace `/audiobookshelf/cover-collage` with `/cover-collage` throughout the URL rules.

**Apache 2.4.** In the Audiobookshelf `<VirtualHost>`, insert this block **above** the existing catch-all `ProxyPass`. The exclusion lets Apache serve the collage directory locally. [Apache proxy rule ordering](https://httpd.apache.org/docs/2.4/mod/mod_proxy.html#proxypass)

```apache
ProxyPassMatch "^/audiobookshelf/cover-collage(?:/|$)" "!"
RedirectMatch 302 "^/audiobookshelf/cover-collage$" "/audiobookshelf/cover-collage/"
Alias "/audiobookshelf/cover-collage/" "/var/www/cover-collage/"
<Directory "/var/www/cover-collage">
    Require all granted
    Options -Indexes
    DirectoryIndex index.html
</Directory>
```

If the vhost also uses a catch-all `RewriteRule` to send requests to Audiobookshelf or its index page, add the following condition before that rule and its existing conditions. On Debian or Ubuntu, validate and reload with `sudo apachectl configtest && sudo systemctl reload apache2`.

```apache
RewriteCond %{REQUEST_URI} !^/audiobookshelf/cover-collage(?:/|$)
```

**Standalone Nginx.** Add these locations inside the existing Audiobookshelf `server` block, alongside its proxy location. The exact match adds the trailing slash, and `^~` keeps regex locations from intercepting collage assets. Keep any catch-all rewrite to Audiobookshelf inside its proxy location so it runs after location selection. Validate and reload with `sudo nginx -t && sudo systemctl reload nginx`. [Nginx location matching](https://nginx.org/en/docs/http/ngx_http_core_module.html#location)

```nginx
location = /audiobookshelf/cover-collage {
    return 302 /audiobookshelf/cover-collage/$is_args$args;
}
location ^~ /audiobookshelf/cover-collage/ {
    alias "/var/www/cover-collage/";
    index index.html;
}
```

After reloading, open the collage URL and then `collage.js` beneath it. The first should show Cover Collage and the second should return JavaScript. An Audiobookshelf login page at the JavaScript URL means the request is still reaching the app.

## Build a collage

Sign in to Audiobookshelf, then open the collage in the same browser profile at the corresponding address above. You can close the Audiobookshelf tab.

For example, to see the books you marked finished in 2025, choose **2025** under **Date range**, **Recorded finish date in range** under **Date match**, and **Covers only** under **Collage content**. Choose **Download PNG** or **Print** when the covers are ready.

## Dependencies

Tested with Audiobookshelf 2.34.0. The collage uses the standard Audiobookshelf API and native browser features for charts and PNG export. It has no third-party runtime dependencies. Playwright is used for development tests.

[Installer roadmap for v2.0.0](ROADMAP.md)

## Troubleshooting

In the browser’s developer console, enable **Verbose** or **Debug** and filter for `[Cover Collage` to see what happened during a build.

## License

Copyright © 2026 Kevin Farley. [AGPL-3.0-or-later](LICENSE). Cover artwork belongs to its respective owners.

## Author and contributors

<table>
<tr>
  <td><a href="https://github.com/oucil" title="Kevin Farley / @oucil"><img src="https://avatars.githubusercontent.com/u/3843802?s=64" width="64" height="64" alt="Kevin Farley / @oucil" title="Kevin Farley / @oucil"></a></td>
  <td><a href="https://github.com/apps/chatgpt-codex-connector" title="Codex"><img src="https://avatars.githubusercontent.com/in/1144995?s=64" width="64" height="64" alt="Codex" title="Codex"></a></td>
</tr>
</table>
