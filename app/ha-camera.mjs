const imageTypes = new Set(['image/jpeg', 'image/png']);

export function cameraEntities(env = process.env) {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(env.HA_PRINT_CAMERAS || '{}'))
      .filter(([, entity]) => typeof entity === 'string' && /^camera\.[a-z0-9_]+$/.test(entity)));
  } catch {
    return {};
  }
}

export async function cameraFrame(printerId, env = process.env, request = fetch) {
  try {
    const cameras = cameraEntities(env);
    const entity = Object.hasOwn(cameras, printerId) ? cameras[printerId] : null;
    if (!env.HA_URL || !env.HA_TOKEN || !entity) return null;
    const response = await request(new URL('/api/camera_proxy/' + entity, env.HA_URL), {
      headers: { Authorization: 'Bearer ' + env.HA_TOKEN },
      redirect: 'error', signal: AbortSignal.timeout(7000),
    });
    const type = response.headers.get('content-type')?.split(';')[0];
    if (!response.ok || !imageTypes.has(type)) {
      await response.body?.cancel();
      return null;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length ? { type, bytes } : null;
  } catch {
    return null;
  }
}
