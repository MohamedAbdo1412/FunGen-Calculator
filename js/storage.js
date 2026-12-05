/*
 * LocalStorage persistence for settings and saved configurations.
 *
 * Each record embeds the complete calculation report AND a deep hardware
 * configuration snapshot, so later changes to global Settings cannot alter
 * historical results.
 */
(function (global) {
  'use strict';

  var FUNGEN = global.FUNGEN = global.FUNGEN || {};
  var SETTINGS_KEY = 'fungen.calculator.settings.v1';
  var RECORDS_KEY = 'fungen.calculator.records.v1';
  var RECORD_FORMAT = 'fungen-record';
  var COLLECTION_FORMAT = 'fungen-records';
  var FORMAT_VERSION = 1;

  function getStorage() {
    try {
      if (typeof global.localStorage !== 'undefined' && global.localStorage) return global.localStorage;
      if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    } catch (e) {
      return null;
    }
    return null;
  }

  function available() {
    return !!getStorage();
  }

  function readJSON(key, fallback) {
    var store = getStorage();
    if (!store) return FUNGEN.config.deepClone(fallback);
    try {
      var text = store.getItem(key);
      if (text === null) return FUNGEN.config.deepClone(fallback);
      return JSON.parse(text);
    } catch (e) {
      return FUNGEN.config.deepClone(fallback);
    }
  }

  function writeJSON(key, value) {
    var store = getStorage();
    if (!store) throw new Error('LocalStorage is not available in this browser context.');
    store.setItem(key, JSON.stringify(value));
    return value;
  }

  function loadSettings() {
    var stored = readJSON(SETTINGS_KEY, null);
    if (!stored || typeof stored !== 'object') return FUNGEN.config.defaults();
    return FUNGEN.config.deepMerge(FUNGEN.config.defaults(), stored);
  }

  function saveSettings(config) {
    var merged = FUNGEN.config.deepMerge(FUNGEN.config.defaults(), config);
    writeJSON(SETTINGS_KEY, merged);
    return merged;
  }

  function clearSettings() {
    var store = getStorage();
    if (store) store.removeItem(SETTINGS_KEY);
    return FUNGEN.config.defaults();
  }

  function loadRecords() {
    var records = readJSON(RECORDS_KEY, []);
    if (!Array.isArray(records)) return [];
    return records.filter(function (r) {
      return r && typeof r === 'object' && r.id && r.name;
    });
  }

  function saveRecords(records) {
    if (!Array.isArray(records)) throw new Error('Record collection must be an array.');
    writeJSON(RECORDS_KEY, records);
    return records;
  }

  function newId() {
    var rand = Math.floor(Math.random() * 0x100000000).toString(36);
    return 'rec_' + Date.now().toString(36) + '_' + rand;
  }

  function isoNow() {
    return new Date().toISOString();
  }

  function buildRecord(report, name) {
    var input = report.input || {};
    var general = report.general || {};
    var dac = report.dacSummary || {};
    var cap = report.capacitor || {};
    var selected = cap.selected || null;
    var timestamp = isoNow();
    var recordName = String(name || input.name || general.configurationName || 'Untitled configuration').trim();
    if (!recordName) recordName = 'Untitled configuration';

    return {
      id: newId(),
      format: RECORD_FORMAT,
      formatVersion: FORMAT_VERSION,
      name: recordName,
      notes: '',
      createdAt: timestamp,
      updatedAt: timestamp,
      input: FUNGEN.config.deepClone(input),
      requestedFrequency: general.requestedFrequency,
      signalType: general.signalType,
      amplitudeMode: general.amplitudeMode,
      amplitudeVpp: general.requestedAmplitudeVpp,
      dcOffset: general.requestedOffset,
      capMode: general.capMode,
      selectedCapacitor: selected ? {
        index: selected.index,
        label: selected.label,
        capacitance: selected.capacitance,
        muxBinary: selected.mux ? selected.mux.binary : null
      } : null,
      vcaModel: general.vcaModel,
      vcaControlVoltage: report.vca ? report.vca.requiredControlVoltage : null,
      vcoControlVoltage: report.vco ? report.vco.requiredControlVoltage : null,
      offsetDacVoltage: report.offset ? report.offset.requiredDacVoltage : null,
      dacCodes: {
        vca: dac.vca ? { code: dac.vca.code, hex: dac.vca.hex, binary: dac.vca.binary } : null,
        vco: dac.vco ? { code: dac.vco.code, hex: dac.vco.hex, binary: dac.vco.binary } : null,
        offset: dac.offset ? { code: dac.offset.code, hex: dac.offset.hex, binary: dac.offset.binary } : null
      },
      dacAssignments: {
        vca: dac.vca ? assignOf(dac.vca) : null,
        vco: dac.vco ? assignOf(dac.vco) : null,
        offset: dac.offset ? assignOf(dac.offset) : null
      },
      capMuxIndex: selected ? selected.index : null,
      signalMuxIndex: report.signalMux ? report.signalMux.index : null,
      signalMuxBinary: report.signalMux ? report.signalMux.binary : null,
      valid: !!report.valid,
      status: report.status,
      errors: FUNGEN.config.deepClone(report.errors || []),
      warnings: FUNGEN.config.deepClone(report.warnings || []),
      report: FUNGEN.config.deepClone(report),
      hardwareSnapshot: FUNGEN.config.deepClone(report.configSnapshot)
    };
  }

  function assignOf(panel) {
    return {
      device: panel.device,
      channel: panel.channel,
      csPin: panel.csPin,
      logical: panel.logical
    };
  }

  function addRecord(record) {
    var records = loadRecords();
    records.push(record);
    saveRecords(records);
    return record;
  }

  function updateRecord(id, patch) {
    var records = loadRecords();
    var idx = -1;
    for (var i = 0; i < records.length; i++) {
      if (records[i].id === id) { idx = i; break; }
    }
    if (idx === -1) throw new Error('Record not found: ' + id);
    var updated = FUNGEN.config.deepMerge(records[idx], patch || {});
    updated.id = records[idx].id;
    updated.createdAt = records[idx].createdAt;
    updated.updatedAt = isoNow();
    records[idx] = updated;
    saveRecords(records);
    return updated;
  }

  function replaceRecord(record) {
    var records = loadRecords();
    var idx = -1;
    for (var i = 0; i < records.length; i++) {
      if (records[i].id === record.id) { idx = i; break; }
    }
    if (idx === -1) records.push(record);
    else records[idx] = record;
    saveRecords(records);
    return record;
  }

  function deleteRecord(id) {
    var records = loadRecords();
    var next = records.filter(function (r) { return r.id !== id; });
    saveRecords(next);
    return records.length !== next.length;
  }

  function duplicateRecord(id) {
    var records = loadRecords();
    var source = null;
    for (var i = 0; i < records.length; i++) {
      if (records[i].id === id) { source = records[i]; break; }
    }
    if (!source) throw new Error('Record not found: ' + id);
    var copy = FUNGEN.config.deepClone(source);
    copy.id = newId();
    copy.name = source.name + ' (copy)';
    copy.createdAt = isoNow();
    copy.updatedAt = copy.createdAt;
    records.push(copy);
    saveRecords(records);
    return copy;
  }

  function serializeRecord(record) {
    return JSON.stringify({
      type: RECORD_FORMAT,
      version: FORMAT_VERSION,
      exportedAt: isoNow(),
      record: record
    }, null, 2);
  }

  function serializeAll(records) {
    return JSON.stringify({
      type: COLLECTION_FORMAT,
      version: FORMAT_VERSION,
      exportedAt: isoNow(),
      count: records.length,
      records: records
    }, null, 2);
  }

  function sanitizeImportedRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!raw.report || typeof raw.report !== 'object') return null;
    var rec = FUNGEN.config.deepClone(raw);
    if (!rec.id) rec.id = newId();
    if (!rec.name) rec.name = 'Imported configuration';
    if (!rec.createdAt) rec.createdAt = isoNow();
    rec.updatedAt = rec.updatedAt || rec.createdAt;
    if (!rec.hardwareSnapshot && rec.report.configSnapshot) {
      rec.hardwareSnapshot = FUNGEN.config.deepClone(rec.report.configSnapshot);
    }
    if (!rec.input && rec.report.input) rec.input = FUNGEN.config.deepClone(rec.report.input);
    return rec;
  }

  function parseImport(text) {
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: 'The selected file is not valid JSON.', records: [] };
    }

    var rawRecords = [];
    if (Array.isArray(parsed)) rawRecords = parsed;
    else if (parsed && parsed.type === COLLECTION_FORMAT && Array.isArray(parsed.records)) rawRecords = parsed.records;
    else if (parsed && parsed.type === RECORD_FORMAT && parsed.record) rawRecords = [parsed.record];
    else if (parsed && parsed.records && Array.isArray(parsed.records)) rawRecords = parsed.records;
    else if (parsed && parsed.report) rawRecords = [parsed];
    else return { ok: false, error: 'Unrecognized FUNGEN export format.', records: [] };

    var valid = [];
    var rejected = 0;
    rawRecords.forEach(function (r) {
      var clean = sanitizeImportedRecord(r);
      if (clean) valid.push(clean);
      else rejected++;
    });

    if (!valid.length) {
      return { ok: false, error: 'No valid records found in the file.', records: [], rejected: rejected };
    }
    return { ok: true, error: null, records: valid, rejected: rejected };
  }

  function mergeRecords(existing, incoming, mode) {
    var byId = {};
    var result = [];
    existing.forEach(function (r) {
      byId[r.id] = r;
      result.push(r);
    });
    incoming.forEach(function (r) {
      if (byId[r.id]) {
        byId[r.id] = r;
        if (mode === 'replace') {
          for (var i = 0; i < result.length; i++) {
            if (result[i].id === r.id) { result[i] = r; break; }
          }
        } else {
          var clone = FUNGEN.config.deepClone(r);
          clone.id = newId();
          if (mode === 'copy') clone.name = r.name + ' (imported)';
          result.push(clone);
        }
      } else {
        byId[r.id] = r;
        result.push(r);
      }
    });
    return result;
  }

  FUNGEN.storage = {
    SETTINGS_KEY: SETTINGS_KEY,
    RECORDS_KEY: RECORDS_KEY,
    available: available,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    clearSettings: clearSettings,
    loadRecords: loadRecords,
    saveRecords: saveRecords,
    buildRecord: buildRecord,
    addRecord: addRecord,
    updateRecord: updateRecord,
    replaceRecord: replaceRecord,
    deleteRecord: deleteRecord,
    duplicateRecord: duplicateRecord,
    serializeRecord: serializeRecord,
    serializeAll: serializeAll,
    parseImport: parseImport,
    mergeRecords: mergeRecords,
    newId: newId
  };
})(typeof window !== 'undefined' ? window : globalThis);
