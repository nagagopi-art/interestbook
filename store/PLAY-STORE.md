# Interest Book on Google Play

Files to upload: `InterestBook.aab` (project folder) and the pictures in this folder.

## Before you start

1. **Developer account.** Register at [play.google.com/console](https://play.google.com/console). There is a one-time fee, paid by card.
   The fee is US$25, and prepaid cards are not accepted ([details](https://support.google.com/googleplay/android-developer/answer/6112435)).
   Google requires an **organization** account for "financial products and services, including banking, loans..." ([account types](https://support.google.com/googleplay/android-developer/answer/13634885)). Its definition is broad: "related to the management or investment of money" ([policy](https://support.google.com/googleplay/android-developer/answer/9876821)). It does not mention record books like this one, so an organization account is the safer choice. It needs a registered business and a D-U-N-S number, which Dun & Bradstreet gives free of charge.
   A personal account may be refused for this app, and the fee may not come back. Ask Play Console support before paying.
2. **Privacy page.** In Render, open **interest-book > Environment** and add:
   - `OPERATOR_NAME`: your name or business name, the same as the developer name on Google Play
   - `CONTACT_EMAIL`: an address you read, because it becomes public

   Then deploy, open https://interest-book.onrender.com/privacy and read it. It must be true. It promises that backups are deleted within 90 days. The weekly backup deletes files after 80 days, but only when it runs; delete copies on USB drives yourself.
3. **Test login for Google.** Create an account in the app only for the reviewers, with a few invented loans. Do not use a real one.

## Store listing

**App name:** Interest Book

**Short description** (at most 80 characters):

> Private record book for loans you gave: interest, payments and return dates

**Full description:**

> Interest Book is a private record book for money you have already lent. Write down each loan and see what is still to be collected.
>
> • Interest per day, month or year, or a fixed amount
> • Payments are split into interest and principal for you
> • Return dates, days passed and late loans at a glance
> • A loan assistant answers questions such as "Who has to pay this week?"
> • Keep notes and ID proofs with each person
> • Use one account on up to 5 devices and link them with a QR code
> • English, Telugu and Hindi, light and dark theme
> • One total for a person with several loans, with the date and time of each
>
> Each account is separate, and other users cannot see your records. There are no ads.
>
> Interest Book only keeps records. It does not offer, arrange or advertise loans, does not connect borrowers with lenders, and does not move money. ID numbers are checked for typing mistakes only, not verified with any government service.

**Category:** Finance. **Pictures:** `icon-512.png`, `feature-graphic.jpg`, `screenshot-1` to `5` (they show invented people).

## App content answers

| Question | Answer |
|---|---|
| Privacy policy | https://interest-book.onrender.com/privacy |
| Delete account address | https://interest-book.onrender.com/delete-account |
| Ads | No |
| App access | Needs a login. Give the test username and password, and write: "The first opening can take about a minute." |
| Target age | 18 and over |
| Financial features | See below |

**Financial features.** Answer for what the app really does: it is a bookkeeping tool and does not provide loans. If no option fits, choose **Other** and describe it like the last paragraph of the description. Do not choose "Personal loan direct lender": in India, Google accepts personal loan apps only from lenders on the RBI's list ([policy](https://support.google.com/googleplay/android-developer/answer/9876821)). If the app is ever used to offer loans to the public, those rules apply.

**Data safety.** Data is collected, encrypted in transit, and can be deleted by the user. It is not sold. Render and Neon only store it for you as service providers.

| Data | Collected | Why |
|---|---|---|
| Name, phone number, address | Yes, optional | App functions |
| User ID (username) | Yes, required | Account |
| Other personal info (ID type and number) | Yes, optional | App functions |
| Other financial info (loans and payments) | Yes | App functions |
| Photos (ID proofs) | Yes, optional | App functions |
| Location, contacts, messages, advertising ID | No | |

Google changes these forms. Read each question and answer what is true.

## Upload

1. **Create app**, fill in the listing and the app content above.
2. **Testing > Closed testing**: create a release and upload `InterestBook.aab`. Accept **Play App Signing**.
   New personal accounts need at least 12 testers for 14 days in a row before they can publish ([rule](https://support.google.com/googleplay/android-developer/answer/14151465)).
3. Then apply for production and send it for review.

People who installed the APK by hand may have to uninstall it before installing from Google Play, because Google signs the app with its own key. Their data is online and stays safe.

For every update, raise `versionCode` in `mobile/android/app/build.gradle` and run `mobile/build-apk.ps1` again.

**Keep `mobile/android/interest-book.jks` and `mobile/android/keystore.properties` safe.** They are needed for every update and are not on GitHub.
