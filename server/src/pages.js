// Public pages that the app stores ask for: the privacy policy and how to delete an account.
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (title, body) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - Interest Book</title><link rel="icon" href="/icon.svg"><script src="/theme.js"></script><link rel="stylesheet" href="/style.css">
<style>main { max-width: 700px; line-height: 1.6; } main li { margin: 6px 0; } main a { color: var(--brand); }</style></head>
<body><header id="top"><div class="bar"><h1>Interest Book</h1></div></header><main id="page"><h1>${title}</h1>${body}</main></body></html>`;

export function publicPages({ operator, email }) {
  const who = operator ? esc(operator) : 'the operator of this server';
  const contact = email ? `<a href="mailto:${esc(email)}">${esc(email)}</a>` : 'the person who gave you the app';
  return {
    privacy: page('Privacy policy', `
<p>This policy is for the Interest Book app and website, run by ${who}. Last changed: 29 December 2026.</p>
<p>Interest Book is a private record book. You write down loans you have made yourself, and the app works out interest and dates. It does not offer, arrange or advertise loans, and it does not move money.</p>
<h2>What is stored</h2>
<ul>
<li><b>Your account:</b> username, and your name, business name and phone number if you enter them. Your password and recovery code are stored only in scrambled (hashed) form.</li>
<li><b>Your devices:</b> the type of each device that is logged in (for example "Chrome on Windows"), and when it was added and last used.</li>
<li><b>What you record:</b> people's names, phone numbers and addresses, loans, payments and notes.</li>
<li><b>ID proofs, if you add them:</b> the type, a PAN or other ID number, only the last 4 digits of an Aadhaar number, and photos you take or choose.</li>
</ul>
<p>Internet addresses are used for a short time to stop password guessing and fake accounts. The hosting company may also keep technical logs. The app has no advertising and no tracking.</p>
<h2>Camera, photos and SMS</h2>
<p>The camera is used only when you scan a QR code to link a device or take an ID photo. The app receives only photos that you choose. Codes to check a phone number are sent from your own SMS app; Interest Book cannot read your messages, contacts or location.</p>
<h2>How it is used and shared</h2>
<p>The data is used only to run the app for you. It is not sold, and it is not shared for advertising. Other users cannot see your records. The data is stored by hosting companies that work for us: Render (the server) and Neon (the database), in Singapore. The operator can technically reach the stored data and uses this only to run, repair and back up the service, or when the law requires it. The loan assistant runs on our own server and sends nothing to an outside AI service.</p>
<h2>Protection</h2>
<p>Data travels over an encrypted connection (HTTPS). Every account can open only its own records.</p>
<h2>How long it is kept, and deleting it</h2>
<p>Your data is kept until you delete it. You can delete single records, or your whole account, in the app. See <a href="/delete-account">how to delete your account</a>. Deleted data can remain in private backups for up to 90 days.</p>
<h2>People whose details you record</h2>
<p>You are responsible for having permission to record another person's details and ID, and for keeping them private. If someone has recorded your details and you want them corrected or removed, ask that person, or contact us.</p>
<h2>Children</h2>
<p>The app is for adults who keep business records. It is not for anyone under 18.</p>
<h2>Contact</h2>
<p>For questions about privacy, contact ${contact}.</p>`),
    deleteAccount: page('Delete your account', `
<p>You can delete your Interest Book account and all its data at any time, in the app or on this website.</p>
<ol>
<li>Open the app, or <a href="/#/delete">log in here</a>.</li>
<li>Go to <b>Profile</b> and choose <b>Delete my account</b>.</li>
<li>Enter your password and confirm.</li>
</ol>
<h2>What is deleted</h2>
<p>Straight away: your account, profile, logged-in devices, and all people, loans, payments and ID proofs in it. This cannot be undone. Private backups can still contain the data for up to 90 days.</p>
<p>To delete only some data, delete single loans, payments, proofs or people in the app and keep your account.</p>
<h2>If you cannot log in</h2>
<p>Use <a href="/#/forgot">Forgot password?</a> with your recovery code. If you have lost that too, contact ${contact} and give your username. We must first check that the account is yours.</p>`),
  };
}
