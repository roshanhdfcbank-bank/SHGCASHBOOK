# SHG Cash Book with a photo-reading agent

Members photograph their paper records. The agent reads them, puts each amount in its place, and the cash book is ready to check, print or download.

## How a scan works

1. In the **Scan photos** tab, choose up to 6 photos (cash book page, savings sheet, loan ledger, passbook).
2. Claude reads them and sorts every amount: savings, repayments (principal and interest), new loans, deposits, expenses, opening balances, members.
3. The agent checks the sums against the totals on the page. If they differ, Claude looks at the photos again, up to two more times.
4. The entries go into the cash book. A report shows what went where, what needs checking, and what had no place. **Undo this scan** takes it all back.

A scan never replaces a different value that is already saved: it shows both and lets you choose. Scanning a page twice does not count it twice. The numbered tabs are still there for corrections.

## Put it online (Netlify)

Photo reading needs a server part, so dragging the folder to Netlify Drop or using GitHub Pages is not enough. There the cash book works, but not the photos.

1. In Netlify choose **Add new project > Import an existing project** and pick this repository. The settings come from `netlify.toml`. To keep the link of a site you already have, connect the repository to that site instead.
2. Under **Project configuration > Environment variables**, with the Functions scope, add:

| Variable | Value |
|---|---|
| `SCAN_ACCESS_CODE` | Required. A code of 8 or more characters that you give to your bookkeepers. Without it anyone with the link could spend your money. |
| `ANTHROPIC_API_KEY` | A key from [platform.claude.com](https://platform.claude.com). Can be left out on Netlify's credit-based plans, where Netlify's AI Gateway supplies access and bills in Netlify credits. |
| `SCAN_MODEL` | Optional. Default `claude-opus-5-6`. Set another if your gateway or data-retention rules do not allow it. |
| `SCAN_EFFORT` | Optional: `low`, `medium` (default), `high`. Higher is more careful, slower and dearer. |

3. Deploy again. Each phone asks for the access code once.

Entries are stored on each phone, for one web address. If the address changes, use **Download Backup** on the old one and restore it on the new one.

## Restoring from cash book PDFs

**Restore from Backup or PDF** (Cash Book tab, and the login screen) also takes cash book PDFs, several at once. Only the months in the PDF are added or replaced.

- **PDFs made from now on** carry their entries inside the file (without mobile number and PIN), so they are restored exactly.
- **PDFs from earlier versions** are pictures of the pages. They are read on the device with Tesseract, in English and Assamese, and compared with the totals printed on each page. Nothing is sent anywhere. Names, and anything printed unclearly, are shown next to their picture for the user to check.
- Text that was cut off at the edge of a cell in an old PDF cannot be recovered.

| File | What it does |
|---|---|
| `public/pdf-read.js` | Finds the table on each page and reads its cells |
| `public/pdf-book.js` | Turns the cells into entries, checks them, adds them to the book |
| `public/pdf-import.js` | The window where the user checks and confirms |
| `public/lib/ocr/`, `public/lib/pdf*.mjs` | Tesseract.js 7.0.0 (with core 5.1.1 for old browsers) and PDF.js, loaded only when an old PDF is opened. After an update, convert these scripts with `esbuild --target=chrome80`, or phones with an older browser cannot run them |

## iPhone, iPad and computers

The website works in any current browser. On an iPhone or iPad, open it in Safari, tap Share, then **Add to Home Screen**, and always use that icon: it keeps its own data, and Safari may delete the data of sites not opened for a week. Each browser and device keeps its own cash book, so move data with a backup file or PDF.

## Android app

`android/` builds **SHG Cashbook Agent**, a separate app with the cash book screens packed inside. The cash book works without internet. Reading photos needs internet and the Netlify site above, because the Claude key must never be inside an app: anyone could take it out. On the first scan the app asks for the site's address and the access code.

The app keeps its own data. To move from the website, use **Download Backup** there and **Restore from backup or cash book PDF** on the app's login screen.

### What the app may do

- Its only permission is internet access. It cannot read SMS, contacts, location or files. Photos come from the phone's own camera app and file picker.
- It only opens its own pages. Other links open in the browser.
- Unencrypted connections are blocked, and the system does not copy its data off the phone.

### Installing

- **Google Play** (upload the `.aab`): the way to install without an "unknown app" question. Google reviews the app. Use "Internal testing" for a small group.
- **Direct install** (send the `.apk`): Android asks to allow the source, and Play Protect may offer to scan an app it has not seen before. Let it scan. Do not switch Play Protect off. Google is also introducing developer verification for apps installed outside Play, so register the developer and the app name `in.shgcashbook.agent` when it applies to you.

### Building

Needs JDK 17 or newer and the Android SDK (platform 36).

```
cd android
./gradlew assembleRelease bundleRelease lintRelease
```

Add `-PagentUrl=https://your-site.netlify.app` to fill in the address for your users. Raise `versionCode` and `versionName` in `app/build.gradle` for every update.

Releases are signed with `android/shg-signing-key.jks`, described by `android/keystore.properties` (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`). Neither is in git. Keep both safe and private: phones accept an update only if it is signed with the same key.

## Privacy

Photos and member names go to Claude. The photos wait in this site's Netlify storage until reading starts and are then deleted. The result is deleted once the phone has it; anything left over is removed at the next scan after 24 hours.

## Run it on a computer

```
npm install
export SCAN_ACCESS_CODE=choose-a-code
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
npm start        # http://localhost:8080
npm test
```

## Files

| Path | What it does |
|---|---|
| `agent/prompt.mjs` | Instructions: where each kind of record goes and how to read the pages |
| `agent/schema.mjs` | The form Claude fills in |
| `agent/checks.mjs` | Checks the sums |
| `agent/read-photos.mjs` | Reads, checks, looks again |
| `agent/jobs.mjs` | Access code and background jobs |
| `netlify/functions/`, `server.mjs` | The same agent on Netlify and on your computer |
| `public/scan-place.js` | Puts a reading into the cash book |
| `public/scan.js` | The Scan photos tab |
| `public/index.html` | The cash book app |
| `android/` | The Android app |

After changing files in `public/`, raise the version in `CACHE` in `public/sw.js`.
