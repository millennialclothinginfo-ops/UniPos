# UniPOS Pro v2.0 — Firebase Setup Guide

## কেন Firebase?

| Feature | আগে (Google Drive OAuth) | এখন (Firebase) |
|---|---|---|
| Login method | Code copy-paste | One-click popup ✅ |
| Email/Password | ❌ | ✅ |
| Data sync | Google Drive JSON | Firestore realtime ✅ |
| Offline support | ❌ | ✅ (cached) |
| Multi-device | ✅ | ✅ |
| Security | Client secret exposed | Firebase rules ✅ |

---

## ধাপ ১ — Firebase Project তৈরি

1. https://console.firebase.google.com যান
2. **"Add project"** → project name: `unipos-pro` → Continue
3. Google Analytics: skip করুন → **Create project**

---

## ধাপ ২ — Web App যোগ করুন

1. Project overview → **</>** (Web) আইকনে click করুন
2. App nickname: `UniPOS Web` → **Register app**
3. `firebaseConfig` object টি copy করুন
4. `src/firebaseConfig.ts` ফাইলে paste করুন:

```typescript
export const firebaseConfig = {
  apiKey:            "AIzaSy...",
  authDomain:        "unipos-pro.firebaseapp.com",
  projectId:         "unipos-pro",
  storageBucket:     "unipos-pro.appspot.com",
  messagingSenderId: "1234567890",
  appId:             "1:1234567890:web:abc123",
};
```

---

## ধাপ ৩ — Authentication চালু করুন

1. Firebase Console → **Authentication** → **Get started**
2. **Sign-in method** tab:
   - **Email/Password** → Enable → Save
   - **Google** → Enable → Project support email দিন → Save

---

## ধাপ ৪ — Firestore Database তৈরি করুন

1. Firebase Console → **Firestore Database** → **Create database**
2. **Production mode** select করুন → Next
3. Location: `asia-south1` (Mumbai, Bangladesh এর কাছে) → **Done**
4. **Rules** tab → নিচের rules paste করুন:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId}/data/{document} {
      allow read, write: if request.auth != null && request.auth.uid == userId;
    }
  }
}
```

5. **Publish** করুন

---

## ধাপ ৫ — Google OAuth Authorized Domain যোগ করুন

1. Firebase Console → Authentication → **Settings** → **Authorized domains**
2. আপনার domain যোগ করুন (Vercel/Netlify deploy করলে)
3. Local dev এর জন্য `localhost` already আছে ✅

---

## ধাপ ৬ — App চালু করুন

```bash
npm install        # Firebase সহ সব package install হবে
npm run dev        # Dev server চালু
```

---

## Deploy (Production)

```bash
npm run build      # dist/ folder তৈরি হবে
# Vercel/Netlify তে dist/ folder deploy করুন
```

**Vercel এ deploy করলে:**
- Firebase Console → Authentication → Authorized domains → আপনার Vercel URL যোগ করুন

---

## XLSX Backup / Recovery

- Topbar এ **📊 button** click করলে XLSX file download হবে
- File এ আছে: Inventory, Sales, Purchase, Clients, Expenses, Cashflow
- যেকোনো সময় data হারিয়ে গেলে এই file থেকে পুনরুদ্ধার করা যাবে

---

## কীভাবে কাজ করে

```
User Login (Google/Email)
       ↓
Firebase Auth (uid পাই)
       ↓
Firestore: users/{uid}/data/appData
       ↓
Data load → App render
       ↓
Data change হলে → 8 সেকেন্ড পরে auto-save
       ↓
অন্য device এ login করলে → same data load
```

