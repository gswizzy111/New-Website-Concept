import type { Metadata } from "next";

// The invite token is in this page's address: never pass it on to other sites,
// and keep it out of search engines
export const metadata: Metadata = {
  title: "Set Up Admin Login | The Card Doc",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function AdminInviteLayout({ children }: { children: React.ReactNode }) {
  return children;
}
