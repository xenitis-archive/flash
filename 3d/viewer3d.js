/* ==========================================================================
   FLASH ARCHIVE — Client 3D Tattoo Model Viewer (?model=<slug>)
   ========================================================================== */
(function () {
  const MODEL_VIEWER_CDN =
    "https://ajax.googleapis.com/ajax/libs/model-viewer/3.5.0/model-viewer.min.js";

  const LIGHT_PRESETS = [
    { label: "IŞIK: STÜDYO", exposure: 1.05, shadow: 0.65 },
    { label: "IŞIK: PARLAK", exposure: 1.45, shadow: 0.4 },
    { label: "IŞIK: YUMUŞAK", exposure: 0.78, shadow: 0.85 }
  ];

  let modelViewerScriptPromise = null;
  let overlayEl = null;
  let mvEl = null;
  let lightIndex = 0;
  let currentSlug = null;

  function ensureModelViewerLoaded() {
    if (customElements.get("model-viewer")) {
      return Promise.resolve();
    }
    if (modelViewerScriptPromise) {
      return modelViewerScriptPromise;
    }

    modelViewerScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.type = "module";
      script.src = MODEL_VIEWER_CDN;
      script.onload = () => {
        customElements.whenDefined("model-viewer").then(resolve, reject);
      };
      script.onerror = () => {
        modelViewerScriptPromise = null;
        reject(new Error("3D görüntüleyici kütüphanesi yüklenemedi."));
      };
      document.head.appendChild(script);
    });

    return modelViewerScriptPromise;
  }

  function sanitizeSlug(raw) {
    return String(raw || "")
      .trim()
      .replace(/\.glb$/i, "")
      .replace(/[^a-zA-Z0-9_-]/g, "");
  }

  function formatSlugTitle(slug) {
    return slug.replace(/[-_]+/g, " ").toUpperCase() || "3D PREVIEW";
  }

  function buildOverlay() {
    if (overlayEl) return overlayEl;

    const section = document.createElement("section");
    section.id = "model3dOverlay";
    section.className = "model3dOverlay";
    section.setAttribute("aria-label", "3D Tattoo Model Preview");
    section.setAttribute("aria-hidden", "true");

    section.innerHTML = `
      <header class="model3dHeader">
        <div class="model3dHeaderLeft">
          <button id="model3dBackBtn" class="model3dBackBtn" type="button" aria-label="Ana menüye dön">
            <span aria-hidden="true"></span>
          </button>
          <div class="model3dMeta">
            <div class="model3dEyebrow">3D TATTOO PREVIEW</div>
            <div id="model3dTitle" class="model3dTitle">YÜKLENİYOR...</div>
            <div id="model3dNote" class="model3dNote" style="display:none;"></div>
          </div>
        </div>
        <div class="model3dHeaderRight">
          <a class="model3dContactLink" href="https://www.instagram.com/zenitis.tattoo/" target="_blank" rel="noopener">
            contact / booking
          </a>
        </div>
      </header>

      <div class="model3dStage">
        <model-viewer
          id="tattooModelViewer"
          camera-controls
          touch-action="none"
          interaction-prompt="none"
          environment-image="neutral"
          tone-mapping="neutral"
          exposure="1.05"
          shadow-intensity="0.65"
          shadow-softness="0.85"
          rotation-per-second="18deg"
          camera-orbit="0deg 78deg auto"
          min-camera-orbit="auto auto 15%"
          max-camera-orbit="auto auto 350%"
          field-of-view="32deg"
          alt="3D dövme önizleme modeli">
        </model-viewer>

        <div id="model3dStatus" class="model3dStatus">
          <div id="model3dSpinner" class="model3dSpinner"></div>
          <div id="model3dStatusTitle" class="model3dStatusTitle">3D MODEL YÜKLENİYOR</div>
          <div id="model3dStatusText" class="model3dStatusText">Lütfen bekleyin...</div>
          <div id="model3dStatusActions" class="model3dStatusActions" style="display:none;">
            <button id="model3dRetryBtn" class="model3dCtrlBtn" type="button">TEKRAR DENE</button>
            <button id="model3dHomeBtn" class="model3dCtrlBtn" type="button">ANA MENÜ</button>
          </div>
        </div>
      </div>

      <footer class="model3dFooter">
        <div id="model3dHint" class="model3dHint">döndürmek için sürükle · yakınlaştırmak için kıstır</div>
        <div class="model3dControls">
          <button id="model3dRotateBtn" class="model3dCtrlBtn" type="button">DÖNDÜR</button>
          <button id="model3dLightBtn" class="model3dCtrlBtn" type="button">IŞIK: STÜDYO</button>
          <button id="model3dResetBtn" class="model3dCtrlBtn" type="button">SIFIRLA</button>
        </div>
      </footer>
    `;

    document.body.appendChild(section);
    overlayEl = section;
    mvEl = section.querySelector("#tattooModelViewer");

    const backBtn = section.querySelector("#model3dBackBtn");
    const homeBtn = section.querySelector("#model3dHomeBtn");
    const retryBtn = section.querySelector("#model3dRetryBtn");
    const rotateBtn = section.querySelector("#model3dRotateBtn");
    const lightBtn = section.querySelector("#model3dLightBtn");
    const resetBtn = section.querySelector("#model3dResetBtn");
    const hintEl = section.querySelector("#model3dHint");

    backBtn.addEventListener("click", closeModel3D);
    homeBtn.addEventListener("click", closeModel3D);
    retryBtn.addEventListener("click", () => {
      if (currentSlug) openModel3D(currentSlug);
    });

    rotateBtn.addEventListener("click", () => {
      const isRotating = mvEl.hasAttribute("auto-rotate");
      if (isRotating) {
        mvEl.removeAttribute("auto-rotate");
        rotateBtn.classList.remove("active");
      } else {
        mvEl.setAttribute("auto-rotate", "");
        rotateBtn.classList.add("active");
      }
    });

    lightBtn.addEventListener("click", () => {
      lightIndex = (lightIndex + 1) % LIGHT_PRESETS.length;
      const preset = LIGHT_PRESETS[lightIndex];
      mvEl.setAttribute("exposure", String(preset.exposure));
      mvEl.setAttribute("shadow-intensity", String(preset.shadow));
      lightBtn.textContent = preset.label;
    });

    resetBtn.addEventListener("click", () => {
      mvEl.cameraOrbit = "0deg 78deg auto";
      mvEl.cameraTarget = "auto auto auto";
      mvEl.fieldOfView = "32deg";
      if (typeof mvEl.jumpCameraToGoal === "function") {
        mvEl.jumpCameraToGoal();
      }
    });

    mvEl.addEventListener("pointerdown", () => {
      hintEl.classList.add("faded");
    });

    mvEl.addEventListener("progress", (event) => {
      const pct = Math.round((event.detail.totalProgress || 0) * 100);
      const textEl = overlayEl.querySelector("#model3dStatusText");
      if (pct > 0 && pct < 100) {
        textEl.textContent = `İndiriliyor... %${pct}`;
      }
    });

    mvEl.addEventListener("load", () => {
      setStatusHidden(true);
    });

    mvEl.addEventListener("error", () => {
      showError(
        "MODEL BULUNAMADI",
        "Bu 3D model bağlantısı geçersiz olabilir veya yeni yüklendiyse GitHub yayını henüz tamamlanmamış olabilir (genelde 30–60 saniye sürer)."
      );
    });

    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && overlayEl.classList.contains("active")) {
        closeModel3D();
      }
    });

    return overlayEl;
  }

  function setStatusHidden(hidden) {
    const statusEl = overlayEl.querySelector("#model3dStatus");
    statusEl.classList.toggle("hidden", hidden);
  }

  function showLoading(message) {
    const spinner = overlayEl.querySelector("#model3dSpinner");
    const titleEl = overlayEl.querySelector("#model3dStatusTitle");
    const textEl = overlayEl.querySelector("#model3dStatusText");
    const actionsEl = overlayEl.querySelector("#model3dStatusActions");

    spinner.style.display = "block";
    titleEl.textContent = "3D MODEL YÜKLENİYOR";
    textEl.textContent = message || "Lütfen bekleyin...";
    actionsEl.style.display = "none";
    setStatusHidden(false);
  }

  function showError(title, message) {
    const spinner = overlayEl.querySelector("#model3dSpinner");
    const titleEl = overlayEl.querySelector("#model3dStatusTitle");
    const textEl = overlayEl.querySelector("#model3dStatusText");
    const actionsEl = overlayEl.querySelector("#model3dStatusActions");

    spinner.style.display = "none";
    titleEl.textContent = title;
    textEl.textContent = message;
    actionsEl.style.display = "flex";
    setStatusHidden(false);
  }

  async function fetchMetadata(slug) {
    try {
      const res = await fetch(`models/${encodeURIComponent(slug)}.json?v=${Date.now()}`, {
        cache: "no-store"
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async function openModel3D(rawSlug) {
    const slug = sanitizeSlug(rawSlug);
    buildOverlay();

    if (typeof window.closeGallery === "function") window.closeGallery();
    if (typeof window.closeCalculator === "function") window.closeCalculator();

    currentSlug = slug;
    overlayEl.classList.add("active");
    overlayEl.setAttribute("aria-hidden", "false");
    overlayEl.querySelector("#model3dHint").classList.remove("faded");

    if (!slug) {
      showError("GEÇERSİZ BAĞLANTI", "Model kodu belirtilmemiş.");
      return;
    }

    const titleEl = overlayEl.querySelector("#model3dTitle");
    const noteEl = overlayEl.querySelector("#model3dNote");
    titleEl.textContent = formatSlugTitle(slug);
    noteEl.style.display = "none";
    noteEl.textContent = "";

    showLoading("3D motor hazırlanıyor...");

    try {
      await ensureModelViewerLoaded();
    } catch (err) {
      showError("BAĞLANTI HATASI", err.message);
      return;
    }

    const meta = await fetchMetadata(slug);
    if (meta && meta.title) {
      titleEl.textContent = meta.title;
      document.title = `${meta.title} — FLASH ARCHIVE`;
    } else {
      document.title = `${formatSlugTitle(slug)} — FLASH ARCHIVE`;
    }
    if (meta && meta.note) {
      noteEl.textContent = meta.note;
      noteEl.style.display = "block";
    }

    showLoading("Model indiriliyor...");

    const modelUrl = `models/${encodeURIComponent(slug)}.glb`;
    mvEl.removeAttribute("auto-rotate");
    overlayEl.querySelector("#model3dRotateBtn").classList.remove("active");
    mvEl.setAttribute("src", modelUrl);
  }

  function closeModel3D() {
    if (!overlayEl) return;
    overlayEl.classList.remove("active");
    overlayEl.setAttribute("aria-hidden", "true");
    document.title = "FLASH ARCHIVE";

    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("model")) {
        url.searchParams.delete("model");
        window.history.replaceState({}, "", url.pathname + url.search + url.hash);
      }
    } catch {
      // ignore history errors on file://
    }
  }

  window.Flash3DViewer = {
    open: openModel3D,
    close: closeModel3D,
    ensureModelViewerLoaded
  };
})();
