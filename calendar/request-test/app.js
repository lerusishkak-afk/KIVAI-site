(() => {
  const $ = id => document.getElementById(id);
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
        selected=point; $("results").replaceChildren(); $("selected").textContent=`Выбран: ${point.address} · ID Ozon: ${point.id}`;
        $("selected").hidden=false; $("continue").disabled=false; $("notice").textContent="";
      });
      $("results").append(button);
    }
    if (!points.length && $("point-query").value.trim().length>=2) $("results").textContent="Ничего не найдено. Уточните город и улицу.";
  }
  async function load() {
    if(busy) return; busy=true; $("retry").hidden=true;
    try {
      catalog=await window.KivaiCatalog.load({manifestUrl:"./data/manifest.json",decompress:window.fflate.gunzipSync,
        onProgress:(count,total)=>{$("catalog-status").textContent=`Загружаем справочник Ozon: ${count.toLocaleString("ru-RU")} из ${total.toLocaleString("ru-RU")}`;}});
      const date=new Date(catalog.updatedAt).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"});
      $("catalog-status").textContent=`Пунктов Ozon: ${catalog.points.length.toLocaleString("ru-RU")}. Выгрузка: ${date} МСК. Поиск работает по файлам этого сайта.`;
      $("point-query").disabled=false; search();
    } catch(error) {
      $("catalog-status").textContent="Не удалось загрузить справочник с сайта. Повторите загрузку.";
      $("retry").hidden=false;
    } finally {busy=false;}
  }
  $("retry").addEventListener("click",load);
  $("point-query").addEventListener("input",search);
  $("phone").addEventListener("input",()=>{
    $("phone").value=window.KivaiCatalog.phoneValue($("phone").value);
  });
  $("phone").addEventListener("paste",event=>{
    const text=event.clipboardData?.getData("text")||"";
    if(text.replace(/\D/g,"").length>=10){event.preventDefault();$("phone").value=window.KivaiCatalog.phoneValue(text);}
  });
  $("request-form").addEventListener("submit",event=>{
    event.preventDefault();
    if(!selected||!catalog){$("notice").textContent="Выберите пункт из списка Ozon.";return;}
    if(!/^\+7\d{10}$/.test($("phone").value)){$("notice").textContent="Введите российский номер телефона целиком.";return;}
    const orderNumber="KIVAI-TEST-"+(window.crypto.randomUUID?.()||`${Date.now().toString(36)}-${Math.random().toString(36).slice(2,12)}`).toUpperCase();
    const url=window.KivaiCatalog.formUrl({customer:{name:$("name").value.trim(),phone:$("phone").value,email:$("email").value.trim()},point:selected,orderNumber,updatedAt:catalog.updatedAt});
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
  void load();
})();
