# SHG Cash Book with a photo-reading agent

Members photograph their paper records. The agent reads them, puts each amount in its place, and the cash book is ready to check, print or download.

## How a scan works

1. In the **Upload records** tab, choose up to 6 photos (cash book page, savings sheet, loan ledger, passbook).
2. Claude reads them and sorts every amount: savings, repayments (principal and interest), new loans, deposits, expenses, opening balances, members.
3. The agent checks the sums against the totals on the page. If they differ, Claude looks at the photos again, up to two more times.
4. The entries go into the cash book. A report shows what went where, what needs checking, and what had no place. **Undo this upload** takes it all back.

A scan never replaces a different value that is already saved: it shows both and lets you choose. Scanning a page twice does not count it twice. The numbered tabs are still there for corrections.

## Excel files

**Upload Excel** takes up to 3 `.xlsx` files at a time.

- **The app's own form** (`public/SHG_Cashbook_Form.xlsx`, button **Get the Excel form**): one file for one month, with three sheets (group and members, savings and loans, other money). Every box has a fixed place, so it is read on the device without Claude. Anything that does not fit is listed in the report, never guessed. The form can also be printed, filled by hand and photographed.
- **Other Excel files** are sent to the photo agent as text, so they count as a reading.

To change the form, edit `tools/make-form.py` and the places in `public/excel.js` together, then run the script. Old `.xls` files must first be saved as `.xlsx`.

## Logins and online copies

Each person has one login: mobile number and 6-digit PIN. A login can hold up to 20 SHGs (**My SHGs**) and reaches only those. Everything is saved on the device first and then online, so the app also works without internet and catches up later.

- **New phone:** log in with the same number and PIN.
- **Forgot PIN:** the recovery code shown at registration sets a new one. Without the code nobody can reset it.
- **Wrong PIN:** after 5 wrong tries the login is locked for 15 minutes, then longer each time. Devices already signed in are not affected.
- **Two devices changed the same SHG:** the app asks which copy to use and keeps the other under **Earlier online copies**, where the state before each day's first change is also kept (30 at most).
- **Logins of earlier versions** (4-digit PIN) still work on their device. **Save online** gives them a 6-digit PIN and an online copy.
- The mobile number is not checked by SMS. Whoever registers a number first has it.

The copies are in the site's Netlify Blobs store `cash-books`. PINs, recovery codes and sign-ins are stored only as hashes. The cash books are not hidden from the owner of the Netlify account. To remove a login completely, delete the entries `user/<number>`, `book/<number>/` and `old/<number>/` there.

## Put it online (Netlify)

Photo reading needs a server part, so dragging the folder to Netlify Drop or using GitHub Pages is not enough. There the cash book works, but not the photos.

1. In Netlify choose **Add new project > Import an existing project** and pick this repository. The settings come from `netlify.toml`. To keep the link of a site you already have, connect the repository to that site instead.
2. That is all on Netlify's credit-based plans: Netlify's AI Gateway supplies Claude and takes the cost from your Netlify credits ($1 = 180 credits). When the credits are used up, reading stops, and Netlify may pause the site.

Anyone with a login can have records read. There is no access code; daily limits protect your money instead. Optional settings, under **Project configuration > Environment variables** (deploy again after a change):

| Variable | Value |
|---|---|
| `SCAN_LOGIN_LIMIT` | Readings a day for each login. Default 10. |
| `SCAN_SITE_LIMIT` | Readings a day for the whole site. Default 30. |
| `ANTHROPIC_API_KEY` | Your own key from [platform.claude.com](https://platform.claude.com), if Anthropic should bill you instead of Netlify. |
| `SCAN_MODEL` | Default `claude-opus-5-6`. |
| `SCAN_EFFORT` | `low`, `medium` (default), `high`. Higher is more careful, slower and dearer. |

If the web address changes, use **Download Backup** on the old one and restore it on the new one.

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

The website works in any current browser. On an iPhone or iPad, open it in Safari, tap Share, then **Add to Home Screen**, and always use that icon: it keeps its own data, and Safari may delete the data of sites not opened for a week. Log in with the same number and PIN on every device.

## Android app

`android/` builds **SHG Cashbook Agent**, a separate app with the cash book screens packed inside. The cash book works without internet. Reading photos needs internet and the Netlify site above, because the Claude key must never be inside an app: anyone could take it out. Build the app with the site's address (see below), otherwise it asks for it at the first upload.

The app and the website share the online copy: log in with the same number and PIN.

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

Photos, member names and Excel files other than the form go to Claude. They wait in this site's Netlify storage until reading starts and are then deleted. The result is deleted once the phone has it; anything left over is removed at the next scan after 24 hours.

## Run it on a computer

```
npm install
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
| `agent/jobs.mjs` | Background jobs |
| `agent/accounts.mjs` | Logins and online copies |
| `netlify/functions/`, `server.mjs` | The same agent on Netlify and on your computer |
| `public/scan-place.js` | Puts a reading into the cash book |
| `public/scan.js` | The Upload records tab |
| `public/excel.js`, `public/lib/fflate.min.js` | Reads Excel files (fflate 0.8.4) |
| `public/account.js` | Login, My SHGs, online saving |
| `public/index.html` | The cash book app |
| `android/` | The Android app |

After changing files in `public/`, raise the version in `CACHE` in `public/sw.js`.
