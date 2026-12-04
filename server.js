// Zero-dependency static server (clean URLs, gzip-free, safe path handling) for Hostinger Node.js web apps.
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, 'docs');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const monitor = require('./monitor/monitor');
http.createServer((req, res) => {
  if (monitor.handle(req, res)) return;
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  else if (!path.extname(p)) p += '.html';
  const f = path.normalize(path.join(ROOT, p));
  if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': TYPES['.html'] }); return fs.readFile(path.join(ROOT, '404.html'), (e, d) => res.end(d || 'Not found')); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=300' });
    res.end(data);
  });
}).listen(process.env.PORT || 3000, () => { console.log('listening'); monitor.start(); });
