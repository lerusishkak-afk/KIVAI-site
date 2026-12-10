(() => {
  const hosts = [
    ["Основной — технический адрес", "https://lerusishkak-afk-kivai-site-a193.twc1.net"],
    ["Основной — свой домен", "https://api.kivaiprod.ru"],
    ["Тестовый — свой домен", "https://api-stage.kivaiprod.ru"]
  ];
  const checks = [
    ["Публичный ответ сервера", "/health", false],
    ["Вход без ключа — ожидается 401", "/api/admin/orders", false],
    ["Вход с неверным ключом и проверкой CORS — ожидается 401", "/api/admin/orders", true]
  ];
  const results = document.getElementById("results"), button = document.getElementById("run");
  async function check(host, label, path, withHeaders, cell) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    const start = Date.now();
    let status;
    try {
      const response = await fetch(host + path + "?connection_probe=" + Date.now(), {
        signal: controller.signal, credentials: "omit", mode: "cors",
        ...(withHeaders ? { headers: { "Authorization": "Bearer connection-diagnostic-invalid", "Content-Type": "application/json" } } : {})
      });
      status = response.status;
      cell.textContent = `Получены заголовки: HTTP ${status}. Читаем ответ…`;
      // Do not display order bodies, even if a misconfigured server returns one.
      const body = await response.text();
      const ok = path === "/health" ? status === 200 && JSON.parse(body)?.service === "kivai-calendar-api" : status === 401;
      cell.className = ok ? "ok" : "bad";
      cell.textContent = `${ok ? "Ответ получен" : "Неожиданный ответ"}: HTTP ${status}, ${((Date.now() - start) / 1000).toFixed(1)} с`;
    } catch (error) {
      cell.className = "bad";
      cell.textContent = `${status ? `Заголовки HTTP ${status} получены, тело не прочитано. ` : "Заголовки не получены. "}${error.name}: ${error.message}. ${((Date.now() - start) / 1000).toFixed(1)} с`;
    } finally { clearTimeout(timer); }
  }
  async function run() {
    if (button.disabled) return;
    button.disabled = true; results.replaceChildren();
    document.getElementById("status").textContent = "Проверяем соединения, до 30 секунд…";
    const jobs = [];
    for (const [name, host] of hosts) for (const [label, path, headers] of checks) {
      const row = results.insertRow();
      row.insertCell().textContent = name; row.insertCell().textContent = label;
      const cell = row.insertCell(); cell.textContent = "Ожидаем ответ…";
      jobs.push(check(host, label, path, headers, cell));
    }
    await Promise.all(jobs);
    document.getElementById("status").textContent = "Проверка завершена.";
    button.disabled = false;
  }
  button.addEventListener("click", run); void run();
})();
