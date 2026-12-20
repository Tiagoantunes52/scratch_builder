/**
 * Loads the real game in headless Firefox and fails if any shader doesn't
 * compile, or if anything logs an error. Unit tests can't see either.
 *
 *   npm run test:shaders
 *
 * Needs Firefox and geckodriver, on the PATH or in GECKODRIVER. It uses a
 * throwaway browser profile, so your own save isn't touched.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'vite';

const DRIVER_PORT = 4477;
/** Generous, for machines without a GPU (such as GitHub's), where WebGL runs on the CPU. */
const TIMEOUT_MS = 240_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function webdriver(method, path, body) {
  const res = await fetch(`http://127.0.0.1:${DRIVER_PORT}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const { value } = await res.json();
  if (value?.error) throw new Error(`${value.error}: ${value.message}`);
  return value;
}

/** Runs in the page: builds one of everything, draws it by day and night, then inspects every program. */
function inspect() {
  const game = window.__game;
  const { ctx } = game;
  const building = game.modules.find((m) => m.id === 'building');
  const { position } = ctx.services.get(window.__tokens.player);
  ctx.content.buildables.all().forEach((def, i) => {
    building.spawn({ uid: 9000 + i, def: def.id, x: position.x + i * 2.5 - 8, y: position.y + 1.5, z: position.z - 6, rot: 0, params: {}, cell: [900 + i, 900], edge: `check:${i}`, outward: [0, 0] });
  });
  // Everything in one frame, whether or not the camera would see it.
  const culled = [];
  ctx.scene.traverse((o) => {
    if (o.frustumCulled) culled.push(o);
    o.frustumCulled = false;
  });
  for (let i = 0; i < 3; i++) game.step(0.016);
  // Low leaves out the full-screen effects: medium and high each have shaders of their own.
  for (const level of ['medium', 'high']) {
    ctx.graphics.set(level);
    game.step(0.016);
  }
  for (const o of culled) o.frustumCulled = true;

  const gl = ctx.renderer.getContext();
  const programs = ctx.renderer.info.programs;
  const broken = programs
    .filter((p) => !gl.getProgramParameter(p.program, gl.LINK_STATUS))
    .map((p) => `${p.name || p.type}: ${gl.getProgramInfoLog(p.program)} ${gl.getAttachedShaders(p.program).map((s) => gl.getShaderInfoLog(s)).join(' ')}`);
  return { programs: programs.length, broken, glError: gl.getError(), log: window.__problems };
}

const server = await createServer({ server: { port: 0, open: false }, logLevel: 'error' });
await server.listen();
const driver = spawn(process.env.GECKODRIVER ?? 'geckodriver', ['--port', String(DRIVER_PORT)], { stdio: 'ignore' });
let driverError;
driver.on('error', (err) => (driverError = err));

const started = Date.now();
let session;
let failed = true;
try {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    if (driverError) throw new Error(`could not start geckodriver (${driverError.message}). Install it, or set GECKODRIVER to its path.`);
    if (await webdriver('GET', '/status').then((s) => s.ready, () => false)) break;
    if (Date.now() > deadline) throw new Error('geckodriver did not start');
    await sleep(200);
  }
  // With CHECK_WINDOW set, Firefox opens a real window (for a virtual display, where that's the only way to get WebGL).
  const options = { args: [...(process.env.CHECK_WINDOW ? [] : ['-headless']), '--width=480', '--height=360'], prefs: { 'webgl.force-enabled': true } };
  ({ sessionId: session } = await webdriver('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'firefox', 'moz:firefoxOptions': options } } }));
  const run = (script) => webdriver('POST', `/session/${session}/execute/sync`, { script, args: [] });

  if (!(await run("return !!document.createElement('canvas').getContext('webgl2')"))) throw new Error('this Firefox has no WebGL 2');
  // Small and starting at low quality to be quick; `inspect` then draws the other levels too.
  await webdriver('POST', `/session/${session}/url`, { url: `${server.resolvedUrls.local[0]}?seed=1234&quality=low&weather=storm` });
  await run(`window.__problems = [];
    const error = console.error;
    console.error = (...args) => { window.__problems.push(args.join(' ').slice(0, 600)); error(...args); };
    addEventListener('error', (e) => window.__problems.push(e.message));`);
  while (!(await run('return !!window.__game && window.__game.ctx.renderer.info.render.frame > 3'))) {
    if (Date.now() > deadline) {
      const state = await run(`const gl = document.createElement('canvas').getContext('webgl2');
        return { webgl: gl ? gl.getParameter(gl.RENDERER) : 'not available', screen: document.body.innerText.slice(0, 200), log: window.__problems }`);
      throw new Error(`the game did not start: ${JSON.stringify(state)}`);
    }
    await sleep(250);
  }
  const result = await run(`return (${inspect})()`);
  const problems = [...result.broken, ...result.log];
  if (result.glError) problems.push(`WebGL error ${result.glError}`);
  for (const p of problems) console.error(`✗ ${p}`);
  failed = problems.length > 0;
  if (!failed) console.log(`✓ ${result.programs} shader programs compiled, nothing logged (${Math.round((Date.now() - started) / 1000)} s)`);
} catch (err) {
  console.error(`✗ ${err.message}`);
} finally {
  if (session) await webdriver('DELETE', `/session/${session}`).catch(() => {});
  driver.kill();
  await server.close();
}
process.exit(failed ? 1 : 0);
