# TL-vercel-main

Backend main serves the public frontend and Node API under the same Vercel origin.
The API selects MySQL or PostgreSQL from the DATABASE_URL protocol at runtime.
Keep the existing environment bindings on Vercel.

The frontend revision and SHA-256 in scripts/build-frontend.mjs pin a public GitHub archive.
To update the frontend, review the new commit, update both constants and test the build.
The build installs locked dependencies in a temporary directory and copies dist into web.
Generated files are excluded from Git.

Only Vercel production builds run scripts/migrate-neon.mjs against the hosted database.
The transaction applies additive schema changes and imports missing IDs from db/005_catalog.json once.
The catalog_imports marker preserves subsequent menu edits and deletions across redeploys.
Use a new migration for future imports. No orders or customer data are imported.

Validate with npm ci, npm run build, npm test, node scripts/build-frontend.mjs,
pwsh -NoProfile -File scripts/test-vercel.ps1 and pwsh -NoProfile -File scripts/test-fulfillment.ps1.
The two integration tests use disposable Docker databases.
After a production push, check Vercel status, the public menu API, ordering, checkout and admin login.
