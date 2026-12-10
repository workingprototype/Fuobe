// Used by start.bat: prints the first port from argv[2] (default 3000) that nothing is listening on, on any address or
// on this computer's own (127.0.0.1, where Fuobe listens unless it is opened to the network): on Windows, one can be
// taken while the other is free.
import net from "node:net";

const freeOn = (port, host) =>
  new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });
const free = async (port) => (await freeOn(port)) && (await freeOn(port, "127.0.0.1"));

let port = Number(process.argv[2]) || 3000;
while (!(await free(port))) port++;
console.log(port);
