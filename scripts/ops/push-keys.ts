/** Prints a new VAPID key pair as .env lines:  pnpm -s push:keys >> .env  (then set VAPID_SUBJECT to your address). */
import webpush from "web-push";

const keys = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log("VAPID_SUBJECT=mailto:you@example.com");
