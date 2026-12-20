import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { createHash, webcrypto } from "node:crypto";

const source = await readFile(new URL("../../calendar/request-test/catalog.js", import.meta.url), "utf8");
const window = { location: { href: "https://kivaiprod.ru/calendar/request-test/", origin: "https://kivaiprod.ru" }, crypto: webcrypto };
vm.runInNewContext(source, { window, URL, TextDecoder, AbortController, setTimeout, clearTimeout });
const catalog = window.KivaiCatalog;

test("Russian phone entry and full-number paste do not duplicate the country prefix", () => {
  for (const [input, expected] of [["", ""], ["9", "+79"], ["89991234567", "+79991234567"],
    ["+7 (999) 123-45-67", "+79991234567"], ["+7+70000000000", "+70000000000"], ["+70000000000", "+70000000000"]]) {
    assert.equal(catalog.phoneValue(input), expected);
  }
});

test("point search matches city, street prefixes, hyphens and ё, with at most ten real rows", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: String(i+1), address: `Санкт-Петербург, Зелёная улица, ${i+1}`, search: catalog.normalize(`Санкт-Петербург, Зелёная улица, ${i+1}`) }));
  assert.equal(catalog.search(rows, "СПб, зеленая").length, 10);
  assert.equal(catalog.search(rows, "Несуществующий адрес").length, 0);
  assert.equal(catalog.search(rows, "с").length, 0);
});

test("catalog loading only requests same-origin static files and verifies their checksum", async () => {
  const packed = gzipSync(JSON.stringify([["123", "Адрес из Ozon", 59.9, 30.3]]));
  const hash = createHash("sha256").update(packed).digest("hex");
  const filename = `points-01-${hash.slice(0,12)}.json.gz`;
  const requested = [];
  const result = await catalog.load({
    manifestUrl: "./data/manifest.json", decompress: gunzipSync,
    fetchImpl: async url => {
      requested.push(url);
      return url.endsWith("manifest.json") ? Response.json({ version:1, source:"ozon-delivery-api", count:1,
        updated_at:"2026-12-10T12:00:00Z", chunks:[{file:filename,sha256:hash,count:1}] }) : new Response(packed);
    }
  });
  assert.equal(result.points[0].id, "123");
  assert.equal(result.points[0].address, "Адрес из Ozon");
  assert.equal(requested.length,2);
  assert.ok(requested.every(url => new URL(url).origin === "https://kivaiprod.ru" && !new URL(url).pathname.startsWith("/api/")));
});

test("an external catalog origin is rejected before making any request", async () => {
  await assert.rejects(catalog.load({ manifestUrl:"https://api.kivaiprod.ru/catalog", fetchImpl:()=>assert.fail("Network request"),decompress:gunzipSync }));
});

test("the hosted form receives the selected Ozon ID and complete address unchanged", () => {
  const selected = { id:"123456", address:"Россия, Санкт-Петербург, Зелёная улица, 1" };
  const url = new URL(catalog.formUrl({ customer:{name:"Тест Проверки",phone:"+70000000000",email:"test@example.com"},
    point:selected, orderNumber:"KIVAI-TEST-ABC-123", updatedAt:"2026-12-10T12:00:00Z",termsAccepted:true,dataConsent:true }));
  assert.equal(url.origin,"https://forms.yandex.ru");
  assert.equal(url.searchParams.get("iframe"),"1");
  assert.equal(url.searchParams.get("pickup_id"),selected.id);
  assert.equal(url.searchParams.get("pickup_address"),selected.address);
  assert.equal(url.searchParams.get("customer_phone"),"+70000000000");
  assert.equal(url.searchParams.get("terms_accepted"),"True");
  assert.equal(url.searchParams.get("data_consent"),"True");
});

test("a request cannot be prepared without both consents explicitly checked", () => {
  for(const consents of [{}, {termsAccepted:true}, {dataConsent:true}, {termsAccepted:"true",dataConsent:true}]) {
    assert.throws(()=>catalog.formUrl({customer:{name:"Тест",phone:"+70000000000",email:"test@example.com"},
      point:{id:"123",address:"Адрес"},orderNumber:"KIVAI-TEST-ABC-123",updatedAt:"2026-12-10T12:00:00Z",...consents}));
  }
});
