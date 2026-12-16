// QZ Tray client-side utilities — BROWSER ONLY, never import server-side

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let qz: any = null;

async function getQZ() {
  if (qz) return qz;
  const mod = await import("qz-tray");
  qz = mod.default ?? mod;

  // The site's certificate and a server-side signature let QZ Tray remember
  // "Allow" for this site, so printing doesn't ask every time
  qz.security.setCertificatePromise((resolve: (v: string) => void, reject: (e: unknown) => void) => {
    fetch("/api/admin/qz-cert", { cache: "no-store" })
      .then((res) => (res.ok ? res.text() : ""))
      .then(resolve, reject);
  });
  qz.security.setSignatureAlgorithm("SHA512");
  qz.security.setSignaturePromise((toSign: string) => {
    return (resolve: (v: string) => void, reject: (e: unknown) => void) => {
      fetch("/api/admin/qz-sign", { method: "POST", body: toSign })
        .then((res) => (res.ok ? res.text() : ""))
        .then(resolve, reject);
    };
  });

  return qz;
}

// One connection attempt at a time: several buttons on a page connect when they
// mount, and QZ Tray refuses a second connect while one is under way
let connecting: Promise<void> | null = null;

export async function connectQZ(): Promise<void> {
  const q = await getQZ();
  if (q.websocket.isActive()) return;
  if (!connecting) {
    connecting = Promise.resolve(q.websocket.connect({ retries: 2, delay: 1 })).finally(() => {
      connecting = null;
    }) as Promise<void>;
  }
  return connecting;
}

export async function disconnectQZ(): Promise<void> {
  if (!qz) return;
  if (qz.websocket.isActive()) await qz.websocket.disconnect();
}

export async function findPrinter(search = "D520"): Promise<string> {
  const q = await getQZ();
  const found: string | string[] = await q.printers.find(search);
  if (Array.isArray(found)) {
    if (found.length === 0) throw new Error(`No printer matching "${search}" found`);
    return found[0];
  }
  return found;
}

export async function listPrinters(): Promise<string[]> {
  const q = await getQZ();
  return q.printers.find();
}

/**
 * Print a label PDF via QZ Tray.
 * QZ Tray's desktop app fetches the URL natively (not through the browser),
 * so CORS is not an issue — we pass the URL directly.
 * If the label is detected as non-PDF (e.g. an old ZPL purchase), returns false
 * so the caller can fall back to opening the URL manually.
 */
export async function printLabel(labelUrl: string, printerName: string): Promise<boolean> {
  // Quick content-type check via our proxy to detect old ZPL labels
  try {
    const probe = await fetch(`/api/admin/proxy-label?url=${encodeURIComponent(labelUrl)}`, { method: "HEAD" }).catch(() => null);
    if (probe) {
      const ct = probe.headers.get("Content-Type") ?? "";
      if (!ct.includes("pdf")) {
        // Not a PDF (likely an old ZPL label) — can't print this way
        return false;
      }
    }
  } catch { /* ignore probe failures, try printing anyway */ }

  const q = await getQZ();
  const config = q.configs.create(printerName, {
    size: { width: 4, height: 6 },
    units: "in",
    scaleContent: true,
    margins: 0,
    // Thermal printers only do black or white: grey and smoothed edges get
    // dithered into fuzzy text and barcodes. Let the OS draw the PDF at the
    // printer's own resolution instead of QZ rasterizing it first.
    colorType: "blackwhite",
    interpolation: "nearest-neighbor",
    rasterize: false,
  });

  // format: "file" — QZ Tray desktop app fetches the URL directly at OS level,
  // no browser CORS applies. This is the approach that worked.
  await q.print(config, [{ type: "pdf", format: "file", data: labelUrl }]);
  return true;
}

export async function printZPL(zpl: string, printerName: string): Promise<void> {
  const q = await getQZ();
  const config = q.configs.create(printerName);
  await q.print(config, [{ type: "raw", format: "plain", data: zpl }]);
}

export function isQZActive(): boolean {
  return !!qz?.websocket?.isActive?.();
}

/**
 * Print a PDF we already hold (base64) via QZ Tray, at the label stock's
 * exact size and 1:1 (no scaling). For PDFs behind the admin sign-in: QZ
 * Tray fetches URLs without the admin cookie, so the browser fetches the PDF
 * and hands QZ the bytes.
 */
export async function printPdfBase64(
  base64: string,
  printerName: string,
  size: { widthIn: number; heightIn: number }
): Promise<void> {
  const q = await getQZ();
  const config = q.configs.create(printerName, {
    size: { width: size.widthIn, height: size.heightIn },
    units: "in",
    scaleContent: false,
    margins: 0,
    // Same black-and-white settings as printLabel above (the thermal printer)
    colorType: "blackwhite",
    interpolation: "nearest-neighbor",
    rasterize: false,
  });
  await q.print(config, [{ type: "pixel", format: "pdf", flavor: "base64", data: base64 }]);
}
