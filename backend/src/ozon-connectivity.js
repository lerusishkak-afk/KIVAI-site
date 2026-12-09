import { lookup } from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import { execFile } from "node:child_process";

// Temporary public service-health probe. Fixed public destinations only;
// no credentials, customer data or order creation requests are sent.
const targets = [
  { hostname: "xapi.ozon.ru", path: "/oauth/token" },
  { hostname: "api-delivery.ozon.ru", path: "/v1/delivery-point/list" },
  { hostname: "s3.twcstorage.ru", path: "/", control: true },
  { hostname: "nodejs.org", path: "/", control: true }
];
let cached = null;
let pending = null;

function probeTcp80(address) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host: address.address, port: 80 });
    let finished = false;
    const finish = result => { if (!finished) { finished = true; socket.destroy(); resolve(result); } };
    socket.setTimeout(5000, () => finish({ ok: false, error: "TCP_TIMEOUT" }));
    socket.once("connect", () => finish({ ok: true }));
    socket.once("error", error => finish({ ok: false, error: error.code }));
  });
}

function probeCurl(target) {
  return new Promise(resolve => {
    execFile("curl", ["--silent", "--output", "/dev/null", "--write-out", "%{http_code} %{remote_ip} %{time_connect}", "--connect-timeout", "6", "--max-time", "8", "--request", "POST", "--header", "Content-Type: application/json", "--data", "{}", `https://${target.hostname}${target.path}`], { timeout: 9000 }, (error, stdout) => {
      const [status, address, connectSeconds] = String(stdout || "").trim().split(/\s+/);
      resolve({ available: error?.code !== "ENOENT", error: error?.code || null,
        http_status: Number(status) || null, address: address || null, connect_seconds: Number(connectSeconds) || 0 });
    });
  });
}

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
    control: Boolean(target.control),
    connections: await Promise.all(addresses.slice(0, 4).map(async address => ({
      ...await probeAddress(target, address), tcp_80: await probeTcp80(address)
    }))),
    curl: await probeCurl(target)
  };
}

export async function getOzonConnectivity() {
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  if (!pending) pending = Promise.all(targets.map(probeTarget)).then(results => {
    const value = { checked_at: new Date().toISOString(), credentials_sent: false,
      node_version: process.version,
      proxy_configured: Object.fromEntries(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy", "NODE_USE_ENV_PROXY"].map(key => [key, Boolean(process.env[key])])),
      targets: results };
    cached = { at: Date.now(), value };
    return value;
  }).finally(() => { pending = null; });
  return pending;
}
