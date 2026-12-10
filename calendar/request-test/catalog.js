/* Searches the official Ozon snapshot using same-origin website files only. */
(() => {
  const normalize = value => String(value || "").toLocaleLowerCase("ru-RU")
    .replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim()
    .replace(/\bspb\b/g, "санкт петербург");

  function search(points, query, limit = 10) {
    const text = normalize(query).replace(/^спб(?= |$)/, "санкт петербург").replace(/^мск(?= |$)/, "москва");
    if (text.length < 2) return [];
    const tokens = text.split(/\s+/);
    const found = [];
    for (const point of points) {
      if (tokens.every(token => point.search.includes(token))) found.push(point);
      if (found.length === Math.min(10, Math.max(1, limit))) break;
    }
    return found;
  }

  async function load({ manifestUrl, fetchImpl = (...args) => fetch(...args), decompress, onProgress = () => {} }) {
    const manifestAddress = new URL(manifestUrl, window.location.href);
    if (manifestAddress.origin !== window.location.origin) throw new Error("Catalog must be on the website");
    async function read(url, compressed) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60_000);
      try {
        const response = await fetchImpl(url, { signal: controller.signal, cache: compressed ? "force-cache" : "no-cache" });
        if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
        return compressed ? new Uint8Array(await response.arrayBuffer()) : await response.json();
      } finally { clearTimeout(timer); }
    }
    const manifest = await read(manifestAddress.href, false);
    if (manifest.version !== 1 || manifest.source !== "ozon-delivery-api" || !Number.isFinite(Date.parse(manifest.updated_at))
      || !Array.isArray(manifest.chunks) || !manifest.chunks.length || manifest.chunks.length > 100
      || !Number.isInteger(manifest.count) || manifest.count < 1 || manifest.count > 200_000) throw new Error("Invalid catalog manifest");
    const points = [], ids = new Set();
    let index = 0;
    async function worker() {
      while (index < manifest.chunks.length) {
        const item = manifest.chunks[index++];
        if (!/^points-\d{2}-[0-9a-f]{12}\.json\.gz$/.test(item.file)) throw new Error("Invalid catalog filename");
        const bytes = await read(new URL(item.file, manifestAddress).href, true);
        if (window.crypto?.subtle) {
          const hash = [...new Uint8Array(await window.crypto.subtle.digest("SHA-256", bytes))].map(x => x.toString(16).padStart(2,"0")).join("");
          if (hash !== item.sha256) throw new Error("Catalog integrity check failed");
        }
        const chunk = JSON.parse(new TextDecoder().decode(decompress(bytes)));
        if (!Array.isArray(chunk) || chunk.length !== item.count) throw new Error("Incomplete catalog file");
        for (const row of chunk) {
          if (!Array.isArray(row) || !/^\d+$/.test(row[0]) || typeof row[1] !== "string" || !row[1]
            || !Number.isFinite(row[2]) || !Number.isFinite(row[3]) || ids.has(row[0])) throw new Error("Invalid Ozon point");
          ids.add(row[0]);
          points.push({ id: row[0], address: row[1], lat: row[2], lng: row[3], search: normalize(row[1]) });
        }
        onProgress(points.length, manifest.count);
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, manifest.chunks.length) }, worker));
    if (points.length !== manifest.count) throw new Error("Incomplete Ozon catalog");
    points.sort((a,b) => a.id.localeCompare(b.id, "en", { numeric: true }));
    return { points, updatedAt: manifest.updated_at };
  }

  function formUrl({ customer, point, orderNumber, updatedAt, termsAccepted, dataConsent }) {
    if (termsAccepted !== true || dataConsent !== true) throw new Error("Подтвердите условия продажи и согласие на обработку данных.");
    if (!point?.id || !point?.address || !/^KIVAI-(?:TEST-)?[A-Z0-9-]+$/.test(orderNumber)) throw new Error("Invalid order");
    const url = new URL("https://forms.yandex.ru/u/6b1acdb990290280bc7604ec/");
    url.searchParams.set("iframe", "1");
    for (const [key,value] of Object.entries({ customer_name:customer.name, customer_phone:customer.phone,
      customer_email:customer.email, pickup_id:point.id, pickup_address:point.address,
      order_number:orderNumber, catalog_updated_at:updatedAt,
      terms_accepted:"True", data_consent:"True" })) url.searchParams.set(key, value);
    return url.href;
  }
  function makeOrderNumber() {
    if (window.crypto.randomUUID) return "KIVAI-" + window.crypto.randomUUID().toUpperCase();
    const bytes = window.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
    return "KIVAI-" + [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-").toUpperCase();
  }
  function phoneValue(value) {
    let raw = String(value || "");
    if (raw.lastIndexOf("+") > 0) raw = raw.slice(raw.lastIndexOf("+"));
    let digits = raw.replace(/\D/g, "");
    if (digits.startsWith("8")) digits = "7" + digits.slice(1);
    if (digits && !digits.startsWith("7")) digits = "7" + digits;
    return digits ? "+" + digits.slice(0, 11) : "";
  }
  window.KivaiCatalog = Object.freeze({ normalize, search, load, formUrl, phoneValue, makeOrderNumber });
})();
