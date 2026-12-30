# GlowShare

GlowShare is a self-hosted platform for sharing static sites, prototypes, and files. Upload a file or ZIP and get a shareable link.

[Releases](../../releases) · [MIT License](LICENSE)

![GlowShare publishing page with a ZIP selected, link and viewer settings, and recent sites](docs/publishing.png)

## What you can do

- Choose a custom URL or let GlowShare generate one.
- Share publicly or grant access to named viewer accounts. You can set an expiry time for either option.
- Add, merge, or replace files while keeping the same share link.
- Deploy from a local build or CI with the [GlowShare CLI](cli/README.md).
- [Take a site offline](docs/operations.md#disable-a-site) and restore it with the **Live** switch.
- Let trusted publishers update assigned sites through [Model Context Protocol (MCP)](docs/operations.md#mcp-clients).

## Make a published site public

On **Sites**, open **Manage → Settings**. Set **Viewer access** to **Anyone with the link** and click **Save settings**. The URL stays the same. Anyone can open the site and download any of its files without signing in. The same option is available when publishing a new site.

To require sign-in again, select **Use workspace defaults** or **Choose viewers** and save. Changing viewer access leaves expiry, site accounts and publisher permissions unchanged.

## Create a viewer for one site

Open **Manage → Accounts**, enter a username and password, and click **Create account**. Save the password before submitting. GlowShare stores a bcrypt hash and cannot display the password later. To change it, remove the account and create it again.

On a private site, these accounts work alongside the workspace viewers. For access by site accounts alone, open **Manage → Settings → Viewer access**, select **Choose viewers**, clear all workspace viewers and save. If both lists are empty, nobody can open the site. Creating accounts on a public site leaves it public.

## Run locally

Use Node.js 24 or newer and run these commands from the project directory.

```sh
npm ci
npm run setup
npm run dev
```

Setup creates `.local/auth.json` and prints the generated passwords once. Save them somewhere secure.

Open [http://localhost:4521](http://localhost:4521) and sign in as `admin`. Upload a file or ZIP, then open the resulting `/s/<site-id>/` link on the same hostname with the `viewer` account.

For ZIP uploads, put `index.html` at the root or inside a single wrapper directory. Use relative asset URLs so the build works under its assigned path. Only upload trusted builds on a shared origin. Their JavaScript can make requests with your dashboard session. [Static file requirements](docs/operations.md#static-files)

Set `GS_MCP_DISABLED=true` in `.env` to turn off MCP, then restart GlowShare.

## Deploy with Docker

This example uses an HTTPS hostname and a reverse proxy on the Docker host. Configure the proxy to preserve the original `Host` header and forward requests to `http://127.0.0.1:4521`.

### 1. Configure GlowShare and choose an image

From the project directory, copy the environment template.

```sh
cp .env.example .env.docker
```

Set `IMAGE` to the deployment reference from the release notes to use a published image. Authenticate Docker on the deployment host first if the repository is private. To build from your checkout, use the version declared in `package.json`.

```sh
IMAGE="glowshare:$(node -p 'require("./package.json").version')"
docker build -t "$IMAGE" .
```

Edit `.env.docker` and set `GS_ADMIN_ORIGIN` to your HTTPS origin, such as `https://publish.example.com`. Share links use that origin by default. To serve them separately, set `GS_SITE_ORIGIN` and route that hostname to the same container. Keep the existing `GS_SITE_ORIGIN` if you need previously shared links to keep working. Set `GS_MCP_DISABLED=true` to disable MCP. [Proxy and rate limit settings](docs/operations.md#rate-limits)

### 2. Generate accounts

To provision a single admin from environment variables, put the auth file on writable persistent storage and follow [first-start bootstrap](docs/operations.md#bootstrap-an-admin-on-first-start). The commands below use the manual setup flow, which also provisions a viewer account.

Run the setup command once on a fresh deployment and save the passwords it prints. The setup container mounts the account volume at the image's writable `/data` path.

```sh
docker run --rm --env-file .env.docker \
  --mount type=volume,source=glowshare-auth,target=/data \
  --env GS_AUTH_FILE=/data/auth.json \
  "$IMAGE" node --env-file-if-exists=.env src/server/setup.ts
```

### 3. Start GlowShare

```sh
docker run -d --name glowshare --restart unless-stopped \
  --env-file .env.docker \
  --publish 127.0.0.1:4521:4521 \
  --mount type=volume,source=glowshare-auth,target=/config,readonly \
  --mount type=volume,source=glowshare-data,target=/data \
  "$IMAGE"
```

Open the dashboard at your admin hostname, publish a test file, and confirm its HTTPS link opens with the viewer account. Keep and back up both named volumes. `glowshare-auth` holds account configuration, and `glowshare-data` holds site files and settings. Run one GlowShare instance per data volume.

See the [operations guide](docs/operations.md) for Coolify, account management, content security, and rate limits.

Maintainers can follow the [release workflow](docs/operations.md#publish-a-release) to publish a Docker image.

## Contributing

Use the local setup above, then install Chromium and run the checks. The check command type-checks the code, builds the dashboard, and runs the test suite.

```sh
npx playwright install chromium
npm run check
```

## License

GlowShare is available under the [MIT License](LICENSE). You can use, modify, and redistribute it as long as you keep the copyright and license notice.
