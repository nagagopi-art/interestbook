# Put Interest Book online for free: Render + Neon

Render runs the app. Neon keeps the data. The code comes from the GitHub repository.

## 1. Neon (the database)

The project `my-neon-project` (AWS Asia Pacific, Singapore) is already set up, and `render.yaml` puts the app in Singapore too, because the app and its database must be close together. If you use a database in another region, change `region` in `render.yaml` before the first deploy.

Open the project in [console.neon.tech](https://console.neon.tech), click **Connect** and copy the connection string. It starts with `postgresql://`.

Keep that text secret: anyone who has it can read all the data. Do not put it in GitHub, WhatsApp or email.

## 2. Render (the app)

1. Sign up at [render.com](https://render.com) using **GitHub**, and allow access to this repository.
2. Click **New > Blueprint** and choose the repository. Render reads `render.yaml`.
   Do not choose **Static Site**: it cannot run the server.
3. It asks for two values:
   - `DATABASE_URL`: paste the Neon connection string.
   - `SETUP_CODE`: make up a secret of at least 8 characters. It creates the owner account and resets forgotten passwords, so keep it private.
4. Click **Apply** and wait until the service shows **Live**. Its address looks like `https://interest-book-xxxx.onrender.com`.

## 3. Create the account

Open the address in a browser. Enter the setup code and choose a username and password.

**To bring loans already saved on the PC instead**, do this before creating an account online: in the PC version use **Profile > Download full backup** (owner login), then in PowerShell:

```
cd server
$env:DATABASE_URL = 'paste the Neon connection string'
npm run import -- "C:\path\to\the\backup.db"
Remove-Item Env:DATABASE_URL
```

The PC username and password then work online.

## 4. Connect the phones

Install the newest `InterestBook.apk`. It already knows the address `https://interest-book.onrender.com`; just log in. On iPhone, Windows and Mac, open the same address in the browser.

After moving online, enter loans only there. The PC version is a separate copy, and the two do not sync.

## Good to know

- **Waking up:** after 15 minutes without use the free server sleeps. The next opening takes about a minute, and the app shows a message while it waits.
- **Backups:** once a week, open the address on a computer and use **Profile > Download full backup** (owner login). This is your only copy outside Neon. Keep it private; it contains the ID photos.
- **Space:** Neon's free plan is limited. When it is full, new photos cannot be saved until you delete some or upgrade.
- **Updates:** after a push to GitHub, check **Events** in Render. If it did not update by itself, use **Manual Deploy > Deploy latest commit**. The data is not touched.
- **Forgot the password:** tap **Forgot password?** on the login page and enter the setup code. The code is in Render under **Environment > SETUP_CODE**.
- **It does not start:** open the service in Render and look at **Logs**.
