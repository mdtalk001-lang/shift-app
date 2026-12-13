/**
 * Shift Tracker — Live Google Sheets Sync Backend
 *
 * Setup (2 minutes):
 * 1. Open Google Sheets and create a new spreadsheet (e.g. "Shift Tracker").
 * 2. Go to Extensions -> Apps Script.
 * 3. Delete any code in Code.gs and paste this entire file.
 * 4. Click Save, then Deploy -> New deployment.
 * 5. Select type: "Web app".
 *    - Execute as: "Me"
 *    - Who has access: "Anyone"
 * 6. Click Deploy, authorize permissions, and copy the Web App URL.
 * 7. Paste that URL into the Shift app under Settings -> Google Sheets Sync.
 */

const SHEET_NAME = 'Shifts';
// Optional: set a personal passphrase here AND in the app Settings for extra security.
// Leave empty ("") for zero-friction personal use.
const SECRET_KEY = '';

const HEADERS = [
  'ID',
  'Date',
  'Employer',
  'Employer ID',
  'Clock In',
  'Clock Out',
  'Gross Hours',
  'Break Total (min)',
  'Break Paid (min)',
  'Break Unpaid (min)',
  'Paid Hours',
  'Rate ($/hr)',
  'Overtime',
  'OT Hours',
  'OT Multiplier',
  'Regular Pay ($)',
  'Overtime Pay ($)',
  'Total Pay ($)',
  'Note',
  'Updated At'
];

function getOrCreateSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    const headerRange = sheet.getRange(1, 1, 1, HEADERS.length);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#18181B');
    headerRange.setFontColor('#FAFAFA');
    sheet.setFrozenRows(1);
    sheet.autoResizeColumns(1, HEADERS.length);
  }
  return sheet;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function checkSecret(provided) {
  if (!SECRET_KEY) return true;
  return String(provided || '') === SECRET_KEY;
}

function formatDateCell(val, tz) {
  if (val instanceof Date) {
    return Utilities.formatDate(val, tz, 'yyyy-MM-dd');
  }
  return String(val || '').trim();
}

function formatTimeCell(val, tz) {
  if (val instanceof Date) {
    return Utilities.formatDate(val, tz, 'HH:mm');
  }
  return String(val || '').trim();
}

function shiftToRow(s) {
  const grossMins = computeGrossMins(s.startTime, s.endTime);
  const breakTotal = Math.max(0, Math.round(Number(s.breakTotalMins) || 0));
  const breakPaid = Math.min(breakTotal, Math.max(0, Math.round(Number(s.breakPaidMins) || 0)));
  const breakUnpaid = Math.max(0, breakTotal - breakPaid);
  const paidMins = Math.max(0, grossMins - breakUnpaid);
  const paidHours = round2(paidMins / 60);
  const grossHours = round2(grossMins / 60);
  const rate = Math.max(0, Number(s.hourlyRate) || 0);
  const hasOT = Boolean(s.hasOvertime);
  const otMult = Math.max(1, Number(s.overtimeMultiplier) || 1.5);
  const otHours = hasOT ? round2(Math.min(paidHours, Math.max(0, Number(s.overtimeHours) || 0))) : 0;
  const regHours = round2(Math.max(0, paidHours - otHours));
  const regPay = round2(regHours * rate);
  const otPay = round2(otHours * rate * otMult);
  const totalPay = round2(regPay + otPay);

  return [
    String(s.id || ''),
    String(s.date || ''),
    String(s.employerName || ''),
    String(s.employerId || ''),
    String(s.startTime || ''),
    String(s.endTime || ''),
    grossHours,
    breakTotal,
    breakPaid,
    breakUnpaid,
    paidHours,
    rate,
    hasOT ? 'Yes' : 'No',
    otHours,
    otMult,
    regPay,
    otPay,
    totalPay,
    String(s.note || ''),
    String(s.updatedAt || new Date().toISOString())
  ];
}

function rowToShift(row, tz) {
  const overtimeRaw = String(row[12] || '').toLowerCase();
  const hasOvertime = overtimeRaw === 'yes' || overtimeRaw === 'true' || overtimeRaw === '1';
  return {
    id: String(row[0] || '').trim(),
    date: formatDateCell(row[1], tz),
    employerName: String(row[2] || '').trim(),
    employerId: String(row[3] || '').trim() || (String(row[2] || '').toLowerCase().indexOf('jad') >= 0 ? 'dr_jad' : 'sante_alliance'),
    startTime: formatTimeCell(row[4], tz),
    endTime: formatTimeCell(row[5], tz),
    breakTotalMins: Number(row[7]) || 0,
    breakPaidMins: Number(row[8]) || 0,
    hourlyRate: Number(row[11]) || 0,
    hasOvertime: hasOvertime,
    overtimeHours: Number(row[13]) || 0,
    overtimeMultiplier: Number(row[14]) || 1.5,
    note: String(row[18] || ''),
    updatedAt: row[19] instanceof Date ? row[19].toISOString() : String(row[19] || '')
  };
}

function computeGrossMins(startTime, endTime) {
  const s = parseHM(startTime);
  const e = parseHM(endTime);
  if (s === null || e === null) return 0;
  let diff = e - s;
  if (diff < 0) diff += 1440; // overnight shift
  return diff;
}

function parseHM(str) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatDataRow(sheet, rowIndex) {
  // Keep Date, Clock In, Clock Out as plain text so Sheets never mangles times
  sheet.getRange(rowIndex, 2).setNumberFormat('@');
  sheet.getRange(rowIndex, 5, 1, 2).setNumberFormat('@');
  // Currency columns: Rate (12), Regular Pay (16), Overtime Pay (17), Total Pay (18)
  sheet.getRange(rowIndex, 12).setNumberFormat('$#,##0.00');
  sheet.getRange(rowIndex, 16, 1, 3).setNumberFormat('$#,##0.00');
}

function findRowById(sheet, id) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim() === String(id).trim()) {
      return i + 2;
    }
  }
  return -1;
}

function upsertShift(sheet, shift) {
  if (!shift || !shift.id) return;
  const rowValues = shiftToRow(shift);
  const existingRow = findRowById(sheet, shift.id);
  if (existingRow > 0) {
    const range = sheet.getRange(existingRow, 1, 1, HEADERS.length);
    formatDataRow(sheet, existingRow);
    range.setValues([rowValues]);
  } else {
    const nextRow = sheet.getLastRow() + 1;
    formatDataRow(sheet, nextRow);
    sheet.getRange(nextRow, 1, 1, HEADERS.length).setValues([rowValues]);
  }
}

function deleteShiftById(sheet, id) {
  if (!id) return false;
  const row = findRowById(sheet, id);
  if (row > 0) {
    sheet.deleteRow(row);
    return true;
  }
  return false;
}

function doGet(e) {
  try {
    const key = e && e.parameter ? e.parameter.key : '';
    if (!checkSecret(key)) {
      return jsonResponse({ ok: false, error: 'Unauthorized' });
    }
    const sheet = getOrCreateSheet();
    const lastRow = sheet.getLastRow();
    const tz = Session.getScriptTimeZone();
    const shifts = [];
    if (lastRow >= 2) {
      const data = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
      for (let i = 0; i < data.length; i++) {
        if (String(data[i][0] || '').trim()) {
          shifts.push(rowToShift(data[i], tz));
        }
      }
    }
    return jsonResponse({ ok: true, shifts: shifts });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!checkSecret(payload.key)) {
      return jsonResponse({ ok: false, error: 'Unauthorized' });
    }

    const sheet = getOrCreateSheet();
    const action = payload.action;

    if (action === 'ping') {
      return jsonResponse({ ok: true, message: 'Connected to Shift Tracker Sheet' });
    }

    if (action === 'upsert') {
      upsertShift(sheet, payload.shift);
      return jsonResponse({ ok: true, action: 'upsert', id: payload.shift && payload.shift.id });
    }

    if (action === 'delete') {
      const deleted = deleteShiftById(sheet, payload.id);
      return jsonResponse({ ok: true, action: 'delete', id: payload.id, deleted: deleted });
    }

    if (action === 'syncAll') {
      const shifts = Array.isArray(payload.shifts) ? payload.shifts : [];
      const deletedIds = Array.isArray(payload.deletedIds) ? payload.deletedIds : [];
      for (let i = 0; i < deletedIds.length; i++) {
        deleteShiftById(sheet, deletedIds[i]);
      }
      for (let i = 0; i < shifts.length; i++) {
        upsertShift(sheet, shifts[i]);
      }
      return jsonResponse({ ok: true, action: 'syncAll', count: shifts.length });
    }

    return jsonResponse({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
