(() => {
  const isLocal = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  const apiBase = window.KIVAI_API_BASE || (isLocal ? "http://localhost:3000" : "https://lerusishkak-afk-kivai-site-a193.twc1.net");
  const tokenKey = "kivaiCalendarAdminToken";
  const state = { token: sessionStorage.getItem(tokenKey) || "", orders: [], csv: "", preview: null };

  const byId = id => document.getElementById(id);
  const authPanel = byId("auth-panel");
  const dashboard = byId("dashboard");
  const logoutButton = byId("logout");
  const csvNotice = byId("csv-notice");

  async function api(path, options = {}) {
    const response = await fetch(`${apiBase}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${state.token}`,
        ...(options.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || `Ошибка ${response.status}`);
    return data;
  }

  function setNotice(element, message, kind = "") {
    element.textContent = message;
    element.className = `notice ${kind}`.trim();
    element.hidden = !message;
  }

  function statusLabel(status) {
    return ({
      pending_payment: "Ждёт оплаты",
      awaiting_review: "На сверке",
      paid: "Оплачен",
      delivery_created: "Ozon создан",
      expired: "Бронь истекла",
      cancelled: "Отменён"
    })[status] || status;
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>'"]/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
  }

  function renderOrders() {
    const counts = state.orders.reduce((result, order) => {
      result[order.status] = (result[order.status] || 0) + 1;
      return result;
    }, {});
    const reserved = state.orders.filter(order => ["pending_payment", "awaiting_review", "paid", "delivery_created"].includes(order.status)).length;
    byId("metrics").innerHTML = [
      ["Осталось по сайту", Math.max(0, 145 - reserved)],
      ["На сверке", counts.awaiting_review || 0],
      ["Оплачено", (counts.paid || 0) + (counts.delivery_created || 0)],
      ["Отправления Ozon", counts.delivery_created || 0]
    ].map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`).join("");

    byId("orders-body").innerHTML = state.orders.map(order => {
      const canDeliver = order.status === "paid" && !order.ozonOrderNumber;
      const canCancel = !["delivery_created", "cancelled"].includes(order.status);
      return `<tr>
        <td><input class="delivery-select" type="checkbox" value="${escapeHtml(order.number)}" ${canDeliver ? "" : "disabled"}></td>
        <td><strong>${escapeHtml(order.number)}</strong><span>${new Date(order.createdAt).toLocaleString("ru-RU")}</span></td>
        <td><strong>${escapeHtml(order.customerName)}</strong><span>${escapeHtml(order.customerEmail)}</span><span>${escapeHtml(order.customerPhone)}</span></td>
        <td><strong>${escapeHtml(order.pickupPoint?.address || "")}</strong><span>${escapeHtml(order.pickupPoint?.schedule || "")}</span></td>
        <td><span class="status ${escapeHtml(order.status)}">${escapeHtml(statusLabel(order.status))}</span>${order.ozonOrderNumber ? `<span>№ ${escapeHtml(order.ozonOrderNumber)}</span>` : ""}</td>
        <td><div class="row-actions">${canCancel ? `<button type="button" data-cancel="${escapeHtml(order.number)}">Отменить</button>` : ""}</div></td>
      </tr>`;
    }).join("");
    updateDeliveryButton();
  }

  async function loadOrders() {
    const data = await api("/api/admin/orders");
    state.orders = data.orders || [];
    renderOrders();
  }

  function updateDeliveryButton() {
    byId("create-deliveries").disabled = !document.querySelector(".delivery-select:checked");
  }

  function renderPreview() {
    const result = state.preview;
    if (!result) return;
    const rows = [
      ...result.matches.map(match => ({ type: "Найден", main: match.orderNumber, detail: `${match.customerName} · ${match.email}`, ok: true })),
      ...result.unmatched.map(item => ({ type: `Строка ${item.rowNumber}`, main: item.email || item.phone || "Неизвестный покупатель", detail: item.reason, ok: false }))
    ];
    byId("reconcile-result").innerHTML = rows.map(row => `<div class="result-row"><strong>${escapeHtml(row.type)}</strong><span>${escapeHtml(row.main)}<br>${escapeHtml(row.detail)}</span><span>${row.ok ? "готово" : "проверить"}</span></div>`).join("");
    byId("apply-csv").disabled = !result.matches.length;
    setNotice(csvNotice, `Строк: ${result.totalRows}. Найдено оплат: ${result.matches.length}. Требуют ручной проверки: ${result.unmatched.length}.`, result.unmatched.length ? "" : "success");
  }

  async function decodeCsv(file) {
    const buffer = await file.arrayBuffer();
    const utf8 = new TextDecoder("utf-8").decode(buffer);
    const cp1251 = new TextDecoder("windows-1251").decode(buffer);
    const score = text => (text.match(/[А-Яа-яЁё]/g) || []).length - (text.match(/�/g) || []).length * 20;
    return score(cp1251) > score(utf8) ? cp1251 : utf8;
  }

  byId("auth-form").addEventListener("submit", async event => {
    event.preventDefault();
    state.token = byId("admin-token").value.trim();
    try {
      await loadOrders();
      sessionStorage.setItem(tokenKey, state.token);
      authPanel.hidden = true;
      dashboard.hidden = false;
      logoutButton.hidden = false;
      setNotice(byId("auth-error"), "");
    } catch (error) {
      setNotice(byId("auth-error"), error.message, "error");
    }
  });

  logoutButton.addEventListener("click", () => {
    sessionStorage.removeItem(tokenKey);
    state.token = "";
    location.reload();
  });

  byId("refresh-orders").addEventListener("click", loadOrders);
  byId("csv-file").addEventListener("change", async event => {
    const file = event.target.files?.[0];
    state.csv = file ? await decodeCsv(file) : "";
    state.preview = null;
    byId("preview-csv").disabled = !state.csv;
    byId("apply-csv").disabled = true;
    byId("reconcile-result").innerHTML = "";
    setNotice(csvNotice, file ? `Выбран файл: ${file.name}` : "");
  });

  byId("preview-csv").addEventListener("click", async () => {
    try {
      state.preview = await api("/api/admin/reconcile/preview", { method: "POST", body: JSON.stringify({ csv: state.csv }) });
      renderPreview();
    } catch (error) {
      setNotice(csvNotice, error.message, "error");
    }
  });

  byId("apply-csv").addEventListener("click", async () => {
    if (!state.preview?.matches?.length || !confirm(`Подтвердить ${state.preview.matches.length} оплат?`)) return;
    try {
      const result = await api("/api/admin/reconcile/apply", { method: "POST", body: JSON.stringify({ csv: state.csv }) });
      setNotice(csvNotice, `Подтверждено оплат: ${result.confirmed.length}.`, "success");
      await loadOrders();
    } catch (error) {
      setNotice(csvNotice, error.message, "error");
    }
  });

  document.addEventListener("change", event => {
    if (event.target.matches(".delivery-select")) updateDeliveryButton();
  });

  byId("create-deliveries").addEventListener("click", async () => {
    const orderNumbers = [...document.querySelectorAll(".delivery-select:checked")].map(input => input.value);
    if (!orderNumbers.length || !confirm(`Создать ${orderNumbers.length} отправлений Ozon?`)) return;
    try {
      const result = await api("/api/admin/deliveries/create", { method: "POST", body: JSON.stringify({ order_numbers: orderNumbers }) });
      const failed = result.results.filter(item => !item.ok);
      alert(failed.length ? `Создано: ${result.results.length - failed.length}. Ошибок: ${failed.length}.` : `Создано отправлений: ${result.results.length}.`);
      await loadOrders();
    } catch (error) {
      alert(error.message);
    }
  });

  byId("orders-body").addEventListener("click", async event => {
    const orderNumber = event.target.dataset.cancel;
    if (!orderNumber || !confirm(`Отменить бронь ${orderNumber}?`)) return;
    try {
      await api(`/api/admin/orders/${encodeURIComponent(orderNumber)}/cancel`, { method: "POST", body: "{}" });
      await loadOrders();
    } catch (error) {
      alert(error.message);
    }
  });

  if (state.token) {
    loadOrders().then(() => {
      authPanel.hidden = true;
      dashboard.hidden = false;
      logoutButton.hidden = false;
    }).catch(() => sessionStorage.removeItem(tokenKey));
  }
})();
