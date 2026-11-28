import "server-only";

/**
 * Shippo's REST API for extra inbound labels (lib/inbound-labels). REST, not
 * the SDK: the SDK drops `extra` (insurance, signature confirmation), and
 * loading it costs about 1 MB in every route that imports it.
 */

/** The Shippo calls extra inbound labels need. */
export type ShippoApi = {
  createShipment(body: Record<string, unknown>): Promise<Record<string, unknown>>;
  createTransaction(body: Record<string, unknown>): Promise<Record<string, unknown>>;
  getTransaction(id: string): Promise<Record<string, unknown> | null>;
};

async function shippoFetch(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(`https://api.goshippo.com${path}`, {
    ...init,
    headers: { Authorization: `ShippoToken ${process.env.SHIPPO_API_TOKEN}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok && !json.messages && !json.detail) json.detail = `Shippo answered ${res.status}`;
  // The HTTP status, so a 5xx (the outcome isn't known) is told apart from a refusal
  json.http_status = res.status;
  return json;
}

export const restShippo: ShippoApi = {
  createShipment: (body) => shippoFetch("/shipments/", { method: "POST", body: JSON.stringify(body) }),
  createTransaction: (body) => shippoFetch("/transactions/", { method: "POST", body: JSON.stringify(body) }),
  getTransaction: async (id) => {
    const tx = await shippoFetch(`/transactions/${encodeURIComponent(id)}`);
    return tx.object_id ? tx : null;
  },
};

