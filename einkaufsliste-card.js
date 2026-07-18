/*
 * einkaufsliste-card  v2.4
 * Custom Lovelace card for Home Assistant (todo.einkaufsliste)
 *
 * Idee & Konzept : Walt
 * Umsetzung      : Claude (Anthropic), im Auftrag von Walt
 * Lizenz         : MIT
 * Daten          : OpenFoodFacts (ODbL) – https://openfoodfacts.org
 * Repo           : https://github.com/waltkemper/einkaufsliste-card
 *
 * Einkaufsliste nach Warengruppen (Laufreihenfolge, ohne Überschriften),
 * tippsicheres Abhaken, Editor (Name/Menge/Warengruppe), Suche,
 * Barcode-Scanner (Kamera + Fingerscanner) mit OpenFoodFacts-Bild.
 * Metadaten in /local/einkaufsliste-meta.json, Rückschreiben via
 * shell_command.einkaufsliste_meta_save (base64).
 */

const META_URL_DEFAULT = "/local/einkaufsliste-meta.json";
const OFF_URL = "https://world.openfoodfacts.org/api/v2/product/";
const OFF_FIELDS = "product_name,product_name_de,generic_name,generic_name_de,brands,image_front_url,image_front_small_url,image_url";

function parseSummary(summary) {
  let s = summary || "";
  let qty = 1;
  const m = s.match(/^\s*(\d+)\s*[×xX*]\s*/);
  if (m) { qty = parseInt(m[1], 10) || 1; s = s.slice(m[0].length); }
  const arr = Array.from(s);
  let emoji = "";
  while (arr.length) {
    const last = arr[arr.length - 1];
    const cp = last.codePointAt(0);
    if (cp >= 0x2190 || last === " " || last === "\t" || cp === 0x200d || cp === 0xfe0f) {
      if (cp >= 0x2190 && last !== " " && last !== "\t") emoji = last + emoji;
      arr.pop();
    } else break;
  }
  const name = arr.join("").trim();
  return { qty, name, emoji: emoji.trim() };
}

function buildSummary(qty, name, emoji) {
  let s = "";
  if (qty && qty > 1) s += qty + "× ";
  s += name;
  if (emoji) s += " " + emoji;
  return s;
}

function cleanKey(summary) { return parseSummary(summary).name.toLowerCase(); }
function b64encode(str) { return btoa(unescape(encodeURIComponent(str))); }

function esc(s) {
  return (s == null ? "" : String(s))
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

class EinkaufslisteCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._hass = null;
    this._config = {};
    this._meta = null;
    this._items = [];
    this._loadingMeta = false;
    this._editUid = null;
    this._showGroups = false;
    this._lastToken = null;
    this._saving = false;
    this._error = null;
    this._built = false;
    // scanner state
    this._scanOpen = false;
    this._scanStep = "camera";
    this._scanMsg = "";
    this._scanBarcode = "";
    this._scanProduct = null;
    this._scanName = "";
    this._scanQty = 1;
    this._scanGroup = "";
    this._stream = null;
    this._scanTimer = null;
    this._detector = null;
    this._scanBusy = false;
    // search state
    this._searchOpen = false;
    this._searchQuery = "";
  }

  setConfig(config) {
    if (!config.entity) throw new Error("Pflichtfeld 'entity' (todo.*) fehlt");
    this._config = Object.assign({ title: "Einkaufsliste", meta_url: META_URL_DEFAULT }, config);
    this._render();
  }

  getCardSize() { return 10; }
  disconnectedCallback() { this._stopTimer(); this._stopCamera(); }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first) { this._loadMeta(); this._fetchItems(); }
    else {
      const st = hass.states[this._config.entity];
      const token = st ? st.state + "|" + st.last_changed : null;
      if (token !== this._lastToken) { this._lastToken = token; this._fetchItems(); }
    }
  }

  _defaultMeta() { return { version: 1, groups: [], assign: {}, images: {} }; }

  async _loadMeta() {
    if (this._loadingMeta) return;
    this._loadingMeta = true;
    try {
      const r = await fetch(this._config.meta_url + "?t=" + Date.now(), { cache: "no-store" });
      this._meta = r.ok ? await r.json() : this._defaultMeta();
    } catch (e) { this._meta = this._defaultMeta(); }
    if (!this._meta.groups) this._meta.groups = [];
    if (!this._meta.assign) this._meta.assign = {};
    if (!this._meta.images) this._meta.images = {};
    this._loadingMeta = false;
    this._render();
  }

  async _fetchItems() {
    if (!this._hass) return;
    try {
      const res = await this._hass.connection.sendMessagePromise({
        type: "todo/item/list", entity_id: this._config.entity,
      });
      this._items = (res && res.items) ? res.items : [];
      const st = this._hass.states[this._config.entity];
      this._lastToken = st ? st.state + "|" + st.last_changed : null;
      this._error = null;
      this._render();
    } catch (e) { this._error = "Liste konnte nicht geladen werden: " + e; this._render(); }
  }

  async _saveMeta() {
    if (!this._hass) return;
    this._saving = true; this._render();
    try {
      await this._hass.callService("shell_command", "einkaufsliste_meta_save", {
        b64: b64encode(JSON.stringify(this._meta)),
      });
      this._error = null;
    } catch (e) {
      this._error = "Warengruppen/Bilder speichern fehlgeschlagen (Schreibdienst aktiv?). Gilt nur bis Neuladen.";
    }
    this._saving = false; this._render();
  }

  _groupById(id) { return (this._meta.groups || []).find((g) => g.id === id); }
  _assignOf(item) { return (this._meta.assign || {})[cleanKey(item.summary)] || null; }
  _imgOf(item) { return (this._meta.images || {})[cleanKey(item.summary)] || null; }
  _itemByUid(uid) { return this._items.find((i) => i.uid === uid); }

  _groupOptions(cur) {
    return ['<option value="">— unsortiert —</option>'].concat(
      (this._meta.groups || []).map((g) =>
        `<option value="${esc(g.id)}"${g.id === cur ? " selected" : ""}>${esc((g.emoji ? g.emoji + " " : "") + g.name)}</option>`)
    ).join("");
  }

  async _toggle(item) {
    if (!item) return;
    const status = item.status === "completed" ? "needs_action" : "completed";
    item.status = status; this._render();
    try {
      await this._hass.callService("todo", "update_item", { entity_id: this._config.entity, item: item.uid, status });
    } catch (e) { this._error = "Abhaken fehlgeschlagen: " + e; }
    this._fetchItems();
  }

  async _addItem(text) {
    text = (text || "").trim(); if (!text) return;
    try {
      await this._hass.callService("todo", "add_item", { entity_id: this._config.entity, item: text });
    } catch (e) { this._error = "Hinzufügen fehlgeschlagen: " + e; }
    this._fetchItems();
  }

  _addOrScan(v) {
    v = (v || "").trim(); if (!v) return;
    if (/^\d{8,14}$/.test(v)) this._openScanWith(v);
    else this._addItem(v);
  }

  _openScanWith(code) {
    this._scanOpen = true; this._searchOpen = false; this._editUid = null; this._showGroups = false;
    this._scanProduct = null; this._scanName = ""; this._scanQty = 1; this._scanGroup = ""; this._scanBusy = false;
    this._render();
    this._onDetected(code);
  }

  async _saveItemEdit(item, name, qty, emoji, group) {
    name = (name || "").trim(); if (!name) return;
    const oldKey = cleanKey(item.summary);
    const newKey = name.toLowerCase();
    if (oldKey && oldKey !== newKey) {
      delete this._meta.assign[oldKey];
      if (this._meta.images[oldKey] && !this._meta.images[newKey]) { this._meta.images[newKey] = this._meta.images[oldKey]; delete this._meta.images[oldKey]; }
    }
    if (group) this._meta.assign[newKey] = group; else delete this._meta.assign[newKey];
    const newSummary = buildSummary(qty, name, emoji);
    await this._saveMeta();
    if (newSummary !== item.summary) {
      try {
        await this._hass.callService("todo", "update_item", { entity_id: this._config.entity, item: item.uid, rename: newSummary });
      } catch (e) { this._error = "Umbenennen fehlgeschlagen: " + e; }
    }
    this._editUid = null;
    this._fetchItems();
  }

  async _deleteItem(item) {
    try {
      await this._hass.callService("todo", "remove_item", { entity_id: this._config.entity, item: item.uid });
    } catch (e) { this._error = "Löschen fehlgeschlagen: " + e; }
    this._editUid = null;
    this._fetchItems();
  }

  async _clearCompleted() {
    try {
      await this._hass.callService("todo", "remove_completed_items", { entity_id: this._config.entity });
    } catch (e) { this._error = "Erledigte löschen fehlgeschlagen: " + e; }
    this._fetchItems();
  }

  async _addGroup(name, emoji) {
    name = (name || "").trim(); if (!name) return;
    const id = "g_" + Date.now().toString(36);
    this._meta.groups.push({ id, name, emoji: (emoji || "").trim() });
    await this._saveMeta();
  }
  async _renameGroup(id, name, emoji) {
    const g = this._groupById(id); if (!g) return;
    g.name = (name || "").trim() || g.name; g.emoji = (emoji || "").trim();
    await this._saveMeta();
  }
  async _deleteGroup(id) {
    this._meta.groups = this._meta.groups.filter((g) => g.id !== id);
    for (const k of Object.keys(this._meta.assign)) if (this._meta.assign[k] === id) delete this._meta.assign[k];
    await this._saveMeta();
  }
  async _moveGroup(id, dir) {
    const gs = this._meta.groups; const i = gs.findIndex((g) => g.id === id);
    const j = i + dir; if (i < 0 || j < 0 || j >= gs.length) return;
    const t = gs[i]; gs[i] = gs[j]; gs[j] = t;
    await this._saveMeta();
  }

  // ---------- Scanner ----------
  _openScan() {
    this._scanOpen = true; this._scanStep = "input"; this._scanMsg = "";
    this._scanBarcode = ""; this._scanProduct = null; this._scanName = ""; this._scanQty = 1; this._scanGroup = "";
    this._editUid = null; this._showGroups = false; this._scanBusy = false;
    this._render();
    this._focusEan();
  }

  _focusEan() {
    const el = this.shadowRoot.getElementById("scan-ean");
    if (el && this.shadowRoot.activeElement !== el) { try { el.focus(); } catch (e) {} }
  }

  async _openCamera() {
    this._scanStep = "camera"; this._scanMsg = ""; this._render();
    await this._startCamera();
  }

  async _startCamera() {
    if (!("BarcodeDetector" in window)) {
      this._scanStep = "input";
      this._scanMsg = "Live-Scan hier nicht verfügbar — Fingerscanner/EAN benutzen.";
      this._render(); this._focusEan(); return;
    }
    try {
      if (!this._detector) this._detector = new window.BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"] });
      this._stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } } });
      this._render();
      this._attachVideo();
      this._startTimer();
    } catch (e) {
      this._scanStep = "input";
      this._scanMsg = "Kamera nicht verfügbar (" + (e && e.name ? e.name : e) + ") — Fingerscanner/EAN benutzen.";
      this._render(); this._focusEan();
    }
  }

  _attachVideo() {
    const v = this.shadowRoot.getElementById("scan-video");
    if (v && this._stream && v.srcObject !== this._stream) {
      v.srcObject = this._stream;
      v.setAttribute("playsinline", "true");
      const p = v.play(); if (p && p.catch) p.catch(() => {});
    }
  }

  _startTimer() { this._stopTimer(); this._scanTimer = setInterval(() => this._scanTick(), 350); }
  _stopTimer() { if (this._scanTimer) { clearInterval(this._scanTimer); this._scanTimer = null; } }
  _stopCamera() { if (this._stream) { try { this._stream.getTracks().forEach((t) => t.stop()); } catch (e) {} this._stream = null; } }

  async _scanTick() {
    if (!this._scanOpen || this._scanStep !== "camera" || this._scanBusy) return;
    const v = this.shadowRoot.getElementById("scan-video");
    if (!v || !v.videoWidth || !this._detector) return;
    try {
      const codes = await this._detector.detect(v);
      if (codes && codes.length && codes[0].rawValue) this._onDetected(codes[0].rawValue);
    } catch (e) { /* ignore per-frame errors */ }
  }

  async _onDetected(code) {
    if (this._scanBusy) return;
    this._scanBusy = true;
    this._stopTimer();
    this._scanBarcode = String(code).trim();
    this._scanStep = "lookup"; this._scanMsg = ""; this._render();
    const res = await this._lookupOFF(this._scanBarcode);
    const ok = res && !res.error;
    this._scanProduct = ok ? res : null;
    this._scanName = ok && res.name ? res.name : "";
    this._scanQty = 1;
    this._scanGroup = this._scanName ? (this._meta.assign[this._scanName.toLowerCase()] || "") : "";
    this._scanStep = "result";
    this._scanMsg = ok ? "" : ("OpenFoodFacts: " + esc(res && res.error ? res.error : "nichts gefunden") + " · Barcode " + esc(this._scanBarcode) + " — Namen selbst eingeben.");
    this._render();
    this._scanBusy = false;
  }

  async _lookupOFF(code) {
    const urls = [
      OFF_URL + encodeURIComponent(code) + ".json?fields=" + OFF_FIELDS,
      "https://world.openfoodfacts.org/api/v0/product/" + encodeURIComponent(code) + ".json",
    ];
    let lastErr = "";
    for (const url of urls) {
      try {
        const r = await fetch(url);
        if (!r.ok) { lastErr = "HTTP " + r.status; continue; }
        const j = await r.json();
        const p = j && j.product;
        if (!p) { lastErr = "kein Produkt in der Datenbank"; continue; }
        let name = (p.product_name_de || p.product_name || p.generic_name_de || p.generic_name || "").trim();
        if (!name && p.brands) name = String(p.brands).split(",")[0].trim();
        const image = p.image_front_url || p.image_front_small_url || p.image_url || p.image_small_url || "";
        if (name || image) return { name, image };
        lastErr = "Produkt ohne Name/Bild";
      } catch (e) {
        lastErr = (e && e.name ? e.name : "Fehler") + (e && e.message ? ": " + e.message : "");
      }
    }
    return { error: lastErr || "unbekannt" };
  }

  _scanAgain() {
    this._scanProduct = null; this._scanName = ""; this._scanBarcode = ""; this._scanMsg = ""; this._scanBusy = false;
    if (this._stream) { this._scanStep = "camera"; this._render(); this._attachVideo(); this._startTimer(); }
    else { this._scanStep = "input"; this._render(); this._focusEan(); }
  }

  async _confirmScan() {
    const root = this.shadowRoot;
    const name = (root.getElementById("scan-name").value || "").trim();
    if (!name) { this._scanMsg = "Bitte einen Namen eingeben."; this._render(); return; }
    const qty = Math.max(1, parseInt(root.getElementById("scan-qty").value, 10) || 1);
    const group = root.getElementById("scan-group").value;
    const key = name.toLowerCase();
    if (this._scanProduct && this._scanProduct.image) this._meta.images[key] = this._scanProduct.image;
    if (group) this._meta.assign[key] = group;
    await this._saveMeta();
    await this._addItem(buildSummary(qty, name, ""));
    this._scanProduct = null; this._scanName = ""; this._scanBarcode = "";
    this._scanMsg = name + " hinzugefügt ✓ — nächsten Artikel scannen.";
    if (this._stream) { this._scanStep = "camera"; this._render(); this._attachVideo(); this._startTimer(); }
    else { this._scanStep = "input"; this._render(); this._focusEan(); }
  }

  _closeScan() { this._stopTimer(); this._stopCamera(); this._scanOpen = false; this._scanBusy = false; this._render(); }

  // ---------- Search ----------
  _focusSearch() {
    const el = this.shadowRoot.getElementById("search-input");
    if (el && this.shadowRoot.activeElement !== el) { try { el.focus(); } catch (e) {} }
  }

  _searchResultsHtml() {
    const q = (this._searchQuery || "").trim().toLowerCase();
    if (!q) return `<div class="ghint">Tippe zum Suchen – auch Wortteile (z. B. „lakritz").</div>`;
    const matches = this._items.filter((i) => parseSummary(i.summary).name.toLowerCase().includes(q));
    if (!matches.length) return `<div class="ghint">Nichts gefunden für „${esc(this._searchQuery.trim())}".</div>`;
    const cmp = (a, b) => parseSummary(a.summary).name.localeCompare(parseSummary(b.summary).name, "de");
    const open = matches.filter((i) => i.status !== "completed").sort(cmp);
    const done = matches.filter((i) => i.status === "completed").sort(cmp);
    let h = open.map((i) => this._rowHtml(i)).join("");
    if (done.length) h += `<div class="donesep"><span>erledigt (${done.length})</span></div>` + done.map((i) => this._rowHtml(i)).join("");
    return h;
  }

  _searchHtml() {
    return `
      <div class="overlay">
        <div class="dialog">
          <div class="dh">Suchen<button class="x" data-act="search-close">✕</button></div>
          <div class="manual">
            <input id="search-input" type="text" autocomplete="off" placeholder="suchen …" value="${esc(this._searchQuery)}">
            <button data-act="search-clear" title="Neue Suche">↺</button>
          </div>
          <div id="search-results" class="sresults">${this._searchResultsHtml()}</div>
        </div>
      </div>`;
  }

  // ---------- rendering ----------
  _rowHtml(item) {
    const p = parseSummary(item.summary);
    const done = item.status === "completed";
    const img = this._imgOf(item);
    const icon = img
      ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy">`
      : `<span class="emoji">${esc(p.emoji || "🛒")}</span>`;
    const label = (p.qty > 1 ? `<b>${p.qty}×</b> ` : "") + esc(p.name);
    return `
      <div class="row${done ? " done" : ""}" data-act="toggle" data-uid="${esc(item.uid)}">
        <span class="box">${done ? "✔" : ""}</span>
        ${icon}
        <span class="name">${label}</span>
        <button class="pencil" title="Bearbeiten" data-act="edit" data-uid="${esc(item.uid)}">✏️</button>
      </div>`;
  }

  _editorHtml(item) {
    const p = parseSummary(item.summary);
    const cur = this._assignOf(item) || "";
    return `
      <div class="overlay">
        <div class="dialog">
          <div class="dh">Artikel bearbeiten</div>
          <label>Name</label>
          <input id="ed-name" type="text" value="${esc(p.name)}">
          <label>Menge</label>
          <div class="qty">
            <button data-act="qty-dec">−</button>
            <input id="ed-qty" type="number" min="1" value="${p.qty}">
            <button data-act="qty-inc">+</button>
          </div>
          <label>Symbol (Emoji, optional)</label>
          <input id="ed-emoji" type="text" value="${esc(p.emoji)}" maxlength="4">
          <label>Warengruppe</label>
          <select id="ed-group">${this._groupOptions(cur)}</select>
          <div class="drow">
            <button class="danger" data-act="edit-delete" data-uid="${esc(item.uid)}">Löschen</button>
            <span class="spacer"></span>
            <button data-act="edit-cancel">Abbrechen</button>
            <button class="primary" data-act="edit-save" data-uid="${esc(item.uid)}">Speichern</button>
          </div>
        </div>
      </div>`;
  }

  _groupsHtml() {
    const rows = (this._meta.groups || []).map((g, idx, arr) => `
      <div class="grow">
        <input class="ge" id="grp-emoji-${esc(g.id)}" value="${esc(g.emoji || "")}" maxlength="4">
        <input class="gn" id="grp-name-${esc(g.id)}" value="${esc(g.name)}">
        <button data-act="group-up" data-id="${esc(g.id)}" ${idx === 0 ? "disabled" : ""}>↑</button>
        <button data-act="group-down" data-id="${esc(g.id)}" ${idx === arr.length - 1 ? "disabled" : ""}>↓</button>
        <button data-act="group-save" data-id="${esc(g.id)}" title="Übernehmen">✔</button>
        <button class="danger" data-act="group-del" data-id="${esc(g.id)}" title="Löschen">✕</button>
      </div>`).join("");
    return `
      <div class="overlay">
        <div class="dialog">
          <div class="dh">Warengruppen verwalten</div>
          <div class="ghint">Reihenfolge = deine Laufreihenfolge im Laden.</div>
          ${rows || '<div class="ghint">Noch keine Gruppen.</div>'}
          <div class="grow add">
            <input class="ge" id="grp-emoji-new" placeholder="🛒" maxlength="4">
            <input class="gn" id="grp-name-new" placeholder="Neue Warengruppe">
            <button class="primary" data-act="group-add">Hinzufügen</button>
          </div>
          <div class="drow"><span class="spacer"></span><button data-act="groups-close">Schließen</button></div>
        </div>
      </div>`;
  }

  _scanHtml() {
    let body = "";
    if (this._scanStep === "input") {
      body = `
        <label>Barcode scannen oder EAN eintippen</label>
        <div class="manual">
          <input id="scan-ean" type="text" inputmode="numeric" autocomplete="off" placeholder="hier scannen / tippen …">
          <button class="primary" data-act="scan-manual">Suchen</button>
        </div>
        <div class="ghint">Fingerscanner: einfach scannen — die Nummer landet in diesem Feld und wird mit Enter ausgewertet.</div>
        <div class="drow"><button data-act="scan-camera">📷 Kamera benutzen</button><span class="spacer"></span></div>`;
    } else if (this._scanStep === "camera") {
      body = `
        <div class="scanwrap"><video id="scan-video" autoplay muted playsinline></video><div class="reticle"></div></div>
        <div class="ghint">Barcode ruhig in den Rahmen halten.</div>
        <div class="manual">
          <input id="scan-ean" type="text" inputmode="numeric" autocomplete="off" placeholder="oder EAN eintippen">
          <button data-act="scan-manual">OK</button>
        </div>
        <div class="drow"><button data-act="scan-input">⌨ Nur Eingabe / Fingerscanner</button><span class="spacer"></span></div>`;
    } else if (this._scanStep === "lookup") {
      body = `<div class="pad">Suche Produkt…</div>`;
    } else if (this._scanStep === "result") {
      const img = this._scanProduct && this._scanProduct.image
        ? `<img class="scanimg" src="${esc(this._scanProduct.image)}" alt="">`
        : `<div class="scanimg none">kein Bild</div>`;
      body = `
        <div class="resrow">${img}
          <div class="resfields">
            <label>Name</label>
            <input id="scan-name" type="text" value="${esc(this._scanName)}">
            <label>Menge</label>
            <div class="qty"><button data-act="scan-qty-dec">−</button><input id="scan-qty" type="number" min="1" value="${this._scanQty}"><button data-act="scan-qty-inc">+</button></div>
            <label>Warengruppe</label>
            <select id="scan-group">${this._groupOptions(this._scanGroup)}</select>
          </div>
        </div>
        <div class="drow">
          <button data-act="scan-again">↺ neu scannen</button>
          <span class="spacer"></span>
          <button class="primary" data-act="scan-confirm">Zur Liste</button>
        </div>`;
    }
    const msg = this._scanMsg ? `<div class="scanmsg">${esc(this._scanMsg)}</div>` : "";
    return `
      <div class="overlay">
        <div class="dialog">
          <div class="dh">Barcode scannen<button class="x" data-act="scan-close">✕</button></div>
          ${msg}
          ${body}
        </div>
      </div>`;
  }

  _render() {
    if (!this.shadowRoot) return;
    if (!this._built) {
      this.shadowRoot.addEventListener("click", (e) => this._onClick(e));
      this.shadowRoot.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || !e.target) return;
        if (e.target.id === "add-input") { const v = e.target.value.trim(); e.target.value = ""; this._addOrScan(v); }
        else if (e.target.id === "scan-ean") { const v = e.target.value.trim(); if (v) this._onDetected(v); }
      });
      this.shadowRoot.addEventListener("input", (e) => {
        if (e.target && e.target.id === "search-input") {
          this._searchQuery = e.target.value;
          const rc = this.shadowRoot.getElementById("search-results");
          if (rc) rc.innerHTML = this._searchResultsHtml();
        }
      });
      this._built = true;
    }
    const meta = this._meta;
    if (!meta) { this.shadowRoot.innerHTML = this._styles() + `<ha-card><div class="pad">Lade…</div></ha-card>`; return; }

    const open = this._items.filter((i) => i.status !== "completed");
    const done = this._items.filter((i) => i.status === "completed")
      .sort((a, b) => parseSummary(a.summary).name.localeCompare(parseSummary(b.summary).name, "de"));

    const byGroup = {}; const unsorted = [];
    for (const it of open) {
      const g = this._assignOf(it);
      if (g && this._groupById(g)) (byGroup[g] = byGroup[g] || []).push(it);
      else unsorted.push(it);
    }

    let blocks = "";
    if (unsorted.length) {
      blocks += `<div class="block"><div class="unsorted">❓ noch zuordnen</div>` +
        unsorted.map((i) => this._rowHtml(i)).join("") + `</div>`;
    }
    for (const g of (meta.groups || [])) {
      const list = byGroup[g.id]; if (!list || !list.length) continue;
      blocks += `<div class="block">` + list.map((i) => this._rowHtml(i)).join("") + `</div>`;
    }
    if (!open.length) blocks = `<div class="pad empty">Alles erledigt 🎉</div>`;

    let doneHtml = "";
    if (done.length) {
      doneHtml = `<div class="donesep"><span>erledigt (${done.length})</span>` +
        `<button class="link" data-act="clear-completed">alle löschen</button></div>` +
        done.map((i) => this._rowHtml(i)).join("");
    }

    const err = this._error ? `<div class="err">${esc(this._error)}</div>` : "";
    const saving = this._saving ? `<span class="save">speichere…</span>` : "";

    let overlay = "";
    if (this._scanOpen) overlay = this._scanHtml();
    else if (this._searchOpen) overlay = this._searchHtml();
    else if (this._editUid) { const it = this._itemByUid(this._editUid); if (it) overlay = this._editorHtml(it); else this._editUid = null; }
    else if (this._showGroups) overlay = this._groupsHtml();

    this.shadowRoot.innerHTML = this._styles() + `
      <ha-card>
        <div class="head">
          <div class="title">${esc(this._config.title)}</div>
          ${saving}
          <button class="hbtn" data-act="search-open" title="Suchen">🔍</button>
          <button class="hbtn" data-act="scan-open" title="Barcode scannen">📷</button>
          <button class="hbtn" data-act="refresh" title="Neu laden">↻</button>
          <button class="hbtn" data-act="groups-open" title="Warengruppen">⚙️</button>
        </div>
        <div class="addbar">
          <input id="add-input" type="text" placeholder="Artikel hinzufügen…">
          <button class="primary" data-act="add-item">+</button>
        </div>
        ${err}
        <div class="list">${blocks}${doneHtml}</div>
      </ha-card>
      ${overlay}`;

    if (this._scanOpen && this._scanStep === "camera") this._attachVideo();
    if (this._scanOpen && this._scanStep === "input") this._focusEan();
    if (this._searchOpen) this._focusSearch();
  }

  _onClick(e) {
    const t = e.target.closest("[data-act]");
    if (!t) return;
    const act = t.getAttribute("data-act");
    const uid = t.getAttribute("data-uid");
    const id = t.getAttribute("data-id");
    const root = this.shadowRoot;
    switch (act) {
      case "toggle": this._toggle(this._itemByUid(uid)); break;
      case "edit": e.stopPropagation(); this._editUid = uid; this._showGroups = false; this._render(); break;
      case "edit-cancel": this._editUid = null; this._render(); break;
      case "qty-dec": { const q = root.getElementById("ed-qty"); q.value = Math.max(1, (parseInt(q.value, 10) || 1) - 1); break; }
      case "qty-inc": { const q = root.getElementById("ed-qty"); q.value = (parseInt(q.value, 10) || 1) + 1; break; }
      case "edit-save": {
        const it = this._itemByUid(uid); if (!it) break;
        this._saveItemEdit(it, root.getElementById("ed-name").value,
          Math.max(1, parseInt(root.getElementById("ed-qty").value, 10) || 1),
          root.getElementById("ed-emoji").value.trim(), root.getElementById("ed-group").value);
        break;
      }
      case "edit-delete": { const it = this._itemByUid(uid); if (it) this._deleteItem(it); break; }
      case "add-item": { const inp = root.getElementById("add-input"); const v = inp.value.trim(); inp.value = ""; this._addOrScan(v); break; }
      case "refresh": this._loadMeta(); this._fetchItems(); break;
      case "groups-open": this._showGroups = true; this._editUid = null; this._render(); break;
      case "groups-close": this._showGroups = false; this._render(); break;
      case "group-up": this._moveGroup(id, -1); break;
      case "group-down": this._moveGroup(id, 1); break;
      case "group-save": this._renameGroup(id, root.getElementById("grp-name-" + id).value, root.getElementById("grp-emoji-" + id).value); break;
      case "group-del": this._deleteGroup(id); break;
      case "group-add": this._addGroup(root.getElementById("grp-name-new").value, root.getElementById("grp-emoji-new").value).then(() => this._render()); break;
      case "clear-completed": this._clearCompleted(); break;
      case "search-open": this._searchOpen = true; this._scanOpen = false; this._editUid = null; this._showGroups = false; this._searchQuery = ""; this._render(); this._focusSearch(); break;
      case "search-close": this._searchOpen = false; this._searchQuery = ""; this._render(); break;
      case "search-clear": this._searchQuery = ""; this._render(); this._focusSearch(); break;
      case "scan-open": this._openScan(); break;
      case "scan-close": this._closeScan(); break;
      case "scan-camera": this._openCamera(); break;
      case "scan-input": this._stopTimer(); this._stopCamera(); this._scanStep = "input"; this._scanMsg = ""; this._render(); this._focusEan(); break;
      case "scan-manual": { const v = root.getElementById("scan-ean"); if (v && v.value.trim()) this._onDetected(v.value.trim()); break; }
      case "scan-qty-dec": { const q = root.getElementById("scan-qty"); q.value = Math.max(1, (parseInt(q.value, 10) || 1) - 1); break; }
      case "scan-qty-inc": { const q = root.getElementById("scan-qty"); q.value = (parseInt(q.value, 10) || 1) + 1; break; }
      case "scan-again": this._scanAgain(); break;
      case "scan-confirm": this._confirmScan(); break;
    }
  }

  _styles() {
    return `<style>
      ha-card { padding: 8px 6px 12px; }
      .head { display:flex; align-items:center; gap:4px; padding:4px 10px 8px; }
      .title { font-size:1.2em; font-weight:600; flex:1; }
      .save { font-size:.8em; color:var(--secondary-text-color); }
      .hbtn { background:none; border:none; cursor:pointer; font-size:1.15em; padding:4px 6px; border-radius:8px; color:var(--primary-text-color); }
      .hbtn:hover { background:var(--secondary-background-color); }
      .addbar { display:flex; gap:6px; padding:0 10px 6px; }
      .addbar input { flex:1; padding:9px 10px; border-radius:10px; border:1px solid var(--divider-color); background:var(--card-background-color); color:var(--primary-text-color); font-size:1em; }
      .list { padding:0 6px; }
      .block { padding:2px 0; }
      .block + .block { border-top:1px solid var(--divider-color); margin-top:4px; padding-top:6px; }
      .unsorted { font-size:.78em; color:var(--warning-color, #d9820b); padding:2px 6px 4px; font-weight:600; }
      .row { display:flex; align-items:center; gap:10px; padding:11px 8px; border-radius:12px; cursor:pointer; }
      .row:hover { background:var(--secondary-background-color); }
      .row .box { width:22px; height:22px; min-width:22px; border:2px solid var(--primary-color); border-radius:6px; display:flex; align-items:center; justify-content:center; color:var(--primary-color); font-size:14px; }
      .row.done .box { background:var(--primary-color); color:var(--text-primary-color, #fff); }
      .row .emoji { font-size:1.4em; width:1.6em; text-align:center; }
      .row .thumb { width:36px; height:36px; min-width:36px; border-radius:8px; object-fit:cover; background:var(--secondary-background-color); }
      .row .name { flex:1; font-size:1.05em; }
      .row.done .name { text-decoration:line-through; color:var(--secondary-text-color); }
      .row.done { opacity:.7; }
      .pencil { background:none; border:none; cursor:pointer; font-size:1.05em; padding:6px 8px; border-radius:8px; opacity:.6; }
      .pencil:hover { background:var(--secondary-background-color); opacity:1; }
      .donesep { display:flex; align-items:center; gap:8px; margin:10px 6px 2px; color:var(--secondary-text-color); font-size:.8em; text-transform:uppercase; letter-spacing:.05em; }
      .donesep::before { content:""; flex:1; height:1px; background:var(--divider-color); }
      .link { background:none; border:none; color:var(--primary-color); cursor:pointer; font-size:1em; text-transform:none; letter-spacing:0; }
      .pad { padding:16px; color:var(--secondary-text-color); }
      .empty { text-align:center; }
      .err { margin:4px 10px; padding:8px 10px; border-radius:8px; background:var(--error-color,#b00020); color:#fff; font-size:.85em; }
      .overlay { position:fixed; inset:0; background:rgba(0,0,0,.45); display:flex; align-items:center; justify-content:center; z-index:9; padding:14px; }
      .dialog { position:relative; background:var(--card-background-color,#fff); color:var(--primary-text-color); border-radius:16px; padding:16px; width:min(440px,96vw); max-height:90vh; overflow:auto; box-shadow:0 10px 40px rgba(0,0,0,.4); }
      .dh { font-size:1.1em; font-weight:600; margin-bottom:10px; position:relative; }
      .dh .x { position:absolute; right:-4px; top:-6px; background:none; border:none; font-size:1.1em; cursor:pointer; color:var(--secondary-text-color); padding:4px 8px; }
      .dialog label { display:block; font-size:.78em; color:var(--secondary-text-color); margin:10px 0 3px; }
      .dialog input, .dialog select { width:100%; box-sizing:border-box; padding:9px 10px; border-radius:10px; border:1px solid var(--divider-color); background:var(--card-background-color); color:var(--primary-text-color); font-size:1em; }
      .qty { display:flex; align-items:center; gap:8px; }
      .qty input { text-align:center; }
      .qty button { width:44px; height:40px; font-size:1.2em; border-radius:10px; border:1px solid var(--divider-color); background:var(--secondary-background-color); color:var(--primary-text-color); cursor:pointer; }
      .drow { display:flex; align-items:center; gap:8px; margin-top:16px; }
      .spacer { flex:1; }
      .dialog button { padding:9px 14px; border-radius:10px; border:1px solid var(--divider-color); background:var(--secondary-background-color); color:var(--primary-text-color); cursor:pointer; font-size:.95em; }
      .dialog button.primary { background:var(--primary-color); color:var(--text-primary-color,#fff); border-color:var(--primary-color); }
      .dialog button.danger { background:none; color:var(--error-color,#b00020); border-color:var(--error-color,#b00020); }
      .ghint { font-size:.78em; color:var(--secondary-text-color); margin:6px 0 8px; }
      .grow { display:flex; align-items:center; gap:6px; margin-bottom:6px; }
      .grow .ge { width:52px; text-align:center; flex:none; }
      .grow .gn { flex:1; }
      .grow button { padding:8px 9px; }
      .grow.add { margin-top:12px; padding-top:10px; border-top:1px solid var(--divider-color); }
      .scanwrap { position:relative; width:100%; background:#000; border-radius:12px; overflow:hidden; aspect-ratio:4 / 3; }
      .scanwrap video { width:100%; height:100%; object-fit:cover; display:block; }
      .reticle { position:absolute; inset:20% 8%; border:3px solid rgba(255,255,255,.9); border-radius:12px; pointer-events:none; }
      .manual { display:flex; gap:6px; margin-top:6px; }
      .manual input { flex:1; }
      .scanmsg { font-size:.85em; color:var(--secondary-text-color); margin:2px 0 10px; }
      .resrow { display:flex; gap:12px; }
      .scanimg { width:100px; height:100px; min-width:100px; border-radius:12px; object-fit:cover; background:var(--secondary-background-color); }
      .scanimg.none { display:flex; align-items:center; justify-content:center; font-size:.72em; color:var(--secondary-text-color); }
      .resfields { flex:1; }
      .sresults { margin-top:10px; max-height:56vh; overflow:auto; }
    </style>`;
  }
}

customElements.define("einkaufsliste-card", EinkaufslisteCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: "einkaufsliste-card",
  name: "Einkaufsliste (Warengruppen)",
  description: "Einkaufsliste nach Warengruppen, Editor, Mengen & Barcode-Scanner",
});
console.info("%c einkaufsliste-card %c v2.4 ", "background:#2b7;color:#fff;border-radius:4px 0 0 4px;padding:2px 6px", "background:#555;color:#fff;border-radius:0 4px 4px 0;padding:2px 6px");
