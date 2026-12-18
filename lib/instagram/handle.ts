/**
 * Instagram usernames (docs/instagram-updates.md). Pure: used by the checkout
 * form, the checkout routes and the ManyChat webhook alike.
 */

/** The shop's Instagram account: the one customers DM UPDATES to. */
export const SHOP_INSTAGRAM = "the_card_doc";

/** Opens a DM with the shop in the Instagram app (or instagram.com). */
export const SHOP_INSTAGRAM_DM_URL = `https://ig.me/m/${SHOP_INSTAGRAM}`;

/** The word customers DM to turn updates on (the ManyChat keyword). */
export const INSTAGRAM_UPDATES_KEYWORD = "UPDATES";

/** The checkout field's note (restoration and PSA prep). */
export const INSTAGRAM_FIELD_NOTE = `Get order updates by Instagram DM. After checkout, DM ${INSTAGRAM_UPDATES_KEYWORD} to @${SHOP_INSTAGRAM} from this account to turn them on.`;

const USERNAME = /^[a-z0-9._]{1,30}$/;

/**
 * The username as Instagram stores it: lowercase, without "@" or the
 * instagram.com address around it. Null when it isn't a possible username
 * (1-30 letters, numbers, periods and underscores).
 */
export function normalizeInstagramHandle(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let s = input.trim();
  if (!s) return null;
  // A pasted profile address: instagram.com/name, www.instagram.com/name/?hl=en
  const url = s.match(/^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([^/?#\s]+)/i);
  if (url) s = url[1];
  s = s.replace(/^@+/, "").trim().toLowerCase();
  return USERNAME.test(s) ? s : null;
}

/** True when the field is empty or holds a possible username. */
export function instagramHandleOk(input: string): boolean {
  return !input.trim() || normalizeInstagramHandle(input) !== null;
}
