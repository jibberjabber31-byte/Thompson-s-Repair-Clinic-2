(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.TRC2RepairWorkflow = api;
  if (typeof document !== "undefined") api.mount(document);
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const STORAGE_KEY = "trc_orders_v5";
  const LABOR_RATE = 80;
  const VERIFIED_JOB_SLUGS = Object.freeze({ "Front brake pads": "brake-pads-front" });

  function parseLaborResponse(result) {
    const rows = [];
    const append = (engine, item) => rows.push({
      engine: String(engine || item.engine || ""),
      job: String(item.job || item.job_name || ""),
      jobSlug: String(item.jobSlug || item.job_slug || ""),
      hours: Number(item.hours ?? item.labor_hours),
      scope: String(item.scope || ""),
      confidence: String(item.confidence || "unspecified")
    });
    if (Array.isArray(result?.engines)) {
      for (const engine of result.engines) {
        for (const item of Array.isArray(engine?.laborTimes) ? engine.laborTimes : []) append(engine.engine, item);
      }
    } else {
      const items = Array.isArray(result) ? result : Array.isArray(result?.data) ? result.data : [];
      for (const item of items) append(item.engine, item);
    }
    return rows.filter(row => Number.isFinite(row.hours) && row.hours > 0 && row.hours <= 100);
  }

  function matchLaborEngine(rows, engine) {
    const needle = String(engine || "").trim().toLowerCase().replace(/\s+/g, "");
    const matches = needle
      ? rows.filter(row => row.engine.toLowerCase().replace(/\s+/g, "").startsWith(needle))
      : rows;
    return matches.length === 1 ? matches[0] : null;
  }

  function calculateEstimate(items, rate = LABOR_RATE, diagnostic = 0) {
    const labor = items.reduce((sum, item) => sum + Number(item.hours || 0) * rate, 0);
    const parts = items.reduce((sum, item) => sum + Number(item.parts || 0), 0);
    return { rate, labor, parts, diagnostic, total: Math.round((labor + parts + diagnostic) * 100) / 100 };
  }

  function extractVehicleDetails(order) {
    const report = order?.diagnosticReport || {};
    const vehicle = `${report.vehicle || ""} ${order?.asset || ""}`.replaceAll("_", " ").trim();
    const year = String(order?.year || order?.vehicleYear || report.year || (vehicle.match(/\b(?:19|20)\d{2}\b/) || [])[0] || "");
    const brands = [
      "Mercedes-Benz", "Chevrolet", "Volkswagen", "Mitsubishi", "Land Rover", "Alfa Romeo",
      "Ford", "GMC", "Toyota", "Honda", "Nissan", "Dodge", "Ram", "Jeep", "Buick",
      "Cadillac", "Hyundai", "Kia", "Subaru", "BMW", "Chrysler", "Mazda", "Lincoln",
      "Lexus", "Acura", "Audi", "Volvo", "Porsche", "Tesla"
    ];
    const make = String(order?.make || order?.vehicleMake || report.make ||
      brands.find(brand => vehicle.toLowerCase().includes(brand.toLowerCase())) || "");
    let model = String(order?.model || order?.vehicleModel || report.model || "");
    if (!model && make) {
      const match = vehicle.match(new RegExp(`${make.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+([^•,]+)`, "i"));
      model = match?.[1]?.trim().split(/\s+/).slice(0, 3).join(" ") || "";
      if (year && model.startsWith(year)) model = model.slice(year.length).trim();
    }
    const engine = String(order?.engine || report.engine || (vehicle.match(/\b\d+(?:\.\d+)?\s*L\b/i) || [])[0] || "");
    return { year, make, model, engine };
  }

  function createNonce(cryptoObject) {
    const bytes = new Uint8Array(32);
    cryptoObject.getRandomValues(bytes);
    return [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
  }

  function isTrustedAck(event, frame, nonce) {
    return event.source === frame.contentWindow &&
      event.origin === "null" &&
      event.data?.type === "TRC2_ACK" &&
      event.data?.nonce === nonce;
  }

  function parseXtoolResults(results, vin) {
    const cards = results ? [...results.querySelectorAll(".dtc-card")] : [];
    const summary = cards.find(card => card.textContent.startsWith("Vehicle:"))?.textContent || "";
    if (!summary) return null;
    const groups = {};
    for (const card of cards) {
      const heading = card.querySelector("strong")?.textContent || "";
      const group = heading.replace(/\s*\(\d+\).*/, "").trim();
      if (group) groups[group] = [...card.querySelectorAll(".dtc-chip")].map(chip => chip.textContent.trim());
    }
    return {
      vin: String(vin || "").trim().toUpperCase(),
      vehicle: (summary.match(/Vehicle:\s*(.*?)\s*•\s*Mileage:/) || [])[1] || "",
      mileage: (summary.match(/Mileage:\s*(.*?)\s*•\s*Date:/) || [])[1] || "",
      groups
    };
  }

  function secureBridgeHtml(parentOrigin) {
    return `<script>/* TRC2_NONCE_BRIDGE */(function(){'use strict';var allowedOrigin=${JSON.stringify(parentOrigin)},nonce='';function set(id,value){if(value==null)return;var el=document.getElementById(id);if(!el)return;el.value=String(value).slice(0,4000);el.dispatchEvent(new Event('input',{bubbles:true}));}window.addEventListener('message',function(e){if(e.source!==parent||e.origin!==allowedOrigin||!e.data||typeof e.data!=='object')return;var d=e.data;if(d.type==='TRC2_READY'&&typeof d.nonce==='string'&&/^[a-f0-9]{64}$/.test(d.nonce)){nonce=d.nonce;parent.postMessage({type:'TRC2_ACK',nonce:nonce},allowedOrigin);return;}if(d.type!=='TRC2_IMPORT_DRAFT'||!nonce||d.nonce!==nonce)return;var f=d.fields&&typeof d.fields==='object'?d.fields:{};for(var k of ['customer','ro','vehicle','vin','mileage','scanner','dtcs','notrun','tech','research','next','terms'])set(k,f[k]);if(Array.isArray(d.items)&&d.items.length){if(!confirm(d.mode==='append'?'Add reviewed operation to existing estimate?':'Replace current estimate operation rows with imported repair-order items?')){parent.postMessage({type:'TRC2_IMPORT_ACK',nonce:nonce,status:'cancelled'},allowedOrigin);return;}var list=document.getElementById('items');if(d.mode!=='append')list.replaceChildren();for(var item of d.items.slice(0,50)){document.getElementById('add').click();var row=list.lastElementChild;row.querySelector('.desc').value=String(item.description||'').slice(0,220);row.querySelector('.hours').value=Number(item.hours)||0;row.querySelector('.parts').value=Number(item.parts)||0;row.querySelector('.parts').dispatchEvent(new Event('input',{bubbles:true}));}}document.getElementById('preview')?.click();parent.postMessage({type:'TRC2_IMPORT_ACK',nonce:nonce,status:'imported'},allowedOrigin);});})();</script>`;
  }

  function postOpaqueFrameMessage(frame, message) {
    // Sandboxed srcdoc has an opaque origin; the unpredictable nonce and exact frame source bind each message.
    frame.contentWindow.postMessage(message, "*");
  }

  function patchEstimateFrame(frame, parentOrigin) {
    const source = frame.srcdoc || "";
    if (!source.includes("TRC2_BRIDGE_FIX_2026")) return false;
    const updated = source.replace(
      /<script>\/\* TRC2_BRIDGE_FIX_2026 \*\/[\s\S]*?<\/script>/,
      secureBridgeHtml(parentOrigin)
    );
    if (updated === source) return false;
    frame.dataset.trcSecureBridge = "pending";
    frame.addEventListener("load", () => {
      if ((frame.srcdoc || "").includes("TRC2_NONCE_BRIDGE")) frame.dataset.trcSecureBridge = "ready";
    }, { once: true });
    frame.srcdoc = updated;
    return true;
  }

  function mount(doc) {
    if (!doc || !doc.defaultView || doc.getElementById("trc-repair-order-workflow")) return;
    const attempt = () => {
      const orders = doc.getElementById("console-tab-orders");
      const xtool = doc.getElementById("trc-dtc-panel");
      const ai = doc.getElementById("trc-ai-tools");
      const legacy = doc.getElementById("trc-unified-flow");
      const plan = doc.getElementById("trc-plan-panel");
      if (!orders || !xtool || !ai || !legacy || !plan) return false;
      initialize(doc, orders, xtool, ai, legacy, plan);
      return true;
    };
    if (attempt()) return;
    let tries = 0;
    const timer = setInterval(() => {
      if (attempt() || ++tries >= 80) clearInterval(timer);
    }, 250);
  }

  function initialize(doc, orders, xtool, ai, legacy, oldPlan) {
    const win = doc.defaultView;
    const get = id => doc.getElementById(id);
    const root = doc.createElement("section");
    root.id = "trc-repair-order-workflow";
    root.className = "surface-panel p-4 space-y-4";
    root.innerHTML = `<h2>Repair Order</h2>
      <label for="trc-ro-search">Search repair orders</label>
      <input id="trc-ro-search" type="search" placeholder="RO, customer, vehicle, or VIN">
      <label for="trc-ro-select">Selected repair order</label>
      <select id="trc-ro-select"><option value="">Choose a repair order</option></select>
      <p id="trc-ro-summary" role="status">Choose a repair order.</p>
      <section class="trc-step" id="trc-ro-vehicle"><h3>1. Vehicle</h3></section>
      <section class="trc-step" id="trc-ro-gemini"><h3>2. Gemini diagnostic plan</h3>
        <pre id="trc-ro-research">No reviewed plan saved to this repair order.</pre>
        <label>Technician findings<textarea id="trc-ro-findings"></textarea></label>
        <label>Confirmed diagnosis<textarea id="trc-ro-diagnosis"></textarea></label>
        <button type="button" id="trc-ro-save-plan">Save reviewed plan to repair order</button>
      </section>
      <section class="trc-step" id="trc-ro-repair"><h3>3. Repair and labor</h3>
        <div id="trc-ro-catalog"></div><div id="trc-ro-labor-fields"></div>
        <div id="trc-ro-operations"></div>
      </section>
      <section class="trc-step" id="trc-ro-estimate"><h3>4. Professional estimate</h3>
        <p>Labor rate: $80/hour. Customer charges are never approved automatically.</p>
        <button type="button" id="trc-ro-prepare-estimate">Prepare estimate draft</button>
      </section>
      <p id="trc-ro-status" role="status" aria-live="polite"></p>`;
    orders.insertBefore(root, orders.firstChild);

    for (const id of ["trc-ro-xtool-workflow", "trc-connected-flow", "trc-estimate-panel", "trc-workflow-status"]) {
      const el = get(id);
      if (el) el.hidden = true;
    }
    legacy.hidden = true;
    oldPlan.hidden = true;
    if (get("trc-estimate-v4-tab")) get("trc-estimate-v4-tab").hidden = true;
    if (get("dtc-ro")) get("dtc-ro").closest("div")?.setAttribute("hidden", "");
    for (const id of ["dtc-transfer", "trc-ai-transfer", "trc-vin-decode", "uf-refresh", "uf-attach", "uf-gemini", "uf-save-ai", "uf-estimate"]) {
      if (get(id)) get(id).hidden = true;
    }

    // The XTOOL/Gemini owners keep their existing click handlers; replace observed nodes
    // to disconnect older workflow observers that auto-attached scans or showed stale output.
    for (const id of ["dtc-status", "dtc-results"]) {
      const node = get(id);
      if (node?.parentNode) node.replaceWith(node.cloneNode(true));
    }
    for (const id of ["dtc-file", "dtc-paste"]) {
      const node = get(id);
      if (node?.parentNode) node.replaceWith(node.cloneNode(true));
    }
    const scanStatus = get("dtc-status");
    const scanResults = get("dtc-results");
    const aiOutput = get("trc-ai-result");
    const vehicleStep = get("trc-ro-vehicle");
    if (xtool.querySelector("h3")) xtool.querySelector("h3").textContent = "XTOOL report upload and extraction";
    vehicleStep.appendChild(xtool);
    if (get("dtc-transfer")) get("dtc-transfer").hidden = true;
    const notRunCard = [...scanResults.querySelectorAll(".dtc-card")]
      .find(card => card.querySelector("strong")?.textContent.startsWith("Not Run"));
    if (notRunCard) notRunCard.hidden = true;

    const geminiStep = get("trc-ro-gemini");
    geminiStep.appendChild(ai);
    if (get("trc-ai-analyze")) get("trc-ai-analyze").textContent = "Create Gemini diagnostic plan";
    if (get("trc-ai-transfer")) get("trc-ai-transfer").hidden = true;

    const catalogSearch = get("trc-repair-search");
    const searchResults = get("trc-search-results");
    const customRepair = get("trc-plan-panel")?.querySelector("details:last-of-type");
    const catalogHost = get("trc-ro-catalog");
    if (catalogSearch?.closest("label")) catalogHost.append(catalogSearch.closest("label"));
    if (searchResults) catalogHost.append(searchResults);
    if (customRepair) catalogHost.append(customRepair);
    const geminiSuggestions = get("trc-gemini-suggestions");
    if (geminiSuggestions) catalogHost.prepend(geminiSuggestions);
    const suggestedRepair = get("trc-suggest-repair");
    const useSuggestion = get("trc-use-suggestion");
    if (useSuggestion) useSuggestion.hidden = true;
    suggestedRepair?.addEventListener("change", () => useSuggestion?.click());
    const form = get("uf-operation")?.closest(".uf-grid");
    const oldLaborButton = get("uf-labor");
    const laborButton = oldLaborButton?.cloneNode(true);
    if (oldLaborButton && laborButton) oldLaborButton.replaceWith(laborButton);
    if (form) get("trc-ro-labor-fields").append(form);
    if (get("uf-add")) get("trc-ro-labor-fields").append(get("uf-add"));
    for (const id of ["uf-items", "uf-status"]) if (get(id)) get(id).hidden = true;
    if (get("uf-add")) get("uf-add").textContent = "Add reviewed operation to repair order";
    for (const id of ["uf-job", "uf-year", "uf-make", "uf-model", "uf-engine"]) {
      if (get(id)?.closest("label")) get(id).closest("label").hidden = true;
    }
    if (get("trc-labor-advanced")) get("trc-labor-advanced").hidden = true;
    if (laborButton) laborButton.textContent = "Get Book Labor Time";

    const search = get("trc-ro-search");
    const select = get("trc-ro-select");
    const summary = get("trc-ro-summary");
    const status = get("trc-ro-status");
    const research = get("trc-ro-research");
    const findings = get("trc-ro-findings");
    const confirmed = get("trc-ro-diagnosis");
    const operations = get("trc-ro-operations");
    const operationInput = get("uf-operation");
    let activeId = "";
    let researchOwner = "";
    let researchText = "";
    let scanOwnerId = "";
    let decodeOwnerId = "";

    function loadOrders() {
      const rows = JSON.parse(win.localStorage.getItem(STORAGE_KEY) || "[]");
      if (!Array.isArray(rows)) throw new Error("Repair order storage is not an array.");
      return rows;
    }
    function saveOrders(rows) {
      win.localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
      win.dispatchEvent(new Event("storage"));
    }
    function chosen(rows = loadOrders()) {
      return rows.find(row => String(row.id || row.roNumber) === activeId) || null;
    }
    function renderSelect() {
      const query = search.value.trim().toLowerCase();
      const rows = loadOrders().filter(row =>
        [row.roNumber, row.customerName, row.asset, row.vin]
          .some(value => String(value || "").toLowerCase().includes(query))
      );
      select.replaceChildren(new Option("Choose a repair order", ""));
      for (const row of rows) select.add(new Option(
        `${row.roNumber || row.id} • ${row.customerName || "Customer"} • ${row.asset || "Vehicle"}`,
        String(row.id || row.roNumber)
      ));
      if (rows.some(row => String(row.id || row.roNumber) === activeId)) select.value = activeId;
    }
    function renderOrder() {
      const rows = loadOrders();
      const orderIndex = rows.findIndex(row => String(row.id || row.roNumber) === activeId);
      const order = orderIndex < 0 ? null : rows[orderIndex];
      if (order) {
        const details = extractVehicleDetails(order);
        let changed = false;
        for (const [field, value] of Object.entries(details)) {
          if (!order[field] && value) {
            order[field] = value;
            changed = true;
          }
        }
        if (changed) saveOrders(rows);
      }
      summary.textContent = order
        ? `${order.roNumber || order.id} • ${order.customerName || "Customer"} • ${order.asset || "Vehicle"} • VIN ${order.vin || "not available"}`
        : "Choose a repair order.";
      research.textContent = order?.geminiResearch || "No reviewed plan saved to this repair order.";
      findings.value = order?.technicianFindings || "";
      confirmed.value = order?.confirmedDiagnosis || "";
      operations.replaceChildren();
      for (const item of order?.lineItems || []) {
        const line = doc.createElement("p");
        line.textContent = `${item.description} • ${Number(item.hours) || 0} hr • $${(Number(item.parts) || 0).toFixed(2)} parts`;
        operations.appendChild(line);
      }
      const currentCodes = order?.diagnosticReport?.groups?.Current || [];
      let summaryBox = get("trc-ro-dtc-summary");
      if (!summaryBox) {
        summaryBox = doc.createElement("section");
        summaryBox.id = "trc-ro-dtc-summary";
      }
      const heading = doc.createElement("strong");
      heading.textContent = currentCodes.length ? `Current DTCs (${currentCodes.length})` : "No Current DTCs";
      const current = doc.createElement("pre");
      current.textContent = currentCodes.join("\n");
      summaryBox.replaceChildren(heading, current);
      const notRun = order?.diagnosticReport?.groups?.["Not Run"] || [];
      const details = doc.createElement("details");
      const label = doc.createElement("summary");
      label.textContent = `Not Run (${notRun.length})`;
      details.appendChild(label);
      for (const item of notRun) {
        const line = doc.createElement("p");
        line.textContent = item;
        details.appendChild(line);
      }
      summaryBox.appendChild(details);
      vehicleStep.appendChild(summaryBox);
      if (researchOwner !== activeId) {
        researchOwner = "";
        researchText = "";
        aiOutput.textContent = "";
        aiOutput.hidden = true;
      }
      if (get("dtc-ro")) {
        get("dtc-ro").value = activeId;
        get("dtc-ro").dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (get("uf-ro")) {
        get("uf-ro").value = activeId;
        get("uf-ro").dispatchEvent(new Event("change", { bubbles: true }));
      }
      renderSavedScan(order?.diagnosticReport);
      const vehicleData = extractVehicleDetails(order);
      for (const [id, value] of [["uf-year", vehicleData.year], ["uf-make", vehicleData.make], ["uf-model", vehicleData.model]]) {
        if (get(id) && value) get(id).value = value;
      }
      win.trcCurrentRepairOrderId = activeId;
    }
    function renderSavedScan(report) {
      scanResults.replaceChildren();
      win.trcLastExtractedVin = report?.vin || "";
      if (!report) return;
      const info = doc.createElement("div");
      info.className = "dtc-card";
      info.textContent = `Vehicle: ${report.vehicle || "Not extracted"} • Mileage: ${report.mileage || "Not extracted"} • Date: ${report.date || "Not extracted"} • VIN: ${report.vin ? "Detected (hidden)" : "Not extracted"}`;
      scanResults.appendChild(info);
      for (const [group, entries] of Object.entries(report.groups || {})) {
        if (!Array.isArray(entries) || !entries.length) continue;
        const card = doc.createElement("div");
        card.className = "dtc-card";
        card.hidden = group === "Not Run";
        const heading = doc.createElement("strong");
        heading.textContent = `${group} (${entries.length})`;
        card.appendChild(heading);
        for (const entry of entries) {
          const chip = doc.createElement("div");
          chip.className = `dtc-chip ${group === "Current" ? "dtc-current" : "dtc-notrun"}`;
          chip.textContent = entry;
          card.appendChild(chip);
        }
        scanResults.appendChild(card);
      }
    }
    search.addEventListener("input", renderSelect);
    select.addEventListener("change", () => {
      activeId = select.value;
      renderOrder();
    });
    renderSelect();

    const analyze = get("dtc-analyze");
    analyze?.addEventListener("click", event => {
      if (!activeId) {
        event.stopImmediatePropagation();
        status.textContent = "Select a repair order before extracting a report.";
        return;
      }
      scanOwnerId = activeId;
      scanStatus.textContent = "Reading report...";
    }, true);
    if (scanStatus && scanResults) new MutationObserver(() => {
      if (!scanStatus.textContent.startsWith("Extracted ")) return;
      try {
        const rows = loadOrders();
        const selected = rows.find(row => String(row.id || row.roNumber) === scanOwnerId);
        if (!selected) throw new Error("The selected repair order no longer exists.");
        const report = parseXtoolResults(scanResults, win.trcLastExtractedVin);
        if (!report) throw new Error("No XTOOL results were extracted.");
        const matches = report.vin ? rows.filter(row => String(row.vin || "").toUpperCase() === report.vin) : [];
        if (matches.length > 1) throw new Error("Multiple repair orders match this VIN; resolve duplicates first.");
        if (matches.length === 1 && String(matches[0].id || matches[0].roNumber) !== activeId) {
          activeId = String(matches[0].id || matches[0].roNumber);
          select.value = activeId;
        } else if (selected.vin && report.vin && String(selected.vin).toUpperCase() !== report.vin) {
          throw new Error("The selected repair order VIN differs from the scan.");
        }
        const index = rows.findIndex(row => String(row.id || row.roNumber) === activeId);
        const target = rows[index];
        target.diagnosticReport = { ...report, extractedAt: new Date().toISOString() };
        target.vin = target.vin || report.vin;
        target.asset = target.asset || report.vehicle;
        target.mileage = target.mileage || report.mileage;
        target.symptoms = target.symptoms || "XTOOL scan; diagnosis not verified";
        saveOrders(rows);
        renderOrder();
        status.textContent = `XTOOL findings attached to ${target.roNumber || target.id}.`;
        if (report.vin && (!target.year || !target.make || !target.model || !target.engine) &&
            win.confirm("Decode this VIN with NHTSA to populate missing vehicle details?")) {
          decodeOwnerId = String(target.id || target.roNumber);
          get("trc-vin-decode")?.click();
        }
      } catch (error) {
        status.textContent = error.message;
      }
    }).observe(scanStatus, { childList: true, characterData: true, subtree: true });

    get("trc-vin-decode")?.addEventListener("click", () => { decodeOwnerId = activeId; }, true);
    const vinResult = get("trc-vin-result");
    if (vinResult) new MutationObserver(() => {
      if (vinResult.hidden || !decodeOwnerId) return;
      const ownerId = decodeOwnerId;
      try {
        const decoded = JSON.parse(vinResult.textContent);
        const rows = loadOrders();
        const index = rows.findIndex(row => String(row.id || row.roNumber) === ownerId);
        if (index < 0) {
          decodeOwnerId = "";
          if (ownerId === activeId) status.textContent = "The selected repair order no longer exists; VIN data was not applied.";
          return;
        }
        const order = rows[index];
        order.year = order.year || decoded.year || "";
        order.make = order.make || decoded.make || "";
        order.model = order.model || decoded.model || "";
        order.engine = order.engine || [decoded.engineLiters && `${decoded.engineLiters}L`, decoded.cylinders && `${decoded.cylinders} cyl`].filter(Boolean).join(" ");
        const vehicle = [order.year, order.make, order.model, order.engine].filter(Boolean).join(" ");
        if (vehicle) order.asset = vehicle;
        saveOrders(rows);
        if (ownerId === activeId) renderOrder();
        decodeOwnerId = "";
      } catch (error) {
        decodeOwnerId = "";
        if (ownerId === activeId) status.textContent = `VIN decode result could not be applied: ${error.message}`;
      }
    }).observe(vinResult, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });

    const gemini = get("trc-ai-analyze");
    gemini?.addEventListener("click", event => {
      const order = chosen();
      if (!order) {
        event.stopImmediatePropagation();
        status.textContent = "Select a repair order first.";
        return;
      }
      if (!(order.diagnosticReport?.groups?.Current || []).length) {
        event.stopImmediatePropagation();
        status.textContent = "Attach XTOOL Current DTCs before creating a Gemini plan.";
        return;
      }
      if (win.trcGeminiBusy || gemini.disabled) {
        event.stopImmediatePropagation();
        status.textContent = "Gemini is already running or cooling down. The current result will not be reassigned to another RO.";
        return;
      }
      researchOwner = activeId;
      researchText = "";
      aiOutput.textContent = "";
      aiOutput.hidden = true;
    }, true);
    if (aiOutput) new MutationObserver(() => {
      if (aiOutput.hidden) return;
      if (!researchOwner || researchOwner !== activeId) {
        const stale = Boolean(aiOutput.textContent.trim());
        aiOutput.textContent = "";
        aiOutput.hidden = true;
        researchText = "";
        const suggestions = get("trc-suggest-repair");
        const systems = get("trc-suggest-system");
        suggestions?.replaceChildren(new Option("Choose a repair", ""));
        systems?.replaceChildren(new Option("Choose a system", ""));
        if (stale) status.textContent = "Discarded Gemini output because the selected repair order changed.";
        return;
      }
      const text = aiOutput.textContent.trim();
      if (text) {
        researchText = text;
        research.textContent = text;
      }
    }).observe(aiOutput, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    get("trc-ro-save-plan").addEventListener("click", () => {
      const rows = loadOrders();
      const index = rows.findIndex(row => String(row.id || row.roNumber) === activeId);
      if (index < 0 || !researchText || researchOwner !== activeId) {
        status.textContent = "Run and review Gemini research for this repair order before saving.";
        return;
      }
      if (!win.confirm("Save this reviewed plan and technician findings to this repair order? No repair or charge will be approved.")) return;
      rows[index].geminiResearch = researchText;
      rows[index].technicianFindings = findings.value.trim();
      rows[index].confirmedDiagnosis = confirmed.value.trim();
      rows[index].updatedAt = new Date().toISOString();
      saveOrders(rows);
      status.textContent = "Reviewed Gemini research saved to the selected repair order.";
      renderOrder();
    });

    searchResults?.addEventListener("click", event => {
      if (event.target.closest("button")) setTimeout(() => {
        get("uf-operation")?.dispatchEvent(new Event("input", { bubbles: true }));
      }, 0);
    });
    get("trc-use-custom")?.addEventListener("click", () => setTimeout(() => {
      get("uf-operation")?.dispatchEvent(new Event("input", { bubbles: true }));
    }, 0));
    get("uf-operation")?.addEventListener("input", () => {
      get("uf-job").value = VERIFIED_JOB_SLUGS[get("uf-operation").value.trim()] || "";
      get("uf-hours").value = "";
      get("uf-source").value = "";
    });

    laborButton?.addEventListener("click", async event => {
      event.stopImmediatePropagation();
      const order = chosen();
      const description = get("uf-operation").value.trim();
      const slug = VERIFIED_JOB_SLUGS[description];
      const vehicleEngine = String(order?.engine || "");
      if (!order || !slug || !order.year || !order.make || !order.model) {
        status.textContent = "No provider-verified mapping or complete vehicle data. No Open Labor request was made; enter custom labor manually.";
        return;
      }
      try {
        const cacheKey = `trc_olp_cache_v1:${JSON.stringify([order.year, order.make.toLowerCase(), order.model.toLowerCase(), slug.toLowerCase()])}`;
        let response = null;
        let fromCache = false;
        let cacheWarning = "";
        try {
          const cached = JSON.parse(win.localStorage.getItem(cacheKey) || "null");
          if (cached && Date.now() - cached.at < 30 * 86400000) {
            response = cached.data;
            fromCache = true;
          }
        } catch (error) {
          cacheWarning = ` Cache read failed and was ignored: ${error.message}`;
        }
        if (!response) {
          if (!win.confirm(`Make one Open Labor request for ${order.year} ${order.make} ${order.model} / ${description}?`)) return;
          const [{ getApp }, { getAuth }] = await Promise.all([
            import("https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js"),
            import("https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js")
          ]);
          const user = getAuth(getApp()).currentUser;
          if (!user) throw new Error("Owner authentication is required.");
          const token = await user.getIdToken();
          const reply = await win.fetch("/api/labor", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ year: order.year, make: order.make, model: order.model, job: slug })
          });
          response = await reply.json();
          if (!reply.ok) throw new Error(response.error || `Open Labor request failed (${reply.status}).`);
        }
        const rows = parseLaborResponse(response.result).filter(row => !row.jobSlug || row.jobSlug === slug);
        const liters = vehicleEngine.match(/\d+(?:\.\d+)?\s*L/i)?.[0] || "";
        const matching = matchLaborEngine(rows, liters);
        if (!matching) throw new Error("No unique labor result matches the selected engine; hours were not applied.");
        if (!fromCache) {
          try { win.localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), data: response })); }
          catch (error) { cacheWarning += ` Result could not be cached: ${error.message}`; }
        }
        get("uf-hours").value = String(matching.hours);
        get("uf-source").value = `Open Labor Project | ${matching.confidence} | ${matching.engine} | ${matching.scope}`;
        const warning = !/^(verified|high)$/i.test(matching.confidence.trim())
          ? " Warning: labor data is estimated or unverified; confirm independently."
          : " Verify the scope before adding.";
        status.textContent = `Open Labor: ${matching.hours} hr • ${matching.scope || "scope unavailable"} • ${matching.confidence}.${warning}${cacheWarning}`;
      } catch (error) {
        status.textContent = `Labor lookup failed: ${error.message}`;
      }
    }, true);

    get("uf-add")?.addEventListener("click", () => {
      const ownerId = activeId;
      const before = chosen()?.lineItems?.length || 0;
      setTimeout(() => {
        try {
          const order = chosen();
          renderOrder();
          if (ownerId === activeId && (order?.lineItems?.length || 0) > before) {
            status.textContent = "Reviewed operation saved to the selected repair order.";
          }
        } catch (error) { status.textContent = error.message; }
      }, 0);
    });

    const frameObserver = new MutationObserver(() => {
      const frame = doc.querySelector("#trc-estimate-v4-panel iframe");
      if (frame) {
        for (const child of frame.parentElement.children) if (child !== frame) child.hidden = true;
        patchEstimateFrame(frame, win.location.origin);
      }
    });
    frameObserver.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["srcdoc"] });
    const prepareEstimate = get("trc-ro-prepare-estimate");
    let preparingEstimate = false;
    prepareEstimate.addEventListener("click", async () => {
      if (preparingEstimate) return;
      preparingEstimate = true;
      prepareEstimate.disabled = true;
      try {
        const order = chosen();
        if (!order) throw new Error("Select a repair order first.");
        get("trc-estimate-v4-tab")?.click();
        const ownerId = activeId;
        let frame;
        for (let i = 0; i < 50; i++) {
          frame = doc.querySelector("#trc-estimate-v4-panel iframe");
          if (frame?.srcdoc.includes("TRC2_NONCE_BRIDGE") && frame.dataset.trcSecureBridge === "ready") break;
          if (frame?.srcdoc.includes("TRC2_BRIDGE_FIX_2026")) patchEstimateFrame(frame, win.location.origin);
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (!frame?.srcdoc.includes("TRC2_NONCE_BRIDGE") || frame.dataset.trcSecureBridge !== "ready") {
          throw new Error("Secure estimate bridge did not initialize.");
        }
        const nonce = createNonce(win.crypto);
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            win.removeEventListener("message", receive);
            reject(new Error("Estimate READY/ACK timed out. The draft was not transferred."));
          }, 8000);
          function receive(event) {
            if (!isTrustedAck(event, frame, nonce)) return;
            clearTimeout(timer);
            win.removeEventListener("message", receive);
            resolve();
          }
          win.addEventListener("message", receive);
          try { postOpaqueFrameMessage(frame, { type: "TRC2_READY", nonce }); }
          catch (error) {
            clearTimeout(timer);
            win.removeEventListener("message", receive);
            reject(error);
          }
        });
        if (ownerId !== activeId) throw new Error("Repair-order selection changed during estimate preparation.");
        const rows = loadOrders();
        const target = rows.find(row => String(row.id || row.roNumber) === ownerId);
        if (!target) throw new Error("Selected repair order no longer exists.");
        const report = target.diagnosticReport || {};
        const items = (target.lineItems || []).map(item => ({
          description: item.description, hours: Number(item.hours) || 0, parts: Number(item.parts) || 0
        }));
        const fields = {
          customer: target.customerName || "",
          ro: target.roNumber || target.id,
          vehicle: target.asset || report.vehicle || "",
          vin: target.vin || report.vin || "",
          mileage: target.mileage || report.mileage || "",
          scanner: "XTOOL A30D",
          dtcs: (report.groups?.Current || []).join("\n"),
          notrun: (report.groups?.["Not Run"] || []).join("\n"),
          tech: target.technicianFindings || target.symptoms || "",
          next: target.confirmedDiagnosis || "",
          research: target.geminiResearch || "",
        };
        const totals = calculateEstimate(items, LABOR_RATE, Number(target.estimateDraft?.diagnosticCharge) || 0);
        target.estimateDraft = {
          roId: target.id || target.roNumber,
          customerName: target.customerName || "",
          vehicle: fields.vehicle,
          vin: fields.vin,
          diagnosticNotes: fields.tech,
          items,
          laborRate: LABOR_RATE,
          diagnosticCharge: totals.diagnostic,
          laborTotal: totals.labor,
          partsTotal: totals.parts,
          total: totals.total,
          reviewRequired: true,
          updatedAt: new Date().toISOString()
        };
        saveOrders(rows);
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            win.removeEventListener("message", receive);
            reject(new Error("Estimate import was not acknowledged by the sandboxed frame."));
          }, 8000);
          function receive(event) {
            if (event.source !== frame.contentWindow || event.origin !== "null" ||
                event.data?.type !== "TRC2_IMPORT_ACK" || event.data?.nonce !== nonce) return;
            clearTimeout(timer);
            win.removeEventListener("message", receive);
            if (event.data.status === "imported") resolve();
            else reject(new Error("Estimate import was cancelled; no approval was recorded."));
          }
          win.addEventListener("message", receive);
          try { postOpaqueFrameMessage(frame, { type: "TRC2_IMPORT_DRAFT", nonce, fields, items }); }
          catch (error) {
            clearTimeout(timer);
            win.removeEventListener("message", receive);
            reject(error);
          }
        });
        status.textContent = `Unapproved estimate draft saved to ${fields.ro} and transferred. Review every charge; no customer approval was recorded.`;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        preparingEstimate = false;
        prepareEstimate.disabled = false;
      }
    });

    renderOrder();
  }

  return {
    STORAGE_KEY, LABOR_RATE, VERIFIED_JOB_SLUGS,
    calculateEstimate, createNonce, extractVehicleDetails, isTrustedAck, matchLaborEngine,
    parseLaborResponse, parseXtoolResults, patchEstimateFrame, mount
  };
});
