const util = require('util');
const exec = util.promisify(require('child_process').exec);
const execFile = util.promisify(require('child_process').execFile);

const IMAGE_TAG = 'osrm-frontend:test-ci';
const CONTAINER_NAME = `osrm-frontend-test-${Date.now()}`;
jest.setTimeout(5 * 60 * 1000);

test('docker image serves the frontend with cache headers for versioned and unversioned assets', async () => {
  // Skip when Docker is unavailable (e.g. local dev without Docker).
  // CI always has Docker, so this test runs there automatically.
  try {
    await execFile('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 10000, killSignal: 'SIGKILL' });
  } catch (err) {
    console.warn('Skipping Docker integration test: Docker daemon not reachable');
    return;
  }

  // Build the image (allow larger stdout buffer)
  await exec(`docker build -f docker/Dockerfile -t ${IMAGE_TAG} .`, { timeout: 3 * 60 * 1000, maxBuffer: 10 * 1024 * 1024 });

  // Run detached with random host port published for exposed ports, as restricted
  // as the image supports: no root user, no capabilities, no writable files but /tmp
  const { stdout: runOut } = await exec(
    `docker run -d -P --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -e OSRM_ZOOM=7 --name ${CONTAINER_NAME} ${IMAGE_TAG}`
  );
  const containerId = runOut.trim();

  try {
    // Determine the mapped host port for container port 9966
    const { stdout: portOut } = await exec(`docker port ${containerId} 9966/tcp`);
    const m = portOut.trim().match(/:(\d+)$/);
    if (!m) throw new Error('Failed to determine mapped port from: ' + portOut);
    const port = m[1];

    // Poll the container until it serves HTTP 200 or timeout
    let ok = false;
    const maxAttempts = 30; // ~60s with 2s delay
    for (let i = 0; i < maxAttempts; i++) {
      try {
        const { stdout: code } = await exec(`curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:${port}/`);
        if ((code || '').trim() === '200') {
          ok = true;
          break;
        }
      } catch (e) {
        // ignore and retry
      }
      await new Promise(r => setTimeout(r, 2000));
    }

    expect(ok).toBe(true);

    const base = `http://127.0.0.1:${port}/`;
    const page = await fetch(base);
    expect(page.headers.get('cache-control')).toContain('no-store');
    const html = await page.text();
    const assets = html.match(/(?:bundle\.js|css\/[\w.-]+\.css)\?v=[a-f0-9]+/g);
    expect(assets).toEqual(expect.arrayContaining([
      expect.stringMatching(/^bundle\.js\?v=/), expect.stringMatching(/^css\/site\.css\?v=/)
    ]));
    const renderer = await fetch(base + 'vector.js');
    const [worker] = (await renderer.text()).match(/assets\/maplibre-gl-worker-[\w-]+\.js/);

    async function cacheControl(asset) {
      const response = await fetch(base + asset, { method: 'HEAD' });
      expect(response.status).toBe(200);
      return response.headers.get('cache-control');
    }

    expect(await cacheControl('config.json')).toContain('no-store');
    for (const asset of ['bundle.js', 'css/site.css', 'favicon.ico', 'vector.js?debug=1']) {
      expect(await cacheControl(asset)).toBe('no-cache');
    }
    for (const asset of [...assets, 'vector.js?v=123', 'vector.css?v=123', worker]) {
      expect(await cacheControl(asset)).toBe('public, max-age=31536000, immutable');
    }

    const { stdout: userId } = await exec(`docker exec ${containerId} id -u`);
    expect(userId.trim()).not.toBe('0');

    // The page must ask for the runtime configuration, and nginx must serve it
    expect(html).toContain('<meta name="osrm-environment" content="docker">');
    const config = await (await fetch(base + 'config.json')).json();
    expect(config).toMatchObject({ OSRM_ENVIRONMENT: 'docker', OSRM_ZOOM: 7 });

    // Verify the HEALTHCHECK eventually reports healthy.
    // Healthcheck config: start-period=5s, interval=5s, timeout=3s, retries=3.
    // The first check runs after start-period, so "healthy" should appear
    // within ~6s. We give it 20s to be safe.
    let healthy = false;
    const healthMaxAttempts = 7; // ~21s with 3s delay
    for (let i = 0; i < healthMaxAttempts; i++) {
      try {
        const { stdout: healthStatus } = await exec(
          `docker inspect --format='{{.State.Health.Status}}' ${containerId}`
        );
        const status = (healthStatus || '').trim();
        if (status === 'healthy') {
          healthy = true;
          break;
        }
        if (status === 'unhealthy') {
          // Don't keep waiting if it's already failed
          break;
        }
      } catch (e) {
        // ignore and retry
      }
      await new Promise(r => setTimeout(r, 3000));
    }

    expect(healthy).toBe(true);

    // A custom container command must not skip the runtime configuration. Without it, the
    // client would send waypoints to public routing servers.
    const shellContainerName = `${CONTAINER_NAME}-shell`;
    try {
      await execFile('docker', [
        'run', '-d', '--name', shellContainerName,
        '-e', 'OSRM_BACKEND=http://routing.internal:5000',
        IMAGE_TAG, 'sh', '-c', 'exec nginx -g "daemon off;"'
      ]);
      const { stdout: shellConfig } = await execFile('docker', [
        'exec', shellContainerName, 'sh', '-c',
        'for i in $(seq 30); do wget -q -O - http://127.0.0.1:9966/config.json && exit; sleep 1; done; exit 1'
      ]);
      expect(JSON.parse(shellConfig).OSRM_BACKEND).toBe('http://routing.internal:5000');
    } finally {
      try { await exec(`docker rm -f ${shellContainerName}`); } catch (e) {}
    }
  } finally {
    // Cleanup container and image
    try { await exec(`docker rm -f ${containerId}`); } catch (e) {}
    try { await exec(`docker rmi -f ${IMAGE_TAG}`); } catch (e) {}
  }
});
