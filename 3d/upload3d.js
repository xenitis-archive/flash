/* ==========================================================================
   FLASH ARCHIVE — Hidden 3D Upload Studio (?upload)
   - Only usable by the repository owner with their own GitHub PAT (stored in localStorage)
   - Drag & drop .fbx or .glb (+ optional external textures for .fbx)
   - Automatically converts .fbx -> mobile-optimized binary .glb in-browser
   - Uploads directly to xenitis-archive/flash/models/ and copies client link
   ========================================================================== */
(function () {
  const REPO_OWNER = "xenitis-archive";
  const REPO_NAME = "flash";
  const BRANCH = "main";
  const TOKEN_STORAGE_KEY = "flash_archive_gh_pat";

  let overlayEl = null;
  let threeBundlePromise = null;
  let preparedGlbBlob = null;
  let previewObjectUrl = null;
  let lastDroppedFiles = [];
  let tokenValid = false;

  function loadThreeBundle() {
    if (threeBundlePromise) return threeBundlePromise;
    threeBundlePromise = Promise.all([
      import("https://esm.sh/three@0.169.0"),
      import("https://esm.sh/three@0.169.0/examples/jsm/loaders/FBXLoader.js"),
      import("https://esm.sh/three@0.169.0/examples/jsm/exporters/GLTFExporter.js")
    ]).then(([THREE, fbxMod, expMod]) => ({
      THREE,
      FBXLoader: fbxMod.FBXLoader,
      GLTFExporter: expMod.GLTFExporter
    }));
    return threeBundlePromise;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
  }

  function randomSuffix(len = 5) {
    const chars = "abcdefghjkmnpqrstuvwxyz23456789";
    let out = "";
    for (let i = 0; i < len; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function slugify(str) {
    const map = {
      ç: "c", Ç: "c", ğ: "g", Ğ: "g", ı: "i", İ: "i",
      ö: "o", Ö: "o", ş: "s", Ş: "s", ü: "u", Ü: "u"
    };
    return String(str || "")
      .replace(/[çÇğĞıİöÖşŞüÜ]/g, (ch) => map[ch] || ch)
      .toLowerCase()
      .replace(/\.[^.]+$/, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 42);
  }

  function buildClientUrl(slug) {
    const base =
      window.location.protocol === "file:"
        ? `https://${REPO_OWNER}.github.io/${REPO_NAME}/`
        : `${window.location.origin}${window.location.pathname}`;
    return `${base}?model=${encodeURIComponent(slug)}`;
  }

  function getSavedToken() {
    try {
      return localStorage.getItem(TOKEN_STORAGE_KEY) || "";
    } catch {
      return "";
    }
  }

  function saveToken(token) {
    try {
      if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
      else localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // ignore storage quota/privacy errors
    }
  }

  async function ghRequest(path, options = {}) {
    const token = getSavedToken();
    const headers = Object.assign(
      {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28"
      },
      options.headers || {}
    );
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(`https://api.github.com${path}`, {
      ...options,
      headers
    });

    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }

    if (!res.ok) {
      const msg = (data && data.message) || `GitHub HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const comma = result.indexOf(",");
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error("Dosya okunamadı."));
      reader.readAsDataURL(blob);
    });
  }

  function downscaleImageIfNeeded(image, maxSize) {
    if (!image) return image;
    const width = image.width || image.naturalWidth || 0;
    const height = image.height || image.naturalHeight || 0;
    if (!width || !height) return image;
    if (width <= maxSize && height <= maxSize) return image;

    const scale = maxSize / Math.max(width, height);
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0, targetW, targetH);
    return canvas;
  }

  function normalizeMaterialForGLTF(THREE, mat, maxTexSize) {
    if (!mat) return mat;
    const texProps = ["map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "aoMap"];

    const convertOne = (m) => {
      let target = m;
      if (!m.isMeshStandardMaterial && !m.isMeshPhysicalMaterial) {
        target = new THREE.MeshStandardMaterial({
          name: m.name || "",
          color: m.color ? m.color.clone() : new THREE.Color(0xffffff),
          map: m.map || null,
          normalMap: m.normalMap || null,
          emissive: m.emissive ? m.emissive.clone() : new THREE.Color(0x000000),
          emissiveMap: m.emissiveMap || null,
          transparent: Boolean(m.transparent),
          opacity: typeof m.opacity === "number" ? m.opacity : 1,
          side: m.side ?? THREE.FrontSide,
          roughness: 0.72,
          metalness: 0.04
        });
      }

      if (maxTexSize) {
        for (const prop of texProps) {
          const tex = target[prop];
          if (tex && tex.image) {
            const resized = downscaleImageIfNeeded(tex.image, maxTexSize);
            if (resized !== tex.image) {
              tex.image = resized;
              tex.needsUpdate = true;
            }
          }
        }
      }

      if (target.map) {
        target.map.colorSpace = THREE.SRGBColorSpace;
      }
      return target;
    };

    return Array.isArray(mat) ? mat.map(convertOne) : convertOne(mat);
  }

  async function convertFbxToGlb(fbxFile, extraFiles, options, onProgress) {
    onProgress("3D dönüştürücü yükleniyor...");
    const { THREE, FBXLoader, GLTFExporter } = await loadThreeBundle();

    const extraUrls = new Map();
    const createdUrls = [];

    for (const file of extraFiles) {
      const url = URL.createObjectURL(file);
      createdUrls.push(url);
      extraUrls.set(file.name.toLowerCase(), url);
    }

    const fbxUrl = URL.createObjectURL(fbxFile);
    createdUrls.push(fbxUrl);

    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) => {
      const clean = decodeURIComponent(url.split("?")[0]).replace(/\\/g, "/");
      const baseName = clean.split("/").pop().toLowerCase();
      if (extraUrls.has(baseName)) {
        return extraUrls.get(baseName);
      }
      return url;
    });

    try {
      onProgress("FBX dosyası ayrıştırılıyor...");
      const loader = new FBXLoader(manager);
      const root = await loader.loadAsync(fbxUrl);

      // Remove lights/cameras from exported scene so <model-viewer> studio lighting stays consistent
      const toRemove = [];
      root.traverse((obj) => {
        if (obj.isLight || obj.isCamera) {
          toRemove.push(obj);
        } else if (obj.isMesh && obj.material) {
          obj.material = normalizeMaterialForGLTF(
            THREE,
            obj.material,
            options.optimizeMobile ? 2048 : 0
          );
        }
      });
      toRemove.forEach((obj) => obj.parent && obj.parent.remove(obj));

      // Normalize scale & center so camera framing works consistently on all devices
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z);

      const wrapper = new THREE.Group();
      wrapper.name = "TattooPreviewRoot";
      root.position.sub(center);
      if (maxDim > 0 && Number.isFinite(maxDim)) {
        const scale = 2 / maxDim;
        root.scale.multiplyScalar(scale);
        root.position.multiplyScalar(scale);
      }
      wrapper.add(root);

      onProgress("Mobil uyumlu GLB oluşturuluyor...");
      const exporter = new GLTFExporter();
      const glbBuffer = await exporter.parseAsync(wrapper, {
        binary: true,
        onlyVisible: true,
        maxTextureSize: options.optimizeMobile ? 2048 : 4096
      });

      return new Blob([glbBuffer], { type: "model/gltf-binary" });
    } finally {
      createdUrls.forEach((u) => URL.revokeObjectURL(u));
    }
  }

  function setLog(message, type = "") {
    const el = overlayEl.querySelector("#upload3dLog");
    el.textContent = message;
    el.className = "upload3dLog" + (type ? ` ${type}` : "");
  }

  function updatePublishButtonState() {
    const btn = overlayEl.querySelector("#upload3dPublishBtn");
    const slug = slugify(overlayEl.querySelector("#upload3dSlug").value);
    btn.disabled = !(preparedGlbBlob && tokenValid && slug);
  }

  async function showPreviewBlob(blob) {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
    }
    previewObjectUrl = URL.createObjectURL(blob);

    await window.Flash3DViewer.ensureModelViewerLoaded();
    const mv = overlayEl.querySelector("#upload3dPreviewViewer");
    const emptyEl = overlayEl.querySelector("#upload3dPreviewEmpty");
    mv.setAttribute("src", previewObjectUrl);
    emptyEl.style.display = "none";
  }

  async function processDroppedFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    lastDroppedFiles = files;

    const primary = files.find((f) => /\.(glb|fbx)$/i.test(f.name));
    const infoEl = overlayEl.querySelector("#upload3dFileInfo");
    const shareBox = overlayEl.querySelector("#upload3dShareBox");
    shareBox.classList.remove("visible");

    if (!primary) {
      preparedGlbBlob = null;
      infoEl.classList.remove("visible");
      setLog("Lütfen bir .fbx veya .glb dosyası seçin.", "error");
      updatePublishButtonState();
      return;
    }

    const slugInput = overlayEl.querySelector("#upload3dSlug");
    const titleInput = overlayEl.querySelector("#upload3dTitle");
    if (!slugInput.value.trim()) {
      const baseSlug = slugify(primary.name) || "model";
      slugInput.value = `${baseSlug}-${randomSuffix(4)}`;
    }
    if (!titleInput.value.trim()) {
      titleInput.value = primary.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
    }

    const isFbx = /\.fbx$/i.test(primary.name);
    const optimizeMobile = overlayEl.querySelector("#upload3dOptimize").checked;
    const extraFiles = files.filter((f) => f !== primary);

    infoEl.textContent = `Seçilen dosya: ${primary.name} (${formatBytes(primary.size)})`;
    infoEl.classList.add("visible");

    try {
      if (isFbx) {
        preparedGlbBlob = null;
        updatePublishButtonState();
        const glbBlob = await convertFbxToGlb(
          primary,
          extraFiles,
          { optimizeMobile },
          (step) => setLog(step)
        );
        preparedGlbBlob = glbBlob;
        infoEl.textContent =
          `${primary.name} (${formatBytes(primary.size)}) → Mobil GLB hazır (${formatBytes(glbBlob.size)})`;
        setLog("FBX başarıyla mobil uyumlu GLB'ye dönüştürüldü. Önizlemeyi kontrol edip yükleyebilirsiniz.", "success");
      } else {
        preparedGlbBlob = primary;
        setLog("GLB dosyası hazır. Önizlemeyi kontrol edip yükleyebilirsiniz.", "success");
      }

      if (preparedGlbBlob.size > 25 * 1024 * 1024) {
        setLog(
          `Uyarı: Dosya boyutu ${formatBytes(preparedGlbBlob.size)}. Mobilde hızlı açılması için 25 MB altı önerilir.`,
          "error"
        );
      }

      await showPreviewBlob(preparedGlbBlob);
    } catch (err) {
      console.error(err);
      preparedGlbBlob = null;
      setLog(`Dönüştürme hatası: ${err.message}`, "error");
    }

    updatePublishButtonState();
  }

  async function verifyTokenAndRefreshList() {
    const badge = overlayEl.querySelector("#upload3dTokenBadge");
    const token = getSavedToken();
    tokenValid = false;

    if (!token) {
      badge.textContent = "BAĞLI DEĞİL";
      badge.className = "upload3dTokenBadge";
      renderModelList([]);
      updatePublishButtonState();
      return;
    }

    badge.textContent = "KONTROL EDİLİYOR...";
    badge.className = "upload3dTokenBadge";

    try {
      const repo = await ghRequest(`/repos/${REPO_OWNER}/${REPO_NAME}`);
      if (!repo.permissions || !repo.permissions.push) {
        throw new Error("Token bu depoya yazma (Contents: Read & Write) yetkisine sahip değil.");
      }
      tokenValid = true;
      badge.textContent = `BAĞLI · ${REPO_OWNER}/${REPO_NAME}`;
      badge.className = "upload3dTokenBadge connected";
      await loadExistingModels();
    } catch (err) {
      tokenValid = false;
      badge.textContent = "TOKEN HATALI";
      badge.className = "upload3dTokenBadge";
      setLog(`GitHub bağlantı hatası: ${err.message}`, "error");
    }

    updatePublishButtonState();
  }

  async function getFileSha(repoPath) {
    try {
      const data = await ghRequest(
        `/repos/${REPO_OWNER}/${REPO_NAME}/contents/${encodeURIComponent(repoPath).replace(/%2F/g, "/")}?ref=${BRANCH}`
      );
      return data && data.sha ? data.sha : null;
    } catch (err) {
      if (err.status === 404) return null;
      throw err;
    }
  }

  async function putRepoFile(repoPath, base64Content, commitMessage) {
    const sha = await getFileSha(repoPath);
    const body = {
      message: commitMessage,
      content: base64Content,
      branch: BRANCH
    };
    if (sha) body.sha = sha;

    return ghRequest(
      `/repos/${REPO_OWNER}/${REPO_NAME}/contents/${encodeURIComponent(repoPath).replace(/%2F/g, "/")}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }
    );
  }

  async function deleteRepoFile(repoPath, commitMessage) {
    const sha = await getFileSha(repoPath);
    if (!sha) return;
    return ghRequest(
      `/repos/${REPO_OWNER}/${REPO_NAME}/contents/${encodeURIComponent(repoPath).replace(/%2F/g, "/")}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: commitMessage,
          sha,
          branch: BRANCH
        })
      }
    );
  }

  async function loadExistingModels() {
    if (!tokenValid) return;
    try {
      const items = await ghRequest(
        `/repos/${REPO_OWNER}/${REPO_NAME}/contents/models?ref=${BRANCH}`
      );
      const glbs = Array.isArray(items)
        ? items.filter((item) => item.type === "file" && /\.glb$/i.test(item.name))
        : [];
      renderModelList(glbs);
    } catch (err) {
      if (err.status === 404) {
        renderModelList([]);
      }
    }
  }

  function renderModelList(items) {
    const container = overlayEl.querySelector("#upload3dListItems");
    if (!items.length) {
      container.innerHTML = `<div class="upload3dHelp">Henüz yüklenmiş 3D model yok.</div>`;
      return;
    }

    container.innerHTML = "";
    items.forEach((item) => {
      const slug = item.name.replace(/\.glb$/i, "");
      const link = buildClientUrl(slug);

      const row = document.createElement("div");
      row.className = "upload3dListItem";
      row.innerHTML = `
        <div class="upload3dListMeta">
          <div class="upload3dListName">${slug}</div>
          <div class="upload3dListSub">${formatBytes(item.size)} · ?model=${slug}</div>
        </div>
        <div class="upload3dListActions">
          <button type="button" class="upload3dSecondaryBtn" data-action="copy">LİNK KOPYALA</button>
          <button type="button" class="upload3dSecondaryBtn" data-action="open">AÇ</button>
          <button type="button" class="upload3dSecondaryBtn upload3dDangerBtn" data-action="delete">SİL</button>
        </div>
      `;

      row.querySelector('[data-action="copy"]').addEventListener("click", async (e) => {
        await copyText(link);
        const btn = e.currentTarget;
        btn.textContent = "KOPYALANDI";
        setTimeout(() => (btn.textContent = "LİNK KOPYALA"), 1600);
      });

      row.querySelector('[data-action="open"]').addEventListener("click", () => {
        window.open(link, "_blank", "noopener");
      });

      row.querySelector('[data-action="delete"]').addEventListener("click", async (e) => {
        if (!window.confirm(`"${slug}" modelini GitHub'dan silmek istediğinize emin misiniz?`)) {
          return;
        }
        e.currentTarget.disabled = true;
        setLog(`"${slug}" siliniyor...`);
        try {
          await deleteRepoFile(`models/${slug}.glb`, `Remove 3D model ${slug}`);
          await deleteRepoFile(`models/${slug}.json`, `Remove 3D model metadata ${slug}`);
          setLog(`"${slug}" silindi.`, "success");
          await loadExistingModels();
        } catch (err) {
          setLog(`Silme hatası: ${err.message}`, "error");
          e.currentTarget.disabled = false;
        }
      });

      container.appendChild(row);
    });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
  }

  async function publishModel() {
    if (!preparedGlbBlob || !tokenValid) return;

    const slugInput = overlayEl.querySelector("#upload3dSlug");
    const titleInput = overlayEl.querySelector("#upload3dTitle");
    const noteInput = overlayEl.querySelector("#upload3dNote");
    const publishBtn = overlayEl.querySelector("#upload3dPublishBtn");

    const slug = slugify(slugInput.value);
    if (!slug) {
      setLog("Geçerli bir link kodu girin (ör. ahmet-kol-x4k2).", "error");
      return;
    }

    publishBtn.disabled = true;
    setLog("GLB dosyası GitHub'a yükleniyor...");

    try {
      const base64Glb = await blobToBase64(preparedGlbBlob);
      await putRepoFile(
        `models/${slug}.glb`,
        base64Glb,
        `Add 3D tattoo preview model: ${slug}`
      );

      const title = titleInput.value.trim();
      const note = noteInput.value.trim();
      if (title || note) {
        setLog("Model bilgileri kaydediliyor...");
        const metaJson = JSON.stringify(
          {
            title: title || slug,
            note,
            createdAt: new Date().toISOString()
          },
          null,
          2
        );
        const metaBase64 = btoa(unescape(encodeURIComponent(metaJson)));
        await putRepoFile(
          `models/${slug}.json`,
          metaBase64,
          `Add 3D preview metadata: ${slug}`
        );
      }

      const clientUrl = buildClientUrl(slug);
      await copyText(clientUrl);

      const shareBox = overlayEl.querySelector("#upload3dShareBox");
      overlayEl.querySelector("#upload3dShareUrl").textContent = clientUrl;
      shareBox.classList.add("visible");

      setLog(
        "Yüklendi ve müşteri linki panoya kopyalandı! (GitHub Pages yayını ~30–60 saniye içinde aktif olur.)",
        "success"
      );

      await loadExistingModels();
    } catch (err) {
      console.error(err);
      setLog(`Yükleme hatası: ${err.message}`, "error");
    } finally {
      updatePublishButtonState();
    }
  }

  function buildUploadOverlay() {
    if (overlayEl) return overlayEl;

    const section = document.createElement("section");
    section.id = "upload3dOverlay";
    section.className = "upload3dOverlay";
    section.setAttribute("aria-label", "3D Model Upload Studio");
    section.setAttribute("aria-hidden", "true");

    section.innerHTML = `
      <div class="upload3dInner">
        <header class="upload3dTopBar">
          <div class="upload3dTopLeft">
            <button id="upload3dBackBtn" class="model3dBackBtn" type="button" aria-label="Ana menüye dön">
              <span aria-hidden="true"></span>
            </button>
            <div>
              <h1 class="upload3dHeading">3D PREVIEW STUDIO</h1>
              <p class="upload3dSub">Gizli yükleme ekranı · FBX dosyaları otomatik mobil GLB'ye dönüştürülür</p>
            </div>
          </div>
          <div id="upload3dTokenBadge" class="upload3dTokenBadge">BAĞLI DEĞİL</div>
        </header>

        <div class="upload3dCard" style="margin-bottom: 22px;">
          <h2 class="upload3dSectionTitle">1. GitHub Yetki Anahtarı (Sadece Sizin Tarayıcınızda Saklanır)</h2>
          <div class="upload3dRow">
            <input id="upload3dTokenInput" class="upload3dInput" type="password" placeholder="github_pat_..." autocomplete="off" />
            <button id="upload3dSaveTokenBtn" class="upload3dSecondaryBtn" type="button">BAĞLAN</button>
            <button id="upload3dClearTokenBtn" class="upload3dSecondaryBtn" type="button">TEMİZLE</button>
          </div>
          <p class="upload3dHelp">
            Bu ekrandan sadece siz yükleme yapabilirsiniz.
            <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub Fine-grained Token</a>
            oluştururken yalnızca <strong>xenitis-archive/flash</strong> deposunu seçip
            <strong>Contents: Read and write</strong> yetkisi vermeniz yeterlidir.
          </p>
        </div>

        <div class="upload3dGrid">
          <div class="upload3dCard">
            <h2 class="upload3dSectionTitle">2. 3D Model Yükle (.FBX veya .GLB)</h2>

            <div id="upload3dDropzone" class="upload3dDropzone">
              <input id="upload3dFileInput" type="file" accept=".fbx,.glb,.png,.jpg,.jpeg,.webp" multiple />
              <div class="upload3dDropTitle">DOSYAYI BURAYA SÜRÜKLEYİN VEYA SEÇİN</div>
              <div class="upload3dDropSub">
                .fbx (otomatik GLB'ye çevrilir) veya .glb desteklenir.<br>
                FBX harici doku kullanıyorsa PNG/JPG dosyalarını birlikte seçebilirsiniz.
              </div>
            </div>

            <div id="upload3dFileInfo" class="upload3dFileInfo"></div>

            <div class="upload3dField">
              <label class="upload3dLabel" for="upload3dSlug">Müşteri Link Kodu (?model=...)</label>
              <div class="upload3dRow">
                <input id="upload3dSlug" class="upload3dInput" type="text" placeholder="ornek-kol-x7k2" />
                <button id="upload3dRandomSlugBtn" class="upload3dSecondaryBtn" type="button">RASTGELE</button>
              </div>
            </div>

            <div class="upload3dField">
              <label class="upload3dLabel" for="upload3dTitle">Başlık (Opsiyonel)</label>
              <input id="upload3dTitle" class="upload3dInput" type="text" placeholder="Ön Kol Dövme Önizleme" />
            </div>

            <div class="upload3dField">
              <label class="upload3dLabel" for="upload3dNote">Müşteriye Kısa Not (Opsiyonel)</label>
              <input id="upload3dNote" class="upload3dInput" type="text" placeholder="Yerleşim ve boyut kontrolü için döndürerek inceleyebilirsin" />
            </div>

            <label class="upload3dCheckRow">
              <input id="upload3dOptimize" type="checkbox" checked />
              <span>Mobil için dokuları optimize et (max 2048px — hızlı yükleme)</span>
            </label>

            <button id="upload3dPublishBtn" class="upload3dPrimaryBtn" type="button" disabled>
              YÜKLE VE MÜŞTERİ LİNKİ OLUŞTUR
            </button>

            <div id="upload3dLog" class="upload3dLog"></div>

            <div id="upload3dShareBox" class="upload3dShareBox">
              <div class="upload3dLabel" style="margin-bottom:2px; color:#9bf0b8;">MÜŞTERİ LİNKİ HAZIR</div>
              <div id="upload3dShareUrl" class="upload3dShareUrl"></div>
              <div class="upload3dRow">
                <button id="upload3dCopyShareBtn" class="upload3dSecondaryBtn" type="button">LİNKİ KOPYALA</button>
                <button id="upload3dOpenShareBtn" class="upload3dSecondaryBtn" type="button">YENİ SEKMEDE AÇ</button>
              </div>
            </div>
          </div>

          <div class="upload3dCard">
            <h2 class="upload3dSectionTitle">3. Canlı 3D Önizleme</h2>
            <div class="upload3dPreviewBox">
              <model-viewer
                id="upload3dPreviewViewer"
                camera-controls
                touch-action="none"
                interaction-prompt="none"
                environment-image="neutral"
                tone-mapping="neutral"
                exposure="1.05"
                shadow-intensity="0.65"
                camera-orbit="0deg 78deg auto">
              </model-viewer>
              <div id="upload3dPreviewEmpty" class="upload3dPreviewEmpty">
                Model seçtiğinizde burada anlık 3D önizleme görünür
              </div>
            </div>
            <p class="upload3dHelp">
              Müşteriniz linke tıkladığında tam ekran olarak bu ışık ve akıcılıkla inceleyecektir.
            </p>
          </div>
        </div>

        <div class="upload3dCard upload3dList">
          <h2 class="upload3dSectionTitle">Yüklenmiş Müşteri Modelleri</h2>
          <div id="upload3dListItems" class="upload3dListItems">
            <div class="upload3dHelp">Modelleri görmek için yukarıdan GitHub token ile bağlanın.</div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(section);
    overlayEl = section;

    const tokenInput = section.querySelector("#upload3dTokenInput");
    const dropzone = section.querySelector("#upload3dDropzone");
    const fileInput = section.querySelector("#upload3dFileInput");
    const slugInput = section.querySelector("#upload3dSlug");
    const optimizeCheckbox = section.querySelector("#upload3dOptimize");

    tokenInput.value = getSavedToken();

    section.querySelector("#upload3dBackBtn").addEventListener("click", closeUploadStudio);

    section.querySelector("#upload3dSaveTokenBtn").addEventListener("click", () => {
      saveToken(tokenInput.value.trim());
      verifyTokenAndRefreshList();
    });

    section.querySelector("#upload3dClearTokenBtn").addEventListener("click", () => {
      tokenInput.value = "";
      saveToken("");
      verifyTokenAndRefreshList();
      setLog("Token tarayıcıdan temizlendi.");
    });

    section.querySelector("#upload3dRandomSlugBtn").addEventListener("click", () => {
      slugInput.value = `tattoo-${randomSuffix(6)}`;
      updatePublishButtonState();
    });

    slugInput.addEventListener("input", updatePublishButtonState);

    optimizeCheckbox.addEventListener("change", () => {
      if (lastDroppedFiles.length && lastDroppedFiles.some((f) => /\.fbx$/i.test(f.name))) {
        processDroppedFiles(lastDroppedFiles);
      }
    });

    fileInput.addEventListener("change", (e) => {
      processDroppedFiles(e.target.files);
    });

    ["dragenter", "dragover"].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.add("dragover");
      });
    });

    ["dragleave", "drop"].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.remove("dragover");
      });
    });

    dropzone.addEventListener("drop", (e) => {
      processDroppedFiles(e.dataTransfer.files);
    });

    section.querySelector("#upload3dPublishBtn").addEventListener("click", publishModel);

    section.querySelector("#upload3dCopyShareBtn").addEventListener("click", async (e) => {
      const url = section.querySelector("#upload3dShareUrl").textContent;
      await copyText(url);
      e.currentTarget.textContent = "KOPYALANDI";
      setTimeout(() => (e.currentTarget.textContent = "LİNKİ KOPYALA"), 1600);
    });

    section.querySelector("#upload3dOpenShareBtn").addEventListener("click", () => {
      const url = section.querySelector("#upload3dShareUrl").textContent;
      if (url) window.open(url, "_blank", "noopener");
    });

    return overlayEl;
  }

  async function openUploadStudio() {
    buildUploadOverlay();
    if (typeof window.closeGallery === "function") window.closeGallery();
    if (typeof window.closeCalculator === "function") window.closeCalculator();
    if (window.Flash3DViewer) window.Flash3DViewer.close();

    overlayEl.classList.add("active");
    overlayEl.setAttribute("aria-hidden", "false");
    document.title = "3D STUDIO — FLASH ARCHIVE";

    verifyTokenAndRefreshList();
  }

  function closeUploadStudio() {
    if (!overlayEl) return;
    overlayEl.classList.remove("active");
    overlayEl.setAttribute("aria-hidden", "true");
    document.title = "FLASH ARCHIVE";

    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("upload")) {
        url.searchParams.delete("upload");
        window.history.replaceState({}, "", url.pathname + url.search + url.hash);
      }
    } catch {
      // ignore
    }
  }

  window.Flash3DUpload = {
    open: openUploadStudio,
    close: closeUploadStudio
  };
})();
