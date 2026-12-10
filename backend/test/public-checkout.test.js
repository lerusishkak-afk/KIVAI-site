import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";

const source = await readFile(new URL("../../calendar/checkout.js",import.meta.url),"utf8");
const helper = await readFile(new URL("../../calendar/request-test/catalog.js",import.meta.url),"utf8");
const uuid = "11111111-2222-4333-8444-555555555555";
const point = {id:"6910",address:"Россия, Санкт-Петербург, Московский проспект, 173",search:"санкт петербург московский 173"};
function page(search = "", denied = false, fallback = false) {
  const elements = new Map(), stored = new Map(), loads=[];
  const element = id => {
    if(!elements.has(id))elements.set(id,{hidden:false,disabled:false,value:"",textContent:"",children:[],handlers:{},
      addEventListener(type,fn){this.handlers[type]=fn;},replaceChildren(){this.children=[];},append(el){this.children.push(el);},
      setAttribute(){},scrollIntoView(){},style:{}});
    return elements.get(id);
  };
  const window={location:{search,href:"https://kivaiprod.ru/calendar/",origin:"https://kivaiprod.ru"},
    crypto:{...(fallback?{}:{randomUUID:()=>uuid}),getRandomValues:array=>array.fill(1)},
    localStorage:{getItem:key=>{if(denied)throw new Error("denied");return stored.get(key);},setItem:(key,value)=>{if(denied)throw new Error("denied");stored.set(key,value);}},
    fflate:{gunzipSync(){}},addEventListener(){}};
  const context=vm.createContext({window,document:{getElementById:element,createElement:()=>({handlers:{},addEventListener(type,fn){this.handlers[type]=fn;},setAttribute(){}})},URL,URLSearchParams,Uint8Array,TextDecoder,AbortController,setTimeout,clearTimeout,fetch:()=>{throw new Error("Unexpected API request");}});
  vm.runInContext(helper,context);
  window.KivaiCatalog={...window.KivaiCatalog,load:async options=>{loads.push(options.manifestUrl);return {points:[point],updatedAt:"2026-12-09T19:40:23Z"};}};
  stored.set("kivaiCalendarPendingOrder","KIVAI-"+uuid.toUpperCase());
  vm.runInContext(source,context);
  return {element,stored,loads,window};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test("the buyer selects a same-origin Ozon point and cannot continue until both consents are checked",async()=>{
  const p=page();await settle();
  assert.deepEqual(p.loads,["./request-test/data/manifest.json"]);
  p.element("point-query").value="Московский 173";
  p.element("point-query").handlers.input();
  p.element("results").children[0].handlers.click();
  p.element("name").value="Анна Тестовая";
  p.element("phone").value="+79990000001";
  p.element("email").value="anna@example.com";
  const submit=()=>p.element("request-form").handlers.submit({preventDefault(){}});
  submit();assert.equal(p.element("confirmation-frame").src,undefined);
  p.element("terms").checked=true;p.element("data-consent").checked=true;
  submit();
  const url=new URL(p.element("confirmation-frame").src);
  assert.equal(url.origin,"https://forms.yandex.ru");
  assert.equal(url.searchParams.get("pickup_id"),point.id);
  assert.equal(url.searchParams.get("pickup_address"),point.address);
  assert.equal(url.searchParams.get("terms_accepted"),"True");
  assert.equal(url.searchParams.get("data_consent"),"True");
  assert.equal(url.searchParams.get("order_number"),"KIVAI-"+uuid.toUpperCase());
  assert.equal(p.element("request-form").hidden,true);
});

test("the payment return renders immediately without API/catalog reads or a paid-state write",()=>{
  for(const denied of [false,true]){
    const p=page("?payment=success",denied);
    assert.equal(p.element("checkout").hidden,true);
    assert.equal(p.element("payment-return").hidden,false);
    assert.deepEqual(p.loads,[]);
    assert.deepEqual([...p.stored.keys()],["kivaiCalendarPendingOrder"]);
  }
});

test("browsers without randomUUID still produce a version-4 UUID accepted by the form import",()=>{
  const p=page("?payment=success",false,true);
  assert.match(p.window.KivaiCatalog.makeOrderNumber(),/^KIVAI-[A-F0-9]{8}-[A-F0-9]{4}-4[A-F0-9]{3}-[89AB][A-F0-9]{3}-[A-F0-9]{12}$/);
});

test("the published page retains product, price and legal links while removing the old API checkout",async()=>{
  const html=await readFile(new URL("../../calendar/index.html",import.meta.url),"utf8");
  assert.match(html,/stormborn-calendar\.webp/);
  assert.match(html,/2 300 ₽/);
  assert.match(html,/id="terms"/);assert.match(html,/id="data-consent"/);
  assert.match(html,/checkout\.js\?v=public-checkout-1/);
  assert.doesNotMatch(html,/<script[^>]+(?:src="\.\/app\.js|network\.js|vue-)/);
  assert.doesNotMatch(html,/v-cloak|\{\{|Проверяем наличие|KIVAI-TEST/);
});
