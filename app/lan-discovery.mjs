import dgram from 'node:dgram';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { knownModel } from './models.mjs';

const BAMBU_SSDP_ST = 'urn:bambulab-com:device:3dprinter:1';
const SSDP_MCAST = '239.255.255.250';
const SSDP_PORTS = [2021, 1900];

const MODEL_CODES = {
  'BL-P001': 'X1C',
  C11: 'P1P',
  C12: 'P1S',
  C13: 'X1E',
  N1: 'A1 mini',
  N2S: 'A1',
  N7: 'P2S',
  O1D: 'H2D',
  O1S: 'H2S',
  O1C: 'H2C',
};

function normalizeModel(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const upper = value.toUpperCase();
  return MODEL_CODES[upper] ?? knownModel(value) ?? value;
}

function extractHost(location, remoteAddress) {
  if (location) {
    try {
      const url = new URL(location);
      if (isIP(url.hostname)) return url.hostname;
    } catch {
      if (isIP(location.trim())) return location.trim();
    }
  }
  return isIP(remoteAddress ?? '') ? remoteAddress : null;
}

/**
 * Parse a Bambu Lab SSDP discovery packet into a normalized device descriptor.
 * Returns null if the message does not look like a Bambu 3D printer announcement.
 */
export function parseSsdpResponse(rawText, remoteAddress = '') {
  const text = String(rawText ?? '');
  if (!text) return null;
  const headers = {};
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key && value) headers[key] = value;
  }
  const target = (headers.st || headers.nt || '').toLowerCase();
  const hasBambuHeaders = Boolean(headers['devname.bambu.com'] || headers['devmodel.bambu.com'] || target.includes('bambulab'));
  if (!hasBambuHeaders) return null;

  const serialRaw = headers.usn || '';
  const serialMatch = /^([A-Z0-9]{6,32})$/i.exec(serialRaw) ?? /([A-Z0-9]{6,32})/i.exec(serialRaw);
  const serial = serialMatch ? serialMatch[1].toUpperCase() : null;
  const host = extractHost(headers.location, remoteAddress);
  if (!host || !serial) return null;

  return {
    host,
    serial,
    name: headers['devname.bambu.com'] || serial,
    model: normalizeModel(headers['devmodel.bambu.com']),
    version: headers['devversion.bambu.com'] || null,
    connectMode: headers['devconnect.bambu.com'] || null,
  };
}

function buildSearchPacket(port) {
  return Buffer.from([
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_MCAST}:${port}`,
    'MAN: "ssdp:discover"',
    'MX: 2',
    `ST: ${BAMBU_SSDP_ST}`,
    '',
    '',
  ].join('\r\n'), 'ascii');
}

function ipv4Interfaces() {
  const addresses = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        addresses.push(entry.address);
      }
    }
  }
  return addresses;
}

/**
 * Probe the local network for Bambu Lab printers using UDP SSDP (ports 2021 / 1900).
 */
export async function discoverLanPrinters({
  timeoutMs = 2200,
  createSocketImpl = (type) => dgram.createSocket({ type, reuseAddr: true }),
  interfaces = ipv4Interfaces(),
} = {}) {
  const found = new Map();
  const sockets = [];

  function handleMessage(bytes, rinfo) {
    const parsed = parseSsdpResponse(bytes.toString('utf8'), rinfo?.address);
    if (parsed && !found.has(parsed.serial)) {
      found.set(parsed.serial, parsed);
    }
  }

  function openSocket(bindPort, bindAddress) {
    return new Promise((resolve) => {
      let socket;
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        socket = createSocketImpl('udp4');
      } catch {
        done(null);
        return;
      }
      sockets.push(socket);
      socket.on('message', handleMessage);
      socket.on('error', () => {
        try {
          socket.close();
        } catch {
          // Ignore close error.
        }
        done(null);
      });
      const onBound = () => {
        try {
          socket.setBroadcast(true);
          if (bindAddress && typeof socket.setMulticastInterface === 'function') {
            socket.setMulticastInterface(bindAddress);
          }
          if (bindPort === 2021) {
            try {
              socket.addMembership(SSDP_MCAST, bindAddress || undefined);
            } catch {
              // Multicast group membership can fail on restricted adapters; unicast responses still arrive.
            }
          }
        } catch {
          // Ignore optional socket flags.
        }
        done(socket);
      };
      if (bindAddress) socket.bind(bindPort, bindAddress, onBound);
      else socket.bind(bindPort, onBound);
    });
  }

  try {
    const passive = await openSocket(2021);
    const interfaceSockets = await Promise.all(
      (interfaces.length ? interfaces : [undefined]).map((addr) => openSocket(0, addr)),
    );
    const probeSockets = [...interfaceSockets, passive].filter(Boolean);
    for (const sock of probeSockets) {
      for (const port of SSDP_PORTS) {
        try {
          sock.send(buildSearchPacket(port), port, SSDP_MCAST);
        } catch {
          // Ignore individual send failures when interface lacks multicast routing.
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, timeoutMs));
    return [...found.values()];
  } finally {
    for (const sock of sockets) {
      try {
        sock.close();
      } catch {
        // Ignore already-closed socket.
      }
    }
  }
}
