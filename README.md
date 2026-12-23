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

After changing files in `public/`, raise the version in `CACHE` in `public/sw.js`.
