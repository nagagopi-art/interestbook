# Interest Book

Keeps track of money given on interest: how much was given, the interest, what came back, what remains, the dates and the number of days.

- `server/` – Node.js API (Express) and database (SQLite on a PC, PostgreSQL online). It also serves the website.
- `server/public/` – the frontend, used by both the website and the Android app.
- `mobile/` – the Android project that packs the frontend into an APK.
- `InterestBook.apk` – the app to install on the phone.

## Start the server

Needs Node.js 22.13 or newer.

```
cd server
npm install
npm start
```

It prints the addresses to use. Open the "This PC" address in a browser and **create an account**.

### Automatic start

On this PC a shortcut in the Windows Startup folder ("Interest Book Server") runs `server/start-hidden.ps1` when you sign in. There is no window; messages go to `server/data/server.log`.

- Stop automatic start: press Win+R, type `shell:startup`, and delete the shortcut.
- Stop the server now: end `node.exe` (Node.js) in Task Manager.
- Start it by hand: double-click the same shortcut.

## Use the phone app

Copy `InterestBook.apk` to the phone, open it and log in. Allow installing from this source if asked. The app always uses the online server; its address is `SERVER` in `server/public/app.js`, and changing it means building a new APK.

To use a server running on this PC instead, open its address in the phone's browser on the same Wi-Fi.

### Give everyone a new version

1. Raise `versionCode` and `versionName` in `mobile/android/app/build.gradle`, and `VERSION` in `server/public/app.js`.
2. Run `mobile/build-apk.ps1`. It also puts the APK in `server/download`.
3. Commit, push and deploy the server.

The app then shows **New version** with an **Update** button on Home, Profile and the login page. Nothing is installed until the user taps it and confirms with **Install**, and they stay logged in. This works from version 2.1. The Play Store build leaves updates to the Play Store.

## Accounts

- Anyone can tap **Create account** on the login page. All accounts are equal, and each has its own separate people, loans and payments. No account can see or change another.
- A new account gets a **recovery code**, shown once. **Forgot password?** asks for it. A new code can be made in **Profile**.
- An account made before recovery codes existed can use the server's `SETUP_CODE` in its place until it makes one.
- An account can be logged in on at most 5 devices of any kind. **Profile > Devices** lists them and can log one out.
- To add a device without typing the password: on a logged-in device use **Profile > Devices > Link a device**, and on the new one **Link with QR code**. The code works once, for 2 minutes.
- There is no limit on the number of accounts, but one internet connection can create at most 30 an hour.

## Loan assistant

The home page has a chat for questions such as "Who has to pay this week?", "How much does Ravi owe?" or "Interest on 50000 at 2% for 3 months". It is built into the server (`server/src/chat.js`), understands common questions in English, and answers only from the account's own records. Nothing goes to an outside AI service.

It answers in the language chosen in **Profile > Language**, and understands common questions in English, Telugu and Hindi.

## Several loans for one person

When a person who still owes money takes another loan, choose the same person in **New loan**. The Loans page then shows one total (old balance + new loan), with every loan's amount, date and time below it. **Add payment** on the person's page pays the oldest loan first. If the same person was saved twice, open the person and tap **Same person: join**.

## Languages

English, Telugu and Hindi: **Profile > Language**, separately on each device. The texts are in `server/public/lang.js`.

## iPhone, Windows and Mac

These use the same app from the browser; there is nothing to download.

- **iPhone / iPad (iOS 16 or newer):** open the server address in Safari, then Share > Add to Home Screen.
- **Windows:** open it in Edge or Chrome. To install it as an app, use the install icon in the address bar.
- **Mac:** open it in Safari, then File > Add to Dock, or use Chrome like on Windows.

In Chrome and Edge the install icon appears only on the server PC itself (`http://localhost:4000`) or on an `https://` address. The app still works in a normal tab everywhere.

## Use it from anywhere

Follow [deploy/RENDER.md](deploy/RENDER.md) for free hosting with Render and Neon. For your own Ubuntu server there is also [deploy/GOOGLE-CLOUD.md](deploy/GOOGLE-CLOUD.md); that script has not been tested from start to finish yet. Do not open the plain `http://` address to the internet, because the password and data would travel unprotected.

Settings (environment variables): `PORT` (4000), `HOST` (`0.0.0.0`), `DB_FILE` (`server/data/interest.db`), `TIME_ZONE` (`Asia/Kolkata`), `DATABASE_URL` (PostgreSQL; replaces `DB_FILE`), `SETUP_CODE` (only for resetting accounts that have no recovery code), `OPERATOR_NAME` and `CONTACT_EMAIL` (shown on the public privacy page).

## How interest is worked out

- It is simple interest on the principal still remaining. There is no interest on interest.
- **% per month / year** uses calendar months: 1 Jan to 1 Feb is exactly one month. Part months are counted by days.
- **% per day** counts days. **Fixed amount** is the same however long the loan runs.
- A payment clears pending interest first, then principal. "Principal only" leaves the interest pending. "Discount" is money waived, not received.
- When nothing remains, the loan closes and the day count stops on that date.

## ID proofs and phone check

- Open a person to add Aadhaar, PAN or other proof, with a photo.
- Aadhaar and PAN numbers are checked for typing mistakes only. **This does not confirm with the government that the ID is genuine.**
- Only the last 4 digits of an Aadhaar number are stored, but a photo shows whatever is on the card. Ask for a masked Aadhaar, and get the person's permission.
- "Send code by SMS" opens the phone's SMS app with a code. Send it, ask the person to read it back, and type it in. It uses your own SIM, so your normal SMS charges apply.

## Backup

In a browser on a computer, each user can download their own loans with **Profile > Download all loans**.

Whoever runs the server can save everything, including the data of all accounts and ID photos, so keep the file private. On this PC, for the online database: in `server/`, run `npm run backup:neon -- "C:\path\to\folder"` (it uses the address in `.env.local`). The Windows scheduled task "Interest Book weekly backup" does this every Sunday at 8 PM with `server/backup-weekly.ps1`; results are in `backup-log.txt` in the backup folder. For the local database, stop the server and copy `server/data/interest.db`; to restore it, put it back in the same place.

## Other tasks

- Lost both password and recovery code: whoever runs the server can run, in `server/`, `npm run reset-password -- "new password" "username"`. First make sure it is really that person asking.
- Run the tests: in `server/`, run `npm test`.
- Publish on Google Play: follow [store/PLAY-STORE.md](store/PLAY-STORE.md).
- Rebuild the APK and the Play Store file (`InterestBook.aab`): in `mobile/`, run `npm install` once, then `powershell -ExecutionPolicy Bypass -File build-apk.ps1`. For an update, first raise `versionCode` in `mobile/android/app/build.gradle`.
- Keep `mobile/android/interest-book.jks` and `mobile/android/keystore.properties` safe and private. Without them, a new APK cannot update the installed app.
