import assert from "node:assert/strict";
import test from "node:test";
import { S3Client } from "@aws-sdk/client-s3";

process.env.S3_BUCKET = "test-orders";
process.env.S3_ACCESS_KEY_ID = "test-key";
process.env.S3_SECRET_ACCESS_KEY = "test-secret";
const storage = await import("../src/storage.js");
const number = "KIVAI-TEST-11111111-2222-4333-8444-555555555555";
const input = {number, source:"yandex_forms", sourceAnswerId:"123", status:"unpaid_request", quantity:1,
  customerName:"Анна Тестовая", customerPhone:"+79990000001", customerEmail:"anna@example.com",
  pickupPoint:{id:"6910",address:"Адрес ПВЗ"},createdAt:new Date().toISOString()};

function fixture(t) {
  const objects = new Map([["state/stock.json", {version:1,orders:{}}]]);
  let fail = false;
  t.mock.method(S3Client.prototype, "send", async command => {
    const {Key,Body,IfNoneMatch} = command.input;
    switch(command.constructor.name) {
      case "GetObjectCommand":
        if(!objects.has(Key)) throw Object.assign(new Error("missing"),{name:"NoSuchKey"});
        return {Body:{transformToString:async()=>JSON.stringify(objects.get(Key))}};
      case "ListObjectsV2Command": return {Contents:[...objects.keys()].filter(key=>key.startsWith("orders/")).map(Key=>({Key}))};
      case "PutObjectCommand":
        if(IfNoneMatch === "*" && objects.has(Key)) throw Object.assign(new Error("exists"),{name:"PreconditionFailed"});
        if(Key === "state/stock.json" && fail) {fail=false;throw new Error("interrupted write");}
        objects.set(Key,JSON.parse(Body));return {};
      case "DeleteObjectCommand":objects.delete(Key);return {};
      default:throw new Error(command.constructor.name);
    }
  });
  return {objects,failNext:()=>{fail=true;}};
}

test("form requests do not reserve stock; only a separate payment confirmation does", async t => {
  fixture(t);
  await storage.importFormOrderRecord(input);
  assert.equal(await storage.countReservedCalendars(),0);
  await assert.rejects(storage.markOrderPaid(number),/номер платежа/);
  await storage.markOrderPaid(number,"PD-1");
  assert.equal(await storage.countReservedCalendars(),1);
  await storage.importFormOrderRecord(input);
  assert.equal((await storage.getOrder(number)).paymentId,"PD-1");
  assert.equal((await storage.getOrder(number)).status,"paid");
  await storage.recordOrderRefund(number,{payment_refunded:true});
  await storage.importFormOrderRecord(input);
  assert.equal((await storage.getOrder(number)).status,"refunded");
  assert.equal(await storage.countReservedCalendars(),0);
});

test("retries repair an interrupted index write without losing the saved request", async t => {
  const f=fixture(t);f.failNext();
  await assert.rejects(storage.importFormOrderRecord(input),/interrupted/);
  assert.equal((await storage.getOrder(number)).number,number);
  const retry=await storage.importFormOrderRecord(input);
  assert.equal(retry.existing,true);
  assert.equal(f.objects.get("state/stock.json").orders[number].status,"unpaid_request");
});

test("duplicate source answers and payment IDs cannot be assigned to different requests", async t => {
  fixture(t);
  await storage.importFormOrderRecord(input);
  const second={...input,number:number.replace("11111111","99999999")};
  await assert.rejects(storage.importFormOrderRecord(second),/ID ответа/);
  second.sourceAnswerId="456";
  await storage.importFormOrderRecord(second);
  await storage.markOrderPaid(number,"PD-1");
  await assert.rejects(storage.markOrderPaid(second.number,"PD-1"),/другим заказом/);
  assert.equal((await storage.getOrder(second.number)).status,"unpaid_request");
});
