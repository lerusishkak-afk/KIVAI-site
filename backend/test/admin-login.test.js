import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";

const source = await readFile(new URL("../../calendar/admin-test/app.js",import.meta.url),"utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));
function page(request, denied = false) {
  const elements = new Map(), saved = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id,{hidden:false,value:"test-password",handlers:{},addEventListener(type,fn){this.handlers[type]=fn;}});
    return elements.get(id);
  };
  element("dashboard").hidden = true;
  const storage = {
    getItem:key=>{if(denied)throw new Error("storage denied");return saved.get(key)||null;},
    setItem:(key,value)=>{if(denied)throw new Error("storage denied");saved.set(key,value);},
    removeItem:key=>saved.delete(key)
  };
  vm.runInContext(source,vm.createContext({window:{location:{hostname:"kivaiprod.ru"},KivaiNetwork:{createApiClient:()=>({request})}},
    document:{getElementById:element,addEventListener(){},querySelector:()=>null},sessionStorage:storage,AbortController,JSON,Date,console}));
  return {element,saved,submit:()=>element("auth-form").handlers.submit({preventDefault(){}})};
}

test("login shows progress and repeated clicks cannot issue concurrent authentication requests",async()=>{
  let release,calls=0;
  const fixture=page(async()=>{calls++;return await new Promise(resolve=>{release=resolve;});});
  fixture.submit();fixture.submit();
  assert.equal(calls,1);
  assert.equal(fixture.element("login-submit").disabled,true);
  assert.match(fixture.element("auth-error").textContent,/Соединяемся/);
  release({ok:true,status:200,json:async()=>({orders:[]})});
  await settle();
  assert.equal(fixture.element("dashboard").hidden,false);
  assert.equal(fixture.element("login-submit").disabled,false);
});

test("a connection failure is not presented as an incorrect password and allows retry",async()=>{
  const fixture=page(async()=>{throw new TypeError("Failed to fetch");});
  fixture.submit();await settle();
  assert.match(fixture.element("auth-error").textContent,/Пароль не удалось проверить/);
  assert.equal(fixture.element("dashboard").hidden,true);
  assert.equal(fixture.element("login-submit").disabled,false);
  assert.equal(fixture.element("admin-token").readOnly,false);
});

test("a real 401 displays the server's rejection instead of a connection message",async()=>{
  const fixture=page(async()=>({ok:false,status:401,json:async()=>({message:"Неверный пароль."})}));
  fixture.submit();await settle();
  assert.equal(fixture.element("auth-error").textContent,"Неверный пароль.");
  assert.equal(fixture.element("dashboard").hidden,true);
});

test("blocked session storage cannot prevent a successful login",async()=>{
  const fixture=page(async()=>({ok:true,status:200,json:async()=>({orders:[]})}),true);
  fixture.submit();await settle();
  assert.equal(fixture.element("dashboard").hidden,false);
  assert.equal(fixture.element("auth-panel").hidden,true);
});
