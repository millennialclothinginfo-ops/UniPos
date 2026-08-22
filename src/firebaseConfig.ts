// ─────────────────────────────────────────────────────────────────────────────
// firebaseConfig.ts
// Firebase configuration loaded from environment variables.
// NEVER hardcode API keys here — use .env.local (gitignored).
//
// Required .env.local variables:
//   VITE_FIREBASE_API_KEY=...
//   VITE_FIREBASE_AUTH_DOMAIN=...
//   VITE_FIREBASE_PROJECT_ID=...
//   VITE_FIREBASE_STORAGE_BUCKET=...
//   VITE_FIREBASE_MESSAGING_SENDER_ID=...
//   VITE_FIREBASE_APP_ID=...
//   VITE_FIREBASE_MEASUREMENT_ID=...   (optional)
// ─────────────────────────────────────────────────────────────────────────────

export const firebaseConfig = {
  apiKey:            import.meta.env.VITE_FIREBASE_API_KEY            as string,
  authDomain:        import.meta.env.VITE_FIREBASE_AUTH_DOMAIN        as string,
  projectId:         import.meta.env.VITE_FIREBASE_PROJECT_ID         as string,
  storageBucket:     import.meta.env.VITE_FIREBASE_STORAGE_BUCKET     as string,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string,
  appId:             import.meta.env.VITE_FIREBASE_APP_ID             as string,
  measurementId:     import.meta.env.VITE_FIREBASE_MEASUREMENT_ID     as string | undefined,
};

// Runtime guard — fail fast in dev if any required key is missing
if (import.meta.env.DEV) {
  const required = ["apiKey","authDomain","projectId","storageBucket","messagingSenderId","appId"] as const;
  for (const key of required) {
    if (!firebaseConfig[key]) {
      throw new Error(
        `[firebaseConfig] Missing env variable: VITE_FIREBASE_${key.replace(/([A-Z])/g,"_$1").toUpperCase()}\n` +
        `Create a .env.local file in your project root with the Firebase config values.`
      );
    }
  }
}
