import './build-frontend.mjs';
if (process.env.VERCEL_ENV === 'production') {
  await import('./migrate-neon.mjs');
}
