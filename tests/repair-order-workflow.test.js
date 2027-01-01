"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const workflow = require("../repair-order-workflow.js");

test("labor parser reads nested engines and filters invalid time values", () => {
  const rows = workflow.parseLaborResponse({
    engines: [
      { engine: "2.0L L4", laborTimes: [{ job: "Front brake pads", hours: "1.5", scope: "Both sides", confidence: "verified" }] },
      { engine: "3.5L V6", laborTimes: [{ job_name: "Front brake pads", labor_hours: 2.1 }] },
      { engine: "2.0L L4", laborTimes: [{ hours: -1 }, { hours: "not a number" }] }
    ]
  });

  assert.equal(rows.length, 2);
  assert.equal(rows[0].hours, 1.5);
  assert.equal(rows[0].engine, "2.0L L4");
  assert.equal(workflow.matchLaborEngine(rows, "2.0L"), rows[0]);
  assert.equal(workflow.matchLaborEngine(rows, "4.0L"), null);
  assert.equal(workflow.matchLaborEngine([{ engine: "11.4L V8", hours: 3 }], "1.4L"), null);
  assert.equal(workflow.matchLaborEngine(rows, ""), null);
});

test("repair search exposes only the verified provider slug", () => {
  assert.deepEqual(workflow.VERIFIED_JOB_SLUGS, { "Front brake pads": "brake-pads-front" });
  assert.equal(workflow.VERIFIED_JOB_SLUGS["Water pump replacement"], undefined);
  assert.equal(workflow.VERIFIED_JOB_SLUGS["Custom repair"], undefined);
});

test("vehicle details are filled from saved or XTOOL vehicle text", () => {
  assert.deepEqual(workflow.extractVehicleDetails({
    asset: "2018 Chevrolet Cruze 1.4L",
    diagnosticReport: {}
  }), { year: "2018", make: "Chevrolet", model: "Cruze 1.4L", engine: "1.4L" });
  assert.deepEqual(workflow.extractVehicleDetails({
    year: "2020",
    make: "Toyota",
    model: "Camry",
    diagnosticReport: {}
  }), { year: "2020", make: "Toyota", model: "Camry", engine: "" });
});

test("estimate totals use the saved $80 hourly rate", () => {
  assert.deepEqual(workflow.calculateEstimate([
    { hours: 1.5, parts: 42.5 },
    { hours: 0.5, parts: 10 }
  ], 80, 65), { rate: 80, labor: 160, parts: 52.5, diagnostic: 65, total: 277.5 });
});

test("READY/ACK validation binds source, opaque origin, message type, and nonce", () => {
  const frame = { contentWindow: {} };
  const nonce = "a".repeat(64);
  assert.equal(workflow.isTrustedAck({
    source: frame.contentWindow,
    origin: "null",
    data: { type: "TRC2_ACK", nonce }
  }, frame, nonce), true);
  assert.equal(workflow.isTrustedAck({
    source: {},
    origin: "null",
    data: { type: "TRC2_ACK", nonce }
  }, frame, nonce), false);
  assert.equal(workflow.isTrustedAck({
    source: frame.contentWindow,
    origin: "https://example.test",
    data: { type: "TRC2_ACK", nonce }
  }, frame, nonce), false);
  assert.equal(workflow.isTrustedAck({
    source: frame.contentWindow,
    origin: "null",
    data: { type: "TRC2_IMPORT_DRAFT", nonce }
  }, frame, nonce), false);
});

test("iframe bridge replacement preserves the existing sandbox permissions", () => {
  const frame = {
    sandbox: "allow-scripts allow-modals",
    srcdoc: '<html><script>/* TRC2_BRIDGE_FIX_2026 */legacy()</script></html>',
    dataset: {},
    addEventListener(type, callback) {
      assert.equal(type, "load");
      this.onLoad = callback;
    }
  };

  assert.equal(workflow.patchEstimateFrame(frame, "https://clinic.example"), true);
  assert.match(frame.srcdoc, /TRC2_NONCE_BRIDGE/);
  assert.match(frame.srcdoc, /TRC2_IMPORT_ACK/);
  assert.match(frame.srcdoc, /e\.source!==parent\|\|e\.origin!==allowedOrigin/);
  assert.doesNotMatch(frame.srcdoc, /TRC2_BRIDGE_FIX_2026/);
  assert.match(frame.srcdoc, /allowedOrigin="https:\/\/clinic\.example"/);
  assert.equal(frame.sandbox, "allow-scripts allow-modals");
  assert.equal(frame.dataset.trcSecureBridge, "pending");
  frame.onLoad();
  assert.equal(frame.dataset.trcSecureBridge, "ready");
});

test("XTOOL parser keeps Current and Not Run entries and associates the VIN", () => {
  const summaryCard = {
    textContent: "Vehicle: 2018 Chevrolet Cruze • Mileage: 91,000 mi • Date: not extracted • VIN: Detected (hidden)",
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const currentCard = {
    querySelector: () => ({ textContent: "Current (1)" }),
    querySelectorAll: () => [{ textContent: "P0300 • Random misfire" }]
  };
  const notRunCard = {
    querySelector: () => ({ textContent: "Not Run (1)" }),
    querySelectorAll: () => [{ textContent: "P0420 • Catalyst monitor" }]
  };
  const results = {
    querySelectorAll: () => [summaryCard, currentCard, notRunCard]
  };
  const report = workflow.parseXtoolResults(results, "1G1PC5SB0E7123456");
  assert.equal(report.vehicle, "2018 Chevrolet Cruze");
  assert.equal(report.vin, "1G1PC5SB0E7123456");
  assert.deepEqual(report.groups.Current, ["P0300 • Random misfire"]);
  assert.deepEqual(report.groups["Not Run"], ["P0420 • Catalyst monitor"]);
});

test("index loads the workflow module without widening the iframe sandbox", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /<script src="repair-order-workflow\.js"><\/script>/);
  assert.match(html, /setAttribute\('sandbox','allow-scripts allow-modals'\)/);
  assert.doesNotMatch(html, /allow-same-origin/);
});
