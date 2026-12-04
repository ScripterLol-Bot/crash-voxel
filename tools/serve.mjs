import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../dist/', import.meta.url));
const argument = (name, fallback) => process.argv.find((item) => item.startsWith(name + '='))?.slice(name.length + 1) || fallback;
const port = Number(argument('--port', '5173'));
const host = argument('--host', '127.0.0.1');
const types = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'], ['.json', 'application/json'],
  ['.png', 'image/png'], ['.webp', 'image/webp'], ['.glb', 'model/gltf-binary'],
]);
createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    const path = resolve(directory, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    const subpath = relative(directory, path);
    if (subpath === '..' || subpath.startsWith('..' + sep)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    const file = await stat(path);
    if (!file.isFile()) throw new Error('Expected a static file');
    response.writeHead(200, {
      'Content-Type': types.get(extname(path)) || 'application/octet-stream',
      'Content-Length': file.size, 'Cache-Control': 'no-cache',
    });
    if (request.method === 'HEAD') response.end();
    else createReadStream(path).pipe(response);
  } catch {
    response.writeHead(404).end('Not found');
  }
}).listen(port, host, () => console.log('Faultline Flight is available at http://' + host + ':' + port + '/'));
