import { once } from 'node:events';
import { createServer } from 'node:http';
import { createConnection, isIP } from 'node:net';
import { evidenceTargetUrl, matchesEvidencePeer, publicEvidenceAddresses } from './static-audit-evidence.mjs';

async function dial(addresses, deadline) {
  for (const address of addresses.slice(0,4)) {
    deadline.throwIfAborted();
    const socket = createConnection({host:address, port:443, family:isIP(address), signal:deadline, timeout:2500});
    socket.once('timeout', () => socket.destroy(new Error('Evidence connection timed out')));
    try {
      await once(socket,'connect');
      socket.setTimeout(0);
      if (!matchesEvidencePeer(address,socket.remoteAddress)) throw new Error('Unexpected evidence peer');
      return socket;
    } catch (error) {
      socket.destroy();
      if (error.message === 'Unexpected evidence peer') throw error;
    }
  }
  throw new Error('Evidence destination unavailable');
}

// Loopback-only fixture for browser verification. Production also needs browser-level network isolation.
export async function startEvidenceProxy({resolve} = {}) {
  const connections = [];
  const denied = [];
  const clients = new Set();
  const deadline = new AbortController();
  const signal = AbortSignal.any([deadline.signal,AbortSignal.timeout(45000)]);
  let bytes = 0;
  const server = createServer({headersTimeout:5000, requestTimeout:5000, maxHeaderSize:4096}, (_request, response) => {
    response.writeHead(403,{Connection:'close'}).end();
  });
  server.maxConnections = 48;
  server.on('connection', socket => {
    clients.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => clients.delete(socket));
  });
  server.on('connect', async (request, client, head) => {
    let hostname;
    let upstream;
    try {
      if (!/^[a-zA-Z0-9.-]{1,253}:443$/.test(request.url??'') || connections.length+denied.length>=180) {
        throw new Error('Unsupported evidence tunnel');
      }
      hostname = evidenceTargetUrl('https://'+request.url+'/').hostname;
      const addresses = await publicEvidenceAddresses(hostname,signal,resolve);
      if (client.destroyed) return;
      upstream = await dial(addresses,signal);
      if (client.destroyed) { upstream.destroy(); return; }
      connections.push({hostname,address:upstream.remoteAddress});
      client.once('close', () => upstream.destroy());
      upstream.once('close', () => client.destroy());
      upstream.once('error', () => client.destroy());
      const meter = chunk => {
        bytes += chunk.length;
        if (bytes>32*1024*1024) deadline.abort();
      };
      upstream.on('data',meter);
      client.on('data',meter);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) { meter(head); upstream.write(head); }
      client.pipe(upstream).pipe(client);
    } catch {
      if (denied.length<180) denied.push(hostname??'invalid-authority');
      upstream?.destroy();
      if (!client.destroyed) client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return {url:'http://127.0.0.1:'+server.address().port, connections, denied, async close() {
    deadline.abort();
    for (const socket of clients) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  }};
}
