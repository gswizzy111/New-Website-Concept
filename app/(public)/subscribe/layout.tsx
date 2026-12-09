import type { Metadata } from "next";
import { canonical, withOg } from "@/lib/seo";

export const metadata: Metadata = withOg("/subscribe", {
  alternates: canonical("/subscribe"),
  title: "Kit Club: Monthly Card Restoration Kit | The Card Doc",
  description:
    "Join the Monthly Kit Club from The Card Doc: one restoration kit every month, free US shipping included, automatic monthly billing, and cancel anytime.",
});

export default function SubscribeLayout({ children }: { children: React.ReactNode }) {
  return children;
}
