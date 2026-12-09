(() => {
  const { createApp, nextTick } = Vue;
  const query = new URLSearchParams(window.location.search);
  const isDemo = query.get("demo") === "1" || ["localhost", "127.0.0.1"].includes(window.location.hostname);
  const apiBase = window.KIVAI_API_BASE || (isDemo ? "http://localhost:3000" : "https://lerusishkak-afk-kivai-site-a193.twc1.net");
  const paymentLink = "https://link.payform.ru/?paymentLinkId=432cf1ce-ac0c-474f-aa58-3b1f947ebdfb";
  const pendingOrderKey = "kivaiCalendarPendingOrder";
  const legalDocuments = Object.freeze({
    offer: "https://pub-8fa2e55045004430af6f3b7ac04d394c.r2.dev/KIVAI_%D1%83%D0%BD%D0%B8%D0%B2%D0%B5%D1%80%D1%81%D0%B0%D0%BB%D1%8C%D0%BD%D0%B0%D1%8F_%D0%BF%D1%83%D0%B1%D0%BB%D0%B8%D1%87%D0%BD%D0%B0%D1%8F_%D0%BE%D1%84%D0%B5%D1%80%D1%82%D0%B0.pdf",
    terms: "https://pub-8fa2e55045004430af6f3b7ac04d394c.r2.dev/%D0%9F%D0%BE%D0%BB%D1%8C%D0%B7%D0%BE%D0%B2%D0%B0%D1%82%D0%B5%D0%BB%D1%8C%D1%81%D0%BA%D0%BE%D0%B5_%D1%81%D0%BE%D0%B3%D0%BB%D0%B0%D1%88%D0%B5%D0%BD%D0%B8%D0%B5.pdf",
    privacy: "https://pub-8fa2e55045004430af6f3b7ac04d394c.r2.dev/%D0%9F%D0%BE%D0%BB%D0%B8%D1%82%D0%B8%D0%BA%D0%B0_%D0%BA%D0%BE%D0%BD%D1%84%D0%B8%D0%B4%D0%B5%D0%BD%D1%86%D0%B8%D0%B0%D0%BB%D1%8C%D0%BD%D0%BE%D1%81%D1%82%D0%B8.pdf"
  });

  const DEMO_POINTS = [
    {
      id: "demo-spb-1",
      address: "Санкт-Петербург, Московский проспект, 73к4",
      schedule: "Ежедневно, 09:00–21:00",
      distance: "340 м",
      lat: 59.8973,
      lng: 30.3202
    },
    {
      id: "demo-spb-2",
      address: "Санкт-Петербург, Заставская улица, 46к1",
      schedule: "Ежедневно, 09:00–22:00",
      distance: "620 м",
      lat: 59.8921,
      lng: 30.3171
    },
    {
      id: "demo-spb-3",
      address: "Санкт-Петербург, Киевская улица, 5к3",
      schedule: "Ежедневно, 10:00–21:00",
      distance: "810 м",
      lat: 59.9032,
      lng: 30.3129
    },
    {
      id: "demo-spb-4",
      address: "Санкт-Петербург, Варшавская улица, 6к2",
      schedule: "Ежедневно, 09:00–21:00",
      distance: "1,2 км",
      lat: 59.8879,
      lng: 30.3158
    }
  ];

  createApp({
    data() {
      return {
        productPrice: 2000,
        deliveryPrice: 300,
        remaining: 145,
        legalDocuments,
        form: {
          quantity: 1,
          name: "",
          phone: "",
          email: "",
          termsAccepted: false,
          dataConsent: false
        },
        errors: {},
        submitError: "",
        submitting: false,
        phoneChecking: false,
        phoneVerified: false,
        pickupModal: false,
        pointQuery: "Санкт-Петербург",
        pickupPoints: [],
        selectedPoint: null,
        pendingPoint: null,
        pointsLoading: false,
        pointNotice: "",
        showPointSuggestions: false,
        pointSearchTimer: null,
        stockTimer: null,
        map: null,
        markers: [],
        success: query.get("payment") === "success",
        orderNumber: query.get("order") || window.localStorage.getItem(pendingOrderKey) || ""
      };
    },

    computed: {
      total() {
        return this.productPrice + this.deliveryPrice;
      },
      soldOut() {
        return Number(this.remaining) <= 0;
      },
      legalDocumentsReady() {
        return Object.values(this.legalDocuments).every(url => /^https:\/\//i.test(url));
      }
    },

    async mounted() {
      document.addEventListener("keydown", this.handleEscape);
      await this.refreshPublicConfig();
      if (this.success) await this.notifyPaymentReturn();
      this.stockTimer = window.setInterval(() => this.refreshPublicConfig(), 15_000);
    },

    beforeUnmount() {
      document.removeEventListener("keydown", this.handleEscape);
      window.clearTimeout(this.pointSearchTimer);
      window.clearInterval(this.stockTimer);
    },

    methods: {
      async refreshPublicConfig() {
        if (isDemo) return;
        try {
          const response = await fetch(`${apiBase}/api/public-config`, { signal: AbortSignal.timeout(3500) });
          if (!response.ok) return;
          const data = await response.json();
          this.productPrice = Number(data.product_price) || this.productPrice;
          this.deliveryPrice = Number(data.delivery_price) || this.deliveryPrice;
          this.remaining = Number.isFinite(Number(data.remaining)) ? Number(data.remaining) : this.remaining;
        } catch (_) {
          // The static preview remains usable while the protected backend is not deployed.
        }
      },

      money(value) {
        return `${new Intl.NumberFormat("ru-RU").format(value)} ₽`;
      },

      async notifyPaymentReturn() {
        if (isDemo || !/^KIVAI-[A-Z0-9-]{8,}$/i.test(this.orderNumber)) return;
        try {
          await fetch(`${apiBase}/api/orders/${encodeURIComponent(this.orderNumber)}/payment-returned`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
            signal: AbortSignal.timeout(6000)
          });
        } catch (_) {
          // Manual reconciliation in the admin panel remains the source of truth.
        }
      },

      clearError(key) {
        if (this.errors[key]) delete this.errors[key];
        this.submitError = "";
      },

      ensurePhonePrefix() {
        if (!this.form.phone) this.form.phone = "+7 ";
      },

      formatRussianPhone(value) {
        let digits = String(value || "").replace(/\D/g, "");
        if (digits.startsWith("7") || digits.startsWith("8")) digits = digits.slice(1);
        digits = digits.slice(0, 10);

        if (!digits) return "+7 ";
        let formatted = `+7 (${digits.slice(0, 3)}`;
        if (digits.length >= 3) formatted += ")";
        if (digits.length > 3) formatted += ` ${digits.slice(3, 6)}`;
        if (digits.length > 6) formatted += `-${digits.slice(6, 8)}`;
        if (digits.length > 8) formatted += `-${digits.slice(8, 10)}`;
        return formatted;
      },

      handlePhoneInput(event) {
        this.form.phone = this.formatRussianPhone(event?.target?.value ?? this.form.phone);
        this.clearError("phone");
        this.phoneVerified = false;
        this.selectedPoint = null;
        this.pendingPoint = null;
        this.pickupPoints = [];
      },

      validate() {
        const errors = {};
        const digits = this.form.phone.replace(/\D/g, "");
        if (this.form.name.length < 3) errors.name = "Укажите имя и фамилию";
        if (digits.length !== 11 || !digits.startsWith("7")) errors.phone = "Введите российский номер телефона";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.form.email)) errors.email = "Проверьте e-mail";
        if (!this.selectedPoint) errors.pickupPoint = "Выберите пункт выдачи";
        if (!this.form.termsAccepted) errors.termsAccepted = "Нужно принять условия продажи";
        if (!this.form.dataConsent) errors.dataConsent = "Нужно дать согласие на обработку данных";
        this.errors = errors;
        return Object.keys(errors).length === 0;
      },

      async submitOrder() {
        this.submitError = "";
        if (this.soldOut) return;
        if (!this.legalDocumentsReady) return;
        if (!this.validate()) return;

        if (isDemo) {
          this.submitting = true;
          await new Promise(resolve => setTimeout(resolve, 350));
          window.location.assign(paymentLink);
          return;
        }

        this.submitting = true;
        try {
          const response = await fetch(`${apiBase}/api/orders`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              customer: {
                name: this.form.name,
                phone: this.form.phone,
                email: this.form.email
              },
              quantity: 1,
              pickup_point: this.selectedPoint,
              terms_accepted: true,
              data_consent: true
            })
          });
          const data = await response.json().catch(() => ({}));
          if (response.status === 409 && data.sold_out) this.remaining = 0;
          if (!response.ok) throw new Error(data.message || "Не удалось создать заказ. Попробуйте ещё раз.");
          if (!data.payment_url) throw new Error("Платёжная ссылка пока не получена.");
          window.localStorage.setItem(pendingOrderKey, data.order_number);
          window.location.assign(data.payment_url);
        } catch (error) {
          this.submitError = error.message || "Не удалось связаться с сервером.";
        } finally {
          this.submitting = false;
        }
      },

      async openPickupModal() {
        const digits = this.form.phone.replace(/\D/g, "");
        if (digits.length !== 11 || !digits.startsWith("7")) {
          this.errors.phone = "Введите номер телефона, привязанный к вашему аккаунту Ozon";
          return;
        }

        if (!isDemo && !this.phoneVerified) {
          this.phoneChecking = true;
          try {
            const response = await fetch(`${apiBase}/api/delivery/check`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ phone: this.form.phone }),
              signal: AbortSignal.timeout(35_000)
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.message || "Не удалось проверить номер в Ozon");
            if (!data.can_be_delivered) {
              this.errors.phone = "Ozon не нашёл аккаунт с этим номером. Укажите номер, привязанный к Ozon";
              return;
            }
            this.phoneVerified = true;
          } catch (error) {
            this.errors.phone = ["TimeoutError", "AbortError", "TypeError"].includes(error.name)
              ? "Проверка Ozon временно недоступна. Попробуйте ещё раз через минуту."
              : error.message || "Не удалось проверить номер в Ozon";
            return;
          } finally {
            this.phoneChecking = false;
          }
        }

        this.pickupModal = true;
        this.pendingPoint = this.selectedPoint;
        document.body.style.overflow = "hidden";
        await nextTick();
        this.initMap();
        if (!this.pickupPoints.length) await this.searchPoints();
      },

      closePickupModal() {
        this.pickupModal = false;
        document.body.style.overflow = "";
      },

      handleEscape(event) {
        if (event.key === "Escape" && this.pickupModal) this.closePickupModal();
      },

      initMap() {
        if (this.map || typeof L === "undefined") return;
        this.map = L.map("pickup-map", { zoomControl: true, attributionControl: true }).setView([59.9343, 30.3351], 11);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: "© OpenStreetMap"
        }).addTo(this.map);
        setTimeout(() => this.map?.invalidateSize(), 80);
      },

      async searchPoints() {
        this.pointsLoading = true;
        this.pointNotice = "";

        if (isDemo) {
          const term = String(this.pointQuery || "Санкт-Петербург").trim().toLocaleLowerCase("ru-RU");
          this.pickupPoints = DEMO_POINTS.filter(point => point.address.toLocaleLowerCase("ru-RU").includes(term));
          if (!this.pickupPoints.length && term === "санкт-петербург") this.pickupPoints = [...DEMO_POINTS];
          this.pointNotice = "Сейчас показан демонстрационный список. После подключения ключей кабинет Ozon подставит актуальные ПВЗ.";
          this.pointsLoading = false;
          this.showPointSuggestions = true;
          await nextTick();
          this.drawMarkers();
          return;
        }

        try {
          const response = await fetch(`${apiBase}/api/pickup-points?q=${encodeURIComponent(this.pointQuery || "Санкт-Петербург")}`, {
            signal: AbortSignal.timeout(8000)
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.message || "Не удалось загрузить пункты Ozon");
          this.pickupPoints = Array.isArray(data.points) ? data.points : [];
          if (!this.pickupPoints.length) this.pointNotice = "По этому запросу ничего не найдено. Попробуйте указать улицу или район.";
        } catch (error) {
          if (!isDemo) {
            this.pickupPoints = [];
            this.pointNotice = "Карта Ozon временно недоступна. Попробуйте повторить поиск через минуту.";
          }
        } finally {
          this.pointsLoading = false;
          await nextTick();
          this.drawMarkers();
        }
      },

      queuePointSearch() {
        this.showPointSuggestions = true;
        window.clearTimeout(this.pointSearchTimer);
        if (String(this.pointQuery || "").trim().length < 2) {
          this.pickupPoints = [];
          return;
        }
        this.pointSearchTimer = window.setTimeout(() => this.searchPoints(), 280);
      },

      openPointSuggestions() {
        this.showPointSuggestions = true;
        if (!this.pickupPoints.length) this.searchPoints();
      },

      closePointSuggestions() {
        window.setTimeout(() => { this.showPointSuggestions = false; }, 120);
      },

      choosePointSuggestion(point) {
        this.pendingPoint = point;
        this.pointQuery = point.address;
        this.showPointSuggestions = false;
        this.focusPoint(point);
      },

      drawMarkers() {
        if (!this.map || typeof L === "undefined") return;
        this.markers.forEach(marker => marker.remove());
        this.markers = [];
        const bounds = [];
        const icon = L.divIcon({
          className: "",
          html: '<div class="kivai-marker"><span></span></div>',
          iconSize: [30, 30],
          iconAnchor: [15, 28]
        });

        this.pickupPoints.forEach(point => {
          const lat = Number(point.lat);
          const lng = Number(point.lng);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          const marker = L.marker([lat, lng], { icon }).addTo(this.map);
          marker.bindPopup(`<strong>${this.escapeHtml(point.address)}</strong><br><small>${this.escapeHtml(point.schedule || "")}</small>`);
          marker.on("click", () => { this.pendingPoint = point; });
          this.markers.push(marker);
          bounds.push([lat, lng]);
        });

        if (bounds.length === 1) this.map.setView(bounds[0], 15);
        if (bounds.length > 1) this.map.fitBounds(bounds, { padding: [35, 35], maxZoom: 15 });
      },

      focusPoint(point) {
        this.pendingPoint = point;
        const lat = Number(point.lat);
        const lng = Number(point.lng);
        if (this.map && Number.isFinite(lat) && Number.isFinite(lng)) this.map.flyTo([lat, lng], 15, { duration: .45 });
      },

      confirmPickup() {
        if (!this.pendingPoint) return;
        this.selectedPoint = { ...this.pendingPoint };
        this.clearError("pickupPoint");
        this.closePickupModal();
      },

      escapeHtml(value) {
        const node = document.createElement("div");
        node.textContent = String(value || "");
        return node.innerHTML;
      }
    }
  }).mount("#app");
})();
