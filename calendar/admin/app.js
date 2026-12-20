(() => {
  const isLocal = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  const apiBase = window.KIVAI_API_BASE || (isLocal ? "http://localhost:3000" : "https://lerusishkak-afk-kivai-site-a193.twc1.net");
  const tokenKey = "kivaiCalendarAdminToken";
  const state = { token: sessionStorage.getItem(tokenKey) || "", orders: [], csv: "", preview: null, deliveryBusy: false, showClosed: false };
  const closedStatuses = new Set(["refunded", "cancelled", "expired"]);

  const byId = id => document.getElementById(id);
  const authPanel = byId("auth-panel");
  const dashboard = byId("dashboard");
  const logoutButton = byId("logout");
  const csvNotice = byId("csv-notice");

  async function api(path, options = {}) {
    let response;
    try { response = await fetch(`${apiBase}${path}`, {
      ...options,
      signal: AbortSignal.timeout(path === "/api/admin/deliveries/create" ? 180_000 : 45_000),
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${state.token}`,
        ...(options.headers || {})
      }
    }); } catch (error) {
      throw new Error(path.includes("/reconcile/")
        ? "Не удалось получить ответ сервера. Выбранный файл остаётся в этой вкладке. Повторите действие через минуту."
        : "Не удалось получить ответ сервера. Обновите список заказов перед повторной попыткой.");
    }
    if (response.status === 413) throw new Error("Файл слишком большой. В Prodamus оставьте только оплаченные заказы календаря и выгрузите CSV ещё раз.");
    const data = await response.json().catch(() => { throw new Error("Сервер вернул некорректный ответ. Повторите действие через минуту."); });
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
      refunded: "Возврат зафиксирован",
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

    const closedCount = state.orders.filter(order => closedStatuses.has(order.status)).length;
    const visibleOrders = state.showClosed ? state.orders : state.orders.filter(order => !closedStatuses.has(order.status));
    byId("closed-count").textContent = closedCount ? `(${closedCount})` : "";
    byId("orders-count").textContent = state.showClosed
      ? `Все заказы: ${state.orders.length}`
      : `Активные заказы: ${visibleOrders.length}`;
    byId("orders-empty").hidden = visibleOrders.length > 0;
    byId("orders-empty").textContent = !state.showClosed && closedCount
      ? "Активных заказов пока нет. Закрытые доступны по переключателю выше."
      : "Заказов пока нет.";
    byId("orders-table").hidden = visibleOrders.length === 0;

    byId("orders-body").innerHTML = visibleOrders.map(order => {
      const canDeliver = order.status === "paid" && !order.ozonOrderNumber;
      const canCancel = ["pending_payment", "awaiting_review", "expired"].includes(order.status);
      const canRefund = ["paid", "delivery_created", "ready_for_shipping", "refunded"].includes(order.status);
      return `<tr>
        <td data-label="Выбрать"><input class="delivery-select" aria-label="Выбрать заказ ${escapeHtml(order.number)}" type="checkbox" value="${escapeHtml(order.number)}" ${canDeliver ? "" : "disabled"}></td>
        <td data-label="Заказ"><strong>${escapeHtml(order.number)}</strong><span>${new Date(order.createdAt).toLocaleString("ru-RU")}</span></td>
        <td data-label="Покупатель"><strong>${escapeHtml(order.customerName)}</strong><span>${escapeHtml(order.customerEmail)}</span><span>${escapeHtml(order.customerPhone)}</span></td>
        <td data-label="ПВЗ"><strong>${escapeHtml(order.pickupPoint?.address || "")}</strong><span>${escapeHtml(order.pickupPoint?.schedule || "")}</span></td>
        <td data-label="Статус"><span class="status ${escapeHtml(order.status)}">${escapeHtml(statusLabel(order.status))}</span>${order.ozonOrderNumber ? `<span>№ ${escapeHtml(order.ozonOrderNumber)}</span>` : ""}${order.refundRecordedAt ? `<span>Зафиксирован ${new Date(order.refundRecordedAt).toLocaleString("ru-RU")}. Календарь возвращён в продажу.</span>` : ""}${["pending_payment", "awaiting_review", "expired"].includes(order.status) ? "<span>Сначала подтвердите оплату на шаге 1.</span>" : ""}</td>
        <td data-label="Действия"><div class="row-actions">${canCancel ? `<button type="button" data-cancel="${escapeHtml(order.number)}">Отменить</button>` : ""}${canRefund ? `<button type="button" data-refund="${escapeHtml(order.number)}">${order.status === "refunded" ? "Обновить учёт возврата" : "Зафиксировать возврат"}</button>` : ""}</div></td>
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
    byId("create-deliveries").disabled = state.deliveryBusy || !document.querySelector(".delivery-select:checked");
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
    if (file.size > 2 * 1024 * 1024) throw new Error("CSV больше 2 МБ. Выгрузите только оплаченные заказы календаря за нужный период.");
    const buffer = await file.arrayBuffer();
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
    catch (_) { return new TextDecoder("windows-1251").decode(buffer); }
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
  byId("show-closed").addEventListener("change", event => {
    state.showClosed = event.target.checked;
    renderOrders();
  });
  byId("csv-file").addEventListener("change", async event => {
    const file = event.target.files?.[0];
    state.csv = "";
    state.preview = null;
    byId("preview-csv").disabled = true;
    byId("apply-csv").disabled = true;
    byId("reconcile-result").innerHTML = "";
    try {
      state.csv = file ? await decodeCsv(file) : "";
      byId("preview-csv").disabled = !state.csv;
      setNotice(csvNotice, file ? `Файл выбран (${Math.ceil(file.size / 1024)} КБ). Нажмите «Проверить файл».` : "");
    } catch (error) { setNotice(csvNotice, error.message, "error"); }
  });

  byId("preview-csv").addEventListener("click", async () => {
    state.preview = null;
    byId("apply-csv").disabled = true;
    byId("preview-csv").disabled = true;
    byId("preview-csv").textContent = "Проверяем…";
    byId("reconcile-result").innerHTML = "";
    setNotice(csvNotice, "Сопоставляем CSV с заказами…");
    try {
      state.preview = await api("/api/admin/reconcile/preview", { method: "POST", body: JSON.stringify({ csv: state.csv }) });
      renderPreview();
    } catch (error) {
      setNotice(csvNotice, error.message, "error");
    } finally {
      byId("preview-csv").disabled = !state.csv;
      byId("preview-csv").textContent = "Проверить файл";
    }
  });

  byId("apply-csv").addEventListener("click", async () => {
    if (!state.preview?.matches?.length || !confirm(`Подтвердить ${state.preview.matches.length} оплат?`)) return;
    byId("apply-csv").disabled = true;
    try {
      const result = await api("/api/admin/reconcile/apply", { method: "POST", body: JSON.stringify({ csv: state.csv }) });
      setNotice(csvNotice, `Подтверждено оплат: ${result.confirmed.length}.`, "success");
      await loadOrders();
    } catch (error) {
      setNotice(csvNotice, error.message, "error");
    } finally {
      byId("apply-csv").disabled = !state.preview?.matches?.length;
    }
  });

  document.addEventListener("change", event => {
    if (event.target.matches(".delivery-select")) updateDeliveryButton();
  });

  byId("create-deliveries").addEventListener("click", async () => {
    if (state.deliveryBusy) return;
    const orderNumbers = [...document.querySelectorAll(".delivery-select:checked")].map(input => input.value);
    const planned = byId("shipment-cutoff").value;
    const plannedTime = planned ? Date.parse(`${planned}+03:00`) : NaN;
    if (!Number.isFinite(plannedTime) || plannedTime <= Date.now() + 60_000) {
      setNotice(byId("delivery-notice"), "Выберите будущую дату и время передачи в Ozon (МСК).", "error");
      byId("shipment-cutoff").focus();
      return;
    }
    if (!orderNumbers.length || !confirm(`Создать ${orderNumbers.length} отправлений Ozon?`)) return;
    state.deliveryBusy = true;
    updateDeliveryButton();
    byId("delivery-result").innerHTML = "";
    setNotice(byId("delivery-notice"), "Соединяемся с Ozon, рассчитываем доставку и создаём заказ. Дождитесь ответа; при медленной связи это может занять до трёх минут.");
    try {
      const result = await api("/api/admin/deliveries/create", { method: "POST", body: JSON.stringify({ order_numbers: orderNumbers, cutoff_at: new Date(plannedTime).toISOString() }) });
      const failed = result.results.filter(item => !item.ok);
      setNotice(byId("delivery-notice"), `Создано: ${result.results.length - failed.length}. Ошибок: ${failed.length}.`, failed.length ? "error" : "success");
      byId("delivery-result").innerHTML = result.results.map(item => `<div class="result-row"><strong>${escapeHtml(item.order_number)}</strong><span>${escapeHtml(item.ok ? `Заказ Ozon: ${item.ozon_order_number}` : item.message || "Ozon не вернул описание ошибки")}</span><span>${item.ok ? "Создан" : "Не создан"}</span></div>`).join("");
      await loadOrders();
    } catch (error) {
      setNotice(byId("delivery-notice"), `${error.message} Если запрос оборвался, проверьте кабинет Ozon перед повтором.`, "error");
    } finally {
      state.deliveryBusy = false;
      updateDeliveryButton();
    }
  });

  byId("orders-body").addEventListener("click", async event => {
    const refundNumber = event.target.dataset.refund;
    if (refundNumber) {
      const order = state.orders.find(item => item.number === refundNumber);
      if (!order) return;
      const message = `Зафиксировать возврат по заказу ${refundNumber}?\n\nПодтверждаю: деньги уже возвращены через Prodamus.${order.ozonOrderNumber ? " Отправление отменено в кабинете Ozon." : ""}\n\nКалендарь снова станет доступен для продажи. Эта кнопка только обновляет учёт на сайте.`;
      if (!confirm(message)) return;
      event.target.disabled = true;
      try {
        await api(`/api/admin/orders/${encodeURIComponent(refundNumber)}/refund-record`, {
          method: "POST",
          body: JSON.stringify({ payment_refunded: true, delivery_cancelled: Boolean(order.ozonOrderNumber) })
        });
        await loadOrders();
        setNotice(byId("orders-notice"), `Возврат по заказу ${refundNumber} зафиксирован. Календарь возвращён в продажу.`, "success");
      } catch (error) {
        setNotice(byId("orders-notice"), error.message, "error");
        event.target.disabled = false;
      }
      return;
    }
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
