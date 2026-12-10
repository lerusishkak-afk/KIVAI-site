(() => {
  // Deliberately use only the new instance: an old-host fallback would hide a
  // failure on the mobile network being tested. This page makes GETs only.
  const api = window.KivaiNetwork.createApiClient({
    bases: ["https://lerusishkak-afk-kivai-site-1a46.twc1.net"]
  });
  const element = id => document.getElementById(id);
  let searchVersion = 0;
  function status(id, text, state = "loading") {
    element(id).textContent = text;
    element(id).dataset.state = state;
  }
  function errorText(error) {
    if (error.httpStatus) return `Сервер вернул ошибку ${error.httpStatus}`;
    return error.name === "AbortError" ? "Нет ответа за 8 секунд" : "Соединение не установлено";
  }
  async function get(path) {
    const response = await api.request(path, { timeoutMs: 8000, cache: "no-store" });
    if (!response.ok) throw Object.assign(new Error("HTTP error"), { httpStatus: response.status });
    return response.json();
  }
  async function checkStock() {
    status("stock-status", "Проверяем…");
    try {
      const data = await get("/api/public-config");
      if (!Number.isInteger(data.remaining) || data.remaining < 0 || data.remaining > data.sale_limit) {
        throw new Error("Invalid stock response");
      }
      element("stock").textContent = `${data.remaining} шт.`;
      status("stock-status", "Остаток загрузился с нового сервера", "ok");
    } catch (error) {
      element("stock").textContent = "—";
      status("stock-status", errorText(error), "error");
    }
  }
  async function checkPoints() {
    const query = element("point-query").value.trim();
    if (query.length < 2) return;
    const version = ++searchVersion;
    element("search-button").disabled = true;
    element("point-list").replaceChildren();
    status("points-status", "Ищем пункты…");
    try {
      const data = await get(`/api/pickup-points?q=${encodeURIComponent(query)}`);
      if (version !== searchVersion) return;
      if (!Array.isArray(data.points)) throw new Error("Invalid point response");
      const points = data.points.slice(0, 10);
      for (const point of points) {
        const row = document.createElement("li");
        row.textContent = String(point.address || "");
        if (point.schedule) {
          const schedule = document.createElement("small");
          schedule.textContent = String(point.schedule);
          row.append(schedule);
        }
        element("point-list").append(row);
      }
      status("points-status", points.length ? `Пункты загрузились: ${points.length}` : "Ничего не найдено. Попробуйте другой адрес.", "ok");
    } catch (error) {
      if (version === searchVersion) status("points-status", errorText(error), "error");
    } finally {
      if (version === searchVersion) element("search-button").disabled = false;
    }
  }
  async function checkAll() {
    element("retry-button").disabled = true;
    await Promise.all([checkStock(), checkPoints()]);
    element("retry-button").disabled = false;
  }
  element("search-form").addEventListener("submit", event => {
    event.preventDefault();
    void checkPoints();
  });
  element("retry-button").addEventListener("click", () => void checkAll());
  void checkAll();
})();
