import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const root = new URL('../src/', import.meta.url);
const files = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['styles.css', 'text/css; charset=utf-8'],
  ['mark.svg', 'image/svg+xml'],
  ...['app', 'api', 'charts', 'demo', 'domain', 'runtime', 'screens', 'ui'].map(name => [
    name + '.mjs',
    'text/javascript; charset=utf-8',
  ]),
]);

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  const path = request.url?.split('?')[0];
  const filename = path === '/' ? 'index.html' : path?.slice(1);
  if (!files.has(filename)) {
    response.writeHead(404).end('File not found.');
    return;
  }

  try {
    const body = await readFile(new URL(filename, root));
    response.writeHead(200, {
      'Content-Type': files.get(filename),
      'Cache-Control': 'no-store',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch (error) {
    console.error(error);
    response.writeHead(500).end('Unable to read the source file.');
  }
});

server.once('error', error => {
  console.error('Could not start Quack Portal.', error.message);
  process.exitCode = 1;
});
const port=Number(process.env.PORT ?? 4173);
server.listen(port, '127.0.0.1', () => {
  console.log('Quack Portal is running at http://127.0.0.1:'+port+'/');
});
