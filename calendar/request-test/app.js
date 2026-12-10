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
  $("phone").addEventListener("focus",()=>{if(!$("phone").value)$("phone").value="+7";});
  $("phone").addEventListener("input",()=>{
    let digits=$("phone").value.replace(/\D/g,"");
    if(digits[0]==="8")digits="7"+digits.slice(1);
    if(digits&&digits[0]!=="7")digits="7"+digits;
    digits=digits.slice(0,11);
    $("phone").value=digits?"+"+digits:"";
  });
  $("request-form").addEventListener("submit",event=>{
    event.preventDefault();
    if(!selected||!catalog){$("notice").textContent="Выберите пункт из списка Ozon.";return;}
    if(!/^\+7\d{10}$/.test($("phone").value)){$("notice").textContent="Введите российский номер телефона целиком.";return;}
    const orderNumber="KIVAI-TEST-"+(window.crypto.randomUUID?.()||`${Date.now().toString(36)}-${Math.random().toString(36).slice(2,12)}`).toUpperCase();
    const url=window.KivaiCatalog.formUrl({customer:{name:$("name").value.trim(),phone:$("phone").value,email:$("email").value.trim()},point:selected,orderNumber,updatedAt:catalog.updatedAt});
    // The test only opens the hosted form. It cannot reserve a calendar, confirm
    // a payment, or create an Ozon shipment. Saving occurs on Yandex's submit.
    window.location.assign(url);
  });
  void load();
})();
