"use client";

import { useEffect } from "react";

/**
 * Opens the order a breakdown link points at (#order-K1201): a link to a
 * closed <details> only scrolls to it, so this opens it too.
 */
export function OpenOnHash() {
  useEffect(() => {
    function open() {
      const id = decodeURIComponent(window.location.hash.slice(1));
      const el = id ? document.getElementById(id) : null;
      if (el instanceof HTMLDetailsElement) el.open = true;
    }
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);
  return null;
}
