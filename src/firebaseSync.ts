// ═══════════════════════════════════════════════════════════════
// UniPOS Pro — Firebase Auth + Firestore Sync (Production)
// ═══════════════════════════════════════════════════════════════
// Features:
//  ✅ Google Gmail login (popup, no copy-paste)
//  ✅ Email + Password register/login
//  ✅ Same data across ALL devices for same account
//  ✅ Auto-save to Firestore (realtime)
//  ✅ XLSX export to Google Drive for recovery
//  ✅ Multi-tab safe (no IndexedDB persistence lock)
//  ✅ RBAC: role fetched from Firestore (not client-mutable)
// ═══════════════════════════════════════════════════════════════

import { initializeApp, getApps }             from "firebase/app";
import {
  getAuth, onAuthStateChanged, signOut,
  GoogleAuthProvider, signInWithPopup,
  createUserWithEmailAndPassword, signInWithEmailAndPassword,
  updateProfile,
  type User,
}                                              from "firebase/auth";
import {
  getFirestore, doc, setDoc, getDoc, runTransaction, onSnapshot,
}                                              from "firebase/firestore";
import { firebaseConfig }                      from "./firebaseConfig";
import * as XLSX                               from "xlsx";

// ─── Admin contact shown on the pending-approval screen ────────
export const ADMIN_CONTACT_EMAIL = "tarikaziz815@gmail.com";

// ─── Init ─────────────────────────────────────────────────────
const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const auth    = getAuth(app);
export const db      = getFirestore(app);

// ─── Logging helper ───────────────────────────────────────────
// In production, errors are suppressed from the console to avoid
// leaking Firestore paths, UIDs, or stack traces to end users.
// Set VITE_DEBUG=true in .env.local to enable verbose logging.
const isDev = import.meta.env.DEV || import.meta.env.VITE_DEBUG === "true";
function logError(context: string, e: unknown): void {
  if (isDev) console.error(`[firebaseSync] ${context}`, e);
}
function logInfo(context: string, msg: string): void {
  if (isDev) console.log(`[firebaseSync] ${context}:`, msg);
}

// ─── Types ────────────────────────────────────────────────────
export interface AppUser {
  uid:     string;
  email:   string;
  name:    string;
  picture: string;
  status:  "pending" | "approved";
  role:    "Admin" | "Manager" | "Cashier" | "Viewer"; // FIX #7 — role from Firestore
}

// ─── Approval + role status ───────────────────────────────────
// Reads the user document from Firestore (users/{uid}).
// Status and role are ONLY written here on first registration (status:"pending",
// role:"Viewer") and must be updated by an Admin via Firebase Console or a
// Cloud Function — the client CANNOT elevate its own role or status.
async function getOrCreateUserRecord(
  uid: string, email: string, name: string
): Promise<{ status: "pending" | "approved"; role: AppUser["role"] }> {
  const ref = doc(db, "users", uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const d = snap.data();
      const status: AppUser["status"] = d?.status === "approved" ? "approved" : "pending";
      // FIX #7 — only accept known roles; default to Viewer if missing/invalid
      const knownRoles: AppUser["role"][] = ["Admin", "Manager", "Cashier", "Viewer"];
      const role: AppUser["role"] = knownRoles.includes(d?.role) ? d.role : "Viewer";
      return { status, role };
    }
  } catch (e) {
    logError("getOrCreateUserRecord read", e);
    return { status: "pending", role: "Viewer" };
  }
  // First time — create record with safe defaults
  // Only an Admin (via Console/Cloud Function) can change status or role
  try {
    await setDoc(ref, {
      email,
      name,
      status:    "pending",
      role:      "Viewer",     // always start as lowest privilege
      createdAt: Date.now(),
    });
  } catch (e) {
    logError("getOrCreateUserRecord create", e);
  }
  return { status: "pending", role: "Viewer" };
}

// ─── Auth state listener ──────────────────────────────────────
export function onAuthChange(cb: (user: AppUser | null) => void): () => void {
  return onAuthStateChanged(auth, async (fbUser: User | null) => {
    if (!fbUser) { cb(null); return; }
    const name = fbUser.displayName || fbUser.email?.split("@")[0] || "User";
    const { status, role } = await getOrCreateUserRecord(fbUser.uid, fbUser.email || "", name);
    cb({
      uid:     fbUser.uid,
      email:   fbUser.email || "",
      name,
      picture: fbUser.photoURL || "",
      status,
      role,
    });
  });
}

// ─── Google Login ─────────────────────────────────────────────
export async function loginWithGoogle(): Promise<AppUser | null> {
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const result = await signInWithPopup(auth, provider);
    const u = result.user;
    const name = u.displayName || "";
    const { status, role } = await getOrCreateUserRecord(u.uid, u.email || "", name);
    return { uid: u.uid, email: u.email || "", name, picture: u.photoURL || "", status, role };
  } catch (e: any) {
    if (e.code === "auth/popup-closed-by-user") return null;
    throw e;
  }
}

// ─── Email Register ───────────────────────────────────────────
export async function registerWithEmail(name: string, email: string, password: string): Promise<AppUser | null> {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  await updateProfile(cred.user, { displayName: name });
  const { status, role } = await getOrCreateUserRecord(cred.user.uid, email, name);
  return { uid: cred.user.uid, email, name, picture: "", status, role };
}

// ─── Email Login ──────────────────────────────────────────────
export async function loginWithEmail(email: string, password: string): Promise<AppUser | null> {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  const u = cred.user;
  const name = u.displayName || email.split("@")[0];
  const { status, role } = await getOrCreateUserRecord(u.uid, u.email || email, name);
  return { uid: u.uid, email: u.email || "", name, picture: u.photoURL || "", status, role };
}

// ─── Logout ───────────────────────────────────────────────────
export async function logout(): Promise<void> {
  await signOut(auth);
}

// ─── Firestore: Save ──────────────────────────────────────────
export interface SaveResult {
  ok:          boolean;
  conflict?:   boolean;
  newVersion?: number;
}

export async function saveData(
  uid: string,
  appData: object,
  expectedVersion?: number
): Promise<SaveResult> {
  const ref = doc(db, "users", uid, "data", "appData");
  try {
    // ── First save (no version tracking yet) ──────────────────
    if (expectedVersion === undefined) {
      // Check what's actually in Firestore first — don't blindly overwrite
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const currentVersion = snap.data()?.version ?? 0;
        // Document already exists — use its version as the base
        const newVersion = currentVersion + 1;
        await setDoc(ref, {
          payload:   JSON.stringify(appData),
          updatedAt: Date.now(),
          version:   newVersion,
        });
        return { ok: true, newVersion };
      }
      // Truly first save
      await setDoc(ref, {
        payload:   JSON.stringify(appData),
        updatedAt: Date.now(),
        version:   1,
      });
      return { ok: true, newVersion: 1 };
    }

    // ── Versioned save with REAL conflict detection ─────────────
    // FIX: previously this "auto-resolved" a version conflict by doing
    //   { ...serverData, ...appData }
    // — but `appData` is always the FULL local app state (every module:
    // inventory, salesInvoices, clients, cashflows, etc.), never a partial
    // diff. So that "merge" actually overwrote EVERY top-level key on the
    // server with whatever (possibly stale) local snapshot triggered this
    // save — silently discarding any newer data another tab/device had
    // just written, even to completely unrelated modules. Combined with
    // the periodic 3-minute safety-net save (which can fire with a
    // slightly-stale snapshot), this is what caused "notun data dilei
    // kichukkhon pore abar purono data fire ashe" — a real device B write
    // could get clobbered by device A's next save.
    //
    // Real fix: on a version mismatch, do NOT write anything here. Return
    // conflict:true so the caller (App.tsx's runQueuedSave) does what it
    // was already designed to do — reload the true latest server data,
    // apply it, and re-queue the local edits to save again against the
    // correct version. That path already existed in App.tsx but could
    // never run because this function never reported a conflict.
    let newVersion = expectedVersion;
    let conflictDetected = false;
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const currentVersion = snap.exists() ? (snap.data()?.version ?? 0) : 0;

      if (currentVersion !== expectedVersion) {
        // Conflict — someone else saved since we last loaded. Don't touch
        // the document; let the caller re-sync and retry.
        conflictDetected = true;
        return;
      }

      // No conflict — normal write
      newVersion = currentVersion + 1;
      tx.set(ref, {
        payload:   JSON.stringify(appData),
        updatedAt: Date.now(),
        version:   newVersion,
      });
    });

    if (conflictDetected) {
      return { ok: false, conflict: true };
    }

    return { ok: true, newVersion };
  } catch (e) {
    logError("saveData", e);
    return { ok: false };
  }
}

// ─── Firestore: Load ──────────────────────────────────────────
export interface LoadResult {
  data:    object;
  version: number;
}

export async function loadData(uid: string): Promise<LoadResult | null> {
  try {
    const snap = await getDoc(doc(db, "users", uid, "data", "appData"));
    if (!snap.exists()) return null;
    const docData = snap.data();
    const raw = docData?.payload;
    if (!raw) return null;
    return { data: JSON.parse(raw), version: docData?.version ?? 0 };
  } catch (e) {
    logError("loadData", e);
    return null;
  }
}

// ─── Firestore: Realtime subscription ──────────────────────────
// Listens for changes to appData written by ANY device/tab on this account
// (including, harmlessly, this device's own writes — the caller is expected
// to ignore snapshots whose version isn't newer than what it already has).
// This is what makes a save on Device A show up on Device B without Device B
// needing to save or manually refresh first.
export function subscribeToData(
  uid: string,
  onUpdate: (result: LoadResult) => void,
  onError?: (e: unknown) => void
): () => void {
  const ref = doc(db, "users", uid, "data", "appData");
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) return;
      const docData = snap.data();
      const raw = docData?.payload;
      if (!raw) return;
      try {
        onUpdate({ data: JSON.parse(raw), version: docData?.version ?? 0 });
      } catch (e) {
        logError("subscribeToData parse", e);
      }
    },
    (e) => {
      logError("subscribeToData", e);
      onError?.(e);
    }
  );
}


// ─── XLSX Export ──────────────────────────────────────────────
export function exportXlsx(appData: any): void {
  const wb = XLSX.utils.book_new();

  const inv = (appData.inventory || []).map((p: any) => {
    const qty = (p.colors || []).reduce((s: number, c: any) =>
      s + Object.values(c.sizeQtys || {}).reduce((a: any, b: any) => Number(a) + Number(b), 0), 0);
    return { ID: p.id, Title: p.title, Brand: p.brandName, SKU: p.skuId, Category: p.category, Department: p.department, MRP: p.mrp, Purchase: p.purchaseValue, TotalStock: qty, MinStock: p.minimumStock };
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(inv.length ? inv : [{}]), "Inventory");

  const sales = (appData.salesInvoices || []).map((inv: any) => ({
    ID: inv.id, Date: inv.date, Client: inv.client,
    Items: (inv.items || []).map((i: any) => `${i.name} x${i.qty}`).join("; "),
    Total: inv.total, Status: inv.status, Channel: inv.channel,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sales.length ? sales : [{}]), "Sales Invoices");

  const purchases = (appData.purchaseInvoices || []).map((inv: any) => ({
    ID: inv.id, Date: inv.date, Supplier: inv.supplier,
    Items: (inv.items || []).map((i: any) => `${i.name} x${i.qty}`).join("; "),
    Total: inv.total, Status: inv.status,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(purchases.length ? purchases : [{}]), "Purchase Invoices");

  const clients = (appData.clients || []).map((c: any) => ({
    Name: c.name, Shop: c.shopName, Proprietor: c.proprietor, Phone: c.phone,
    Email: c.email, Balance: c.balance, TotalInvoiced: c.totalInvoiced, TotalPaid: c.totalPaid, CreditLimit: c.credit,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(clients.length ? clients : [{}]), "Clients");

  const expenses = (appData.expenses || []).map((e: any) => ({
    Date: e.date, Category: e.category, Description: e.description,
    Amount: e.amount, PaymentMethod: e.paymentMethod,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(expenses.length ? expenses : [{}]), "Expenses");

  const cashflow = (appData.cashflows || []).map((c: any) => ({
    Date: c.date, Type: c.type, Category: c.category, Description: c.description, Amount: c.amount,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cashflow.length ? cashflow : [{}]), "Cash Flow");

  XLSX.writeFile(wb, `UniPOS_Backup_${new Date().toISOString().split("T")[0]}.xlsx`);
}

// ─── Cloudinary Image Upload ──────────────────────────────────
const CLOUDINARY_CLOUD_NAME    = "millennialclothing";
const CLOUDINARY_UPLOAD_PRESET = "unipos_uploads";

export async function uploadImage(uid: string, base64DataUrl: string): Promise<string | null> {
  try {
    const formData = new FormData();
    formData.append("file", base64DataUrl);
    formData.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);
    formData.append("folder", `unipos/${uid}`);
    const res = await fetch(
      `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
      { method: "POST", body: formData }
    );
    if (!res.ok) throw new Error(`Cloudinary upload failed: ${res.status}`);
    const data = await res.json();
    return data.secure_url ?? null;
  } catch (e) {
    logError("uploadImage", e);
    return null;
  }
}

// ─── Cloudinary Image Delete ──────────────────────────────────
export async function deleteImage(url: string): Promise<void> {
  if (!url || url.startsWith("data:")) return;
  logInfo("deleteImage", "skipped — Cloudinary deletion requires server-side API secret");
}

// ─── Google Drive XLSX Upload ─────────────────────────────────
export async function uploadXlsxToDrive(appData: any): Promise<boolean> {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser) return false;

    const provider = new GoogleAuthProvider();
    provider.addScope("https://www.googleapis.com/auth/drive.file");
    const result = await signInWithPopup(auth, provider);
    // @ts-ignore
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken;
    if (!accessToken) return false;

    const wb = XLSX.utils.book_new();
    const inv = (appData.inventory || []).map((p: any) => {
      const qty = (p.colors || []).reduce((s: number, c: any) =>
        s + Object.values(c.sizeQtys || {}).reduce((a: any, b: any) => Number(a) + Number(b), 0), 0);
      return { ID: p.id, Title: p.title, Brand: p.brandName, MRP: p.mrp, Stock: qty };
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(inv.length ? inv : [{}]), "Inventory");
    const sales = (appData.salesInvoices || []).map((i: any) => ({
      ID: i.id, Date: i.date, Client: i.client, Total: i.total, Status: i.status,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sales.length ? sales : [{}]), "Sales");
    const wbOut = XLSX.write(wb, { bookType: "xlsx", type: "array" });
    const blob = new Blob([wbOut], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });

    const fileName = `UniPOS_Backup_${new Date().toISOString().split("T")[0]}.xlsx`;
    const searchRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=name='${fileName}' and trashed=false&fields=files(id)`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const searchData = await searchRes.json();
    const existingId = searchData.files?.[0]?.id;

    if (existingId) {
      await fetch(`https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=media`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
        body: blob,
      });
    } else {
      const form = new FormData();
      form.append("metadata", new Blob([JSON.stringify({
        name: fileName,
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })], { type: "application/json" }));
      form.append("file", blob);
      await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form,
      });
    }
    return true;
  } catch (e) {
    logError("uploadXlsxToDrive", e);
    return false;
  }
}
