/* global window, document, Blob, URL, FileReader */
/*
 * FUNGEN Calculator â€” UI layer.
 * All engineering maths lives in calculations.js / vca.js / vco.js / dac.js.
 */
(function () {
  'use strict';

  var F = window.FUNGEN;
  var state = {
    config: F.storage.loadSettings(),
    records: F.storage.loadRecords(),
    lastReport: null,
    snapshotRecord: null,
    currentView: 'calculator',
    search: '',
    sort: 'date-desc',
    sweep: {
      running: false,
      stopped: false,
      points: [],
      configSnapshot: null,
      inputSnapshot: null,
      totalPoints: 0,
      completedPoints: 0,
      failedPoints: 0,
      currentIndex: 0
    },
    live: {
      controller: null,
      portInfo: null,
      status: 'disconnected',
      deviceVersion: null,
      adcEnabled: null,
      lastState: null,
      lastTelemetryAt: null,
      lastCommand: null,
      lastAck: null,
      lastError: null,
      log: [],
      target: null,
      syncStatus: 'not-synced',
      applyEnabled: false,
      pollTimer: null,
      pollInFlight: false,
      pendingApply: false,
      applying: false,
      lastAppliedSignature: null,
      draftDirty: false,
      focusedField: 'frequency',
      staleMs: 3000
    }
  };

  var el = {};

  /* ------------------------------- helpers ------------------------------- */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isNum(value) {
    return typeof value === 'number' && isFinite(value);
  }

  function fmt(value, digits) {
    if (!isNum(value)) return 'â€”';
    var d = digits === undefined ? state.config.general.precision : digits;
    var abs = Math.abs(value);
    if (abs !== 0 && (abs >= 1e9 || abs < 1e-5)) return value.toExponential(Math.min(6, d + 2));
    return value.toFixed(d);
  }

  function fmtSignificant(value, digits) {
    if (!isNum(value)) return 'â€”';
    if (value === 0) return '0';
    var abs = Math.abs(value);
    if (abs >= 1e9 || abs < 1e-4) return value.toExponential(digits - 1);
    var places = Math.max(0, digits - Math.floor(Math.log10(abs)) - 1);
    return value.toFixed(Math.min(places, 8));
  }

  function fmtHz(value) {
    if (!isNum(value)) return 'â€”';
    var abs = Math.abs(value);
    if (abs >= 1e9) return fmtSignificant(value / 1e9, 6) + ' GHz';
    if (abs >= 1e6) return fmtSignificant(value / 1e6, 6) + ' MHz';
    if (abs >= 1e3) return fmtSignificant(value / 1e3, 6) + ' kHz';
    return fmtSignificant(value, 6) + ' Hz';
  }

  function fmtCap(value) {
    return F.mux.capacitanceLabel(value);
  }

  function fmtResistance(value) {
    if (!isNum(value)) return 'â€”';
    if (Math.abs(value) >= 1e6) return fmtSignificant(value / 1e6, 5) + ' MÎ©';
    if (Math.abs(value) >= 1e3) return fmtSignificant(value / 1e3, 5) + ' kÎ©';
    return fmtSignificant(value, 5) + ' Î©';
  }

  function fmtPercent(value, digits) {
    if (!isNum(value)) return 'â€”';
    return (value * 100).toFixed(digits === undefined ? 3 : digits) + '%';
  }

  function fmtDate(iso) {
    if (!iso) return 'â€”';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return 'â€”';
    return date.toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: '2-digit',
      hour: '2-digit', minute: '2-digit'
    });
  }

  function capLabel(entry) {
    return entry && entry.label ? entry.label : 'â€”';
  }

  function toast(message, type) {
    window.clearTimeout(toast._timer);
    el.toast.textContent = message;
    el.toast.className = 'toast is-visible ' + (type || '');
    toast._timer = window.setTimeout(function () {
      el.toast.className = 'toast';
    }, 3200);
  }

  function downloadFile(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 500);
  }

  function safeFilename(text) {
    return String(text || 'fungen').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'fungen';
  }

  function getPath(obj, path) {
    return path.split('.').reduce(function (acc, key) {
      return acc === undefined || acc === null ? undefined : acc[key];
    }, obj);
  }

  function setPath(obj, path, value) {
    var keys = path.split('.');
    var cur = obj;
    for (var i = 0; i < keys.length - 1; i++) {
      if (!cur[keys[i]] || typeof cur[keys[i]] !== 'object') cur[keys[i]] = {};
      cur = cur[keys[i]];
    }
    cur[keys[keys.length - 1]] = value;
  }

  function val(id) { return document.getElementById(id); }
  function checked(name) {
    var input = document.querySelector('input[name="' + name + '"]:checked');
    return input ? input.value : null;
  }

  function setRadio(name, value) {
    $$('input[name="' + name + '"]').forEach(function (input) {
      input.checked = input.value === value;
    });
  }

  /* --------------------------- modal & views ----------------------------- */

  function closeModal() {
    el.modalRoot.innerHTML = '';
  }

  function showModal(title, bodyHtml, actions) {
    el.modalRoot.innerHTML =
      '<div class="modal-backdrop" data-modal-backdrop>' +
        '<div class="modal" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
          '<div class="modal-head"><h2>' + esc(title) + '</h2>' +
            '<button type="button" class="btn btn-ghost btn-tiny" data-modal-close>Close</button></div>' +
          '<div class="modal-body">' + bodyHtml + '</div>' +
          '<div class="modal-actions">' + actions.map(function (a, i) {
            return '<button type="button" class="btn ' + (a.primary ? 'btn-primary' : 'btn-ghost') +
              '" data-modal-action="' + i + '">' + esc(a.label) + '</button>';
          }).join('') + '</div>' +
        '</div>' +
      '</div>';
    var backdrop = $('[data-modal-backdrop]', el.modalRoot);
    if (backdrop) {
      backdrop.addEventListener('click', function (event) {
        if (event.target === backdrop) closeModal();
      });
    }
    $$('[data-modal-close]', el.modalRoot).forEach(function (btn) {
      btn.addEventListener('click', closeModal);
    });
    $$('[data-modal-action]', el.modalRoot).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var action = actions[Number(btn.getAttribute('data-modal-action'))];
        if (action && typeof action.onClick === 'function') {
          var keep = action.onClick();
          if (keep !== false) closeModal();
        } else {
          closeModal();
        }
      });
    });
  }

  function setView(view) {
    state.currentView = view;
    $$('.view').forEach(function (node) { node.classList.toggle('is-active', node.id === 'view-' + view); });
    $$('.nav-btn').forEach(function (btn) { btn.classList.toggle('is-active', btn.getAttribute('data-view') === view); });
    if (view === 'records') renderRecords();
    if (view === 'settings') renderSettings(state.config);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ----------------------------- calculator ------------------------------ */

  function fillForcedCapOptions(selectedIndex) {
    var select = el.forcedCap;
    if (!select) return;
    select.innerHTML = state.config.capacitors.map(function (cap) {
      return '<option value="' + esc(cap.index) + '">MUX ' + esc(cap.index) + ' â€” ' +
        esc(cap.label || fmtCap(cap.value)) + ' (' + esc(fmtCap(cap.value)) + ')</option>';
    }).join('');
    if (selectedIndex !== undefined && selectedIndex !== null) {
      select.value = String(selectedIndex);
      if (select.value !== String(selectedIndex) && select.options.length) select.selectedIndex = 0;
    } else if (select.options.length) {
      select.selectedIndex = 0;
    }
  }

  function updateAmplitudeModeUI() {
    var mode = checked('amplitudeMode') || 'amplitude';
    el.amplitudeField.classList.toggle('is-hidden', mode !== 'amplitude');
    el.gainField.classList.toggle('is-hidden', mode !== 'gain');
  }

  function updateCapModeUI() {
    var mode = checked('capMode') || 'auto';
    el.forcedCapField.classList.toggle('is-hidden', mode !== 'forced');
  }

  function updateInternalAmpNote() {
    var amp = state.config.general.internalAmplitudeVpp;
    el.internalAmpNote.textContent = 'Internal generator amplitude: ' + fmt(amp, 4) + ' Vpp. ' +
      'Mode A divides the requested Vpp by this value to obtain the VCA gain.';
    el.emptyCapCount.textContent = state.config.capacitors.length;
  }

  function applyInputDefaults(useDefaults) {
    var g = state.config.general;
    var input = useDefaults ? {
      name: 'Function generator configuration',
      frequency: 1000,
      signalType: 'sine',
      amplitudeMode: 'amplitude',
      amplitudeVpp: g.defaultAmplitudeVpp,
      dcOffset: g.defaultOffsetV,
      capMode: g.defaultCapMode,
      vcaModel: state.config.vca.model
    } : null;
    if (input) {
      el.name.value = input.name;
      el.frequency.value = input.frequency;
      el.signal.value = input.signalType;
      setRadio('amplitudeMode', input.amplitudeMode);
      el.amplitude.value = input.amplitudeVpp;
      el.gain.value = '';
      el.offset.value = input.dcOffset;
      setRadio('capMode', input.capMode);
      el.vcaModel.value = input.vcaModel;
      fillForcedCapOptions(state.config.capacitors[0] ? state.config.capacitors[0].index : 0);
    } else if (!el.amplitude.value) {
      el.amplitude.value = g.defaultAmplitudeVpp;
    }
    updateAmplitudeModeUI();
    updateCapModeUI();
    updateInternalAmpNote();
  }

  function gatherInput() {
    return {
      name: el.name.value.trim() || 'Untitled configuration',
      frequency: Number(el.frequency.value),
      signalType: el.signal.value,
      amplitudeMode: checked('amplitudeMode') || 'amplitude',
      amplitudeVpp: Number(el.amplitude.value),
      vcaGain: Number(el.gain.value),
      dcOffset: Number(el.offset.value),
      capMode: checked('capMode') || 'auto',
      forcedCapIndex: el.forcedCap.value === '' ? null : Number(el.forcedCap.value),
      vcaModel: el.vcaModel.value
    };
  }

  function loadInputIntoForm(input) {
    if (!input) return;
    fillForcedCapOptions(input.forcedCapIndex);
    el.name.value = input.name || 'Untitled configuration';
    el.frequency.value = input.frequency;
    el.signal.value = input.signalType || 'sine';
    setRadio('amplitudeMode', input.amplitudeMode || 'amplitude');
    el.amplitude.value = isNum(input.amplitudeVpp) ? input.amplitudeVpp : state.config.general.defaultAmplitudeVpp;
    el.gain.value = isNum(input.vcaGain) ? input.vcaGain : '';
    el.offset.value = isNum(input.dcOffset) ? input.dcOffset : 0;
    setRadio('capMode', input.capMode || 'auto');
    el.vcaModel.value = input.vcaModel || 'experimental';
    updateAmplitudeModeUI();
    updateCapModeUI();
  }

  function runCalculation(input) {
    var config = state.snapshotRecord ? state.snapshotRecord.hardwareSnapshot : state.config;
    var report = F.calculations.calculateConfiguration(input, config);
    state.lastReport = report;
    renderReport(report);
    try { if (typeof refreshLiveTarget === 'function') refreshLiveTarget(); } catch (e) {}
    if (state.snapshotRecord) {
      renderSnapshotBanner(state.snapshotRecord);
    } else {
      el.reportBanner.classList.add('is-hidden');
      el.reportBanner.innerHTML = '';
    }
    return report;
  }

  function onCalculate(event) {
    if (event) event.preventDefault();
    el.formError.textContent = '';
    var report = runCalculation(gatherInput());
    if (!report.valid) {
      toast('Configuration is not achievable. Review the reported errors.', 'bad');
    } else if (report.status === 'warning') {
      toast('Configuration calculated with warnings.', 'ok');
    } else {
      toast('Configuration calculated and verified.', 'ok');
    }
    window.setTimeout(function () {
      if (el.report && !el.report.classList.contains('is-hidden')) {
        el.report.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 50);
  }

  function renderSnapshotBanner(record) {
    el.reportBanner.classList.remove('is-hidden');
    el.reportBanner.innerHTML =
      '<span><strong>Historical snapshot</strong> â€” record â€œ' + esc(record.name) +
        'â€, saved ' + esc(fmtDate(record.createdAt)) + '. Results use the hardware settings captured at save time.</span>' +
      '<span class="row-actions">' +
        '<button type="button" class="btn btn-ghost btn-tiny" id="snapshot-use-current">Use current settings</button>' +
        '<button type="button" class="btn btn-ghost btn-tiny" id="snapshot-recalc">Recalculate</button>' +
      '</span>';
    var useCurrent = $('#' + 'snapshot-use-current');
    if (useCurrent) {
      useCurrent.addEventListener('click', function () {
        state.snapshotRecord = null;
        el.reportBanner.classList.add('is-hidden');
        state.lastReport = F.calculations.calculateConfiguration(gatherInput(), state.config);
        renderReport(state.lastReport);
        toast('Switched to current global settings.', 'ok');
      });
    }
    var recalc = $('#' + 'snapshot-recalc');
    if (recalc) {
      recalc.addEventListener('click', function () {
        runCalculation(gatherInput());
        toast('Recalculated with the record hardware snapshot.', 'ok');
      });
    }
  }

  /* ------------------------------- report -------------------------------- */

  function statusBadge(status) {
    var cls = status === 'valid' ? 'is-valid' : status === 'warning' ? 'is-warning' : 'is-invalid';
    var label = status === 'valid' ? 'Valid configuration' : status === 'warning' ? 'Valid with warnings' : 'Not achievable';
    return '<span class="status-badge ' + cls + '"><span class="dot"></span>' + label + '</span>';
  }

  function kv(label, value, cls) {
    return '<div class="kv"><dt>' + esc(label) + '</dt><dd' +
      (cls ? ' class="' + cls + '"' : '') + '>' + (value === undefined || value === null ? 'â€”' : value) + '</dd></div>';
  }

  function dacPanelHtml(panel, extraRows) {
    if (!panel) return '<p class="hint">No DAC result available.</p>';
    var rows = [
      ['DAC chip', 'MCP4922 #' + panel.device + ' Â· channel ' + panel.channel],
      ['Chip select', 'Arduino pin ' + (panel.csPin === null ? 'â€”' : panel.csPin)],
      ['Reference / gain', fmt(panel.vref, 4) + ' V Â· ' + panel.gain + 'Ã—'],
      ['Resolution', panel.resolution + ' bit'],
      ['Required DAC voltage', fmt(panel.requiredVoltage, 6) + ' V'],
      ['Escaped code', String(panel.code)],
      ['Hexadecimal', panel.hex],
      ['Binary', panel.binary],
      ['Actual DAC output', fmt(panel.actualVoltage, 6) + ' V']
    ];
    if (extraRows) rows = rows.concat(extraRows);
    return '<div class="dac-panel' + (panel.saturated ? ' is-saturated' : '') + '">' +
      '<div class="dac-panel-head"><div><h3>' + esc(panel.label) + '</h3>' +
        '<div class="sub">MCP4922 #' + panel.device + panel.channel + ' Â· CS ' + esc(panel.csPin) + '</div></div>' +
        (panel.saturated ? '<span class="dac-flag">SATURATED</span>' : '<span class="chip chip-green">OK</span>') +
      '</div>' +
      '<div class="dac-body">' +
        rows.map(function (row) {
          return '<div class="dac-row"><span class="label">' + esc(row[0]) + '</span><span class="value">' +
            esc(row[1]) + '</span></div>';
        }).join('') +
        '<div class="dac-code">' + esc(panel.hex) + ' Â· ' + esc(panel.binary) + '</div>' +
      '</div></div>';
  }

  function alertStackHtml(report) {
    var html = '';
    if (report.errors.length) {
      html += '<div class="alert alert-error"><strong>Hardware validation errors</strong><ul>' +
        report.errors.map(function (e) { return '<li><b>' + esc(e.section) + ':</b> ' + esc(e.message) + '</li>'; }).join('') +
        '</ul></div>';
    }
    if (report.warnings.length) {
      html += '<div class="alert alert-warning"><strong>Warnings / modelling assumptions</strong><ul>' +
        report.warnings.map(function (w) { return '<li><b>' + esc(w.section) + ':</b> ' + esc(w.message) + '</li>'; }).join('') +
        '</ul></div>';
    }
    return html ? '<div class="alert-stack">' + html + '</div>' : '';
  }

  function renderReport(report) {
    el.reportEmpty.classList.add('is-hidden');
    el.report.classList.remove('is-hidden');

    var g = report.general;
    var cap = report.capacitor;
    var sel = cap.selected;
    var vca = report.vca;
    var vco = report.vco;
    var off = report.offset;
    var reportConfig = report.configSnapshot || state.config;
    var detailsOpen = el.report.querySelector('.calc-details[open]');

    var html = '';

    html += '<div class="report-header">' +
      '<div><p class="eyebrow">Engineering report</p><h2 class="report-title">' + esc(g.configurationName) + '</h2>' +
        '<div class="report-meta"><span>' + esc(fmtDate(report.calculatedAt)) + '</span>' +
        '<span>' + esc(g.signalType.toUpperCase()) + '</span>' +
        '<span>' + (cap.mode === 'auto' ? 'AUTO CAP' : 'FORCED CAP') + '</span>' +
        '<span>' + (vca.model === 'experimental' ? 'EXPERIMENTAL VCA' : 'THEORETICAL VCA') + '</span></div></div>' +
      '<div class="report-actions">' + statusBadge(report.status) +
        '<div class="save-inline"><input type="text" id="save-record-name" maxlength="80" value="' + esc(report.input.name) + '" aria-label="Record name">' +
        '<button type="button" class="btn btn-primary btn-tiny" id="save-record-btn">Save record</button></div>' +
      '</div></div>';

    html += alertStackHtml(report);

    /* A. General */
    html += sectionHtml('A', 'General configuration',
      '<div class="kv-grid cols-3">' +
        kv('Configuration name', esc(g.configurationName)) +
        kv('Requested frequency', fmtHz(g.requestedFrequency), 'accent') +
        kv('Actual frequency', fmtHz(g.actualFrequency), 'accent') +
        kv('Signal type', esc(g.signalType)) +
        kv('Amplitude mode', g.amplitudeMode === 'amplitude' ? 'Output Vpp' : 'Direct VCA gain') +
        kv('Requested amplitude', fmt(g.requestedAmplitudeVpp, 5) + ' Vpp') +
        kv('Actual amplitude', fmt(g.actualAmplitudeVpp, 5) + ' Vpp') +
        kv('Internal amplitude', fmt(g.internalAmplitudeVpp, 5) + ' Vpp') +
        kv('Requested DC offset', fmt(g.requestedOffset, 5) + ' V') +
        kv('Actual DC offset', fmt(g.actualOffset, 5) + ' V') +
        kv('Desired VCA gain', fmt(g.desiredGain, 5) + ' V/V') +
        kv('Actual VCA gain', fmt(vca.actualGain, 5) + ' V/V') +
        kv('Selected capacitor', sel ? esc(sel.label) : 'â€”') +
        kv('Selected signal MUX', g.selectedSignalMux || 'â€”') +
        kv('Overall validity', report.valid ? (report.warnings.length ? 'Valid with warnings' : 'Valid') : 'Invalid',
          report.valid ? (report.warnings.length ? 'warn' : 'good') : 'bad') +
      '</div>' +
      '<div class="section-note">Requested output window: ' +
        (isNum(off.outputMin) ? esc(fmt(off.outputMin, 4)) + ' V to ' + esc(fmt(off.outputMax, 4)) + ' V' : 'â€”') +
        '. Configured output limits: ' + esc(fmt(reportConfig.general.outputMinV, 4)) + ' V to ' +
        esc(fmt(reportConfig.general.outputMaxV, 4)) + ' V.</div>');

    /* B. Capacitor MUX */
    var capSummary = sel ?
      '<div class="kv-grid cols-4">' +
        kv('Selection mode', cap.mode === 'auto' ? 'Automatic' : 'Forced') +
        kv('Selected capacitor', esc(sel.label), 'accent') +
        kv('Capacitance', esc(fmtCap(sel.capacitance))) +
        kv('MUX index', sel.index) +
        kv('Binary MUX code', esc(sel.mux ? sel.mux.binary : 'â€”'), 'accent') +
        kv('Symmetric frequency', fmtHz(sel.fSym)) +
        kv('Min achievable', fmtHz(sel.fMin) + (sel.fMinAsymptotic ? ' (asymptotic)' : '')) +
        kv('Max achievable', fmtHz(sel.fMax)) +
        kv('Required VCO Vc', fmt(sel.vc, 6) + ' V') +
        kv('VCO DAC voltage', fmt(sel.dacVoltage, 6) + ' V') +
        kv('VCO DAC code', sel.dacCode) +
        kv('Current ratio Im1/Iref', fmt(sel.currentRatio, 5)) +
      '</div>' :
      '<div class="alert alert-error">No capacitor selection was produced.</div>';

    var candidateRows = cap.candidates.map(function (c) {
      return '<tr class="' + (c.selected ? 'is-selected ' : '') + (c.feasible ? '' : 'is-invalid') + '">' +
        '<td class="mono">' + esc(c.index) + '</td>' +
        '<td>' + esc(c.label) + '</td>' +
        '<td class="mono">' + esc(c.muxBinary) + '</td>' +
        '<td class="num">' + esc(fmtCap(c.capacitance)) + '</td>' +
        '<td class="num">' + esc(fmtHz(c.fMin)) + (c.fMinAsymptotic ? '*' : '') + '</td>' +
        '<td class="num">' + esc(fmtHz(c.fMax)) + '</td>' +
        '<td class="num">' + esc(fmtHz(c.fSym)) + '</td>' +
        '<td class="num">' + esc(fmt(c.vc, 5)) + '</td>' +
        '<td class="num">' + esc(c.dacCode === null ? 'â€”' : c.dacCode) + '</td>' +
        '<td>' + (c.feasible ? '<span class="chip chip-green">YES</span>' : '<span class="chip chip-red">NO</span>') + '</td>' +
        '<td class="num">' + esc(c.score === null ? 'â€”' : c.score.toFixed(2)) + '</td>' +
        '<td class="muted">' + esc(c.reason) + '</td>' +
      '</tr>';
    }).join('');

    html += sectionHtml('B', 'Capacitor MUX',
      capSummary +
      '<div class="section-note' + (cap.mode === 'auto' ? '' : ' warn') + '">' + esc(cap.explanation) + '</div>' +
      '<div class="subheading">All configured integrator capacitors</div>' +
      '<div class="table-scroll"><table class="data-table candidate-table"><thead><tr>' +
        '<th>MUX</th><th>Capacitor</th><th>Binary</th><th class="num">Value</th>' +
        '<th class="num">f min</th><th class="num">f max</th><th class="num">f sym</th>' +
        '<th class="num">Vc</th><th class="num">DAC</th><th>Feasible</th><th class="num">Score</th><th>Reason</th>' +
      '</tr></thead><tbody>' + candidateRows + '</tbody></table></div>' +
      '<p class="hint">* Minimum is asymptotic (f â†’ 0 as Im1 â†’ Iref). f_sym = Iref/(4Â·CÂ·Vth).</p>');

    /* C. Signal MUX */
    var sm = report.signalMux;
    var bits = sm.bitLines ? sm.bitLines.map(function (bit) {
      return '<span class="signal-bit"><span>' + esc(bit.name) + '</span><span>' + esc(bit.value) + '</span></span>';
    }).join('') : '';
    html += sectionHtml('C', 'Signal-type MUX',
      (sm.valid ?
        '<div class="kv-grid cols-4">' +
          kv('Selected waveform', esc(sm.label), 'accent') +
          kv('MUX index', sm.index) +
          kv('Binary output', esc(sm.binary), 'accent') +
          kv('Control bits', esc(sm.bits) + ' bits') +
        '</div>' +
        '<div class="subheading">Digital control values</div><div class="signal-bits">' + bits + '</div>' :
        '<div class="alert alert-error">Invalid signal MUX selection.</div>') +
      (sm.placeholder ? '<div class="section-note warn">The signal-MUX codes are editable placeholders until the real hardware encoding is supplied. They were not invented as fixed hardware codes.</div>' : ''));

    /* D. VCA */
    var vcaRows = '';
    if (vca.conductances) {
      vcaRows += kv('g1 (J1)', fmt(vca.conductances.g1, 8) + ' S') +
        kv('g2 (J2)', fmt(vca.conductances.g2, 8) + ' S');
    }
    html += sectionHtml('D', 'VCA',
      '<div class="kv-grid cols-3">' +
        kv('Model', vca.model === 'experimental' ? 'Experimental calibrated' : 'Theoretical JFET') +
        kv('Desired gain', fmt(vca.desiredGain, 6) + ' V/V') +
        kv('Actual gain', fmt(vca.actualGain, 6) + ' V/V', isNum(vca.actualGain) ? 'accent' : 'bad') +
        kv('Required control voltage', fmt(vca.requiredControlVoltage, 6) + ' V') +
        kv('Actual control voltage', fmt(vca.actualControlVoltage, 6) + ' V') +
        kv('Actual output amplitude', fmt(vca.actualAmplitudeVpp, 6) + ' Vpp') +
        kv('DAC voltage', vca.dac ? fmt(vca.dac.requiredVoltage, 6) + ' V' : 'â€”') +
        kv('DAC decimal code', vca.dac ? vca.dac.code : 'â€”') +
        kv('DAC hex / binary', vca.dac ? vca.dac.hex + ' / ' + vca.dac.binary : 'â€”') +
        vcaRows +
        kv('Saturation state', vca.saturated ? 'Saturated / limited' : 'Linear', vca.saturated ? 'warn' : 'good') +
      '</div>' +
      '<div class="subheading">VCA DAC panel</div>' +
      '<div class="dac-grid">' + dacPanelHtml(vca.dac, [
        ['Required Vc', fmt(vca.requiredControlVoltage, 6) + ' V'],
        ['Actual Vc after DAC', fmt(vca.actualControlVoltage, 6) + ' V'],
        ['Actual VCA gain', fmt(vca.actualGain, 6) + ' V/V']
      ]) + '</div>' +
      '<div class="section-note">The experimental calibrated model is the primary model. The theoretical 2N5460 JFET model is available for comparison only and requires IDSS/VP calibration.</div>');

    /* E. VCO */
    var d = vco.actualDerived || vco.derived || {};
    var vdObj = (reportConfig.vco && reportConfig.vco.vd && typeof reportConfig.vco.vd === 'object') ? reportConfig.vco.vd : {};
    var isPiecewise = vdObj.mode === 'piecewise' && Array.isArray(vdObj.ranges);
    var vdCoeff = (vdObj.coefficient !== undefined) ? Number(vdObj.coefficient) : 3.0853e-5;
    var vdExp = (vdObj.exponent !== undefined) ? Number(vdObj.exponent) : 0.8534;
    var solverCfg = vdObj.solver || {};
    var freqErrorHz = (isNum(vco.actualFrequency) && isNum(vco.targetFrequency)) ? (vco.actualFrequency - vco.targetFrequency) : NaN;
    var freqErrorPct = (isNum(freqErrorHz) && vco.targetFrequency !== 0) ? (freqErrorHz / vco.targetFrequency * 100) : NaN;

    // Piecewise equation display values
    var piecewiseRange = null;
    var piecewiseX = null;
    var piecewiseY = null;
    var piecewiseVd = null;
    if (isPiecewise) {
      var f = vco.targetFrequency;
      var range = vdObj.ranges.find(function (r) { return f >= r.fMinHz && f <= r.fMaxHz; }) || vdObj.ranges[0];
      piecewiseRange = range;
      var ref = range.referenceHz || 1000;
      var c = range.coeffs || {};
      piecewiseX = Math.log10(f / ref);
      var x2 = piecewiseX * piecewiseX;
      var x3 = x2 * piecewiseX;
      piecewiseY = (c.c3 || 0) * x3 + (c.c2 || 0) * x2 + (c.c1 || 0) * piecewiseX + (c.c0 || 0);
      piecewiseVd = Math.pow(10, piecewiseY);
    }
    html += sectionHtml('E', 'VCO',
      '<div class="subheading">VCO diagnostic panel</div>' +
      '<div class="table-scroll"><table class="data-table"><thead><tr><th>Parameter</th><th>Value</th></tr></thead><tbody>' +
        '<tr><td>Requested frequency</td><td class="mono">' + esc(fmtHz(vco.targetFrequency)) + '</td></tr>' +
        '<tr><td>Selected capacitor</td><td class="mono">' + esc(vco.capacitorLabel || '-') + ' (MUX ' + esc(vco.capacitorIndex === null ? '-' : vco.capacitorIndex) + ', ' + (sel ? esc(fmtCap(sel.capacitance)) : '-') + ')</td></tr>' +
        '<tr><td>Vc (solver result)</td><td class="mono">' + esc(fmt(vco.requiredControlVoltage, 8)) + ' V</td></tr>' +
        '<tr><td>V+</td><td class="mono">' + esc(fmt(d.vPlus, 8)) + ' V</td></tr>' +
        '<tr><td>Vd</td><td class="mono">' + esc(fmt(d.vd, 8)) + ' V</td></tr>' +
        '<tr><td>IREF</td><td class="mono">' + esc(isNum(d.iRef) ? d.iRef.toExponential(8) : '-') + ' A</td></tr>' +
        '<tr><td>IM1</td><td class="mono">' + esc(isNum(d.im1) ? d.im1.toExponential(8) : '-') + ' A</td></tr>' +
        '<tr><td>VTH</td><td class="mono">' + esc(fmt(d.vth, 8)) + ' V</td></tr>' +
        '<tr><td>S1</td><td class="mono">' + esc(isNum(d.s1) ? d.s1.toExponential(8) : '-') + ' V/s</td></tr>' +
        '<tr><td>S2</td><td class="mono">' + esc(isNum(d.s2) ? d.s2.toExponential(8) : '-') + ' V/s</td></tr>' +
        '<tr><td>Ideal frequency (solved)</td><td class="mono">' + esc(fmtHz(vco.idealFrequency)) + '</td></tr>' +
        '<tr><td>VCO DAC code</td><td class="mono">' + esc(vco.dac ? (String(vco.dac.code) + ' (' + vco.dac.hex + ', ' + vco.dac.binary + ')') : '-') + '</td></tr>' +
        '<tr><td>Quantized Vc (actual)</td><td class="mono">' + esc(fmt(vco.actualControlVoltage, 8)) + ' V</td></tr>' +
        '<tr><td>Actual frequency</td><td class="mono">' + esc(fmtHz(vco.actualFrequency)) + '</td></tr>' +
        '<tr><td>Frequency error</td><td class="mono">' + esc(isNum(freqErrorHz) ? (freqErrorHz.toExponential(6) + ' Hz (' + fmt(freqErrorPct, 6) + ' %)') : '-') + '</td></tr>' +
      '</tbody></table></div>' +
      '<div class="kv-grid cols-3">' +
        kv('Solver status', vco.solver ? (vco.solver.converged ? 'Converged in ' + vco.solver.iterations + ' iterations' : 'Not converged') : '-',
          vco.solver && vco.solver.converged ? 'good' : 'bad') +
        kv('Symmetry condition', d ? 'Im1/Iref = ' + fmt(d.currentRatio, 6) + (d.symmetrical ? ' (sym.)' : ' (asym.)') : '-') +
        kv('Vd mode', isPiecewise ? 'Piecewise empirical' : 'Power law (legacy)') +
        (isPiecewise
          ? kv('Vd range', piecewiseRange ? (piecewiseRange.fMinHz + 'â€“' + piecewiseRange.fMaxHz + ' Hz') : '-') +
            kv('Reference frequency', piecewiseRange ? (piecewiseRange.referenceHz + ' Hz') : '-') +
            kv('x = log10(f/f_ref)', isNum(piecewiseX) ? piecewiseX.toFixed(6) : '-') +
            kv('y = c3Â·xÂ³ + c2Â·xÂ² + c1Â·x + c0', isNum(piecewiseY) ? piecewiseY.toFixed(6) : '-') +
            kv('Vd = 10^y', isNum(piecewiseVd) ? fmt(piecewiseVd, 8) + ' V' : '-')
          : kv('Vd equation', vdCoeff.toExponential(6) + ' * f^' + vdExp.toFixed(4))) +
        kv('Discharge time t_off', d ? fmt(d.tDischarge, 10) + ' s' : '-') +
        kv('Charge time t_on', d ? fmt(d.tCharge, 10) + ' s' : '-') +
        kv('Oscillation period', d ? fmt(d.period, 10) + ' s' : '-') +
      '</div>' +
      '<div class="subheading">VCO DAC panel</div>' +
      '<div class="dac-grid">' + dacPanelHtml(vco.dac, [
        ['Required Vc', fmt(vco.requiredControlVoltage, 6) + ' V'],
        ['Actual Vc after DAC', fmt(vco.actualControlVoltage, 6) + ' V'],
        ['Actual frequency', fmtHz(vco.actualFrequency)]
      ]) + '</div>' +
      '<div class="section-note">Vc is the variable VCO control voltage (DAC output). VCC/VEE are op-amp power supplies only. C2 (' + esc(fmt(reportConfig.vco.c2 * 1e9, 3)) + ' nF) is the op-amp feedback capacitor and is not the selectable integrator capacitor. The selected integrator capacitor is ' +
        (sel ? esc(sel.label) : '-') + '.</div>');

    /* F. DC offset */
    html += sectionHtml('F', 'DC offset',
      '<div class="kv-grid cols-3">' +
        kv('Desired output offset', fmt(off.requestedOffset, 6) + ' V') +
        kv('Required DAC voltage', fmt(off.requiredDacVoltage, 6) + ' V') +
        kv('Actual output offset', fmt(off.actualOutputOffset, 6) + ' V', isNum(off.actualOutputOffset) ? 'accent' : 'bad') +
        kv('Offset error', isNum(off.offsetError) ? fmt(off.offsetError, 8) + ' V' : 'â€”') +
        kv('DAC decimal code', off.dac ? off.dac.code : 'â€”') +
        kv('DAC hex / binary', off.dac ? off.dac.hex + ' / ' + off.dac.binary : 'â€”') +
        kv('Output minimum', isNum(off.outputMin) ? fmt(off.outputMin, 6) + ' V' : 'â€”') +
        kv('Output maximum', isNum(off.outputMax) ? fmt(off.outputMax, 6) + ' V' : 'â€”') +
        kv('Clipping status', off.clipping ? 'CLIPPING' : 'Within limits', off.clipping ? 'bad' : 'good') +
      '</div>' +
      '<div class="subheading">Offset DAC panel</div>' +
      '<div class="dac-grid">' + dacPanelHtml(off.dac, [
        ['Requested offset', fmt(off.requestedOffset, 6) + ' V'],
        ['Actual output offset', fmt(off.actualOutputOffset, 6) + ' V'],
        ['Offset error', isNum(off.offsetError) ? fmt(off.offsetError, 8) + ' V' : 'â€”']
      ]) + '</div>' +
      '<div class="section-note' + (off.clipping ? ' warn' : '') + '">' +
        (off.clipping
          ? 'Waveform clipping detected. Reduce amplitude, reduce offset magnitude, or widen the configured analog output limits.'
          : 'Combined peak output voltage is inside the configured analog limits.') +
      '</div>');

    html += renderDetails(report);

    el.report.innerHTML = html;
    el.report.querySelector('.report-header').scrollIntoView; /* no-op */
    bindReportActions();

    if (detailsOpen) {
      var details = el.report.querySelector('.calc-details');
      if (details) details.open = true;
    }
  }

  function sectionHtml(letter, title, bodyHtml) {
    return '<section class="report-section">' +
      '<div class="report-section-heading"><span class="section-letter">' + esc(letter) + '</span>' +
      '<h2>' + esc(title) + '</h2></div>' +
      '<div class="report-section-body">' + bodyHtml + '</div></section>';
  }

  function renderDetails(report) {
    var groups = {};
    report.details.forEach(function (d) {
      if (!groups[d.section]) groups[d.section] = [];
      groups[d.section].push(d);
    });
    var sections = Object.keys(groups).map(function (name) {
      var rows = groups[name].map(function (d) {
        return '<tr><td><b>' + esc(d.title) + '</b></td>' +
          '<td class="formula">' + esc(d.formula) + '</td>' +
          '<td class="substitution">' + esc(d.substitution) +
            (d.note ? '<span class="note">' + esc(d.note) + '</span>' : '') + '</td>' +
          '<td class="result">' + esc(d.result) + (d.units ? ' ' + esc(d.units) : '') + '</td></tr>';
      }).join('');
      return '<div class="details-section"><h3>' + esc(name) + '</h3>' +
        '<div class="table-scroll"><table class="details-table"><thead><tr>' +
        '<th>Step</th><th>Formula</th><th>Substitution / note</th><th>Result</th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table></div></div>';
    }).join('');
    return '<details class="calc-details">' +
      '<summary>Show Calculation Details â€” ' + report.details.length + ' verified steps</summary>' +
      '<div class="details-body">' + sections + '</div></details>';
  }

  function bindReportActions() {
    var saveBtn = val('save-record-btn');
    if (saveBtn) saveBtn.addEventListener('click', saveCurrentRecord);
  }

  function saveCurrentRecord() {
    if (!state.lastReport) return;
    var nameInput = val('save-record-name');
    var name = nameInput ? nameInput.value.trim() : state.lastReport.input.name;
    if (!name) {
      toast('Enter a record name before saving.', 'bad');
      return;
    }
    try {
      var record = F.storage.buildRecord(state.lastReport, name);
      F.storage.addRecord(record);
      state.records = F.storage.loadRecords();
      renderRecords();
      var recalc = document.getElementById('save-record-name');
      if (recalc) recalc.value = name;
      toast('Record â€œ' + name + 'â€ saved to LocalStorage.', 'ok');
    } catch (error) {
      toast('Could not save record: ' + error.message, 'bad');
    }
  }

  /* ------------------------------- records ------------------------------- */

  function renderRecords() {
    if (!el.recordsBody) return;
    var query = state.search.toLowerCase().trim();
    var records = state.records.slice();

    if (query) {
      records = records.filter(function (r) {
        var haystack = [
          r.name, r.signalType, r.vcaModel,
          r.selectedCapacitor ? r.selectedCapacitor.label : '',
          r.selectedCapacitor ? r.selectedCapacitor.muxBinary : '',
          r.requestedFrequency,
          r.amplitudeVpp,
          r.dcOffset,
          r.notes
        ].join(' ').toLowerCase();
        return haystack.indexOf(query) !== -1;
      });
    }

    records.sort(function (a, b) {
      if (state.sort === 'date-asc') return new Date(a.createdAt) - new Date(b.createdAt);
      if (state.sort === 'name-asc') return String(a.name).localeCompare(String(b.name));
      if (state.sort === 'frequency-asc') return (a.requestedFrequency || 0) - (b.requestedFrequency || 0);
      if (state.sort === 'frequency-desc') return (b.requestedFrequency || 0) - (a.requestedFrequency || 0);
      return new Date(b.createdAt) - new Date(a.createdAt);
    });

    el.recordsCount.textContent = records.length + (records.length === 1 ? ' record' : ' records');
    el.recordsEmpty.classList.toggle('is-hidden', records.length !== 0);

    el.recordsBody.innerHTML = records.map(function (r) {
      var status = r.status || (r.valid ? 'valid' : 'invalid');
      var selected = r.selectedCapacitor;
      return '<tr>' +
        '<td class="name-cell"><strong>' + esc(r.name) + '</strong><small>' + esc((r.notes || '').slice(0, 60)) + '</small></td>' +
        '<td class="mono muted">' + esc(fmtDate(r.createdAt)) + '</td>' +
        '<td class="num">' + esc(fmtHz(r.requestedFrequency)) + '</td>' +
        '<td>' + esc(r.signalType || 'â€”') + '</td>' +
        '<td class="num">' + esc(isNum(r.amplitudeVpp) ? fmt(r.amplitudeVpp, 4) + ' Vpp' : 'â€”') + '</td>' +
        '<td class="num">' + esc(isNum(r.dcOffset) ? fmt(r.dcOffset, 4) + ' V' : 'â€”') + '</td>' +
        '<td>' + esc(selected ? selected.label + ' [' + selected.muxBinary + ']' : 'â€”') + '</td>' +
        '<td>' + esc(r.vcaModel === 'theoretical' ? 'Theoretical' : 'Experimental') + '</td>' +
        '<td><span class="validity-pill ' + esc(status) + '">' + esc(status === 'valid' ? 'Valid' : status === 'warning' ? 'Warnings' : 'Invalid') + '</span></td>' +
        '<td><div class="row-actions">' +
          '<button type="button" class="btn btn-ghost btn-tiny" data-record-action="load" data-id="' + esc(r.id) + '">Load</button>' +
          '<button type="button" class="btn btn-ghost btn-tiny" data-record-action="edit" data-id="' + esc(r.id) + '">Edit</button>' +
          '<button type="button" class="btn btn-ghost btn-tiny" data-record-action="duplicate" data-id="' + esc(r.id) + '">Dup</button>' +
          '<button type="button" class="btn btn-ghost btn-tiny" data-record-action="export" data-id="' + esc(r.id) + '">JSON</button>' +
          '<button type="button" class="btn btn-danger-ghost btn-tiny" data-record-action="delete" data-id="' + esc(r.id) + '">Del</button>' +
        '</div></td>' +
      '</tr>';
    }).join('');
  }

  function findRecord(id) {
    return state.records.filter(function (r) { return r.id === id; })[0] || null;
  }

  function onRecordAction(event) {
    var btn = event.target.closest('[data-record-action]');
    if (!btn) return;
    var id = btn.getAttribute('data-id');
    var record = findRecord(id);
    if (!record) return;
    var action = btn.getAttribute('data-record-action');

    if (action === 'load') {
      loadRecord(record);
    } else if (action === 'edit') {
      openEditRecordModal(record);
    } else if (action === 'duplicate') {
      try {
        F.storage.duplicateRecord(id);
        state.records = F.storage.loadRecords();
        renderRecords();
        toast('Record duplicated.', 'ok');
      } catch (error) {
        toast(error.message, 'bad');
      }
    } else if (action === 'export') {
      downloadFile('fungen-record-' + safeFilename(record.name) + '.json', F.storage.serializeRecord(record));
    } else if (action === 'delete') {
      if (!window.confirm('Delete record â€œ' + record.name + 'â€? This cannot be undone.')) return;
      F.storage.deleteRecord(id);
      state.records = F.storage.loadRecords();
      if (state.snapshotRecord && state.snapshotRecord.id === id) state.snapshotRecord = null;
      renderRecords();
      toast('Record deleted.', 'ok');
    }
  }

  function loadRecord(record) {
    if (!record.report && record.hardwareSnapshot) {
      record.report = F.calculations.calculateConfiguration(record.input, record.hardwareSnapshot);
    }
    state.snapshotRecord = record;
    state.lastReport = record.report;
    loadInputIntoForm(record.input);
    renderReport(record.report);
    renderSnapshotBanner(record);
    setView('calculator');
    toast('Loaded historical record â€œ' + record.name + 'â€.', 'ok');
  }

  function openEditRecordModal(record) {
    var input = record.input || {};
    var snapshot = record.hardwareSnapshot || state.config;
    var capOptions = (snapshot.capacitors || []).map(function (c) {
      return '<option value="' + esc(c.index) + '"' + (Number(input.forcedCapIndex) === Number(c.index) ? ' selected' : '') + '>' +
        'MUX ' + esc(c.index) + ' â€” ' + esc(c.label) + '</option>';
    }).join('');
    var body =
      '<div class="field"><label for="edit-name">Name</label><input id="edit-name" type="text" maxlength="80" value="' + esc(record.name) + '"></div>' +
      '<div class="field"><label for="edit-notes">Notes</label><textarea id="edit-notes" maxlength="500">' + esc(record.notes || '') + '</textarea></div>' +
      '<div class="field-row">' +
        '<div class="field"><label for="edit-frequency">Frequency (Hz)</label><input id="edit-frequency" type="number" step="any" value="' + esc(input.frequency !== undefined ? input.frequency : record.requestedFrequency) + '"></div>' +
        '<div class="field"><label for="edit-signal">Signal</label><select id="edit-signal">' +
          ['sine', 'triangle', 'square'].map(function (s) {
            return '<option value="' + s + '"' + (input.signalType === s ? ' selected' : '') + '>' + s + '</option>';
          }).join('') + '</select></div>' +
      '</div>' +
      '<div class="field-row">' +
        '<div class="field"><label for="edit-gainmode">Amplitude mode</label><select id="edit-gainmode">' +
          '<option value="amplitude"' + (input.amplitudeMode !== 'gain' ? ' selected' : '') + '>Output Vpp</option>' +
          '<option value="gain"' + (input.amplitudeMode === 'gain' ? ' selected' : '') + '>Direct VCA gain</option>' +
        '</select></div>' +
        '<div class="field"><label for="edit-vcamodel">VCA model</label><select id="edit-vcamodel">' +
          '<option value="experimental"' + (input.vcaModel !== 'theoretical' ? ' selected' : '') + '>Experimental</option>' +
          '<option value="theoretical"' + (input.vcaModel === 'theoretical' ? ' selected' : '') + '>Theoretical</option>' +
        '</select></div>' +
      '</div>' +
      '<div class="field-row">' +
        '<div class="field"><label for="edit-amplitude">Desired output (Vpp)</label><input id="edit-amplitude" type="number" step="any" value="' + esc(isNum(input.amplitudeVpp) ? input.amplitudeVpp : '') + '"></div>' +
        '<div class="field"><label for="edit-gain">Direct VCA gain (Ã—)</label><input id="edit-gain" type="number" step="any" min="0" value="' + esc(isNum(input.vcaGain) ? input.vcaGain : '') + '"></div>' +
      '</div>' +
      '<div class="field-row">' +
        '<div class="field"><label for="edit-offset">DC offset (V)</label><input id="edit-offset" type="number" step="any" value="' + esc(isNum(input.dcOffset) ? input.dcOffset : 0) + '"></div>' +
        '<div class="field"><label for="edit-capmode">Capacitor mode</label><select id="edit-capmode">' +
          '<option value="auto"' + (input.capMode !== 'forced' ? ' selected' : '') + '>Automatic</option>' +
          '<option value="forced"' + (input.capMode === 'forced' ? ' selected' : '') + '>Forced</option>' +
        '</select></div>' +
      '</div>' +
      '<div class="field"><label for="edit-forcedcap">Forced capacitor (used only in Forced mode)</label><select id="edit-forcedcap">' + capOptions + '</select></div>' +
      '<p class="hint">Both amplitude fields are retained; only the selected amplitude mode is used. Saving recalculates the record using its original hardware snapshot. Global settings are not modified.</p>';

    showModal('Edit record', body, [
      { label: 'Cancel', onClick: function () {} },
      { label: 'Save changes', primary: true, onClick: function () {
        var name = val('edit-name').value.trim();
        if (!name) { toast('Record name is required.', 'bad'); return false; }
        var editInput = {
          name: name,
          frequency: Number(val('edit-frequency').value),
          signalType: val('edit-signal').value,
          amplitudeMode: val('edit-gainmode').value,
          amplitudeVpp: Number(val('edit-amplitude').value),
          vcaGain: Number(val('edit-gain').value),
          dcOffset: Number(val('edit-offset').value),
          capMode: val('edit-capmode').value,
          forcedCapIndex: val('edit-capmode').value === 'forced' ? Number(val('edit-forcedcap').value) : null,
          vcaModel: val('edit-vcamodel').value
        };
        var newReport = F.calculations.calculateConfiguration(editInput, snapshot);
        var replacement = F.storage.buildRecord(newReport, name);
        replacement.id = record.id;
        replacement.createdAt = record.createdAt;
        replacement.notes = val('edit-notes').value;
        replacement.updatedAt = new Date().toISOString();
        F.storage.replaceRecord(replacement);
        state.records = F.storage.loadRecords();
        renderRecords();
        if (state.snapshotRecord && state.snapshotRecord.id === record.id) state.snapshotRecord = null;
        toast('Record updated.', 'ok');
      } }
    ]);
  }

  /* ------------------------------- settings ------------------------------ */

  var SETTINGS_DAC_LOGICALS = [
    { key: 'vca', name: 'VCA amplitude' },
    { key: 'vco', name: 'VCO frequency' },
    { key: 'offset', name: 'DC offset' },
    { key: 'reserved', name: 'Reserved' }
  ];

  var SETTINGS_CAP_UNITS = [
    { unit: 'F', factor: 1 },
    { unit: 'mF', factor: 1e-3 },
    { unit: 'ÂµF', factor: 1e-6 },
    { unit: 'nF', factor: 1e-9 },
    { unit: 'pF', factor: 1e-12 }
  ];

  var SETTINGS_SIGNAL_TYPES = ['sine', 'triangle', 'square'];

  var SETTINGS_DAC_FIELDS = [
    { field: 'vref', label: 'Vref (V)', step: 'any' },
    { field: 'gain', label: 'Output gain (Ã—)', step: 'any' },
    { field: 'resolution', label: 'Resolution (bit)', step: '1' },
    { field: 'vmin', label: 'Min voltage (V)', step: 'any' },
    { field: 'vmax', label: 'Max voltage (V)', step: 'any' },
    { field: 'calGain', label: 'Cal gain (Ã—)', step: 'any' },
    { field: 'calOffset', label: 'Cal offset (V)', step: 'any' }
  ];

  var settingsAllocation = {};

  function settingId(path) {
    return 'set-' + String(path).replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '');
  }

  function settingNumber(value) {
    if (!isNum(value)) return value === null || value === undefined ? '' : String(value);
    if (value === 0) return '0';
    return String(Number(value.toPrecision(12)));
  }

  function capUnitInfo(value) {
    var v = Number(value);
    if (!isFinite(v) || v <= 0) return { unit: 'nF', factor: 1e-9, value: isFinite(v) ? v / 1e-9 : '' };
    for (var i = 0; i < SETTINGS_CAP_UNITS.length; i++) {
      var scaled = v / SETTINGS_CAP_UNITS[i].factor;
      if (scaled >= 1 || i === SETTINGS_CAP_UNITS.length - 1) {
        return { unit: SETTINGS_CAP_UNITS[i].unit, factor: SETTINGS_CAP_UNITS[i].factor, value: scaled };
      }
    }
    return { unit: 'nF', factor: 1e-9, value: v / 1e-9 };
  }

  function capUnitFactor(unit) {
    for (var i = 0; i < SETTINGS_CAP_UNITS.length; i++) {
      if (SETTINGS_CAP_UNITS[i].unit === unit) return SETTINGS_CAP_UNITS[i].factor;
    }
    return 1;
  }

  function settingsSection(letter, title, body) {
    return '<section class="settings-section span-2">' +
      '<div class="settings-section-head"><span class="section-letter">' + esc(letter) + '</span>' +
        '<h2>' + esc(title) + '</h2></div>' +
      '<div class="settings-section-body">' + body + '</div></section>';
  }

  function settingsField(label, path, value, unit, extra) {
    return '<div class="settings-field"><label for="' + settingId(path) + '">' + esc(label) +
      (unit ? ' (' + esc(unit) + ')' : '') + '</label>' +
      '<input id="' + settingId(path) + '" type="number" step="any" data-path="' + esc(path) + '" value="' +
        esc(settingNumber(value)) + '"' + (extra ? ' ' + extra : '') + '></div>';
  }

  function settingsScaledField(label, path, value, scale, unit) {
    return settingsField(label, path, isNum(value) ? value / scale : value, unit, 'data-scale="' + scale + '"');
  }

  function settingsTextField(label, path, value) {
    return '<div class="settings-field"><label for="' + settingId(path) + '">' + esc(label) + '</label>' +
      '<input id="' + settingId(path) + '" type="text" data-path="' + esc(path) + '" value="' +
        esc(value === null || value === undefined ? '' : value) + '"></div>';
  }

  function settingsSelect(label, path, value, options) {
    var opts = options.map(function (opt) {
      var optionValue = opt.value === undefined ? opt[0] : opt.value;
      var optionLabel = opt.label === undefined ? opt[1] : opt.label;
      return '<option value="' + esc(optionValue) + '"' +
        (String(optionValue) === String(value) ? ' selected' : '') + '>' + esc(optionLabel) + '</option>';
    }).join('');
    return '<div class="settings-field"><label for="' + settingId(path) + '">' + esc(label) + '</label>' +
      '<select id="' + settingId(path) + '" data-path="' + esc(path) + '">' + opts + '</select></div>';
  }

  function settingsBool(label, path, value) {
    return '<div class="settings-field"><label for="' + settingId(path) + '">' + esc(label) + '</label>' +
      '<select id="' + settingId(path) + '" data-path="' + esc(path) + '" data-type="bool">' +
        '<option value="false"' + (value ? '' : ' selected') + '>No</option>' +
        '<option value="true"' + (value ? ' selected' : '') + '>Yes</option>' +
      '</select></div>';
  }

  function settingsDacInput(key, field, value, step) {
    return '<input type="number" step="' + esc(step || 'any') + '" data-dac="' + esc(key) +
      '" data-field="' + esc(field) + '" value="' + esc(settingNumber(value)) + '">';
  }

  function settingsDacText(key, field, value) {
    return '<input type="text" data-dac="' + esc(key) + '" data-field="' + esc(field) +
      '" value="' + esc(value === null || value === undefined ? '' : value) + '">';
  }

  function capRowHtml(cap) {
    var info = capUnitInfo(cap.value);
    var unitOptions = SETTINGS_CAP_UNITS.map(function (u) {
      return '<option value="' + esc(u.unit) + '"' + (u.unit === info.unit ? ' selected' : '') + '>' +
        esc(u.unit) + '</option>';
    }).join('');
    return '<tr data-cap-row>' +
      '<td><input type="number" step="1" min="0" class="idx-input" data-cap-field="index" value="' +
        esc(cap.index === undefined || cap.index === null ? '' : cap.index) + '"></td>' +
      '<td><input type="text" data-cap-field="label" value="' + esc(cap.label || '') + '"></td>' +
      '<td><input type="number" step="any" min="0" class="cap-input" data-cap-field="value" value="' +
        esc(settingNumber(info.value)) + '"></td>' +
      '<td><select class="unit-select" data-cap-field="unit">' + unitOptions + '</select></td>' +
      '<td><button type="button" class="btn btn-danger-ghost btn-tiny" data-settings-action="remove-cap">Remove</button></td>' +
    '</tr>';
  }

  function allocationCsText(deviceId) {
    var pin = devicePinFromDom(deviceId);
    return pin === null ? 'â€”' : 'CS pin ' + pin;
  }

  function allocationCsTextFromConfig(config, deviceId) {
    var device = F.config.getDevice(config, deviceId);
    return device && device.csPin !== null && device.csPin !== undefined
      ? 'CS pin ' + device.csPin
      : 'â€”';
  }

  function readDevicePins() {
    var pins = {};
    $$('[data-device]', el.settingsForm).forEach(function (input) {
      var id = Number(input.getAttribute('data-device'));
      var raw = String(input.value).trim();
      pins[id] = raw === '' ? NaN : Number(raw);
    });
    return pins;
  }

  function devicePinFromDom(deviceId) {
    var pins = readDevicePins();
    var pin = pins[Number(deviceId)];
    return isNum(pin) ? pin : null;
  }

  function updateAllocationCsCells() {
    $$('[data-alloc-row]', el.settingsForm).forEach(function (row) {
      var key = row.getAttribute('data-alloc-row');
      var deviceSelect = row.querySelector('[data-dac="' + key + '"][data-field="device"]');
      var cell = row.querySelector('[data-cs-for="' + key + '"]');
      if (cell) cell.textContent = deviceSelect ? allocationCsText(deviceSelect.value) : 'â€”';
    });
  }

  function readAllocationFromDom() {
    var allocation = {};
    SETTINGS_DAC_LOGICALS.forEach(function (item) {
      var deviceSelect = el.settingsForm.querySelector('[data-dac="' + item.key + '"][data-field="device"]');
      var channelSelect = el.settingsForm.querySelector('[data-dac="' + item.key + '"][data-field="channel"]');
      allocation[item.key] = deviceSelect && channelSelect
        ? { device: Number(deviceSelect.value), channel: channelSelect.value }
        : null;
    });
    return allocation;
  }

  function writeAllocationToDom(key, assignment) {
    if (!assignment) return;
    var deviceSelect = el.settingsForm.querySelector('[data-dac="' + key + '"][data-field="device"]');
    var channelSelect = el.settingsForm.querySelector('[data-dac="' + key + '"][data-field="channel"]');
    if (deviceSelect) deviceSelect.value = String(assignment.device);
    if (channelSelect) channelSelect.value = assignment.channel;
  }

  function sameAllocation(a, b) {
    return !!a && !!b && Number(a.device) === Number(b.device) && a.channel === b.channel;
  }

  function onAllocationChange(event) {
    var select = event.target;
    var logical = select.getAttribute('data-dac');
    var field = select.getAttribute('data-field');
    if ((field !== 'device' && field !== 'channel') || !logical) return;

    var previous = settingsAllocation[logical] || null;
    var current = readAllocationFromDom();
    var occupant = null;
    Object.keys(current).forEach(function (key) {
      if (key !== logical && sameAllocation(current[key], current[logical])) occupant = key;
    });

    if (occupant && previous) writeAllocationToDom(occupant, previous);
    settingsAllocation = readAllocationFromDom();
    updateAllocationCsCells();
  }

  function onSettingsAction(event) {
    var btn = event.target.closest('[data-settings-action]');
    if (!btn) return;
    var action = btn.getAttribute('data-settings-action');
    if (action === 'add-cap') {
      var rows = $$('[data-cap-row]', el.settingsForm);
      var nextIndex = 0;
      rows.forEach(function (row) {
        var input = row.querySelector('[data-cap-field="index"]');
        var n = Number(input ? input.value : NaN);
        if (isFinite(n) && n >= nextIndex) nextIndex = Math.floor(n) + 1;
      });
      var body = el.settingsForm.querySelector('#settings-cap-body');
      if (body) {
        body.insertAdjacentHTML('beforeend', capRowHtml({ index: nextIndex, label: '1 nF', value: 1e-9 }));
      }
    } else if (action === 'remove-cap') {
      var row = btn.closest('[data-cap-row]');
      var allRows = $$('[data-cap-row]', el.settingsForm);
      if (allRows.length <= 1) {
        toast('At least one integrator capacitor is required.', 'bad');
        return;
      }
      if (row) row.parentNode.removeChild(row);
    }
  }

  function renderSettings(config) {
    if (el.settingsStatus) {
      el.settingsStatus.classList.add('is-hidden');
      el.settingsStatus.textContent = '';
      el.settingsStatus.className = 'settings-status is-hidden';
    }
    var cfg = F.config.deepClone(config || F.config.defaults());
    var g = cfg.general;
    var vco = cfg.vco;
    var vca = cfg.vca;
    var off = cfg.offset;
    var html = '';

    /* A. General */
    html += settingsSection('A', 'General, solver and output limits',
      '<div class="settings-field-grid cols-3">' +
        settingsField('Minimum frequency', 'general.frequencyMinHz', g.frequencyMinHz, 'Hz') +
        settingsField('Maximum frequency', 'general.frequencyMaxHz', g.frequencyMaxHz, 'Hz') +
        settingsSelect('Default capacitor mode', 'general.defaultCapMode', g.defaultCapMode, [
          { value: 'auto', label: 'Automatic' }, { value: 'forced', label: 'Forced' }
        ]) +
        settingsField('Default amplitude', 'general.defaultAmplitudeVpp', g.defaultAmplitudeVpp, 'Vpp') +
        settingsField('Default DC offset', 'general.defaultOffsetV', g.defaultOffsetV, 'V') +
        settingsField('Internal generator amplitude', 'general.internalAmplitudeVpp', g.internalAmplitudeVpp, 'Vpp') +
        settingsField('Output minimum', 'general.outputMinV', g.outputMinV, 'V') +
        settingsField('Output maximum', 'general.outputMaxV', g.outputMaxV, 'V') +
        settingsField('Display precision', 'general.precision', g.precision, 'digits') +
        settingsField('Solver relative tolerance', 'general.solverRelTolerance', g.solverRelTolerance, '') +
        settingsField('Solver max iterations', 'general.solverMaxIterations', g.solverMaxIterations, '') +
      '</div>' +
      '<p class="settings-note">Frequency limits gate the target and the achieved oscillation frequency. ' +
        'The internal amplitude is the signal-generator level that the VCA attenuates or amplifies. ' +
        'Output limits are used for the combined amplitude + DC-offset clipping check.</p>');

    /* B. VCO */
    html += settingsSection('B', 'VCO network and control calibration',
      '<div class="settings-grid cols-4">' +
        settingsField('R5', 'vco.r5', vco.r5, 'Î©') +
        settingsField('R6', 'vco.r6', vco.r6, 'Î©') +
        settingsField('R7', 'vco.r7', vco.r7, 'Î©') +
        settingsField('R8', 'vco.r8', vco.r8, 'Î©') +
        settingsField('R9', 'vco.r9', vco.r9, 'Î©') +
        settingsField('R10', 'vco.r10', vco.r10, 'Î©') +
        settingsField('C2 (op-amp feedback)', 'vco.c2', vco.c2 * 1e9, 'nF') +
        settingsField('Vsat', 'vco.vsat', vco.vsat, 'V') +
        settingsField('VCC (op-amp supply)', 'vco.vcc', vco.vcc, 'V') +
        settingsField('VEE (op-amp supply)', 'vco.vee', vco.vee, 'V') +
      '</div>' +
      '<div class="subheading">VCO DAC control mapping (DAC voltage â†’ Vc)</div>' +
      '<div class="settings-grid cols-4">' +
        settingsField('Mapping gain', 'vco.control.gain', vco.control.gain, 'V/V') +
        settingsField('Mapping offset', 'vco.control.offset', vco.control.offset, 'V') +
        settingsField('Mapping span', 'vco.control.span', vco.control.span, 'V') +
        settingsField('Vc min clamp', 'vco.control.min', vco.control.min, 'V') +
        settingsField('Vc max clamp', 'vco.control.max', vco.control.max, 'V') +
        settingsBool('Invert DAC before mapping', 'vco.control.invert', !!vco.control.invert) +
      '</div>' +
      '<div class="subheading">MOSFET drain voltage Vd (piecewise empirical equation)</div>' +
      '<div class="settings-grid cols-4">' +
        settingsSelect('Vd mode', 'vco.vd.mode', (vco.vd||{}).mode || 'piecewise', [
          { value: 'piecewise', label: 'Piecewise empirical' },
          { value: 'power_law', label: 'Power law (legacy)' }
        ]) +
      '</div>' +
      '<div class="settings-grid cols-4" id="vd-piecewise-fields" style="display: ' + (((vco.vd||{}).mode || 'piecewise') === 'piecewise' ? 'grid' : 'none') + ';">' +
        '<div class="settings-field" style="grid-column: 1 / -1;"><strong>Range 1: 1000â€“10000 Hz</strong> (x = log10(f/1000), y = c3Â·xÂ³ + c2Â·xÂ² + c1Â·x + c0, Vd = 10Ê¸)</div>' +
        settingsField('fMin (Hz)', 'vco.vd.ranges[0].fMinHz', (vco.vd||{}).ranges?.[0]?.fMinHz || 1000, 'Hz') +
        settingsField('fMax (Hz)', 'vco.vd.ranges[0].fMaxHz', (vco.vd||{}).ranges?.[0]?.fMaxHz || 10000, 'Hz') +
        settingsField('Reference (Hz)', 'vco.vd.ranges[0].referenceHz', (vco.vd||{}).ranges?.[0]?.referenceHz || 1000, 'Hz') +
        settingsField('c3', 'vco.vd.ranges[0].coeffs.c3', (vco.vd||{}).ranges?.[0]?.coeffs?.c3 || -0.000691230072893845, '') +
        settingsField('c2', 'vco.vd.ranges[0].coeffs.c2', (vco.vd||{}).ranges?.[0]?.coeffs?.c2 || -0.0235965062209673, '') +
        settingsField('c1', 'vco.vd.ranges[0].coeffs.c1', (vco.vd||{}).ranges?.[0]?.coeffs?.c1 || 0.90197314351171, '') +
        settingsField('c0', 'vco.vd.ranges[0].coeffs.c0', (vco.vd||{}).ranges?.[0]?.coeffs?.c0 || -1.95860731484178, '') +
        '<div class="settings-field" style="grid-column: 1 / -1;"><strong>Range 2: 10000â€“100000 Hz</strong> (t = log10(f/10000), y = c3Â·tÂ³ + c2Â·tÂ² + c1Â·t + c0, Vd = 10Ê¸)</div>' +
        settingsField('fMin (Hz)', 'vco.vd.ranges[1].fMinHz', (vco.vd||{}).ranges?.[1]?.fMinHz || 10000, 'Hz') +
        settingsField('fMax (Hz)', 'vco.vd.ranges[1].fMaxHz', (vco.vd||{}).ranges?.[1]?.fMaxHz || 100000, 'Hz') +
        settingsField('Reference (Hz)', 'vco.vd.ranges[1].referenceHz', (vco.vd||{}).ranges?.[1]?.referenceHz || 10000, 'Hz') +
        settingsField('c3', 'vco.vd.ranges[1].coeffs.c3', (vco.vd||{}).ranges?.[1]?.coeffs?.c3 || -0.000691230072893845, '') +
        settingsField('c2', 'vco.vd.ranges[1].coeffs.c2', (vco.vd||{}).ranges?.[1]?.coeffs?.c2 || -0.0229052761480736, '') +
        settingsField('c1', 'vco.vd.ranges[1].coeffs.c1', (vco.vd||{}).ranges?.[1]?.coeffs?.c1 || 0.852706440851094, '') +
        settingsField('c0', 'vco.vd.ranges[1].coeffs.c0', (vco.vd||{}).ranges?.[1]?.coeffs?.c0 || -1.08092190762393, '') +
      '</div>' +
      '<div class="settings-grid cols-4" id="vd-power-law-fields" style="display: ' + (((vco.vd||{}).mode || 'piecewise') === 'power_law' ? 'grid' : 'none') + ';">' +
        settingsField('Coefficient', 'vco.vd.coefficient', (vco.vd||{}).coefficient || 3.0853e-5, '') +
        settingsField('Exponent', 'vco.vd.exponent', (vco.vd||{}).exponent || 0.8534, '') +
      '</div>' +
      '<div class="subheading">2N7002 MOSFET model (numerical operating point)</div>' +
      '<div class="settings-grid cols-4">' +
        settingsField('VTO (threshold)', 'vco.mosfet.vto', (vco.mosfet||{}).vto, 'V') +
        settingsField('KP (transconductance)', 'vco.mosfet.kp', (vco.mosfet||{}).kp, 'A/VÂ²') +
        settingsField('Lambda', 'vco.mosfet.lambda', (vco.mosfet||{}).lambda, '1/V') +
        settingsField('VGS offset', 'vco.mosfet.vgsOffset', (vco.mosfet||{}).vgsOffset, 'V') +
        settingsField('VGS gain (from Vc)', 'vco.mosfet.vgsGain', (vco.mosfet||{}).vgsGain, 'V/V') +
      '</div>' +
      '<p class="settings-note">Vc is the variable VCO control voltage (from the VCO DAC) and is calculated by the solver from the requested frequency. ' +
      'VCC/VEE are op-amp power supplies only. V+ = Vc*R8/(R6+R8), Iref = (Vc-V+)/R7, Vth = Vsat*R10/(R9+R10). ' +
      'Vd is calculated from the piecewise empirical equation using the requested frequency. ' +
      'C is the selected integrator capacitor (not C2).</p>');

    /* C. VCA */
    var modelOptions = [
      { value: 'experimental', label: 'Experimental (measured)' },
      { value: 'theoretical', label: 'Theoretical JFET' }
    ];
    html += settingsSection('C', 'VCA model and control calibration',
      '<div class="subheading">Model and network</div>' +
      '<div class="settings-field-grid cols-4">' +
        settingsSelect('Active model', 'vca.model', vca.model, modelOptions) +
        settingsTextField('JFET type', 'vca.jfetType', vca.jfetType) +
        settingsField('R3', 'vca.r3', vca.r3, 'Î©') +
        settingsField('R5', 'vca.r5', vca.r5, 'Î©') +
        settingsField('R6', 'vca.r6', vca.r6, 'Î©') +
        settingsScaledField('IDSS1', 'vca.idss1', vca.idss1, 1e-3, 'mA') +
        settingsField('VP1', 'vca.vp1', vca.vp1, 'V') +
        settingsScaledField('IDSS2', 'vca.idss2', vca.idss2, 1e-3, 'mA') +
        settingsField('VP2', 'vca.vp2', vca.vp2, 'V') +
      '</div>' +
      '<div class="subheading">Experimental calibration</div>' +
      '<p class="settings-note mono">Av = a + bÂ·Vc + cÂ·VcÂ² for Vc &lt; Vc,limit; Av = Av,max above the limit.</p>' +
      '<div class="settings-field-grid cols-4">' +
        settingsField('Coefficient a', 'vca.a', vca.a, 'V/V') +
        settingsField('Coefficient b', 'vca.b', vca.b, '1/V') +
        settingsField('Coefficient c', 'vca.c', vca.c, '1/VÂ²') +
        settingsField('Vc limit', 'vca.vcLimit', vca.vcLimit, 'V') +
        settingsField('Av maximum', 'vca.avMax', vca.avMax, 'V/V') +
      '</div>' +
      '<div class="subheading">DAC voltage â†’ VCA control voltage</div>' +
      '<p class="settings-note mono">Vc = offset + gain Â· (invert ? span âˆ’ Vdac : Vdac)</p>' +
      '<div class="settings-field-grid cols-3">' +
        settingsField('Control gain', 'vca.control.gain', vca.control.gain, 'V/V') +
        settingsField('Control offset', 'vca.control.offset', vca.control.offset, 'V') +
        settingsField('Inversion span', 'vca.control.span', vca.control.span, 'V') +
        settingsField('Control minimum', 'vca.control.min', vca.control.min, 'V') +
        settingsField('Control maximum', 'vca.control.max', vca.control.max, 'V') +
        settingsBool('Invert DAC mapping', 'vca.control.invert', vca.control.invert) +
      '</div>' +
      '<p class="settings-note">The experimental model is the primary calibrated model. ' +
        'The theoretical 2N5460 model uses IDSS and VP and is available for comparison.</p>');

    /* D. DACs */
    var deviceRows = cfg.devices.map(function (device) {
      return '<tr>' +
        '<td class="mono">MCP4922 #' + esc(device.id) + '</td>' +
        '<td><input type="number" step="1" min="0" data-device="' + esc(device.id) + '" value="' +
          esc(device.csPin === null || device.csPin === undefined ? '' : device.csPin) + '"></td>' +
        '<td class="mono muted">Channels A, B</td>' +
      '</tr>';
    }).join('');

    var deviceOptions = cfg.devices.map(function (device) {
      return { value: device.id, label: 'MCP4922 #' + device.id };
    });

    var allocationRows = SETTINGS_DAC_LOGICALS.map(function (item) {
      var dac = cfg.dacs[item.key];
      return '<tr data-alloc-row="' + esc(item.key) + '">' +
        '<td class="alloc-fn"><strong>' + esc(item.name) + '</strong>' +
          '<small class="mono muted">' + esc(item.key) + '</small></td>' +
        '<td>' + settingsDacText(item.key, 'label', dac.label) + '</td>' +
        '<td><select data-dac="' + esc(item.key) + '" data-field="device" data-alloc-select>' +
          deviceOptions.map(function (opt) {
            return '<option value="' + esc(opt.value) + '"' +
              (Number(opt.value) === Number(dac.device) ? ' selected' : '') + '>' + esc(opt.label) + '</option>';
          }).join('') + '</select></td>' +
        '<td><select data-dac="' + esc(item.key) + '" data-field="channel" data-alloc-select>' +
          '<option value="A"' + (dac.channel === 'A' ? ' selected' : '') + '>A</option>' +
          '<option value="B"' + (dac.channel === 'B' ? ' selected' : '') + '>B</option>' +
        '</select></td>' +
        '<td class="mono" data-cs-for="' + esc(item.key) + '">' + esc(allocationCsTextFromConfig(cfg, dac.device)) + '</td>' +
      '</tr>';
    }).join('');

    var dacParamRows = SETTINGS_DAC_FIELDS.map(function (def) {
      return '<tr><th>' + esc(def.label) + '</th>' +
        SETTINGS_DAC_LOGICALS.map(function (item) {
          return '<td>' + settingsDacInput(item.key, def.field, cfg.dacs[item.key][def.field], def.step) + '</td>';
        }).join('') + '</tr>';
    }).join('');

    html += settingsSection('D', 'MCP4922 DACs, chip selects and channel allocation',
      '<div class="subheading">Chip-select pins</div>' +
      '<div class="table-scroll"><table class="settings-table"><thead><tr>' +
        '<th>Device</th><th>CS pin</th><th>Channels</th></tr></thead><tbody>' + deviceRows + '</tbody></table></div>' +
      '<div class="subheading">Physical channel allocation</div>' +
      '<p class="settings-note">Each logical DAC function must occupy a unique physical MCP4922 device/channel. ' +
        'Changing an allocation swaps the other function automatically.</p>' +
      '<div class="table-scroll"><table class="settings-table allocation-table"><thead><tr>' +
        '<th>Logical function</th><th>Label</th><th>Device</th><th>Channel</th><th>Effective CS</th>' +
      '</tr></thead><tbody>' + allocationRows + '</tbody></table></div>' +
      '<div class="subheading">Electrical and calibration parameters</div>' +
      '<div class="table-scroll"><table class="settings-table"><thead><tr>' +
        '<th>Parameter</th>' +
        SETTINGS_DAC_LOGICALS.map(function (item) { return '<th>' + esc(item.name) + '</th>'; }).join('') +
      '</tr></thead><tbody>' + dacParamRows + '</tbody></table></div>' +
      '<p class="settings-note">D = round(((Vdac âˆ’ calOffset)/calGain) Â· 2^N / (Vref Â· gain)). ' +
        'The output limits below clamp only legal hardware codes; unreachable requests are reported as saturated.</p>');

    /* E. Capacitor MUX */
    var capRows = cfg.capacitors.map(capRowHtml).join('');
    html += settingsSection('E', 'Capacitor MUX',
      '<div class="settings-field-grid cols-3">' +
        settingsField('MUX address bits', 'capMux.bits', cfg.capMux.bits, 'bits') +
      '</div>' +
      '<div class="subheading">Integrator capacitor bank</div>' +
      '<div class="table-scroll"><table class="settings-table"><thead><tr>' +
        '<th>MUX index</th><th>Label</th><th>Capacitance</th><th>Unit</th><th></th>' +
      '</tr></thead><tbody id="settings-cap-body">' + capRows + '</tbody></table></div>' +
      '<div class="form-actions"><button type="button" class="btn btn-ghost btn-tiny" data-settings-action="add-cap">Add capacitor</button></div>' +
      '<p class="settings-note">MUX indices must be unique and fit inside the configured address width. ' +
        'The calculator recomputes each capacitorâ€™s achievable frequency range from the VCO control window.</p>');

    /* F. Signal MUX and offset */
    var signalRows = SETTINGS_SIGNAL_TYPES.map(function (type) {
      var mapping = cfg.signalMux.mapping[type] || { index: '', code: '' };
      return '<tr>' +
        '<td><strong>' + esc(type.charAt(0).toUpperCase() + type.slice(1)) + '</strong></td>' +
        '<td><input type="number" step="1" min="0" data-signal="' + esc(type) + '" data-field="index" value="' +
          esc(mapping.index) + '"></td>' +
        '<td><input type="text" class="code-input" data-signal="' + esc(type) + '" data-field="code" value="' +
          esc(mapping.code) + '"></td>' +
      '</tr>';
    }).join('');

    html += settingsSection('F', 'Signal MUX and DC-offset mapping',
      '<div class="subheading">Signal-type MUX</div>' +
      '<div class="settings-field-grid cols-3">' +
        settingsField('MUX address bits', 'signalMux.bits', cfg.signalMux.bits, 'bits') +
        settingsBool('Placeholder encoding', 'signalMux.placeholder', cfg.signalMux.placeholder) +
      '</div>' +
      '<div class="table-scroll"><table class="settings-table"><thead><tr>' +
        '<th>Waveform</th><th>MUX index</th><th>Binary code</th>' +
      '</tr></thead><tbody>' + signalRows + '</tbody></table></div>' +
      '<p class="settings-note">Signal-MUX codes are editable placeholders until the real hardware encoding is supplied. ' +
        'The engine reports that assumption in every calculation.</p>' +
      '<div class="subheading">DC-offset DAC and output mapping</div>' +
      '<p class="settings-note mono">Vout = analogOffset + calibration + analogGain Â· (invert ? DACmin+DACmaxâˆ’Vdac : Vdac)</p>' +
      '<div class="settings-field-grid cols-4">' +
        settingsField('DAC mapping minimum', 'offset.dacMin', off.dacMin, 'V') +
        settingsField('DAC mapping maximum', 'offset.dacMax', off.dacMax, 'V') +
        settingsField('Output offset minimum', 'offset.outMin', off.outMin, 'V') +
        settingsField('Output offset maximum', 'offset.outMax', off.outMax, 'V') +
        settingsField('Analog gain', 'offset.analogGain', off.analogGain, 'V/V') +
        settingsField('Analog offset', 'offset.analogOffset', off.analogOffset, 'V') +
        settingsField('Output calibration', 'offset.calibration', off.calibration, 'V') +
        settingsBool('Invert mapping', 'offset.invert', off.invert) +
      '</div>');

    el.settingsForm.innerHTML = html;

    /* Delegated handlers survive dynamically added capacitor rows. */
    el.settingsForm.onclick = onSettingsAction;
    el.settingsForm.onchange = function (event) {
      if (event.target && event.target.hasAttribute('data-alloc-select')) onAllocationChange(event);
      // Toggle Vd mode fields visibility
      if (event.target && event.target.getAttribute('data-path') === 'vco.vd.mode') {
        var mode = event.target.value;
        var piecewiseFields = val('vd-piecewise-fields');
        var powerLawFields = val('vd-power-law-fields');
        if (piecewiseFields) piecewiseFields.style.display = mode === 'piecewise' ? 'grid' : 'none';
        if (powerLawFields) powerLawFields.style.display = mode === 'power_law' ? 'grid' : 'none';
      }
    };
    el.settingsForm.oninput = function (event) {
      if (event.target && event.target.hasAttribute('data-device')) updateAllocationCsCells();
    };

    settingsAllocation = readAllocationFromDom();
    updateAllocationCsCells();
  }

  function readPathValue(path) {
    var input = el.settingsForm.querySelector('[data-path="' + path + '"]');
    if (!input) return undefined;
    if (input.getAttribute('data-type') === 'bool') return input.value === 'true';
    if (input.type === 'number') {
      var raw = String(input.value).trim();
      if (raw === '') return NaN;
      var scale = Number(input.getAttribute('data-scale') || 1);
      var n = Number(raw);
      return isFinite(n) ? n * scale : NaN;
    }
    return input.value;
  }

  function numberFromNode(node) {
    if (!node) return NaN;
    var raw = String(node.value).trim();
    if (raw === '') return NaN;
    var n = Number(raw);
    return isFinite(n) ? n : NaN;
  }

  function readSettingsDraft() {
    var base = F.config.deepClone(state.config);
    var g = base.general;

    g.frequencyMinHz = readPathValue('general.frequencyMinHz');
    g.frequencyMaxHz = readPathValue('general.frequencyMaxHz');
    g.defaultCapMode = readPathValue('general.defaultCapMode');
    g.defaultAmplitudeVpp = readPathValue('general.defaultAmplitudeVpp');
    g.defaultOffsetV = readPathValue('general.defaultOffsetV');
    g.internalAmplitudeVpp = readPathValue('general.internalAmplitudeVpp');
    g.outputMinV = readPathValue('general.outputMinV');
    g.outputMaxV = readPathValue('general.outputMaxV');
    g.precision = readPathValue('general.precision');
    g.solverRelTolerance = readPathValue('general.solverRelTolerance');
    g.solverMaxIterations = readPathValue('general.solverMaxIterations');

    base.vco.r5 = readPathValue('vco.r5');
    base.vco.r6 = readPathValue('vco.r6');
    base.vco.r7 = readPathValue('vco.r7');
    base.vco.r8 = readPathValue('vco.r8');
    base.vco.r9 = readPathValue('vco.r9');
    base.vco.r10 = readPathValue('vco.r10');
    base.vco.c2 = readPathValue('vco.c2');
    if (!base.vco.mosfet || typeof base.vco.mosfet !== 'object') base.vco.mosfet = { type:'2N7002', vto:2.1, kp:0.123, lambda:0.02, vgsOffset:0, vgsGain:1 };
    base.vco.mosfet.vto = readPathValue('vco.mosfet.vto');
    base.vco.mosfet.kp = readPathValue('vco.mosfet.kp');
    base.vco.mosfet.lambda = readPathValue('vco.mosfet.lambda');
    base.vco.mosfet.vgsOffset = readPathValue('vco.mosfet.vgsOffset');
    base.vco.mosfet.vgsGain = readPathValue('vco.mosfet.vgsGain');
    base.vco.vsat = readPathValue('vco.vsat');
    base.vco.vcc = readPathValue('vco.vcc');
    base.vco.vee = readPathValue('vco.vee');
    base.vco.control.gain = readPathValue('vco.control.gain');
    base.vco.control.offset = readPathValue('vco.control.offset');
    base.vco.control.span = readPathValue('vco.control.span');
    base.vco.control.min = readPathValue('vco.control.min');
    base.vco.control.max = readPathValue('vco.control.max');
    base.vco.control.invert = readPathValue('vco.control.invert');
    // vco.vd is a scalar parameter (MOSFET voltage drop)

    base.vca.model = readPathValue('vca.model');
    base.vca.jfetType = String(readPathValue('vca.jfetType') || '').trim();
    base.vca.r3 = readPathValue('vca.r3');
    base.vca.r5 = readPathValue('vca.r5');
    base.vca.r6 = readPathValue('vca.r6');
    base.vca.idss1 = readPathValue('vca.idss1');
    base.vca.vp1 = readPathValue('vca.vp1');
    base.vca.idss2 = readPathValue('vca.idss2');
    base.vca.vp2 = readPathValue('vca.vp2');
    base.vca.a = readPathValue('vca.a');
    base.vca.b = readPathValue('vca.b');
    base.vca.c = readPathValue('vca.c');
    base.vca.vcLimit = readPathValue('vca.vcLimit');
    base.vca.avMax = readPathValue('vca.avMax');
    base.vca.control.gain = readPathValue('vca.control.gain');
    base.vca.control.offset = readPathValue('vca.control.offset');
    base.vca.control.span = readPathValue('vca.control.span');
    base.vca.control.min = readPathValue('vca.control.min');
    base.vca.control.max = readPathValue('vca.control.max');
    base.vca.control.invert = readPathValue('vca.control.invert');

    SETTINGS_DAC_LOGICALS.forEach(function (item) {
      var dac = base.dacs[item.key] || {};
      var labelNode = el.settingsForm.querySelector('[data-dac="' + item.key + '"][data-field="label"]');
      var deviceNode = el.settingsForm.querySelector('[data-dac="' + item.key + '"][data-field="device"]');
      var channelNode = el.settingsForm.querySelector('[data-dac="' + item.key + '"][data-field="channel"]');
      dac.label = labelNode ? labelNode.value.trim() : dac.label;
      dac.device = numberFromNode(deviceNode);
      dac.channel = channelNode ? channelNode.value : dac.channel;
      SETTINGS_DAC_FIELDS.forEach(function (def) {
        var node = el.settingsForm.querySelector('[data-dac="' + item.key + '"][data-field="' + def.field + '"]');
        dac[def.field] = numberFromNode(node);
      });
      base.dacs[item.key] = dac;
    });

    base.devices = [];
    var seenDevices = {};
    $$('[data-device]', el.settingsForm).forEach(function (input) {
      var id = Number(input.getAttribute('data-device'));
      if (seenDevices[id]) return;
      seenDevices[id] = true;
      base.devices.push({ id: id, csPin: numberFromNode(input) });
    });
    base.devices.sort(function (a, b) { return a.id - b.id; });

    base.capacitors = $$('[data-cap-row]', el.settingsForm).map(function (row) {
      var indexNode = row.querySelector('[data-cap-field="index"]');
      var labelNode = row.querySelector('[data-cap-field="label"]');
      var valueNode = row.querySelector('[data-cap-field="value"]');
      var unitNode = row.querySelector('[data-cap-field="unit"]');
      var rawValue = numberFromNode(valueNode);
      var factor = capUnitFactor(unitNode ? unitNode.value : 'F');
      return {
        index: numberFromNode(indexNode),
        label: labelNode ? labelNode.value.trim() : '',
        value: isFinite(rawValue) ? rawValue * factor : NaN
      };
    });

    base.capMux.bits = readPathValue('capMux.bits');
    base.signalMux.bits = readPathValue('signalMux.bits');
    base.signalMux.placeholder = readPathValue('signalMux.placeholder');
    base.signalMux.mapping = {};
    SETTINGS_SIGNAL_TYPES.forEach(function (type) {
      var indexNode = el.settingsForm.querySelector('[data-signal="' + type + '"][data-field="index"]');
      var codeNode = el.settingsForm.querySelector('[data-signal="' + type + '"][data-field="code"]');
      base.signalMux.mapping[type] = {
        index: numberFromNode(indexNode),
        code: codeNode ? codeNode.value.trim() : ''
      };
    });

    base.offset.dacMin = readPathValue('offset.dacMin');
    base.offset.dacMax = readPathValue('offset.dacMax');
    base.offset.outMin = readPathValue('offset.outMin');
    base.offset.outMax = readPathValue('offset.outMax');
    base.offset.analogGain = readPathValue('offset.analogGain');
    base.offset.analogOffset = readPathValue('offset.analogOffset');
    base.offset.calibration = readPathValue('offset.calibration');
    base.offset.invert = readPathValue('offset.invert');

    return base;
  }

  function validateSettings(cfg) {
    var errors = [];

    function finite(label, value) {
      if (!isNum(value)) {
        errors.push(label + ' must be a finite number.');
        return false;
      }
      return true;
    }
    function positive(label, value) {
      if (!finite(label, value)) return false;
      if (!(value > 0)) {
        errors.push(label + ' must be greater than zero.');
        return false;
      }
      return true;
    }
    function nonNegative(label, value) {
      if (!finite(label, value)) return false;
      if (value < 0) {
        errors.push(label + ' cannot be negative.');
        return false;
      }
      return true;
    }
    function integer(label, value, min, max) {
      if (!finite(label, value)) return false;
      if (Math.round(value) !== value) {
        errors.push(label + ' must be a whole number.');
        return false;
      }
      if (value < min || value > max) {
        errors.push(label + ' must be between ' + min + ' and ' + max + '.');
        return false;
      }
      return true;
    }
    function increasing(label, low, high) {
      if (!finite(label + ' minimum', low) || !finite(label + ' maximum', high)) return;
      if (!(low < high)) errors.push(label + ' minimum must be less than its maximum.');
    }

    var g = cfg.general;
    positive('Minimum frequency', g.frequencyMinHz);
    positive('Maximum frequency', g.frequencyMaxHz);
    if (isNum(g.frequencyMinHz) && isNum(g.frequencyMaxHz) && g.frequencyMinHz >= g.frequencyMaxHz) {
      errors.push('Minimum frequency must be less than maximum frequency.');
    }
    positive('Default amplitude', g.defaultAmplitudeVpp);
    finite('Default DC offset', g.defaultOffsetV);
    positive('Internal generator amplitude', g.internalAmplitudeVpp);
    increasing('Output limit', g.outputMinV, g.outputMaxV);
    integer('Display precision', g.precision, 0, 10);
    positive('Solver relative tolerance', g.solverRelTolerance);
    if (isNum(g.solverRelTolerance) && g.solverRelTolerance >= 1) {
      errors.push('Solver relative tolerance must be less than 1.');
    }
    integer('Solver maximum iterations', g.solverMaxIterations, 10, 100000);
    if (['auto', 'forced'].indexOf(g.defaultCapMode) === -1) {
      errors.push('Default capacitor mode must be automatic or forced.');
    }

    var vco = cfg.vco;
    positive('VCO R5', vco.r5);
    positive('VCO R6', vco.r6);
    positive('VCO R7', vco.r7);
    positive('VCO R8', vco.r8);
    positive('VCO R9', vco.r9);
    positive('VCO R10', vco.r10);
    positive('VCO C2', vco.c2);
    var vdObj = vco.vd || {};
    if (typeof vdObj === 'object') {
      if (vdObj.mode === 'piecewise' && Array.isArray(vdObj.ranges)) {
        vdObj.ranges.forEach(function (range, i) {
          finite('VCO Vd range ' + (i+1) + ' fMin', range.fMinHz);
          finite('VCO Vd range ' + (i+1) + ' fMax', range.fMaxHz);
          finite('VCO Vd range ' + (i+1) + ' reference', range.referenceHz);
          var c = range.coeffs || {};
          finite('VCO Vd range ' + (i+1) + ' c3', c.c3);
          finite('VCO Vd range ' + (i+1) + ' c2', c.c2);
          finite('VCO Vd range ' + (i+1) + ' c1', c.c1);
          finite('VCO Vd range ' + (i+1) + ' c0', c.c0);
          if (isNum(range.fMinHz) && isNum(range.fMaxHz) && range.fMinHz >= range.fMaxHz) {
            errors.push('VCO Vd range ' + (i+1) + ' fMin must be < fMax.');
          }
        });
      } else if (vdObj.mode === 'inverse_numeric') {
        var solver = vdObj.solver || {};
        finite('VCO Vd solver frequency tolerance', solver.frequencyToleranceHz);
        finite('VCO Vd solver voltage tolerance', solver.voltageToleranceV);
        finite('VCO Vd solver max iterations', solver.maxIterations);
        finite('VCO Vd solver min search V', solver.minSearchV);
        finite('VCO Vd solver max search V', solver.maxSearchV);
        if (isNum(solver.frequencyToleranceHz) && solver.frequencyToleranceHz <= 0) errors.push('VCO Vd solver frequency tolerance must be > 0.');
        if (isNum(solver.voltageToleranceV) && solver.voltageToleranceV <= 0) errors.push('VCO Vd solver voltage tolerance must be > 0.');
        if (isNum(solver.maxIterations) && (solver.maxIterations < 10 || solver.maxIterations > 1000)) errors.push('VCO Vd solver max iterations must be between 10 and 1000.');
        if (isNum(solver.minSearchV) && solver.minSearchV < 0) errors.push('VCO Vd solver min search V must be >= 0.');
        if (isNum(solver.maxSearchV) && solver.maxSearchV > 5) errors.push('VCO Vd solver max search V must be <= 5 V.');
      } else {
        // Legacy power-law mode
        finite('VCO Vd coefficient', vdObj.coefficient);
        finite('VCO Vd exponent', vdObj.exponent);
        if (isNum(vdObj.coefficient) && vdObj.coefficient < 0) errors.push('VCO Vd coefficient must be >= 0.');
      }
    } else {
      finite('VCO MOSFET Vd drop', vco.vd);
    }
    positive('VCO Vsat', vco.vsat);
    finite('VCO VCC', vco.vcc);
    finite('VCO VEE', vco.vee);
    var ref = F.vco.referenceValues(vco);
    if (!ref.valid) {
      ref.errors.forEach(function (message) { errors.push('VCO reference: ' + message); });
    }
    if (!isNum(vco.control.gain) || vco.control.gain === 0) {
      errors.push('VCO control mapping gain must be non-zero.');
    }
    finite('VCO control offset', vco.control.offset);
    finite('VCO control inversion span', vco.control.span);
    increasing('VCO control range', vco.control.min, vco.control.max);
    if (typeof vco.control.invert !== 'boolean') errors.push('VCO control inversion must be yes or no.');

    var vca = cfg.vca;
    if (['experimental', 'theoretical'].indexOf(vca.model) === -1) {
      errors.push('VCA model must be experimental or theoretical.');
    }
    if (!String(vca.jfetType || '').trim()) errors.push('VCA JFET type must not be empty.');
    positive('VCA R3', vca.r3);
    positive('VCA R5', vca.r5);
    positive('VCA R6', vca.r6);
    nonNegative('VCA IDSS1', vca.idss1);
    nonNegative('VCA IDSS2', vca.idss2);
    positive('VCA VP1', vca.vp1);
    positive('VCA VP2', vca.vp2);
    finite('VCA coefficient a', vca.a);
    finite('VCA coefficient b', vca.b);
    finite('VCA coefficient c', vca.c);
    positive('VCA Vc limit', vca.vcLimit);
    nonNegative('VCA maximum gain', vca.avMax);
    if (!isNum(vca.control.gain) || vca.control.gain === 0) {
      errors.push('VCA control mapping gain must be non-zero.');
    }
    finite('VCA control offset', vca.control.offset);
    finite('VCA control inversion span', vca.control.span);
    increasing('VCA control range', vca.control.min, vca.control.max);
    if (typeof vca.control.invert !== 'boolean') errors.push('VCA control inversion must be yes or no.');
    if (vca.model === 'theoretical' && isNum(vca.vp1) && vca.vp1 > 0) {
      var lowGain = F.vca.theoreticalGainValue(0, vca);
      var highGain = F.vca.theoreticalGainValue(vca.vp1, vca);
      if (!isNum(lowGain) || !isNum(highGain)) {
        errors.push('Theoretical VCA model is undefined at its endpoint control voltages.');
      }
    }

    var deviceIds = cfg.devices.map(function (device) { return Number(device.id); });
    var csSeen = {};
    var deviceSeen = {};
    if (!cfg.devices.length) errors.push('At least one MCP4922 device must be configured.');
    cfg.devices.forEach(function (device) {
      var id = Number(device.id);
      if (!isNum(id) || Math.round(id) !== id || id < 1) {
        errors.push('MCP4922 device IDs must be positive whole numbers.');
      } else if (deviceSeen[id]) {
        errors.push('MCP4922 device #' + id + ' is listed more than once.');
      } else {
        deviceSeen[id] = true;
      }
      if (!integer('MCP4922 #' + id + ' CS pin', device.csPin, 0, 255)) return;
      if (Object.prototype.hasOwnProperty.call(csSeen, device.csPin)) {
        errors.push('CS pin ' + device.csPin + ' is assigned to more than one device.');
      } else {
        csSeen[device.csPin] = id;
      }
    });

    var allocationSeen = {};
    SETTINGS_DAC_LOGICALS.forEach(function (item) {
      var dac = cfg.dacs[item.key];
      var prefix = 'DAC ' + item.name + ': ';
      if (!dac) {
        errors.push('DAC ' + item.name + ' is missing from the configuration.');
        return;
      }
      if (!String(dac.label || '').trim()) errors.push(prefix + 'label must not be empty.');
      positive(prefix + 'Vref', dac.vref);
      positive(prefix + 'output gain', dac.gain);
      integer(prefix + 'resolution', dac.resolution, 1, 24);
      increasing(prefix + 'voltage range', dac.vmin, dac.vmax);
      if (!finite(prefix + 'calibration gain', dac.calGain)) {
        /* reported above */
      } else if (dac.calGain === 0) {
        errors.push(prefix + 'calibration gain must be non-zero.');
      }
      finite(prefix + 'calibration offset', dac.calOffset);
      if (['A', 'B'].indexOf(dac.channel) === -1) {
        errors.push(prefix + 'channel must be A or B.');
      }
      if (deviceIds.indexOf(Number(dac.device)) === -1) {
        errors.push(prefix + 'device #' + dac.device + ' is not configured.');
      } else if (['A', 'B'].indexOf(dac.channel) !== -1) {
        var key = dac.device + dac.channel;
        if (allocationSeen[key]) {
          errors.push('Physical channel MCP' + dac.device + dac.channel + ' is allocated to both ' +
            allocationSeen[key] + ' and ' + item.name + '.');
        } else {
          allocationSeen[key] = item.name;
        }
        var range = F.dac.effectiveRange(dac);
        if (!isNum(range.min) || !isNum(range.max) || !(range.min < range.max)) {
          errors.push(prefix + 'effective output range is empty after calibration.');
        }
      }
    });

    var capBits = cfg.capMux.bits;
    var capBitsValid = integer('Capacitor MUX address bits', capBits, 1, 8);
    var capMaxIndex = capBitsValid ? Math.pow(2, capBits) - 1 : 4095;
    if (!cfg.capacitors.length) errors.push('At least one integrator capacitor must be configured.');
    var capIndexSeen = {};
    cfg.capacitors.forEach(function (cap, i) {
      var prefix = 'Capacitor row ' + (i + 1) + ': ';
      integer(prefix + 'MUX index', cap.index, 0, capMaxIndex);
      positive(prefix + 'capacitance', cap.value);
      if (!String(cap.label || '').trim()) errors.push(prefix + 'label must not be empty.');
      if (isNum(cap.index)) {
        if (Object.prototype.hasOwnProperty.call(capIndexSeen, cap.index)) {
          errors.push('Capacitor MUX index ' + cap.index + ' is used more than once.');
        } else {
          capIndexSeen[cap.index] = true;
        }
      }
    });

    var signalBits = cfg.signalMux.bits;
    var signalBitsValid = integer('Signal MUX address bits', signalBits, 1, 8);
    var signalMaxIndex = signalBitsValid ? Math.pow(2, signalBits) - 1 : 4095;
    if (typeof cfg.signalMux.placeholder !== 'boolean') {
      errors.push('Signal MUX placeholder flag must be yes or no.');
    }
    var signalIndexSeen = {};
    var signalCodeSeen = {};
    SETTINGS_SIGNAL_TYPES.forEach(function (type) {
      var mapping = cfg.signalMux.mapping[type];
      var prefix = 'Signal MUX ' + type + ': ';
      if (!mapping) {
        errors.push(prefix + 'mapping is missing.');
        return;
      }
      integer(prefix + 'index', mapping.index, 0, signalMaxIndex);
      var code = String(mapping.code || '').trim();
      if (!/^[01]+$/.test(code)) {
        errors.push(prefix + 'binary code must contain only 0 and 1.');
      } else {
        if (signalBitsValid && code.length > signalBits) {
          errors.push(prefix + 'binary code is longer than the configured address width.');
        }
        var normalized = F.mux.normalizeCode(code, signalBitsValid ? signalBits : code.length);
        if (Object.prototype.hasOwnProperty.call(signalCodeSeen, normalized)) {
          errors.push('Signal MUX binary code ' + normalized + ' is used by both ' +
            signalCodeSeen[normalized] + ' and ' + type + '.');
        } else {
          signalCodeSeen[normalized] = type;
        }
      }
      if (isNum(mapping.index)) {
        if (Object.prototype.hasOwnProperty.call(signalIndexSeen, mapping.index)) {
          errors.push('Signal MUX index ' + mapping.index + ' is used more than once.');
        } else {
          signalIndexSeen[mapping.index] = type;
        }
      }
    });

    var off = cfg.offset;
    increasing('Offset DAC mapping range', off.dacMin, off.dacMax);
    increasing('Offset output range', off.outMin, off.outMax);
    if (!finite('Offset analog gain', off.analogGain)) {
      /* reported above */
    } else if (off.analogGain === 0) {
      errors.push('Offset analog gain must be non-zero.');
    }
    finite('Offset analog offset', off.analogOffset);
    finite('Offset calibration', off.calibration);
    if (typeof off.invert !== 'boolean') errors.push('Offset inversion must be yes or no.');

    var window = F.vco.controlWindow(cfg.dacs.vco, cfg.vco.control);
    if (!window.valid || !isNum(window.vcMin) || !isNum(window.vcMax)) {
      errors.push('VCO control window is invalid; check the VCO DAC range, Vref, gain and control mapping.');
    } else if (!(window.vcMin < window.vcMax)) {
      errors.push('VCO control window has zero span; frequency cannot be tuned.');
    }

    return errors;
  }

  function setSettingsStatus(message, type) {
    if (!el.settingsStatus) return;
    el.settingsStatus.textContent = message;
    el.settingsStatus.className = 'settings-status ' + (type || '');
    el.settingsStatus.classList.remove('is-hidden');
  }

  function refreshAfterSettingsChange() {
    var previousCap = el.forcedCap && el.forcedCap.value !== '' ? Number(el.forcedCap.value) : null;
    fillForcedCapOptions(previousCap);
    updateInternalAmpNote();

    if (state.lastReport && !state.snapshotRecord) {
      var report = F.calculations.calculateConfiguration(gatherInput(), state.config);
      state.lastReport = report;
      renderReport(report);
      return true;
    }
    return false;
  }

  function saveSettingsFromForm() {
    var draft;
    try {
      draft = readSettingsDraft();
    } catch (error) {
      setSettingsStatus('Settings were not saved: ' + error.message, 'bad');
      toast('Could not read settings form.', 'bad');
      return;
    }

    var errors = validateSettings(draft);
    if (errors.length) {
      setSettingsStatus('Settings were not saved â€” ' + errors.length + ' validation issue' +
        (errors.length === 1 ? '' : 's') + ': ' + errors.join(' Â· '), 'bad');
      toast('Settings validation failed: ' + errors[0], 'bad');
      return;
    }

    try {
      state.config = F.storage.saveSettings(draft);
    } catch (error) {
      setSettingsStatus('Settings were not saved: ' + error.message, 'bad');
      toast('Could not save settings: ' + error.message, 'bad');
      return;
    }

    renderSettings(state.config);
    var recalculated = refreshAfterSettingsChange();
    setSettingsStatus('Settings saved. Hardware model updated' +
      (recalculated
        ? ' and the current calculator report was recalculated.'
        : state.snapshotRecord
          ? '. The loaded historical snapshot was left unchanged.'
          : '. Calculate a configuration to apply them.'), 'ok');
    toast('Settings saved.', 'ok');
  }

  function restoreDefaultSettings() {
    var defaults = F.config.defaults();
    renderSettings(defaults);
    setSettingsStatus('Factory defaults loaded into the form. Click â€œSave settingsâ€ to apply them. ' +
      'Saved records are not affected.', 'ok');
    toast('Factory defaults loaded into the form.', 'ok');
  }

  function resetSavedSettings() {
    showModal('Reset saved settings',
      '<p>This clears the saved hardware settings and restores every Settings field to its factory default.</p>' +
      '<p class="hint">Saved records are not deleted. Their embedded hardware snapshots remain intact, so historical reports stay reproducible.</p>',
      [
        { label: 'Cancel', onClick: function () {} },
        { label: 'Reset settings', primary: true, onClick: function () {
          try {
            state.config = F.storage.clearSettings();
          } catch (error) {
            setSettingsStatus('Could not reset settings: ' + error.message, 'bad');
            toast('Could not reset settings.', 'bad');
            return false;
          }
          renderSettings(state.config);
          var recalculated = refreshAfterSettingsChange();
          setSettingsStatus('Saved settings cleared. Factory defaults are active' +
            (recalculated
              ? ' and the current calculator report was recalculated.'
              : state.snapshotRecord
                ? '. The loaded historical snapshot was left unchanged.'
                : '.') +
            ' ' + state.records.length + ' saved record' + (state.records.length === 1 ? '' : 's') + ' preserved.', 'ok');
          toast('Saved settings reset to defaults.', 'ok');
        } }
      ]);
  }

  /* ------------------------------ import/export --------------------------- */

  function exportAllRecords() {
    if (!state.records.length) {
      toast('There are no records to export.', 'bad');
      return;
    }
    var stamp = new Date().toISOString().slice(0, 10);
    downloadFile('fungen-records-' + stamp + '.json', F.storage.serializeAll(state.records));
    toast('Exported ' + state.records.length + ' record' + (state.records.length === 1 ? '' : 's') + '.', 'ok');
  }

  function applyImportedRecords(parsed, mode) {
    var merged;
    try {
      merged = F.storage.mergeRecords(state.records, parsed.records, mode);
      F.storage.saveRecords(merged);
    } catch (error) {
      toast('Import failed: ' + error.message, 'bad');
      return false;
    }
    state.records = F.storage.loadRecords();
    renderRecords();
    var message = 'Imported ' + parsed.records.length + ' record' + (parsed.records.length === 1 ? '' : 's') +
      (mode === 'replace' ? ' (matching IDs replaced)' : ' (duplicate IDs imported as copies)') + '.';
    if (parsed.rejected) message += ' Skipped ' + parsed.rejected + ' invalid record' + (parsed.rejected === 1 ? '' : 's') + '.';
    toast(message, 'ok');
    return true;
  }

  function importRecordsFromText(text) {
    var parsed = F.storage.parseImport(text);
    if (!parsed.ok) {
      toast(parsed.error, 'bad');
      return;
    }

    var existingIds = {};
    state.records.forEach(function (record) { existingIds[record.id] = true; });
    var matches = parsed.records.filter(function (record) { return existingIds[record.id]; }).length;

    var body =
      '<div class="kv-grid cols-3">' +
        kv('Valid records', String(parsed.records.length)) +
        kv('Already present', String(matches)) +
        kv('Skipped invalid', String(parsed.rejected || 0)) +
      '</div>' +
      '<p class="hint">Choose how records whose IDs already exist should be handled. ' +
        'â€œReplace matchingâ€ overwrites those records; â€œImport as copiesâ€ keeps both and assigns new IDs. ' +
        'Records with new IDs are added in either mode.</p>';

    showModal('Import records', body, [
      { label: 'Cancel', onClick: function () {} },
      { label: 'Import as copies', onClick: function () { return applyImportedRecords(parsed, 'copy'); } },
      { label: 'Replace matching', primary: true, onClick: function () { return applyImportedRecords(parsed, 'replace'); } }
    ]);
  }

  function onImportFile(event) {
    var input = event.target;
    var file = input.files && input.files[0];
    input.value = '';
    if (!file) return;

    if (file.size > 8 * 1024 * 1024) {
      toast('The selected file is larger than 8 MB.', 'bad');
      return;
    }

    var reader = new FileReader();
    reader.onload = function () {
      try {
        importRecordsFromText(String(reader.result || ''));
      } catch (error) {
        toast('Could not import records: ' + error.message, 'bad');
      }
    };
    reader.onerror = function () {
      toast('Could not read the selected file.', 'bad');
    };
    reader.readAsText(file);
  }

  /* ------------------------------- sweep --------------------------------- */

  function updateSweepEmptyCapCount() {
    if (el.sweepEmptyCapCount) {
      el.sweepEmptyCapCount.textContent = state.config.capacitors.length;
    }
  }

  function parseFrequencyInput(value) {
    var num = Number(value);
    return isNum(num) ? num : NaN;
  }

  function validateSweepInputs() {
    var start = parseFrequencyInput(el.sweepStartInput.value);
    var stop = parseFrequencyInput(el.sweepStopInput.value);
    var step = parseFrequencyInput(el.sweepStepInput.value);

    if (!isNum(start) || start <= 0) {
      return { valid: false, error: 'Start frequency must be a finite value greater than zero.' };
    }
    if (!isNum(stop) || stop <= 0) {
      return { valid: false, error: 'Stop frequency must be a finite value greater than zero.' };
    }
    if (stop <= start) {
      return { valid: false, error: 'Stop frequency must be greater than start frequency.' };
    }
    if (!isNum(step) || step <= 0) {
      return { valid: false, error: 'Frequency step must be a finite value greater than zero.' };
    }
    if (step > (stop - start)) {
      return { valid: false, error: 'Frequency step must be smaller than the sweep range.' };
    }

    // Prevent excessively large sweeps
    var maxPoints = 5000;
    var estimatedPoints = Math.floor((stop - start) / step) + 1;
    if (estimatedPoints > maxPoints) {
      return { valid: false, error: 'Sweep would generate ' + estimatedPoints + ' points (maximum ' + maxPoints + '). Increase step or reduce range.' };
    }

    return { valid: true, start: start, stop: stop, step: step, estimatedPoints: estimatedPoints };
  }

  function generateSweepFrequencies(start, stop, step) {
    var frequencies = [];
    var current = start;
    var epsilon = 1e-9;
    while (current <= stop + epsilon) {
      frequencies.push(current);
      current = Math.round((current + step) * 1e12) / 1e12;
    }
    // Ensure stop frequency is included if it falls exactly on a step
    if (frequencies.length > 0 && Math.abs(frequencies[frequencies.length - 1] - stop) > step * 0.5) {
      var lastStep = start + Math.floor((stop - start) / step) * step;
      if (Math.abs(lastStep - stop) < epsilon) {
        // stop is exactly on a step boundary but wasn't added due to floating point
        if (Math.abs(frequencies[frequencies.length - 1] - stop) > epsilon) {
          frequencies.push(stop);
        }
      }
    }
    return frequencies;
  }

  function updateSweepTotalPoints() {
    var validation = validateSweepInputs();
    if (validation.valid) {
      el.sweepTotalPoints.textContent = validation.estimatedPoints;
    } else {
      el.sweepTotalPoints.textContent = 'â€”';
    }
  }

  function updateSweepUnitDisplay() {
    // Could update display formatting here if needed
  }

  function setSweepUIState(running, hasResults) {
    el.sweepStartBtn.disabled = running;
    el.sweepStopBtn.disabled = !running;
    el.sweepExportBtn.disabled = !(hasResults && !running);
    el.sweepClearBtn.disabled = !(hasResults || running);
    el.sweepStartInput.disabled = running;
    el.sweepStopInput.disabled = running;
    el.sweepStepInput.disabled = running;
    el.sweepUnitSelect.disabled = running;
    el.sweepConfigSource.disabled = running;
  }

  function updateSweepProgress(current, total, status) {
    var pct = total > 0 ? Math.round((current / total) * 100) : 0;
    el.sweepProgressFill.style.width = pct + '%';
    el.sweepProgressText.textContent = status || 'Processing...';
    el.sweepProgressDetail.textContent = 'Point ' + current + ' of ' + total;
    el.sweepCompletedPoints.textContent = state.sweep.completedPoints;
    el.sweepFailedPoints.textContent = state.sweep.failedPoints;
  }

  function captureSweepConfig() {
    var useSnapshot = el.sweepConfigSource.value === 'snapshot' && state.snapshotRecord;
    var config = useSnapshot ? state.snapshotRecord.hardwareSnapshot : F.config.deepClone(state.config);
    var input = useSnapshot ? F.config.deepClone(state.snapshotRecord.input) : gatherInput();
    return { config: config, input: input, useSnapshot: useSnapshot };
  }

  function runSweepPoint(frequency, config, baseInput, pointIndex) {
    var input = F.config.deepClone(baseInput);
    input.frequency = frequency;
    input.name = baseInput.name + ' (sweep point ' + pointIndex + ')';
    var report = F.calculations.calculateConfiguration(input, config);
    return report;
  }

  function extractSweepPointData(report, frequency, pointIndex) {
    var vco = report.vco || {};
    var vca = report.vca || {};
    var cap = report.capacitor || {};
    var sel = cap.selected || {};
    var derived = vco.actualDerived || vco.derived || {};
    var dac = vco.dac || {};
    var actualVcoMap = dac ? dac : null;

    var desiredHz = frequency;
    var actualHz = isNum(vco.actualFrequency) ? vco.actualFrequency : (isNum(vco.idealFrequency) ? vco.idealFrequency : NaN);
    var errorHz = isNum(actualHz) ? actualHz - desiredHz : NaN;
    var errorPct = (isNum(errorHz) && desiredHz !== 0) ? (errorHz / desiredHz * 100) : NaN;

    var status = report.valid ? 'valid' : 'invalid';
    if (report.warnings && report.warnings.length > 0) status = 'warning';

    return {
      index: pointIndex,
      desired_frequency_hz: desiredHz,
      actual_frequency_hz: actualHz,
      frequency_error_hz: errorHz,
      frequency_error_percent: errorPct,
      selected_capacitor_f: sel.capacitance || null,
      selected_capacitor_label: sel.label || null,
      mux_channel: sel.index !== undefined && sel.index !== null ? sel.index : null,
      mux_binary: sel.mux ? sel.mux.binary : null,
      vc_volts: isNum(vco.requiredControlVoltage) ? vco.requiredControlVoltage : null,
      vdac_volts: isNum(vco.actualControlVoltage) ? vco.actualControlVoltage : null,
      dac_code: dac ? dac.code : null,
      vd_volts: isNum(derived.vd) ? derived.vd : null,
      vgs_volts: isNum(derived.vgs) ? derived.vgs : null,
      vds_volts: isNum(derived.vds) ? derived.vds : null,
      v_plus_volts: isNum(derived.vPlus) ? derived.vPlus : null,
      iref_amps: isNum(derived.iRef) ? derived.iRef : null,
      im1_amps: isNum(derived.im1) ? derived.im1 : null,
      vth_volts: isNum(derived.vth) ? derived.vth : null,
      s1_v_per_s: isNum(derived.s1) ? derived.s1 : null,
      s2_v_per_s: isNum(derived.s2) ? derived.s2 : null,
      gain: isNum(vca.actualGain) ? vca.actualGain : null,
      amplitude_vpp: isNum(vca.actualAmplitudeVpp) ? vca.actualAmplitudeVpp : null,
      status: status,
      errors: report.errors.map(function (e) { return e.section + ': ' + e.message; }),
      warnings: report.warnings.map(function (w) { return w.section + ': ' + w.message; })
    };
  }

  function addSweepPointToTable(pointData) {
    var tr = document.createElement('tr');
    var statusClass = pointData.status === 'valid' ? 'chip-green' : (pointData.status === 'warning' ? 'chip-amber' : 'chip-red');
    var statusText = pointData.status === 'valid' ? 'Valid' : (pointData.status === 'warning' ? 'Warning' : 'Invalid');

    tr.innerHTML =
      '<td class="mono">' + esc(pointData.index) + '</td>' +
      '<td class="num mono">' + esc(fmt(pointData.desired_frequency_hz, 6)) + '</td>' +
      '<td class="num mono">' + esc(pointData.actual_frequency_hz !== null && pointData.actual_frequency_hz !== undefined ? fmt(pointData.actual_frequency_hz, 6) : 'â€”') + '</td>' +
      '<td class="num mono">' + esc(isNum(pointData.frequency_error_hz) ? fmt(pointData.frequency_error_hz, 6) : 'â€”') + '</td>' +
      '<td class="num mono">' + esc(isNum(pointData.frequency_error_percent) ? fmtPercent(pointData.frequency_error_percent / 100, 3) : 'â€”') + '</td>' +
      '<td>' + esc(pointData.selected_capacitor_label || 'â€”') + (pointData.mux_channel !== null ? ' [MUX ' + pointData.mux_channel + ']' : '') + '</td>' +
      '<td class="num mono">' + esc(isNum(pointData.vc_volts) ? fmt(pointData.vc_volts, 6) : 'â€”') + '</td>' +
      '<td class="num mono">' + esc(isNum(pointData.vdac_volts) ? fmt(pointData.vdac_volts, 6) : 'â€”') + '</td>' +
      '<td class="num mono">' + esc(isNum(pointData.vd_volts) ? fmt(pointData.vd_volts, 6) : 'â€”') + '</td>' +
      '<td class="num mono">' + esc(isNum(pointData.gain) ? fmt(pointData.gain, 4) : 'â€”') + '</td>' +
      '<td><span class="chip ' + statusClass + '">' + esc(statusText) + '</span></td>';

    el.sweepTableBody.appendChild(tr);
    el.sweepTableBody.scrollTop = el.sweepTableBody.scrollHeight;
  }

  async function runSweep() {
    var sweep = state.sweep;
    var validation = validateSweepInputs();
    if (!validation.valid) {
      toast(validation.error, 'bad');
      return;
    }

    var captured = captureSweepConfig();
    if (!captured.config || !captured.input) {
      toast('Failed to capture configuration.', 'bad');
      return;
    }

    var frequencies = generateSweepFrequencies(validation.start, validation.stop, validation.step);
    if (frequencies.length === 0) {
      toast('No frequency points generated.', 'bad');
      return;
    }

    // Initialize sweep state
    sweep.running = true;
    sweep.stopped = false;
    sweep.points = [];
    sweep.configSnapshot = captured.config;
    sweep.inputSnapshot = captured.input;
    sweep.totalPoints = frequencies.length;
    sweep.completedPoints = 0;
    sweep.failedPoints = 0;
    sweep.currentIndex = 0;

    // UI setup
    setSweepUIState(true, false);
    el.sweepEmpty.classList.add('is-hidden');
    el.sweepTableContainer.classList.remove('is-hidden');
    el.sweepTableEmpty.classList.add('is-hidden');
    el.sweepTableBody.innerHTML = '';
    el.sweepTotalPoints.textContent = sweep.totalPoints;
    el.sweepCompletedPoints.textContent = 0;
    el.sweepFailedPoints.textContent = 0;
    updateSweepProgress(0, sweep.totalPoints, 'Starting...');

    toast('Sweep started: ' + sweep.totalPoints + ' points.', 'ok');

    // Process points in batches to keep UI responsive
    var batchSize = 10;
    for (var i = 0; i < frequencies.length; i += batchSize) {
      if (sweep.stopped) break;

      var batch = frequencies.slice(i, Math.min(i + batchSize, frequencies.length));

      for (var j = 0; j < batch.length; j++) {
        if (sweep.stopped) break;

        var frequency = batch[j];
        sweep.currentIndex = i + j;

        updateSweepProgress(sweep.currentIndex + 1, sweep.totalPoints, 'Calculating ' + fmtHz(frequency) + '...');

        var report = runSweepPoint(frequency, sweep.configSnapshot, sweep.inputSnapshot, sweep.currentIndex + 1);
        var pointData = extractSweepPointData(report, frequency, sweep.currentIndex + 1);

        sweep.points.push(pointData);
        addSweepPointToTable(pointData);

        sweep.completedPoints++;
        if (!report.valid) sweep.failedPoints++;
      }

      // Yield to event loop
      await new Promise(function (resolve) { setTimeout(resolve, 0); });
    }

    sweep.running = false;
    setSweepUIState(false, sweep.points.length > 0);

    if (sweep.stopped) {
      updateSweepProgress(sweep.completedPoints, sweep.totalPoints, 'Stopped at ' + sweep.completedPoints + ' / ' + sweep.totalPoints);
      toast('Sweep stopped after ' + sweep.completedPoints + ' points.', 'ok');
    } else {
      updateSweepProgress(sweep.totalPoints, sweep.totalPoints, 'Complete');
      toast('Sweep completed: ' + sweep.completedPoints + ' points' + (sweep.failedPoints ? ', ' + sweep.failedPoints + ' failed' : '') + '.', sweep.failedPoints ? 'warn' : 'ok');
    }
  }

  function onSweepStart() {
    if (state.sweep.running) return;
    runSweep();
  }

  function onSweepStop() {
    if (!state.sweep.running) return;
    state.sweep.stopped = true;
    toast('Stopping sweep...', 'ok');
  }

  function onSweepClear() {
    if (state.sweep.running) {
      onSweepStop();
      return;
    }
    state.sweep.points = [];
    state.sweep.configSnapshot = null;
    state.sweep.inputSnapshot = null;
    state.sweep.totalPoints = 0;
    state.sweep.completedPoints = 0;
    state.sweep.failedPoints = 0;
    state.sweep.currentIndex = 0;

    el.sweepTableBody.innerHTML = '';
    el.sweepEmpty.classList.remove('is-hidden');
    el.sweepTableContainer.classList.add('is-hidden');
    el.sweepTotalPoints.textContent = 'â€”';
    el.sweepCompletedPoints.textContent = '0';
    el.sweepFailedPoints.textContent = '0';
    el.sweepProgressFill.style.width = '0%';
    el.sweepProgressText.textContent = 'Ready';
    el.sweepProgressDetail.textContent = 'â€”';
    setSweepUIState(false, false);
    toast('Sweep cleared.', 'ok');
  }

  function onSweepExport() {
    if (state.sweep.points.length === 0) {
      toast('No sweep data to export.', 'bad');
      return;
    }

    var sweep = state.sweep;
    var cfg = sweep.configSnapshot;
    var now = new Date().toISOString();

    // Build configuration snapshot for export
    var configExport = {
      general: cfg.general,
      vco: {
        r5: cfg.vco.r5, r6: cfg.vco.r6, r7: cfg.vco.r7, r8: cfg.vco.r8, r9: cfg.vco.r9, r10: cfg.vco.r10,
        c2: cfg.vco.c2, vcc: cfg.vco.vcc, vee: cfg.vco.vee, vsat: cfg.vco.vsat,
        control: cfg.vco.control,
        vd: cfg.vco.vd
      },
      vca: {
        model: cfg.vca.model, r3: cfg.vca.r3, r5: cfg.vca.r5, r6: cfg.vca.r6,
        jfetType: cfg.vca.jfetType, idss1: cfg.vca.idss1, vp1: cfg.vca.vp1,
        idss2: cfg.vca.idss2, vp2: cfg.vca.vp2,
        a: cfg.vca.a, b: cfg.vca.b, c: cfg.vca.c, vcLimit: cfg.vca.vcLimit, avMax: cfg.vca.avMax,
        control: cfg.vca.control
      },
      dacs: cfg.dacs,
      devices: cfg.devices,
      offset: cfg.offset,
      capacitors: cfg.capacitors.map(function (c) { return { index: c.index, label: c.label, value: c.value }; }),
      capMux: cfg.capMux,
      signalMux: cfg.signalMux
    };

    var exportData = {
      project: 'FUNGEN',
      type: 'VCO_FREQUENCY_SWEEP',
      metadata: {
        date: now,
        start_frequency_hz: sweep.points[0].desired_frequency_hz,
        stop_frequency_hz: sweep.points[sweep.points.length - 1].desired_frequency_hz,
        frequency_step_hz: sweep.points.length > 1
          ? sweep.points[1].desired_frequency_hz - sweep.points[0].desired_frequency_hz
          : 0,
        total_points: sweep.totalPoints,
        completed_points: sweep.completedPoints,
        failed_points: sweep.failedPoints
      },
      configuration: configExport,
      results: sweep.points
    };

    var startStr = fmtHz(sweep.points[0].desired_frequency_hz).replace(/[^a-zA-Z0-9]/g, '');
    var stopStr = fmtHz(sweep.points[sweep.points.length - 1].desired_frequency_hz).replace(/[^a-zA-Z0-9]/g, '');
    var filename = 'FUNGEN_VCO_Sweep_' + startStr + '_' + stopStr + '.json';

    downloadFile(filename, JSON.stringify(exportData, null, 2), 'application/json');
    toast('Exported sweep to ' + filename, 'ok');
  }

  /* ---------------------------- Live Control ----------------------------- */

  function liveNow() { return Date.now(); }

  function liveLog(direction, text, meta) {
    var entry = { ts: liveNow(), direction: direction || 'sys', text: String(text || ''), meta: meta || null };
    state.live.log.push(entry);
    if (state.live.log.length > 200) state.live.log.shift();
    renderLiveLog();
  }

  function liveStatusText() {
    var s = state.live.status;
    if (s === 'connected') return 'Connected';
    if (s === 'connecting') return 'Connecting';
    if (s === 'error') return 'Error';
    return 'Disconnected';
  }

  function liveSetStatus(status, patch) {
    state.live.status = status;
    if (patch && typeof patch === 'object') {
      Object.keys(patch).forEach(function (k) { state.live[k] = patch[k]; });
    }
    renderLiveStatus();
  }

  function livePortLabel(info) {
    if (!info) return 'No port selected';
    var vid = info.usbVendorId != null ? ('0x' + Number(info.usbVendorId).toString(16).toUpperCase()) : null;
    var pid = info.usbProductId != null ? ('0x' + Number(info.usbProductId).toString(16).toUpperCase()) : null;
    if (vid || pid) return 'USB ' + (vid || '?') + ':' + (pid || '?');
    return 'Serial port selected';
  }

  function liveEnsureController() {
    if (state.live.controller) return state.live.controller;
    if (!F.liveControl || typeof F.liveControl.createSerialController !== 'function') {
      throw new Error('Live control module is not loaded.');
    }
    state.live.controller = F.liveControl.createSerialController({
      onStatus: function (s) {
        state.live.status = s.status;
        state.live.deviceVersion = s.protocolVersion || state.live.deviceVersion;
        state.live.adcEnabled = typeof s.adcEnabled === 'boolean' ? s.adcEnabled : state.live.adcEnabled;
        state.live.lastState = s.lastState || state.live.lastState;
        state.live.lastTelemetryAt = s.lastMessageAt || state.live.lastTelemetryAt;
        state.live.lastError = s.lastError || null;
        renderLiveStatus();
        renderLiveState();
      },
      onMessage: function (msg) { handleLiveMessage(msg); },
      onError: function (message) {
        state.live.lastError = message;
        liveLog('err', message);
        renderLiveStatus();
      },
      onLog: function (entry) {
        state.live.log.push(entry);
        if (state.live.log.length > 200) state.live.log.shift();
        renderLiveLog();
      }
    });
    return state.live.controller;
  }

  function renderLiveStatus() {
    if (!el.liveConnectionPill) return;
    var connected = state.live.status === 'connected';
    var connecting = state.live.status === 'connecting';
    var error = state.live.status === 'error';
    el.liveConnectionPill.textContent = liveStatusText().toUpperCase();
    el.liveConnectionPill.className = 'pill ' + (connected ? 'good' : connecting ? 'warn' : error ? 'bad' : '');
    el.liveStatusBadge.textContent = liveStatusText();
    el.liveStatusBadge.className = 'live-status-badge ' + (connected ? 'good' : connecting ? 'warn' : error ? 'bad' : '');
    el.livePortLabel.value = livePortLabel(state.live.portInfo);
    el.liveDeviceVersion.textContent = state.live.deviceVersion || '-';
    el.liveAdcStatus.textContent = state.live.adcEnabled === true ? 'Enabled (ADC=1)' : state.live.adcEnabled === false ? 'Disabled (ADC=0, values unavailable)' : 'Unknown';
    var age = state.live.lastTelemetryAt ? Math.max(0, Math.round((liveNow() - state.live.lastTelemetryAt) / 1000)) + 's ago' : 'Never';
    el.liveLastTelemetry.textContent = age;
    el.liveConnectBtn.disabled = connecting || connected;
    el.liveDisconnectBtn.disabled = !connecting && !connected;
    el.liveApplyBtn.disabled = !connected;
    el.liveResetBtn.disabled = !connected;
    el.liveReadStateBtn.disabled = !connected;
    el.liveApplyCapBtn.disabled = !connected;
    el.liveApplyWaveBtn.disabled = !connected;

    var sync = state.live.syncStatus;
    el.liveSyncPill.textContent = sync === 'synced' ? 'SYNCED' : sync === 'pending' ? 'PENDING APPLY' : sync === 'stale' ? 'TELEMETRY STALE' : 'NOT SYNCED';
    el.liveSyncPill.className = 'pill ' + (sync === 'synced' ? 'good' : sync === 'pending' ? 'warn' : sync === 'stale' ? 'bad' : '');

    var alerts = [];
    if (!F.liveControl || !F.liveControl.createSerialController) alerts.push({ type: 'bad', text: 'Live control module is not loaded.' });
    if (!(window.navigator && window.navigator.serial)) alerts.push({ type: 'bad', text: 'Web Serial API unavailable. Use Chrome or Edge on desktop.' });
    if (state.live.lastError) alerts.push({ type: 'bad', text: state.live.lastError });
    if (connected && isLiveTelemetryStale()) alerts.push({ type: 'warn', text: 'Telemetry is stale (no valid STATE received recently).' });
    if (!connected && state.live.lastState) alerts.push({ type: 'warn', text: 'Disconnected. Last known state is shown as stale and is not being updated.' });
    el.liveConnectionAlerts.innerHTML = alerts.map(function (a) {
      return '<div class="alert ' + (a.type === 'bad' ? 'alert-error' : 'alert-warning') + '"><strong>' + (a.type === 'bad' ? 'Error' : 'Notice') + ':</strong> ' + esc(a.text) + '</div>';
    }).join('');
  }

  function isLiveTelemetryStale() {
    if (!state.live.lastTelemetryAt) return false;
    return (liveNow() - state.live.lastTelemetryAt) > state.live.staleMs;
  }

  function getLiveReport() {
    if (state.lastReport) return state.lastReport;
    try {
      return F.calculations.calculateConfiguration(gatherInput(), state.snapshotRecord ? state.snapshotRecord.hardwareSnapshot : state.config);
    } catch (e) {
      return null;
    }
  }

  function refreshLiveTarget() {
    var report = getLiveReport();
    if (!report) {
      state.live.target = null;
      renderLiveTarget();
      return null;
    }
    var config = report.configSnapshot || state.config;
    var target = F.liveControl.reportToHardwareTargets(report, config);
    target.reportStatus = report.status;
    target.reportValid = report.valid;
    target.config = config;
    state.live.target = target;
    state.live.syncStatus = computeLiveSyncStatus();
    renderLiveTarget();
    renderLiveStatus();
    return target;
  }

  function computeLiveSyncStatus() {
    if (isLiveTelemetryStale()) return 'stale';
    var t = state.live.target;
    var s = state.live.lastState;
    if (!t || !t.valid) return 'not-synced';
    if (!s || state.live.status !== 'connected') return state.live.pendingApply ? 'pending' : 'not-synced';
    var match = s.offsetPwm === t.offset.pwm && s.vcaPwm === t.vca.pwm && s.vcoPwm === t.vco.pwm && s.capIndex === t.capIndex && s.waveIndex === t.waveIndex;
    return match ? 'synced' : 'pending';
  }

  function fmtMvOrUnavailable(mv, adcEnabled) {
    if (mv === -1 || adcEnabled === false) return 'Not wired / unavailable';
    if (!isNum(mv)) return 'â€”';
    return (mv / 1000).toFixed(3) + ' V (' + mv + ' mV)';
  }

  function renderLiveTarget() {
    if (!el.liveTargetTableBody) return;
    var t = state.live.target;
    if (!t) {
      el.liveTargetSummary.textContent = 'No calculator report yet. Run Calculate in the Calculator section, or click Refresh from Calculator.';
      el.liveTargetTableBody.innerHTML = '<tr><td colspan="7" class="empty-row">No target calculated.</td></tr>';
      el.liveOffsetTargetPwm.textContent = '-';
      el.liveVcaTargetPwm.textContent = '-';
      el.liveVcoTargetPwm.textContent = '-';
      el.liveTargetAlerts.innerHTML = '';
      return;
    }
    var s = state.live.lastState;
    var adcEnabled = state.live.adcEnabled === true;
    function row(name, pin, target, cmdPwm, mv) {
      var pct = isNum(target.pwm) ? fmtPercent(target.pwm / 255, 2) : 'â€”';
      var ev = isNum(target.pwm) ? F.liveControl.pwmToVoltage(target.pwm, target.min, target.max) : null;
      var expected = isNum(ev) ? fmt(ev, 4) + ' V' : 'â€”';
      var targetText = isNum(target.voltage) ? fmt(target.voltage, 6) + ' V' : 'â€”';
      var cmdText = isNum(cmdPwm) ? String(cmdPwm) : 'â€”';
      var meas = fmtMvOrUnavailable(mv, adcEnabled);
      return '<tr>' +
        '<td><span class="chip">' + esc(pin) + '</span> ' + esc(name) + '</td>' +
        '<td class="mono">' + esc(targetText) + '</td>' +
        '<td class="mono">' + (isNum(target.pwm) ? esc(String(target.pwm)) : 'â€”') + '</td>' +
        '<td class="mono">' + esc(pct) + '</td>' +
        '<td class="mono">' + esc(expected) + '</td>' +
        '<td class="mono">' + esc(cmdText) + '</td>' +
        '<td class="mono">' + esc(meas) + '</td>' +
      '</tr>';
    }
    el.liveTargetSummary.textContent = t.valid
      ? 'Target ready from calculator report (' + (t.reportStatus || 'unknown') + '). SET,ALL order: OFFSET,VCA,VCO.'
      : 'Target has validation issues. Fix calculator/config before applying to hardware.';
    el.liveTargetTableBody.innerHTML =
      row('OFFSET', 'D11', t.offset, s ? s.offsetPwm : null, s ? s.offsetMv : -1) +
      row('VCA', 'D10', t.vca, s ? s.vcaPwm : null, s ? s.vcaMv : -1) +
      row('VCO', 'D9', t.vco, s ? s.vcoPwm : null, s ? s.vcoMv : -1);

    el.liveOffsetTargetPwm.textContent = isNum(t.offset.pwm) ? (t.offset.pwm + ' (' + fmtPercent(t.offset.pwm / 255, 1) + ')') : '-';
    el.liveVcaTargetPwm.textContent = isNum(t.vca.pwm) ? (t.vca.pwm + ' (' + fmtPercent(t.vca.pwm / 255, 1) + ')') : '-';
    el.liveVcoTargetPwm.textContent = isNum(t.vco.pwm) ? (t.vco.pwm + ' (' + fmtPercent(t.vco.pwm / 255, 1) + ')') : '-';

    var alerts = [];
    if (!t.valid) alerts.push({ type: 'bad', text: t.errors.join(' | ') });
    if (t.valid && t.reportValid === false) alerts.push({ type: 'warn', text: 'Calculator report is marked invalid; applying is blocked by default.' });
    if (state.live.pendingApply) alerts.push({ type: 'warn', text: 'Calculator target differs from last commanded/confirmed hardware state.' });
    el.liveTargetAlerts.innerHTML = alerts.map(function (a) {
      return '<div class="alert ' + (a.type === 'bad' ? 'alert-error' : 'alert-warning') + '"><strong>' + (a.type === 'bad' ? 'Blocked' : 'Notice') + ':</strong> ' + esc(a.text) + '</div>';
    }).join('');

    // Update mux selects to calculator selection (without forcing apply)
    if (t.capValid && el.liveCapSelect && !el.liveCapSelect.matches(':focus')) {
      el.liveCapSelect.value = String(t.capIndex);
    }
    if (t.waveValid && el.liveWaveSelect && !el.liveWaveSelect.matches(':focus')) {
      el.liveWaveSelect.value = String(t.waveIndex);
    }
  }

  function renderLiveState() {
    var s = state.live.lastState;
    if (!s) return;
    el.liveOffsetCmdPwm.textContent = String(s.offsetPwm);
    el.liveVcaCmdPwm.textContent = String(s.vcaPwm);
    el.liveVcoCmdPwm.textContent = String(s.vcoPwm);
    el.liveOffsetMeas.textContent = fmtMvOrUnavailable(s.offsetMv, state.live.adcEnabled === true);
    el.liveVcaMeas.textContent = fmtMvOrUnavailable(s.vcaMv, state.live.adcEnabled === true);
    el.liveVcoMeas.textContent = fmtMvOrUnavailable(s.vcoMv, state.live.adcEnabled === true);
    var cap = F.liveControl.describeCapIndex(s.capIndex);
    var wave = F.liveControl.describeWaveIndex(s.waveIndex);
    el.liveCapCmd.textContent = cap ? (cap.index + ' (' + cap.label + ')') : String(s.capIndex);
    el.liveWaveCmd.textContent = wave ? (wave.index + ' (' + wave.label + ')') : String(s.waveIndex);
    el.liveStateRaw.value = s.raw || '-';
    renderLiveButtons(F.liveControl.decodeButtons(s.buttonsMask));
    state.live.syncStatus = computeLiveSyncStatus();
    renderLiveStatus();
    renderLiveTarget();
  }

  function renderLiveButtons(map) {
    F.liveControl.BUTTON_NAMES.forEach(function (name) {
      var node = val('live-btn-' + name);
      var wrap = node ? node.closest('.live-button') : null;
      var pressed = !!(map && map[name]);
      if (node) node.textContent = pressed ? 'Pressed' : 'Released';
      if (wrap) wrap.classList.toggle('is-pressed', pressed);
    });
  }

  function renderLiveLog() {
    if (!el.liveLog) return;
    var lines = state.live.log.slice(-120).map(function (e) {
      var t = new Date(e.ts).toLocaleTimeString();
      return '[' + t + '] ' + e.direction.toUpperCase() + ' ' + e.text;
    });
    el.liveLog.textContent = lines.join('\n');
    el.liveLog.scrollTop = el.liveLog.scrollHeight;
  }

  function handleLiveMessage(msg) {
    if (!msg) return;
    if (msg.type === 'state') {
      state.live.lastState = msg;
      state.live.lastTelemetryAt = liveNow();
      state.live.lastError = null;
      renderLiveState();
    } else if (msg.type === 'button_event') {
      // Update monitor immediately from event.
      var current = state.live.lastState ? F.liveControl.decodeButtons(state.live.lastState.buttonsMask) : F.liveControl.decodeButtons(0);
      current[msg.name] = !!msg.pressed;
      if (state.live.lastState) {
        state.live.lastState.buttonsMask = F.liveControl.encodeButtons(current);
      }
      renderLiveButtons(current);
      handlePhysicalButtonEvent(msg);
    } else if (msg.type === 'ok') {
      state.live.lastAck = msg.raw;
      el.liveLastAck.textContent = msg.raw;
      if (msg.command === 'RESET') {
        // Firmware already reset locally; reconcile with GET/next STATE.
        liveLog('sys', 'RESET acknowledged by device; requesting STATE reconciliation.');
        requestLiveState().catch(function (e) { liveLog('err', 'Post-reset GET failed: ' + (e.message || e)); });
      }
    } else if (msg.type === 'err') {
      state.live.lastAck = msg.raw;
      state.live.lastError = 'Device ERR: ' + msg.reason;
      el.liveLastAck.textContent = msg.raw;
      renderLiveStatus();
    } else if (msg.type === 'pong') {
      state.live.lastAck = msg.raw;
      el.liveLastAck.textContent = msg.raw;
    } else if (msg.type === 'hello' || msg.type === 'ready') {
      state.live.deviceVersion = msg.version;
      state.live.adcEnabled = !!msg.adcEnabled;
      renderLiveStatus();
    }
  }

  function handlePhysicalButtonEvent(msg) {
    // Press edges only. Do not send redundant RESET command for physical RESET.
    if (!msg.pressed) return;
    if (msg.name === 'RESET') {
      liveLog('sys', 'Physical RESET pressed (device handles reset locally). Waiting for STATE...');
      // Do not send RESET. Request state after a short delay in case no auto-state arrives.
      window.setTimeout(function () {
        if (state.live.status === 'connected') requestLiveState().catch(function () {});
      }, 250);
      return;
    }

    // Map physical controls to existing calculator workflow.
    // LEFT/RIGHT move focused field; UP/DOWN adjust value; SELECT applies.
    var fields = ['frequency', 'amplitude', 'offset', 'signal', 'capacitor'];
    var idx = fields.indexOf(state.live.focusedField);
    if (idx < 0) idx = 0;

    if (msg.name === 'LEFT') {
      state.live.focusedField = fields[(idx + fields.length - 1) % fields.length];
      toast('Live focus: ' + state.live.focusedField, 'ok');
      return;
    }
    if (msg.name === 'RIGHT') {
      state.live.focusedField = fields[(idx + 1) % fields.length];
      toast('Live focus: ' + state.live.focusedField, 'ok');
      return;
    }
    if (msg.name === 'UP' || msg.name === 'DOWN') {
      var dir = msg.name === 'UP' ? 1 : -1;
      adjustFocusedCalculatorField(state.live.focusedField, dir);
      refreshLiveTarget();
      if (state.live.applyEnabled && state.live.status === 'connected') {
        scheduleLiveApply();
      }
      return;
    }
    if (msg.name === 'SELECT') {
      // Apply/activate current calculator target.
      if (state.live.status === 'connected') {
        applyLiveTarget().catch(function (e) { toast('Apply failed: ' + (e.message || e), 'bad'); });
      } else {
        onCalculate();
      }
    }
  }

  function adjustFocusedCalculatorField(field, dir) {
    // Uses existing input semantics/ranges by adjusting form values.
    if (field === 'frequency') {
      var f = Number(el.frequency.value);
      if (!isNum(f) || f <= 0) f = 1000;
      // geometric-ish step: 1,2,5 sequence by decade
      var step = niceStep(f);
      var next = clamp(f + dir * step, state.config.general.frequencyMinHz, state.config.general.frequencyMaxHz);
      el.frequency.value = String(Number(next.toPrecision(6)));
      return;
    }
    if (field === 'amplitude') {
      var mode = checked('amplitudeMode') || 'amplitude';
      if (mode === 'gain') {
        var g = Number(el.gain.value);
        if (!isNum(g)) g = 1;
        el.gain.value = String(clamp(g + dir * 0.01, 0, 100).toFixed(4));
      } else {
        var a = Number(el.amplitude.value);
        if (!isNum(a)) a = state.config.general.defaultAmplitudeVpp;
        el.amplitude.value = String(clamp(a + dir * 0.1, 0.01, 100).toFixed(3));
      }
      return;
    }
    if (field === 'offset') {
      var o = Number(el.offset.value);
      if (!isNum(o)) o = 0;
      el.offset.value = String(clamp(o + dir * 0.1, -100, 100).toFixed(3));
      return;
    }
    if (field === 'signal') {
      var order = ['sine', 'triangle', 'square'];
      var cur = el.signal.value || 'sine';
      var i = order.indexOf(cur); if (i < 0) i = 0;
      el.signal.value = order[(i + (dir > 0 ? 1 : 2)) % 3];
      return;
    }
    if (field === 'capacitor') {
      var opts = Array.prototype.slice.call(el.forcedCap.options || []);
      if (!opts.length) return;
      // if auto, switch to forced on first move
      var capMode = checked('capMode') || 'auto';
      if (capMode === 'auto') {
        setRadio('capMode', 'forced');
        updateCapModeUI();
      }
      var currentIndex = el.forcedCap.selectedIndex >= 0 ? el.forcedCap.selectedIndex : 0;
      var nextIndex = clamp(currentIndex + dir, 0, opts.length - 1);
      el.forcedCap.selectedIndex = nextIndex;
    }
  }

  function niceStep(value) {
    var abs = Math.abs(value);
    if (abs >= 1000000) return 100000;
    if (abs >= 100000) return 10000;
    if (abs >= 10000) return 1000;
    if (abs >= 1000) return 100;
    if (abs >= 100) return 10;
    if (abs >= 10) return 1;
    if (abs >= 1) return 0.1;
    return 0.01;
  }

  async function chooseLivePort() {
    var controller = liveEnsureController();
    try {
      var info = await controller.requestPort();
      state.live.portInfo = info;
      state.live.lastError = null;
      liveLog('sys', 'Port selected: ' + livePortLabel(info));
      renderLiveStatus();
    } catch (e) {
      if (e && (e.name === 'NotFoundError' || /No port selected/i.test(e.message || ''))) {
        liveLog('sys', 'Port selection cancelled.');
        return;
      }
      state.live.lastError = e.message || String(e);
      liveLog('err', state.live.lastError);
      renderLiveStatus();
    }
  }

  async function connectLive() {
    var controller = liveEnsureController();
    try {
      refreshLiveTarget();
      liveSetStatus('connecting', { lastError: null });
      await controller.connect();
      state.live.portInfo = controller.getState().portInfo || state.live.portInfo;
      state.live.status = 'connected';
      state.live.lastError = null;
      startLivePolling();
      // Do not auto-apply on connect. Read board state first; user chooses.
      toast('Connected to FunGen device.', 'ok');
      renderLiveStatus();
      renderLiveState();
      state.live.syncStatus = computeLiveSyncStatus();
      renderLiveStatus();
    } catch (e) {
      stopLivePolling();
      state.live.status = 'error';
      state.live.lastError = e.message || String(e);
      liveLog('err', 'Connect failed: ' + state.live.lastError);
      renderLiveStatus();
      toast('Connection failed: ' + state.live.lastError, 'bad');
    }
  }

  async function disconnectLive() {
    var controller = liveEnsureController();
    try {
      stopLivePolling();
      await controller.disconnect();
      state.live.status = 'disconnected';
      state.live.lastError = null;
      liveLog('sys', 'Disconnected. Last known state kept as stale.');
      renderLiveStatus();
    } catch (e) {
      state.live.lastError = e.message || String(e);
      renderLiveStatus();
    }
  }

  function startLivePolling() {
    stopLivePolling();
    state.live.pollTimer = window.setInterval(function () {
      pollLiveState().catch(function () {});
    }, 400);
  }
  function stopLivePolling() {
    if (state.live.pollTimer) {
      window.clearInterval(state.live.pollTimer);
      state.live.pollTimer = null;
    }
  }

  async function pollLiveState() {
    if (state.live.status !== 'connected' || state.live.pollInFlight) return;
    if (state.live.applying) return; // avoid interleaving GET with command waiters unnecessarily
    state.live.pollInFlight = true;
    try {
      await requestLiveState(1500);
    } catch (e) {
      // timeout/error is shown but do not spam modal
      state.live.lastError = e.message || String(e);
      renderLiveStatus();
    } finally {
      state.live.pollInFlight = false;
    }
  }

  async function requestLiveState(timeoutMs) {
    var controller = liveEnsureController();
    if (state.live.status !== 'connected') throw new Error('Not connected.');
    state.live.lastCommand = 'GET';
    el.liveLastCommand.textContent = 'GET';
    var msg = await controller.sendCommand('GET\n', {
      timeoutMs: timeoutMs || 2000,
      expect: function (m) { return m.type === 'state'; }
    });
    // handleMessage already called by controller; but ensure
    if (msg && msg.type === 'state') {
      state.live.lastAck = msg.raw;
      el.liveLastAck.textContent = msg.raw;
    }
    return msg;
  }

  function liveTargetSignature(t) {
    if (!t || !t.valid) return null;
    return [t.offset.pwm, t.vca.pwm, t.vco.pwm, t.capIndex, t.waveIndex].join(',');
  }

  var liveApplyTimer = null;
  function scheduleLiveApply() {
    if (!state.live.applyEnabled || state.live.status !== 'connected') return;
    if (liveApplyTimer) window.clearTimeout(liveApplyTimer);
    liveApplyTimer = window.setTimeout(function () {
      liveApplyTimer = null;
      applyLiveTarget().catch(function (e) {
        liveLog('err', 'Auto-apply failed: ' + (e.message || e));
      });
    }, 200); // coalesce rapid changes
  }

  async function applyLiveTarget() {
    var controller = liveEnsureController();
    if (state.live.status !== 'connected') throw new Error('Not connected.');
    var t = refreshLiveTarget();
    if (!t || !t.valid) {
      var msg = 'Cannot apply: ' + ((t && t.errors && t.errors.join('; ')) || 'invalid target');
      state.live.lastError = msg;
      renderLiveStatus();
      throw new Error(msg);
    }

    var sig = liveTargetSignature(t);
    if (sig && sig === state.live.lastAppliedSignature && computeLiveSyncStatus() === 'synced') {
      return;
    }

    state.live.applying = true;
    renderLiveStatus();
    try {
      // Apply mux selections first (only valid indices), then SET,ALL.
      if (t.capValid) {
        state.live.lastCommand = 'MUX,CAP,' + t.capIndex;
        el.liveLastCommand.textContent = state.live.lastCommand;
        var capOk = await controller.sendCommand(F.liveControl.formatCommand('MUX_CAP', t.capIndex), {
          timeoutMs: 2000,
          expect: function (m) { return m.type === 'ok' && m.command === 'MUX' && m.subcommand === 'CAP'; }
        });
        state.live.lastAck = capOk.raw; el.liveLastAck.textContent = capOk.raw;
      }
      if (t.waveValid) {
        state.live.lastCommand = 'MUX,WAVE,' + t.waveIndex;
        el.liveLastCommand.textContent = state.live.lastCommand;
        var waveOk = await controller.sendCommand(F.liveControl.formatCommand('MUX_WAVE', t.waveIndex), {
          timeoutMs: 2000,
          expect: function (m) { return m.type === 'ok' && m.command === 'MUX' && m.subcommand === 'WAVE'; }
        });
        state.live.lastAck = waveOk.raw; el.liveLastAck.textContent = waveOk.raw;
      }

      var cmd = F.liveControl.formatCommand('SET_ALL', t.offset.pwm, t.vca.pwm, t.vco.pwm);
      state.live.lastCommand = cmd.trim();
      el.liveLastCommand.textContent = state.live.lastCommand;
      var ok = await controller.sendCommand(cmd, {
        timeoutMs: 2000,
        expect: function (m) { return m.type === 'ok' && m.command === 'SET' && m.subcommand === 'ALL'; }
      });
      state.live.lastAck = ok.raw;
      el.liveLastAck.textContent = ok.raw;
      state.live.lastAppliedSignature = sig;
      state.live.pendingApply = false;
      state.live.lastError = null;

      // Reconcile with STATE
      await requestLiveState(2000).catch(function () {});
      state.live.syncStatus = computeLiveSyncStatus();
      renderLiveStatus();
      toast('Hardware updated (SET,ALL acknowledged).', 'ok');
    } finally {
      state.live.applying = false;
      renderLiveStatus();
    }
  }

  async function applyLiveReset() {
    var controller = liveEnsureController();
    if (state.live.status !== 'connected') throw new Error('Not connected.');
    state.live.applying = true;
    try {
      state.live.lastCommand = 'RESET';
      el.liveLastCommand.textContent = 'RESET';
      var ok = await controller.sendCommand('RESET\n', {
        timeoutMs: 2000,
        expect: function (m) { return m.type === 'ok' && m.command === 'RESET'; }
      });
      state.live.lastAck = ok.raw;
      el.liveLastAck.textContent = ok.raw;
      // Reconcile with returned/next STATE
      await requestLiveState(2000).catch(function () {});
      // After reset, calculator target may differ; mark pending.
      state.live.lastAppliedSignature = null;
      state.live.syncStatus = computeLiveSyncStatus();
      renderLiveStatus();
      toast('Device reset acknowledged. UI reconciled to hardware state.', 'ok');
    } finally {
      state.live.applying = false;
      renderLiveStatus();
    }
  }

  async function applyCapMuxOnly() {
    var controller = liveEnsureController();
    if (state.live.status !== 'connected') throw new Error('Not connected.');
    var idx = Number(el.liveCapSelect.value);
    if (!Number.isInteger(idx) || idx < 0 || idx > 6) throw new Error('Invalid capacitor mux index.');
    state.live.lastCommand = 'MUX,CAP,' + idx;
    el.liveLastCommand.textContent = state.live.lastCommand;
    var ok = await controller.sendCommand(F.liveControl.formatCommand('MUX_CAP', idx), {
      timeoutMs: 2000,
      expect: function (m) { return m.type === 'ok' && m.command === 'MUX' && m.subcommand === 'CAP'; }
    });
    state.live.lastAck = ok.raw; el.liveLastAck.textContent = ok.raw;
    await requestLiveState(1500).catch(function () {});
  }

  async function applyWaveMuxOnly() {
    var controller = liveEnsureController();
    if (state.live.status !== 'connected') throw new Error('Not connected.');
    var idx = Number(el.liveWaveSelect.value);
    if (!Number.isInteger(idx) || idx < 0 || idx > 2) throw new Error('Invalid waveform mux index.');
    state.live.lastCommand = 'MUX,WAVE,' + idx;
    el.liveLastCommand.textContent = state.live.lastCommand;
    var ok = await controller.sendCommand(F.liveControl.formatCommand('MUX_WAVE', idx), {
      timeoutMs: 2000,
      expect: function (m) { return m.type === 'ok' && m.command === 'MUX' && m.subcommand === 'WAVE'; }
    });
    state.live.lastAck = ok.raw; el.liveLastAck.textContent = ok.raw;
    await requestLiveState(1500).catch(function () {});
  }

  function initLiveControlUI() {
    el.liveConnectionPill = val('live-connection-pill');
    el.liveSyncPill = val('live-sync-pill');
    el.liveStatusBadge = val('live-status-badge');
    el.livePortLabel = val('live-port-label');
    el.liveProtocol = val('live-protocol');
    el.liveDeviceVersion = val('live-device-version');
    el.liveAdcStatus = val('live-adc-status');
    el.liveLastTelemetry = val('live-last-telemetry');
    el.liveConnectionAlerts = val('live-connection-alerts');
    el.liveChoosePortBtn = val('live-choose-port-btn');
    el.liveConnectBtn = val('live-connect-btn');
    el.liveDisconnectBtn = val('live-disconnect-btn');
    el.liveApplyEnabled = val('live-apply-enabled');
    el.liveRefreshTargetBtn = val('live-refresh-target-btn');
    el.liveApplyBtn = val('live-apply-btn');
    el.liveReadStateBtn = val('live-read-state-btn');
    el.liveResetBtn = val('live-reset-btn');
    el.liveTargetSummary = val('live-target-summary');
    el.liveTargetTableBody = val('live-target-table-body');
    el.liveTargetAlerts = val('live-target-alerts');
    el.liveOffsetTargetPwm = val('live-offset-target-pwm');
    el.liveVcaTargetPwm = val('live-vca-target-pwm');
    el.liveVcoTargetPwm = val('live-vco-target-pwm');
    el.liveOffsetCmdPwm = val('live-offset-cmd-pwm');
    el.liveVcaCmdPwm = val('live-vca-cmd-pwm');
    el.liveVcoCmdPwm = val('live-vco-cmd-pwm');
    el.liveOffsetMeas = val('live-offset-meas');
    el.liveVcaMeas = val('live-vca-meas');
    el.liveVcoMeas = val('live-vco-meas');
    el.liveCapSelect = val('live-cap-select');
    el.liveWaveSelect = val('live-wave-select');
    el.liveCapHint = val('live-cap-hint');
    el.liveApplyCapBtn = val('live-apply-cap-btn');
    el.liveApplyWaveBtn = val('live-apply-wave-btn');
    el.liveSyncMuxFromCalcBtn = val('live-sync-mux-from-calc-btn');
    el.liveCapCmd = val('live-cap-cmd');
    el.liveWaveCmd = val('live-wave-cmd');
    el.liveLastCommand = val('live-last-command');
    el.liveLastAck = val('live-last-ack');
    el.liveStateRaw = val('live-state-raw');
    el.liveLog = val('live-log');
    el.liveClearLogBtn = val('live-clear-log-btn');
    el.liveButtonNote = val('live-button-note');

    if (!el.liveConnectionPill) return; // view not present

    // Populate cap select with firmware-valid channels only (0-6)
    el.liveCapSelect.innerHTML = F.liveControl.CAP_CHANNELS.map(function (c) {
      return '<option value="' + c.index + '">' + c.index + ' - ' + esc(c.label) + '</option>';
    }).join('');

    el.liveChoosePortBtn.addEventListener('click', function () { chooseLivePort(); });
    el.liveConnectBtn.addEventListener('click', function () { connectLive(); });
    el.liveDisconnectBtn.addEventListener('click', function () { disconnectLive(); });
    el.liveRefreshTargetBtn.addEventListener('click', function () { refreshLiveTarget(); toast('Live target refreshed from calculator.', 'ok'); });
    el.liveApplyBtn.addEventListener('click', function () { applyLiveTarget().catch(function (e) { toast(e.message || String(e), 'bad'); }); });
    el.liveReadStateBtn.addEventListener('click', function () { requestLiveState().catch(function (e) { toast(e.message || String(e), 'bad'); }); });
    el.liveResetBtn.addEventListener('click', function () { applyLiveReset().catch(function (e) { toast(e.message || String(e), 'bad'); }); });
    el.liveApplyCapBtn.addEventListener('click', function () { applyCapMuxOnly().catch(function (e) { toast(e.message || String(e), 'bad'); }); });
    el.liveApplyWaveBtn.addEventListener('click', function () { applyWaveMuxOnly().catch(function (e) { toast(e.message || String(e), 'bad'); }); });
    el.liveSyncMuxFromCalcBtn.addEventListener('click', function () { refreshLiveTarget(); renderLiveTarget(); toast('Mux selects synced to calculator selection (not applied).', 'ok'); });
    el.liveApplyEnabled.addEventListener('change', function () {
      state.live.applyEnabled = !!el.liveApplyEnabled.checked;
      if (state.live.applyEnabled) {
        refreshLiveTarget();
        if (state.live.status === 'connected') scheduleLiveApply();
      }
    });
    el.liveClearLogBtn.addEventListener('click', function () { state.live.log = []; renderLiveLog(); });

    // Refresh target when calculator inputs change (no auto-send unless enabled)
    ['frequency','signal-type','amplitude-vpp','vca-gain','dc-offset','vca-model','forced-cap'].forEach(function (id) {
      var node = val(id);
      if (!node) return;
      node.addEventListener('change', function () { refreshLiveTarget(); if (state.live.applyEnabled && state.live.status === 'connected') scheduleLiveApply(); });
      node.addEventListener('input', function () { state.live.pendingApply = true; state.live.syncStatus = computeLiveSyncStatus(); renderLiveStatus(); });
    });
    $$('input[name="amplitudeMode"]').forEach(function (input) { input.addEventListener('change', function () { refreshLiveTarget(); }); });
    $$('input[name="capMode"]').forEach(function (input) { input.addEventListener('change', function () { refreshLiveTarget(); }); });

    // Keep telemetry age updated
    window.setInterval(function () {
      if (!el.liveLastTelemetry) return;
      if (state.live.lastTelemetryAt) {
        el.liveLastTelemetry.textContent = Math.max(0, Math.round((liveNow() - state.live.lastTelemetryAt) / 1000)) + 's ago';
        if (state.live.status === 'connected') {
          var stale = isLiveTelemetryStale();
          if (stale && state.live.syncStatus !== 'stale') { state.live.syncStatus = 'stale'; renderLiveStatus(); }
        }
      }
    }, 1000);

    refreshLiveTarget();
    renderLiveStatus();
    renderLiveLog();
  }

  function init() {
    el.toast = val('toast');
    el.modalRoot = val('modal-root');
    el.report = val('report');
    el.reportEmpty = val('report-empty');
    el.reportBanner = val('report-banner');
    el.formError = val('form-error');
    el.name = val('cfg-name');
    el.frequency = val('frequency');
    el.signal = val('signal-type');
    el.amplitude = val('amplitude-vpp');
    el.gain = val('vca-gain');
    el.offset = val('dc-offset');
    el.vcaModel = val('vca-model');
    el.forcedCap = val('forced-cap');
    el.amplitudeField = val('amplitude-field');
    el.gainField = val('gain-field');
    el.forcedCapField = val('forced-cap-field');
    el.internalAmpNote = val('internal-amp-note');
    el.emptyCapCount = val('empty-cap-count');
    el.recordsBody = val('records-body');
    el.recordsEmpty = val('records-empty');
    el.recordsCount = val('records-count');
    el.recordSearch = val('record-search');
    el.recordSort = val('record-sort');
    el.settingsForm = val('settings-form');
    el.settingsStatus = val('settings-status');
    el.storageLed = val('storage-led');
    el.storageLabel = val('storage-label');

    // Sweep elements
    el.sweepForm = val('sweep-form');
    el.sweepStartBtn = val('sweep-start-btn');
    el.sweepStopBtn = val('sweep-stop-btn');
    el.sweepExportBtn = val('sweep-export-btn');
    el.sweepClearBtn = val('sweep-clear-btn');
    el.sweepStartInput = val('sweep-start');
    el.sweepStopInput = val('sweep-stop');
    el.sweepStepInput = val('sweep-step');
    el.sweepUnitSelect = val('sweep-unit');
    el.sweepConfigSource = val('sweep-config-source');
    el.sweepProgressFill = val('sweep-progress-fill');
    el.sweepProgressText = val('sweep-progress-text');
    el.sweepProgressDetail = val('sweep-progress-detail');
    el.sweepTotalPoints = val('sweep-total-points');
    el.sweepCompletedPoints = val('sweep-completed-points');
    el.sweepFailedPoints = val('sweep-failed-points');
    el.sweepEmpty = val('sweep-empty');
    el.sweepTableContainer = val('sweep-table-container');
    el.sweepTableBody = val('sweep-table-body');
    el.sweepTableEmpty = val('sweep-table-empty');
    el.sweepEmptyCapCount = val('sweep-empty-cap-count');

    if (!F.storage.available()) {
      el.storageLed.classList.add('is-off');
      el.storageLabel.textContent = 'NO LOCAL';
      toast('LocalStorage is unavailable; records and settings will not persist.', 'bad');
    }

    $$('.nav-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { setView(btn.getAttribute('data-view')); });
    });

    val('calculator-form').addEventListener('submit', onCalculate);
    val('load-defaults-btn').addEventListener('click', function () {
      applyInputDefaults(true);
      toast('Input defaults loaded from Settings.', 'ok');
    });
    $$('input[name="amplitudeMode"]').forEach(function (input) {
      input.addEventListener('change', updateAmplitudeModeUI);
    });
    $$('input[name="capMode"]').forEach(function (input) {
      input.addEventListener('change', updateCapModeUI);
    });

    el.recordSearch.addEventListener('input', function () {
      state.search = el.recordSearch.value;
      renderRecords();
    });
    el.recordSort.addEventListener('change', function () {
      state.sort = el.recordSort.value;
      renderRecords();
    });
    el.recordsBody.addEventListener('click', onRecordAction);
    val('export-records-btn').addEventListener('click', exportAllRecords);
    val('import-records-btn').addEventListener('click', function () {
      val('import-records-file').click();
    });
    val('import-records-file').addEventListener('change', onImportFile);

    val('save-settings-btn').addEventListener('click', saveSettingsFromForm);
    val('restore-defaults-btn').addEventListener('click', restoreDefaultSettings);
    val('reset-settings-btn').addEventListener('click', resetSavedSettings);

    // Sweep event handlers
    el.sweepStartBtn.addEventListener('click', onSweepStart);
    el.sweepStopBtn.addEventListener('click', onSweepStop);
    el.sweepExportBtn.addEventListener('click', onSweepExport);
    el.sweepClearBtn.addEventListener('click', onSweepClear);
    el.sweepForm.addEventListener('submit', function (e) { e.preventDefault(); onSweepStart(); });
    el.sweepUnitSelect.addEventListener('change', updateSweepUnitDisplay);
    el.sweepStartInput.addEventListener('input', updateSweepTotalPoints);
    el.sweepStopInput.addEventListener('input', updateSweepTotalPoints);
    el.sweepStepInput.addEventListener('input', updateSweepTotalPoints);

    fillForcedCapOptions(state.config.capacitors[0] ? state.config.capacitors[0].index : 0);
    applyInputDefaults(false);
    el.amplitude.value = state.config.general.defaultAmplitudeVpp;
    el.offset.value = state.config.general.defaultOffsetV;
    renderRecords();
    renderSettings(state.config);
    updateSweepEmptyCapCount();
    initLiveControlUI();
  }

  document.addEventListener('DOMContentLoaded', init);
})();




