(() => {
  const $ = id => document.getElementById(id);
  if (new URLSearchParams(window.location.search).get("payment") === "success") {
    $("checkout").hidden = true;
    $("payment-return").hidden = false;
    let number = "";
    try { number = window.localStorage.getItem("kivaiCalendarPendingOrder") || ""; } catch (_) {}
    if (/^KIVAI-(?!TEST-)[A-Z0-9-]{8,}$/i.test(number)) {
      $("success-order").textContent = number;
      $("success-order-row").hidden = false;
    }
    // A redirect is a receipt screen only, never proof of payment.
    return;
  }
  let catalog = null, selected = null, busy = false;
  function search() {
    $("results").replaceChildren();
    if (!catalog) return;
    const points = window.KivaiCatalog.search(catalog.points, $("point-query").value);
    for (const point of points) {
      const button = document.createElement("button");
      button.type="button"; button.className="dropdown-option"; button.setAttribute("role","option");
      button.textContent=point.address;
      button.addEventListener("click",()=>{
        selected=point; $("results").replaceChildren(); $("selected").textContent=point.address;
        $("selected").hidden=false; $("continue").disabled=false; $("notice").textContent="";
      });
      $("results").append(button);
    }
    if (!points.length && $("point-query").value.trim().length>=2) $("results").textContent="Ничего не найдено. Уточните город и улицу.";
  }
  async function load() {
    if(busy) return; busy=true; $("retry").hidden=true;
    $("catalog-status").hidden=false;
    $("catalog-status").textContent="Загружаем пункты Ozon…";
    try {
      catalog=await window.KivaiCatalog.load({manifestUrl:"./request-test/data/manifest.json",decompress:window.fflate.gunzipSync});
      $("catalog-status").textContent="";
      $("catalog-status").hidden=true;
      $("point-query").disabled=false; search();
    } catch(error) {
      $("catalog-status").textContent="Не удалось загрузить пункты Ozon. Повторите загрузку.";
      $("retry").hidden=false;
    } finally {busy=false;}
  }
  $("retry").addEventListener("click",load);
  $("point-query").addEventListener("input",()=>{
    selected=null; $("selected").hidden=true; $("continue").disabled=true; search();
  });
  $("phone").addEventListener("input",()=>{
    $("phone").value=window.KivaiCatalog.phoneValue($("phone").value);
  });
  $("phone").addEventListener("paste",event=>{
    const text=event.clipboardData?.getData("text")||"";
    if(text.replace(/\D/g,"").length>=10){event.preventDefault();$("phone").value=window.KivaiCatalog.phoneValue(text);}
  });
  $("request-form").addEventListener("submit",event=>{
    event.preventDefault();
    if($("request-form").hidden)return;
    if(!selected||!catalog){$("notice").textContent="Выберите пункт из списка Ozon.";return;}
    if(!/^\+7\d{10}$/.test($("phone").value)){$("notice").textContent="Введите российский номер телефона целиком.";return;}
    if(!$("terms").checked||!$("data-consent").checked){$("notice").textContent="Подтвердите условия продажи и согласие на обработку данных.";return;}
    const orderNumber=window.KivaiCatalog.makeOrderNumber();
    const url=window.KivaiCatalog.formUrl({customer:{name:$("name").value.trim(),phone:$("phone").value,email:$("email").value.trim()},point:selected,orderNumber,updatedAt:catalog.updatedAt,termsAccepted:$("terms").checked,dataConsent:$("data-consent").checked});
    // The existing payment provider returns to /calendar/. Keep the new request
    // reference there, rather than displaying a previous checkout's number.
    // This local reference does not confirm a payment or reserve inventory.
    try {window.localStorage.setItem("kivaiCalendarPendingOrder",orderNumber);}catch(_){}
    // Keep the buyer on KIVAI. The hosted form saves the request inside the
    // iframe and displays its own durable-save confirmation there. No parent
    // payment button is enabled based merely on a click or iframe load event.
    $("request-summary").textContent=[$("name").value.trim(),$("phone").value,$("email").value.trim(),selected.address].join("\n");
    $("request-form").hidden=true;
    $("point-query").disabled=true;
    $("results").replaceChildren();
    $("confirmation").hidden=false;
    $("confirmation-frame").src=url;
    $("confirmation").scrollIntoView({block:"start",behavior:"smooth"});
  });
  // Official embed protocol: resize only. Neither height nor load is evidence
  // that the request has been saved. Payment is offered by the hosted form only
  // after its server has accepted the submission.
  window.addEventListener("message",event=>{
    const frame=$("confirmation-frame");
    if(event.origin!=="https://forms.yandex.ru"||event.source!==frame.contentWindow)return;
    try {
      const data=typeof event.data==="string"?JSON.parse(event.data):event.data;
      const height=Number(data?.["iframe-height"]);
      if(Number.isFinite(height)&&height>=100&&height<=1600)frame.style.height=`${Math.ceil(height)}px`;
    }catch(_){}
  });
  void load();
})();
