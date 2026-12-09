import { lookup } from "node:dns/promises";
import https from "node:https";

// Temporary public service-health probe. Fixed public destinations only;
// no credentials, customer data or order creation requests are sent.
const targets = [
  { hostname: "xapi.ozon.ru", path: "/oauth/token" },
  { hostname: "api-delivery.ozon.ru", path: "/v1/delivery-point/list" }
];
let cached = null;
let pending = null;

function probeAddress(target, address) {
  return new Promise(resolve => {
    const started = Date.now();
    const result = { address: address.address, family: address.family, tcp: false, tls: false };
    let finished = false;
    const finish = extra => {
      if (finished) return;
      finished = true;
      resolve({ ...result, ...extra, elapsed_ms: Date.now() - started });
    };
    const request = https.request({
      hostname: address.address, port: 443, servername: target.hostname,
      path: target.path, method: "POST", agent: false,
      headers: { Host: target.hostname, "Content-Type": "application/json", "Content-Length": 2 },
      rejectUnauthorized: true
    }, response => {
      response.resume();
      finish({ http_status: response.statusCode });
    });
    request.on("socket", socket => {
      socket.once("connect", () => { result.tcp = true; });
      socket.once("secureConnect", () => { result.tls = true; });
    });
    const deadline = setTimeout(() => request.destroy(Object.assign(new Error("Probe timeout"), { code: "PROBE_TIMEOUT" })), 6000);
    request.once("error", error => finish({ error: error.code || error.name }));
    request.once("close", () => clearTimeout(deadline));
    request.end("{}");
  });
}

async function probeTarget(target) {
  let addresses;
  try { addresses = await lookup(target.hostname, { all: true, verbatim: true }); }
  catch (error) { return { hostname: target.hostname, dns_error: error.code || error.name }; }
  return {
    hostname: target.hostname,
    connections: await Promise.all(addresses.slice(0, 4).map(address => probeAddress(target, address)))
  };
}

export async function getOzonConnectivity() {
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  if (!pending) pending = Promise.all(targets.map(probeTarget)).then(results => {
    const value = { checked_at: new Date().toISOString(), credentials_sent: false, targets: results };
    cached = { at: Date.now(), value };
    return value;
  }).finally(() => { pending = null; });
  return pending;
}
