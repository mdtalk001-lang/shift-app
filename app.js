(() => {
  'use strict';

  const STORAGE_KEYS = {
    settings: 'shiftApp_settings_v1',
    shifts: 'shiftApp_shifts_v1',
    active: 'shiftApp_active_v1',
    deletedIds: 'shiftApp_deletedIds_v1'
  };

  const DEFAULT_SETTINGS = {
    employers: {
      dr_jad: {
        id: 'dr_jad',
        name: 'Dr. Jad',
        shortName: 'Dr. Jad',
        rate: 35,
        defaultBreakTotalMins: 0,
        defaultBreakPaidMins: 0
      },
      sante_alliance: {
        id: 'sante_alliance',
        name: 'Sante Alliance Health Medical Clinic',
        shortName: 'Sante Alliance',
        rate: 23,
        defaultBreakTotalMins: 60,
        defaultBreakPaidMins: 30
      }
    },
    defaultOtMultiplier: 1.5,
    biweeklyAnchor: getDefaultBiweeklyAnchor(),
    sheetUrl: '',
    sheetKey: '',
    autoSync: true,
    selectedEmployerId: 'dr_jad'
  };

  let settings = loadSettings();
  let shifts = loadJson(STORAGE_KEYS.shifts, []);
  let activeShift = loadJson(STORAGE_KEYS.active, null);
  let deletedIds = loadJson(STORAGE_KEYS.deletedIds, []);

  // UI state
  let currentTab = 'clock';
  let filterPeriod = 'week';
  let filterEmployer = 'all';
  let modalMode = 'add'; // 'add' | 'clockout' | 'edit'
  let editingShiftId = null;
  let modalEmployerId = settings.selectedEmployerId || 'dr_jad';
  let modalBreakPreset = 'none'; // 'none' | 'std60' | 'unpaid30' | 'custom'
  let modalHasOvertime = false;
  let confirmDeleteArmed = false;
  let confirmDeleteTimer = null;
  let confirmCancelArmed = false;
  let confirmCancelTimer = null;
  let confirmClearArmed = false;
  let confirmClearTimer = null;
  let syncInFlight = false;
  let toastTimer = null;

  const $ = (id) => document.getElementById(id);

  // ---------- Utilities ----------
  function getDefaultBiweeklyAnchor() {
    const now = new Date();
    const day = now.getDay(); // 0=Sun, 1=Mon
    const diffToMon = (day + 6) % 7;
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMon);
    return toLocalDateStr(monday);
  }

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      showToast('Storage full — export a backup');
    }
  }

  function loadSettings() {
    const saved = loadJson(STORAGE_KEYS.settings, null);
    if (!saved) return structuredCloneCompat(DEFAULT_SETTINGS);
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      employers: {
        dr_jad: { ...DEFAULT_SETTINGS.employers.dr_jad, ...(saved.employers && saved.employers.dr_jad) },
        sante_alliance: { ...DEFAULT_SETTINGS.employers.sante_alliance, ...(saved.employers && saved.employers.sante_alliance) }
      }
    };
  }

  function structuredCloneCompat(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function pad2(n) {
    return String(Math.floor(Math.abs(n))).padStart(2, '0');
  }

  function toLocalDateStr(dateObj) {
    return `${dateObj.getFullYear()}-${pad2(dateObj.getMonth() + 1)}-${pad2(dateObj.getDate())}`;
  }

  function toLocalTimeStr(dateObj) {
    return `${pad2(dateObj.getHours())}:${pad2(dateObj.getMinutes())}`;
  }

  function parseHM(str) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (h > 23 || min > 59) return null;
    return h * 60 + min;
  }

  function formatDurationHMS(totalSeconds) {
    const sec = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  }

  function formatMoney(amount) {
    const n = Number.isFinite(amount) ? amount : 0;
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function formatHours(hours) {
    const n = Number.isFinite(hours) ? hours : 0;
    return `${n.toFixed(2)}h`;
  }

  function formatFriendlyDate(dateStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
    if (!m) return dateStr || '';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function format12h(timeStr) {
    const mins = parseHM(timeStr);
    if (mins === null) return timeStr || '';
    const h24 = Math.floor(mins / 60);
    const m = mins % 60;
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 || 12;
    return `${h12}:${pad2(m)} ${ampm}`;
  }

  function round2(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function generateId() {
    return `sh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  // ---------- Core Pay & Break Calculations ----------
  function computeMetrics(shift) {
    const startMin = parseHM(shift.startTime);
    const endMin = parseHM(shift.endTime);
    let grossMins = 0;
    let overnight = false;

    if (startMin !== null && endMin !== null) {
      grossMins = endMin - startMin;
      if (grossMins < 0) {
        grossMins += 1440;
        overnight = true;
      }
    }

    const breakTotalMins = Math.max(0, Math.round(Number(shift.breakTotalMins) || 0));
    const breakPaidMins = Math.min(breakTotalMins, Math.max(0, Math.round(Number(shift.breakPaidMins) || 0)));
    const breakUnpaidMins = Math.max(0, breakTotalMins - breakPaidMins);
    const paidMins = Math.max(0, grossMins - breakUnpaidMins);
    const grossHours = grossMins / 60;
    const paidHours = paidMins / 60;

    const rate = Math.max(0, Number(shift.hourlyRate) || 0);
    const otMultiplier = Math.max(1, Number(shift.overtimeMultiplier) || settings.defaultOtMultiplier || 1.5);
    const hasOvertime = Boolean(shift.hasOvertime);
    const otHours = hasOvertime ? Math.min(paidHours, Math.max(0, Number(shift.overtimeHours) || 0)) : 0;
    const regularHours = Math.max(0, paidHours - otHours);

    const regularPay = regularHours * rate;
    const overtimePay = otHours * rate * otMultiplier;
    const totalPay = regularPay + overtimePay;

    return {
      grossMins,
      grossHours,
      overnight,
      breakTotalMins,
      breakPaidMins,
      breakUnpaidMins,
      paidMins,
      paidHours,
      rate,
      hasOvertime,
      otMultiplier,
      otHours,
      regularHours,
      regularPay,
      overtimePay,
      totalPay
    };
  }

  function formatBreakPresetLabel(total, paid) {
    if (!total) return 'No break';
    if (paid > 0) return `${total === 60 ? '1h' : total + 'm'} (${paid}m pd)`;
    return `${total}m unpaid`;
  }

  function detectBreakPreset(total, paid) {
    const t = Math.round(Number(total) || 0);
    const p = Math.round(Number(paid) || 0);
    if (t === 0 && p === 0) return 'none';
    if (t === 60 && p === 30) return 'std60';
    if (t === 30 && p === 0) return 'unpaid30';
    return 'custom';
  }

  // ---------- Live Clock Logic ----------
  function getActiveBreakMs(nowMs = Date.now()) {
    if (!activeShift) return 0;
    let total = 0;
    for (const iv of activeShift.breakIntervals || []) {
      const s = Date.parse(iv.startIso);
      const e = Date.parse(iv.endIso);
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
        total += e - s;
      }
    }
    if (activeShift.onBreakSinceIso) {
      const s = Date.parse(activeShift.onBreakSinceIso);
      if (Number.isFinite(s) && nowMs > s) {
        total += nowMs - s;
      }
    }
    return total;
  }

  function startClockIn() {
    if (activeShift) return;
    activeShift = {
      employerId: settings.selectedEmployerId || 'dr_jad',
      startIso: new Date().toISOString(),
      breakIntervals: [],
      onBreakSinceIso: null
    };
    saveJson(STORAGE_KEYS.active, activeShift);
    renderClockView();
    const emp = settings.employers[activeShift.employerId];
    showToast(`Clocked in · ${emp ? emp.shortName : 'Shift'}`);
  }

  function toggleLiveBreak() {
    if (!activeShift) return;
    const nowIso = new Date().toISOString();
    if (activeShift.onBreakSinceIso) {
      activeShift.breakIntervals.push({
        startIso: activeShift.onBreakSinceIso,
        endIso: nowIso
      });
      activeShift.onBreakSinceIso = null;
      showToast('Break ended');
    } else {
      activeShift.onBreakSinceIso = nowIso;
      showToast('Break started');
    }
    saveJson(STORAGE_KEYS.active, activeShift);
    renderClockView();
  }

  function cancelActiveShift() {
    if (!activeShift) return;
    const btn = $('btnCancelShift');
    if (!confirmCancelArmed) {
      confirmCancelArmed = true;
      btn.textContent = 'Confirm?';
      btn.classList.add('btn-danger-ghost');
      clearTimeout(confirmCancelTimer);
      confirmCancelTimer = setTimeout(() => {
        confirmCancelArmed = false;
        btn.textContent = 'Cancel';
        btn.classList.remove('btn-danger-ghost');
      }, 3200);
      return;
    }
    clearTimeout(confirmCancelTimer);
    confirmCancelArmed = false;
    btn.textContent = 'Cancel';
    btn.classList.remove('btn-danger-ghost');
    activeShift = null;
    localStorage.removeItem(STORAGE_KEYS.active);
    renderClockView();
    showToast('Shift discarded');
  }

  function beginClockOut() {
    if (!activeShift) return;
    const now = new Date();
    const startDate = new Date(activeShift.startIso);
    const emp = settings.employers[activeShift.employerId] || settings.employers.dr_jad;

    const liveBreakMins = Math.round(getActiveBreakMs(now.getTime()) / 60000);
    let breakTotalMins = emp.defaultBreakTotalMins;
    let breakPaidMins = emp.defaultBreakPaidMins;

    // If user used live break timer (>= 1 min), pre-fill with actual timed break
    if (liveBreakMins >= 1) {
      breakTotalMins = liveBreakMins;
      breakPaidMins = Math.min(liveBreakMins, emp.defaultBreakPaidMins);
    }

    openShiftModal({
      mode: 'clockout',
      shift: {
        employerId: emp.id,
        date: toLocalDateStr(startDate),
        startTime: toLocalTimeStr(startDate),
        endTime: toLocalTimeStr(now),
        hourlyRate: emp.rate,
        breakTotalMins,
        breakPaidMins,
        hasOvertime: false,
        overtimeHours: 0,
        overtimeMultiplier: settings.defaultOtMultiplier || 1.5,
        note: ''
      }
    });
  }

  function tickLiveTimer() {
    if (!activeShift) return;
    const nowMs = Date.now();
    const startMs = Date.parse(activeShift.startIso);
    const elapsedSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
    const breakMs = getActiveBreakMs(nowMs);
    const breakSec = Math.floor(breakMs / 1000);
    const emp = settings.employers[activeShift.employerId] || settings.employers.dr_jad;

    $('timerReadout').textContent = formatDurationHMS(elapsedSec);

    // Live estimate: if they timed breaks, deduct unpaid portion above defaultBreakPaidMins
    const breakMins = breakSec / 60;
    const unpaidBreakMins = breakMins > 0 ? Math.max(0, breakMins - emp.defaultBreakPaidMins) : 0;
    const paidHoursSoFar = Math.max(0, (elapsedSec / 60 - unpaidBreakMins) / 60);
    const estPay = paidHoursSoFar * emp.rate;

    const startStr = format12h(toLocalTimeStr(new Date(startMs)));
    $('timerSub').innerHTML = `Started ${startStr} · Est. <strong>${formatMoney(estPay)}</strong>`;

    const banner = $('breakLiveBanner');
    if (activeShift.onBreakSinceIso) {
      const curBreakSec = Math.max(0, Math.floor((nowMs - Date.parse(activeShift.onBreakSinceIso)) / 1000));
      banner.textContent = `On break · ${formatDurationHMS(breakSec)} total (${formatDurationHMS(curBreakSec)} current)`;
      banner.classList.remove('hidden');
      banner.classList.add('active');
    } else if (breakSec >= 1) {
      banner.textContent = `Break logged · ${formatDurationHMS(breakSec)}`;
      banner.classList.remove('hidden', 'active');
    } else {
      banner.classList.add('hidden');
    }
  }

  // ---------- Rendering ----------
  function renderEmployerMeta() {
    const jad = settings.employers.dr_jad;
    const sante = settings.employers.sante_alliance;
    $('cardMetaJad').textContent = `$${jad.rate}/hr · ${formatBreakPresetLabel(jad.defaultBreakTotalMins, jad.defaultBreakPaidMins)}`;
    $('cardMetaSante').textContent = `$${sante.rate}/hr · ${formatBreakPresetLabel(sante.defaultBreakTotalMins, sante.defaultBreakPaidMins)}`;
    $('modalMetaJad').textContent = `$${jad.rate}/hr · ${formatBreakPresetLabel(jad.defaultBreakTotalMins, jad.defaultBreakPaidMins)}`;
    $('modalMetaSante').textContent = `$${sante.rate}/hr · ${formatBreakPresetLabel(sante.defaultBreakTotalMins, sante.defaultBreakPaidMins)}`;
  }

  function renderClockView() {
    renderEmployerMeta();

    const activeEmpId = activeShift ? activeShift.employerId : (settings.selectedEmployerId || 'dr_jad');
    document.querySelectorAll('#clockEmployerGrid .employer-card').forEach((btn) => {
      const isSel = btn.dataset.employer === activeEmpId;
      btn.classList.toggle('selected', isSel);
      btn.disabled = Boolean(activeShift) && !isSel;
    });

    const statusEl = $('clockStatus');
    const statusText = $('clockStatusText');
    const emp = settings.employers[activeEmpId] || settings.employers.dr_jad;

    if (activeShift) {
      $('clockIdleActions').classList.add('hidden');
      $('clockActiveActions').classList.remove('hidden');

      const breakBtn = $('btnBreakToggle');
      if (activeShift.onBreakSinceIso) {
        statusEl.className = 'clock-status on-break';
        statusText.textContent = `On break · ${emp.shortName}`;
        breakBtn.textContent = 'End Break';
        breakBtn.className = 'btn btn-warn';
      } else {
        statusEl.className = 'clock-status live';
        statusText.textContent = `Clocked in · ${emp.shortName}`;
        breakBtn.textContent = 'Start Break';
        breakBtn.className = 'btn btn-secondary';
      }
      tickLiveTimer();
    } else {
      $('clockIdleActions').classList.remove('hidden');
      $('clockActiveActions').classList.add('hidden');
      statusEl.className = 'clock-status';
      statusText.textContent = `Ready · ${emp.shortName}`;
      $('timerReadout').textContent = '00:00:00';
      $('timerSub').textContent = `$${emp.rate}/hr · ${formatBreakPresetLabel(emp.defaultBreakTotalMins, emp.defaultBreakPaidMins)}`;
      $('breakLiveBanner').classList.add('hidden');
    }

    renderShiftList($('recentShiftList'), getSortedShifts().slice(0, 3), 'No shifts logged yet. Clock in or tap "+ Log Shift Manually".');
  }

  function getSortedShifts() {
    return [...shifts].sort((a, b) => {
      const ka = `${a.date || ''}T${a.startTime || '00:00'}`;
      const kb = `${b.date || ''}T${b.startTime || '00:00'}`;
      return kb.localeCompare(ka);
    });
  }

  function isShiftInPeriod(shift, period) {
    if (period === 'all') return true;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(shift.date || '');
    if (!m) return false;
    const shiftDate = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    if (period === 'week') {
      const diffToMon = (today.getDay() + 6) % 7;
      const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - diffToMon);
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
      return shiftDate >= start && shiftDate < end;
    }

    if (period === 'biweekly') {
      const anchorMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(settings.biweeklyAnchor || '');
      const anchor = anchorMatch
        ? new Date(Number(anchorMatch[1]), Number(anchorMatch[2]) - 1, Number(anchorMatch[3]))
        : new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
      const msPerDay = 86400000;
      const daysSinceAnchor = Math.floor((today - anchor) / msPerDay);
      const periodIndex = Math.floor(daysSinceAnchor / 14);
      const start = new Date(anchor.getTime() + periodIndex * 14 * msPerDay);
      const end = new Date(start.getTime() + 14 * msPerDay);
      return shiftDate >= start && shiftDate < end;
    }

    if (period === 'month') {
      return shiftDate.getFullYear() === today.getFullYear() && shiftDate.getMonth() === today.getMonth();
    }

    return true;
  }

  function getFilteredShifts() {
    return getSortedShifts().filter((s) => {
      if (filterEmployer !== 'all' && s.employerId !== filterEmployer) return false;
      return isShiftInPeriod(s, filterPeriod);
    });
  }

  function renderShiftsView() {
    const list = getFilteredShifts();
    let totalHours = 0;
    let totalPay = 0;
    let jadPay = 0;
    let jadHours = 0;
    let santePay = 0;
    let santeHours = 0;

    for (const s of list) {
      const m = computeMetrics(s);
      totalHours += m.paidHours;
      totalPay += m.totalPay;
      if (s.employerId === 'dr_jad') {
        jadPay += m.totalPay;
        jadHours += m.paidHours;
      } else {
        santePay += m.totalPay;
        santeHours += m.paidHours;
      }
    }

    $('sumHours').textContent = formatHours(totalHours);
    $('sumPay').textContent = formatMoney(totalPay);

    const splitEl = $('sumSplit');
    if (filterEmployer === 'all' && (jadHours > 0 || santeHours > 0)) {
      splitEl.classList.remove('hidden');
      splitEl.innerHTML = `
        <span class="split-item"><span class="emp-dot dr_jad"></span>Dr. Jad <strong>${formatMoney(jadPay)}</strong> (${jadHours.toFixed(1)}h)</span>
        <span class="split-item"><span class="emp-dot sante_alliance"></span>Sante <strong>${formatMoney(santePay)}</strong> (${santeHours.toFixed(1)}h)</span>
      `;
    } else {
      splitEl.classList.add('hidden');
    }

    renderShiftList($('allShiftList'), list, 'No shifts match this filter.');
  }

  function renderShiftList(container, list, emptyText) {
    if (!list.length) {
      container.innerHTML = `<div class="empty-state">${escapeHtml(emptyText)}</div>`;
      return;
    }

    container.innerHTML = list.map((s) => {
      const m = computeMetrics(s);
      const emp = settings.employers[s.employerId];
      const empShort = emp ? emp.shortName : (s.employerName || 'Shift');
      const dotClass = s.employerId === 'dr_jad' ? 'dr_jad' : 'sante_alliance';
      const tags = [];

      if (m.breakTotalMins > 0) {
        tags.push(`<span class="tag">${m.breakTotalMins}m brk${m.breakPaidMins > 0 ? ` (${m.breakPaidMins}m pd)` : ''}</span>`);
      }
      if (m.hasOvertime && m.otHours > 0) {
        tags.push(`<span class="tag ot">OT ${m.otHours.toFixed(2).replace(/\.00$/, '')}h · ${m.otMultiplier}x</span>`);
      }
      if (settings.sheetUrl && s.syncStatus === 'pending') {
        tags.push(`<span class="tag pending">Pending sync</span>`);
      }

      return `
        <button type="button" class="shift-item" data-shift-id="${escapeHtml(s.id)}">
          <div class="shift-left">
            <div class="shift-top">
              <span class="emp-dot ${dotClass}"></span>
              <span class="shift-emp">${escapeHtml(empShort)}</span>
              <span class="shift-date">· ${escapeHtml(formatFriendlyDate(s.date))}</span>
            </div>
            <div class="shift-sub tabular">
              <span>${escapeHtml(format12h(s.startTime))} – ${escapeHtml(format12h(s.endTime))}${m.overnight ? ' (+1d)' : ''}</span>
              ${tags.join('')}
            </div>
            ${s.note ? `<div class="shift-sub" style="color:var(--text-dim);">${escapeHtml(s.note)}</div>` : ''}
          </div>
          <div class="shift-right tabular">
            <span class="shift-pay">${formatMoney(m.totalPay)}</span>
            <span class="shift-hours">${formatHours(m.paidHours)}</span>
          </div>
        </button>
      `;
    }).join('');
  }

  function renderSettingsView() {
    const jad = settings.employers.dr_jad;
    const sante = settings.employers.sante_alliance;
    $('setJadRate').value = jad.rate;
    $('setJadBreakTotal').value = jad.defaultBreakTotalMins;
    $('setJadBreakPaid').value = jad.defaultBreakPaidMins;
    $('setSanteRate').value = sante.rate;
    $('setSanteBreakTotal').value = sante.defaultBreakTotalMins;
    $('setSanteBreakPaid').value = sante.defaultBreakPaidMins;
    $('setOtMult').value = settings.defaultOtMultiplier;
    $('setBiweeklyAnchor').value = settings.biweeklyAnchor || getDefaultBiweeklyAnchor();
    $('setSheetUrl').value = settings.sheetUrl || '';
    $('setSheetKey').value = settings.sheetKey || '';
    $('setAutoSync').checked = Boolean(settings.autoSync);
  }

  function updateSyncPill(stateOverride, labelOverride) {
    const pill = $('syncPill');
    const label = $('syncPillLabel');
    if (stateOverride) {
      pill.dataset.state = stateOverride;
      label.textContent = labelOverride || stateOverride;
      return;
    }
    if (!settings.sheetUrl) {
      pill.dataset.state = 'local';
      label.textContent = 'Local';
      return;
    }
    if (syncInFlight) {
      pill.dataset.state = 'syncing';
      label.textContent = 'Syncing…';
      return;
    }
    const pendingCount = shifts.filter((s) => s.syncStatus === 'pending').length + deletedIds.length;
    if (pendingCount > 0) {
      pill.dataset.state = 'pending';
      label.textContent = navigator.onLine ? `Sync (${pendingCount})` : `Offline (${pendingCount})`;
      return;
    }
    pill.dataset.state = 'synced';
    label.textContent = 'Sheets Live';
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---------- Modal: Add / Clock Out / Edit ----------
  function openShiftModal({ mode, shift }) {
    modalMode = mode;
    editingShiftId = mode === 'edit' ? shift.id : null;
    confirmDeleteArmed = false;
    clearTimeout(confirmDeleteTimer);

    $('sheetTitle').textContent =
      mode === 'clockout' ? 'Confirm Shift' :
      mode === 'edit' ? 'Edit Shift' : 'Add Shift';

    $('btnSaveShift').textContent =
      mode === 'clockout' ? 'Clock Out & Save' :
      mode === 'edit' ? 'Save Changes' : 'Save Shift';

    const delBtn = $('btnDeleteShift');
    delBtn.textContent = 'Delete Shift';
    delBtn.classList.toggle('hidden', mode !== 'edit');

    renderEmployerMeta();

    modalEmployerId = shift.employerId || settings.selectedEmployerId || 'dr_jad';
    updateModalEmployerSelection();

    $('fDate').value = shift.date || toLocalDateStr(new Date());
    $('fStart').value = shift.startTime || '09:00';
    $('fEnd').value = shift.endTime || '17:00';
    $('fRate').value = shift.hourlyRate;
    $('fBreakTotal').value = shift.breakTotalMins ?? 0;
    $('fBreakPaid').value = shift.breakPaidMins ?? 0;

    modalBreakPreset = detectBreakPreset(shift.breakTotalMins, shift.breakPaidMins);
    updateModalBreakUI();

    modalHasOvertime = Boolean(shift.hasOvertime);
    $('fOtHours').value = shift.overtimeHours || 0;
    $('fOtMult').value = shift.overtimeMultiplier || settings.defaultOtMultiplier || 1.5;
    updateModalOvertimeUI();

    $('fNote').value = shift.note || '';

    updateModalPreview();
    $('shiftModal').classList.add('open');
  }

  function closeShiftModal() {
    $('shiftModal').classList.remove('open');
    confirmDeleteArmed = false;
    clearTimeout(confirmDeleteTimer);
  }

  function updateModalEmployerSelection() {
    document.querySelectorAll('#modalEmployerGrid .employer-card').forEach((btn) => {
      btn.classList.toggle('selected', btn.dataset.employer === modalEmployerId);
    });
  }

  function applyEmployerDefaultsToModal(empId) {
    const emp = settings.employers[empId];
    if (!emp) return;
    $('fRate').value = emp.rate;
    $('fBreakTotal').value = emp.defaultBreakTotalMins;
    $('fBreakPaid').value = emp.defaultBreakPaidMins;
    modalBreakPreset = detectBreakPreset(emp.defaultBreakTotalMins, emp.defaultBreakPaidMins);
    updateModalBreakUI();
    updateModalPreview();
  }

  function updateModalBreakUI() {
    document.querySelectorAll('#breakPresetRow .chip').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.break === modalBreakPreset);
    });
    $('customBreakFields').classList.toggle('hidden', modalBreakPreset !== 'custom');
  }

  function updateModalOvertimeUI() {
    document.querySelectorAll('#otToggleGroup .seg-btn').forEach((btn) => {
      const isYes = btn.dataset.ot === 'yes';
      btn.classList.toggle('active', isYes === modalHasOvertime);
    });
    $('overtimeFields').classList.toggle('hidden', !modalHasOvertime);
  }

  function readModalDraft() {
    const emp = settings.employers[modalEmployerId] || settings.employers.dr_jad;
    return {
      id: editingShiftId || generateId(),
      employerId: emp.id,
      employerName: emp.name,
      date: $('fDate').value,
      startTime: $('fStart').value,
      endTime: $('fEnd').value,
      hourlyRate: parseFloat($('fRate').value) || 0,
      breakTotalMins: Math.max(0, Math.round(parseFloat($('fBreakTotal').value) || 0)),
      breakPaidMins: Math.max(0, Math.round(parseFloat($('fBreakPaid').value) || 0)),
      hasOvertime: modalHasOvertime,
      overtimeHours: modalHasOvertime ? Math.max(0, parseFloat($('fOtHours').value) || 0) : 0,
      overtimeMultiplier: Math.max(1, parseFloat($('fOtMult').value) || settings.defaultOtMultiplier || 1.5),
      note: $('fNote').value.trim()
    };
  }

  function updateModalPreview() {
    const draft = readModalDraft();
    const m = computeMetrics(draft);

    $('overnightBadge').classList.toggle('hidden', !m.overnight);

    if (m.breakTotalMins === 0) {
      $('breakDeductionHint').textContent = '· 0m deducted';
    } else if (m.breakUnpaidMins === 0) {
      $('breakDeductionHint').textContent = `· ${m.breakTotalMins}m fully paid`;
    } else {
      $('breakDeductionHint').textContent = `· ${m.breakUnpaidMins}m unpaid deducted`;
    }

    const lines = [];
    if (m.hasOvertime && m.otHours > 0) {
      lines.push(`<span>Paid ${formatHours(m.paidHours)} · Reg ${m.regularHours.toFixed(2)}h + OT ${m.otHours.toFixed(2)}h (${m.otMultiplier}x)</span>`);
      lines.push(`<span>${formatMoney(m.regularPay)} + ${formatMoney(m.overtimePay)} OT</span>`);
    } else {
      lines.push(`<span>Paid ${formatHours(m.paidHours)} @ ${formatMoney(m.rate)}/hr</span>`);
      if (m.breakTotalMins > 0) {
        lines.push(`<span>Gross ${formatHours(m.grossHours)} − ${m.breakUnpaidMins}m unpaid break</span>`);
      }
    }

    $('previewBreakdown').innerHTML = lines.join('');
    $('previewTotal').textContent = formatMoney(m.totalPay);
  }

  async function handleSaveShift(e) {
    e.preventDefault();
    const draft = readModalDraft();

    if (!draft.date || !draft.startTime || !draft.endTime) {
      showToast('Enter date, clock in, and clock out');
      return;
    }

    // Clamp paid break to total break and overtime hours to paid hours
    const m = computeMetrics(draft);
    draft.breakPaidMins = m.breakPaidMins;
    draft.overtimeHours = round2(m.otHours);
    draft.updatedAt = new Date().toISOString();
    draft.syncStatus = settings.sheetUrl ? 'pending' : 'local';

    if (modalMode === 'edit' && editingShiftId) {
      const idx = shifts.findIndex((s) => s.id === editingShiftId);
      if (idx >= 0) {
        shifts[idx] = draft;
      } else {
        shifts.unshift(draft);
      }
    } else {
      shifts.unshift(draft);
    }

    if (modalMode === 'clockout') {
      activeShift = null;
      localStorage.removeItem(STORAGE_KEYS.active);
    }

    saveJson(STORAGE_KEYS.shifts, shifts);
    closeShiftModal();
    renderAll();

    showToast(modalMode === 'edit' ? 'Shift updated' : 'Shift saved');

    if (settings.sheetUrl && settings.autoSync) {
      await syncUpsertShift(draft);
    }
  }

  async function handleDeleteShift() {
    if (!editingShiftId) return;
    const btn = $('btnDeleteShift');
    if (!confirmDeleteArmed) {
      confirmDeleteArmed = true;
      btn.textContent = 'Tap again to delete';
      clearTimeout(confirmDeleteTimer);
      confirmDeleteTimer = setTimeout(() => {
        confirmDeleteArmed = false;
        btn.textContent = 'Delete Shift';
      }, 3200);
      return;
    }

    const idToDelete = editingShiftId;
    shifts = shifts.filter((s) => s.id !== idToDelete);
    saveJson(STORAGE_KEYS.shifts, shifts);

    if (settings.sheetUrl) {
      if (!deletedIds.includes(idToDelete)) {
        deletedIds.push(idToDelete);
        saveJson(STORAGE_KEYS.deletedIds, deletedIds);
      }
    }

    closeShiftModal();
    renderAll();
    showToast('Shift deleted');

    if (settings.sheetUrl && settings.autoSync) {
      await syncDeleteShift(idToDelete);
    }
  }

  // ---------- Google Sheets Live Sync ----------
  async function postToSheet(payload) {
    if (!settings.sheetUrl) throw new Error('No Google Sheet URL set');
    const body = JSON.stringify({ ...payload, key: settings.sheetKey || '' });
    // text/plain avoids CORS preflight OPTIONS on Google Apps Script Web Apps
    const res = await fetch(settings.sheetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || !data.ok) throw new Error((data && data.error) || 'Sync rejected');
    return data;
  }

  async function syncUpsertShift(shift) {
    if (!settings.sheetUrl) return;
    syncInFlight = true;
    updateSyncPill('syncing', 'Syncing…');
    try {
      await postToSheet({ action: 'upsert', shift });
      const target = shifts.find((s) => s.id === shift.id);
      if (target) {
        target.syncStatus = 'synced';
        saveJson(STORAGE_KEYS.shifts, shifts);
      }
      syncInFlight = false;
      renderAll();
    } catch (err) {
      syncInFlight = false;
      updateSyncPill('error', 'Sync retry');
      showToast(`Saved locally · Sheet sync pending`);
    }
  }

  async function syncDeleteShift(id) {
    if (!settings.sheetUrl) return;
    syncInFlight = true;
    updateSyncPill('syncing', 'Syncing…');
    try {
      await postToSheet({ action: 'delete', id });
      deletedIds = deletedIds.filter((d) => d !== id);
      saveJson(STORAGE_KEYS.deletedIds, deletedIds);
      syncInFlight = false;
      updateSyncPill();
    } catch {
      syncInFlight = false;
      updateSyncPill('error', 'Sync retry');
    }
  }

  async function syncAllToSheet(showFeedback = true) {
    if (!settings.sheetUrl) {
      if (showFeedback) showToast('Add your Google Sheets URL in Settings first');
      return;
    }
    syncInFlight = true;
    updateSyncPill('syncing', 'Syncing…');
    try {
      await postToSheet({
        action: 'syncAll',
        shifts,
        deletedIds
      });
      shifts.forEach((s) => { s.syncStatus = 'synced'; });
      deletedIds = [];
      saveJson(STORAGE_KEYS.shifts, shifts);
      saveJson(STORAGE_KEYS.deletedIds, deletedIds);
      syncInFlight = false;
      renderAll();
      if (showFeedback) showToast('Synced with Google Sheets');
    } catch (err) {
      syncInFlight = false;
      updateSyncPill('error', 'Sync failed');
      if (showFeedback) showToast(`Sync failed: ${err.message}`);
    }
  }

  async function pullFromSheet() {
    if (!settings.sheetUrl) {
      showToast('Paste your Google Sheets URL first');
      return;
    }
    syncInFlight = true;
    updateSyncPill('syncing', 'Pulling…');
    try {
      const sep = settings.sheetUrl.includes('?') ? '&' : '?';
      const url = settings.sheetKey
        ? `${settings.sheetUrl}${sep}key=${encodeURIComponent(settings.sheetKey)}`
        : settings.sheetUrl;
      const res = await fetch(url, { method: 'GET' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.ok || !Array.isArray(data.shifts)) {
        throw new Error((data && data.error) || 'Invalid sheet response');
      }

      const localById = new Map(shifts.map((s) => [s.id, s]));
      const merged = [];
      const seen = new Set();

      for (const remote of data.shifts) {
        if (!remote.id || deletedIds.includes(remote.id)) continue;
        seen.add(remote.id);
        const local = localById.get(remote.id);
        if (local && local.syncStatus === 'pending' && (local.updatedAt || '') > (remote.updatedAt || '')) {
          merged.push(local);
        } else {
          merged.push({ ...remote, syncStatus: 'synced' });
        }
      }

      // Preserve any locally created unsynced shifts not yet in sheet
      for (const local of shifts) {
        if (!seen.has(local.id) && local.syncStatus === 'pending') {
          merged.push(local);
        }
      }

      shifts = merged;
      saveJson(STORAGE_KEYS.shifts, shifts);
      syncInFlight = false;
      renderAll();
      showToast(`Pulled ${data.shifts.length} shifts from Sheets`);
    } catch (err) {
      syncInFlight = false;
      updateSyncPill('error', 'Pull failed');
      showToast(`Pull failed: ${err.message}`);
    }
  }

  // ---------- Export / Import ----------
  function exportCsv(listToExport) {
    const rows = [
      [
        'Date', 'Employer', 'Clock In', 'Clock Out', 'Gross Hours',
        'Break Total (min)', 'Break Paid (min)', 'Break Unpaid (min)',
        'Paid Hours', 'Rate ($/hr)', 'Overtime', 'OT Hours', 'OT Multiplier',
        'Regular Pay', 'Overtime Pay', 'Total Pay', 'Note'
      ]
    ];

    for (const s of listToExport) {
      const m = computeMetrics(s);
      rows.push([
        s.date,
        s.employerName,
        s.startTime,
        s.endTime,
        m.grossHours.toFixed(2),
        m.breakTotalMins,
        m.breakPaidMins,
        m.breakUnpaidMins,
        m.paidHours.toFixed(2),
        m.rate.toFixed(2),
        m.hasOvertime ? 'Yes' : 'No',
        m.otHours.toFixed(2),
        m.otMultiplier,
        m.regularPay.toFixed(2),
        m.overtimePay.toFixed(2),
        m.totalPay.toFixed(2),
        s.note || ''
      ]);
    }

    const csv = rows.map((r) => r.map((cell) => {
      const str = String(cell ?? '');
      return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    }).join(',')).join('\n');

    downloadFile(csv, `shifts-${toLocalDateStr(new Date())}.csv`, 'text/csv;charset=utf-8');
    showToast('CSV exported');
  }

  function exportJson() {
    const payload = {
      exportedAt: new Date().toISOString(),
      settings,
      shifts
    };
    downloadFile(JSON.stringify(payload, null, 2), `shift-backup-${toLocalDateStr(new Date())}.json`, 'application/json');
    showToast('JSON backup saved');
  }

  function downloadFile(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copyAppsScriptCode() {
    let text = '';
    try {
      const res = await fetch('./google-apps-script.gs');
      if (res.ok) text = await res.text();
    } catch {
      // ignore and fall back
    }
    if (!text) {
      showToast('Open google-apps-script.gs to copy the script');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast('Apps Script copied to clipboard');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('Apps Script copied');
    }
  }

  // ---------- Tab Navigation ----------
  function switchTab(tab) {
    currentTab = tab;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    $(`view-${tab}`).classList.add('active');
    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    if (tab === 'shifts') renderShiftsView();
    if (tab === 'settings') renderSettingsView();
    if (tab === 'clock') renderClockView();
  }

  function renderAll() {
    renderClockView();
    renderShiftsView();
    updateSyncPill();
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    // Bottom nav
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('btnViewAllShifts').addEventListener('click', () => switchTab('shifts'));

    // Sync pill tap
    $('syncPill').addEventListener('click', () => {
      if (!settings.sheetUrl) {
        switchTab('settings');
        $('setSheetUrl').focus();
      } else {
        syncAllToSheet(true);
      }
    });

    // Clock employer selector
    document.querySelectorAll('#clockEmployerGrid .employer-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (activeShift) return;
        settings.selectedEmployerId = btn.dataset.employer;
        saveJson(STORAGE_KEYS.settings, settings);
        renderClockView();
      });
    });

    // Clock buttons
    $('btnClockIn').addEventListener('click', startClockIn);
    $('btnClockOut').addEventListener('click', beginClockOut);
    $('btnBreakToggle').addEventListener('click', toggleLiveBreak);
    $('btnCancelShift').addEventListener('click', cancelActiveShift);

    const openManualAdd = () => {
      const emp = settings.employers[settings.selectedEmployerId] || settings.employers.dr_jad;
      openShiftModal({
        mode: 'add',
        shift: {
          employerId: emp.id,
          date: toLocalDateStr(new Date()),
          startTime: '09:00',
          endTime: '17:00',
          hourlyRate: emp.rate,
          breakTotalMins: emp.defaultBreakTotalMins,
          breakPaidMins: emp.defaultBreakPaidMins,
          hasOvertime: false,
          overtimeHours: 0,
          overtimeMultiplier: settings.defaultOtMultiplier || 1.5,
          note: ''
        }
      });
    };

    $('btnAddManualClock').addEventListener('click', openManualAdd);
    $('btnAddShift').addEventListener('click', openManualAdd);

    // Shift item click -> Edit
    const onShiftListClick = (e) => {
      const item = e.target.closest('.shift-item');
      if (!item) return;
      const shift = shifts.find((s) => s.id === item.dataset.shiftId);
      if (shift) {
        openShiftModal({ mode: 'edit', shift });
      }
    };
    $('recentShiftList').addEventListener('click', onShiftListClick);
    $('allShiftList').addEventListener('click', onShiftListClick);

    // Filters
    document.querySelectorAll('#periodFilterGroup .pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterPeriod = btn.dataset.period;
        document.querySelectorAll('#periodFilterGroup .pill').forEach((b) => b.classList.toggle('active', b === btn));
        renderShiftsView();
      });
    });

    document.querySelectorAll('#employerFilterGroup .pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterEmployer = btn.dataset.emp;
        document.querySelectorAll('#employerFilterGroup .pill').forEach((b) => b.classList.toggle('active', b === btn));
        renderShiftsView();
      });
    });

    $('btnExportCsvQuick').addEventListener('click', () => exportCsv(getFilteredShifts()));

    // Modal controls
    $('btnCloseModal').addEventListener('click', closeShiftModal);
    $('shiftModal').addEventListener('click', (e) => {
      if (e.target === $('shiftModal')) closeShiftModal();
    });

    document.querySelectorAll('#modalEmployerGrid .employer-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        modalEmployerId = btn.dataset.employer;
        updateModalEmployerSelection();
        applyEmployerDefaultsToModal(modalEmployerId);
      });
    });

    document.querySelectorAll('#breakPresetRow .chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        modalBreakPreset = chip.dataset.break;
        if (modalBreakPreset === 'none') {
          $('fBreakTotal').value = 0;
          $('fBreakPaid').value = 0;
        } else if (modalBreakPreset === 'std60') {
          $('fBreakTotal').value = 60;
          $('fBreakPaid').value = 30;
        } else if (modalBreakPreset === 'unpaid30') {
          $('fBreakTotal').value = 30;
          $('fBreakPaid').value = 0;
        }
        updateModalBreakUI();
        updateModalPreview();
      });
    });

    document.querySelectorAll('#otToggleGroup .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        modalHasOvertime = btn.dataset.ot === 'yes';
        if (modalHasOvertime && (parseFloat($('fOtHours').value) || 0) === 0) {
          const m = computeMetrics(readModalDraft());
          if (m.paidHours > 8) {
            $('fOtHours').value = round2(m.paidHours - 8);
          }
        }
        updateModalOvertimeUI();
        updateModalPreview();
      });
    });

    document.querySelectorAll('#otQuickChips .chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const m = computeMetrics(readModalDraft());
        const action = chip.dataset.otFill;
        if (action === 'over8') {
          $('fOtHours').value = round2(Math.max(0, m.paidHours - 8));
        } else if (action === 'all') {
          $('fOtHours').value = round2(m.paidHours);
        } else {
          const cur = parseFloat($('fOtHours').value) || 0;
          $('fOtHours').value = round2(Math.min(m.paidHours, cur + parseFloat(action)));
        }
        updateModalPreview();
      });
    });

    ['fDate', 'fStart', 'fEnd', 'fRate', 'fBreakTotal', 'fBreakPaid', 'fOtHours', 'fOtMult'].forEach((id) => {
      $(id).addEventListener('input', updateModalPreview);
    });

    $('shiftForm').addEventListener('submit', handleSaveShift);
    $('btnDeleteShift').addEventListener('click', handleDeleteShift);

    // Settings
    $('btnSaveDefaults').addEventListener('click', () => {
      const jadTotal = Math.max(0, Math.round(parseFloat($('setJadBreakTotal').value) || 0));
      const jadPaid = Math.min(jadTotal, Math.max(0, Math.round(parseFloat($('setJadBreakPaid').value) || 0)));
      const santeTotal = Math.max(0, Math.round(parseFloat($('setSanteBreakTotal').value) || 0));
      const santePaid = Math.min(santeTotal, Math.max(0, Math.round(parseFloat($('setSanteBreakPaid').value) || 0)));

      settings.employers.dr_jad.rate = Math.max(0, parseFloat($('setJadRate').value) || 0);
      settings.employers.dr_jad.defaultBreakTotalMins = jadTotal;
      settings.employers.dr_jad.defaultBreakPaidMins = jadPaid;
      settings.employers.sante_alliance.rate = Math.max(0, parseFloat($('setSanteRate').value) || 0);
      settings.employers.sante_alliance.defaultBreakTotalMins = santeTotal;
      settings.employers.sante_alliance.defaultBreakPaidMins = santePaid;
      settings.defaultOtMultiplier = Math.max(1, parseFloat($('setOtMult').value) || 1.5);
      settings.biweeklyAnchor = $('setBiweeklyAnchor').value || getDefaultBiweeklyAnchor();

      saveJson(STORAGE_KEYS.settings, settings);
      renderSettingsView();
      renderAll();
      showToast('Defaults saved');
    });

    const saveSheetConfig = () => {
      settings.sheetUrl = $('setSheetUrl').value.trim();
      settings.sheetKey = $('setSheetKey').value.trim();
      settings.autoSync = $('setAutoSync').checked;
      saveJson(STORAGE_KEYS.settings, settings);
      updateSyncPill();
    };

    $('setAutoSync').addEventListener('change', saveSheetConfig);

    $('btnSyncPush').addEventListener('click', async () => {
      saveSheetConfig();
      if (!settings.sheetUrl) {
        showToast('Paste your Web App URL first');
        return;
      }
      await syncAllToSheet(true);
    });

    $('btnSyncPull').addEventListener('click', async () => {
      saveSheetConfig();
      await pullFromSheet();
    });

    $('btnCopyAppsScript').addEventListener('click', copyAppsScriptCode);
    $('btnExportCsv').addEventListener('click', () => exportCsv(getSortedShifts()));
    $('btnExportJson').addEventListener('click', exportJson);
    $('btnImportJson').addEventListener('click', () => $('importJsonInput').click());

    $('importJsonInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || '{}'));
          if (Array.isArray(parsed.shifts)) {
            shifts = parsed.shifts;
            saveJson(STORAGE_KEYS.shifts, shifts);
          }
          if (parsed.settings && parsed.settings.employers) {
            settings = {
              ...settings,
              ...parsed.settings,
              employers: {
                dr_jad: { ...settings.employers.dr_jad, ...parsed.settings.employers.dr_jad },
                sante_alliance: { ...settings.employers.sante_alliance, ...parsed.settings.employers.sante_alliance }
              }
            };
            saveJson(STORAGE_KEYS.settings, settings);
          }
          renderAll();
          renderSettingsView();
          showToast(`Restored ${shifts.length} shifts`);
        } catch {
          showToast('Invalid JSON backup file');
        }
        e.target.value = '';
      };
      reader.readAsText(file);
    });

    $('btnClearLocal').addEventListener('click', () => {
      const btn = $('btnClearLocal');
      if (!confirmClearArmed) {
        confirmClearArmed = true;
        btn.textContent = 'Tap again to clear';
        clearTimeout(confirmClearTimer);
        confirmClearTimer = setTimeout(() => {
          confirmClearArmed = false;
          btn.textContent = 'Clear Local';
        }, 3200);
        return;
      }
      clearTimeout(confirmClearTimer);
      confirmClearArmed = false;
      btn.textContent = 'Clear Local';
      shifts = [];
      activeShift = null;
      deletedIds = [];
      localStorage.removeItem(STORAGE_KEYS.shifts);
      localStorage.removeItem(STORAGE_KEYS.active);
      localStorage.removeItem(STORAGE_KEYS.deletedIds);
      renderAll();
      showToast('Local shifts cleared');
    });

    // Auto-retry pending sync when coming back online
    window.addEventListener('online', () => {
      if (settings.sheetUrl && settings.autoSync) {
        const pendingCount = shifts.filter((s) => s.syncStatus === 'pending').length + deletedIds.length;
        if (pendingCount > 0) {
          syncAllToSheet(false);
        }
      }
      updateSyncPill();
    });

    window.addEventListener('offline', () => updateSyncPill());

    // Keep live timer crisp immediately on iOS app resume
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && activeShift) {
        tickLiveTimer();
      }
    });
  }

  // ---------- Init ----------
  function init() {
    bindEvents();
    renderAll();
    renderSettingsView();

    setInterval(() => {
      if (activeShift) tickLiveTimer();
    }, 1000);

    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
