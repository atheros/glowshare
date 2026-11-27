# Operating GlowShare

## Accounts

`npm run setup` creates an auth file and prints generated passwords once. It refuses to overwrite an existing auth file. Setup generates a publisher account when MCP is enabled. Use separate accounts with strong, generated passwords for each recipient and publisher. Use explicit viewer grants for sites that need a smaller audience than `defaultViewers`. Account maps contain bcrypt password hashes. Restart GlowShare after changing the file. Admin sessions end on restart. [Auth schema](../src/server/auth.ts) · [Setup command](../src/server/setup.ts)

### Bootstrap an admin on first start

Set `QP_BOOTSTRAP_ADMIN_USERNAME` to the login name and `QP_BOOTSTRAP_ADMIN_PASSWORD_HASH` to the full bcrypt hash of the password. A cost of 12 matches `npm run setup`. When the file at `QP_AUTH_FILE` is missing, GlowShare creates it with that admin and empty viewer and publisher lists. Once the file exists, GlowShare loads accounts exclusively from it. Sign in with the password you hashed. To give viewers access or configure MCP publishers, add their bcrypt hashes to the auth file and restart GlowShare.

In Coolify, set both bootstrap variables at runtime and set the hash's interpolation to **Literal** to preserve its `$` characters. With a writable persistent volume mounted at `/data`, set `QP_AUTH_FILE=/data/auth.json`. After a successful first start, you can remove both bootstrap variables. [Coolify environment variables](https://coolify.io/docs/applications/configuration/environment-variables#multiline-and-literal-values)

## Rate limits

GlowShare limits dashboard and MCP traffic separately from published-site traffic. Dashboard sign-in and new viewer and publisher password checks have tighter budgets. Valid Basic Auth credentials already in the server’s cache use only the general request limit, which allows bursts of asset requests. Limits are per IPv4 address or IPv6 `/64` and reset when the process restarts. Direct loopback connections to a configured `localhost`, `127.0.0.1`, or `[::1]` origin are exempt when proxy trust is off. Authentication and concurrency limits still apply. A proxied deployment serving a public origin without `QP_TRUST_PROXY` shares a budget across visitors arriving through that proxy. [Rate settings](../src/server/rate-limit.ts) · [Server routes](../src/server/app.ts)

A rate limit returns HTTP 429 with `Retry-After`. Simultaneous password checks and uploads also have concurrency limits. An HTTP 503 with `Retry-After` tells the client when it can retry those operations. MCP POST requests share an upload slot with dashboard uploads.

## Static files

Use relative asset URLs so the build works at its assigned site path. ZIPs may include a single wrapper directory around an `index.html`. A single root file can be the entry point too. Only grant write access to trusted publishers. Builds share a browser origin, so their JavaScript can access origin-wide storage and make requests with existing browser credentials. On a shared dashboard and site origin, those credentials include the dashboard session when an admin opens a published build. A separate published-site hostname isolates the dashboard session from published code. [Archive handling and limits](../src/server/files.ts) · [Upload limits](../src/shared/contracts.ts)

The server blocks new service worker installations, so offline and installable builds that depend on them lose that functionality. Dedicated workers still work. Viewers who previously installed a service worker can remove it by clearing site data for the published-site origin. [Service worker registration lifetime](https://w3c.github.io/ServiceWorker/#service-worker-registration-lifetime)

## Content security

Use **Site security** during publishing or **Manage → Security** afterward. New sites enforce the policy by default. Sites saved before the feature start in **Report only**, which logs violations in the browser developer console while letting the page run. The enforced policy permits same-origin resources and hashes eligible inline script and style blocks from the uploaded HTML. Move large inline bundles and inline event handlers into separate same-origin files for compatibility. [Policy and inline hashing limits](../src/server/security.ts)

Use **Allowed connections** for external fetch and WebSocket destinations. Enter an HTTPS or WSS origin on each line, including a port when required. Have the reverse proxy pass the generated CSP through. Browsers enforce every policy they receive, so another policy from a proxy or the page itself can still block a connection. [CSP policy delivery](https://www.w3.org/TR/CSP/#policy-delivery)

Use **Allow JavaScript evaluation** for builds that require it. This also enables WebAssembly. Use **Cross-origin isolation** for threaded builds that require SharedArrayBuffer. External HTTPS services still control CORS.

## MCP clients

MCP is enabled by default. Set `QP_MCP_DISABLED=true` and restart GlowShare to disable the endpoint and hide publisher controls. Existing accounts and site grants are retained.

Connect with Streamable HTTP at `/mcp` on the admin origin. Send the publisher account's HTTP Basic `Authorization` header using the client's secret configuration. Call `list_sites` to discover grants and `publish_files` to update one of those sites with named Base64 files. The tool accepts the same three update operations as the dashboard. [Tool schemas](../src/server/mcp.ts) · [MCP upload limit](../src/shared/contracts.ts)
