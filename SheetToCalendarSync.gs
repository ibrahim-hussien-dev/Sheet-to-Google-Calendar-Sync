// ============================================================
//  SheetToCalendarSync.gs  —  v2  (Standalone + Delta Sync)
//
//  Author: Ibrahim Hussien  |  GitHub: @ibrahim-hussien-dev
//
//   Reads a shared/view-only Google Sheet by ID (no edit access needed)
//   Delta sync — only processes rows that are NEW or CHANGED since last run
//   Snapshot stored in PropertiesService (persists across runs automatically)
//   Daily midnight trigger (auto-install with one function call)
//   Zero modifications to the source sheet required
// ============================================================


// ─────────────────────────────────────────────────────────────
//  CONFIGURATION  ← only section you need to edit
// ─────────────────────────────────────────────────────────────
const CONFIG = {
  // ➊  Paste the spreadsheet ID from the view link.
  //     e.g. https://docs.google.com/spreadsheets/d/  ← THIS PART →  /edit
  
  //    == PLEASE EDIT_THIS: "PASTE_YOUR_SPREADSHEET_ID_HERE" ==
  SHEET_ID: "1qmc8opuAo9KatH1QOKLKjH3U7YdQz5nLqdanoMBkNeE",

  // ➋  Exact name of the tab inside that spreadsheet
  SHEET_NAME: "Mearn",

  // ➌  Your Google Calendar ID.
  //     "primary" = your default calendar.
  //     Or open Google Calendar → Settings → [Calendar] → "Calendar ID"
  CALENDAR_ID: "primary",

  // ➍  First row with actual data (2 = skip a header row)
  DATA_START_ROW: 2,

  // Column indices (0-based)
  COL_WEEK:  0,   // A — Week Number
  COL_DAY:   1,   // B — Day Name
  COL_DATE:  2,   // C — Date (YYYY-MM-DD)

  // Sessions start at column D (index 3) — Subject | Instructor | Mode per session
  SESSION_START_COL: 3,
  COLS_PER_SESSION:  3,
  SESSION_COL: { SUBJECT: 0, INSTRUCTOR: 1, MODE: 2 },

  // Internal tag — never change after first deploy (used to identify our events)
  SYNC_TAG: "#ITI-SheetSync",

  // PropertiesService key used to store the delta snapshot
  SNAPSHOT_KEY: "SHEET_SYNC_SNAPSHOT",
};


// ─────────────────────────────────────────────────────────────
//  MAIN ENTRY POINT
// ─────────────────────────────────────────────────────────────

/**
 * Main sync function.
 *
 * Delta logic:
 *   1. Read current sheet → build a map  { entryKey → contentHash }
 *   2. Load previous snapshot from PropertiesService (same map shape)
 *   3. Diff: only process entries where hash is new or changed
 *   4. Upsert changed events in Google Calendar
 *   5. Save updated snapshot back to PropertiesService
 */
function syncSheetToCalendar() {
  Logger.log("=== syncSheetToCalendar START ===");

  const sheet    = getSheet();
  const calendar = getCalendar();
  const rows     = getDataRows(sheet);

  if (rows.length === 0) {
    Logger.log("Sheet is empty — nothing to sync.");
    return;
  }

  // ── Build current state map from sheet ──────────────────────
  const currentState = buildStateMap(rows);
  Logger.log("Sheet entries found: " + Object.keys(currentState).length);

  // ── Load previous snapshot ───────────────────────────────────
  const prevSnapshot = loadSnapshot();
  Logger.log("Previous snapshot entries: " + Object.keys(prevSnapshot).length);

  // ── Diff: find new/changed entries ───────────────────────────
  const toProcess = [];
  for (const key in currentState) {
    const { contentHash, params } = currentState[key];
    if (prevSnapshot[key] !== contentHash) {
      toProcess.push({ key, contentHash, params });
    }
  }

  Logger.log("Entries to process (new/changed): " + toProcess.length);

  if (toProcess.length === 0) {
    Logger.log("No changes detected since last run. Exiting.");
    return;
  }

  // ── Process only changed entries ─────────────────────────────
  let created = 0, updated = 0, failed = 0;

  for (let i = 0; i < toProcess.length; i++) {
    const { key, contentHash, params } = toProcess[i];
    try {
      const result = upsertCalendarEvent(calendar, params);
      if (result === "created") created++;
      else updated++;

      // Save progress incrementally so a partial run still persists
      prevSnapshot[key] = contentHash;
    } catch (e) {
      Logger.log("ERROR processing [" + key + "]: " + e.message);
      failed++;
    }
  }

  // ── Persist updated snapshot ──────────────────────────────────
  saveSnapshot(prevSnapshot);

  Logger.log("=== DONE | Created: " + created + " | Updated: " + updated + " | Failed: " + failed + " ===");
}


// ─────────────────────────────────────────────────────────────
//  STATE MAP  (sheet → comparable structure)
// ─────────────────────────────────────────────────────────────

/**
 * Converts all sheet rows into a flat state map.
 *
 * Each calendar-worthy session becomes one entry:
 *   key          →  stable identifier tied to date + session slot (never changes)
 *   contentHash  →  fingerprint of all editable fields — changes if sheet is edited
 *   params       →  full data object passed to upsertCalendarEvent
 *
 * @param {Array<Array>} rows
 * @returns {Object}
 */
function buildStateMap(rows) {
  var state = {};

  for (var rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    var row     = rows[rowIndex];
    var weekNum = sanitize(row[CONFIG.COL_WEEK]);
    var dayName = sanitize(row[CONFIG.COL_DAY]);
    var dateStr = sanitize(row[CONFIG.COL_DATE]);

    if (!dateStr) continue;
    var eventDate = parseDate(dateStr);
    if (!eventDate) {
      Logger.log("Row " + (rowIndex + CONFIG.DATA_START_ROW) + ": unparseable date [" + dateStr + "] — skipped.");
      continue;
    }

    var sessions = extractSessions(row);

    for (var si = 0; si < sessions.length; si++) {
      var session    = sessions[si];
      var sessionNum = si + 1;

      if (!session.subject) continue;

      // Stable key: identifies the SLOT (date + session number) — never content-dependent
      var entryKey = formatDate(eventDate) + "|S" + sessionNum;

      // Content hash: changes whenever any displayed field changes
      var contentHash = [
        session.subject,
        session.instructor,
        session.mode,
        weekNum,
        dayName,
      ].join("|");

      state[entryKey] = {
        contentHash: contentHash,
        params: {
          subject:    session.subject,
          instructor: session.instructor,
          mode:       session.mode,
          weekNum:    weekNum,
          dayName:    dayName,
          date:       eventDate,
          sessionNum: sessionNum,
        },
      };
    }
  }

  return state;
}


// ─────────────────────────────────────────────────────────────
//  CALENDAR UPSERT
// ─────────────────────────────────────────────────────────────

/**
 * Creates a new all-day calendar event, or updates an existing one.
 *
 * Events are re-identified on subsequent runs via a fingerprint string
 * embedded in the description. The fingerprint is tied to the slot
 * (date + session number) so it survives subject/instructor renames.
 *
 * @param {CalendarApp.Calendar} calendar
 * @param {Object} params
 * @returns {"created"|"updated"}
 */
function upsertCalendarEvent(calendar, params) {
  var subject    = params.subject;
  var instructor = params.instructor;
  var mode       = params.mode;
  var weekNum    = params.weekNum;
  var dayName    = params.dayName;
  var date       = params.date;
  var sessionNum = params.sessionNum;

  var fingerprint = buildFingerprint(date, sessionNum);
  var description = buildDescription(instructor, mode, weekNum, dayName, sessionNum, fingerprint);
  var color       = getColorForSubject(subject);

  var dayStart = new Date(date);
  var dayEnd   = new Date(date);
  dayEnd.setDate(dayEnd.getDate() + 1);

  var existing = findManagedEvent(calendar, dayStart, dayEnd, fingerprint);

  if (existing) {
    existing.setTitle(subject);
    existing.setDescription(description);
    existing.setColor(color);
    existing.removeAllReminders();
    existing.addPopupReminder(30);
    Logger.log("  UPDATED  → [" + subject + "] on " + formatDate(date));
    return "updated";
  }

  var newEvent = calendar.createAllDayEvent(subject, date, { description: description });
  newEvent.setColor(color);
  newEvent.removeAllReminders();
  newEvent.addPopupReminder(30);
  Logger.log("  CREATED  → [" + subject + "] on " + formatDate(date));
  return "created";
}

/**
 * Finds a previously managed event by its fingerprint string in the description.
 * Does NOT match by title — title can change when subject is renamed.
 *
 * @param {CalendarApp.Calendar} calendar
 * @param {Date} rangeStart
 * @param {Date} rangeEnd
 * @param {string} fingerprint
 * @returns {CalendarApp.CalendarEvent|null}
 */
function findManagedEvent(calendar, rangeStart, rangeEnd, fingerprint) {
  var events = calendar.getEvents(rangeStart, rangeEnd);
  for (var i = 0; i < events.length; i++) {
    var desc = events[i].getDescription() || "";
    if (desc.indexOf(fingerprint) !== -1) {
      return events[i];
    }
  }
  return null;
}


// ─────────────────────────────────────────────────────────────
//  SNAPSHOT  (PropertiesService)
// ─────────────────────────────────────────────────────────────

/**
 * Loads the snapshot saved from the last run.
 * Returns {} on first run or if snapshot is corrupted.
 *
 * Storage limit: PropertiesService supports up to 500 KB total per script.
 * A typical schedule with hundreds of sessions is well within this limit.
 *
 * @returns {Object<string, string>}   { entryKey: contentHash }
 */
function loadSnapshot() {
  var raw = PropertiesService.getScriptProperties().getProperty(CONFIG.SNAPSHOT_KEY);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (e) {
    Logger.log("Snapshot parse error — resetting. Details: " + e.message);
    return {};
  }
}

/**
 * Persists the snapshot so the next run knows what was already synced.
 *
 * @param {Object<string, string>} snapshot
 */
function saveSnapshot(snapshot) {
  PropertiesService.getScriptProperties()
    .setProperty(CONFIG.SNAPSHOT_KEY, JSON.stringify(snapshot));
  Logger.log("Snapshot saved: " + Object.keys(snapshot).length + " entries.");
}

/**
 * ⚠️  UTILITY — clears the snapshot, forcing a full re-sync on next run.
 * Use this if you want to rebuild all calendar events from scratch.
 * Run manually from the Apps Script editor when needed.
 */
function clearSnapshot() {
  PropertiesService.getScriptProperties().deleteProperty(CONFIG.SNAPSHOT_KEY);
  Logger.log("Snapshot cleared. Next run will treat all rows as new.");
}


// ─────────────────────────────────────────────────────────────
//  DATA EXTRACTION
// ─────────────────────────────────────────────────────────────

/**
 * Reads all data rows from the configured start row to the last row.
 *
 * @param {SpreadsheetApp.Sheet} sheet
 * @returns {Array<Array>}
 */
function getDataRows(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < CONFIG.DATA_START_ROW || lastCol === 0) return [];

  var numRows = lastRow - CONFIG.DATA_START_ROW + 1;
  return sheet.getRange(CONFIG.DATA_START_ROW, 1, numRows, lastCol).getValues();
}

/**
 * Extracts all session groups from a single row.
 * Handles any number of sessions — scales with row width automatically.
 *
 * @param {Array} row
 * @returns {Array<{subject: string, instructor: string, mode: string}>}
 */
function extractSessions(row) {
  var sessions = [];
  var col      = CONFIG.SESSION_START_COL;

  while (col + CONFIG.COLS_PER_SESSION - 1 < row.length) {
    sessions.push({
      subject:    sanitize(row[col + CONFIG.SESSION_COL.SUBJECT]),
      instructor: sanitize(row[col + CONFIG.SESSION_COL.INSTRUCTOR]),
      mode:       sanitize(row[col + CONFIG.SESSION_COL.MODE]),
    });
    col += CONFIG.COLS_PER_SESSION;
  }

  return sessions;
}


// ─────────────────────────────────────────────────────────────
//  HELPERS
// ─────────────────────────────────────────────────────────────

/**
 * Builds the event description shown in Google Calendar.
 * The fingerprint anchor at the bottom is used internally for re-identification.
 *
 * @param {string} instructor
 * @param {string} mode
 * @param {string} weekNum
 * @param {string} dayName
 * @param {number} sessionNum
 * @param {string} fingerprint
 * @returns {string}
 */
function buildDescription(instructor, mode, weekNum, dayName, sessionNum, fingerprint) {
  var lines = [];
  if (instructor) lines.push("\uD83D\uDC64 Instructor : " + instructor);
  if (mode)       lines.push("\uD83D\uDCCD Mode       : " + mode);
  if (weekNum)    lines.push("\uD83D\uDCC5 Week       : " + weekNum);
  if (dayName)    lines.push("\uD83D\uDDD3\uFE0F  Day        : " + dayName);
  lines.push("\uD83D\uDD22 Session   : " + sessionNum);
  lines.push("");
  lines.push(fingerprint);   // ← anchor used by findManagedEvent — do not remove
  return lines.join("\n");
}

/**
 * Returns a consistent CalendarApp.EventColor for a given subject name.
 * The same subject always receives the same color across all runs.
 * Color is derived by hashing the subject string into one of 11 available slots.
 *
 * Available CalendarApp.EventColor values (11 total):
 *   PALE_BLUE, PALE_GREEN, MAUVE, PALE_RED, YELLOW,
 *   ORANGE, CYAN, GRAY, BLUE, GREEN, RED
 *
 * @param {string} subject
 * @returns {string}  A CalendarApp.EventColor constant
 */
function getColorForSubject(subject) {
  var COLORS = [
    CalendarApp.EventColor.PALE_BLUE,
    CalendarApp.EventColor.PALE_GREEN,
    CalendarApp.EventColor.MAUVE,
    CalendarApp.EventColor.PALE_RED,
    CalendarApp.EventColor.YELLOW,
    CalendarApp.EventColor.ORANGE,
    CalendarApp.EventColor.CYAN,
    CalendarApp.EventColor.GRAY,
    CalendarApp.EventColor.BLUE,
    CalendarApp.EventColor.GREEN,
    CalendarApp.EventColor.RED,
  ];

  // Simple deterministic hash: sum of char codes mod number of colors
  var key  = String(subject).trim().toLowerCase();
  var hash = 0;
  for (var i = 0; i < key.length; i++) {
    hash += key.charCodeAt(i);
  }

  return COLORS[hash % COLORS.length];
}

/**
 *
 * Tied to the SESSION SLOT (date + session number), NOT to content.
 * This means the event can be found and updated even if the subject or
 * instructor name changes in the sheet.
 *
 * @param {Date}   date
 * @param {number} sessionNum
 * @returns {string}
 */
function buildFingerprint(date, sessionNum) {
  return CONFIG.SYNC_TAG + "|" + formatDate(date) + "|S" + sessionNum;
}

/**
 * Opens the external read-only spreadsheet by its ID.
 * SpreadsheetApp.openById() works with view-only access — no edit permission needed.
 *
 * @returns {SpreadsheetApp.Sheet}
 */
function getSheet() {
  if (!CONFIG.SHEET_ID || CONFIG.SHEET_ID === "PASTE_YOUR_SPREADSHEET_ID_HERE") {
    throw new Error("CONFIG.SHEET_ID is not set. Paste the spreadsheet ID from your view link.");
  }
  var ss    = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  var sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
  if (!sheet) {
    throw new Error('Tab "' + CONFIG.SHEET_NAME + '" not found. Check CONFIG.SHEET_NAME.');
  }
  return sheet;
}

/**
 * Returns the configured Google Calendar.
 *
 * @returns {CalendarApp.Calendar}
 */
function getCalendar() {
  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID)
         || CalendarApp.getDefaultCalendar();
  if (!cal) {
    throw new Error('Calendar "' + CONFIG.CALENDAR_ID + '" not found. Check CONFIG.CALENDAR_ID.');
  }
  return cal;
}

/**
 * Safely converts any cell value to a trimmed string.
 *
 * @param {*} value
 * @returns {string}
 */
function sanitize(value) {
  if (value === null || value === undefined || value === "") return "";
  if (value instanceof Date) return formatDate(value);
  return String(value).trim();
}

/**
 * Parses a date value into a local-midnight JavaScript Date object.
 *
 * Supported input formats:
 *   1. JS Date object   → normalised to local midnight, year forced to 2026
 *   2. "YYYY-MM-DD"     → e.g. 2026-04-17, year forced to 2026
 *   3. "DD-MMM-YY"      → e.g. 17-Apr-06, year forced to 2026
 *
 * NOTE: Year from the source is always ignored. Year is hardcoded to 2026.
 *
 * @param {Date|string} value
 * @returns {Date|null}   Local-midnight Date in 2026, or null if parsing fails.
 */
function parseDate(value) {
  // Year is always forced to 2026 regardless of what the sheet contains
  var FORCED_YEAR = 2026;

  try {

    // ── 1. Already a Date object ─────────────────────────────────
    if (value instanceof Date) {
      return new Date(FORCED_YEAR, value.getMonth(), value.getDate());
    }

    var str = String(value).trim();

    // ── 2. YYYY-MM-DD  (e.g. 2026-04-17) ────────────────────────
    var isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) {
      return new Date(
        FORCED_YEAR,
        Number(isoMatch[2]) - 1,
        Number(isoMatch[3])
      );
    }

    // ── 3. DD-MMM-YY  (e.g. 17-Apr-06 → April 17 2026) ─────────
    var shortMatch = str.match(/^(\d{2})-([A-Za-z]{3})-(\d{2})$/);
    if (shortMatch) {
      var MONTHS = {
        jan: 0, feb: 1, mar: 2, apr: 3, may: 4,  jun: 5,
        jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
      };

      var day        = Number(shortMatch[1]);
      var monthKey   = shortMatch[2].toLowerCase();
      var monthIndex = MONTHS[monthKey];

      if (monthIndex === undefined) return null;  // unrecognised abbreviation

      return new Date(FORCED_YEAR, monthIndex, day);
    }

    // ── No format matched ────────────────────────────────────────
    return null;

  } catch (_) {
    return null;
  }
}

/**
 * Formats a Date object as "YYYY-MM-DD".
 *
 * @param {Date} date
 * @returns {string}
 */
function formatDate(date) {
  var y = date.getFullYear();
  var m = String(date.getMonth() + 1).padStart(2, "0");
  var d = String(date.getDate()).padStart(2, "0");
  return y + "-" + m + "-" + d;
}


// ─────────────────────────────────────────────────────────────
//  TRIGGER MANAGEMENT
// ─────────────────────────────────────────────────────────────

/**
 * Installs a daily trigger that fires every day at midnight (00:00–01:00).
 *
 * ▸ Run this ONCE manually from the Apps Script editor (▶ button).
 * ▸ Safe to re-run — removes any prior trigger for this function first.
 * ▸ Timezone used = the project's configured timezone.
 *   To verify/change: Apps Script editor → Project Settings → Time zone.
 */
function installDailyMidnightTrigger() {
  // Remove any existing triggers to prevent stacking
  ScriptApp.getProjectTriggers()
    .filter(function(t) { return t.getHandlerFunction() === "syncSheetToCalendar"; })
    .forEach(function(t) { ScriptApp.deleteTrigger(t); });

  ScriptApp.newTrigger("syncSheetToCalendar")
    .timeBased()
    .everyDays(1)
    .atHour(0)       // Midnight (Apps Script fires within the 00:00–01:00 window)
    .nearMinute(0)
    .create();

  Logger.log("Daily midnight trigger installed for syncSheetToCalendar.");
}

/**
 * Removes ALL triggers for syncSheetToCalendar (pause the automation).
 */
function removeSyncTriggers() {
  ScriptApp.getProjectTriggers()
    .filter(function(t) { return t.getHandlerFunction() === "syncSheetToCalendar"; })
    .forEach(function(t) { ScriptApp.deleteTrigger(t); });
  Logger.log("All syncSheetToCalendar triggers removed.");
}



