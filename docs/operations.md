# Operating GlowShare

## Publish a release

In GitHub, open **Settings → Secrets and variables → Actions**. Add the repository variable `DOCKERHUB_USERNAME` and the repository secret `DOCKERHUB_TOKEN` with a Docker Hub Read & Write token. The default destination is `<dockerhub-username>/glowshare`. If your repository has a different name or namespace, set `DOCKERHUB_IMAGE` to `namespace/repository`.

Under **Settings → Actions → General → Workflow permissions**, enable **Allow GitHub Actions to create and approve pull requests** so Release Please can open release PRs. If GitHub holds CI on a release PR for approval, approve the workflow run before merging the PR.

Use Conventional Commits for commits merged into `main`. With squash merges, use that format in the PR title and keep it as the squash commit title. `fix:` proposes a patch, `feat:` proposes a minor version, and a breaking change proposes a major version. The first release starts at `0.1.0` once there is a releasable commit on `main`. Release Please opens or updates the release PR with the proposed version and changelog.

Merge the release PR when ready. The Release workflow creates the Git tag and GitHub release, then smoke-tests and scans the Linux amd64 image before pushing it to Docker Hub. Fixable high or critical vulnerabilities block publishing.

Each release gets a version tag such as `0.1.0`. If GitHub marks this release as the latest, the workflow also points `latest` at the same image digest.

The **Docker image** section of the GitHub release records the version tag, deployment reference by digest, and Git commit. If publishing fails, fix the cause and rerun **Release** from `main` with the existing release tag in the `tag` field. Retrying an older release leaves `latest` unchanged.

To deploy, use the release's deployment reference in a Coolify **Docker Image** resource with port `4521`. Keep your runtime configuration and persistent storage attached. You can redeploy an earlier digest from its release notes. [Coolify Docker Image deployments](https://coolify.io/docs/applications/deployments/docker-image)

## Accounts

`npm run setup` creates an auth file and prints generated passwords once when run locally. In the production image, run `node --env-file-if-exists=.env src/server/setup.ts` directly as shown in the [Docker setup guide](../README.md#2-generate-accounts). The production image uses the distroless Node.js runtime, which has no shell or package manager. Setup refuses to overwrite an existing auth file and generates a publisher account when MCP is enabled. Use separate accounts with strong, generated passwords for each recipient and publisher. Use explicit viewer grants for sites that need a smaller audience than `defaultViewers`. Account maps contain bcrypt password hashes. Restart GlowShare after changing the file. Admin sessions end on restart. [Auth schema](../src/server/auth.ts) · [Setup command](../src/server/setup.ts)

### Site viewer accounts

Admins can create and revoke viewers under **Manage → Accounts** without editing the workspace auth file or restarting the server. Use a unique password for each account. Usernames can repeat across sites. Choose a name that is not already a workspace viewer. If a workspace viewer with that name is added later, the site account takes precedence on that site.

GlowShare stores usernames and bcrypt hashes (cost 12) in `GS_DATA_DIR/sites.json`, outside the published files. Protect this volume and its backups. Updating site files preserves the accounts. Deleting the site or letting it expire removes its accounts. **Anyone with the link** allows anonymous reads of all site files. Switching back to a restricted mode reactivates the site's existing accounts.

### Bootstrap an admin on first start

Set `GS_BOOTSTRAP_ADMIN_USERNAME` to the login name and `GS_BOOTSTRAP_ADMIN_PASSWORD_HASH` to the full bcrypt hash of the password. A cost of 12 matches `npm run setup`. When the file at `GS_AUTH_FILE` is missing, GlowShare creates it with that admin and empty viewer and publisher lists. Once the file exists, GlowShare loads workspace accounts exclusively from it. Sign in with the password you hashed. To add workspace viewers or configure MCP publishers, add their bcrypt hashes to the auth file and restart GlowShare.

In Coolify, set both bootstrap variables at runtime and set the hash's interpolation to **Literal** to preserve its `$` characters. With a writable persistent volume mounted at `/data`, set `GS_AUTH_FILE=/data/auth.json`. After a successful first start, you can remove both bootstrap variables. [Coolify environment variables](https://coolify.io/docs/applications/configuration/environment-variables#multiline-and-literal-values)

## Rate limits

GlowShare limits dashboard and MCP traffic separately from published-site traffic. Dashboard sign-in and new viewer and publisher password checks have tighter budgets. Valid Basic Auth credentials already in the server’s cache use only the general request limit, which allows bursts of asset requests. Limits are per IPv4 address or IPv6 `/64` and reset when the process restarts. Direct loopback connections to a configured `localhost`, `127.0.0.1`, or `[::1]` origin are exempt when proxy trust is off. Authentication and concurrency limits still apply. A proxied deployment serving a public origin without `GS_TRUST_PROXY` shares a budget across visitors arriving through that proxy. [Rate settings](../src/server/rate-limit.ts) · [Server routes](../src/server/app.ts)

A rate limit returns HTTP 429 with `Retry-After`. Simultaneous password checks and uploads also have concurrency limits. An HTTP 503 with `Retry-After` tells the client when it can retry those operations. MCP POST requests share an upload slot with dashboard uploads.

## Static files

Use relative asset URLs so the build works at its assigned site path. ZIPs may include a single wrapper directory around an `index.html`. A single root file can be the entry point too. Only grant write access to trusted publishers. Builds share a browser origin, so their JavaScript can access origin-wide storage and make requests with existing browser credentials. On a shared dashboard and site origin, those credentials include the dashboard session when an admin opens a published build. A separate published-site hostname isolates the dashboard session from published code. [Archive handling and limits](../src/server/files.ts) · [Upload limits](../src/shared/contracts.ts)

The server blocks new service worker installations, so offline and installable builds that depend on them lose that functionality. Dedicated workers still work. Viewers who previously installed a service worker can remove it by clearing site data for the published-site origin. [Service worker registration lifetime](https://w3c.github.io/ServiceWorker/#service-worker-registration-lifetime)

## Content security

Use **Site security** during publishing or **Manage → Security** afterward. New sites enforce the policy by default. Sites saved before the feature start in **Report only**, which logs violations in the browser developer console while letting the page run. The enforced policy permits same-origin resources and hashes eligible inline script and style blocks from the uploaded HTML. Move large inline bundles and inline event handlers into separate same-origin files for compatibility. [Policy and inline hashing limits](../src/server/security.ts)

Use **Allowed connections** for external fetch and WebSocket destinations. Enter an HTTPS or WSS origin on each line, including a port when required. Have the reverse proxy pass the generated CSP through. Browsers enforce every policy they receive, so another policy from a proxy or the page itself can still block a connection. [CSP policy delivery](https://www.w3.org/TR/CSP/#policy-delivery)

Use **Allow JavaScript evaluation** for builds that require it. This also enables WebAssembly. Use **Cross-origin isolation** for threaded builds that require SharedArrayBuffer. External HTTPS services still control CORS.

## MCP clients

MCP is enabled by default. Set `GS_MCP_DISABLED=true` and restart GlowShare to disable the endpoint and hide publisher controls. Existing accounts and site grants are retained.

Connect with Streamable HTTP at `/mcp` on the admin origin. Send the publisher account's HTTP Basic `Authorization` header using the client's secret configuration. Call `list_sites` to discover grants and `publish_files` to update one of those sites with named Base64 files. The tool accepts the same three update operations as the dashboard. [Tool schemas](../src/server/mcp.ts) · [MCP upload limit](../src/shared/contracts.ts)

## Disable a site

Turn off **Live** in a site's row to take the link and all its assets offline immediately. Visitors receive HTTP 404. The CLI and MCP cannot publish to the disabled site. Admins can still manage its files and settings. The existing expiry date still applies and will delete the site as scheduled. Choose **Disabled** on the Sites page to find it again. Turn **Live** back on to restore the same URL with the saved viewer and publisher grants.

## Publishing API

Set `GS_PUBLISHING_API=true` to enable the CLI on the admin origin. It defaults to off.
Create a site, then grant a configured publisher access in **Manage → Settings**.
MCP and the API share site grants. Either can run independently.

One worker processes accepted ZIPs in order. The queue holds at most 16 jobs and
512 MiB of uploads under `GS_DATA_DIR/deployments`. Each upload is limited to 128 MiB.
Keep that directory with the site index across restarts. Completed archives are removed
and status records are retained for seven days. Forward HEAD requests and the
`X-GlowShare-Proof` and `X-GlowShare-Revision` headers unchanged. Exclude credentials
and readiness proofs from proxy logs.
