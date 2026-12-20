/* Browser-compatible timeouts and read-only failover between our API domains. */
(() => {
  function createApiClient({ bases, fetchImpl = (...args) => fetch(...args) }) {
    const origins = [...new Set(bases.map(base => String(base).replace(/\/$/, "")))];
    let active = origins[0];

    async function timedFetch(url, options, timeoutMs) {
      const { signal, ...requestOptions } = options;
      const controller = new AbortController();
      if (signal?.aborted) throw new DOMException("Request cancelled", "AbortError");
      const cancel = () => controller.abort();
      signal?.addEventListener("abort", cancel, { once: true });
      const timer = setTimeout(cancel, timeoutMs);
      try {
        const response = await fetchImpl(url, { ...requestOptions, signal: controller.signal });
        // fetch resolves at the headers. Keep the deadline until the body has
        // arrived too, otherwise a stalled mobile connection hangs in .json().
        // Read a clone so callers keep the normal Response interface and body.
        await response.clone().arrayBuffer();
        return response;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
      }
    }

    async function request(path, options = {}) {
      // Mobile/VPN TLS establishment can exceed eight seconds even when the
      // API is healthy. Bound the request, but allow a slow connection to finish.
      const { timeoutMs = 30000, ...fetchOptions } = options;
      const method = String(fetchOptions.method || "GET").toUpperCase();
      // Retrying a checkout after a lost response could create another order.
      const candidates = ["GET", "HEAD"].includes(method)
        ? [active, ...origins.filter(origin => origin !== active)] : [active];
      let lastError;
      for (let i = 0; i < candidates.length; i++) {
        try {
          const response = await timedFetch(`${candidates[i]}${path}`, fetchOptions, timeoutMs);
          if (response.status >= 500 && i + 1 < candidates.length) {
            response.body?.cancel().catch(() => {});
            continue;
          }
          if (response.ok) active = candidates[i];
          return response;
        } catch (error) {
          if (fetchOptions.signal?.aborted) throw error;
          lastError = error;
        }
      }
      throw lastError || new Error("API unavailable");
    }
    return { request };
  }
  window.KivaiNetwork = Object.freeze({ createApiClient });
})();
