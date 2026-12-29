# Put Interest Book online with Google Cloud

> The setup script has not been tested from start to finish yet. For free hosting, see [RENDER.md](RENDER.md).

You need a Google Cloud account with billing turned on. Use an account that belongs to the person who owns the loan data.

## 1. Create the server

In [console.cloud.google.com](https://console.cloud.google.com), open **Compute Engine > VM instances > Create instance** and choose:

| Setting | Value |
|---|---|
| Region | `us-central1` (also free: `us-west1`, `us-east1`) |
| Machine type | `e2-micro` |
| Boot disk | Ubuntu 24.04 LTS (x86/64), **Standard persistent disk**, 30 GB |
| Firewall | Tick **Allow HTTP traffic** and **Allow HTTPS traffic** |
| Backups / snapshots | Off (they can cost money) |

The price shown while creating may not subtract the free allowance. In **Billing > Budgets & alerts**, add a small budget so that you get an email if anything is charged. A budget only warns; it does not stop charges.

Then open **VPC network > IP addresses** and change the server's external IP from *Ephemeral* to *Static*, so the web address never changes. Release it if you ever delete the server, because an unused static IP is charged.

## 2. Install the app

1. On the VM instances page, click **SSH** next to the server. A black window opens.
2. Click **Upload file** in that window and choose `deploy/interest-book.tar.gz` from this project.
3. Paste this and press Enter:

```
tar xzf interest-book.tar.gz && sudo bash interest-book/setup.sh
```

4. Type a username and password when asked. The password does not show while you type.

After a few minutes it prints your address, like `https://34-56-78-90.sslip.io`.

To keep the loans already saved on the PC: in the PC version open **Profile > Download full backup**, rename the file to `interest.db`, upload it too, and run this instead. The PC username and password then work online.

```
tar xzf interest-book.tar.gz && mv interest.db interest-book/ && sudo bash interest-book/setup.sh
```

This only works the first time, before the server has data of its own.

## 3. Connect the phones

For the Android app, put the `https://` address in `SERVER` in `server/public/app.js` and build a new APK. iPhone, Windows and Mac: open the same address in the browser.

After moving online, enter loans only there. The PC version is a separate copy, and the two do not sync.

## Looking after it

- **Backups:** the server saves a copy every day and keeps 14, but they are on the same disk. Once a week, open the address on a computer and use **Profile > Download full backup**. Keep that file private; it contains the ID photos.
- **Own web address:** the free `sslip.io` address depends on an outside service. For business use, a paid domain is more dependable. Point it to the server's IP, then run `sudo bash interest-book/setup.sh loans.yourdomain.in`.
- **Update the app:** run `bash deploy/make-package.sh` on the PC, upload the new file and repeat the first command in step 2. Accounts and data are kept.
- **Forgot the password:**

```
cd /opt/interest-book && sudo -u interestbook env DB_FILE=/var/lib/interest-book/interest.db /opt/node/bin/node src/reset-password.js "new password"
```

- **Restore a backup:** upload it as `interest.db`, then:

```
sudo systemctl stop interest-book
sudo install -m 600 -o interestbook -g interestbook interest.db /var/lib/interest-book/interest.db
sudo systemctl start interest-book
```

- **Something is wrong:** `sudo journalctl -u interest-book -n 50` (app) or `sudo journalctl -u caddy -n 50` (web address and HTTPS).
