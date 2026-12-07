-- Tracking entered by hand (the owner, Dec 7 2026: "allow me to input
-- shipping info for certain parts of an order and have that tier shipped
-- back with the other still not"). A bag shipped with a label made somewhere
-- else (the post office, another site) gets a bag_shipments row with the
-- typed carrier and tracking number and no label file
-- (lib/intake/shipping/bag-shipments.ts recordManualShipment). A row past
-- 'claimed' now needs a label file OR a tracking number.
-- Additive and rerunnable; apply before the code that uses it.
alter table public.bag_shipments drop constraint if exists bag_shipments_label_shape;
alter table public.bag_shipments add constraint bag_shipments_label_shape
  check (status in ('claimed', 'failed', 'voided') or label_url is not null or tracking_number is not null);
