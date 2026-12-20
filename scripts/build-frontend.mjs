import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const revision = '938d4918695ac7c5af0383321a76c3bf0bcfe797';
const digest = '6d461b5261d3a4f714fed7f2e02f6b41473cc2622a5d73c7a64877145baf3432';
const url = 'https://codeload.github.com/Tutty-Lab/thien-long-frontend/tar.gz/' + revision;
const cwd = await mkdtemp(join(tmpdir(), 'thienlong-ui-'));
try {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw Error('Frontend archive HTTP ' + response.status);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(archive).digest('hex') !== digest) {
    throw Error('Unexpected frontend archive digest');
  }
  await writeFile(join(cwd, 'frontend.tar.gz'), archive);
  // Never pass database or admin bindings into the static frontend build.
  const env = { CI: 'true' };
  for (const key of ['PATH','HOME','TMP','TEMP','TMPDIR','SystemRoot','ComSpec','USERPROFILE','APPDATA','LOCALAPPDATA']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if(process.env.PUBLIC_CONTENT_ORIGIN)env.PUBLIC_CONTENT_ORIGIN=new URL(process.env.PUBLIC_CONTENT_ORIGIN).origin;
  const options = { cwd, env, stdio: 'inherit' };
  execFileSync('tar', ['-xzf','frontend.tar.gz','--strip-components=1'], options);
  function npm(...args) {
    if (process.platform === 'win32') execFileSync('cmd.exe', ['/d','/c','npm.cmd',...args], options);
    else execFileSync('npm', args, options);
  }
  npm('ci', '--no-audit', '--no-fund');
  npm('run', 'build');
  const dist = join(cwd, 'dist');
  for (const page of ['index.html','app.html','online-bestellen/index.html','speisekarte/index.html']) {
    await access(join(dist, page));
  }
  await cp(dist, 'web', { recursive: true });
  console.log('Built frontend', revision);
} finally {
  await rm(cwd, { recursive: true, force: true });
}
