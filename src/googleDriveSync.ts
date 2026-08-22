// ═══════════════════════════════════════════════════════════════
// UniPOS Pro — Google Drive Sync & Auth Module (Production)
// ═══════════════════════════════════════════════════════════════
// SECURITY NOTE (fixed): this module previously used the OAuth
// "out-of-band" authorization-code flow with a CLIENT_SECRET hardcoded
// in client-side code. That secret would ship inside the browser bundle
// for anyone to read via devtools — never safe for a public/SPA client,
// and Google has also retired the OOB redirect URI this flow relied on.
//
// Fixed by switching to Google Identity Services' token client
// (https://accounts.google.com/gsi/client), which issues short-lived
// access tokens straight to the browser via a popup — no client secret
// involved at any point. The tradeoff vs. the old flow is that there's
// no long-lived refresh token: when the access token expires (~1hr) the
// user sees a fresh consent popup next time they sync, instead of a
// silent server-side refresh. That's expected and correct for a public
// client — a refresh token sitting in localStorage would itself be a
// long-lived credential exposed to anything that can read this origin's
// storage (e.g. an XSS bug elsewhere in the app).
//
// ⚠️ ACTION REQUIRED: the old CLIENT_SECRET was exposed in source that
// left this environment. Rotate/regenerate it in Google Cloud Console →
// APIs & Services → Credentials, even though this file no longer uses it.
// ═══════════════════════════════════════════════════════════════

const CLIENT_ID = "252292177505-2683shr2ouoq2jk1j12hrds0jp8i61bk.apps.googleusercontent.com";
const SCOPES = [
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
].join(" ");

const DATA_FILE_NAME   = "unipos_pro_data.json";
const BACKUP_CSV_NAME  = "unipos_pro_backup.csv";
const TOKEN_KEY        = "unipos_token_v3";
const USER_KEY         = "unipos_user_v3";

export interface GToken { access_token: string; expiry: number; }
export interface GUser  { email: string; name: string; picture: string; }

// ─── Token helpers ────────────────────────────────────────────
export function getToken(): GToken | null {
  try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || "null"); } catch { return null; }
}
function setToken(t: GToken) { localStorage.setItem(TOKEN_KEY, JSON.stringify(t)); }
export function clearAuth() { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); }
export function getUser(): GUser | null {
  try { return JSON.parse(localStorage.getItem(USER_KEY) || "null"); } catch { return null; }
}
function setUser(u: GUser) { localStorage.setItem(USER_KEY, JSON.stringify(u)); }

export function isLoggedIn(): boolean {
  const t = getToken();
  return !!(t && Date.now() < t.expiry - 30000);
}

// ─── Load the Google Identity Services script once ─────────────
let gisLoadPromise: Promise<void> | null = null;
function loadGis(): Promise<void> {
  if ((window as any).google?.accounts?.oauth2) return Promise.resolve();
  if (gisLoadPromise) return gisLoadPromise;
  gisLoadPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Failed to load Google Identity Services"));
    document.head.appendChild(s);
  });
  return gisLoadPromise;
}

// ─── Request a fresh access token via popup (no client secret needed) ──
// Resolves with the access token, or null if the user closed the popup / it failed.
export async function requestAccessToken(promptConsent = false): Promise<string | null> {
  await loadGis();
  const google = (window as any).google;
  return new Promise((resolve) => {
    try {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: CLIENT_ID,
        scope: SCOPES,
        callback: async (resp: any) => {
          if (!resp || resp.error || !resp.access_token) { resolve(null); return; }
          const expiry = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
          setToken({ access_token: resp.access_token, expiry });
          try {
            const ur = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { Authorization: `Bearer ${resp.access_token}` } });
            const user: GUser = await ur.json();
            setUser(user);
          } catch { /* token still valid even if userinfo fetch fails */ }
          resolve(resp.access_token);
        },
        error_callback: () => resolve(null),
      });
      client.requestAccessToken({ prompt: promptConsent ? "consent select_account" : "" });
    } catch {
      resolve(null);
    }
  });
}

// ─── Get a valid token, silently reusing the cached one if not expired ──
export async function getValidToken(): Promise<string | null> {
  const t = getToken();
  if (t && Date.now() < t.expiry - 30000) return t.access_token;
  // No valid cached token — ask the user to grant access again via popup.
  return await requestAccessToken(false);
}

// ─── Explicit login (used by a "Connect Google Drive" button) ──
export async function login(): Promise<GUser | null> {
  const token = await requestAccessToken(true);
  if (!token) return null;
  return getUser();
}

export async function logout(): Promise<void> {
  const t = getToken();
  clearAuth();
  if (t?.access_token) {
    try {
      const google = (window as any).google;
      await loadGis();
      google?.accounts?.oauth2?.revoke?.(t.access_token, () => {});
    } catch { /* best-effort revoke */ }
  }
}

// ─── Drive helpers ────────────────────────────────────────────
async function findFile(token: string, name: string): Promise<string | null> {
  try {
    const r = await fetch(`https://www.googleapis.com/drive/v3/files?q=name='${name}' and trashed=false&fields=files(id)`, { headers: { Authorization: `Bearer ${token}` } });
    const d = await r.json();
    return d.files?.[0]?.id || null;
  } catch { return null; }
}

// ─── Save JSON ────────────────────────────────────────────────
export async function saveData(appData: object): Promise<boolean> {
  const token = await getValidToken();
  if (!token) return false;
  try {
    const fileId = await findFile(token, DATA_FILE_NAME);
    const blob = new Blob([JSON.stringify(appData, null, 2)], { type: "application/json" });
    if (fileId) {
      const r = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`, { method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: blob });
      return r.ok;
    } else {
      const form = new FormData();
      form.append("metadata", new Blob([JSON.stringify({ name: DATA_FILE_NAME, mimeType: "application/json" })], { type: "application/json" }));
      form.append("file", blob);
      const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
      return r.ok;
    }
  } catch { return false; }
}

// ─── Load JSON ────────────────────────────────────────────────
export async function loadData(): Promise<object | null> {
  const token = await getValidToken();
  if (!token) return null;
  try {
    const fileId = await findFile(token, DATA_FILE_NAME);
    if (!fileId) return null;
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

// ─── CSV escape helper ────────────────────────────────────────
function csvRow(cols: any[]): string {
  return cols.map(v => {
    const s = v == null ? "" : String(v);
    return s.includes(",") || s.includes('"') || s.includes("\n") ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(",") + "\r\n";
}

// ─── Export CSV backup to Drive ───────────────────────────────
export async function exportCsvToDrive(appData: any): Promise<boolean> {
  const token = await getValidToken();
  if (!token) return false;
  try {
    let csv = "";

    // ── Inventory ──
    csv += "=== INVENTORY ===\r\n";
    csv += csvRow(["ID","Title","Brand","SKU","Category","Sub","Dept","MRP","Purchase","Dealer","TotalStock","MinStock"]);
    (appData.inventory || []).forEach((p: any) => {
      const qty = (p.colors || []).reduce((s: number, c: any) => s + Object.values(c.sizeQtys || {}).reduce((a: any, b: any) => Number(a) + Number(b), 0), 0);
      csv += csvRow([p.id, p.title, p.brandName, p.skuId, p.category, p.subcategory, p.department, p.mrp, p.purchaseValue, p.dealerPrice, qty, p.minimumStock]);
    });
    csv += "\r\n";

    // ── Sales Invoices ──
    csv += "=== SALES INVOICES ===\r\n";
    csv += csvRow(["ID","Date","Client","Items","Total","Status","Channel"]);
    (appData.salesInvoices || []).forEach((inv: any) => {
      const items = (inv.items || []).map((i: any) => `${i.name} x${i.qty}`).join("; ");
      csv += csvRow([inv.id, inv.date, inv.client, items, inv.total, inv.status, inv.channel]);
    });
    csv += "\r\n";

    // ── Purchase Invoices ──
    csv += "=== PURCHASE INVOICES ===\r\n";
    csv += csvRow(["ID","Date","Supplier","Items","Total","Status"]);
    (appData.purchaseInvoices || []).forEach((inv: any) => {
      const items = (inv.items || []).map((i: any) => `${i.name} x${i.qty}`).join("; ");
      csv += csvRow([inv.id, inv.date, inv.supplier, items, inv.total, inv.status]);
    });
    csv += "\r\n";

    // ── Clients ──
    csv += "=== CLIENTS ===\r\n";
    csv += csvRow(["Name","Shop","Proprietor","Phone","Email","Balance","TotalInvoiced","TotalPaid","CreditLimit"]);
    (appData.clients || []).forEach((c: any) => {
      csv += csvRow([c.name, c.shopName, c.proprietor, c.phone, c.email, c.balance, c.totalInvoiced, c.totalPaid, c.credit]);
    });
    csv += "\r\n";

    // ── Expenses ──
    csv += "=== EXPENSES ===\r\n";
    csv += csvRow(["Date","Category","Description","Amount","PaymentMethod"]);
    (appData.expenses || []).forEach((e: any) => {
      csv += csvRow([e.date, e.category, e.description, e.amount, e.paymentMethod]);
    });
    csv += "\r\n";

    // ── Cashflows ──
    csv += "=== CASHFLOW ===\r\n";
    csv += csvRow(["Date","Type","Category","Description","Amount"]);
    (appData.cashflows || []).forEach((c: any) => {
      csv += csvRow([c.date, c.type, c.category, c.description, c.amount]);
    });

    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const fileId = await findFile(token, BACKUP_CSV_NAME);
    if (fileId) {
      const r = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`, { method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/csv" }, body: blob });
      return r.ok;
    } else {
      const form = new FormData();
      form.append("metadata", new Blob([JSON.stringify({ name: BACKUP_CSV_NAME, mimeType: "text/csv" })], { type: "application/json" }));
      form.append("file", blob);
      const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
      return r.ok;
    }
  } catch (e) { console.error("CSV export failed:", e); return false; }
}
