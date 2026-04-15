# Sheet to Google Calendar Sync

This project takes rows from a Google Sheet and creates matching events in Google Calendar.

It is written in Google Apps Script, but you do not need to know Apps Script to use it. If you can copy and paste code, follow the steps below.

## What It Does

- Reads your sheet by spreadsheet ID
- Looks at each row and turns the data into calendar events
- Creates new events only when a row is new or changed
- Updates existing events instead of making duplicates
- Keeps track of what was already synced so it does not repeat work every time
- Can run automatically every day at midnight

## Before You Start

You need:

- A Google account
- A Google Sheet with your schedule data
- A Google Calendar where the events should appear
- Access to Google Apps Script, which is built into Google Drive and Google Sheets

## How To Set It Up

### 1. Open Google Apps Script

1. Open the Google Sheet you want to sync.
2. Click Extensions.
3. Click Apps Script.
4. A new script editor tab will open.

### 2. Add the code

1. Delete any starter code in the script editor.
2. Open the file in this repository named appScript/SheetToCalendarSync.gs.
3. Copy all of its contents.
4. Paste it into the Apps Script editor.
5. Save the project.

### 3. Set the configuration

At the top of the script, find the CONFIG section and update these values:

- SHEET_ID: the ID of your Google Sheet
- SHEET_NAME: the exact name of the tab you want to read
- CALENDAR_ID: usually primary for your main calendar

Important notes:

- The spreadsheet ID is the long text in the sheet URL between /d/ and /edit.
- The tab name must match exactly, including spaces and capitalization.
- If you want events in a different calendar, use that calendar's ID instead of primary.

### 4. Match your sheet layout

The script expects the sheet to follow this structure:

- Column A: Week number
- Column B: Day name
- Column C: Date
- From Column D onward: repeating groups of 3 columns for each session

Each session uses this pattern:

- Subject
- Instructor
- Mode

If your sheet uses a different layout, the column settings in CONFIG must be adjusted.

### 5. Run it once manually

1. In the Apps Script editor, select the function syncSheetToCalendar.
2. Click Run.
3. The first time, Google will ask for permission.
4. Approve the permissions so the script can read the sheet and create calendar events.

The first run may take a little time because it creates the initial events and saves a snapshot of what it synced.

### 6. Set up automatic syncing

If you want the sync to happen every day:

1. In the Apps Script editor, select the function installDailyMidnightTrigger.
2. Click Run once.
3. This installs a trigger that runs the sync every day around midnight.

You only need to do this one time.

## How The Sync Works

- The script reads all rows from the sheet.
- It builds a unique fingerprint for each session based on the date and session number.
- It stores a snapshot in Apps Script properties.
- On later runs, it compares the current sheet to the previous snapshot.
- Only new or changed rows are processed.

That means the script is designed to avoid duplicate calendar events.

## If Something Goes Wrong

If you do not see events in Google Calendar, check these first:

- The spreadsheet ID is correct
- The sheet tab name is correct
- The calendar ID is correct
- Your date values are in a format the script can read
- You have already granted permission to the script

If you want to rebuild everything from scratch, run clearSnapshot once. That removes the saved sync state and forces a full re-sync on the next run.

## Files In This Repository

- appScript/SheetToCalendarSync.gs: main Google Apps Script file

## Captions

- Programmers hate routines, until a script removes the routine.
- The best calendar is the one you do not have to fill by hand.
- A good script is a quiet coworker that never forgets.
