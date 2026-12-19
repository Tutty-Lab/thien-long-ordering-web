# TL-vercel-neon

This release combines the public frontend build and the Node API under one Vercel origin. The backend main branch uses MySQL. This branch uses PostgreSQL. Pushing backend main can replace the manual release with the API-only build.

Build the frontend commit from evidence/TL-vercel-neon.json with npm ci and npm run build. Copy the contents of its dist directory into web/ at the deployment root. Keep secrets on Vercel. Use a clean deployment directory with web/, api/index.ts, server/*.ts, db/*.sql, scripts/vercel-build.mjs, package.json, package-lock.json and vercel.json.

Run npm ci, npm run build, npm test and pwsh -NoProfile -File scripts/test-vercel.ps1 from this branch. The integration test uses a disposable PostgreSQL 17 Docker database. The hosted build uses a transaction for additive PostgreSQL schema updates. It does not copy the local catalog.

For an authorized release, deploy the clean directory with vercel deploy --project thien-long-ordering-web --prod --skip-domain --archive=tgz. Verify the build and public API before promoting the resulting deployment. Verify the public paths in the evidence after promotion.
