# TL-CLOUDFLARE

The production Pages project `thien-long` calls `thien-long-api` via a private service binding. The Worker has no public route. It uses the existing API with SQLite and WebAssembly image processing. The single restaurant object is named `thien-long`. Keep that name, class, and binding stable across releases. Schema version 1 seeds `db/005_catalog.json` once. Later changes need a new migration. No legacy orders were imported.

## First activation

The account is `admin`. Keep the provisioned session key and bootstrap password in Cloudflare secrets. Use **Cài đặt → Đổi mật khẩu** to change the password (6–256 characters). Choose a long unique password. Changing it requires the current password and invalidates all existing sessions. After the first change, the original secret serves as a pepper for the stored hash. Replacing it independently will break authentication. Retain both secrets across deployments. Never put a password in a shell command, chat, or frontend variable.

Migration 2 preserves the pre-launch order pause once, independently of admin activation. After login, enable pickup and table orders explicitly in restaurant settings when ready. Later Worker restarts and secret changes preserve that choice. Reservations have a separate setting.

## Release

1. In the backend run `npm ci`, `npm run build`, `npm test`, `pwsh -NoProfile -File scripts/test-integration.ps1` and `npm run test:worker`. Worker tests use disposable local SQLite and credentials.
2. Run `npm run deploy:worker` after deployment approval. Keep the Worker private.
3. From the frontend run `npm run deploy` for the production Pages project. Preview builds have no production service binding.
4. Set `API_PROXY_TARGET=https://thien-long.pages.dev` in the frontend's ignored `.env.development.local`. Start Vite on 127.0.0.1 port 5174 and run `node scripts/check-cloudflare.mjs`. Local writes affect production. Use `http://127.0.0.1:3001` for isolated development with a local backend.

For rollback, restore the previous compatible Pages and Worker deployments. The pre-migration static Pages deployment lacks an API. Rolling back code does not roll back storage. Keep WordPress and DNS separate until cutover approval.
