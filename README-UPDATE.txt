ELITE MODEL AGENCY UPDATE BUNDLE

Files included:
- server.js
- package.json
- public/register.html
- public/payment.html

Deployment notes:
1. Replace the matching files in your GitHub repository.
2. Commit to main and let Render deploy.
3. Existing DATABASE_URL and ADMIN_PASSWORD environment variables remain required.
4. Configure SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, and MAIL_FROM in Render to send approval/rejection emails.
5. Gift-card photos and receipts are stored in PostgreSQL as image data. Each file is limited to 5 MB.
6. The Bitcoin rate is fetched from CoinGecko and cached for 60 seconds. A live rate can be temporarily unavailable.
7. The 3–5 minute review period is a target only, not guaranteed.
8. Admin review remains protected by the existing Bearer ADMIN_PASSWORD mechanism.
9. This bundle does not include the homepage, stylesheet, i18n.js, or an admin dashboard UI; keep your existing versions of those files.
10. Before accepting gift-card submissions, make sure the card redemption code/PIN is fully covered in the photo. Never collect the redeemable code in the form.
