"use client";

import { useEffect, useRef, useState } from "react";
import { MapPin } from "lucide-react";
import { DROPOFF_AREA } from "@/lib/dropoff/area";
import { cn } from "@/lib/utils";

/*
 * The drop-off area on a Google map: a translucent circle over the town, no
 * marker and no street, so the exact address never reaches the page (it is
 * sent only after an admin approves the request). Same loader pattern as
 * components/ui/address-autocomplete.tsx. Without a key, or if Maps fails to
 * load, a plain card names the town instead.
 */

const API_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MapsLibrary = any;
let mapsPromise: Promise<MapsLibrary> | null = null;

function loadMaps(apiKey: string): Promise<MapsLibrary> {
  if (mapsPromise) return mapsPromise;
  mapsPromise = new Promise<void>((resolve, reject) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    if (w.google?.maps?.importLibrary) return resolve();
    // Another component (the address field) may already be loading the script
    const existing = document.querySelector<HTMLScriptElement>('script[src*="maps.googleapis.com/maps/api/js"]');
    if (existing) {
      const started = Date.now();
      const poll = setInterval(() => {
        if (w.google?.maps?.importLibrary) { clearInterval(poll); resolve(); }
        else if (Date.now() - started > 15000) { clearInterval(poll); reject(new Error("Google Maps failed to load")); }
      }, 100);
      return;
    }
    setTimeout(() => reject(new Error("Google Maps took too long")), 15000);
    const prevReady = w.__googleMapsReady;
    w.__googleMapsReady = () => { prevReady?.(); resolve(); };
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&loading=async&callback=__googleMapsReady`;
    script.async = true;
    script.onerror = () => reject(new Error("Google Maps failed to load"));
    document.head.appendChild(script);
  })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .then(() => (window as any).google.maps.importLibrary("maps"))
    .catch((err) => {
      mapsPromise = null; // let a later mount try again
      throw err;
    });
  return mapsPromise;
}

function AreaCard({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "grid aspect-[16/10] w-full place-items-center rounded-[14px] bg-cobalt-wash p-5 text-center shadow-[inset_0_0_0_1.5px_var(--line-strong)] sm:aspect-[16/7]",
        className,
      )}
    >
      <div className="flex flex-col items-center gap-2">
        <span aria-hidden className="grid size-11 place-items-center rounded-full bg-white text-cobalt shadow-[var(--panel-shadow)]">
          <MapPin className="size-5" strokeWidth={1.75} />
        </span>
        <p className="font-heading text-[1.75rem] leading-none font-extrabold text-ink">{DROPOFF_AREA.label}</p>
        <p className="text-sm text-ink-soft">We send the exact address once your time is approved.</p>
      </div>
    </div>
  );
}

export function DropoffMap({ className }: { className?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(!API_KEY);

  useEffect(() => {
    if (!API_KEY || !el.current) return;
    let cancelled = false;
    // A refused key or referrer never rejects the load: Google calls
    // gm_authFailure later and draws its own error box. Show the area card.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const prevAuth = w.gm_authFailure;
    w.gm_authFailure = () => { prevAuth?.(); if (!cancelled) setFailed(true); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let circle: any = null;
    loadMaps(API_KEY)
      .then((maps) => {
        if (cancelled || !el.current) return;
        const center = { lat: DROPOFF_AREA.lat, lng: DROPOFF_AREA.lng };
        const map = new maps.Map(el.current, {
          center,
          zoom: 13,
          gestureHandling: "cooperative",
          clickableIcons: false,
          disableDefaultUI: true,
          zoomControl: true,
          keyboardShortcuts: true,
          // No business pins: nothing that hints at a street address
          styles: [{ featureType: "poi", stylers: [{ visibility: "off" }] }],
        });
        circle = new maps.Circle({
          map,
          center,
          radius: DROPOFF_AREA.radiusMeters,
          clickable: false,
          strokeColor: "#2141d8",
          strokeOpacity: 0.9,
          strokeWeight: 2,
          fillColor: "#2141d8",
          fillOpacity: 0.16,
        });
      })
      .catch((err) => {
        console.error("Drop-off map failed:", err instanceof Error ? err.message : err);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      circle?.setMap(null);
    };
  }, []);

  if (failed) return <AreaCard className={className} />;

  return (
    <figure className={cn("flex flex-col gap-2", className)}>
      <div
        ref={el}
        role="region"
        aria-label={`Map of the drop-off area: ${DROPOFF_AREA.label}`}
        className="aspect-[16/10] w-full overflow-hidden rounded-[14px] bg-chalk shadow-[inset_0_0_0_1.5px_var(--line-strong)] sm:aspect-[16/7]"
      />
      <figcaption className="flex items-center gap-1.5 text-sm text-ink-soft">
        <MapPin aria-hidden className="size-4 shrink-0 text-cobalt" strokeWidth={1.75} />
        <span><span className="font-semibold text-ink">{DROPOFF_AREA.label}</span>. Exact address sent once your time is approved.</span>
      </figcaption>
    </figure>
  );
}
