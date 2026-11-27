# GlowShare

GlowShare is a self-hosted platform for sharing static sites, prototypes, and files. Upload a file or ZIP and get a shareable link.

**Version 0.1.0** · [MIT License](LICENSE)

## What you can do

- Choose a custom URL or let GlowShare generate one.
- Grant access to named viewer accounts and optionally set a time for the link to expire.
- Add, merge, or replace files while keeping the same share link.
- Let trusted publishers update assigned sites through [Model Context Protocol (MCP)](docs/operations.md#mcp-clients).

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

Set `QP_MCP_DISABLED=true` in `.env` to turn off MCP, then restart GlowShare.

## Deploy with Docker

This example uses an HTTPS hostname and a reverse proxy on the Docker host. Configure the proxy to preserve the original `Host` header and forward requests to `http://127.0.0.1:4521`.

### 1. Configure GlowShare and build the image

From the project directory, copy the environment template and build the image.

```sh
cp .env.example .env.docker
docker build -t glowshare:0.1.0 .
```

Edit `.env.docker` and set `QP_ADMIN_ORIGIN` to your HTTPS origin, such as `https://publish.example.com`. Share links use that origin by default. To serve them separately, set `QP_SITE_ORIGIN` and route that hostname to the same container. Keep the existing `QP_SITE_ORIGIN` if you need previously shared links to keep working. Set `QP_MCP_DISABLED=true` to disable MCP. [Proxy and rate limit settings](docs/operations.md#rate-limits)

### 2. Generate accounts

To provision a single admin from environment variables, put the auth file on writable persistent storage and follow [first-start bootstrap](docs/operations.md#bootstrap-an-admin-on-first-start). The commands below use the manual setup flow, which also provisions a viewer account.

Run the setup command once on a fresh deployment and save the passwords it prints. The setup container mounts the account volume at the image's writable `/data` path.

```sh
docker run --rm --env-file .env.docker \
  --mount type=volume,source=glowshare-auth,target=/data \
  --env QP_AUTH_FILE=/data/auth.json \
  glowshare:0.1.0 npm run setup
```

### 3. Start GlowShare

```sh
docker run -d --name glowshare --restart unless-stopped \
  --env-file .env.docker \
  --publish 127.0.0.1:4521:4521 \
  --mount type=volume,source=glowshare-auth,target=/config,readonly \
  --mount type=volume,source=glowshare-data,target=/data \
  glowshare:0.1.0
```

Open the dashboard at your admin hostname, publish a test file, and confirm its HTTPS link opens with the viewer account. Keep and back up both named volumes. `glowshare-auth` holds account configuration, and `glowshare-data` holds site files and settings. Run one GlowShare instance per data volume.

See the [operations guide](docs/operations.md) for Coolify, account management, content security, and rate limits.

## Contributing

Use the local setup above, then install Chromium and run the checks. The check command type-checks the code, builds the dashboard, and runs the test suite.

```sh
npx playwright install chromium
npm run check
```

## License

GlowShare is available under the [MIT License](LICENSE). You can use, modify, and redistribute it as long as you keep the copyright and license notice.
