(() => {
  const storageKey = "kivai_cookie_notice_2026_12";

  try {
    if (window.localStorage.getItem(storageKey) === "seen") return;
  } catch (_) {
    // The notice still works when local storage is unavailable.
  }

  const notice = document.createElement("aside");
  const cookiesHref = window.location.pathname.includes("/legal/")
    ? "./cookies.html"
    : window.location.pathname.includes("/calendar/")
      ? "../legal/cookies.html"
      : "./legal/cookies.html";
  notice.className = "cookie-notice";
  notice.setAttribute("role", "dialog");
  notice.setAttribute("aria-label", "Информация о технических данных сайта");
  notice.innerHTML = `
    <p>Сейчас KIVAI не использует рекламные и аналитические cookie. Для работы сайта и формы применяются только необходимые технические данные. <a href="${cookiesHref}">Подробнее</a></p>
    <button type="button">Понятно</button>
  `;

  notice.querySelector("button").addEventListener("click", () => {
    try {
      window.localStorage.setItem(storageKey, "seen");
    } catch (_) {
      // Dismissing the notice must not depend on storage availability.
    }
    notice.remove();
  });

  document.body.appendChild(notice);
})();
