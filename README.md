# SHG Cash Book

A cash book for self help groups that fills itself from photos of handwritten records, from printed pages and from Excel files. Users need only their login in the app, no account anywhere else.

## What it can read

| Record | How | What to expect |
|---|---|---|
| **Excel or CSV**, up to 3 files | Any table with headings such as Date, Member, Savings, Principal, Interest, Loan, Particulars, Receipt, Payment, or the app's **Excel form** | Exact. A workbook can have one sheet for each month, in Assamese too; the dates of the entries decide the month. Lines that fit no rule are listed, never guessed |
| **Handwritten registers**, minutes, savings sheets, loan ledgers in Assamese, Bengali, Hindi or English | Photo or PDF scan, up to 6 pages. Needs internet | Every value is shown below the page for checking before it is added. Unclear ones are marked red |
| **Paper form** of the app: one digit in each box | Photo. Works without internet | Every number is shown beside its picture for checking |
| **Printed or typed tables** in English, such as a bank statement | Photo or PDF scan, up to 6 pages | Read like handwriting. Without internet the device reads it by itself, in English only |

A reading never replaces a different value that is already saved: it shows both and lets you choose. Reading a page twice does not count it twice. **Undo this upload** takes everything back.

### Member list

A new SHG starts with 10 empty member rows and can have up to 20 members (`START_MEMBERS` in `public/index.html`, `MAX_MEMBERS` in `public/scan-place.js`). The **Members** tab has its own upload for an Excel file or a photo of the member list: English name, Assamese name and opening internal lending. Every row is shown for checking first. A restored backup or PDF with more members keeps them all.

### The forms

- **Excel form** (`public/SHG_Cashbook_Form.xlsx`): one file for one month. To change it, edit `tools/make-form.py` and the places in `public/excel.js` together, then run the script. Old `.xls` files must first be saved as `.xlsx`.
- **Paper form**: made by the app for the open month, with the members' names on it. Print it on A4. Black corner squares and small codes tell the app which form, month and member each box belongs to. After a change in the member list print a new one. The layout and its reader are both in `public/paper-form.js`; raise `VERSION` there when the layout changes.

`public/lib/digits.json` holds the network that reads single handwritten digits. It was trained for this app on the MNIST data set (99.6 % of 10,000 unseen digits right). Indian handwriting, thin pens and bad light can do worse, which is why every number is shown for checking.

## Month to month

The closing cash and bank balance of a month are always the opening balance of the next one, also after a later correction. Only the first month, or a month after a gap, has an opening balance to type in. The bank deposit can be lower or higher than the savings of the month. If it is higher than the cash entered so far, the app points it out and cash in hand shows below zero until the missing receipt is entered.

## Logins and online copies

Each person has one login: mobile number and 4-digit PIN. A login can hold up to 20 SHGs (**My SHGs**) and reaches only those. Everything is saved on the device first and then online, so the app also works without internet and catches up later.

- **New phone:** log in with the same number and PIN.
- **Forgot PIN:** a second 4-digit PIN, the backup PIN chosen at registration, sets a new one. **My SHGs > PIN and backup PIN** changes both.
- **Wrong PIN:** after 5 wrong tries the login is locked for 15 minutes, then longer each time. The backup PIN has its own lock, starting at 1 hour. Four digits are easy to guess without these locks, so keep them.
- **Logins made earlier** keep their 6-digit PIN and their recovery code until the user changes them.
- **Two devices changed the same SHG:** the app asks which copy to use and keeps the other under **Earlier online copies**, where the state before each day's first change is also kept (30 at most).
- **Logins that exist only on one device** keep working there. **Save online** gives them a backup PIN and an online copy.
- **Erase This SHG** empties only the SHG that is open; it stays in the list with its name. **My SHGs > Remove** takes one out of the list, here and online.
- The mobile number is not checked by SMS. Whoever registers a number first has it.

The copies are in the site's Netlify Blobs store `cash-books`. PINs, recovery codes and sign-ins are stored only as hashes. The cash books are not hidden from the owner of the Netlify account. To remove a login completely, delete the entries `user/<number>`, `book/<number>/` and `old/<number>/` there.

## Put it online (Netlify)

Logins and online copies need the small server part, so dragging the folder to Netlify Drop or using GitHub Pages is not enough. In Netlify choose **Add new project > Import an existing project** and pick this repository. The settings come from `netlify.toml`; there is nothing else to set.

Handwriting is read by Google Gemini through Netlify's AI Gateway, which needs no key and is paid from the Netlify plan's monthly credits. Deploys and visits use the same credits. **When the credits are used up, handwriting stops and Netlify may pause the whole site until the next month**, so keep an eye on the usage page of the Netlify team. The limits below only stop misuse; the free credits last for far fewer photos than 1000 a day. After a change to the Pro plan nothing in the app has to be changed. These environment variables change the defaults:

| Name | Default | Meaning |
|---|---|---|
| `SCAN_LOGIN_LIMIT` | 200 | Photos of handwriting per login and day |
| `SCAN_SITE_LIMIT` | 1000 | Photos of handwriting per day for the whole site |
| `SCAN_MODEL` | `gemini-3.8-flash` | The Gemini model |
| `GEMINI_API_KEY` | from Netlify | Your own Google key, billed by Google instead of Netlify |
| `GOOGLE_FREE_KEY` | none | Key of a Google project **without billing**. Its free daily allowance is used up before anything else; what is left goes the usual way |
| `SCAN_LIGHT_MODEL` | `gemini-3.5-flash-lite` | The lighter model for `GOOGLE_FREE_KEY`, used when the better one's free allowance is finished |

On Google's free service Google may use what is sent to improve its products; the app says so under the upload buttons. Free allowances change without notice and are shown in Google AI Studio.

If the web address changes, use **Download Backup (PDF)** on the old one and restore it on the new one.

### Web app without the Netlify badge

Netlify puts a "Powered by Netlify" badge on pages it serves for free teams; only a paid plan can switch it off. `public/` also runs from GitHub Pages at `https://roshanhdfcbank-bank.github.io/shgcashbook/`: there it uses the logins and the reading service of the Netlify site (`SITE` in `public/scan.js`, `APPS` in `agent/http.mjs`), so the same mobile number and PIN work.

## Restoring from cash book PDFs

**Download Backup (PDF)** makes one PDF with every month; its entries are also stored inside the file, so restoring is exact. **Restore from Backup or PDF** (Cash Book tab, and the login screen) and **Upload records > Cash book PDF or backup** also takes cash book PDFs, several at once. Only the months in the PDF are added or replaced.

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

`android/` builds **SHG Cashbook Agent**, a separate app with the cash book screens packed inside. The cash book, Excel files and the paper form work without internet. Handwriting and logins on several devices need the Netlify site above, so build the app with its address (see below).

PDFs, CSV files and backups are shared with WhatsApp (or WhatsApp Business, or the phone's list of apps when neither is installed).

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

## On Google Cloud

The same app also runs on Google Cloud, without the Netlify badge. In [Cloud Shell](https://shell.cloud.google.com):

```
git clone -b claude/tender-mccarthy-xfypvh https://github.com/roshanhdfcbank-bank/shgcashbook
cd shgcashbook && bash google/setup.sh
```

The script asks for the project, the free Gemini key and how many photos a day may cost money (0 unless you say otherwise), then shows the web link. Run it again to update the app.

| Service | What for |
|---|---|
| Cloud Run | The web app, logins and readings (`server.mjs`, `Dockerfile`) |
| Cloud Storage | Two private buckets in Mumbai: cash books, and photos until they are read |
| Cloud Tasks | Starts each reading, and tries again when the start fails |
| Secret Manager | The free Gemini key |
| Vertex AI | Paid readings, only when `SCAN_PAID_LIMIT` is above 0 |

Google Cloud needs a billing account even when everything stays within the free allowances. The free Gemini key must belong to **another project without billing**; a key of a project with billing is charged. A budget sends an e-mail when costs reach US$1 and US$5, but does not stop them.

Logins and cash books are separate from those on Netlify. To move an SHG, use **Download Backup (PDF)** on the old link and restore it on the new one. In the Android app the address can be changed under **Upload records > Website address**.

## Privacy

Excel files, cash book PDFs and the paper form are read on the device. Photos of other pages go to the site and from there to Google Gemini, on Netlify through its AI Gateway. The site deletes each photo as soon as its reading starts, and the result when the app has fetched it, at the latest after a day. The entries of each SHG are kept online for its login, as described above.

## Run it on a computer

```
npm install
npm start        # http://localhost:8080, for handwriting set GEMINI_API_KEY first
npm test
```

## Files

| Path | What it does |
|---|---|
| `agent/read-photos.mjs`, `agent/prompt.mjs`, `agent/schema.mjs` | Reads handwriting with Gemini; what it is told and the shape of its answer |
| `agent/fit-photos.mjs` | Makes phone photos small enough for Netlify's gateway, which refuses large requests |
| `agent/jobs.mjs` | An upload becomes a job, because reading can take longer than a web request |
| `public/reading-check.js` | The screen where the user checks what was read |
| `agent/accounts.mjs` | Logins and online copies |
| `netlify/functions/`, `agent/netlify.mjs` | The server part on Netlify |
| `server.mjs`, `agent/google.mjs`, `google/setup.sh` | The server part on Google Cloud and on your computer |
| `public/scan-place.js` | Puts a reading into the cash book |
| `public/scan.js` | The Upload records tab |
| `public/excel.js`, `public/lib/fflate.min.js` | Opens Excel and CSV files (fflate 0.8.4), reads the Excel form |
| `public/table.js` | Finds the records in any other table by its headings and words |
| `public/paper-form.js` | The paper form: layout, and reading a photo of it |
| `public/page-read.js` | Photos and scans: the paper form, or a printed table with Tesseract |
| `public/account.js` | Login, My SHGs, online saving |
| `public/index.html` | The cash book app |
| `android/` | The Android app |

After changing files in `public/`, raise the version in `CACHE` in `public/sw.js`.
