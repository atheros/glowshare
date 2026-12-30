# Deploy with GlowShare

Enable the [publishing API](../docs/operations.md#publishing-api), create the destination in the dashboard and grant your publisher access under **Manage → Settings**. Deployments replace the site's files and preserve its settings.

Use Node.js 24 or newer. From a GlowShare checkout run `npm ci` and `npm pack --workspace cli`. Install the resulting tarball in the project you want to publish.

```sh
npm install --save-dev ./glowshare-cli-0.1.0.tgz
npx glowshare login https://publish.example.com
npx glowshare init https://publish.example.com
```

Login stores publisher credentials in the OS credential manager for that origin. Pick a site, target name and build directory or ZIP. Init writes a new `.glowshare.json` in the current directory and refuses to overwrite an existing one. Commit the file alongside your package manifest. For multiple sites, add named targets like this.

```json
{
  "$schema": "./node_modules/@glowshare/cli/schema.json",
  "source": "dist",
  "defaultTarget": "demo",
  "targets": {
    "demo": { "host": "https://publish.example.com", "site": "product-demo" },
    "review": { "host": "https://publish.example.com", "site": "review", "source": "review.zip" }
  }
}
```

Add scripts to the project's `package.json`.

```json
{
  "scripts": {
    "preview:files": "npm run build && glowshare deploy --dry-run",
    "demo": "npm run build && glowshare deploy",
    "review": "glowshare deploy --target review --no-wait"
  }
}
```

The CLI searches parent directories for configuration. A positional path overrides the source and resolves from the working directory. A dry run packs locally and lists the archive entries without signing in or uploading. The server validates site contents when you deploy.

## Continuous integration

Under **Manage → Tokens**, choose a publisher with a site grant, name the token and optionally set an expiry. Save the secret when it appears. Revoke unused tokens in the same tab. Configure the CI secret `GLOWSHARE_TOKEN` and a trusted variable `GLOWSHARE_ORIGIN` set to the exact admin origin independently of the project config. Limit access to trusted jobs.

Example GitHub Actions step after checkout, dependency installation and build

```yaml
- name: Publish preview
  env:
    GLOWSHARE_TOKEN: ${{ secrets.GLOWSHARE_TOKEN }}
    GLOWSHARE_ORIGIN: ${{ vars.GLOWSHARE_ORIGIN }}
  run: npx glowshare deploy --target demo --json
```

For separate submission and verification jobs, pass the ID between steps or jobs. Both need the config, credentials and installed CLI.

```sh
id=$(npx glowshare deploy --target demo --no-wait)
npx glowshare status "$id" --target demo --wait --timeout 180 --json
```

With `--json`, submission returns `{"id":"dep_…"}`. A status lookup returns the ID and state. Only a waiting deploy or `status --wait` can include `url`, after the site serves the exact revision. Check the exit code for errors. Progress goes to stderr. For unattended setup use `glowshare init https://publish.example.com --site product-demo --target demo --source dist --json`.
