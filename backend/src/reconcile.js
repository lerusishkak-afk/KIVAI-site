const PAID_STATUS = /^(оплачен[ао]?|paid|success(?:ful)?|completed|успешно|заверш[её]н[ао]?)$/i;
const CALENDAR_PRODUCT = /календар[ья]|stormborn/i;

const normalizeHeader = value => String(value || "")
  .trim()
  .toLocaleLowerCase("ru-RU")
  .replaceAll("ё", "е")
  .replace(/[^a-zа-я0-9]+/g, "");

const normalizeEmail = value => {
  const match = String(value || "").toLocaleLowerCase("ru-RU").match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  return match?.[0] || "";
};

const normalizePhone = value => {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 10) return `7${digits}`;
  if (digits.length === 11 && digits.startsWith("8")) return `7${digits.slice(1)}`;
  return digits.length >= 11 ? digits : "";
};

const extractPhone = value => {
  const text = String(value || "");
  const match = text.match(/(?:\+?7|8)[\s(.-]*\d{3}[\s).-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2}/);
  return normalizePhone(match?.[0] || "");
};

function parseAmount(value) {
  let normalized = String(value || "").replace(/[^\d,.-]/g, "");
  if (!normalized) return null;
  if (normalized.includes(",")) normalized = normalized.replaceAll(".", "").replace(",", ".");
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : null;
}

function parseRussianDate(value) {
  const text = String(value || "").trim();
  const match = text.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[^\d]+(\d{1,2}):(\d{2}))?/);
  if (match) {
    return new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]), Number(match[4] || 0), Number(match[5] || 0)).getTime();
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const source = String(text || "").replace(/^\uFEFF/, "");

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (character === "\n") {
      row.push(field.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      field = "";
    } else if (character !== "\r") {
      field += character;
    }
  }

  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

export function parseCsv(text) {
  const candidates = [";", ",", "\t"].map(delimiter => ({ delimiter, rows: parseDelimited(text, delimiter) }));
  const selected = candidates.sort((left, right) => (right.rows[0]?.length || 0) - (left.rows[0]?.length || 0))[0];
  if (!selected?.rows?.length || selected.rows[0].length < 2) throw new Error("Не удалось определить столбцы CSV.");

  const headers = selected.rows[0].map((header, index) => header || `column_${index + 1}`);
  return selected.rows.slice(1).map((cells, rowIndex) => ({
    rowNumber: rowIndex + 2,
    values: Object.fromEntries(headers.map((header, index) => [header, cells[index] || ""]))
  }));
}

function findValue(values, patterns) {
  const entries = Object.entries(values);
  for (const pattern of patterns) {
    const entry = entries.find(([header]) => normalizeHeader(header).includes(pattern));
    if (entry) return String(entry[1] || "").trim();
  }
  return "";
}

function rowDetails(row) {
  const joined = Object.values(row.values).join(" | ");
  const emailField = findValue(row.values, ["email", "электроннаяпочта", "почта", "покупатель", "плательщик"]);
  const phoneField = findValue(row.values, ["телефон", "номертелефона", "мобильный"]);
  return {
    rowNumber: row.rowNumber,
    product: findValue(row.values, ["продукт", "товар", "наименование"]),
    status: findValue(row.values, ["статус"]),
    amount: parseAmount(findValue(row.values, ["суммаплатежа", "суммазаказа", "итого", "сумма"])),
    email: normalizeEmail(emailField) || normalizeEmail(joined),
    phone: normalizePhone(phoneField) || extractPhone(joined),
    paymentId: findValue(row.values, ["номерзаказа", "номер", "orderid", "idзаказа", "транзакция", "id"]),
    paidAt: findValue(row.values, ["датаоплаты", "датасоздания", "дата"]),
    raw: row.values
  };
}

function matchScore(order, details) {
  let score = 0;
  if (details.email && normalizeEmail(order.customerEmail) === details.email) score += 4;
  if (details.phone && normalizePhone(order.customerPhone) === details.phone) score += 4;
  if (details.amount !== null && Number(order.totalAmount) === details.amount) score += 2;

  const paidAt = parseRussianDate(details.paidAt);
  const createdAt = Date.parse(order.createdAt || "");
  if (paidAt && Number.isFinite(createdAt)) {
    const distanceHours = Math.abs(paidAt - createdAt) / 3_600_000;
    score += Math.max(0, 2 - Math.min(2, distanceHours / 24));
  }
  return score;
}

export function reconcileProdamusCsv(csvText, orders) {
  const rows = parseCsv(csvText).map(rowDetails);
  const assigned = new Set();
  const assignedPayments = new Set();
  const matches = [];
  const unmatched = [];
  const ignored = [];
  const closedPayments = new Set((Array.isArray(orders) ? orders : [])
    .filter(order => ["cancelled", "refunded"].includes(order.status) && order.paymentId)
    .map(order => String(order.paymentId)));
  const candidates = (Array.isArray(orders) ? orders : []).filter(order => !["cancelled", "refunded"].includes(order.status));

  for (const details of rows) {
    if (details.paymentId && assignedPayments.has(details.paymentId)) {
      ignored.push({ ...details, reason: "Повтор платежа в файле" });
      continue;
    }
    if (details.paymentId && closedPayments.has(String(details.paymentId))) {
      ignored.push({ ...details, reason: "Возврат или отмена уже зафиксированы на сайте" });
      continue;
    }
    if (details.product && !CALENDAR_PRODUCT.test(details.product)) {
      ignored.push({ ...details, reason: "Другой продукт" });
      continue;
    }
    if (!PAID_STATUS.test(details.status)) {
      ignored.push({ ...details, reason: "Платёж не завершён" });
      continue;
    }
    if (details.amount !== 2300) {
      ignored.push({ ...details, reason: "Сумма не равна 2 300 ₽" });
      continue;
    }
    if (!details.email && !details.phone) {
      unmatched.push({ ...details, reason: "В строке нет телефона или e-mail" });
      continue;
    }

    const bound = details.paymentId ? candidates.find(order => String(order.paymentId || "") === details.paymentId) : null;
    const ranked = (bound ? [bound] : candidates)
      .filter(order => !assigned.has(order.number))
      .filter(order => !order.paymentId || String(order.paymentId) === details.paymentId)
      .map(order => ({ order, score: matchScore(order, details) }))
      .filter(item => item.score >= 4)
      .sort((left, right) => right.score - left.score);

    if (!ranked.length || (ranked[1] && ranked[0].score === ranked[1].score)) {
      unmatched.push({ ...details, reason: ranked.length ? "Найдено несколько одинаковых заявок" : "Заявка на сайте не найдена" });
      continue;
    }

    const order = ranked[0].order;
    if (order.source === "yandex_forms" && !details.paymentId) {
      unmatched.push({ ...details, reason: "Для заявки из формы нужен номер платежа Prodamus" });
      continue;
    }
    assigned.add(order.number);
    if (details.paymentId) assignedPayments.add(details.paymentId);
    matches.push({
      rowNumber: details.rowNumber,
      orderNumber: order.number,
      customerName: order.customerName,
      email: details.email || order.customerEmail,
      phone: details.phone || normalizePhone(order.customerPhone),
      amount: details.amount ?? order.totalAmount,
      paymentId: details.paymentId || null,
      paidAt: details.paidAt || null,
      alreadyConfirmed: ["paid", "delivery_created", "ready_for_shipping", "shipped"].includes(order.status)
    });
  }

  return {
    totalRows: rows.length,
    matches,
    unmatched,
    ignored
  };
}

