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

It prints the addresses to use. Open the "This PC" address in a browser and **create the account straight away**: the first person to open a new server creates the owner account.

### Automatic start

On this PC a shortcut in the Windows Startup folder ("Interest Book Server") runs `server/start-hidden.ps1` when you sign in. There is no window; messages go to `server/data/server.log`.

- Stop automatic start: press Win+R, type `shell:startup`, and delete the shortcut.
- Stop the server now: end `node.exe` (Node.js) in Task Manager.
- Start it by hand: double-click the same shortcut.

## Use the phone app

Copy `InterestBook.apk` to the phone, open it and log in. Allow installing from this source if asked. The app always uses the online server; its address is `SERVER` in `server/public/app.js`, and changing it means building a new APK.

To use a server running on this PC instead, open its address in the phone's browser on the same Wi-Fi.

## Accounts

- The first account is the owner. After that, anyone can tap **Create account** on the login page. Each account has its own separate people, loans and payments.
- The owner sees the list of accounts in **Profile > All accounts**, and can set a new password there when someone forgets it, or delete an account with its loans.
- **Forgot password?** on the login page uses the server's `SETUP_CODE`. Keep that code private: it can reset any account.
- One internet connection can create at most 10 accounts an hour.

## iPhone, Windows and Mac

These use the same app from the browser; there is nothing to download.

- **iPhone / iPad (iOS 16 or newer):** open the server address in Safari, then Share > Add to Home Screen.
- **Windows:** open it in Edge or Chrome. To install it as an app, use the install icon in the address bar.
- **Mac:** open it in Safari, then File > Add to Dock, or use Chrome like on Windows.

In Chrome and Edge the install icon appears only on the server PC itself (`http://localhost:4000`) or on an `https://` address. The app still works in a normal tab everywhere.

## Use it from anywhere

Follow [deploy/RENDER.md](deploy/RENDER.md) for free hosting with Render and Neon. For your own Ubuntu server there is also [deploy/GOOGLE-CLOUD.md](deploy/GOOGLE-CLOUD.md); that script has not been tested from start to finish yet. Do not open the plain `http://` address to the internet, because the password and data would travel unprotected.

Settings (environment variables): `PORT` (4000), `HOST` (`0.0.0.0`), `DB_FILE` (`server/data/interest.db`), `TIME_ZONE` (`Asia/Kolkata`), `DATABASE_URL` (PostgreSQL; replaces `DB_FILE`), `SETUP_CODE` (needed to create the owner account and for a forgotten password).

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

In a browser on the computer, log in as the owner and use **Profile > Download full backup**. It contains the data of all accounts. Or stop the server and copy `server/data/interest.db`. That one file is all the data, including ID photos, so keep copies private. To restore it, stop the server and put it back as `server/data/interest.db`.

## Other tasks

- Forgot the password on a server without a setup code: in `server/`, run `npm run reset-password -- "new password"`. Add a username at the end for an account other than the owner.
- Run the tests: in `server/`, run `npm test`.
- Rebuild the APK: in `mobile/`, run `npm install` once, then `powershell -ExecutionPolicy Bypass -File build-apk.ps1`. For an update, first raise `versionCode` in `mobile/android/app/build.gradle`.
- Keep `mobile/android/interest-book.jks` and `mobile/android/keystore.properties` safe and private. Without them, a new APK cannot update the installed app.
