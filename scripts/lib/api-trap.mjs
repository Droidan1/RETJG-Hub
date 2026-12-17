// Used by scripts/find-live-api-leaks.sh: counts every TCP connection to 127.0.0.1:8443, where Chrome is told
// api.retjghub.com lives, and drops it. The count goes to the file named on the command line after each one.
import net from 'node:net'; import fs from 'node:fs';
const out = process.argv[2]; let n = 0;
fs.writeFileSync(out, '0');
net.createServer(sock => { n++; fs.writeFileSync(out, String(n)); sock.destroy(); }).listen(8443, '127.0.0.1');
